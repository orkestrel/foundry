import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import { parseCSV } from '@orkestrel/csv'
import { parseLayoutProvenance } from '@orkestrel/markdown'
import {
	ArchiveReader,
	assembleChunkRecords,
	attachSpoolEntryLocation,
	buildCatalogQuerySQL,
	buildEmptySealBloom,
	buildExportProjectionSQL,
	buildFoundryIntake,
	buildZoneCatalogDDL,
	collectSealedFileTexts,
	computeFileDigestSync,
	createAsyncRowChannel,
	deriveSealBloomSeeds,
	evaluateChunkHygiene,
	evaluateChunkSignals,
	extractRawInputContent,
	extractSealedRecordStrings,
	extractSealEntityCandidates,
	findNearestExistingAncestor,
	iterateSpoolBatches,
	matchesSealBloomBit,
	matchesZoneReleaseShardName,
	normalizeSealEntity,
	readZip64ExtraField,
	resolveContainedReleasePath,
	SealGuard,
	setSealBloomBit,
	streamSealScanFile,
	writeReleaseArtifacts,
} from '@src/server'
import {
	buildRawLakeInputFixture,
	buildTarFrame,
	collectAsyncItems,
	createServerScratchDir,
	verifySymlinkContainmentIfSupported,
	writeSyntheticZip,
} from '../../setupServer.js'

const disposers: Array<() => void> = []

describe('server helper utilities', () => {
	afterEach(() => {
		while (disposers.length > 0) {
			disposers.pop()?.()
		}
	})

	it('generates aligned zone DDL, sovereign default queries, and export projections', () => {
		const sovDdl = buildZoneCatalogDDL('sovereign')
		expect(sovDdl).toContain('idx_records_sample')
		expect(sovDdl).toContain('17 u.s.c. 105')

		const defaultQuery = buildCatalogQuerySQL({})
		expect(defaultQuery.sql).toContain('eligible = 1')
		expect(defaultQuery.sql).toContain('revoked = 0')

		const offsetQuery = buildCatalogQuerySQL({ offset: 5 })
		expect(offsetQuery.sql).toContain('LIMIT -1 OFFSET 5')
		expect(() => buildCatalogQuerySQL({ limit: 0 })).toThrow(/positive safe integer/i)

		const exportSql = buildExportProjectionSQL({ domain: 'finance', offset: 2 })
		expect(exportSql.sql).toContain('FROM trainable')
		expect(exportSql.sql).toContain('LIMIT -1 OFFSET 2')
	})

	it('streams multi-MiB file digests synchronously and preserves nested/entity seal normalization', () => {
		const tmp = createServerScratchDir('foundry-hlp-')
		disposers.push(() => tmp.dispose())

		const filePath = join(tmp.path, 'large.bin')
		const bytes = Buffer.alloc(3 * 1024 * 1024, 0x41)
		writeFileSync(filePath, bytes)
		expect(computeFileDigestSync(filePath)).toBe(createHash('sha256').update(bytes).digest('hex'))

		const bloom = buildEmptySealBloom()
		const seeds = deriveSealBloomSeeds(Buffer.alloc(32, 7))
		setSealBloomBit(bloom, seeds, 'consolidated', 'revenue')
		expect(matchesSealBloomBit(bloom, seeds, 'consolidated', 'revenue')).toBe(true)

		expect(normalizeSealEntity('BRK.A')).toBe('brk.a')
		expect(normalizeSealEntity('0000320193')).toBe('cik:320193')
		expect(extractSealEntityCandidates('Filing CIK 0000320193 for BRK.A shares')).toContain('brk.a')
		expect(extractSealEntityCandidates('Filing CIK 0000320193 for BRK.A shares')).toContain(
			'cik:320193',
		)

		const nestedJson = join(tmp.path, 'nested.json')
		writeFileSync(
			nestedJson,
			JSON.stringify({ items: [{ outer: { prompt: 'Secret nested prompt sentence.' } }] }),
		)
		expect(collectSealedFileTexts(nestedJson)).toContain('Secret nested prompt sentence.')
	})

	it('respects format during code hygiene evaluation and supports 58,000-char signal ceiling', async () => {
		const codeSample = [
			'export function add(a: number, b: number): number {',
			'\treturn a + b',
			'}',
			'',
			'export const tag = "<T extends Record<string, string>>"',
		].join('\n')
		expect(evaluateChunkHygiene(codeSample, 'code').status).toBe('clean')

		const longFinancial = `${'Revenue was 42 million dollars. '.repeat(1200)}`
		expect(longFinancial.length).toBeGreaterThan(32_768)
		expect(longFinancial.length).toBeLessThanOrEqual(58_000)
		const [layout] = parseLayoutProvenance(longFinancial)
		const raw = buildRawLakeInputFixture({ payload: longFinancial })
		const signals = evaluateChunkSignals(raw, 'text', longFinancial, layout)
		expect(signals.metrics.declarations).toBeGreaterThan(0)

		const assembled = await assembleChunkRecords({
			raw,
			sourceRecord: {
				id: 'a'.repeat(64),
				name: 'unit-source',
				locator: 'https://example.org/corpus',
				digest: 'b'.repeat(64),
				date: '2026-12-16',
				publisher: 'Orkestrel',
				licence: 'MIT',
				evidence: 'Repository root LICENSE',
				attribution: 'Orkestrel Corpus Contributors',
				verified: true,
			},
			format: 'text',
			zone: 'sovereign',
			eligible: true,
			sealedDigest: 'c'.repeat(64),
			cleanedText: 'First cleaned text.',
			chunkIndex: 0,
			chunkCount: 1,
			chunkDigest: 'd'.repeat(64),
			parentDigest: 'e'.repeat(64),
			piiReplacements: 0,
			hygiene: { status: 'clean', total: 0, score: 1 },
			signals,
			tokenCount: 4,
			tokenMode: 'estimated',
			nowIso: '2026-12-16T00:00:00.000Z',
		})
		const assembledChangedText = await assembleChunkRecords({
			raw,
			sourceRecord: {
				id: 'a'.repeat(64),
				name: 'unit-source',
				locator: 'https://example.org/corpus',
				digest: 'b'.repeat(64),
				date: '2026-12-16',
				publisher: 'Orkestrel',
				licence: 'MIT',
				evidence: 'Repository root LICENSE',
				attribution: 'Orkestrel Corpus Contributors',
				verified: true,
			},
			format: 'text',
			zone: 'sovereign',
			eligible: true,
			sealedDigest: 'c'.repeat(64),
			cleanedText: 'Re-cleaned updated text.',
			chunkIndex: 0,
			chunkCount: 1,
			chunkDigest: 'f'.repeat(64),
			parentDigest: 'e'.repeat(64),
			piiReplacements: 1,
			hygiene: { status: 'clean', total: 0, score: 1 },
			signals,
			tokenCount: 4,
			tokenMode: 'estimated',
			nowIso: '2026-12-16T00:00:00.000Z',
		})
		expect(assembled.document.id).toBe(assembledChangedText.document.id)
	})

	it('preserves U+2028 in spool streaming, blocks traversal escapes, and applies channel backpressure', async () => {
		const tmp = createServerScratchDir('foundry-sp-')
		disposers.push(() => tmp.dispose())

		const outsideDir = createServerScratchDir('foundry-outside-')
		disposers.push(() => outsideDir.dispose())
		const outsideTarget = join(outsideDir.path, 'secret.txt')
		writeFileSync(outsideTarget, 'secret')
		verifySymlinkContainmentIfSupported(tmp.path, outsideTarget, resolveContainedReleasePath)
		expect(() => resolveContainedReleasePath(tmp.path, '../outside.txt')).toThrow(
			/unsafe relative release path/i,
		)

		const channel = createAsyncRowChannel<number>({ limit: 2 })
		await channel.push(1)
		const secondPush = channel.push(2)
		const drained = collectAsyncItems(channel.iterate())
		await secondPush
		channel.close()
		await expect(drained).resolves.toStrictEqual([1, 2])

		const badSpoolPath = join(tmp.path, 'bad-spool.ndjson')
		writeFileSync(badSpoolPath, '{invalid json\n', 'utf8')
		await expect(collectAsyncItems(iterateSpoolBatches(badSpoolPath, 10))).rejects.toThrow(
			/Failed parsing pipeline spool/i,
		)

		const spoolPath = join(tmp.path, 'spool.ndjson')
		const sepLine = `Line\u2028separator\u2029here`
		const baseDoc = {
			id: '1'.repeat(64),
			source: '2'.repeat(64),
			key: 'k1',
			cluster: '1'.repeat(16),
			licence: 'CC0-1.0',
			evidence: 'Public domain',
			proof: 'repository_file',
			zone: 'sovereign',
			eligible: true,
			tier: 'verified',
			revoked: false,
			seal: { verified: true, digest: '3'.repeat(64), date: '2026-12-16' },
			taxonomy: {
				category: 'prose-clean',
				domain: 'test',
				subdomain: '',
				language: 'en',
				modality: 'text',
				structure: 'prose',
				format: 'text',
				origin: 'human',
				generator: 'foundry',
				text: sepLine,
			},
			hygiene: { status: 'clean', total: 0, score: 1 },
			pii: { scrubbed: true, replacements: 0 },
			metrics: { declarations: 0, tables: 0, grouped: 0, unreadable: 0, foreign: 0 },
			signals: { numeric: false, threshold: false, worked: false, density: 'prose-clean' },
			digests: { content: '4'.repeat(64), parent: '5'.repeat(64), signature: '' },
			chunk: { index: 0, count: 1 },
			tokens: { count: 4, mode: 'estimated', bucket: 'xs' },
			sample: 1,
		}
		writeFileSync(spoolPath, `${JSON.stringify({ document: baseDoc, characters: 10 })}\n`, 'utf8')
		const batches = await collectAsyncItems(iterateSpoolBatches(spoolPath, 10))
		expect(batches).toHaveLength(1)
		const firstEntry = batches[0]?.[0]
		expect(firstEntry).toBeDefined()
		const hydrated = attachSpoolEntryLocation(firstEntry ?? {}, {
			record: '1'.repeat(64),
			shard: 'sovereign-00000',
			line: 1,
			offset: 0,
			length: 100,
		})
		expect(hydrated.document.id).toBe('1'.repeat(64))
	})

	it('scans compound sealed tickers, rejects deep recursion/truncated ZIP64, writes >500 CSV rows cleanly, and scans cross-window UTF-8 files', () => {
		const tmp = createServerScratchDir('foundry-hlp-r3-')
		disposers.push(() => tmp.dispose())

		for (const sample of ['NVDA-powered chip', 'NVDA_2024 filing', 'NVDA.O quote', 'US-NVDA-01']) {
			expect(extractSealEntityCandidates(sample)).toContain('nvda')
		}

		const head = Array.from({ length: 35 }).reduce<Record<string, unknown>>(
			(acc) => ({ nested: acc }),
			{ text: 'leaf' },
		)
		expect(() => extractSealedRecordStrings(head, [])).toThrow(/exceeded maximum depth/i)

		const truncExtra = Buffer.alloc(8)
		truncExtra.writeUInt16LE(0x0001, 0)
		truncExtra.writeUInt16LE(4, 2)
		expect(() => readZip64ExtraField(truncExtra, 0xffff_ffff, 10, 0)).toThrow(
			/Truncated ZIP64 extra field/i,
		)

		expect(matchesZoneReleaseShardName('adapter-v1-00000.jsonl.zst', 'adapter', 'v1')).toBe(true)
		expect(matchesZoneReleaseShardName('adapter-v1-beta-00000.jsonl', 'adapter', 'v1')).toBe(false)

		const baseManifest = Object.freeze({
			version: 1,
			release: 'v1',
			zone: 'sovereign' as const,
			eligible: true,
			seal: 'a'.repeat(64),
			versions: Object.freeze({ pii: '1.0.0', hygiene: '1.0.0' }),
			created: '2026-12-16T00:00:00.000Z',
			totals: Object.freeze({ rows: 505, tokens: 505, raw: 100, compressed: 100 }),
			shards: Object.freeze([]),
			catalog: Object.freeze({ path: 'catalog/sovereign-lake.sqlite', digest: 'b'.repeat(64) }),
			sums: 'SHA256SUMS',
			attribution: 'attribution.csv',
		})
		const sources505 = Array.from({ length: 505 }, (_unused, index) =>
			Object.freeze({
				id: index.toString(16).padStart(64, '0'),
				name: `source-${String(index)}`,
				locator: `https://example.org/${String(index)}`,
				digest: 'c'.repeat(64),
				date: '2026-12-16',
				publisher: 'Orkestrel',
				licence: 'MIT',
				evidence: 'LICENSE',
				attribution: 'Contributors',
				verified: true,
			}),
		)

		const attrReleaseDir = join(tmp.path, 'rel-505')
		mkdirSync(attrReleaseDir, { recursive: true })
		writeReleaseArtifacts(attrReleaseDir, baseManifest, sources505)
		const attrRaw = readFileSync(join(attrReleaseDir, 'attribution.csv'), 'utf8')
		expect(attrRaw.endsWith('\r\n')).toBe(true)
		const parsedAttr = parseCSV(attrRaw)
		expect(parsedAttr.table?.rows).toHaveLength(505)
		expect(parsedAttr.table?.rows[500]?.['source']).toBe('source-500')
		expect(parsedAttr.table?.rows[504]?.['source']).toBe('source-504')

		const emptyReleaseDir = join(tmp.path, 'rel-0')
		mkdirSync(emptyReleaseDir, { recursive: true })
		writeReleaseArtifacts(emptyReleaseDir, baseManifest, [])
		expect(readFileSync(join(emptyReleaseDir, 'attribution.csv'), 'utf8')).toBe(
			'source,locator,publisher,licence,evidence,attribution,compilation\r\n',
		)

		const sealedPath = join(tmp.path, 'sealed.txt')
		writeFileSync(
			sealedPath,
			'crimson lantern drifts across harbor water every autumn night.',
			'utf8',
		)
		const seal = new SealGuard({ database: join(tmp.path, 'seal.sqlite'), windows: [8] })
		disposers.push(() => seal.close())
		seal.build({ sealed: [sealedPath], ledgers: [] })

		const splitFile = join(tmp.path, 'split-scan.csv')
		const prefixPadding = `${'a'.repeat(65_534)}€`
		const afterBoundaryPadding = 'x'.repeat(64 * 1024 - 16)
		const splitShingle = 'crimson lantern drifts across\nharbor water every autumn night.'
		writeFileSync(
			splitFile,
			`${prefixPadding}\n${afterBoundaryPadding} ${splitShingle} trailing words.`,
			'utf8',
		)
		expect(() => streamSealScanFile(splitFile, seal)).toThrow(/Sealed exclusion matched/i)
	})

	it('rejects malformed raw CSV/TSV rows, escapes delimiters, refuses deep pretty JSON, rejects truncated TARs, and matches release shards case-insensitively', async () => {
		const tmp = createServerScratchDir('foundry-hlp-r4-')
		disposers.push(() => tmp.dispose())

		const intake = buildFoundryIntake()
		const escapedCsv = await extractRawInputContent(
			{
				...buildRawLakeInputFixture({
					key: 'csv-escape',
					payload: 'name,note\nalpha,"x|y"\ngamma,"line1\nline2"',
				}),
				format: 'csv',
				canonical: false,
			},
			intake,
		)
		expect(escapedCsv.ok).toBe(true)
		if (!escapedCsv.ok) {
			throw new Error('Expected extracted CSV payload.')
		}
		expect(escapedCsv.text).toContain('x\\|y')
		expect(escapedCsv.text).toContain('line1 line2')

		const raggedCsv = await extractRawInputContent(
			{
				...buildRawLakeInputFixture({
					key: 'csv-ragged',
					payload: 'name,note\nalpha,ok\nbeta,1,2\n',
				}),
				format: 'csv',
				canonical: false,
			},
			intake,
		)
		expect(raggedCsv).toMatchObject({ ok: false, reason: 'csv_malformed_rows' })

		const raggedTsv = await extractRawInputContent(
			{
				...buildRawLakeInputFixture({
					key: 'tsv-ragged',
					payload: 'col1\tcol2\na\tb\nc\td\te\n',
				}),
				format: 'tsv',
				canonical: false,
			},
			intake,
		)
		expect(raggedTsv).toMatchObject({ ok: false, reason: 'csv_malformed_rows' })

		const deepPretty = Array.from({ length: 35 }).reduce<Record<string, unknown>>(
			(acc) => ({ nested: acc }),
			{ text: 'secret leaf' },
		)
		const prettyJsonPath = join(tmp.path, 'deep-pretty.json')
		writeFileSync(prettyJsonPath, JSON.stringify(deepPretty, undefined, '\t'), 'utf8')
		expect(() => collectSealedFileTexts(prettyJsonPath)).toThrow(/exceeded maximum depth/i)

		const tarFrame = buildTarFrame('docs/a.txt', Buffer.from('abc', 'utf8'), '0', false)
		const truncatedPadTar = join(tmp.path, 'trunc-pad.tar.gz')
		writeFileSync(truncatedPadTar, gzipSync(tarFrame.subarray(0, 700)))
		await expect(collectAsyncItems(new ArchiveReader().extract(truncatedPadTar))).rejects.toThrow(
			/Truncated TAR/i,
		)

		const trailingHeaderTar = join(tmp.path, 'trunc-hdr.tar.gz')
		writeFileSync(trailingHeaderTar, gzipSync(Buffer.concat([tarFrame, Buffer.alloc(128, 0x41)])))
		await expect(collectAsyncItems(new ArchiveReader().extract(trailingHeaderTar))).rejects.toThrow(
			/Truncated TAR/i,
		)

		expect(matchesZoneReleaseShardName('adapter-V1-00000.jsonl.zst', 'adapter', 'v1')).toBe(true)
	})

	it('rejects ZIP false EOCD in comments, detects binary/non-UTF-8 EML and HTML tags, guards junctions, and isolates re-split chunk IDs', async () => {
		const tmp = createServerScratchDir('foundry-hlp-r5-')
		disposers.push(() => tmp.dispose())

		const fakeEocdZip = join(tmp.path, 'comment-eocd.zip')
		writeSyntheticZip(fakeEocdZip, [['docs/a.txt', 'hello zip']], { commentWithFakeEocd: true })
		const entries = await new ArchiveReader().list(fakeEocdZip)
		expect(entries).toHaveLength(1)

		const intake = buildFoundryIntake()
		const angleText = await extractRawInputContent(
			{
				...buildRawLakeInputFixture({ key: 'angle', payload: '<|eos|> not HTML markup.' }),
				canonical: false,
			},
			intake,
		)
		expect(angleText).toMatchObject({ ok: true, format: 'text' })

		const emlBytes = Buffer.concat([
			Buffer.from('From: a@b.com\r\nSubject: Hi\r\n\r\nBody text ', 'utf8'),
			Buffer.from([0xff, 0xfe]),
		])
		const emlOut = await extractRawInputContent(
			buildRawLakeInputFixture({ key: 'eml-raw', payload: emlBytes }),
			intake,
		)
		expect(emlOut).toMatchObject({ ok: true, format: 'eml' })

		const releaseRoot = join(tmp.path, 'release-root')
		const outsideDir = join(tmp.path, 'outside-dir')
		mkdirSync(releaseRoot, { recursive: true })
		mkdirSync(outsideDir, { recursive: true })
		writeFileSync(join(outsideDir, 'secret.txt'), 'secret', 'utf8')
		const escapeJunction = join(releaseRoot, 'link-dir')
		const linkType = process.platform === 'win32' ? 'junction' : 'dir'
		symlinkSync(outsideDir, escapeJunction, linkType)
		expect(() => resolveContainedReleasePath(releaseRoot, 'link-dir/secret.txt')).toThrow(
			/escaped release root/i,
		)
		expect(() => resolveContainedReleasePath(releaseRoot, 'link-dir/nested/new.txt')).toThrow(
			/escaped release root/i,
		)
		rmSync(outsideDir, { recursive: true, force: true })
		expect(() => resolveContainedReleasePath(releaseRoot, 'link-dir')).toThrow(/Dangling symlink/i)
		expect(findNearestExistingAncestor(join(releaseRoot, 'a', 'b', 'c.txt'), releaseRoot)).toBe(
			releaseRoot,
		)

		const srcRec = {
			id: 'a'.repeat(64),
			name: 'unit-source',
			locator: 'https://example.org/corpus',
			digest: 'b'.repeat(64),
			date: '2026-12-16',
			publisher: 'Orkestrel',
			licence: 'MIT',
			evidence: 'Repository root LICENSE',
			attribution: 'Orkestrel Corpus Contributors',
			verified: true,
		}
		const baseRaw = buildRawLakeInputFixture({ key: 'resplit-doc', payload: 'Part text.' })
		const resplitChild1 = await assembleChunkRecords({
			raw: { ...baseRaw, canonical: true, chunk: { index: 0, count: 2 } },
			sourceRecord: srcRec,
			format: 'text',
			zone: 'sovereign',
			eligible: true,
			sealedDigest: 'c'.repeat(64),
			cleanedText: 'Part text.',
			chunkIndex: 1,
			chunkCount: 2,
			chunkDigest: 'd'.repeat(64),
			parentDigest: 'e'.repeat(64),
			piiReplacements: 0,
			hygiene: { status: 'clean', total: 0, score: 1 },
			signals: evaluateChunkSignals(
				baseRaw,
				'text',
				'Part text.',
				parseLayoutProvenance('Part text.')[0],
			),
			tokenCount: 3,
			tokenMode: 'estimated',
			nowIso: '2026-12-16T00:00:00.000Z',
		})
		const siblingV1 = await assembleChunkRecords({
			raw: { ...baseRaw, canonical: true, chunk: { index: 1, count: 2 } },
			sourceRecord: srcRec,
			format: 'text',
			zone: 'sovereign',
			eligible: true,
			sealedDigest: 'c'.repeat(64),
			cleanedText: 'Sibling text.',
			chunkIndex: 0,
			chunkCount: 1,
			chunkDigest: 'f'.repeat(64),
			parentDigest: 'e'.repeat(64),
			piiReplacements: 0,
			hygiene: { status: 'clean', total: 0, score: 1 },
			signals: evaluateChunkSignals(
				baseRaw,
				'text',
				'Sibling text.',
				parseLayoutProvenance('Sibling text.')[0],
			),
			tokenCount: 3,
			tokenMode: 'estimated',
			nowIso: '2026-12-16T00:00:00.000Z',
		})
		expect(resplitChild1.document.id).not.toBe(siblingV1.document.id)
	})
})
