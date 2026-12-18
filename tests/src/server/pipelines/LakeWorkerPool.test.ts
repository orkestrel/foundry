import { createScratch } from '@orkestrel/test/server'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { FoundryError } from '@src/core'
import { createLakeWorkerPool, createSealGuard, LakeWorkerPool } from '@src/server'
import { buildRawLakeInputFixture } from '../../../setupServer.js'

const disposers: Array<() => Promise<void> | void> = []

describe('LakeWorkerPool worker-threads batch cleaner', () => {
	afterEach(async () => {
		while (disposers.length > 0) {
			await disposers.pop()?.()
		}
	})

	it('validates pool options, cleans batches in deterministic input order across worker threads, and closes idempotently', async () => {
		const tmp = createScratch({ prefix: 'foundry-pool-' })
		disposers.push(() => tmp.destroy())

		const sealedFile = join(tmp.path, 'sealed.txt')
		writeFileSync(
			sealedFile,
			'Confidential proprietary evaluation sentence spanning more than eight tokens.',
			'utf8',
		)
		const seal = createSealGuard({ database: join(tmp.path, 'seal.sqlite'), windows: [8] })
		disposers.push(() => seal.close())
		const snap = seal.build({ sealed: [sealedFile], ledgers: [] })

		expect(() =>
			Reflect.construct(LakeWorkerPool, [
				{
					workers: 0,
					database: seal.database,
					key: seal.key,
					digest: snap.digest,
					now: '2026-12-17T00:00:00.000Z',
				},
			]),
		).toThrow(FoundryError)

		const pool = createLakeWorkerPool({
			workers: 2,
			database: seal.database,
			key: seal.key,
			digest: snap.digest,
			now: '2026-12-17T00:00:00.000Z',
		})
		disposers.push(() => pool.close())
		expect(pool).toBeInstanceOf(LakeWorkerPool)

		expect(await pool.clean([])).toStrictEqual([])

		const firstFixture = buildRawLakeInputFixture({
			key: 'pool-1',
			payload: 'Quarterly balance sheet cash flow stayed positive throughout fiscal year 2025.',
		})
		const batch = [
			firstFixture,
			buildRawLakeInputFixture({
				key: 'pool-sealed',
				payload: 'Confidential proprietary evaluation sentence spanning more than eight tokens.',
			}),
			buildRawLakeInputFixture({
				key: 'pool-2',
				payload: 'Municipal utility bond reserve coverage remained above statutory requirements.',
			}),
		]
		const results = await pool.clean(batch)
		expect(results).toHaveLength(3)
		expect(results[0]?.chunks[0]?.key).toBe('pool-1')
		expect(results[1]?.seal).toBe(1)
		expect(results[2]?.chunks[0]?.key).toBe('pool-2')

		await pool.close()
		await pool.close()
		await expect(pool.clean([firstFixture])).rejects.toThrow(/closed/i)
	})
})
