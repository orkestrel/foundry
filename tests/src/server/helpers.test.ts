import { collect } from '@orkestrel/test'
import { createScratch } from '@orkestrel/test/server'
import { createHash } from 'node:crypto'
import {
	closeSync,
	existsSync,
	mkdirSync,
	openSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { constants as zlibConstants, gzipSync, zstdDecompressSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import { attempt } from '@orkestrel/contract'
import type { LakeReleaseManifest, LakeSignalMode } from '@src/core'
import {
	FOUNDRY_HYGIENE_VERSION,
	FOUNDRY_PII_VERSION,
	FOUNDRY_SIGNAL_MODES,
	FoundryError,
	isFoundryOrigin,
	isLakeSourceFormat,
	isLakeStructure,
	recordToRow,
} from '@src/core'
import { parseCSV } from '@orkestrel/csv'
import interpretManifest from '@orkestrel/interpret/package.json' with { type: 'json' }
import markdownManifest from '@orkestrel/markdown/package.json' with { type: 'json' }
import { parseLayout, parseLayoutProvenance } from '@orkestrel/markdown'
import { createSQLiteDatabase } from '@orkestrel/sqlite'
import { computeMinHashSignature, extractNormalizedWords } from '@orkestrel/train'
import type { SealBuildInput, ZstdDecodeFunction } from '@src/server'
import {
	ArchiveReader,
	acquireLakeWriteLock,
	assembleChunkRecords,
	assertLakeWorkspaceStable,
	assertNoSymlinkPath,
	assertSovereignOutboundAllowlist,
	assertZstdFrames,
	attachSpoolEntryLocation,
	auditFoundryFeed,
	auditFoundryNumericSample,
	buildCatalogQuerySQL,
	buildCatalogWhereClause,
	buildEmptySealBloom,
	buildExportProjectionSQL,
	buildFoundryIntake,
	buildLakeCleanPrior,
	buildLakeFeedRow,
	buildZoneCatalogDDL,
	checkFoundryGround,
	chunkFoundryTextSync,
	collectLayoutTables,
	collectSealedFileGroups,
	collectSealedFileTexts,
	commitLakeZoneSwap,
	compressZstdFrames,
	computeCacheCounts,
	computeCanonicalDigestSync,
	computeFastMinHashFromWords,
	computePipelineWorkers,
	drainByteQueueLines,
	computeFileDigestSync,
	createAsyncRowChannel,
	createCatalogStore,
	createLakeExporter,
	createLakePipeline,
	createRecleanScratchIndex,
	createSealGuard,
	createShardStore,
	deriveSealBloomSeeds,
	evaluateChunkHygiene,
	evaluateChunkSignals,
	executeExternalCommand,
	FOUNDRY_SIGNALS_VERSION,
	extractCachedNormalizedWords,
	extractRawInputContent,
	extractSealedRecordStrings,
	extractSealEntityCandidates,
	findNearestExistingAncestor,
	foldSealTypography,
	isLakeCleanPrior,
	isPipelineWorkerCount,
	iterateReleaseInputs,
	iterateSpoolBatches,
	matchesSealBloomBit,
	matchesSealBoilerplateLine,
	matchesSealEntityText,
	matchesZoneReleaseShardName,
	measureExportTokens,
	measurePayloadBytes,
	normalizeSealEntity,
	openZstdFrameWriter,
	PIPELINE_WORKER_DEFAULT_LIMIT,
	PIPELINE_WORKER_DEFAULTS,
	readProcessorTime,
	readReleaseManifestFile,
	readZip64ExtraField,
	recoverLakeZoneSwapJournal,
	resolveContainedReleasePath,
	resolveRecleanPrior,
	resolveSovereignCatalogPath,
	resolveSymlinkChain,
	resolveWorkerServerModuleURL,
	resolveZonePaths,
	SEAL_BOILERPLATE_ABSTAIN_REASONS,
	SEAL_BOILERPLATE_HINT_PATTERN,
	SealGuard,
	setSealBloomBit,
	splitLakeFeedRow,
	splitTextWithinTokenLimit,
	streamSealScanFile,
	stripAuditControlTags,
	stripSealBoilerplate,
	supportsZstdFrames,
	takeIteratorBatch,
	TarByteQueue,
	verifyReleaseSumsLedger,
	verifyZoneCatalogSchema,
	writeAllSync,
	writeReleaseArtifacts,
} from '@src/server'
import manifest from '../../../package.json' with { type: 'json' }
import hygieneCorpus from '../../fixtures/hygiene.json' with { type: 'json' }
import signalsCorpus from '../../fixtures/signals.json' with { type: 'json' }
import { buildFoundryRecordFixture, buildFoundryReleaseManifestFixture } from '../../setup.js'
import {
	buildLakeDocumentFixture,
	buildLakeShardRowFixture,
	buildRawLakeInputFixture,
	buildTarFrame,
	burnProcessorTime,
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
		const tmp = createScratch({ prefix: 'foundry-hlp-' })
		disposers.push(() => tmp.destroy())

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
		const tmp = createScratch({ prefix: 'foundry-sp-' })
		disposers.push(() => tmp.destroy())

		const outsideDir = createScratch({ prefix: 'foundry-outside-' })
		disposers.push(() => outsideDir.destroy())
		const outsideTarget = join(outsideDir.path, 'secret.txt')
		writeFileSync(outsideTarget, 'secret')
		expect(
			verifySymlinkContainmentIfSupported(tmp.path, outsideTarget, resolveContainedReleasePath),
		).not.toBe('escaped')
		expect(() => resolveContainedReleasePath(tmp.path, '../outside.txt')).toThrow(
			/unsafe relative release path/i,
		)

		const channel = createAsyncRowChannel<number>({ limit: 2 })
		await channel.push(1)
		const secondPush = channel.push(2)
		const drained = collect(channel.iterate())
		await secondPush
		channel.close()
		await expect(drained).resolves.toStrictEqual([1, 2])

		const badSpoolPath = join(tmp.path, 'bad-spool.ndjson')
		writeFileSync(badSpoolPath, '{invalid json\n', 'utf8')
		await expect(collect(iterateSpoolBatches(badSpoolPath, 10))).rejects.toThrow(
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
		const batches = await collect(iterateSpoolBatches(spoolPath, 10))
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
		const tmp = createScratch({ prefix: 'foundry-hlp-r3-' })
		disposers.push(() => tmp.destroy())

		for (const sample of ['NVDA-powered chip', 'NVDA_2024 filing', 'NVDA.O quote', 'US-NVDA-01']) {
			expect(extractSealEntityCandidates(sample)).toContain('nvda')
		}

		const head = Array.from({ length: 35 }).reduce<Record<string, unknown>>(
			(acc) => ({ nested: acc }),
			{ text: 'leaf' },
		)
		expect(() => extractSealedRecordStrings(head)).toThrow(/exceeded maximum depth/i)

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
			versions: Object.freeze({ pii: '1.0.0', hygiene: '1.0.0', signals: '1.0.0' }),
			signals: 'full' as const,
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
		const tmp = createScratch({ prefix: 'foundry-hlp-r4-' })
		disposers.push(() => tmp.destroy())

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
		await expect(collect(new ArchiveReader().extract(truncatedPadTar))).rejects.toThrow(
			/Truncated TAR/i,
		)

		const trailingHeaderTar = join(tmp.path, 'trunc-hdr.tar.gz')
		writeFileSync(trailingHeaderTar, gzipSync(Buffer.concat([tarFrame, Buffer.alloc(128, 0x41)])))
		await expect(collect(new ArchiveReader().extract(trailingHeaderTar))).rejects.toThrow(
			/Truncated TAR/i,
		)

		expect(matchesZoneReleaseShardName('adapter-V1-00000.jsonl.zst', 'adapter', 'v1')).toBe(true)
	})

	it('rejects ZIP false EOCD in comments, detects binary/non-UTF-8 EML and HTML tags, guards junctions, and isolates re-split chunk IDs', async () => {
		const tmp = createScratch({ prefix: 'foundry-hlp-r5-' })
		disposers.push(() => tmp.destroy())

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

		const [tableDoc] = parseLayoutProvenance('| Col |\n| --- |\n| Val |')
		expect(collectLayoutTables(tableDoc.children)).toHaveLength(1)
		expect(
			extractSealedRecordStrings({ nested: ['secret alpha', { inner: 'secret beta' }] }),
		).toStrictEqual(['secret alpha', 'secret beta'])
		expect(resolveSymlinkChain(releaseRoot).dangling).toBe(false)
		expect(resolveSymlinkChain(escapeJunction).dangling).toBe(true)

		const manySources = Array.from({ length: 505 }, (_, idx) => ({
			...srcRec,
			id: `${String(idx).padStart(4, '0')}${'a'.repeat(60)}`,
			name: `unit-source-${String(idx).padStart(3, '0')}`,
		}))
		const attrTestDir = join(tmp.path, 'attr-test')
		const emptyAttrDir = join(tmp.path, 'attr-empty')
		mkdirSync(attrTestDir, { recursive: true })
		mkdirSync(emptyAttrDir, { recursive: true })
		const emptyShardDir = join(emptyAttrDir, 'shards')
		mkdirSync(emptyShardDir, { recursive: true })
		const attrManifest: LakeReleaseManifest = {
			version: 1,
			release: 'v1',
			zone: 'sovereign',
			eligible: true,
			seal: 'c'.repeat(64),
			versions: { pii: '1.0.0', hygiene: '1.0.0', signals: '1.0.0' },
			signals: 'full',
			created: '2026-12-16T00:00:00.000Z',
			totals: { rows: 0, tokens: 0, raw: 0, compressed: 0 },
			shards: [],
			catalog: { path: 'catalog/sovereign-lake.sqlite', digest: 'd'.repeat(64) },
			sums: 'SHA256SUMS',
			attribution: 'attribution.csv',
		}
		mkdirSync(join(attrTestDir, 'catalog'), { recursive: true })
		writeFileSync(join(attrTestDir, 'catalog', 'sovereign-lake.sqlite'), 'cat', 'utf8')
		const realCatDigest = computeFileDigestSync(
			join(attrTestDir, 'catalog', 'sovereign-lake.sqlite'),
		)
		writeReleaseArtifacts(
			attrTestDir,
			{
				...attrManifest,
				catalog: { path: 'catalog/sovereign-lake.sqlite', digest: realCatDigest },
			},
			manySources,
		)
		const attrLines = readFileSync(join(attrTestDir, 'attribution.csv'), 'utf8')
			.trimEnd()
			.split('\r\n')
		expect(attrLines).toHaveLength(506)
		expect(attrLines[0]).toBe('source,locator,publisher,licence,evidence,attribution,compilation')
		expect(
			parseCSV(readFileSync(join(attrTestDir, 'attribution.csv'), 'utf8')).table.rows,
		).toHaveLength(505)

		mkdirSync(join(emptyAttrDir, 'catalog'), { recursive: true })
		writeFileSync(join(emptyAttrDir, 'catalog', 'sovereign-lake.sqlite'), 'cat', 'utf8')
		writeReleaseArtifacts(
			emptyAttrDir,
			{
				...attrManifest,
				catalog: {
					path: 'catalog/sovereign-lake.sqlite',
					digest: computeFileDigestSync(join(emptyAttrDir, 'catalog', 'sovereign-lake.sqlite')),
				},
			},
			[],
		)
		const emptyManifestObj = {
			...attrManifest,
			catalog: {
				path: 'catalog/sovereign-lake.sqlite',
				digest: computeFileDigestSync(join(emptyAttrDir, 'catalog', 'sovereign-lake.sqlite')),
			},
		}
		const ledgerVerified = verifyReleaseSumsLedger(emptyAttrDir, emptyManifestObj)
		expect(ledgerVerified.entries.size).toBe(2)
		expect(ledgerVerified.attribution).toHaveLength(64)
		const writeTestPath = join(tmp.path, 'write-all.txt')
		const writeFd = openSync(writeTestPath, 'w')
		try {
			writeAllSync(writeFd, 'line-one\n')
			writeAllSync(writeFd, Buffer.from('line-two\n', 'utf8'))
		} finally {
			closeSync(writeFd)
		}
		expect(readFileSync(writeTestPath, 'utf8')).toBe('line-one\nline-two\n')
		expect(readFileSync(join(emptyAttrDir, 'attribution.csv'), 'utf8')).toBe(
			'source,locator,publisher,licence,evidence,attribution,compilation\r\n',
		)

		const okCmd = await executeExternalCommand(process.execPath, [
			'-e',
			'process.stdout.write("ok")',
		])
		expect(okCmd.stdout).toBe('ok')
		await expect(
			executeExternalCommand(process.execPath, ['-e', 'process.stdout.write("x".repeat(4096))'], {
				limit: 64,
			}),
		).rejects.toThrow(/output exceeded capture limit/i)
		await expect(
			executeExternalCommand(process.execPath, [
				'-e',
				'process.stderr.write("boom");process.exit(2)',
			]),
		).rejects.toThrow(/failed with exit code 2: boom/i)

		const denseRow = Object.freeze({
			...buildLakeShardRowFixture(
				'7'.repeat(64),
				Array.from({ length: 160 }, (_, idx) => `tok${String(idx)}`).join(' '),
			),
			tokens: 400,
		})
		await expect(splitLakeFeedRow(denseRow, 32)).rejects.toThrow(/safe integer >= 64/i)
		const unchangedBaseRow = buildLakeShardRowFixture('8'.repeat(64), 'Short clean row.')
		const unchangedSplit = await splitLakeFeedRow(unchangedBaseRow, 128)
		expect(unchangedSplit).toHaveLength(1)
		expect(unchangedSplit[0]?.record).toBe('8'.repeat(64))
		expect(unchangedSplit[0]?.provenance.digest).toBe(unchangedBaseRow.content)

		const splitRows = await splitLakeFeedRow(denseRow, 64)
		expect(splitRows.length).toBeGreaterThan(1)
		for (const piece of splitRows) {
			expect(Buffer.byteLength(piece.text, 'utf8')).toBeLessThanOrEqual(62)
			expect(piece.seal).toBe(denseRow.seal)
			expect(piece.provenance.digest).toBe(
				createHash('sha256').update(piece.text, 'utf8').digest('hex'),
			)
		}

		const denseRunRow = buildLakeShardRowFixture('9'.repeat(64), `intro prose ${'X'.repeat(150)}`)
		const densePieces = await splitLakeFeedRow(denseRunRow, 64)
		expect(densePieces.length).toBeGreaterThanOrEqual(3)
		for (const piece of densePieces) {
			expect(Buffer.byteLength(piece.text, 'utf8')).toBeLessThanOrEqual(62)
		}

		expect(
			measureExportTokens('one two three', (text) =>
				text
					.split(/\s+/u)
					.filter(Boolean)
					.map((_, idx) => idx + 1),
			),
		).toBe(3)
		expect(
			splitTextWithinTokenLimit('', 10, (text) =>
				text
					.split(/\s+/u)
					.filter(Boolean)
					.map((_, idx) => idx + 1),
			),
		).toStrictEqual([])
		const tokSplit = await splitLakeFeedRow(denseRow, 64, (text) =>
			text
				.split(/\s+/u)
				.filter(Boolean)
				.map((_, idx) => idx + 1),
		)
		expect(tokSplit.length).toBeGreaterThanOrEqual(3)
		for (const piece of tokSplit) {
			expect(piece.text.split(/\s+/u).filter(Boolean).length).toBeLessThanOrEqual(62)
		}

		expect(foldSealTypography('Moody’s — Coca\u2011Cola\u0301'.normalize('NFD'))).toBe(
			"Moody's - Coca-Cola\u0301".normalize('NFC'),
		)
		const zones = resolveZonePaths(join(tmp.path, 'lake-zones'), 'v9')
		expect(zones.sovereign.catalog).toContain('sovereign-lake.sqlite')
		expect(zones.adapter.shards).toContain('shards')
		expect(zones.stress.catalog).toContain('stress-lake.sqlite')

		// R8 helpers: matchesSealEntityText, collectSealedFileGroups, buildCatalogWhereClause, locks & journal swap
		expect(
			matchesSealEntityText(foldSealTypography('ＡＡＰＬ&MSFT report'), {
				singles: true,
				phrases: false,
				single: (tok) => tok === 'aapl',
			}),
		).toBe(true)

		const grpPath = join(tmp.path, 'sealed-groups.json')
		writeFileSync(
			grpPath,
			JSON.stringify([{ text: 'first sealed item' }, { text: 'second sealed item' }]),
			'utf8',
		)
		expect(collectSealedFileGroups(grpPath)).toHaveLength(2)

		const clause = buildCatalogWhereClause(
			{ domain: 'sec', limit: 10 },
			{ zone: 'sovereign', revoked: true },
		)
		expect(clause.where).toContain('eligible = 1')
		expect(clause.where).toContain('revoked = 0')
		expect(clause.params).toStrictEqual(['sec'])
		expect(clause.limit).toBe('LIMIT 10')

		const lockRoot = join(tmp.path, 'lock-root')
		const release = acquireLakeWriteLock(lockRoot, 'test-owner')
		expect(() => acquireLakeWriteLock(lockRoot, 'second-owner')).toThrow(
			/Concurrent Foundry write lock/i,
		)
		release()
		release()
		const releaseTwo = acquireLakeWriteLock(lockRoot, 'second-owner')
		releaseTwo()

		const swapRoot = join(tmp.path, 'swap-root')
		const stagingDir = join(swapRoot, 'stage')
		const backupDir = join(swapRoot, 'backup')
		mkdirSync(join(stagingDir, 'shards'), { recursive: true })
		mkdirSync(join(stagingDir, 'stress'), { recursive: true })
		const liveStressCat = join(swapRoot, 'stress-lake', 'stress-lake.sqlite')
		mkdirSync(join(swapRoot, 'stress-lake'), { recursive: true })
		writeFileSync(liveStressCat, 'orig-cat', 'utf8')
		const stagedStressCat = join(stagingDir, 'stress', 'stress-lake.sqlite')
		writeFileSync(stagedStressCat, 'new-cat', 'utf8')
		commitLakeZoneSwap({
			root: swapRoot,
			staging: stagingDir,
			backup: backupDir,
			stress: { catalog: { stage: stagedStressCat, live: liveStressCat } },
		})
		expect(readFileSync(liveStressCat, 'utf8')).toBe('new-cat')

		// Interrupted journal recovery uses relative contained paths and refuses external escapes
		const crashDir = join(swapRoot, 'sovereign-lake', 'v-crash')
		mkdirSync(crashDir, { recursive: true })
		writeFileSync(join(crashDir, 'partial.txt'), 'partial', 'utf8')
		const crashStage = join(swapRoot, 'crash-stage')
		mkdirSync(crashStage, { recursive: true })
		const crashBackup = join(crashStage, 'stress-lake.sqlite')
		writeFileSync(crashBackup, 'recovered-cat', 'utf8')
		writeFileSync(
			join(swapRoot, '.foundry-swap-journal.json'),
			JSON.stringify({
				staging: 'crash-stage',
				backup: 'crash-stage',
				shards: [],
				sovereign: 'sovereign-lake/v-crash',
				catalogs: [
					{
						live: 'stress-lake/stress-lake.sqlite',
						backup: 'crash-stage/stress-lake.sqlite',
						existed: true,
					},
				],
			}),
			'utf8',
		)
		expect(recoverLakeZoneSwapJournal(swapRoot)).toBe(true)
		expect(readFileSync(liveStressCat, 'utf8')).toBe('recovered-cat')
		expect(() => readFileSync(join(crashDir, 'partial.txt'))).toThrow(/ENOENT/i)

		const outsideEscapeTarget = join(tmp.path, 'outside-do-not-delete.txt')
		writeFileSync(outsideEscapeTarget, 'keep-me', 'utf8')
		for (const escapedEntry of ['../outside-do-not-delete.txt', outsideEscapeTarget]) {
			writeFileSync(
				join(swapRoot, '.foundry-swap-journal.json'),
				JSON.stringify({
					staging: 'crash-stage',
					backup: 'crash-stage',
					shards: [escapedEntry],
					catalogs: [],
				}),
				'utf8',
			)
			expect(() => recoverLakeZoneSwapJournal(swapRoot)).toThrow(
				/Malformed shard entry|must stay relative|Refused unsafe relative/i,
			)
			expect(readFileSync(outsideEscapeTarget, 'utf8')).toBe('keep-me')
		}

		// Live PID write lock refuses concurrent access while dead-PID lock recovers automatically
		const pidLockRoot = join(tmp.path, 'pid-lock-root')
		mkdirSync(pidLockRoot, { recursive: true })
		writeFileSync(
			join(pidLockRoot, '.foundry-write.lock'),
			JSON.stringify({ owner: 'live', token: 'tok-live', pid: process.pid }),
			'utf8',
		)
		expect(() => acquireLakeWriteLock(pidLockRoot, 'caller')).toThrow(
			/Concurrent Foundry write lock/i,
		)
		writeFileSync(
			join(pidLockRoot, '.foundry-write.lock'),
			JSON.stringify({ owner: 'dead', token: 'tok-dead', pid: 2_147_483_640 }),
			'utf8',
		)
		const reclaimed = acquireLakeWriteLock(pidLockRoot, 'recoverer')
		reclaimed()

		// Live-PID or fresh malformed lock stays intact on disk when caller refuses; no leftover .reclaim/.stale files
		const preserveRoot = join(tmp.path, 'preserve-lock-root')
		mkdirSync(preserveRoot, { recursive: true })
		const preserveLockPath = join(preserveRoot, '.foundry-write.lock')
		const livePayload = JSON.stringify({ owner: 'holder', token: 'tok-keep', pid: process.pid })
		writeFileSync(preserveLockPath, livePayload, 'utf8')
		expect(() => acquireLakeWriteLock(preserveRoot, 'contender')).toThrow(
			/Concurrent Foundry write lock/i,
		)
		expect(readFileSync(preserveLockPath, 'utf8')).toBe(livePayload)
		expect(readdirSync(preserveRoot)).toStrictEqual(['.foundry-write.lock'])

		const freshMalformed = '{not-json'
		writeFileSync(preserveLockPath, freshMalformed, 'utf8')
		expect(() => acquireLakeWriteLock(preserveRoot, 'contender-2')).toThrow(
			/Concurrent Foundry write lock/i,
		)
		expect(existsSync(preserveLockPath)).toBe(true)
		expect(readFileSync(preserveLockPath, 'utf8')).toBe(freshMalformed)
		expect(readdirSync(preserveRoot)).toStrictEqual(['.foundry-write.lock'])

		// Dead-PID lock + .reclaim guards: live PID & fresh malformed stay intact; dead PID & stale malformed reclaim cleanly
		const reclaimRoot = join(tmp.path, 'reclaim-lock-root')
		mkdirSync(reclaimRoot, { recursive: true })
		const deadLockPayload = JSON.stringify({ owner: 'dead', token: 'tok-dead', pid: 2_147_483_640 })
		const reclaimLockPath = join(reclaimRoot, '.foundry-write.lock')
		const reclaimGuardPath = join(reclaimRoot, '.foundry-write.lock.reclaim')

		writeFileSync(reclaimLockPath, deadLockPayload, 'utf8')
		const liveReclaimPayload = JSON.stringify({ pid: process.pid, token: 'live-reclaim' })
		writeFileSync(reclaimGuardPath, liveReclaimPayload, 'utf8')
		expect(() => acquireLakeWriteLock(reclaimRoot, 'contender-live-reclaim')).toThrow(
			/Concurrent Foundry write lock/i,
		)
		expect(readFileSync(reclaimGuardPath, 'utf8')).toBe(liveReclaimPayload)
		expect(readdirSync(reclaimRoot).filter((name) => name.includes('.stale-'))).toStrictEqual([])

		writeFileSync(reclaimLockPath, deadLockPayload, 'utf8')
		writeFileSync(
			reclaimGuardPath,
			JSON.stringify({ pid: 2_147_483_640, token: 'dead-reclaim' }),
			'utf8',
		)
		const releaseDeadReclaim = acquireLakeWriteLock(reclaimRoot, 'recover-dead-reclaim')
		releaseDeadReclaim()
		expect(readdirSync(reclaimRoot)).toStrictEqual([])

		writeFileSync(reclaimLockPath, deadLockPayload, 'utf8')
		writeFileSync(reclaimGuardPath, '{bad', 'utf8')
		expect(() => acquireLakeWriteLock(reclaimRoot, 'contender-fresh-bad')).toThrow(
			/Concurrent Foundry write lock/i,
		)
		expect(readFileSync(reclaimGuardPath, 'utf8')).toBe('{bad')

		writeFileSync(reclaimLockPath, deadLockPayload, 'utf8')
		const staleTime = new Date(Date.now() - 10_000)
		utimesSync(reclaimGuardPath, staleTime, staleTime)
		const releaseStaleBad = acquireLakeWriteLock(reclaimRoot, 'recover-stale-bad')
		releaseStaleBad()
		expect(readdirSync(reclaimRoot)).toStrictEqual([])
	})

	it('enforces symlink containment, workspace stability, bounded batches, line framing, and catalog schema parity', () => {
		const tmp = createScratch({ prefix: 'foundry-helpers-r14-' })
		disposers.push(() => tmp.destroy())

		const symlinkType: 'junction' | 'dir' = process.platform === 'win32' ? 'junction' : 'dir'
		const boundaryDir = join(tmp.path, 'boundary')
		const realSub = join(boundaryDir, 'real')
		const linkSub = join(boundaryDir, 'linked')
		const outsideDir = join(tmp.path, 'outside')
		mkdirSync(realSub, { recursive: true })
		mkdirSync(outsideDir, { recursive: true })
		writeFileSync(join(realSub, 'nested.txt'), 'ok\n', 'utf8')
		symlinkSync(realSub, linkSub, symlinkType)

		expect(() => assertNoSymlinkPath(join(realSub, 'nested.txt'), boundaryDir)).not.toThrow()
		expect(() => assertNoSymlinkPath(linkSub, boundaryDir)).toThrow(/Refused symlinked path/i)
		expect(() => assertNoSymlinkPath(join(linkSub, 'nested.txt'), boundaryDir)).toThrow(
			/Refused symlinked path/i,
		)
		expect(() => assertNoSymlinkPath(outsideDir, boundaryDir)).toThrow(/escapes boundary/i)
		expect(() => resolveContainedReleasePath(linkSub, 'nested.txt')).toThrow(
			/Refused symlinked path/i,
		)

		const workspaceDir = join(tmp.path, 'workspace')
		mkdirSync(workspaceDir, { recursive: true })
		expect(() => assertLakeWorkspaceStable(workspaceDir, 'publish')).not.toThrow()

		const journalPath = join(workspaceDir, '.foundry-swap-journal.json')
		writeFileSync(journalPath, '{}', 'utf8')
		expect(() => assertLakeWorkspaceStable(workspaceDir, 'export')).toThrow(/swap journal/i)
		rmSync(journalPath, { force: true })

		const activeLockPath = join(workspaceDir, '.foundry-write.lock')
		writeFileSync(activeLockPath, JSON.stringify({ pid: process.pid }), 'utf8')
		expect(() => assertLakeWorkspaceStable(workspaceDir, 'publish')).toThrow(/write lock/i)
		rmSync(activeLockPath, { force: true })

		const values = [1, 2, 3, 4, 5].values()
		expect(takeIteratorBatch(values, 2)).toStrictEqual([1, 2])
		expect(takeIteratorBatch(values, 2)).toStrictEqual([3, 4])
		expect(takeIteratorBatch(values, 2)).toStrictEqual([5])
		expect(takeIteratorBatch(values, 2)).toStrictEqual([])
		expect(takeIteratorBatch([9, 10].values(), 0)).toStrictEqual([])

		const queue = new TarByteQueue()
		const framed = Buffer.from('{"a":1}\n{"b":"hi\u2028there"}\n{"c":', 'utf8')
		const firstHalf = framed.subarray(0, 18)
		const secondHalf = framed.subarray(18)
		const drainedFirst = drainByteQueueLines(queue, firstHalf).map((line) => line.toString('utf8'))
		const drainedSecond = drainByteQueueLines(queue, secondHalf).map((line) =>
			line.toString('utf8'),
		)
		expect(drainedFirst).toStrictEqual(['{"a":1}'])
		expect(drainedSecond).toStrictEqual(['{"b":"hi\u2028there"}'])
		expect(queue.length).toBe(Buffer.byteLength('{"c":', 'utf8'))

		const schemaDB = createSQLiteDatabase({ path: ':memory:' })
		disposers.push(() => schemaDB.close())
		schemaDB.connect()
		schemaDB.execute(buildZoneCatalogDDL('sovereign'))
		expect(() => verifyZoneCatalogSchema(schemaDB, 'sovereign')).not.toThrow()
		schemaDB.execute('CREATE TABLE bogus (id INTEGER PRIMARY KEY) STRICT')
		expect(() => verifyZoneCatalogSchema(schemaDB, 'sovereign')).toThrow(
			/Catalog schema object count mismatch/i,
		)
	})

	it('refuses live and dangling symlinks on lock, reclaim, journal, sidecar recovery, and workspace stability', async () => {
		const tmp = createScratch({ prefix: 'foundry-helpers-r19-' })
		disposers.push(() => tmp.destroy())

		const symlinkType: 'junction' | 'dir' = process.platform === 'win32' ? 'junction' : 'dir'
		const targetDir = join(tmp.path, 'target-dir')
		mkdirSync(targetDir, { recursive: true })

		// Live and dangling .foundry-swap-journal.json symlinks refuse in recoverLakeZoneSwapJournal & assertLakeWorkspaceStable
		const journalRoot = join(tmp.path, 'journal-root')
		mkdirSync(journalRoot, { recursive: true })
		const journalLink = join(journalRoot, '.foundry-swap-journal.json')
		symlinkSync(targetDir, journalLink, symlinkType)
		expect(() => recoverLakeZoneSwapJournal(journalRoot)).toThrow(/Refused symlinked path/i)
		expect(() => assertLakeWorkspaceStable(journalRoot, 'publish')).toThrow(
			/Refused symlinked path/i,
		)
		rmSync(targetDir, { recursive: true, force: true })
		expect(() => recoverLakeZoneSwapJournal(journalRoot)).toThrow(/Refused symlinked path/i)
		expect(() => assertLakeWorkspaceStable(journalRoot, 'export')).toThrow(
			/Refused symlinked path/i,
		)

		// Live and dangling .foundry-write.lock symlinks refuse in assertLakeWorkspaceStable & acquireLakeWriteLock
		mkdirSync(targetDir, { recursive: true })
		const lockRoot = join(tmp.path, 'lock-root')
		mkdirSync(lockRoot, { recursive: true })
		const lockLink = join(lockRoot, '.foundry-write.lock')
		symlinkSync(targetDir, lockLink, symlinkType)
		expect(() => assertLakeWorkspaceStable(lockRoot, 'publish')).toThrow(/Refused symlinked path/i)
		expect(() => acquireLakeWriteLock(lockRoot, 'owner')).toThrow(/Refused symlinked path/i)
		rmSync(targetDir, { recursive: true, force: true })
		expect(() => assertLakeWorkspaceStable(lockRoot, 'export')).toThrow(/Refused symlinked path/i)
		expect(() => acquireLakeWriteLock(lockRoot, 'owner')).toThrow(/Refused symlinked path/i)
		rmSync(lockLink, { recursive: true, force: true })

		// Dangling .foundry-write.lock.reclaim symlink refuses in acquireLakeWriteLock
		mkdirSync(targetDir, { recursive: true })
		symlinkSync(targetDir, `${lockLink}.reclaim`, symlinkType)
		rmSync(targetDir, { recursive: true, force: true })
		expect(() => acquireLakeWriteLock(lockRoot, 'owner')).toThrow(/Refused symlinked path/i)
		rmSync(`${lockLink}.reclaim`, { recursive: true, force: true })

		// Dangling -wal / -shm backup & live catalog symlinks refuse during recoverLakeZoneSwapJournal
		mkdirSync(targetDir, { recursive: true })
		const recRoot = join(tmp.path, 'recover-sidecar-root')
		mkdirSync(join(recRoot, 'stage'), { recursive: true })
		mkdirSync(join(recRoot, 'backup'), { recursive: true })
		mkdirSync(join(recRoot, 'stress-lake'), { recursive: true })
		const journalPayload = JSON.stringify({
			staging: 'stage',
			backup: 'backup',
			shards: [],
			catalogs: [
				{
					live: 'stress-lake/stress-lake.sqlite',
					backup: 'backup/stress-lake.sqlite',
					existed: true,
				},
			],
		})
		writeFileSync(join(recRoot, '.foundry-swap-journal.json'), journalPayload, 'utf8')
		writeFileSync(join(recRoot, 'backup', 'stress-lake.sqlite'), 'main-backup', 'utf8')
		const backupWalLink = join(recRoot, 'backup', 'stress-lake.sqlite-wal')
		symlinkSync(targetDir, backupWalLink, symlinkType)
		rmSync(targetDir, { recursive: true, force: true })
		expect(() => recoverLakeZoneSwapJournal(recRoot)).toThrow(/Refused symlinked path/i)
		rmSync(backupWalLink, { recursive: true, force: true })

		mkdirSync(targetDir, { recursive: true })
		const liveShmLink = join(recRoot, 'stress-lake', 'stress-lake.sqlite-shm')
		symlinkSync(targetDir, liveShmLink, symlinkType)
		rmSync(targetDir, { recursive: true, force: true })
		expect(() => recoverLakeZoneSwapJournal(recRoot)).toThrow(/Refused symlinked path/i)

		// Stage 3 R20 regressions: control-char & blank path rejection, checkFoundryGround, and auditFoundryNumericSample
		for (const invalidPath of ['', '   ', `a\0b`, 'line\nbreak', 'next\u0085line']) {
			expect(() => assertNoSymlinkPath(invalidPath)).toThrow(
				/Invalid filesystem path|non-empty|control characters/i,
			)
		}
		for (const invalidRoot of ['   ', 'bad\0/../ok', 'bad\u0085/../ok']) {
			expect(() => assertLakeWorkspaceStable(invalidRoot, 'export')).toThrow(
				/non-empty root directory without control characters/i,
			)
			expect(() => recoverLakeZoneSwapJournal(invalidRoot)).toThrow(
				/non-empty root directory without control characters/i,
			)
			expect(() => acquireLakeWriteLock(invalidRoot, 'owner')).toThrow(
				/non-empty root and owner labels/i,
			)
			expect(() =>
				commitLakeZoneSwap({
					root: invalidRoot,
					staging: 'stage',
					backup: 'backup',
				}),
			).toThrow(/non-empty paths without control characters/i)
			expect(() => resolveContainedReleasePath(invalidRoot, 'manifest.json')).toThrow(
				/non-empty base directory without control characters/i,
			)
			expect(() => readReleaseManifestFile(invalidRoot)).toThrow(
				/non-empty base directory without control characters/i,
			)
			expect(() => resolveZonePaths(invalidRoot, 'v1')).toThrow(
				/non-empty root directory without control characters/i,
			)
			expect(() => resolveSovereignCatalogPath(invalidRoot)).toThrow(
				/non-empty release directory without control characters/i,
			)
			expect(() => computeFileDigestSync(invalidRoot)).toThrow(
				/non-empty file path without control characters/i,
			)
			expect(() => collectSealedFileGroups(invalidRoot)).toThrow(
				/non-empty file path without control characters/i,
			)
			expect(() => findNearestExistingAncestor(invalidRoot, tmp.path)).toThrow(
				/non-empty paths without control characters/i,
			)
			expect(() => resolveSymlinkChain(invalidRoot)).toThrow(
				/non-empty path without control characters/i,
			)
			expect(() => Reflect.apply(streamSealScanFile, undefined, [invalidRoot, {}])).toThrow(
				/non-empty file path without control characters/i,
			)
			await expect(collect(iterateSpoolBatches(invalidRoot, 10))).rejects.toThrow(
				/non-empty path without control characters/i,
			)
		}
		expect(() => resolveZonePaths(tmp.path, '../evil')).toThrow(/Invalid release identifier/i)

		// checkFoundryGround: strict source/question vs note absorption & 4-digit year scale exclusion
		const directGround = checkFoundryGround({
			source: '| Metric | 2019 | 2020 |\n| Revenue | 150 | 200 |',
			question: 'What was the change in revenue from 2019 to 2020?',
			operands: [200, 150],
		})
		expect(directGround).toStrictEqual({
			grounded: true,
			inclusive: true,
			absorbed: false,
			year: false,
			origins: ['source', 'source'],
		})

		const noteAbsorbed = checkFoundryGround({
			source: 'Reported profit matched expectations.',
			question: 'Compute total return.',
			notes: ['Adjusted constant base 42.5 added externally.'],
			operands: [42.5],
		})
		expect(noteAbsorbed).toStrictEqual({
			grounded: false,
			inclusive: true,
			absorbed: true,
			year: false,
			origins: ['note'],
		})

		const yearScaledExcluded = checkFoundryGround({
			source: 'Fiscal year 2019 filing benchmarked against 2002.',
			question: 'Compute scaled value.',
			operands: [201900, 20.02],
		})
		expect(yearScaledExcluded.grounded).toBe(false)
		expect(yearScaledExcluded.year).toBe(true)
		expect(yearScaledExcluded.origins).toStrictEqual(['none', 'none'])

		// SEC filing containing BOTH year 2002 and dollar amount $20.02 stays grounded with year: false
		const yearPlusLiteralAmount = checkFoundryGround({
			source: '| Metric | 2002 | 2003 |\n| Share Price | $20.02 | $24.10 |',
			question: 'Change in share price from 2002 to 2003?',
			operands: [24.1, 20.02],
		})
		expect(yearPlusLiteralAmount.grounded).toBe(true)
		expect(yearPlusLiteralAmount.year).toBe(false)

		const unitYearMatch = checkFoundryGround({
			source: 'Baseline year 2019 recorded.',
			operands: [2019],
		})
		expect(unitYearMatch).toStrictEqual({
			grounded: true,
			inclusive: true,
			absorbed: false,
			year: false,
			origins: ['source'],
		})

		// Authorized structural constant (2 alongside year 2000) never sets year: true even when echoed in notes
		const constantBesideYear = checkFoundryGround({
			source: 'In 2000 revenue was $50 million.',
			question: 'What was half of 2000 revenue?',
			notes: ['Divided by 2'],
			operands: [50, 2],
		})
		expect(constantBesideYear).toStrictEqual({
			grounded: true,
			inclusive: true,
			absorbed: false,
			year: false,
			origins: ['source', 'constant'],
		})

		// Formatted monetary / comma quantities in 1900..2099 scale cleanly; bare adjacent years do not match at 0.001 tolerance; >65536 char inputs wrap cleanly
		expect(
			checkFoundryGround({
				source: 'Revenue (in thousands): $1,950',
				operands: [1_950_000],
			}),
		).toStrictEqual({
			grounded: true,
			inclusive: true,
			absorbed: false,
			year: false,
			origins: ['source'],
		})
		expect(
			checkFoundryGround({
				source: 'In 2000, units were 2,000.',
				operands: [2_000_000],
			}),
		).toStrictEqual({
			grounded: true,
			inclusive: true,
			absorbed: false,
			year: false,
			origins: ['source'],
		})
		expect(
			checkFoundryGround({
				source: 'Baseline year 2018 recorded.',
				operands: [2019],
			}),
		).toStrictEqual({
			grounded: false,
			inclusive: false,
			absorbed: false,
			year: false,
			origins: ['none'],
		})
		const groundLenAttempt = attempt(() =>
			checkFoundryGround({
				source: `${'1 '.repeat(35_000)}end`,
				operands: [1],
			}),
		)
		expect(
			!groundLenAttempt.success &&
				groundLenAttempt.error instanceof FoundryError &&
				groundLenAttempt.error.code,
		).toBe('ARGUMENT')
		expect(() =>
			checkFoundryGround({
				source: `${'1 '.repeat(35_000)}end`,
				operands: [1],
			}),
		).toThrow(/exceeded supported input length/i)
		const groundWhitespaceLenAttempt = attempt(() =>
			checkFoundryGround({
				source: ' '.repeat(70_000),
				operands: [1],
			}),
		)
		expect(
			!groundWhitespaceLenAttempt.success &&
				groundWhitespaceLenAttempt.error instanceof FoundryError &&
				groundWhitespaceLenAttempt.error.code,
		).toBe('ARGUMENT')

		// auditFoundryNumericSample: clean, duplicate header, single-year mismatch + prose negative, direction, and percent conventions
		const cleanAudit = auditFoundryNumericSample({
			source: '| Metric | 2019 | 2020 |\n| --- | --- | --- |\n| Revenue | 100 | 150 |',
			question: 'What was the increase in revenue between 2019 and 2020?',
			operation: 'minus',
			operands: [150, 100],
		})
		expect(cleanAudit.clean).toBe(true)
		expect(cleanAudit.defects).toStrictEqual([])
		expect(cleanAudit.percent).toBe('none')

		const dupHeaderAudit = auditFoundryNumericSample({
			source: '| Revenue | Revenue |\n| --- | --- |\n| 100 | 150 |',
			question: 'Difference between columns?',
			operation: 'minus',
			operands: [150, 100],
		})
		expect(dupHeaderAudit.clean).toBe(false)
		expect(dupHeaderAudit.defects).toContain('header')

		// Single-character letter and digit duplicate headers are detected too
		expect(
			auditFoundryNumericSample({
				source: '| A | A |\n| --- | --- |\n| 10 | 20 |',
				question: 'Compare columns?',
				operation: 'minus',
				operands: [20, 10],
			}).defects,
		).toContain('header')
		expect(
			auditFoundryNumericSample({
				source: '| 1 | 1 |\n| --- | --- |\n| 2 | 3 |',
				question: 'Compare numeric header columns?',
				operation: 'minus',
				operands: [3, 2],
			}).defects,
		).toContain('header')

		// Prefixed/suffixed year headers (FY2019/FY2020) are extracted for year and direction checks
		const prefixedYearMismatch = auditFoundryNumericSample({
			source: '| Metric | FY2019 | FY2020 |\n| --- | --- | --- |\n| Revenue | 100 | 150 |',
			question: 'Revenue decrease in FY2019 vs FY2020?',
			operation: 'minus',
			operands: [150, 100],
		})
		expect(prefixedYearMismatch.defects).toContain('direction')
		const prefixedSingleYearWrongCol = auditFoundryNumericSample({
			source:
				'| Metric | FY2019 | FY2020 |\n| --- | --- | --- |\n| Operating | 100 | 150 |\n| Tax | 20 | 30 |',
			question: 'Difference between operating and tax in FY2019?',
			operation: 'minus',
			operands: [150, 20],
		})
		expect(prefixedSingleYearWrongCol.defects).toContain('year')

		const yearMismatchAudit = auditFoundryNumericSample({
			source:
				'| Metric | 2019 | 2020 |\n| --- | --- | --- |\n| Operating | 100 | 150 |\n| Tax | 20 | 30 |',
			question: 'Difference between operating and tax in 2019?',
			operation: 'minus',
			operands: [150, 20],
		})
		expect(yearMismatchAudit.defects).toContain('year')

		// One operand in prose does NOT let another operand from a wrong table column bypass year defect
		const partialProseBypassAudit = auditFoundryNumericSample({
			source:
				'Prose note lists target 20.\n| Metric | 2019 | 2020 |\n| --- | --- | --- |\n| Operating | 100 | 150 |\n| Tax | 20 | 30 |',
			question: 'Difference between operating and tax in 2019?',
			operation: 'minus',
			operands: [150, 20],
		})
		expect(partialProseBypassAudit.defects).toContain('year')

		// Substring year IDs like ID-20201 must not trigger year column matches for '2020'
		const substringIdHeaderAudit = auditFoundryNumericSample({
			source: '| ID-20201 | 2019 | 2020 |\n| --- | --- | --- |\n| 999 | 100 | 200 |',
			question: 'By how much did value increase from 2019 to 2020?',
			operation: 'minus',
			operands: [200, 100],
		})
		expect(substringIdHeaderAudit.defects).not.toContain('direction')

		// Valid same-row historical YoY comparison in single-year question is clean; future pull still flags 'year'; escaped pipes and repeated-across-years direction avoid false positives
		expect(
			auditFoundryNumericSample({
				source: '| Metric | 2018 | 2019 |\n| --- | --- | --- |\n| Revenue | 100 | 150 |',
				question: 'What was the increase in revenue in 2019?',
				operation: 'minus',
				operands: [150, 100],
			}),
		).toMatchObject({ clean: true, defects: [] })
		expect(
			auditFoundryNumericSample({
				source: '| Metric | 2018 | 2019 |\n| --- | --- | --- |\n| Revenue | 100 | 150 |',
				question: 'How much did revenue grow in 2019?',
				operation: 'minus',
				operands: [150, 100],
			}),
		).toMatchObject({ clean: true, defects: [] })
		expect(
			auditFoundryNumericSample({
				source: '| Metric | 2018 | 2019 |\n| --- | --- | --- |\n| Revenue | 150 | 100 |',
				question: 'How much did revenue fall in 2019?',
				operation: 'minus',
				operands: [100, 150],
			}),
		).toMatchObject({ clean: true, defects: [] })
		expect(
			auditFoundryNumericSample({
				source: '| Metric | 2018 | 2019 |\n| --- | --- | --- |\n| Revenue | 100 | 150 |',
				question: 'What was the difference in revenue in 2019?',
				operation: 'minus',
				operands: [150, 100],
			}),
		).toMatchObject({ clean: true, defects: [] })
		expect(
			auditFoundryNumericSample({
				source: '| Metric | 2019 | 2020 |\n| --- | --- | --- |\n| Revenue | 100 | 150 |',
				question: 'What was the increase in revenue in 2019?',
				operation: 'minus',
				operands: [150, 100],
			}).defects,
		).toContain('year')
		expect(
			auditFoundryNumericSample({
				source:
					'| Metric | 2018 | 2019 |\n| --- | --- | --- |\n| Operating | 100 | 150 |\n| Tax | 20 | 30 |',
				question: 'What was the increase in operating in 2019?',
				operation: 'minus',
				operands: [150, 20],
			}).defects,
		).toContain('year')
		expect(
			auditFoundryNumericSample({
				source: '| USD\\|Q1 | USD\\|Q2 |\n| --- | --- |\n| 10 | 20 |',
				question: 'Difference between columns?',
				operation: 'minus',
				operands: [20, 10],
			}).defects,
		).not.toContain('header')
		expect(
			auditFoundryNumericSample({
				source: '| USD\\|Q1 | USD\\|Q1 |\n| --- | --- |\n| 10 | 20 |',
				question: 'Difference between columns?',
				operation: 'minus',
				operands: [20, 10],
			}).defects,
		).toContain('header')
		expect(
			auditFoundryNumericSample({
				source: '| Metric | 2019 | 2020 |\n| --- | --- | --- |\n| USD\\|Cash | 100 | 200 |',
				question: 'Increase from 2019 to 2020?',
				operation: 'minus',
				operands: [200, 100],
			}),
		).toMatchObject({ clean: true, defects: [] })
		expect(
			auditFoundryNumericSample({
				source:
					'| Metric | 2018 | 2019 | 2020 |\n| --- | --- | --- | --- |\n| Cash | 100 | 200 | 100 |',
				question: 'Cash decrease from 2019 to 2020?',
				operation: 'minus',
				operands: [200, 100],
			}).defects,
		).not.toContain('direction')
		expect(
			auditFoundryNumericSample({
				source:
					'| Metric | Q1 2019 | Q2 2019 | Q1 2020 | Q2 2020 |\n| --- | --- | --- | --- | --- |\n| Revenue | 100 | 150 | 180 | 210 |',
				question: 'What was the increase in Q2 revenue in 2019?',
				operation: 'minus',
				operands: [210, 150],
			}).defects,
		).toContain('year')
		expect(
			auditFoundryNumericSample({
				source:
					'| Metric | Q1 2018 | Q2 2018 | Q1 2019 | Q2 2019 |\n| --- | --- | --- | --- | --- |\n| Cash | 300 | 100 | 100 | 300 |',
				question: 'What was the increase in Q2 cash from 2018 to 2019?',
				operation: 'minus',
				operands: [300, 100],
			}).defects,
		).not.toContain('direction')
		expect(
			auditFoundryNumericSample({
				source: 'Note: A \\| B.\n| Metric | 2019 | 2020 |\n|-|-|-|\n| Revenue | 100 | 150 |',
				question: 'Revenue decrease in 2019 vs 2020?',
				operation: 'minus',
				operands: [150, 100],
			}).defects,
		).toContain('direction')
		const auditSourceLenAttempt = attempt(() =>
			auditFoundryNumericSample({
				source: `${'1 '.repeat(35_000)}end`,
				question: 'Sum?',
				operation: 'add',
				operands: [1],
			}),
		)
		expect(
			!auditSourceLenAttempt.success &&
				auditSourceLenAttempt.error instanceof FoundryError &&
				auditSourceLenAttempt.error.code,
		).toBe('ARGUMENT')
		const auditQuestionLenAttempt = attempt(() =>
			auditFoundryNumericSample({
				source: 'Revenue was 100.',
				question: `${'1 '.repeat(35_000)}?`,
				operation: 'add',
				operands: [100],
			}),
		)
		expect(
			!auditQuestionLenAttempt.success &&
				auditQuestionLenAttempt.error instanceof FoundryError &&
				auditQuestionLenAttempt.error.code,
		).toBe('ARGUMENT')
		const auditCombinedPctLenAttempt = attempt(() =>
			auditFoundryNumericSample({
				source: `Revenue grew 15%. ${'a '.repeat(20_000)}`,
				question: `What is 15% of ${'b '.repeat(15_000)}?`,
				operation: 'multiply',
				operands: [15, 100],
			}),
		)
		expect(
			!auditCombinedPctLenAttempt.success &&
				auditCombinedPctLenAttempt.error instanceof FoundryError &&
				auditCombinedPctLenAttempt.error.code,
		).toBe('ARGUMENT')

		// Prose negative proof: operand in prose alongside table does not falsely fire year defect
		const proseValidAudit = auditFoundryNumericSample({
			source:
				'Prose notes operating target was 150.\n| Metric | 2019 | 2020 |\n| --- | --- | --- |\n| Tax | 20 | 30 |',
			question: 'Compare 150 target with 2019 tax?',
			operation: 'minus',
			operands: [150, 20],
		})
		expect(proseValidAudit.defects).not.toContain('year')

		const wrongDirectionAudit = auditFoundryNumericSample({
			source: '| Metric | 2019 | 2020 |\n| --- | --- | --- |\n| Revenue | 200 | 120 |',
			question: 'By how much did revenue increase from 2019 to 2020?',
			operation: 'minus',
			operands: [200, 120],
		})
		expect(wrongDirectionAudit.defects).toContain('direction')

		// Percent conventions including 115% vs 15 negative and $50 + 10% vs 0.5 negative
		expect(
			auditFoundryNumericSample({
				source: 'Margin rose 15.0% in 2024.',
				question: 'Apply decimal rate?',
				operation: 'multiply',
				operands: [0.15],
			}).percent,
		).toBe('decimal')
		expect(
			auditFoundryNumericSample({
				source: 'Margin rose 15.0% in 2024.',
				question: 'Compute raw points?',
				operation: 'add',
				operands: [15],
			}).percent,
		).toBe('raw')
		expect(
			auditFoundryNumericSample({
				source: 'Margin rose 15.0% and tax stood at 20.0%.',
				question: 'Combine rates?',
				operation: 'add',
				operands: [0.15, 20],
			}).percent,
		).toBe('mixed')
		expect(
			auditFoundryNumericSample({
				source: 'Production hit 115% while bonus baseline was 15 units.',
				question: 'Verify bonus baseline?',
				operation: 'add',
				operands: [15],
			}).percent,
		).toBe('none')
		expect(
			auditFoundryNumericSample({
				source: 'Cost stood at $50 with a 10% fee.',
				question: 'Apply half-unit adjustment?',
				operation: 'multiply',
				operands: [0.5],
			}).percent,
		).toBe('none')

		// Sync digest, sync chunker, skip-layout extraction, and ASCII/punctuation entity match parity
		expect(computeCanonicalDigestSync({ b: 2, a: 1 })).toHaveLength(64)
		const syncChunks = chunkFoundryTextSync('Alpha paragraph.\n\nBeta paragraph.', 128)
		expect(syncChunks).toHaveLength(1)
		expect(syncChunks[0]?.digest).toHaveLength(64)

		const skippedLayout = await extractRawInputContent(
			buildRawLakeInputFixture({
				key: 'skip-layout-1',
				payload: '| Metric | Value |\n| --- | --- |\n| Cash | 42 |',
				format: 'markdown',
			}),
			buildFoundryIntake(),
			{ layout: false },
		)
		expect(skippedLayout.ok).toBe(true)
		expect(skippedLayout.ok ? skippedLayout.layout.children : undefined).toHaveLength(0)

		expect(
			matchesSealEntityText('Checking brk/0000320193 and AT&T filings', {
				singles: true,
				phrases: false,
				single: (tok) => tok === 'cik:320193',
			}),
		).toBe(true)
		expect(
			matchesSealEntityText('AT&T/0000320193 filing note', {
				singles: true,
				phrases: false,
				single: (tok) => tok === 'at' || tok === 'cik:320193',
			}),
		).toBe(true)
		expect(
			matchesSealEntityText('$AAPL report', {
				singles: true,
				phrases: false,
				single: (tok) => tok === 'aapl',
			}),
		).toBe(true)
		expect(
			matchesSealEntityText('BRK.B filing', {
				singles: true,
				phrases: false,
				single: (tok) => tok === 'brk.b',
			}),
		).toBe(true)
		expect(
			matchesSealEntityText("S&P's index", {
				singles: true,
				phrases: false,
				single: (tok) => tok === 's&p',
			}),
		).toBe(true)
		expect(
			matchesSealEntityText("a--b a..b $& foo& 'foo' 0000320193 a/b's a'b' résumé", {
				singles: true,
				phrases: false,
				single: (tok) => tok === 'résumé',
			}),
		).toBe(true)
		expect(
			matchesSealEntityText("a/b's a'b'", {
				singles: true,
				phrases: false,
				single: (tok) => tok === "a'b",
			}),
		).toBe(true)
		expect(
			matchesSealEntityText('foo foo foo', {
				singles: true,
				phrases: false,
				single: (tok) => tok === 'foo',
			}),
		).toBe(true)
		expect(matchesZoneReleaseShardName('adapter-v1.0+a-00012.jsonl', 'adapter', 'v1.0+a')).toBe(
			true,
		)
		expect(matchesZoneReleaseShardName('adapter-v1.0+a-0012.jsonl', 'adapter', 'v1.0+a')).toBe(
			false,
		)
		expect(
			matchesSealEntityText('AT & T.', {
				singles: false,
				phrases: true,
				phrase: (phrase) => phrase === 'at & t',
			}),
		).toBe(true)
	})

	it('resolves worker entrypoint URLs, strips control tags, and audits feeds against all 7 hardening checks', async () => {
		const tmp = createScratch({ prefix: 'foundry-audit-feed-' })
		disposers.push(() => tmp.destroy())

		expect(resolveWorkerServerModuleURL('file:///C:/pkg/dist/src/server/index.js')).toBe(
			'file:///C:/pkg/dist/src/server/index.js',
		)
		const cjsSiblingDir = join(tmp.path, 'cjs-sibling')
		mkdirSync(cjsSiblingDir, { recursive: true })
		writeFileSync(join(cjsSiblingDir, 'index.js'), 'export {}\n', 'utf8')
		const cjsURL = `file:///${join(cjsSiblingDir, 'index.cjs').replace(/\\/gu, '/')}`
		expect(resolveWorkerServerModuleURL(cjsURL)).toMatch(/\/index\.js$/u)

		expect(stripAuditControlTags('<|bos|>hello world<|im_end|>')).toBe('hello world')
		expect(stripAuditControlTags('<|bos|>hello world<|eos|>')).toBe('hello world')

		const sealedFile = join(tmp.path, 'sealed.txt')
		const sealedPhrase = 'Alpha beta gamma delta epsilon zeta eta theta secret holdout window'
		writeFileSync(sealedFile, sealedPhrase, 'utf8')
		const ledgerFile = join(tmp.path, 'looks.json')
		writeFileSync(ledgerFile, '[]', 'utf8')

		const seal = createSealGuard({ database: join(tmp.path, 'seal.sqlite'), windows: [8] })
		disposers.push(() => seal.close())
		const snap = seal.build({ sealed: [sealedFile], ledgers: [ledgerFile] })

		// 1. Clean sovereign pipeline export passes full audit
		const lakeRoot = join(tmp.path, 'lake')
		const pipeline = createLakePipeline({ shards: { compress: false } })
		await pipeline.ingest({
			release: 'v1',
			root: lakeRoot,
			compress: false,
			seal,
			ledgers: [ledgerFile],
			inputs: [
				buildRawLakeInputFixture({
					key: 'audit-clean-1',
					payload: 'Audited operating cash flow reached 42 million dollars in fiscal 2025.',
				}),
			],
		})
		const exportedFeed = join(tmp.path, 'clean-feed.jsonl')
		await createLakeExporter().export({
			root: lakeRoot,
			release: 'v1',
			out: exportedFeed,
			seal,
			budget: 10_000,
			ledgers: [ledgerFile],
		})
		const cleanReport = await auditFoundryFeed({
			feed: exportedFeed,
			seal,
			ledgers: [ledgerFile],
		})
		expect(cleanReport.passed).toBe(true)
		expect(cleanReport.partial).toBe(false)
		expect(cleanReport.unchanged).toBe(true)
		expect(cleanReport.provenance.valid).toBe(1)
		expect(cleanReport.provenance.unbound).toBe(0)
		expect(cleanReport.seal.present).toBe(1)
		expect(cleanReport.seal.mismatch).toBe(0)

		// Fix 4: --limit partial sample always fails closed
		const partialReport = await auditFoundryFeed({
			feed: exportedFeed,
			seal,
			ledgers: [ledgerFile],
			limit: 1,
		})
		expect(partialReport.partial).toBe(true)
		expect(partialReport.passed).toBe(false)
		expect(partialReport.failures).toContain('partialSample')
		expect(partialReport.unchanged).toBe(true)

		// Fixes 1, 2, 3, 5, 6, 7: prompt/completion/combined seal hits, unbound provenance, missing/zero/mismatch seals, stripped control tags, tabular vs default profile
		const sftPrompt =
			'<|bos|>Prompt Alpha beta gamma delta epsilon zeta eta theta secret holdout window'
		const sftComp = 'Clean short completion.<|im_end|>'
		const boundaryPrompt = 'Alpha beta gamma delta'
		const boundaryComp = 'epsilon zeta eta theta secret holdout window'
		const tabularBody = 'Year   2022   2023\nRev     100    120'
		const baseProv = { source: 'src', licence: 'MIT', generator: 'foundry', date: '2026-12-17' }
		const dirtyRows = [
			JSON.stringify({
				prompt: sftPrompt,
				completion: sftComp,
				seal: snap.digest,
				provenance: {
					...baseProv,
					digest: createHash('sha256').update(`${sftPrompt}\n${sftComp}`, 'utf8').digest('hex'),
				},
			}),
			JSON.stringify({
				prompt: 'Benign prompt line.',
				completion:
					'Completion Alpha beta gamma delta epsilon zeta eta theta secret holdout window',
				seal: '0'.repeat(64),
				provenance: { ...baseProv, digest: '1'.repeat(64) },
			}),
			JSON.stringify({
				prompt: boundaryPrompt,
				completion: boundaryComp,
				provenance: {
					...baseProv,
					digest: createHash('sha256')
						.update(`${boundaryPrompt}\n${boundaryComp}`, 'utf8')
						.digest('hex'),
				},
			}),
			JSON.stringify({
				...buildLakeFeedRow(
					buildLakeShardRowFixture('b'.repeat(64), tabularBody, { seal: snap.digest }),
				),
				provenance: {
					...baseProv,
					digest: createHash('sha256').update(tabularBody, 'utf8').digest('hex'),
				},
			}),
		]
		const dirtyFeedPath = join(tmp.path, 'dirty-feed.jsonl')
		writeFileSync(dirtyFeedPath, `${dirtyRows.join('\n')}\n`, 'utf8')

		const defaultReport = await auditFoundryFeed({
			feed: dirtyFeedPath,
			seal,
			ledgers: [ledgerFile],
			stripped: true,
		})
		expect(defaultReport.passed).toBe(false)
		expect(defaultReport.unchanged).toBe(true)
		expect(defaultReport.seal.hits).toBe(3)
		expect(defaultReport.seal.prompt).toBe(1)
		expect(defaultReport.seal.completion).toBe(1)
		expect(defaultReport.seal.combined).toBe(1)
		expect(defaultReport.seal.missing).toBe(1)
		expect(defaultReport.seal.mismatch).toBe(1)
		expect(defaultReport.provenance.unbound).toBe(1)
		expect(defaultReport.hygiene.raw.hits).toBe(2)
		expect(defaultReport.hygiene.hits).toBe(1)
		expect(defaultReport.hygiene.codes['spacing']).toBe(4)

		const tabularReport = await auditFoundryFeed({
			feed: dirtyFeedPath,
			seal,
			ledgers: [ledgerFile],
			profile: 'tabular',
			stripped: true,
		})
		expect(tabularReport.hygiene.hits).toBe(0)
		expect(tabularReport.hygiene.raw.hits).toBe(1)

		// Fix 6: symlink/junction feed directory & sealed/forbidden path refusal
		const realFeedDir = join(tmp.path, 'real-feed-dir')
		mkdirSync(realFeedDir, { recursive: true })
		writeFileSync(join(realFeedDir, 'clean-feed.jsonl'), readFileSync(exportedFeed, 'utf8'), 'utf8')
		const symlinkFeedDir = join(tmp.path, 'symlink-feed-dir')
		symlinkSync(realFeedDir, symlinkFeedDir, process.platform === 'win32' ? 'junction' : 'dir')
		await expect(
			auditFoundryFeed({ feed: join(symlinkFeedDir, 'clean-feed.jsonl'), seal }),
		).rejects.toThrow(/symlink/i)
		await expect(auditFoundryFeed({ feed: sealedFile, seal })).rejects.toThrow(/sealed/i)
		expect(readFileSync(ledgerFile, 'utf8')).toBe('[]')

		// Q4-3: recordToRow emits content-bound provenance aligned with auditFoundryFeed
		const sampleRecord = await buildFoundryRecordFixture(
			'Verified sovereign record completion passing content-bound provenance audit cleanly.',
			{ prompt: 'Summarize the sovereign record invariant cleanly.' },
		)
		const recordFeedPath = join(tmp.path, 'record-to-row-feed.jsonl')
		writeFileSync(
			recordFeedPath,
			`${JSON.stringify({ ...recordToRow(sampleRecord), seal: snap.digest })}\n`,
			'utf8',
		)
		const recordFeedAudit = await auditFoundryFeed({
			feed: recordFeedPath,
			seal,
			ledgers: [ledgerFile],
		})
		expect(recordFeedAudit.passed).toBe(true)
		expect(recordFeedAudit.provenance.valid).toBe(1)
		expect(recordFeedAudit.provenance.unbound).toBe(0)
		expect(recordFeedAudit.seal.present).toBe(1)
		expect(recordFeedAudit.seal.mismatch).toBe(0)
		expect(recordFeedAudit.unchanged).toBe(true)
	})

	it('audits closed-domain SFT protocol feeds without boilerplate false positives while catching real leaks', async () => {
		const tmp = createScratch({ prefix: 'foundry-audit-boilerplate-' })
		disposers.push(() => tmp.destroy())

		const sealedFile = join(tmp.path, 'sealed.txt')
		const heldPassage = 'Alpha beta gamma delta epsilon zeta eta theta secret holdout window'
		writeFileSync(sealedFile, `${heldPassage}\nabstain true reason conflict\n`, 'utf8')
		const ledgerFile = join(tmp.path, 'looks.json')
		writeFileSync(ledgerFile, '[]', 'utf8')

		const seal = createSealGuard({ database: join(tmp.path, 'seal.sqlite'), windows: [8] })
		disposers.push(() => seal.close())
		const snap = seal.build({ sealed: [sealedFile], ledgers: [ledgerFile], tickers: ['NVDA'] })

		expect(SEAL_BOILERPLATE_ABSTAIN_REASONS).toContain('conflict')
		expect(
			matchesSealBoilerplateLine(
				'Schema: {"abstain":boolean,"serial":number|null,"score":number|null}',
			),
		).toBe(true)
		expect(
			matchesSealBoilerplateLine('Schema: zorquix_flow=num, vonoul_state=enum(east|west)'),
		).toBe(false)
		expect(stripSealBoilerplate('<|bos|>{"abstain":true,"reason":"NVDA"}<|eos|>')).toBe(
			'{"abstain":true,"reason":"NVDA"}',
		)
		expect(
			stripSealBoilerplate(
				'{"abstain":true,"serial":null,"reference":null,"area":null,"noise":null,"hours":null,"district":null,"bonded":null}\nVerdict: abstain<|eos|>',
			),
		).toBe('')
		expect(matchesSealBoilerplateLine('{"abstain":true,"NVDA":null}')).toBe(false)
		expect(matchesSealBoilerplateLine('{"abstain":true,"serial":123}')).toBe(false)
		expect(matchesSealBoilerplateLine('Verdict: met')).toBe(true)
		expect(matchesSealBoilerplateLine('Verdict: conflict')).toBe(false)

		const schemaPrompt = [
			'<|bos|>Schema: {"abstain":boolean,"serial":number|null,"score":number|null,"collateral":boolean|null}',
			'Fields: score=Credit score (points), collateral=Verified collateral (true if present/confirmed, false if absent/negated)',
			'Document 1: Sovereign municipal loan clearance ledger.',
			'Reviewed at the counter on 2026-10-17.',
			'Record:',
		].join('\n')
		const abstainComp = 'Check: score 630 680 differ\n{"abstain":true,"reason":"conflict"}<|eos|>'
		const commitComp = 'Check: none\n{"abstain":false,"serial":7250043}\nVerdict: met<|eos|>'
		const provMeta = { source: 'sov-sft', licence: 'MIT', generator: 'foundry', date: '2026-12-18' }

		const cleanFeedPath = join(tmp.path, 'clean-sft.jsonl')
		const cleanRows = [
			JSON.stringify({
				prompt: schemaPrompt,
				completion: abstainComp,
				seal: snap.digest,
				provenance: {
					...provMeta,
					digest: createHash('sha256')
						.update(`${schemaPrompt}\n${abstainComp}`, 'utf8')
						.digest('hex'),
				},
			}),
			JSON.stringify({
				prompt: schemaPrompt,
				completion: commitComp,
				seal: snap.digest,
				provenance: {
					...provMeta,
					digest: createHash('sha256')
						.update(`${schemaPrompt}\n${commitComp}`, 'utf8')
						.digest('hex'),
				},
			}),
		]
		writeFileSync(cleanFeedPath, `${cleanRows.join('\n')}\n`, 'utf8')

		const cleanReport = await auditFoundryFeed({
			feed: cleanFeedPath,
			seal,
			ledgers: [ledgerFile],
			profile: 'tabular',
			stripped: true,
		})
		expect(cleanReport.passed).toBe(true)
		expect(cleanReport.seal.hits).toBe(0)
		expect(cleanReport.unchanged).toBe(true)

		const smuggledPrompt = [
			'<|bos|>Schema: {"abstain":boolean,"serial":number|null,"score":number|null}',
			'Fields: score=Credit score (points)',
			`Document 1: ${heldPassage}`,
			'Record:',
		].join('\n')
		const leakyFeedPath = join(tmp.path, 'leaky-sft.jsonl')
		const leakyRows = [
			...cleanRows,
			JSON.stringify({
				prompt: smuggledPrompt,
				completion: abstainComp,
				seal: snap.digest,
				provenance: {
					...provMeta,
					digest: createHash('sha256')
						.update(`${smuggledPrompt}\n${abstainComp}`, 'utf8')
						.digest('hex'),
				},
			}),
		]
		writeFileSync(leakyFeedPath, `${leakyRows.join('\n')}\n`, 'utf8')

		const leakyReport = await auditFoundryFeed({
			feed: leakyFeedPath,
			seal,
			ledgers: [ledgerFile],
			profile: 'tabular',
			stripped: true,
		})
		expect(leakyReport.passed).toBe(false)
		expect(leakyReport.seal.hits).toBe(1)
		expect(leakyReport.seal.prompt).toBe(1)
		expect(leakyReport.unchanged).toBe(true)
	})

	it('matches parseLayout against parseLayoutProvenance, audits line separators/duplicate keys/foreign rows, and handles stripSealBoilerplate edge cases', async () => {
		const layoutSamples = [
			'| Metric | 2024 | 2025 |\n| --- | ---: | ---: |\n| Revenue | 100 | 120 |\n| Margin | 18 | 21 |',
			'Metric | 2024 | 2025\nRevenue | 100 | 120\nExpense | 80 | 90',
			'year,revenue,expense\n2024,100,80\n2025,120,90\n\nyear\tassets\tdebt\n2024\t500\t120\n2025\t540\t110',
			'# Operating Summary\n\n- Cash flow rose 14 percent in Q3.\n- Debt maturity remained at 12 years.\n\n## Footnotes\n\n1. Audited reserves exceed minimum threshold of 25 million.',
			'Revenue was 42 million dollars. '.repeat(1200),
		]
		for (const sample of layoutSamples) {
			const direct = parseLayout(sample)
			const [fromProvenance] = parseLayoutProvenance(sample)
			expect(direct).toStrictEqual(fromProvenance)
			expect(collectLayoutTables(direct.children).length).toBe(
				collectLayoutTables(fromProvenance.children).length,
			)
			const raw = buildRawLakeInputFixture({ payload: sample })
			expect(evaluateChunkSignals(raw, 'text', sample, direct)).toStrictEqual(
				evaluateChunkSignals(raw, 'text', sample, fromProvenance),
			)
		}

		const layoutMismatches = Array.from({ length: 10_000 }, (_unused, idx) => {
			if (idx % 2_000 === 0) {
				return 'Revenue was 42 million dollars. '.repeat(1_100)
			}
			switch (idx % 10) {
				case 0:
					return `| Metric | 2024 | 2025 |\n| --- | ---: | ---: |\n| Rev${String(idx)} | ${String(100 + idx)} | ${String(120 + idx)} |\n| Margin | ${String(18 + (idx % 10))} | ${String(21 + (idx % 10))} |`
				case 1:
					return `Metric | 2024 | 2025\nRev${String(idx)} | ${String(50 + idx)} | ${String(70 + idx)}\nCost${String(idx)} | ${String(20 + idx)} | ${String(30 + idx)}`
				case 2:
					return `year,revenue,expense\n2024,${String(100 + idx)},${String(80 + idx)}\n2025,${String(120 + idx)},${String(90 + idx)}`
				case 3:
					return `year\tassets\tdebt\n2024\t${String(500 + idx)}\t${String(120 + idx)}\n2025\t${String(540 + idx)}\t${String(110 + idx)}`
				case 4:
					return `Metric      2024    2025\nRevenue     ${String(100 + (idx % 900))}     ${String(120 + (idx % 900))}\nMargin       ${String(18 + (idx % 50))}      ${String(21 + (idx % 50))}`
				case 5:
					return `Alpha\nBeta\n\n${String(10 + idx)}\n${String(20 + idx)}`
				case 6:
					return `Status\nActive ${String(idx)}`
				case 7:
					return `Metric ${String(idx)}: ${String(42 + (idx % 99))} USD`
				case 8:
					return `- Item ${String(idx)} rose ${String(idx % 30)} percent.\n  1. Subnote ${String(idx)} stayed above ${String(10 + (idx % 20))}.\n- Item ${String(idx + 1)} held steady.`
				default:
					return `# Section ${String(idx)}\n\nParagraph ${String(idx)} recorded ${String(100 + idx)} dollars in reserves.\n\n## Detail ${String(idx)}\n\nMargin was ${String(10 + (idx % 40))} percent.`
			}
		})
			.map((sample, idx) => ({ sample, idx }))
			.filter(({ sample }) => {
				const direct = parseLayout(sample)
				const [fromProvenance] = parseLayoutProvenance(sample)
				const tablesMatch =
					collectLayoutTables(direct.children).length ===
					collectLayoutTables(fromProvenance.children).length
				const raw = buildRawLakeInputFixture({ payload: sample })
				const signalsMatch = isDeepStrictEqual(
					evaluateChunkSignals(raw, 'text', sample, direct),
					evaluateChunkSignals(raw, 'text', sample, fromProvenance),
				)
				return !tablesMatch || !signalsMatch
			})
			.map(({ idx }) => idx)
		expect(layoutMismatches).toStrictEqual([])

		expect(stripSealBoilerplate('Alpha line\r\n\r\nBeta line\r\n')).toBe('Alpha line\nBeta line')
		expect(stripSealBoilerplate('ab\u017ftain')).toBe('ab\u017ftain')
		expect(stripSealBoilerplate('Chec\u212a: none')).toBe('Chec\u212a: none')
		expect(stripSealBoilerplate('{"\\u0061bstain":true,"reason":"missing"}')).toBe('')

		const targetSingles = new Set(['aapl', 'brk.b', 'cik:320193'])
		const targetPhrases = new Set(['acme corp', 'alpha beta'])
		const hintMismatches = Array.from({ length: 500 }, (_unused, idx) => {
			const seedA = (Math.imul(idx + 1, 1_103_515_245) + 12_345) >>> 0
			const seedB = (Math.imul(seedA ^ 0x9e3779b9, 0x85ebca6b) + 1) >>> 0
			const seedC = (Math.imul(seedB ^ 0xc2b2ae35, 0x27d4eb2f) + 1) >>> 0
			const pool = [
				'<|bos|>',
				'<|eos|>',
				'<|im_end|>',
				'JSON:',
				'Output JSON:',
				'Record:',
				'Verdict: abstain',
				'Verdict: met',
				'Fields: a, b',
				'Check: none',
				'Schema: {"a":string}',
				'{"abstain":true,"reason":"missing"}',
				'{"abstain":true,"reason":"conflict","note":"AAPL alpha beta"}',
				'{"\\u0061bstain":true,"reason":"none"}',
				'ab\u017ftain',
				'\u017fchema: {"a":string}',
				'Chec\u212a: none',
				'Quarterly AAPL revenue grew cleanly.',
				'BRK.B and Acme Corp reported steady reserves.',
				'CIK 0000320193 disclosed alpha beta liquidity.',
				'Municipal bond coverage remained steady.',
			]
			const joiners = ['\n', '\r\n', '\n\n', '\n  \n', '\r\n\r\n', '\r']
			const count = 1 + (seedA % 4)
			const parts = Array.from({ length: count }, (_partUnused, partIdx) => {
				const hash = Math.imul(seedB + partIdx * 2_654_435_761, 0x45d9f3b) >>> 0
				return pool[hash % pool.length] ?? ''
			})
			const joiner = joiners[seedC % joiners.length] ?? '\n'
			return `${parts.join(joiner)}${(seedA & 8) === 0 ? '\r\n' : ''}`
		})
			.map((sample, idx) => ({ sample, idx }))
			.filter(({ sample }) => {
				const withHint = foldSealTypography(
					SEAL_BOILERPLATE_HINT_PATTERN.test(sample) ? stripSealBoilerplate(sample) : sample,
				)
				const withoutHint = foldSealTypography(stripSealBoilerplate(sample))
				const withWords = extractNormalizedWords(withHint)
				const withoutWords = extractNormalizedWords(withoutHint)
				const wordsMatch = isDeepStrictEqual(withWords, withoutWords)
				const entityMatch =
					matchesSealEntityText(
						withHint,
						Object.freeze({
							singles: true,
							phrases: true,
							words: withWords,
							single(candidate: string) {
								return targetSingles.has(candidate)
							},
							phrase(phrase: string) {
								return targetPhrases.has(phrase)
							},
						}),
					) ===
					matchesSealEntityText(
						withoutHint,
						Object.freeze({
							singles: true,
							phrases: true,
							words: withoutWords,
							single(candidate: string) {
								return targetSingles.has(candidate)
							},
							phrase(phrase: string) {
								return targetPhrases.has(phrase)
							},
						}),
					)
				return !wordsMatch || !entityMatch
			})
			.map(({ idx }) => idx)
		expect(hintMismatches).toStrictEqual([])

		const tmp = createScratch({ prefix: 'foundry-audit-w3c-' })
		disposers.push(() => tmp.destroy())

		const sealedFile = join(tmp.path, 'sealed.txt')
		writeFileSync(
			sealedFile,
			'Alpha beta gamma delta epsilon zeta eta theta secret holdout window',
			'utf8',
		)
		const ledgerFile = join(tmp.path, 'looks.json')
		writeFileSync(ledgerFile, '[]', 'utf8')
		const seal = createSealGuard({ database: join(tmp.path, 'seal.sqlite'), windows: [8] })
		disposers.push(() => seal.close())
		const snap = seal.build({ sealed: [sealedFile], ledgers: [ledgerFile] })
		const provMeta = { source: 'src', licence: 'MIT', generator: 'foundry', date: '2026-12-18' }

		const sepText = 'Alpha revenue\u2028beta margin\u2029gamma cash flow.'
		const sepLine = JSON.stringify({
			text: sepText,
			seal: snap.digest,
			provenance: {
				...provMeta,
				digest: createHash('sha256').update(sepText, 'utf8').digest('hex'),
			},
		})
		expect(sepLine.includes('\u2028')).toBe(true)
		expect(sepLine.includes('\u2029')).toBe(true)
		const sepFeed = join(tmp.path, 'line-sep.jsonl')
		writeFileSync(sepFeed, `${sepLine}\n`, 'utf8')
		const sepReport = await auditFoundryFeed({ feed: sepFeed, seal, ledgers: [ledgerFile] })
		expect(sepReport.rows.total).toBe(1)
		expect(sepReport.rows.malformed).toBe(0)
		expect(sepReport.passed).toBe(true)

		const crTextA = 'First sovereign row before lone carriage return.'
		const crTextB = 'Second sovereign row after lone carriage return.'
		const crRowA = JSON.stringify({
			text: crTextA,
			seal: snap.digest,
			provenance: {
				...provMeta,
				digest: createHash('sha256').update(crTextA, 'utf8').digest('hex'),
			},
		})
		const crRowB = JSON.stringify({
			text: crTextB,
			seal: snap.digest,
			provenance: {
				...provMeta,
				digest: createHash('sha256').update(crTextB, 'utf8').digest('hex'),
			},
		})
		const loneCrFeed = join(tmp.path, 'lone-cr.jsonl')
		writeFileSync(loneCrFeed, `${crRowA}\r${crRowB}\n`, 'utf8')
		const loneCrReport = await auditFoundryFeed({ feed: loneCrFeed, seal, ledgers: [ledgerFile] })
		expect(loneCrReport.rows.malformed).toBeGreaterThan(0)
		expect(loneCrReport.passed).toBe(false)

		const dupFeed = join(tmp.path, 'dup-key.jsonl')
		writeFileSync(
			dupFeed,
			`{"text":"a","text":"b","seal":"${snap.digest}","provenance":${JSON.stringify({
				...provMeta,
				digest: createHash('sha256').update('b', 'utf8').digest('hex'),
			})}}\n`,
			'utf8',
		)
		const dupReport = await auditFoundryFeed({ feed: dupFeed, seal, ledgers: [ledgerFile] })
		expect(dupReport.rows.malformed).toBeGreaterThan(0)
		expect(dupReport.passed).toBe(false)

		const foreignText = 'Consolidated report summary \u6771\u4eac\u96fb\u529b revenue disclosure.'
		const foreignFeed = join(tmp.path, 'foreign.jsonl')
		writeFileSync(
			foreignFeed,
			`${JSON.stringify({
				text: foreignText,
				seal: snap.digest,
				provenance: {
					...provMeta,
					digest: createHash('sha256').update(foreignText, 'utf8').digest('hex'),
				},
			})}\n`,
			'utf8',
		)
		const foreignReport = await auditFoundryFeed({ feed: foreignFeed, seal, ledgers: [ledgerFile] })
		expect(foreignReport.hygiene.foreign).toBe(1)
		expect(foreignReport.hygiene.raw.foreign).toBe(1)
		expect(foreignReport.hygiene.codes['foreign']).toBe(1)
		expect(foreignReport.hygiene.hits).toBe(0)
		expect(foreignReport.hygiene.raw.hits).toBe(0)
		expect(foreignReport.passed).toBe(true)
	}, 30_000)

	it('throws FoundryError with SEAL code when the seal vault is rebuilt mid-audit under high recheck', async () => {
		const tmp = createScratch({ prefix: 'foundry-audit-p14-' })
		disposers.push(() => tmp.destroy())

		const sealedA = join(tmp.path, 'sealed-a.txt')
		const sealedB = join(tmp.path, 'sealed-b.txt')
		writeFileSync(
			sealedA,
			'Confidential alpha audit sentence spanning more than eight tokens.',
			'utf8',
		)
		writeFileSync(
			sealedB,
			'Confidential beta replacement audit sentence spanning more than eight tokens.',
			'utf8',
		)
		const ledgerFile = join(tmp.path, 'looks.json')
		writeFileSync(ledgerFile, '[]', 'utf8')

		const dbPath = join(tmp.path, 'seal.sqlite')
		const keyPath = join(tmp.path, 'seal.key')
		const sealA = createSealGuard({ database: dbPath, key: keyPath, windows: [8], recheck: 60_000 })
		const sealB = createSealGuard({ database: dbPath, key: keyPath, windows: [8] })
		disposers.push(
			() => sealA.close(),
			() => sealB.close(),
		)
		const snapA = sealA.build({ sealed: [sealedA], ledgers: [ledgerFile] })
		const rowText = 'Quarterly sovereign liquidity disclosure remained clean and verifiable.'
		const rowLine = JSON.stringify({
			text: rowText,
			seal: snapA.digest,
			provenance: {
				source: 'src',
				licence: 'MIT',
				generator: 'foundry',
				date: '2026-12-18',
				digest: createHash('sha256').update(rowText, 'utf8').digest('hex'),
			},
		})
		const feedPath = join(tmp.path, 'drift.jsonl')
		writeFileSync(feedPath, `${rowLine}\n${rowLine}\n`, 'utf8')

		const driftState = { rebuilt: false }
		const auditError: unknown = await auditFoundryFeed({
			feed: feedPath,
			ledgers: [ledgerFile],
			seal: Object.freeze({
				get digest() {
					return sealA.digest
				},
				get database() {
					return sealA.database
				},
				get key() {
					return sealA.key
				},
				build(buildInput: SealBuildInput) {
					return sealA.build(buildInput)
				},
				snapshot() {
					return sealA.snapshot()
				},
				guard(targetPath: string) {
					sealA.guard(targetPath)
				},
				scan(candidate: string) {
					if (!driftState.rebuilt) {
						driftState.rebuilt = true
						sealB.build({ sealed: [sealedB], ledgers: [ledgerFile] })
					}
					return sealA.scan(candidate)
				},
				ledgers(
					paths?: readonly string[],
					baseline?: Readonly<Record<string, string | undefined>>,
				) {
					return sealA.ledgers(paths, baseline)
				},
				close() {
					sealA.close()
				},
			}),
		}).then(
			() => undefined,
			(error: unknown) => error,
		)
		expect(driftState.rebuilt).toBe(true)
		expect(auditError).toBeInstanceOf(FoundryError)
		expect(auditError).toMatchObject({ code: 'SEAL' })
	})

	it('matches computeFastMinHashFromWords bit-for-bit against computeMinHashSignature', () => {
		const samples = [
			'',
			'   \t\n  ',
			'one two three',
			'alpha beta gamma delta epsilon',
			'Operating income rose by fourteen percent during fiscal quarter three across regulated segments.',
			'Café naïve résumé 日本語 テスト 한국어 12345 — dash’s quote!',
			'export function add(left: number, right: number): number { return left + right }',
		]
		for (const sample of samples) {
			const cached = extractCachedNormalizedWords(sample)
			expect(computeFastMinHashFromWords(cached.words, cached.isAscii)).toStrictEqual(
				computeMinHashSignature(sample),
			)
		}
		// Repeat lookup hits the 8-slot cache and stays identical.
		const again = extractCachedNormalizedWords(samples[4] ?? '')
		expect(computeFastMinHashFromWords(again.words, again.isAscii)).toStrictEqual(
			computeMinHashSignature(samples[4] ?? ''),
		)
	})

	it('writes identical zstd frames for any write size or concurrency and removes aborted output', async () => {
		const tmp = createScratch({ prefix: 'foundry-helpers-zstd-' })
		disposers.push(() => tmp.destroy())
		const raw = Buffer.from(
			Array.from({ length: 4000 }, (_, idx) => `${String(idx)} é ${String(idx * 31)}\n`).join(''),
		)
		const sourcePath = join(tmp.path, 'raw.jsonl')
		writeFileSync(sourcePath, raw)
		const whole = await compressZstdFrames(sourcePath, join(tmp.path, 'whole.zst'), {
			block: 4096,
			concurrency: 1,
		})

		const splitPath = join(tmp.path, 'split.zst')
		const split = openZstdFrameWriter(splitPath, { block: 4096, concurrency: 8 })
		// Refilling one buffer proves that the writer keeps its own copy.
		const scratch = Buffer.alloc(777)
		for (let offset = 0; offset < raw.byteLength; offset += scratch.byteLength) {
			const copied = raw.copy(scratch, 0, offset)
			await split.write(scratch.subarray(0, copied))
		}
		expect(await split.finish()).toStrictEqual(whole)
		await expect(split.write('late')).rejects.toThrow(/already finished/i)
		const written = readFileSync(splitPath)
		expect(whole.bytes).toBe(written.byteLength)
		expect(whole.digest).toBe(createHash('sha256').update(written).digest('hex'))
		expect(zstdDecompressSync(written).equals(raw)).toBe(true)

		const emptyPath = join(tmp.path, 'empty.zst')
		const empty = await openZstdFrameWriter(emptyPath).finish()
		expect(empty.bytes).toBeGreaterThan(0)
		expect(zstdDecompressSync(readFileSync(emptyPath)).byteLength).toBe(0)

		const abortedPath = join(tmp.path, 'aborted.zst')
		const aborted = openZstdFrameWriter(abortedPath, { block: 4096 })
		await aborted.write(raw)
		await aborted.abort()
		expect(existsSync(abortedPath)).toBe(false)
		await expect(aborted.finish()).rejects.toThrow(/abort/i)
		await expect(
			compressZstdFrames(sourcePath, abortedPath, { signal: AbortSignal.abort() }),
		).rejects.toThrow(/abort/i)
		await expect(compressZstdFrames(join(tmp.path, 'none'), abortedPath)).rejects.toThrow(/ENOENT/)
		expect(existsSync(abortedPath)).toBe(false)

		// An existing file is refused and left in place.
		await expect(compressZstdFrames(sourcePath, splitPath)).rejects.toThrow(/EEXIST/)
		expect(readFileSync(splitPath).equals(written)).toBe(true)
		for (const options of [{ level: 23 }, { block: 0 }, { concurrency: 0 }, { concurrency: 33 }]) {
			expect(() => openZstdFrameWriter(abortedPath, options)).toThrow(FoundryError)
		}
		expect(() => openZstdFrameWriter(' ')).toThrow(FoundryError)
	})

	it('accepts the runtime zstd decoder because it reads every frame and refuses truncation', () => {
		expect(supportsZstdFrames()).toBe(true)
		expect(() => assertZstdFrames('ShardStore.read')).not.toThrow()
	})

	it.each<{ readonly decoder: string; readonly decode: ZstdDecodeFunction }>([
		{
			decoder: 'first-frame-only',
			// Cuts the input where the second frame opens with the RFC 8878 magic number.
			decode: (data) =>
				zstdDecompressSync(
					data.subarray(0, Buffer.from(data).indexOf(Buffer.from([0x28, 0xb5, 0x2f, 0xfd]), 4)),
				),
		},
		{
			decoder: 'output-dropping',
			// Refuses truncation, so only the content comparison can refuse this decoder.
			decode: (data) => zstdDecompressSync(data).subarray(0, 12),
		},
		{
			decoder: 'truncation-tolerant',
			decode: (data) => zstdDecompressSync(data, { finishFlush: zlibConstants.ZSTD_e_flush }),
		},
		{
			decoder: 'always-throwing',
			decode: (data) => zstdDecompressSync(data.subarray(1)),
		},
	])('refuses the $decoder zstd decoder with the door and runtime in context', ({ decode }) => {
		expect(supportsZstdFrames(decode)).toBe(false)
		const outcome = attempt(() => assertZstdFrames('ShardStore.read', decode))
		const error = outcome.success ? undefined : outcome.error
		expect(error).toBeInstanceOf(FoundryError)
		expect(error).toMatchObject({
			code: 'ARCHIVE',
			context: { door: 'ShardStore.read', node: process.versions.node },
		})
		expect(String(error)).toContain('ShardStore.read')
		expect(String(error)).toContain(process.versions.node)
		expect(String(error)).toContain('Run on Node 24.22.0 or later')
	})

	it('enforces assertSovereignOutboundAllowlist and assembleChunkRecords origin/verifier/tier rules', async () => {
		const validBase = {
			zone: 'sovereign' as const,
			origin: 'human' as const,
			eligible: true,
			revoked: false,
			depth: 0,
			licence: 'MIT',
			evidence: 'Repository LICENSE',
			attribution: 'Orkestrel',
			path: 'sovereign-lake/v7/shards/part-00000.jsonl.zst',
		}
		expect(() => assertSovereignOutboundAllowlist(validBase)).not.toThrow()
		expect(() =>
			assertSovereignOutboundAllowlist({ ...validBase, origin: 'symbolic' }),
		).not.toThrow()
		expect(() => assertSovereignOutboundAllowlist({ ...validBase, origin: 'model' })).toThrow(
			FoundryError,
		)
		expect(() => assertSovereignOutboundAllowlist({ ...validBase, depth: 1 })).toThrow(FoundryError)
		expect(() => assertSovereignOutboundAllowlist({ ...validBase, zone: 'adapter' })).toThrow(
			FoundryError,
		)
		expect(() => assertSovereignOutboundAllowlist({ ...validBase, eligible: false })).toThrow(
			FoundryError,
		)
		expect(() => assertSovereignOutboundAllowlist({ ...validBase, revoked: true })).toThrow(
			FoundryError,
		)
		expect(() =>
			assertSovereignOutboundAllowlist({ ...validBase, licence: 'CC-BY-SA-4.0' }),
		).toThrow(FoundryError)
		expect(() =>
			assertSovereignOutboundAllowlist({ ...validBase, path: 'qwen35-4b-adapter-v9a-train.jsonl' }),
		).toThrow(FoundryError)
		expect(() =>
			assertSovereignOutboundAllowlist({ ...validBase, path: 'rephrase/v2/manifest.json' }),
		).toThrow(FoundryError)

		const sourceRecord = {
			id: '1'.repeat(64),
			name: 'unit-source',
			locator: 'https://example.org/corpus',
			digest: '2'.repeat(64),
			date: '2026-12-21',
			publisher: 'Orkestrel',
			licence: 'MIT',
			evidence: 'Repository LICENSE',
			attribution: 'Orkestrel',
			verified: true,
		}
		const baseRaw = buildRawLakeInputFixture({ key: 'tier-test' })
		const missingOriginRaw = {
			key: baseRaw.key,
			source: baseRaw.source,
			domain: 'finance',
			language: 'en',
			payload: baseRaw.payload,
			licence: baseRaw.licence,
		}
		const commonParams = {
			sourceRecord,
			format: 'markdown' as const,
			zone: 'sovereign' as const,
			eligible: true,
			sealedDigest: '3'.repeat(64),
			cleanedText: 'Verified text payload.',
			chunkIndex: 0,
			chunkCount: 1,
			chunkDigest: '4'.repeat(64),
			parentDigest: '5'.repeat(64),
			piiReplacements: 0,
			hygiene: { status: 'clean' as const, total: 0, score: 1 },
			signals: evaluateChunkSignals(baseRaw, 'markdown', 'Verified text payload.', undefined),
			tokenCount: 4,
			tokenMode: 'estimated' as const,
			nowIso: '2026-12-21T00:00:00.000Z',
		}
		await expect(assembleChunkRecords({ ...commonParams, raw: missingOriginRaw })).rejects.toThrow(
			/origin/i,
		)
		const unverifiedModel = await assembleChunkRecords({
			...commonParams,
			raw: { ...baseRaw, origin: 'model' },
		})
		expect(unverifiedModel.document.tier).toBe('synthetic')
		expect(unverifiedModel.document.taxonomy.origin).toBe('model')
		expect(unverifiedModel.document.taxonomy.verifier).toBeUndefined()

		for (const verifier of ['compiler', 'executor', 'validator', 'replay'] as const) {
			const verifiedModel = await assembleChunkRecords({
				...commonParams,
				raw: { ...baseRaw, origin: 'model', verifier },
			})
			expect(verifiedModel.document.tier).toBe('verified')
			expect(verifiedModel.document.taxonomy.verifier).toBe(verifier)
			expect(verifiedModel.shardRow.verifier).toBe(verifier)
		}
	})

	it('measures payload bytes in UTF-8 and answers 0 for a value that is no payload', () => {
		expect(measurePayloadBytes('réseau')).toBe(7)
		expect(measurePayloadBytes(new Uint8Array(5))).toBe(5)
		expect(measurePayloadBytes(undefined)).toBe(0)
		expect(measurePayloadBytes({ length: 9 })).toBe(0)
	})

	it('counts answered lookups as hits and the rest as misses', () => {
		expect(computeCacheCounts([true, false, true])).toStrictEqual({ hits: 2, misses: 1 })
		expect(computeCacheCounts([])).toStrictEqual({ hits: 0, misses: 0 })
	})

	it('reads a processor clock that never decreases and advances while the thread spins', () => {
		const readings = Array.from({ length: 50 }, () => readProcessorTime())
		expect(readings.every((reading) => Number.isFinite(reading) && reading >= 0)).toBe(true)
		expect(readings.toSorted((left, right) => left - right)).toStrictEqual(readings)
		const before = readProcessorTime()
		burnProcessorTime(1)
		expect(readProcessorTime()).toBeGreaterThan(before)
	})

	it.each([
		[1, 2],
		[2, 2],
		[3, 2],
		[4, 3],
	])('takes the table entry for processor count %i', (parallelism, expected) => {
		expect(computePipelineWorkers(parallelism)).toBe(expected)
	})

	it.each([5, 8, 9, 64])('takes the limit of 8 for processor count %i', (parallelism) => {
		expect(computePipelineWorkers(parallelism)).toBe(8)
	})

	it.each([0, -1, Number.NaN, 2.5, Number.POSITIVE_INFINITY])(
		'takes the entry for 1 processor for the malformed count %s',
		(parallelism) => {
			expect(computePipelineWorkers(parallelism)).toBe(2)
		},
	)

	// At least 2: a default of 1 would move a pooled run to the calling thread.
	it.each(PIPELINE_WORKER_DEFAULTS.map((entry, index) => ({ processors: index + 1, entry })))(
		'admits the entry for processor count $processors as a pooled worker count',
		({ entry }) => {
			expect(isPipelineWorkerCount(entry)).toBe(true)
			expect(entry).toBeGreaterThanOrEqual(2)
			expect(entry).toBeLessThanOrEqual(PIPELINE_WORKER_DEFAULT_LIMIT)
		},
	)

	it('holds four frozen default entries', () => {
		expect(Object.isFrozen(PIPELINE_WORKER_DEFAULTS)).toBe(true)
		expect(PIPELINE_WORKER_DEFAULTS).toHaveLength(4)
	})

	it('embeds the installed interpret and markdown versions in the signals version', () => {
		expect(FOUNDRY_SIGNALS_VERSION.split('+')[1]).toBe(
			`interpret.${interpretManifest.version}.markdown.${markdownManifest.version}`,
		)
		expect(manifest.dependencies['@orkestrel/interpret']).toBe(`^${interpretManifest.version}`)
		expect(manifest.dependencies['@orkestrel/markdown']).toBe(`^${markdownManifest.version}`)
	})

	it('admits one version for every ecosystem range that decides a signal reading', () => {
		const ranges = [
			Object.entries(manifest.dependencies).filter(
				([name]) => name === '@orkestrel/interpret' || name === '@orkestrel/markdown',
			),
			Object.entries(interpretManifest.dependencies),
			Object.entries(markdownManifest.dependencies),
		]
			.flat()
			.filter(([name]) => name.startsWith('@orkestrel/'))
		expect(ranges.map(([name]) => name)).toStrictEqual(
			expect.arrayContaining([
				'@orkestrel/interpret',
				'@orkestrel/markdown',
				'@orkestrel/contract',
				'@orkestrel/reason',
				'@orkestrel/html',
			]),
		)
		expect(
			ranges.filter(([, range]) => !/^(?:\^0\.0\.\d+|\d+\.\d+\.\d+)$/u.test(range)),
		).toStrictEqual([])
	})

	it('keeps the pinned signal readings in both modes under the recorded signals version', () => {
		const readings = FOUNDRY_SIGNAL_MODES.flatMap((mode) =>
			signalsCorpus.cases.flatMap((entry) => {
				const text =
					`${entry.head ?? ''}${entry.body.repeat(entry.repeat ?? 1)}${entry.tail ?? ''}`.slice(
						0,
						entry.limit,
					)
				const raw = {
					...buildRawLakeInputFixture({ payload: text }),
					domain: entry.domain ?? 'finance',
					origin: isFoundryOrigin(entry.origin) ? entry.origin : 'human',
					...(isLakeStructure(entry.structure) ? { structure: entry.structure } : {}),
				}
				return isLakeSourceFormat(entry.format)
					? [[mode, entry.load, evaluateChunkSignals(raw, entry.format, text, undefined, mode)]]
					: []
			}),
		)
		expect(readings).toHaveLength(signalsCorpus.cases.length * FOUNDRY_SIGNAL_MODES.length)
		expect(
			{ version: FOUNDRY_SIGNALS_VERSION, digest: computeCanonicalDigestSync(readings) },
			'A signal reading moved: raise the revision before the "+" in FOUNDRY_SIGNALS_VERSION, then record the digest of the moved readings beside it.',
		).toStrictEqual({
			version: '1.0.0+interpret.0.0.55.markdown.0.0.42',
			digest: '0343b31ffbb0bf998fb9b61404f3ab3d99939794088cb56f0a512800a2d93264',
		})
	})

	it.each<{
		readonly label: string
		readonly versions: Partial<LakeReleaseManifest['versions']>
		readonly stored: LakeSignalMode
		readonly digest: string
		readonly active: LakeSignalMode
		readonly hygiene: boolean
		readonly signals: boolean
	}>([
		{
			label: 'every release input matches',
			versions: {},
			stored: 'full',
			digest: 'd'.repeat(64),
			active: 'full',
			hygiene: true,
			signals: true,
		},
		{
			label: 'the catalog digest differs',
			versions: {},
			stored: 'full',
			digest: 'e'.repeat(64),
			active: 'full',
			hygiene: false,
			signals: false,
		},
		{
			label: 'the stored hygiene version differs',
			versions: { hygiene: '0.0.1' },
			stored: 'full',
			digest: 'd'.repeat(64),
			active: 'full',
			hygiene: false,
			signals: true,
		},
		{
			label: 'the stored signals version differs only in an upstream version',
			versions: { signals: FOUNDRY_SIGNALS_VERSION.replace(/\d+$/u, '0') },
			stored: 'full',
			digest: 'd'.repeat(64),
			active: 'full',
			hygiene: true,
			signals: false,
		},
		{
			label: 'the stored mode is fast',
			versions: {},
			stored: 'fast',
			digest: 'd'.repeat(64),
			active: 'full',
			hygiene: true,
			signals: false,
		},
		{
			label: 'the active mode is fast',
			versions: {},
			stored: 'full',
			digest: 'd'.repeat(64),
			active: 'fast',
			hygiene: true,
			signals: false,
		},
		{
			label: 'both modes are fast',
			versions: {},
			stored: 'fast',
			digest: 'd'.repeat(64),
			active: 'fast',
			hygiene: true,
			signals: false,
		},
		{
			label: 'the stored pii version differs',
			versions: { pii: '0.0.1' },
			stored: 'full',
			digest: 'd'.repeat(64),
			active: 'full',
			hygiene: true,
			signals: true,
		},
	])(
		'offers hygiene $hygiene and signals $signals when $label',
		({ versions, stored, digest, active, hygiene, signals }) => {
			const base = buildFoundryReleaseManifestFixture()
			expect(base.catalog.digest).toBe('d'.repeat(64))
			expect(
				resolveRecleanPrior({
					manifest: {
						...base,
						versions: {
							pii: FOUNDRY_PII_VERSION,
							hygiene: FOUNDRY_HYGIENE_VERSION,
							signals: FOUNDRY_SIGNALS_VERSION,
							...versions,
						},
						signals: stored,
					},
					digest,
					signals: active,
				}),
			).toStrictEqual({ hygiene, signals })
		},
	)

	it('offers hygiene only and refuses signals prior for a legacy manifest without signals fields', () => {
		const { signals: _mode, ...modeless } = buildFoundryReleaseManifestFixture()
		const legacy: LakeReleaseManifest = {
			...modeless,
			versions: {
				pii: FOUNDRY_PII_VERSION,
				hygiene: FOUNDRY_HYGIENE_VERSION,
			},
		}
		expect(
			resolveRecleanPrior({
				manifest: legacy,
				digest: legacy.catalog.digest,
				signals: 'full',
			}),
		).toStrictEqual({ hygiene: true, signals: false })
	})

	it('builds a prior from the stored values of the offered parts alone', async () => {
		const document = await buildLakeDocumentFixture('a'.repeat(64), 'sovereign-00000')
		const key = {
			content: document.digests.content,
			format: document.taxonomy.format,
			origin: document.taxonomy.origin,
			structure: document.taxonomy.structure,
		}
		const signals = {
			modality: document.taxonomy.modality,
			metrics: document.metrics,
			signals: document.signals,
			signature: document.digests.signature,
		}
		const both = buildLakeCleanPrior(document, { hygiene: true, signals: true })
		expect(both).toStrictEqual({ ...key, hygiene: document.hygiene, signals })
		expect(isLakeCleanPrior(both)).toBe(true)
		expect(buildLakeCleanPrior(document, { hygiene: true, signals: false })).toStrictEqual({
			...key,
			hygiene: document.hygiene,
		})
		expect(buildLakeCleanPrior(document, { hygiene: false, signals: true })).toStrictEqual({
			...key,
			signals,
		})
		expect(buildLakeCleanPrior(document, { hygiene: false, signals: false })).toBeUndefined()
	})

	it('streams the stored prior with each release input only for the offered parts', async () => {
		const tmp = createScratch({ prefix: 'foundry-hlp-prior-' })
		disposers.push(() => tmp.destroy())
		const sealedPath = join(tmp.path, 'sealed.txt')
		writeFileSync(sealedPath, 'Sealed record excluding overlapping prose spans cleanly.')
		const seal = createSealGuard({ database: join(tmp.path, 'seal.sqlite') })
		disposers.push(() => seal.close())
		seal.build({ sealed: [sealedPath], ledgers: [] })
		const root = join(tmp.path, 'lake')
		const release = await createLakePipeline({ workers: 1, shards: { compress: false } }).ingest({
			release: 'v1',
			root,
			inputs: ['Harbor tonnage reached 42 units.', 'Orchard yields fell in the north.'].map(
				(payload, index) => buildRawLakeInputFixture({ key: `row-${String(index)}`, payload }),
			),
			seal,
			compress: false,
		})
		const { directory, catalog: path } = resolveZonePaths(root, 'v1').sovereign
		const catalog = createCatalogStore({ zone: 'sovereign', path, readonly: true })
		disposers.push(() => catalog.close())
		catalog.open()
		const scratch = createRecleanScratchIndex(join(tmp.path, 'scratch.sqlite'))
		disposers.push(() => scratch.close())
		const documents = catalog.query({})
		scratch.add(
			documents.map((document) => ({
				id: document.id,
				source: document.source,
				proof: document.proof,
				subdomain: document.taxonomy.subdomain,
				content: document.digests.content,
				tables: document.metrics.tables,
				revoked: document.revoked,
			})),
		)
		const params = {
			shards: release.sovereign?.shards ?? [],
			sourceDir: directory,
			shardReader: createShardStore({ compress: false }),
			catalog,
			scratch,
		}
		const parts = { hygiene: true, signals: true }
		const offered = await collect(iterateReleaseInputs({ ...params, prior: parts }))
		expect(new Map(offered.map((input) => [input.key, input.prior]))).toStrictEqual(
			new Map(documents.map((document) => [document.key, buildLakeCleanPrior(document, parts)])),
		)
		expect(offered).toHaveLength(2)
		const withheld = [
			...(await collect(iterateReleaseInputs(params))),
			...(await collect(
				iterateReleaseInputs({ ...params, prior: { hygiene: false, signals: false } }),
			)),
		]
		expect(withheld).toHaveLength(4)
		expect(withheld.filter((input) => Object.hasOwn(input, 'prior'))).toHaveLength(0)
	})

	it('keeps the pinned hygiene readings across text, code, and csv under the recorded hygiene version', () => {
		const readings = hygieneCorpus.cases.map((entry) => [
			entry.load,
			evaluateChunkHygiene(entry.text, 'text'),
			evaluateChunkHygiene(entry.text, 'code'),
			evaluateChunkHygiene(entry.text, 'csv'),
		])
		expect(
			{ version: FOUNDRY_HYGIENE_VERSION, digest: computeCanonicalDigestSync(readings) },
			'A hygiene reading moved: raise FOUNDRY_HYGIENE_VERSION, then record the digest of the moved readings beside it.',
		).toStrictEqual({
			version: '1.4.0',
			digest: '8a1d653c9c1732c5a8728079a92d4155f7b26530f4de3065396dc22a2ad33903',
		})
	})
})
