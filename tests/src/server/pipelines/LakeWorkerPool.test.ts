import type { FoundryMetricHandler, LakeRawInput } from '@src/server'
import { createRecorder, waitForDelay } from '@orkestrel/test'
import { createScratch } from '@orkestrel/test/server'
import { subscribe, unsubscribe } from 'node:diagnostics_channel'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { afterEach, describe, expect, it } from 'vitest'
import { FoundryError } from '@src/core'
import {
	createLakeWorkerPool,
	createSealGuard,
	LakeWorkerPool,
	measurePayloadBytes,
} from '@src/server'
import {
	buildLakeCleanPriorFixture,
	buildRawLakeInputFixture,
	collectMetricReadings,
	LAKE_WORKER_WAIT,
} from '../../../setupServer.js'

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
	}, 120_000)

	it.each<{
		readonly label: string
		readonly options: { readonly reuse?: boolean }
		readonly carried: boolean
	}>([
		{ label: 'absent', options: {}, carried: false },
		{ label: 'false', options: { reuse: false }, carried: false },
		{ label: 'true', options: { reuse: true }, carried: true },
	])(
		'forwards the reuse grant to every worker thread: $label',
		async ({ options, carried }) => {
			const tmp = createScratch({ prefix: 'foundry-pool-reuse-' })
			disposers.push(() => tmp.destroy())
			const sealedFile = join(tmp.path, 'sealed.txt')
			writeFileSync(
				sealedFile,
				'Confidential proprietary evaluation sentence spanning more than eight tokens.',
				'utf8',
			)
			const seal = createSealGuard({ database: join(tmp.path, 'seal.sqlite'), windows: [8] })
			disposers.push(() => seal.close())
			const { digest } = seal.build({ sealed: [sealedFile], ledgers: [] })
			const settings = {
				workers: 2,
				database: seal.database,
				key: seal.key,
				digest,
				now: '2026-12-17T00:00:00.000Z',
			}
			expect(() => Reflect.construct(LakeWorkerPool, [{ ...settings, reuse: 1 }])).toThrow(
				FoundryError,
			)
			const pool = new LakeWorkerPool({ ...settings, ...options })
			disposers.push(() => pool.close())
			const batches = ['Harbor tonnage reached 42 units.', 'Orchard yields fell by 7 percent.'].map(
				(payload): readonly LakeRawInput[] => [
					{
						...buildRawLakeInputFixture({ payload, format: 'text' }),
						structure: 'prose',
						prior: buildLakeCleanPriorFixture(payload),
					},
				],
			)
			// Two batches go out at once to two idle workers, so each thread answers one.
			const results = (await Promise.all(batches.map((batch) => pool.clean(batch)))).flat()
			const documents = results.flatMap(({ chunks }) => chunks.map(({ document }) => document))
			expect(documents).toHaveLength(2)
			expect(documents.map(({ metrics }) => metrics.declarations >= 900_001)).toStrictEqual([
				carried,
				carried,
			])
			expect(documents.map(({ hygiene }) => hygiene.score === 0.123)).toStrictEqual([
				carried,
				carried,
			])
		},
		120_000,
	)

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
			}, LAKE_WORKER_WAIT)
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
			}, LAKE_WORKER_WAIT)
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
	}, 120_000)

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
	}, 120_000)

	it('reports spawn and clean for each working thread and no clean for an idle one', async () => {
		const tmp = createScratch({ prefix: 'foundry-pool-meter-' })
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
		const options = {
			workers: 2,
			database: seal.database,
			key: seal.key,
			digest: snap.digest,
			now: '2026-12-17T00:00:00.000Z',
		}
		const rows = Array.from({ length: 6 }, (_, index) =>
			buildRawLakeInputFixture({
				key: `metered-${String(index)}`,
				payload: `Municipal utility réseau reserve note ${String(index)} stayed above statutory plan.`,
			}),
		)
		const bytes = rows.reduce((sum, row) => sum + measurePayloadBytes(row.payload), 0)

		const idle = createRecorder<Parameters<FoundryMetricHandler>>()
		const idlePool = createLakeWorkerPool({ ...options, metric: idle.handler })
		disposers.push(() => idlePool.close())
		await idlePool.clean(rows)
		await idlePool.close()
		expect(idle.calls.filter(([name]) => name === 'clean')).toHaveLength(1)
		expect(idle.calls.find(([name]) => name === 'clean')?.[2]).toMatchObject({ rows: 6, bytes })

		const busy = createRecorder<Parameters<FoundryMetricHandler>>()
		const opened = performance.now()
		const busyPool = createLakeWorkerPool({ ...options, metric: busy.handler })
		disposers.push(() => busyPool.close())
		await Promise.all([busyPool.clean(rows.slice(0, 4)), busyPool.clean(rows.slice(4))])
		await busyPool.close()
		const elapsed = performance.now() - opened
		const threads = [0, 1].map((worker) => collectMetricReadings(busy.calls, worker))
		expect(threads.map((readings) => [...readings.keys()])).toStrictEqual([
			['spawn', 'clean'],
			['spawn', 'clean'],
		])
		expect(busy.count).toBe(4)
		expect(threads.map((readings) => readings.get('clean')?.rows ?? 0).toSorted()).toStrictEqual([
			2, 4,
		])
		expect(threads.reduce((sum, readings) => sum + (readings.get('clean')?.bytes ?? 0), 0)).toBe(
			bytes,
		)
		const starts = threads.map((readings) => readings.get('spawn')?.value ?? Number.NaN)
		// Both starts fall inside the life of the pool.
		expect(starts.every((value) => value > 0 && value <= elapsed)).toBe(true)
		expect(threads.every((readings) => (readings.get('spawn')?.cpu ?? Number.NaN) >= 0)).toBe(true)
		expect(threads.every((readings) => readings.get('clean')?.memory !== undefined)).toBe(true)
	}, 120_000)

	it('cleans and shuts down when the handler throws on every reading', async () => {
		const tmp = createScratch({ prefix: 'foundry-pool-throw-' })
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
		const recorder = createRecorder<Parameters<FoundryMetricHandler>>()
		const pool = createLakeWorkerPool({
			workers: 1,
			database: seal.database,
			key: seal.key,
			digest: snap.digest,
			now: '2026-12-17T00:00:00.000Z',
			metric: (name, value, reading) => {
				recorder.handler(name, value, reading)
				throw new Error('handler refused')
			},
		})
		disposers.push(() => pool.close())
		await expect(
			pool.clean([
				buildRawLakeInputFixture({
					key: 'throw-1',
					payload: 'Municipal bond reserve coverage remained steady throughout fiscal year 2025.',
				}),
			]),
		).resolves.toHaveLength(1)
		await expect(pool.close()).resolves.toBeUndefined()
		expect(recorder.calls.map(([name]) => name)).toStrictEqual(['spawn', 'clean'])
	}, 120_000)

	it('drops the readings of a worker that is busy at close', async () => {
		const tmp = createScratch({ prefix: 'foundry-pool-busy-' })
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
		const recorder = createRecorder<Parameters<FoundryMetricHandler>>()
		const pool = createLakeWorkerPool({
			workers: 1,
			database: seal.database,
			key: seal.key,
			digest: snap.digest,
			now: '2026-12-17T00:00:00.000Z',
			metric: recorder.handler,
		})
		disposers.push(() => pool.close())
		await pool.clean([buildRawLakeInputFixture({ key: 'settled' })])
		const pending = Promise.allSettled([pool.clean([buildRawLakeInputFixture({ key: 'busy' })])])
		// The pool dispatches in microtasks and reads answers in event-loop turns. This callback runs between the two, so the batch is in flight whatever the worker's speed.
		await new Promise<void>((resolve) => process.nextTick(resolve))
		await pool.close()
		expect(await pending).toMatchObject([
			{
				status: 'rejected',
				reason: { message: 'LakeWorkerPool closed before batch completion.' },
			},
		])
		expect(recorder.calls.map(([name]) => name)).toStrictEqual(['spawn'])
		// Nothing signals that a late reading will not come, so its absence needs an open window.
		await waitForDelay(50)
		expect(recorder.count).toBe(1)
	}, 120_000)

	it('refuses a worker message with a negative wall time or count', async () => {
		const tmp = createScratch({ prefix: 'foundry-pool-wire-' })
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
		const created = createRecorder<readonly [event: unknown, channel: string | symbol]>()
		subscribe('worker_threads', created.handler)
		disposers.push(() => {
			unsubscribe('worker_threads', created.handler)
		})
		const recorder = createRecorder<Parameters<FoundryMetricHandler>>()
		const pool = createLakeWorkerPool({
			workers: 1,
			database: seal.database,
			key: seal.key,
			digest: snap.digest,
			now: '2026-12-17T00:00:00.000Z',
			metric: recorder.handler,
		})
		disposers.push(() => pool.close())
		const workers = created.calls
			.map(([event]): unknown => Reflect.get(Object(event), 'worker'))
			.filter((worker) => worker instanceof Worker)
		expect(workers).toHaveLength(1)
		for (const worker of workers) {
			worker.emit('message', { metric: 'clean', value: -1, reading: {} })
			worker.emit('message', { metric: 'clean', value: 1, reading: { rows: -5 } })
			worker.emit('message', { metric: 'clean', value: 1, reading: { rows: 5 } })
		}
		expect(recorder.calls).toStrictEqual([['clean', 1, { rows: 5, worker: 0 }]])
	}, 120_000)

	it('reads a batch answer that carries a metric member when no handler is set', async () => {
		const tmp = createScratch({ prefix: 'foundry-pool-member-' })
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
		const created = createRecorder<readonly [event: unknown, channel: string | symbol]>()
		subscribe('worker_threads', created.handler)
		disposers.push(() => {
			unsubscribe('worker_threads', created.handler)
		})
		const pool = createLakeWorkerPool({
			workers: 1,
			database: seal.database,
			key: seal.key,
			digest: snap.digest,
			now: '2026-12-17T00:00:00.000Z',
		})
		disposers.push(() => pool.close())
		await pool.clean([buildRawLakeInputFixture({ key: 'settled' })])
		const pending = Promise.allSettled([pool.clean([buildRawLakeInputFixture({ key: 'busy' })])])
		// Runs after the microtasks that dispatch the batch and before the turn that could read its answer.
		await new Promise<void>((resolve) => process.nextTick(resolve))
		const workers = created.calls
			.map(([event]): unknown => Reflect.get(Object(event), 'worker'))
			.filter((worker) => worker instanceof Worker)
		for (const worker of workers) {
			worker.emit('message', { metric: 'clean', batchId: 2, error: 'worker refused' })
		}
		expect(await pending).toMatchObject([
			{ status: 'rejected', reason: { message: 'worker refused' } },
		])
	}, 120_000)

	it.each([
		{ metered: false, messages: ['ready', 'batchId', 'shutdownAck'] },
		{ metered: true, messages: ['metric', 'ready', 'batchId', 'metric', 'shutdownAck'] },
	])(
		'exchanges only $messages with a worker when metered is $metered',
		async (scenario) => {
			const tmp = createScratch({ prefix: 'foundry-pool-silent-' })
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
			const received = createRecorder<readonly [message: unknown]>()
			const readings = createRecorder<Parameters<FoundryMetricHandler>>()
			// Node publishes each worker here at construction, before its first message can arrive.
			const created = createRecorder<readonly [event: unknown, channel: string | symbol]>()
			subscribe('worker_threads', created.handler)
			disposers.push(() => {
				unsubscribe('worker_threads', created.handler)
			})
			const pool = createLakeWorkerPool({
				workers: 1,
				database: seal.database,
				key: seal.key,
				digest: snap.digest,
				now: '2026-12-17T00:00:00.000Z',
				...(scenario.metered ? { metric: readings.handler } : {}),
			})
			disposers.push(() => pool.close())
			const workers = created.calls
				.map(([event]): unknown => Reflect.get(Object(event), 'worker'))
				.filter((worker) => worker instanceof Worker)
			expect(workers).toHaveLength(1)
			for (const worker of workers) worker.on('message', received.handler)
			await pool.clean([
				buildRawLakeInputFixture({
					key: 'silent-1',
					payload: 'Municipal bond reserve coverage remained steady throughout fiscal year 2025.',
				}),
			])
			await pool.close()
			expect(received.calls.map(([message]) => Object.keys(Object(message))[0])).toStrictEqual(
				scenario.messages,
			)
			expect(readings.count).toBe(scenario.metered ? 2 : 0)
		},
		120_000,
	)
})
