import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createSQLiteDatabase } from '@orkestrel/sqlite'
import { CatalogStore } from '@src/server'
import {
	buildLakeDocumentFixture,
	buildLakeShardFixture,
	buildLakeSourceFixture,
	createServerScratchDir,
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
		const tmp = createServerScratchDir('foundry-cat-')
		disposers.push(() => tmp.dispose())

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
		expect(plan.join(' ')).toMatch(/idx_records_sample/i)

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
		const tmp = createServerScratchDir('foundry-cat-ro-')
		disposers.push(() => tmp.dispose())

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
})
