import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createSQLiteDatabase } from '@orkestrel/sqlite'
import { FoundryError } from '@src/core'
import { ArchiveReader } from '../../../src/server/archives/ArchiveReader.js'
import { ShardStore } from '../../../src/server/archives/ShardStore.js'
import { CatalogStore } from '../../../src/server/catalogs/CatalogStore.js'
import { SealGuard } from '../../../src/server/seals/SealGuard.js'
import {
	buildLakeDocumentFixture,
	buildLakeShardFixture,
	buildLakeShardRowFixture,
	buildLakeSourceFixture,
	createServerScratchDir,
	writeSyntheticTarGz,
	writeSyntheticZip,
} from '../../setupServer.js'

const disposers: Array<() => void> = []

describe('isolated catalog, seal vault, archive, and shard storage', () => {
	afterEach(() => {
		while (disposers.length > 0) {
			disposers.pop()?.()
		}
	})

	it('enforces sovereign CHECK invariants, application_id isolation, tombstones, and compact', async () => {
		const tmp = createServerScratchDir('foundry-cat-')
		disposers.push(() => tmp.dispose())

		const sovereignPath = join(tmp.path, 'sovereign-lake.sqlite')
		const catalog = new CatalogStore({ zone: 'sovereign', path: sovereignPath })
		catalog.open()

		const source = await buildLakeSourceFixture('MIT')
		const shard = buildLakeShardFixture('sovereign')
		const doc = await buildLakeDocumentFixture(source.id, shard.id)
		const first = catalog.insert({ sources: [source], shards: [shard], documents: [doc] })
		expect(first.inserted).toBe(1)
		expect(first.skipped).toBe(0)

		const dup = catalog.insert({ sources: [source], shards: [shard], documents: [doc] })
		expect(dup.inserted).toBe(0)
		expect(dup.skipped).toBe(1)

		const badGplSource = await buildLakeSourceFixture('GPL-3.0-only', 'COPYING')
		expect(() => catalog.insert({ sources: [badGplSource], shards: [], documents: [] })).toThrow(
			/CHECK constraint failed/i,
		)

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

		catalog.compact()
		catalog.close()

		const wrongZone = new CatalogStore({ zone: 'adapter', path: sovereignPath })
		expect(() => wrongZone.open()).toThrow(FoundryError)

		const raw = createSQLiteDatabase({ path: sovereignPath })
		raw.connect()
		expect(() => raw.execute('DELETE FROM tombstones;')).toThrow(/append-only/i)
		raw.close()
	})

	it('detects short exact docs, 8/13-word shingles, FinQA tickers, sealed paths, and looks mutations through SealGuard', () => {
		const tmp = createServerScratchDir('foundry-seal-')
		disposers.push(() => tmp.dispose())

		const sealedPath = join(tmp.path, 'sealed-l1-l2.ndjson')
		const looksPath = join(tmp.path, 'looks.json')
		writeFileSync(looksPath, JSON.stringify([{ suite: 'a'.repeat(64), date: '2026-12-16' }]))
		writeFileSync(
			sealedPath,
			[
				JSON.stringify({ prompt: 'Short sealed alpha prompt.', completion: 'Short answer.' }),
				JSON.stringify({
					text: 'Consolidated revenue for ticker ACMEX across quarter three rose fourteen percent year over year in audited tables.',
				}),
			].join('\n'),
		)

		const guard = new SealGuard({
			database: join(tmp.path, 'seal-exclusions.sqlite'),
		})
		const snapshot = guard.build({
			sealed: [sealedPath],
			ledgers: [looksPath],
			tickers: ['ACMEX'],
		})
		expect(snapshot.files).toBe(1)
		expect(snapshot.records).toBe(2)
		expect(snapshot.entities).toBe(1)

		const beforeLedgers = guard.ledgers([looksPath])
		expect(beforeLedgers[looksPath]).toHaveLength(64)

		expect(guard.scan('Short sealed alpha prompt. Short answer.').clean).toBe(false)
		expect(
			guard.scan(
				'Unrelated lead before consolidated revenue for ticker ACMEX across quarter three rose fourteen percent and more.',
			).clean,
		).toBe(false)
		expect(guard.scan('What was ACMEX cash flow?').clean).toBe(false)
		expect(guard.scan('Municipal water revenue rose steadily in fiscal 2024.').clean).toBe(true)

		expect(() => guard.guard(looksPath)).toThrow(FoundryError)
		expect(() => guard.guard(sealedPath)).toThrow(FoundryError)

		writeFileSync(looksPath, JSON.stringify([{ suite: 'a' }, { suite: 'b' }, { suite: 'c' }]))
		expect(() => guard.ledgers([looksPath], beforeLedgers)).toThrow(FoundryError)
		guard.close()
	})

	it('streams rotated zstd shards and safely extracts valid archives while rejecting traversal', async () => {
		const tmp = createServerScratchDir('foundry-arch-')
		disposers.push(() => tmp.dispose())

		const store = new ShardStore({ limit: 1024, compress: true })
		const rows = [
			buildLakeShardRowFixture('1'.repeat(64), 'Alpha content '.repeat(40)),
			buildLakeShardRowFixture('2'.repeat(64), 'Beta content '.repeat(40)),
			buildLakeShardRowFixture('3'.repeat(64), 'Gamma content '.repeat(40)),
		]
		const written = await store.write(join(tmp.path, 'shards'), rows, {
			release: 'v1',
			zone: 'sovereign',
			prefix: 'sovereign',
		})
		expect(written.shards.length).toBeGreaterThanOrEqual(2)
		expect(written.locations).toHaveLength(3)

		const roundTrip = []
		for (const shard of written.shards) {
			const fileOnly = shard.path.replace(/^shards\//u, '')
			for await (const row of store.read(join(tmp.path, 'shards', fileOnly))) {
				roundTrip.push(row)
			}
		}
		expect(roundTrip.map((r) => r.record)).toStrictEqual([
			'1'.repeat(64),
			'2'.repeat(64),
			'3'.repeat(64),
		])

		const reader = new ArchiveReader()
		const validZip = join(tmp.path, 'valid.zip')
		writeSyntheticZip(validZip, [['docs/a.txt', 'hello sovereign lake']])
		const extractedZip = []
		for await (const payload of reader.extract(validZip)) {
			extractedZip.push([payload.path, Buffer.from(payload.bytes).toString('utf8')])
		}
		expect(extractedZip).toStrictEqual([['docs/a.txt', 'hello sovereign lake']])

		const unsafeZip = join(tmp.path, 'unsafe.zip')
		writeSyntheticZip(unsafeZip, [['../../etc/passwd', 'blocked']])
		await expect(reader.list(unsafeZip)).rejects.toThrow(FoundryError)

		const validTar = join(tmp.path, 'valid.tar.gz')
		writeSyntheticTarGz(validTar, [['sub/b.txt', 'tar payload ok']])
		const extractedTar = []
		for await (const payload of reader.extract(validTar)) {
			extractedTar.push([payload.path, Buffer.from(payload.bytes).toString('utf8')])
		}
		expect(extractedTar).toStrictEqual([['sub/b.txt', 'tar payload ok']])
	})
})
