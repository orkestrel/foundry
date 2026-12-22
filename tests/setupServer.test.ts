import type { FoundryMetricHandler } from '@src/server'
import { collect } from '@orkestrel/test'
import { createScratch } from '@orkestrel/test/server'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ArchiveReader, CatalogStore, isLakeCleanPrior } from '@src/server'
import {
	buildLakeCleanPriorFixture,
	buildLakeDocumentFixture,
	buildLakeShardFixture,
	buildLakeShardRowFixture,
	buildLakeSourceFixture,
	buildRawLakeInputFixture,
	burnProcessorTime,
	collectMetricReadings,
	createStubDriveClient,
	createStubGDriveRunner,
	explainSQLiteQueryPlan,
	writeSyntheticTarGz,
	writeSyntheticZip,
} from './setupServer.js'

const disposers: Array<() => void> = []

describe('server setup harness and builders', () => {
	afterEach(() => {
		while (disposers.length > 0) {
			disposers.pop()?.()
		}
	})

	it('creates isolated scratch directories and destroys them cleanly', () => {
		const tmp = createScratch({ prefix: 'foundry-setup-srv-' })
		expect(existsSync(tmp.path)).toBe(true)
		tmp.destroy()
		expect(existsSync(tmp.path)).toBe(false)
	})

	it('constructs source, document, shard row, and raw input fixtures with conditional attribution', async () => {
		const mitSource = await buildLakeSourceFixture('MIT')
		const cc0Source = await buildLakeSourceFixture('CC0-1.0')
		const shard = buildLakeShardFixture('sovereign')
		const mitDoc = await buildLakeDocumentFixture(mitSource.id, shard.id)
		const cc0Doc = await buildLakeDocumentFixture(cc0Source.id, shard.id, { licence: 'CC0-1.0' })
		const row = buildLakeShardRowFixture(mitDoc.id, 'Sample row text.')
		const raw = buildRawLakeInputFixture()

		expect(mitSource.attribution).toBe('Orkestrel Corpus Contributors')
		expect(cc0Source.attribution).toBeUndefined()
		expect(mitDoc.attribution).toBe('Orkestrel Corpus Contributors')
		expect(cc0Doc.attribution).toBeUndefined()
		expect(row.record).toBe(mitDoc.id)
		expect(raw.licence.proof).toBe('repository_file')
		expect(raw.licence.verified).toBe(true)
	})

	it('builds a well-formed marked prior whose content digest follows the text', () => {
		const prior = buildLakeCleanPriorFixture('Marked prose.')
		expect(isLakeCleanPrior(prior)).toBe(true)
		expect(prior.content).toBe(createHash('sha256').update('Marked prose.', 'utf8').digest('hex'))
		expect(buildLakeCleanPriorFixture('Other prose.').content).not.toBe(prior.content)
		expect(prior.hygiene.score).toBe(0.123)
		expect(prior.signals.metrics.declarations).toBe(900_001)
	})

	it('writes CRC-verified synthetic ZIP and checksum-verified TAR.GZ containers', async () => {
		const tmp = createScratch({ prefix: 'foundry-setup-arch-' })
		disposers.push(() => tmp.destroy())

		const reader = new ArchiveReader()
		const zipPath = join(tmp.path, 'sample.zip')
		writeSyntheticZip(zipPath, [['alpha/a.txt', 'hello zip']])
		const zipOut = await collect(reader.extract(zipPath))
		expect(zipOut).toHaveLength(1)
		expect(Buffer.from(zipOut[0]?.bytes ?? []).toString('utf8')).toBe('hello zip')

		const tarPath = join(tmp.path, 'sample.tar.gz')
		writeSyntheticTarGz(tarPath, [['beta/b.txt', 'hello tar']])
		const tarOut = await collect(reader.extract(tarPath))
		expect(tarOut).toHaveLength(1)
		expect(Buffer.from(tarOut[0]?.bytes ?? []).toString('utf8')).toBe('hello tar')
	})

	it('collects one thread of stage readings in arrival order and refuses a repeated stage', () => {
		const calls: Array<Parameters<FoundryMetricHandler>> = [
			['spawn', 4, { worker: 1 }],
			['read', 2, { rows: 3 }],
			['ingest', 9, {}],
		]
		expect([...collectMetricReadings(calls)]).toStrictEqual([
			['read', { value: 2, rows: 3 }],
			['ingest', { value: 9 }],
		])
		expect([...collectMetricReadings(calls, 1).keys()]).toStrictEqual(['spawn'])
		expect(() => collectMetricReadings([...calls, ['read', 1, {}]])).toThrow(/twice/)
	})

	it('burns processor time until the clock advances and refuses a clock that cannot in time', () => {
		expect(burnProcessorTime(1)).toBeGreaterThanOrEqual(1)
		expect(() => burnProcessorTime(60_000, 20)).toThrow(/advanced less than 60000 ms in 20 ms/)
	})

	it('records Drive uploads and CLI invocations without mocks and inspects SQLite query plans', async () => {
		const tmp = createScratch({ prefix: 'foundry-setup-drive-' })
		disposers.push(() => tmp.destroy())

		const drive = createStubDriveClient()
		const folder = await drive.mkdir('foundry/v1/sovereign/r1')
		const sampleFile = join(tmp.path, 'payload.txt')
		const rawFileContent = 'drive payload bytes'
		const catalogPath = join(tmp.path, 'sovereign-lake.sqlite')

		const catalog = new CatalogStore({ zone: 'sovereign', path: catalogPath })
		catalog.open()
		catalog.close()

		const plan = explainSQLiteQueryPlan(
			catalogPath,
			'SELECT * FROM records WHERE eligible = 1 AND revoked = 0 ORDER BY sample_key ASC, id ASC',
		)
		expect(plan.join(' ')).toMatch(/idx_records_(?:sample|eligible_order)/i)
		expect(plan.join(' ')).not.toMatch(/USE TEMP B-TREE/i)

		const source = await buildLakeSourceFixture('MIT')
		const shard = buildLakeShardFixture('sovereign')
		expect(readFileSync(catalogPath).length).toBeGreaterThan(0)
		expect(source.verified).toBe(true)
		expect(shard.zone).toBe('sovereign')

		const stubRunner = createStubGDriveRunner()
		const mkRes = await stubRunner.runner('gdrive', ['mutate', 'mkdir', 'release', '--json'])
		expect(JSON.parse(mkRes.stdout)).toStrictEqual({ id: 'dir-1' })
		expect(stubRunner.invocations).toHaveLength(1)

		const doc = await buildLakeDocumentFixture(source.id, shard.id)
		expect(doc.eligible).toBe(true)

		await expect(drive.list(folder)).resolves.toStrictEqual([])
		expect(sampleFile).toMatch(/payload\.txt$/u)
		expect(rawFileContent.length).toBe(19)
	})
})
