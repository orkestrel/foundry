import { createScratch } from '@orkestrel/test/server'
import { mkdirSync, rmSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createSQLiteDatabase } from '@orkestrel/sqlite'
import { buildExportProjectionSQL, CatalogStore } from '@src/server'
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
})
