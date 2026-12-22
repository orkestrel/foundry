import { captureError } from '@orkestrel/test'
import { createScratch } from '@orkestrel/test/server'
import { mkdirSync, rmSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { attempt } from '@orkestrel/contract'
import { createSQLiteDatabase } from '@orkestrel/sqlite'
import { FOUNDRY_APPLICATION_IDS, FOUNDRY_ZERO_DIGEST, isFoundryError } from '@src/core'
import {
	buildExportProjectionSQL,
	buildZoneCatalogDDL,
	CatalogStore,
	DEFAULT_CATALOG_SCHEMA_VERSION,
	FOUNDRY_SIGNALS_VERSION,
} from '@src/server'
import {
	buildLakeDocumentFixture,
	buildLakeShardFixture,
	buildLakeSourceFixture,
	executeRawSQLite,
	explainSQLiteQueryPlan,
} from '../../../setupServer.js'

const disposers: Array<() => void> = []

describe('CatalogStore isolated zone SQLite enforcement', () => {
	afterEach(() => {
		while (disposers.length > 0) {
			disposers.pop()?.()
		}
	})

	it('enforces sovereign CHECK invariants, statute rules, attribution, tombstones, and compact', async () => {
		const tmp = createScratch({ prefix: 'foundry-cat-' })
		disposers.push(() => tmp.destroy())

		const sovereignPath = join(tmp.path, 'sovereign-lake.sqlite')
		const catalog = new CatalogStore({ zone: 'sovereign', path: sovereignPath })
		disposers.push(() => catalog.close())
		catalog.open()

		const source = await buildLakeSourceFixture('MIT')
		const shard = buildLakeShardFixture('sovereign')
		const doc = await buildLakeDocumentFixture(source.id, shard.id)
		const first = catalog.insert({
			sources: [source],
			shards: [shard],
			documents: [doc],
			counts: [{ record: doc.id, tokenizer: 'f'.repeat(64), tokens: 24, date: '2026-12-16' }],
		})
		expect(first.inserted).toBe(1)
		expect(first.skipped).toBe(0)

		const dup = catalog.insert({
			sources: [source],
			shards: [shard],
			documents: [doc],
			counts: [{ record: doc.id, tokenizer: 'f'.repeat(64), tokens: 24, date: '2026-12-16' }],
		})
		expect(dup.inserted).toBe(0)
		expect(dup.skipped).toBe(1)

		const badGplSource = await buildLakeSourceFixture('GPL-3.0-only', 'COPYING')
		expect(() => catalog.insert({ sources: [badGplSource], shards: [], documents: [] })).toThrow(
			/CHECK constraint failed/i,
		)

		const badStatuteSource = await buildLakeSourceFixture('LicenseRef-US-Gov-PD', '17 USC 105', {
			attribution: undefined,
		})
		expect(() =>
			catalog.insert({ sources: [badStatuteSource], shards: [], documents: [] }),
		).toThrow(/CHECK constraint failed/i)

		const validStatuteSource = await buildLakeSourceFixture(
			'LicenseRef-US-Gov-PD',
			'17 U.S.C. 105',
			{ name: 'gov-pd', locator: 'local://gov' },
		)
		const validStatuteDoc = await buildLakeDocumentFixture(validStatuteSource.id, shard.id, {
			key: 'gov-1',
			licence: 'LicenseRef-US-Gov-PD',
			evidence: '17 U.S.C. 105',
			content: 'e'.repeat(64),
		})
		expect(
			catalog.insert({
				sources: [validStatuteSource],
				shards: [shard],
				documents: [validStatuteDoc],
			}).inserted,
		).toBe(1)

		const missingAttrSource = await buildLakeSourceFixture('MIT', 'LICENSE', {
			name: 'no-attr',
			locator: 'local://no-attr',
			attribution: '',
		})
		expect(() =>
			catalog.insert({ sources: [missingAttrSource], shards: [], documents: [] }),
		).toThrow(/CHECK constraint failed/i)

		const dirtyDoc = await buildLakeDocumentFixture(source.id, shard.id, {
			hygieneTotal: 2,
			hygieneStatus: 'flagged',
		})
		expect(() =>
			catalog.insert({
				sources: [],
				shards: [],
				documents: [
					{
						...dirtyDoc,
						id: 'f'.repeat(64),
						digests: { ...dirtyDoc.digests, content: 'f'.repeat(64) },
					},
				],
			}),
		).toThrow(/CHECK constraint failed/i)

		expect(() =>
			catalog.quarantine([
				{
					key: 'k',
					source: 's',
					stage: 'extract',
					reason: 'bad',
					date: '2026-12-16',
				},
			]),
		).toThrow(/non-stress/i)

		expect(
			catalog.revoke({
				record: doc.id,
				revocation: 'takedown',
				evidence: 'Notice 2026-12',
				date: '2026-12-16',
			}),
		).toBe(true)
		expect(catalog.record(doc.id)?.revoked).toBe(true)
		expect(catalog.stats().revoked).toBe(1)

		const offsetRows = catalog.query({ revoked: true, offset: 1 })
		expect(offsetRows).toHaveLength(1)

		const plan = explainSQLiteQueryPlan(
			sovereignPath,
			'SELECT * FROM records WHERE eligible = 1 AND revoked = 0 ORDER BY sample_key ASC, id ASC',
		)
		expect(plan.join(' ')).toMatch(/idx_records_(?:sample|eligible_order)/i)
		expect(plan.join(' ')).not.toMatch(/USE TEMP B-TREE/i)

		const sourcesPlan = explainSQLiteQueryPlan(
			sovereignPath,
			'SELECT * FROM sources ORDER BY name ASC, id ASC',
		)
		expect(sourcesPlan.join(' ')).toMatch(/idx_sources_name_id/i)
		expect(sourcesPlan.join(' ')).not.toMatch(/USE TEMP B-TREE/i)

		catalog.compact()
		catalog.close()

		const wrongZone = new CatalogStore({ zone: 'adapter', path: sovereignPath, readonly: true })
		expect(() => wrongZone.open()).toThrow(/does not match zone/i)

		const raw = createSQLiteDatabase({ path: sovereignPath })
		raw.connect()
		expect(() => raw.execute('DELETE FROM tombstones;')).toThrow(/append-only/i)
		raw.close()
	})

	it('rejects empty readonly databases and reports stored metadata zone truthfully', () => {
		const tmp = createScratch({ prefix: 'foundry-cat-ro-' })
		disposers.push(() => tmp.destroy())

		const uninitPath = join(tmp.path, 'empty.sqlite')
		executeRawSQLite(uninitPath, 'CREATE TABLE dummy_t (x INTEGER);')
		const roEmpty = new CatalogStore({ zone: 'sovereign', path: uninitPath, readonly: true })
		expect(() => roEmpty.open()).toThrow(/application_id/i)

		const sovPath = join(tmp.path, 'sov.sqlite')
		const writer = new CatalogStore({ zone: 'sovereign', path: sovPath })
		writer.open()
		writer.close()

		const stressCatalog = new CatalogStore({
			zone: 'stress',
			path: join(tmp.path, 'stress.sqlite'),
		})
		disposers.push(() => stressCatalog.close())
		stressCatalog.open()
		expect(
			stressCatalog.quarantine([
				{ key: 'k1', source: 's1', stage: 'decode', reason: 'bad', date: '2026-12-16' },
			]),
		).toBe(1)
		expect(stressCatalog.quarantines(10)).toHaveLength(1)
		expect(() => stressCatalog.quarantines(0)).toThrow(/positive safe integer/i)

		const roMeta = new CatalogStore({ zone: 'sovereign', path: sovPath, readonly: true })
		disposers.push(() => roMeta.close())
		roMeta.open()
		expect(roMeta.meta()?.zone).toBe('sovereign')
	})

	it('avoids TEMP B-TREE sorts on ANALYZEd catalogs, normalizes US-Gov statutes, verifies has(), and rejects blank taxonomy fields', async () => {
		const tmp = createScratch({ prefix: 'foundry-cat-idx-' })
		disposers.push(() => tmp.destroy())

		const sovDbPath = join(tmp.path, 'sovereign-analyzed.sqlite')
		const sov = new CatalogStore({ zone: 'sovereign', path: sovDbPath })
		sov.open()
		const govSource = await buildLakeSourceFixture('LicenseRef-US-Gov-PD')
		const govWithSpacing = Object.freeze({
			...govSource,
			evidence: 'Statutory federal publication under 17  U.S.C.\t§ 105 notice.',
		})
		const shard = buildLakeShardFixture('sovereign')
		const doc1 = await buildLakeDocumentFixture(govWithSpacing.id, shard.id)
		const res = sov.insert({
			sources: [govWithSpacing],
			shards: [shard],
			documents: [doc1],
		})
		expect(res.inserted).toBe(1)
		expect(sov.has(doc1.id, doc1.digests.content)).toBe(true)
		expect(sov.has(doc1.id, '0'.repeat(64))).toBe(true)
		expect(sov.has('f'.repeat(64), doc1.digests.content)).toBe(true)
		expect(sov.has('f'.repeat(64), '0'.repeat(64))).toBe(false)

		const blankDomainDoc = Object.freeze({
			...doc1,
			id: 'e'.repeat(64),
			digests: { ...doc1.digests, content: 'a'.repeat(64) },
			taxonomy: { ...doc1.taxonomy, domain: '   ' },
		})
		expect(() => sov.insert({ sources: [], shards: [], documents: [blankDomainDoc] })).toThrow(
			/CHECK constraint failed/i,
		)
		const blankLangDoc = Object.freeze({
			...doc1,
			id: 'd'.repeat(64),
			digests: { ...doc1.digests, content: 'b'.repeat(64) },
			taxonomy: { ...doc1.taxonomy, language: '' },
		})
		expect(() => sov.insert({ sources: [], shards: [], documents: [blankLangDoc] })).toThrow(
			/CHECK constraint failed/i,
		)

		sov.compact()
		sov.close()

		const stressDbPath = join(tmp.path, 'stress-analyzed.sqlite')
		const stress = new CatalogStore({ zone: 'stress', path: stressDbPath })
		stress.open()
		const stressSource = await buildLakeSourceFixture('CC-BY-NC-4.0')
		const stressShard = buildLakeShardFixture('stress')
		const stressDoc = Object.freeze({
			...(await buildLakeDocumentFixture(stressSource.id, stressShard.id)),
			zone: 'stress' as const,
			eligible: false,
		})
		stress.insert({
			sources: [stressSource],
			shards: [stressShard],
			documents: [stressDoc],
		})
		stress.compact()
		stress.close()

		for (const [dbFile, sql] of [
			[
				sovDbPath,
				'SELECT * FROM records WHERE eligible = 1 AND revoked = 0 ORDER BY sample_key ASC, id ASC',
			],
			[sovDbPath, 'SELECT * FROM records WHERE eligible = 1 ORDER BY sample_key ASC, id ASC'],
			[stressDbPath, 'SELECT * FROM records ORDER BY sample_key ASC, id ASC'],
		] as const) {
			const plan = explainSQLiteQueryPlan(dbFile, sql).join(' ')
			expect(plan).not.toMatch(/USE TEMP B-TREE FOR ORDER BY/i)
		}

		const reopenCat = new CatalogStore({ zone: 'sovereign', path: sovDbPath })
		disposers.push(() => reopenCat.close())
		reopenCat.open()
		expect(reopenCat.meta()?.zone).toBe('sovereign')
		expect(reopenCat.shards()).toHaveLength(1)
		expect(() =>
			reopenCat.revoke({
				record: '0'.repeat(64),
				revocation: 'takedown',
				evidence: 'Missing record check',
				date: '2026-12-16',
			}),
		).toThrow(/Cannot revoke missing catalog record/i)
		const unverifiedSource = Object.freeze({
			...(await buildLakeSourceFixture('MIT')),
			id: 'c'.repeat(64),
			name: 'unverified-src',
			verified: false,
		})
		expect(() =>
			reopenCat.insert({ sources: [unverifiedSource], shards: [], documents: [] }),
		).toThrow(/CHECK constraint failed/i)

		for (const badEvidence of [
			'17 U.S.C. § 1052',
			'117 U.S.C. § 105',
			'a17 U.S.C. § 105',
			'\u03b117 U.S.C. \u00a7 105',
		]) {
			expect(() =>
				executeRawSQLite(
					sovDbPath,
					`INSERT INTO sources (id, name, locator, digest, date, publisher, licence, evidence, attribution, compilation, verified) VALUES ('${'f'.repeat(64)}', 'bad-statute', 'https://example.org/gov', '${'1'.repeat(64)}', '2026-12-16', 'USGov', 'LicenseRef-US-Gov-PD', '${badEvidence}', '', '', 1)`,
				),
			).toThrow(/CHECK constraint failed/i)
		}
		executeRawSQLite(
			sovDbPath,
			`INSERT INTO sources (id, name, locator, digest, date, publisher, licence, evidence, attribution, compilation, verified) VALUES ('${'b'.repeat(64)}', 'valid-statute-paren', 'https://example.org/gov-ok', '${'2'.repeat(64)}', '2026-12-16', 'USGov', 'LicenseRef-US-Gov-PD', '(17 U.S.C. § 105)', '', '', 1)`,
		)
		executeRawSQLite(
			sovDbPath,
			`INSERT INTO sources (id, name, locator, digest, date, publisher, licence, evidence, attribution, compilation, verified) VALUES ('${'d'.repeat(64)}', 'valid-statute-bracket', 'https://example.org/gov-ok2', '${'3'.repeat(64)}', '2026-12-16', 'USGov', 'LicenseRef-US-Gov-PD', '[17 U.S.C. § 105]', '', '', 1)`,
		)

		const curlyGovSource = Object.freeze({
			...(await buildLakeSourceFixture('LicenseRef-US-Gov-PD', '\u201c17 U.S.C. \u00a7 105\u201d', {
				name: 'usgov-curly',
				locator: 'https://example.org/gov-curly',
				digest: '5'.repeat(64),
			})),
		})
		const dashGovSource = Object.freeze({
			...(await buildLakeSourceFixture('LicenseRef-US-Gov-PD', 'Public domain\u201417 U.S.C. 105', {
				name: 'usgov-dash',
				locator: 'https://example.org/gov-dash',
				digest: '6'.repeat(64),
			})),
		})
		const curlyDoc = await buildLakeDocumentFixture(curlyGovSource.id, shard.id, {
			key: 'gov-curly-doc',
			licence: 'LicenseRef-US-Gov-PD',
			evidence: '\u201c17 U.S.C. \u00a7 105\u201d',
			proof: 'statute',
			content: '7'.repeat(64),
		})
		const dashDoc = await buildLakeDocumentFixture(dashGovSource.id, shard.id, {
			key: 'gov-dash-doc',
			licence: 'LicenseRef-US-Gov-PD',
			evidence: 'Public domain\u201417 U.S.C. 105',
			proof: 'statute',
			content: '8'.repeat(64),
		})
		const govInsert = reopenCat.insert({
			sources: [curlyGovSource, dashGovSource],
			shards: [shard],
			documents: [curlyDoc, dashDoc],
		})
		expect(govInsert.inserted).toBe(2)
		expect(reopenCat.source(curlyGovSource.id)?.evidence).toBe('\u201c17 U.S.C. \u00a7 105\u201d')
		expect(reopenCat.source(dashGovSource.id)?.evidence).toBe('Public domain\u201417 U.S.C. 105')

		// Stage 3 R13 regressions: raw SQLite CHECK matches Unicode delimiters & rejects NFD combining marks
		for (const [idx, evidenceText] of [
			'\u300c17 U.S.C. \u00a7 105\u300d',
			'17 U.S.C.\u00a7105',
			'17  U.S.C.\t\u00a7 105',
			'Note:\u00a017 U.S.C. s. 105',
			`17${' '.repeat(64)}U.S.C. 105`,
		].entries()) {
			const hexPrefix = `f${String(idx)}`
			executeRawSQLite(
				sovDbPath,
				`INSERT INTO sources (id, name, locator, digest, date, publisher, licence, evidence, attribution, compilation, verified) VALUES ('${hexPrefix}${'e'.repeat(62)}', 'valid-uni-${String(idx)}', 'https://example.org/gov-u-${String(idx)}', '${hexPrefix}${'f'.repeat(62)}', '2026-12-16', 'USGov', 'LicenseRef-US-Gov-PD', '${evidenceText}', '', '', 1)`,
			)
		}
		for (const badEvidence of [
			'a\u030117 U.S.C. \u00a7 105',
			'\u00e117 U.S.C. \u00a7 105',
			'\u03b117 U.S.C. \u00a7 105',
			'17\u2003U.S.C. \u00a7 105',
			'17 U.S.C. \u017f. 105',
			`17${' '.repeat(65)}U.S.C. 105`,
		]) {
			expect(() =>
				executeRawSQLite(
					sovDbPath,
					`INSERT INTO sources (id, name, locator, digest, date, publisher, licence, evidence, attribution, compilation, verified) VALUES ('${'c'.repeat(64)}', 'bad-uni', 'https://example.org/gov-bad', '${'9'.repeat(64)}', '2026-12-16', 'USGov', 'LicenseRef-US-Gov-PD', '${badEvidence}', '', '', 1)`,
				),
			).toThrow(/CHECK constraint failed/i)
		}

		// Stage 3 R14: CatalogStore.open() refuses tampered view, rogue index, or dropped trigger
		const tamperedSchemaDb = join(tmp.path, 'tampered-schema.sqlite')
		const baseCat = new CatalogStore({ zone: 'sovereign', path: tamperedSchemaDb })
		baseCat.open()
		baseCat.close()
		executeRawSQLite(tamperedSchemaDb, 'CREATE INDEX idx_tamper_key ON records (key);')
		const tamperedOpen = new CatalogStore({
			zone: 'sovereign',
			path: tamperedSchemaDb,
			readonly: true,
		})
		expect(() => tamperedOpen.open()).toThrow(
			/Unexpected SQLite schema|Catalog schema object count mismatch/i,
		)

		const planDbPath = join(tmp.path, 'export-plan-310.sqlite')
		const planCatalog = new CatalogStore({ zone: 'sovereign', path: planDbPath })
		disposers.push(() => planCatalog.close())
		planCatalog.open()
		const planSource = await buildLakeSourceFixture('CC0-1.0')
		const planShard = buildLakeShardFixture('sovereign')
		const batchDocs = await Promise.all(
			Array.from({ length: 310 }, async (_, idx) => {
				const hex = idx.toString(16).padStart(4, '0')
				const base = await buildLakeDocumentFixture(planSource.id, planShard.id)
				return Object.freeze({
					...base,
					id: `${hex}${'a'.repeat(60)}`,
					digests: { ...base.digests, content: `${hex}${'b'.repeat(60)}` },
					key: `doc-${String(idx)}`,
					sample: idx,
				})
			}),
		)
		planCatalog.insert({ sources: [planSource], shards: [planShard], documents: batchDocs })
		planCatalog.compact()
		planCatalog.close()

		const trainableQuery = buildExportProjectionSQL({})
		const trainablePlan = explainSQLiteQueryPlan(
			planDbPath,
			trainableQuery.sql,
			trainableQuery.params,
		).join(' ')
		expect(trainablePlan).not.toMatch(/USE TEMP B-TREE FOR ORDER BY/i)

		// Stage 3 R17 regression: symlinked catalog parent directory refused cleanly before open
		const realCatTarget = join(tmp.path, 'real-cat-target')
		const symCatLink = join(tmp.path, 'sym-cat-link')
		mkdirSync(realCatTarget, { recursive: true })
		symlinkSync(realCatTarget, symCatLink, process.platform === 'win32' ? 'junction' : 'dir')
		const symCat = new CatalogStore({
			zone: 'sovereign',
			path: join(symCatLink, 'sovereign-lake.sqlite'),
		})
		expect(() => symCat.open()).toThrow(/Refused symlinked catalog path/i)

		// Stage 3 R18 P2-3 & R19 regression: live and dangling -wal and -shm leaf symlinks refused cleanly
		const symlinkType: 'junction' | 'dir' = process.platform === 'win32' ? 'junction' : 'dir'
		const sidecarTarget = join(tmp.path, 'cat-sidecar-target')
		mkdirSync(sidecarTarget, { recursive: true })
		for (const suffix of ['-wal', '-shm']) {
			const sidecarDb = join(tmp.path, `cat-sidecar${suffix}.sqlite`)
			symlinkSync(sidecarTarget, `${sidecarDb}${suffix}`, symlinkType)
			const sidecarCat = new CatalogStore({ zone: 'sovereign', path: sidecarDb })
			expect(() => sidecarCat.open()).toThrow(/Refused symlinked catalog path/i)
			rmSync(sidecarTarget, { recursive: true, force: true })
			const danglingSidecarCat = new CatalogStore({ zone: 'sovereign', path: sidecarDb })
			expect(() => danglingSidecarCat.open()).toThrow(/Refused symlinked catalog path/i)
			mkdirSync(sidecarTarget, { recursive: true })
			rmSync(`${sidecarDb}${suffix}`, { recursive: true, force: true })
		}

		// Stage 3 R20: blank and control-char paths reject in CatalogStore
		for (const invalidPath of ['', '   ', `bad\0cat`, 'bad\ncat', 'bad\u0085cat']) {
			expect(() => new CatalogStore({ zone: 'sovereign', path: invalidPath })).toThrow(
				/resolveOptions: path must be a valid option|non-empty|control characters/i,
			)
		}
	})

	it('supports 1-param and 2-param has(), ordered scan() parity with iterate(), and fail-closed compact() under read snapshot lock', async () => {
		const tmp = createScratch({ prefix: 'foundry-cat-w3c-' })
		disposers.push(() => tmp.destroy())

		const dbPath = join(tmp.path, 'sovereign-w3c.sqlite')
		const cat = new CatalogStore({ zone: 'sovereign', path: dbPath, timeout: 50 })
		disposers.push(() => cat.close())
		cat.open()

		const source = await buildLakeSourceFixture('MIT')
		const shardA = buildLakeShardFixture('sovereign')
		const shardB = Object.freeze({
			...shardA,
			id: 'sovereign-00001',
			path: 'shards/sovereign-00001.jsonl.zst',
		})
		const baseDoc1 = await buildLakeDocumentFixture(source.id, shardB.id, {
			key: 'scan-b1',
			content: '1'.repeat(64),
		})
		const baseDoc2 = await buildLakeDocumentFixture(source.id, shardA.id, {
			key: 'scan-a2',
			content: '2'.repeat(64),
		})
		const baseDoc3 = await buildLakeDocumentFixture(source.id, shardA.id, {
			key: 'scan-a1',
			content: '3'.repeat(64),
		})
		const doc1 = Object.freeze({
			...baseDoc1,
			location: Object.freeze({
				...baseDoc1.location,
				shard: shardB.id,
				line: 1,
				offset: 0,
				length: 90,
			}),
		})
		const doc2 = Object.freeze({
			...baseDoc2,
			location: Object.freeze({
				...baseDoc2.location,
				shard: shardA.id,
				line: 2,
				offset: 120,
				length: 100,
			}),
		})
		const doc3 = Object.freeze({
			...baseDoc3,
			location: Object.freeze({
				...baseDoc3.location,
				shard: shardA.id,
				line: 1,
				offset: 0,
				length: 120,
			}),
		})
		cat.insert({
			sources: [source],
			shards: [shardA, shardB],
			documents: [doc1, doc2, doc3],
		})

		expect(cat.has(doc1.id)).toBe(true)
		expect(cat.has('9'.repeat(64))).toBe(false)
		expect(cat.has(doc1.id, doc1.digests.content)).toBe(true)
		expect(cat.has(doc1.id, '0'.repeat(64))).toBe(true)
		expect(cat.has('9'.repeat(64), doc1.digests.content)).toBe(true)
		expect(cat.has('9'.repeat(64), '0'.repeat(64))).toBe(false)

		const iterated = Array.from(cat.iterate({}))
			.slice()
			.sort(
				(left, right) =>
					left.location.shard.localeCompare(right.location.shard) ||
					left.location.line - right.location.line ||
					left.location.offset - right.location.offset,
			)
		const expectedAll = iterated.map((doc) => ({
			id: doc.id,
			source: doc.source,
			key: doc.key,
			cluster: doc.cluster,
			licence: doc.licence,
			evidence: doc.evidence,
			...(doc.attribution === undefined ? {} : { attribution: doc.attribution }),
			zone: doc.zone,
			eligible: doc.eligible,
			revoked: doc.revoked,
			seal: doc.seal.digest,
			category: doc.taxonomy.category,
			domain: doc.taxonomy.domain,
			subdomain: doc.taxonomy.subdomain,
			language: doc.taxonomy.language,
			modality: doc.taxonomy.modality,
			structure: doc.taxonomy.structure,
			format: doc.taxonomy.format,
			origin: doc.taxonomy.origin,
			generator: doc.taxonomy.generator,
			content: doc.digests.content,
			parent: doc.digests.parent,
			signature: doc.digests.signature,
			shard: doc.location.shard,
			line: doc.location.line,
			offset: doc.location.offset,
			length: doc.location.length,
			characters: doc.location.characters,
			chunk: { index: doc.chunk.index, count: doc.chunk.count },
			tokens: doc.tokens.count,
			...(doc.tokens.tokenizer === undefined ? {} : { tokenizer: doc.tokens.tokenizer }),
			tables: doc.metrics.tables,
			pii: doc.pii.replacements,
		}))
		expect(Array.from(cat.scan())).toStrictEqual(expectedAll)
		expect(Array.from(cat.scan(shardA.id))).toStrictEqual(
			expectedAll.filter((summary) => summary.shard === shardA.id),
		)
		expect(Array.from(cat.scan('sovereign-99999'))).toStrictEqual([])

		const reader = createSQLiteDatabase({ path: dbPath, readonly: true })
		reader.connect()
		try {
			reader.execute('BEGIN;')
			expect(reader.prepare('SELECT COUNT(*) AS count FROM records').get()?.['count']).toBe(3)
			const compactOutcome = attempt(() => cat.compact())
			expect(compactOutcome.success).toBe(false)
			const compactError = compactOutcome.success ? undefined : compactOutcome.error
			if (!isFoundryError(compactError)) {
				throw new Error('Expected FoundryError when WAL checkpoint is busy.')
			}
			expect(compactError.code).toBe('CATALOG')
			expect(compactError.message).toMatch(/busy/i)
		} finally {
			reader.close()
		}

		cat.compact()
		expect(cat.record(doc1.id)?.id).toBe(doc1.id)
		expect(cat.query({})).toHaveLength(3)
		cat.close()

		const inspect = createSQLiteDatabase({ path: dbPath, readonly: true })
		inspect.connect()
		try {
			expect(
				String(inspect.prepare('PRAGMA journal_mode').get()?.['journal_mode'] ?? '').toLowerCase(),
			).toBe('delete')
		} finally {
			inspect.close()
		}
	})

	it('refuses a catalog built from the version 2 table definitions on both open modes', () => {
		const tmp = createScratch({ prefix: 'foundry-cat-legacy-' })
		disposers.push(() => tmp.destroy())

		const current = buildZoneCatalogDDL('sovereign')
		const legacy = current
			.replace(/\n\s*signals_version TEXT NOT NULL,/u, '')
			.replace(/\n\s*signal_mode TEXT NOT NULL[^\n]*,/u, '')
		expect(current).toMatch(/signals_version|signal_mode/u)
		expect(legacy).not.toMatch(/signals_version|signal_mode/u)

		const path = join(tmp.path, 'legacy.sqlite')
		executeRawSQLite(
			path,
			`PRAGMA application_id = ${String(FOUNDRY_APPLICATION_IDS.sovereign)};
			${legacy}
			INSERT INTO catalog_meta (id, schema_version, zone, seal_index_digest, pii_version, hygiene_version, updated_at)
			VALUES (1, 2, 'sovereign', '${FOUNDRY_ZERO_DIGEST}', '1.2.1', '1.4.0', '2026-12-16T00:00:00.000Z');`,
		)

		for (const readonly of [true, false]) {
			const catalog = new CatalogStore({ zone: 'sovereign', path, readonly })
			disposers.push(() => catalog.close())
			expect(() => catalog.open()).toThrow(
				`${readonly ? 'Readonly catalog' : 'Catalog'} "${path}" schema_version 2 does not match 3.`,
			)
		}
	})

	it('refuses a version 2 catalog by its version before either open mode runs the table definitions', () => {
		const tmp = createScratch({ prefix: 'foundry-cat-order-' })
		disposers.push(() => tmp.destroy())

		const legacy = buildZoneCatalogDDL('sovereign')
			.replace(/\n\s*signals_version TEXT NOT NULL,/u, '')
			.replace(/\n\s*signal_mode TEXT NOT NULL[^\n]*,/u, '')
		const path = join(tmp.path, 'unrepaired.sqlite')
		// The dropped index reappears if an open runs the definitions.
		executeRawSQLite(
			path,
			`PRAGMA application_id = ${String(FOUNDRY_APPLICATION_IDS.sovereign)};
			${legacy}
			DROP INDEX idx_records_order;
			INSERT INTO catalog_meta (id, schema_version, zone, seal_index_digest, pii_version, hygiene_version, updated_at)
			VALUES (1, 2, 'sovereign', '${FOUNDRY_ZERO_DIGEST}', '1.2.1', '1.4.0', '2026-12-16T00:00:00.000Z');`,
		)

		for (const readonly of [false, true]) {
			const catalog = new CatalogStore({ zone: 'sovereign', path, readonly })
			disposers.push(() => catalog.close())
			expect(() => catalog.open()).toThrow(/schema_version 2 does not match 3\./u)
		}

		const inspect = createSQLiteDatabase({ path, readonly: true })
		inspect.connect()
		try {
			expect(
				inspect
					.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE name = 'idx_records_order'")
					.get()?.['count'],
			).toBe(0)
		} finally {
			inspect.close()
		}
	})

	it('refuses a catalog whose metadata table holds no schema version by its table definition, naming no version', () => {
		const tmp = createScratch({ prefix: 'foundry-cat-column-' })
		disposers.push(() => tmp.destroy())

		const path = join(tmp.path, 'column.sqlite')
		executeRawSQLite(
			path,
			`PRAGMA application_id = ${String(FOUNDRY_APPLICATION_IDS.sovereign)};
			CREATE TABLE catalog_meta (id INTEGER PRIMARY KEY, zone TEXT NOT NULL);
			INSERT INTO catalog_meta (id, zone) VALUES (1, 'sovereign');`,
		)

		for (const readonly of [true, false]) {
			const catalog = new CatalogStore({ zone: 'sovereign', path, readonly })
			disposers.push(() => catalog.close())
			const refused = captureError(() => catalog.open())
			expect(refused).toMatchObject({ code: 'CATALOG', context: { reason: 'schema' } })
			expect(String(refused)).not.toContain('schema_version')
		}
	})

	it('refuses a current table definition whose stored schema version is not the current one', () => {
		const tmp = createScratch({ prefix: 'foundry-cat-version-' })
		disposers.push(() => tmp.destroy())

		const path = join(tmp.path, 'versioned.sqlite')
		const catalog = new CatalogStore({ zone: 'sovereign', path })
		disposers.push(() => catalog.close())
		catalog.open()
		expect(catalog.meta()?.schema).toBe(DEFAULT_CATALOG_SCHEMA_VERSION)
		executeRawSQLite(path, 'UPDATE catalog_meta SET schema_version = 2 WHERE id = 1;')
		expect(() => catalog.meta()).toThrow(/schema_version 2 does not match 3/u)
		catalog.close()

		const reader = new CatalogStore({ zone: 'sovereign', path, readonly: true })
		disposers.push(() => reader.close())
		expect(() => reader.open()).toThrow(/schema_version 2 does not match 3/u)

		const writer = new CatalogStore({ zone: 'sovereign', path })
		disposers.push(() => writer.close())
		expect(() => writer.open()).toThrow(`Catalog "${path}" schema_version 2 does not match 3.`)
	})

	it('stamps the signals version and signal mode and keeps them when an update omits them', () => {
		const tmp = createScratch({ prefix: 'foundry-cat-stamp-' })
		disposers.push(() => tmp.destroy())

		const path = join(tmp.path, 'stamped.sqlite')
		const catalog = new CatalogStore({ zone: 'sovereign', path })
		disposers.push(() => catalog.close())
		catalog.open()
		expect(catalog.meta()?.versions.signals).toBe(FOUNDRY_SIGNALS_VERSION)
		expect(catalog.meta()?.signals).toBe('full')

		catalog.stamp({
			seal: FOUNDRY_ZERO_DIGEST,
			versions: { signals: 'stored-signals' },
			signals: 'fast',
		})
		catalog.stamp({ seal: FOUNDRY_ZERO_DIGEST })
		expect(catalog.meta()?.versions.signals).toBe('stored-signals')
		expect(catalog.meta()?.signals).toBe('fast')

		expect(() =>
			executeRawSQLite(path, "UPDATE catalog_meta SET signal_mode = 'slow' WHERE id = 1;"),
		).toThrow(/CHECK constraint failed/i)
	})

	it('persists DDL v2 origin/verifier columns, filters CatalogQuery axes, and preserves constraint errors under ON CONFLICT DO NOTHING', async () => {
		const tmp = createScratch({ prefix: 'foundry-cat-v2-' })
		disposers.push(() => tmp.destroy())

		const cat = new CatalogStore({ zone: 'sovereign', path: join(tmp.path, 'sovereign-v2.sqlite') })
		disposers.push(() => cat.close())
		cat.open()
		expect(cat.meta()?.schema).toBe(3)

		const source = await buildLakeSourceFixture('MIT')
		const shard = buildLakeShardFixture('sovereign')
		const baseHuman = await buildLakeDocumentFixture(source.id, shard.id, {
			key: 'human-row',
			content: 'a'.repeat(64),
		})
		const verifiedModelBase = await buildLakeDocumentFixture(source.id, shard.id, {
			key: 'model-verified',
			content: 'b'.repeat(64),
		})
		const verifiedModel = {
			...verifiedModelBase,
			tier: 'verified' as const,
			taxonomy: {
				...verifiedModelBase.taxonomy,
				origin: 'model' as const,
				verifier: 'compiler' as const,
				generator: 'teacher:qwen3-coder',
			},
		}
		const synthModelBase = await buildLakeDocumentFixture(source.id, shard.id, {
			key: 'model-synth',
			content: 'c'.repeat(64),
		})
		const synthModel = {
			...synthModelBase,
			tier: 'synthetic' as const,
			taxonomy: {
				...synthModelBase.taxonomy,
				origin: 'model' as const,
				generator: 'teacher:gemma4',
			},
		}

		const firstRes = cat.insert({
			sources: [source],
			shards: [shard],
			documents: [baseHuman, verifiedModel, synthModel],
		})
		expect(firstRes).toStrictEqual({ inserted: 3, skipped: 0 })

		const dupRes = cat.insert({
			sources: [source],
			shards: [shard],
			documents: [baseHuman, verifiedModel],
		})
		expect(dupRes).toStrictEqual({ inserted: 0, skipped: 2 })

		// Foreign key violations must still throw instead of being swallowed by ON CONFLICT DO NOTHING.
		const orphanBase = await buildLakeDocumentFixture('9'.repeat(64), shard.id, {
			key: 'orphan-row',
			content: '9'.repeat(64),
		})
		expect(() => cat.insert({ sources: [], shards: [], documents: [orphanBase] })).toThrow(
			/FOREIGN KEY/i,
		)

		expect(cat.record(verifiedModel.id)?.taxonomy.origin).toBe('model')
		expect(cat.record(verifiedModel.id)?.taxonomy.verifier).toBe('compiler')
		expect(cat.record(synthModel.id)?.taxonomy.verifier).toBeUndefined()

		const scanned = [...cat.scan()]
		const scannedVerified = scanned.find((row) => row.id === verifiedModel.id)
		expect(scannedVerified?.origin).toBe('model')
		expect(scannedVerified?.verifier).toBe('compiler')

		expect(
			cat
				.query({ origin: 'model' })
				.map((d) => d.id)
				.sort(),
		).toStrictEqual([verifiedModel.id, synthModel.id].sort())
		expect(cat.query({ verifier: 'compiler' }).map((d) => d.id)).toStrictEqual([verifiedModel.id])
		expect(cat.query({ generator: 'teacher:gemma4' }).map((d) => d.id)).toStrictEqual([
			synthModel.id,
		])
		expect(cat.query({ tier: 'synthetic' }).map((d) => d.id)).toStrictEqual([synthModel.id])
		expect(cat.query({ origin: 'human' }).map((d) => d.id)).toStrictEqual([baseHuman.id])
	})
})
