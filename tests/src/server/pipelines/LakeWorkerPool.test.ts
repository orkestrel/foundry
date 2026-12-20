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

	it('rejects startup close races and subsequent calls after all workers die without hanging', async () => {
		const tmp = createScratch({ prefix: 'foundry-pool-race-' })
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

		const sampleRow = buildRawLakeInputFixture({
			key: 'race-1',
			payload: 'Quarterly balance sheet cash flow stayed positive throughout fiscal year 2025.',
		})

		const racePool = createLakeWorkerPool({
			workers: 1,
			database: seal.database,
			key: seal.key,
			digest: snap.digest,
			now: '2026-12-17T00:00:00.000Z',
		})
		const pending = racePool.clean([sampleRow])
		const raceOutcomePromise = new Promise<{ readonly error: unknown }>((resolveRace) => {
			const timer = setTimeout(() => {
				resolveRace({ error: new Error('HANG_TIMEOUT') })
			}, 3_000)
			pending.then(
				() => {
					clearTimeout(timer)
					resolveRace({ error: new Error('EXPECTED_REJECTION') })
				},
				(error: unknown) => {
					clearTimeout(timer)
					resolveRace({ error })
				},
			)
		})
		await racePool.close()
		const raceOutcome = await raceOutcomePromise
		expect(raceOutcome.error).toBeInstanceOf(Error)
		expect(raceOutcome.error instanceof Error ? raceOutcome.error.message : '').toMatch(/closed/i)

		const deadPool = createLakeWorkerPool({
			workers: 1,
			database: seal.database,
			key: seal.key,
			digest: '0'.repeat(64),
			now: '2026-12-17T00:00:00.000Z',
		})
		disposers.push(() => deadPool.close())
		await expect(deadPool.clean([sampleRow])).rejects.toThrow(/digest|drifted|worker/i)
		const secondOutcome = await new Promise<{ readonly error: unknown }>((resolveSecond) => {
			const timer = setTimeout(() => {
				resolveSecond({ error: new Error('HANG_TIMEOUT') })
			}, 3_000)
			deadPool.clean([sampleRow]).then(
				() => {
					clearTimeout(timer)
					resolveSecond({ error: new Error('EXPECTED_REJECTION') })
				},
				(error: unknown) => {
					clearTimeout(timer)
					resolveSecond({ error })
				},
			)
		})
		expect(secondOutcome.error).toBeInstanceOf(Error)
		expect(secondOutcome.error instanceof Error ? secondOutcome.error.message : '').not.toBe(
			'HANG_TIMEOUT',
		)
	})

	it('rejects close() when the seal vault digest drifts while a worker is idle under high recheck', async () => {
		const tmp = createScratch({ prefix: 'foundry-pool-drift-' })
		disposers.push(() => tmp.destroy())

		const sealedA = join(tmp.path, 'sealed-a.txt')
		const sealedB = join(tmp.path, 'sealed-b.txt')
		writeFileSync(
			sealedA,
			'Confidential alpha evaluation sentence spanning more than eight tokens.',
			'utf8',
		)
		writeFileSync(
			sealedB,
			'Confidential beta replacement sentence spanning more than eight tokens.',
			'utf8',
		)

		const dbPath = join(tmp.path, 'seal.sqlite')
		const keyPath = join(tmp.path, 'seal.key')
		const sealA = createSealGuard({ database: dbPath, key: keyPath, windows: [8] })
		const sealB = createSealGuard({ database: dbPath, key: keyPath, windows: [8] })
		disposers.push(
			() => sealA.close(),
			() => sealB.close(),
		)
		const snapA = sealA.build({ sealed: [sealedA], ledgers: [] })

		const pool = createLakeWorkerPool({
			workers: 1,
			database: dbPath,
			key: keyPath,
			digest: snapA.digest,
			now: '2026-12-17T00:00:00.000Z',
			recheck: 60_000,
		})
		disposers.push(() => pool.close())

		const cleaned = await pool.clean([
			buildRawLakeInputFixture({
				key: 'drift-1',
				payload: 'Municipal bond reserve coverage remained steady throughout fiscal year 2025.',
			}),
		])
		expect(cleaned).toHaveLength(1)

		const snapB = sealB.build({ sealed: [sealedB], ledgers: [] })
		expect(snapB.digest).not.toBe(snapA.digest)
		await expect(pool.close()).rejects.toThrow(/drifted/i)
	})
})
