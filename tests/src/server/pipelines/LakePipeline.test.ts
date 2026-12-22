import type { FoundryMetricHandler, LakeRawInput } from '@src/server'
import { isRecord, parseJSON } from '@orkestrel/contract'
import { createRecorder, waitForCondition } from '@orkestrel/test'
import { createScratch } from '@orkestrel/test/server'
import { createHash } from 'node:crypto'
import { subscribe, unsubscribe } from 'node:diagnostics_channel'
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs'
import { availableParallelism } from 'node:os'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { afterEach, describe, expect, it } from 'vitest'
import { createSQLiteDatabase } from '@orkestrel/sqlite'
import { computeCanonicalDigest, FoundryError } from '@src/core'
import {
	CatalogStore,
	computePipelineWorkers,
	createSealGuard,
	DEFAULT_PIPELINE_WORKER_BYTES,
	DrivePublisher,
	FOUNDRY_SIGNALS_VERSION,
	LakeExporter,
	LakePipeline,
	measurePayloadBytes,
	SealGuard,
	ShardStore,
} from '@src/server'
import {
	buildLakeCleanPriorFixture,
	buildRawLakeInputFixture,
	collectMetricReadings,
	createStubDriveClient,
	explainSQLiteQueryPlan,
	generateLedgerDriftStream,
	LAKE_WORKER_WAIT,
	wrapSealWithBlockedToken,
} from '../../../setupServer.js'

const disposers: Array<() => void> = []

describe('LakePipeline streaming multi-zone ingestion', () => {
	afterEach(() => {
		while (disposers.length > 0) {
			disposers.pop()?.()
		}
	})

	it('meters an in-process ingest in list order with figures equal to the result', async () => {
		const tmp = createScratch({ prefix: 'foundry-pipe-meter-' })
		disposers.push(() => tmp.destroy())

		const sealedPath = join(tmp.path, 'sealed.txt')
		writeFileSync(
			sealedPath,
			'Closed evaluation sentinel sentence spanning more than eight consecutive tokens here.',
		)
		const seal = new SealGuard({ database: join(tmp.path, 'seal.sqlite') })
		disposers.push(() => seal.close())
		seal.build({ sealed: [sealedPath], ledgers: [] })

		const rows = [
			...Array.from({ length: 6 }, (_, index) =>
				buildRawLakeInputFixture({
					key: `open-${String(index)}`,
					payload: `Regional réseau freight ledger ${String(index)} lists harbor tonnage ${String(index * 17)} beside rainfall marker${String(index * 31)} and orchard yields.`,
				}),
			),
			buildRawLakeInputFixture({
				key: 'open-repeat',
				payload:
					'Regional réseau freight ledger 0 lists harbor tonnage 0 beside rainfall marker0 and orchard yields.',
			}),
			buildRawLakeInputFixture({
				key: 'share-alike',
				identifier: 'CC-BY-SA-4.0',
				payload:
					'Municipal bridge inspection notes describe annual maintenance budgets for seven districts.',
			}),
		]
		const input = { release: 'v1', inputs: rows, seal, compress: false }
		const pipeline = new LakePipeline({ workers: 1, shards: { compress: false } })
		const recorder = createRecorder<Parameters<FoundryMetricHandler>>()
		const metered = await pipeline.ingest({
			...input,
			root: join(tmp.path, 'metered'),
			metric: recorder.handler,
		})
		const readings = collectMetricReadings(recorder.calls)
		expect([...readings.keys()]).toStrictEqual([
			'read',
			'clean',
			'order',
			'shard',
			'catalog',
			'manifest',
			'ingest',
		])
		expect(recorder.count).toBe(readings.size)

		const bytes = rows.reduce((sum, row) => sum + measurePayloadBytes(row.payload), 0)
		const { sovereign, adapter, stress } = metered.counts
		const written = sovereign + adapter + stress
		expect(sovereign).toBe(6)
		expect(adapter).toBe(1)
		expect(readings.get('read')).toMatchObject({ rows: 8, bytes })
		expect(readings.get('read')?.queue).toBeUndefined()
		expect(readings.get('clean')).toMatchObject({ rows: 8, bytes })
		expect(readings.get('clean')?.cache).toBeUndefined()
		// The repeated document enters deduplication and leaves no shard row.
		expect(readings.get('order')?.rows).toBe(written + 1)
		expect(readings.get('shard')?.rows).toBe(written)
		expect(readings.get('shard')?.bytes).toBeGreaterThan(metered.sovereign?.totals.raw ?? Infinity)
		expect(readings.get('shard')?.queue?.peak).toBeGreaterThan(0)
		expect(readings.get('catalog')?.rows).toBe(written)
		expect(readings.get('ingest')?.rows).toBe(written)
		expect(
			[...readings].filter(([, { memory }]) => memory !== undefined).map(([name]) => name),
		).toStrictEqual(['ingest'])

		const whole = readings.get('ingest')?.value ?? 0
		expect([...readings.values()].every(({ value }) => value > 0 && value <= whole)).toBe(true)
		expect([...readings.values()].every(({ cpu }) => cpu !== undefined)).toBe(true)

		const plain = await pipeline.ingest({ ...input, root: join(tmp.path, 'plain') })
		expect(plain.counts).toStrictEqual(metered.counts)
		expect(plain.sovereign?.shards.map((shard) => shard.digest)).toStrictEqual(
			metered.sovereign?.shards.map((shard) => shard.digest),
		)
		expect(recorder.count).toBe(readings.size)
	})

	it('meters a worker ingest whose threads and calling thread sum to the inputs cleaned', async () => {
		const tmp = createScratch({ prefix: 'foundry-pipe-meter-2w-' })
		disposers.push(() => tmp.destroy())

		const sealedPath = join(tmp.path, 'sealed.txt')
		writeFileSync(
			sealedPath,
			'Closed evaluation sentinel sentence spanning more than eight consecutive tokens here.',
		)
		const seal = new SealGuard({ database: join(tmp.path, 'seal.sqlite') })
		disposers.push(() => seal.close())
		seal.build({ sealed: [sealedPath], ledgers: [] })

		const rows = Array.from({ length: 150 }, (_, index) =>
			buildRawLakeInputFixture({
				key: `metered-${String(index)}`,
				format: 'markdown',
				payload: `Document number ${String(index)} reports audited segment index ${String(index * 13)} with distinct operational commentary token${String(index * 29)} and balanced inventory metrics.`,
			}),
		)
		const bytes = rows.reduce((sum, row) => sum + measurePayloadBytes(row.payload), 0)
		const pipeline = new LakePipeline({ workers: 2, dedup: 'memory' })
		const input = { release: 'v1', inputs: rows, seal, compress: true }
		const cache = {
			directory: join(tmp.path, 'bucket-cache'),
			key: 'metered-bucket',
			sourceDigest: 'c'.repeat(64),
		}
		const cold = createRecorder<Parameters<FoundryMetricHandler>>()
		const metered = await pipeline.ingest({
			...input,
			root: join(tmp.path, 'cold'),
			cache,
			metric: cold.handler,
		})
		const calling = collectMetricReadings(cold.calls)
		const threads = [0, 1].map((worker) => collectMetricReadings(cold.calls, worker))
		expect(calling.get('clean')).toStrictEqual({ value: 0, cache: { hits: 0, misses: 150 } })
		expect(calling.get('read')).toMatchObject({ rows: 150, bytes })
		expect(calling.get('read')?.queue?.peak).toBeGreaterThan(1)
		expect(threads.every((readings) => readings.has('spawn'))).toBe(true)
		expect(threads.reduce((sum, readings) => sum + (readings.get('clean')?.rows ?? 0), 0)).toBe(150)
		expect(threads.reduce((sum, readings) => sum + (readings.get('clean')?.bytes ?? 0), 0)).toBe(
			bytes,
		)
		expect(cold.calls.at(-1)?.[0]).toBe('ingest')

		const plain = await pipeline.ingest({ ...input, root: join(tmp.path, 'plain') })
		expect(plain.counts).toStrictEqual(metered.counts)
		expect(plain.sovereign?.shards.map((shard) => shard.digest)).toStrictEqual(
			metered.sovereign?.shards.map((shard) => shard.digest),
		)

		// Unread inputs prove the warm run is served from the cache alone.
		const warm = createRecorder<Parameters<FoundryMetricHandler>>()
		const replayed = await pipeline.ingest({
			...input,
			inputs: [],
			root: join(tmp.path, 'warm'),
			cache,
			metric: warm.handler,
		})
		expect(replayed.counts.sovereign).toBe(metered.counts.sovereign)
		const replay = collectMetricReadings(warm.calls)
		expect(warm.count).toBe(replay.size)
		expect(replay.has('read')).toBe(false)
		expect(replay.get('clean')).toMatchObject({ rows: 150, cache: { hits: 150, misses: 0 } })
		expect(replay.get('clean')?.bytes).toBeUndefined()
		expect(replay.get('clean')?.value).toBeGreaterThan(0)
	}, 120_000)

	it('counts the cache misses of the rows an in-process ingest cleaned before its source threw', async () => {
		const tmp = createScratch({ prefix: 'foundry-pipe-miss-' })
		disposers.push(() => tmp.destroy())

		const sealedPath = join(tmp.path, 'sealed.txt')
		writeFileSync(
			sealedPath,
			'Closed evaluation sentinel sentence spanning more than eight consecutive tokens here.',
		)
		const seal = new SealGuard({ database: join(tmp.path, 'seal.sqlite') })
		disposers.push(() => seal.close())
		seal.build({ sealed: [sealedPath], ledgers: [] })

		const recorder = createRecorder<Parameters<FoundryMetricHandler>>()
		await expect(
			new LakePipeline({ workers: 1, dedup: 'memory' }).ingest({
				release: 'v1',
				root: join(tmp.path, 'lake'),
				cache: {
					directory: join(tmp.path, 'bucket-cache'),
					key: 'throwing-bucket',
					sourceDigest: 'c'.repeat(64),
				},
				inputs: {
					async *[Symbol.asyncIterator]() {
						yield* Array.from({ length: 70 }, (_, index) =>
							buildRawLakeInputFixture({ key: `row-${String(index)}` }),
						)
						throw new Error('source refused')
					},
				},
				seal,
				metric: recorder.handler,
			}),
		).rejects.toThrow('source refused')
		// One batch of 64 reached the consumer and 6 cleaned rows never did.
		expect(collectMetricReadings(recorder.calls).get('clean')).toMatchObject({
			rows: 70,
			cache: { hits: 0, misses: 70 },
		})
	})

	it.each([{ metered: false }, { metered: true }])(
		'rejects with the cleaning error when closing the source also fails and metered is $metered',
		async ({ metered }) => {
			const tmp = createScratch({ prefix: 'foundry-pipe-close-' })
			disposers.push(() => tmp.destroy())

			const sealedPath = join(tmp.path, 'sealed.txt')
			writeFileSync(
				sealedPath,
				'Closed evaluation sentinel sentence spanning more than eight consecutive tokens here.',
			)
			const seal = new SealGuard({ database: join(tmp.path, 'seal.sqlite') })
			disposers.push(() => seal.close())
			seal.build({ sealed: [sealedPath], ledgers: [] })

			const closed = createRecorder<readonly []>()
			const recorder = createRecorder<Parameters<FoundryMetricHandler>>()
			await expect(
				new LakePipeline({ workers: 1, dedup: 'memory' }).ingest({
					release: 'v1',
					root: join(tmp.path, 'lake'),
					inputs: {
						[Symbol.asyncIterator]() {
							return {
								next: async () => ({
									done: false,
									value: {
										...buildRawLakeInputFixture(),
										// Only the cleaner reads the licence, so the throw comes from cleaning.
										get licence(): LakeRawInput['licence'] {
											throw new Error('cleaning refused')
										},
									},
								}),
								return: async () => {
									closed.handler()
									throw new Error('close refused')
								},
							}
						},
					},
					seal,
					...(metered ? { metric: recorder.handler } : {}),
				}),
			).rejects.toThrow('cleaning refused')
			expect(closed.count).toBe(1)
			expect(recorder.calls.some(([name]) => name === 'clean')).toBe(metered)
		},
	)

	it('counts the cache misses of worker batches that settled before the source threw', async () => {
		const tmp = createScratch({ prefix: 'foundry-pipe-miss-2w-' })
		disposers.push(() => tmp.destroy())

		const sealedPath = join(tmp.path, 'sealed.txt')
		writeFileSync(
			sealedPath,
			'Closed evaluation sentinel sentence spanning more than eight consecutive tokens here.',
		)
		const seal = new SealGuard({ database: join(tmp.path, 'seal.sqlite') })
		disposers.push(() => seal.close())
		seal.build({ sealed: [sealedPath], ledgers: [] })

		const created = createRecorder<readonly [event: unknown, channel: string | symbol]>()
		subscribe('worker_threads', created.handler)
		disposers.push(() => {
			unsubscribe('worker_threads', created.handler)
		})
		const received = createRecorder<readonly [message: unknown]>()
		const recorder = createRecorder<Parameters<FoundryMetricHandler>>()
		await expect(
			new LakePipeline({ workers: 2, dedup: 'memory' }).ingest({
				release: 'v1',
				root: join(tmp.path, 'lake'),
				cache: {
					directory: join(tmp.path, 'bucket-cache'),
					key: 'throwing-bucket',
					sourceDigest: 'c'.repeat(64),
				},
				inputs: {
					async *[Symbol.asyncIterator]() {
						const rows = Array.from({ length: 129 }, (_, index) =>
							buildRawLakeInputFixture({ key: `row-${String(index)}` }),
						)
						// Row 65 outgrows the probe, so the pool exists when this generator resumes.
						yield* rows.slice(0, 65)
						for (const [event] of created.calls) {
							const worker: unknown = Reflect.get(Object(event), 'worker')
							if (worker instanceof Worker) worker.on('message', received.handler)
						}
						yield* rows.slice(65)
						await waitForCondition(
							'both cleaned batches',
							() =>
								received.calls.filter(([message]) => Reflect.has(Object(message), 'results'))
									.length === 2,
							{ budget: LAKE_WORKER_WAIT },
						)
						throw new Error('source refused')
					},
				},
				seal,
				metric: recorder.handler,
			}),
		).rejects.toThrow('source refused')
		expect(collectMetricReadings(recorder.calls).get('clean')).toStrictEqual({
			value: 0,
			cache: { hits: 0, misses: 129 },
		})
		expect(
			recorder.calls
				.filter(([name, , reading]) => name === 'clean' && reading.worker !== undefined)
				.reduce((sum, [, , reading]) => sum + (reading.rows ?? 0), 0),
		).toBe(129)
	}, 120_000)

	it('reports the canonical lookups of a flush whose shard write fails', async () => {
		const tmp = createScratch({ prefix: 'foundry-pipe-flush-' })
		disposers.push(() => tmp.destroy())

		const sealedPath = join(tmp.path, 'sealed.txt')
		writeFileSync(
			sealedPath,
			'Closed evaluation sentinel sentence spanning more than eight consecutive tokens here.',
		)
		const seal = new SealGuard({ database: join(tmp.path, 'seal.sqlite') })
		disposers.push(() => seal.close())
		seal.build({ sealed: [sealedPath], ledgers: [] })

		const zone = join(tmp.path, 'lake', 'sovereign-lake')
		const recorder = createRecorder<Parameters<FoundryMetricHandler>>()
		await expect(
			new LakePipeline({ workers: 1, dedup: 'memory', shards: { compress: false } }).ingest({
				release: 'v1',
				root: join(tmp.path, 'lake'),
				inputs: {
					async *[Symbol.asyncIterator]() {
						yield* Array.from({ length: 100 }, (_, index) => ({
							...buildRawLakeInputFixture({
								key: `canonical-${String(index)}`,
								canonical: true,
								payload: `Regional freight ledger ${String(index)} lists harbor tonnage ${String(index * 17)} beside rainfall marker${String(index * 31)} and orchard yields.`,
							}),
							parent: '0'.repeat(64),
							chunk: { index: 0, count: 1 },
						}))
						// Canonical rows reach their shard only in the flush, which finds no staging directory.
						for (const name of readdirSync(zone)) {
							rmSync(join(zone, name, 'shards'), { recursive: true, force: true })
						}
					},
				},
				seal,
				compress: false,
				metric: recorder.handler,
			}),
		).rejects.toThrow(/closed streaming row/)
		const cache = collectMetricReadings(recorder.calls).get('order')?.cache
		expect(cache?.misses).toBe(1)
		expect(cache?.hits).toBeGreaterThan(0)
	})

	it('reports a full dispatch window and the time the reads stood parked on it', async () => {
		const tmp = createScratch({ prefix: 'foundry-pipe-window-' })
		disposers.push(() => tmp.destroy())

		const sealedPath = join(tmp.path, 'sealed.txt')
		writeFileSync(
			sealedPath,
			'Closed evaluation sentinel sentence spanning more than eight consecutive tokens here.',
		)
		const seal = new SealGuard({ database: join(tmp.path, 'seal.sqlite') })
		disposers.push(() => seal.close())
		seal.build({ sealed: [sealedPath], ledgers: [] })

		// Each row alone passes the byte ceiling of a batch, so every row is one batch.
		const rows = Array.from({ length: 12 }, (_, index) =>
			buildRawLakeInputFixture({
				key: `window-${String(index)}`,
				payload: `Freight ledger ${String(index)} lists harbor tonnage. `.repeat(
					Math.ceil(DEFAULT_PIPELINE_WORKER_BYTES / 40),
				),
			}),
		)
		const recorder = createRecorder<Parameters<FoundryMetricHandler>>()
		await new LakePipeline({ workers: 2, dedup: 'memory' }).ingest({
			release: 'v1',
			root: join(tmp.path, 'lake'),
			inputs: rows,
			seal,
			metric: recorder.handler,
		})
		const queue = collectMetricReadings(recorder.calls).get('read')?.queue
		expect(queue?.peak).toBe(8)
		expect(queue?.wait).toBeGreaterThan(0)
	}, 120_000)

	it('starts the host-derived worker count when the workers option is absent', async () => {
		const tmp = createScratch({ prefix: 'foundry-pipe-default-' })
		disposers.push(() => tmp.destroy())

		const sealedPath = join(tmp.path, 'sealed.txt')
		writeFileSync(
			sealedPath,
			'Closed evaluation sentinel sentence spanning more than eight consecutive tokens here.',
		)
		const seal = new SealGuard({ database: join(tmp.path, 'seal.sqlite') })
		disposers.push(() => seal.close())
		seal.build({ sealed: [sealedPath], ledgers: [] })

		const created = createRecorder<readonly [event: unknown, channel: string | symbol]>()
		subscribe('worker_threads', created.handler)
		disposers.push(() => {
			unsubscribe('worker_threads', created.handler)
		})
		// The 65th row outgrows the probe, so the pool starts.
		await new LakePipeline({ dedup: 'memory' }).ingest({
			release: 'v1',
			root: join(tmp.path, 'lake'),
			inputs: Array.from({ length: 65 }, (_, index) =>
				buildRawLakeInputFixture({ key: `row-${String(index)}` }),
			),
			seal,
		})
		expect(created.count).toBe(computePipelineWorkers(availableParallelism()))
	}, 120_000)

	it('reads the handler one time and refuses a null one', async () => {
		const tmp = createScratch({ prefix: 'foundry-pipe-handler-' })
		disposers.push(() => tmp.destroy())

		const sealedPath = join(tmp.path, 'sealed.txt')
		writeFileSync(
			sealedPath,
			'Closed evaluation sentinel sentence spanning more than eight consecutive tokens here.',
		)
		const seal = new SealGuard({ database: join(tmp.path, 'seal.sqlite') })
		disposers.push(() => seal.close())
		seal.build({ sealed: [sealedPath], ledgers: [] })

		const reads = createRecorder<readonly []>()
		const recorder = createRecorder<Parameters<FoundryMetricHandler>>()
		const pipeline = new LakePipeline({ workers: 2, dedup: 'memory' })
		await pipeline.ingest({
			release: 'v1',
			root: join(tmp.path, 'lake'),
			inputs: Array.from({ length: 66 }, (_, index) =>
				buildRawLakeInputFixture({ key: `row-${String(index)}` }),
			),
			seal,
			get metric() {
				reads.handler()
				return recorder.handler
			},
		})
		// The pool is created mid-call, so a later read would let a caller swap its handler.
		expect(recorder.calls.some(([name]) => name === 'spawn')).toBe(true)
		expect(reads.count).toBe(1)

		await expect(
			Reflect.apply(pipeline.ingest, pipeline, [
				{ release: 'v2', root: join(tmp.path, 'lake'), inputs: [], seal, metric: null },
			]),
		).rejects.toMatchObject({ code: 'ARGUMENT' })
	}, 120_000)

	it('refuses a cache together with reuse before it writes a release', async () => {
		const tmp = createScratch({ prefix: 'foundry-pipe-reuse-cache-' })
		disposers.push(() => tmp.destroy())

		const sealedPath = join(tmp.path, 'sealed.txt')
		writeFileSync(
			sealedPath,
			'Closed evaluation sentinel sentence spanning more than eight consecutive tokens here.',
		)
		const seal = new SealGuard({ database: join(tmp.path, 'seal.sqlite') })
		disposers.push(() => seal.close())
		seal.build({ sealed: [sealedPath], ledgers: [] })

		const root = join(tmp.path, 'lake')
		const cache = {
			directory: join(tmp.path, 'cache'),
			key: 'bucket',
			sourceDigest: 'a'.repeat(64),
		}
		const inputs = [buildRawLakeInputFixture({ key: 'row-0' })]
		await expect(
			new LakePipeline({ workers: 1, reuse: true }).ingest({
				release: 'v1',
				root,
				inputs,
				seal,
				cache,
			}),
		).rejects.toMatchObject({ code: 'ARGUMENT', context: { key: 'cache' } })
		expect(existsSync(root)).toBe(false)
		expect(existsSync(cache.directory)).toBe(false)

		// Control: either option alone ingests the same row.
		const cached = await new LakePipeline({ workers: 1 }).ingest({
			release: 'v1',
			root,
			inputs,
			seal,
			cache,
		})
		const reusing = await new LakePipeline({ workers: 1, reuse: true }).ingest({
			release: 'v2',
			root,
			inputs,
			seal,
		})
		expect(cached.counts.sovereign).toBe(1)
		expect(reusing.counts).toStrictEqual(cached.counts)
	}, 120_000)

	it('reports the measured stages of an ingest that throws and survives a throwing handler', async () => {
		const tmp = createScratch({ prefix: 'foundry-pipe-meter-throw-' })
		disposers.push(() => tmp.destroy())

		const sealedPath = join(tmp.path, 'sealed.txt')
		writeFileSync(
			sealedPath,
			'Closed evaluation sentinel sentence spanning more than eight consecutive tokens here.',
		)
		const seal = new SealGuard({ database: join(tmp.path, 'seal.sqlite') })
		disposers.push(() => seal.close())
		seal.build({ sealed: [sealedPath], ledgers: [] })

		const recorder = createRecorder<Parameters<FoundryMetricHandler>>()
		const pipeline = new LakePipeline({ workers: 1, shards: { compress: false } })
		await expect(
			pipeline.ingest({
				release: 'v1',
				root: join(tmp.path, 'broken'),
				inputs: {
					async *[Symbol.asyncIterator]() {
						yield buildRawLakeInputFixture({ key: 'only' })
						throw new Error('source refused')
					},
				},
				seal,
				metric: recorder.handler,
			}),
		).rejects.toThrow('source refused')
		const readings = collectMetricReadings(recorder.calls)
		expect(readings.get('read')?.rows).toBe(1)
		expect([...readings.keys()].at(-1)).toBe('ingest')
		// The row figure falls at the end of the call, so a refused call leaves it unmeasured.
		expect(readings.get('ingest')?.rows).toBeUndefined()

		const survived = await pipeline.ingest({
			release: 'v1',
			root: join(tmp.path, 'survived'),
			inputs: [buildRawLakeInputFixture({ key: 'only' })],
			seal,
			metric: () => {
				throw new Error('handler refused')
			},
		})
		expect(survived.counts.sovereign).toBe(1)
	})

	it('accepts parquet option cleanly via resolveOptions and streams parquet records lazily', async () => {
		const tmp = createScratch({ prefix: 'foundry-pipe-pq-' })
		disposers.push(() => tmp.destroy())

		const sealedPath = join(tmp.path, 'sealed.txt')
		writeFileSync(
			sealedPath,
			'Proprietary sealed test question exceeding eight normalized words here.',
		)
		const seal = new SealGuard({ database: join(tmp.path, 'seal.sqlite') })
		disposers.push(() => seal.close())
		seal.build({ sealed: [sealedPath], ledgers: [] })

		const pipeline = new LakePipeline({
			batch: 100,
			shards: { compress: false },
			async *parquet(parquetPath) {
				yield buildRawLakeInputFixture({
					key: `pq-${parquetPath}`,
					payload: 'Audited operating margin reached 18 percent in fiscal 2025.',
				})
			},
		})

		const res = await pipeline.ingest({
			release: 'v1-pq',
			root: join(tmp.path, 'lake'),
			inputs: [
				buildRawLakeInputFixture({
					key: 'pq-file',
					format: 'parquet',
					payload: 'data.parquet',
				}),
			],
			seal,
			compress: false,
		})

		expect(res.counts.sovereign).toBe(1)
		expect(res.sovereign?.totals.rows).toBe(1)
	})

	it('routes zones cleanly, preserves code syntax, skips URL locator guard, and detects pre-scrub seals', async () => {
		const tmp = createScratch({ prefix: 'foundry-pipe-zones-' })
		disposers.push(() => tmp.destroy())

		const sealedPath = join(tmp.path, 'sealed.txt')
		writeFileSync(
			sealedPath,
			'Alpha beta gamma delta test@example.com epsilon zeta eta theta secret window.',
		)
		const seal = new SealGuard({ database: join(tmp.path, 'seal.sqlite') })
		disposers.push(() => seal.close())
		seal.build({ sealed: [sealedPath], ledgers: [] })

		const lakeRoot = join(tmp.path, 'lake')
		const pipeline = new LakePipeline({ shards: { compress: false } })
		const res = await pipeline.ingest({
			release: 'v1',
			root: lakeRoot,
			inputs: [
				buildRawLakeInputFixture({
					key: 'code-1',
					locator: 'https://example.org/adapter/docs',
					format: 'code',
					payload: 'export function sum(a: number, b: number): number {\n\treturn a + b\n}\n',
				}),
				buildRawLakeInputFixture({
					key: 'prose-1',
					locator: 'https://example.org/sovereign/doc1',
					payload: 'Quarterly net cash flow rose twenty percent to $45 million cleanly.',
				}),
				buildRawLakeInputFixture({
					key: 'prose-2',
					locator: 'https://example.org/sovereign/doc2',
					payload: 'Annual debt maturity remained fixed at $12 million in fiscal 2026.',
				}),
				buildRawLakeInputFixture({
					key: 'gpl-adapter',
					identifier: 'GPL-3.0-only',
					evidence: 'COPYING',
					payload: 'Copyleft adapter training text with clean prose sentences.',
				}),
				buildRawLakeInputFixture({
					key: 'eval-stress',
					identifier: 'CC-BY-NC-4.0',
					evidence: 'LICENSE-NC',
					payload: 'Non-commercial evaluation record quarantined out of sovereign.',
				}),
				buildRawLakeInputFixture({
					key: 'missing-proof',
					payload: 'Must fail without explicit proof basis.',
					proof: undefined,
				}),
				buildRawLakeInputFixture({
					key: 'bad-prescrub-seal',
					payload: 'Alpha beta gamma delta test@example.com epsilon zeta eta theta secret window.',
				}),
				buildRawLakeInputFixture({
					key: 'bad-local-locator',
					locator: join(tmp.path, 'holdout', 'secret.txt'),
					payload: 'Local holdout path gets rejected by seal locator guard.',
				}),
				buildRawLakeInputFixture({
					key: 'unverified-wrapper',
					verified: false,
					payload: 'Unverified licence wrapper gets quarantined cleanly.',
				}),
			],
			seal,
			compress: false,
		})

		expect(res.counts.sovereign).toBe(3)
		expect(res.counts.adapter).toBe(1)
		expect(res.counts.stress).toBe(1)
		expect(res.counts.seal).toBe(2)
		expect(res.counts.quarantined).toBe(2)

		const sovCatalog = new CatalogStore({
			zone: 'sovereign',
			path: join(lakeRoot, 'sovereign-lake', 'v1', 'catalog', 'sovereign-lake.sqlite'),
			readonly: true,
		})
		disposers.push(() => sovCatalog.close())
		sovCatalog.open()
		expect(sovCatalog.sources()[0]?.digest).toHaveLength(64)

		await expect(
			pipeline.ingest({
				release: 'v1',
				root: lakeRoot,
				inputs: [buildRawLakeInputFixture({ key: 'dup-release' })],
				seal,
			}),
		).rejects.toThrow(/already exists/i)
		expect(existsSync(join(lakeRoot, 'sovereign-lake', 'v1', 'manifest.json'))).toBe(true)
	})

	it('quarantines missing proof explicitly without falling back to evidence parsing', async () => {
		const tmp = createScratch({ prefix: 'foundry-pipe-proof-' })
		disposers.push(() => tmp.destroy())

		const sealedPath = join(tmp.path, 'sealed.txt')
		writeFileSync(sealedPath, 'Sealed corpus text phrase exceeding minimum window threshold.')
		const seal = new SealGuard({ database: join(tmp.path, 'seal.sqlite') })
		disposers.push(() => seal.close())
		seal.build({ sealed: [sealedPath], ledgers: [] })

		const base = buildRawLakeInputFixture({ key: 'raw-no-proof' })
		const withoutProof = Object.freeze({
			...base,
			licence: Object.freeze({
				identifier: 'MIT',
				evidence: 'Repository LICENSE',
				attribution: 'Orkestrel Corpus Contributors',
				verified: true,
			}),
		})

		const pipeline = new LakePipeline({ shards: { compress: false } })
		const res = await pipeline.ingest({
			release: 'v1-empty',
			root: join(tmp.path, 'lake'),
			inputs: [withoutProof],
			seal,
			compress: false,
		})

		expect(res.sovereign).toBeUndefined()
		expect(res.counts.sovereign).toBe(0)
		expect(res.counts.quarantined).toBe(1)
	})

	it('normalizes US-Gov-PD citations, guards file:// locators, keys attribution in sourceId, and blocks multi-zone release reuse', async () => {
		const tmp = createScratch({ prefix: 'foundry-pipe-r2-' })
		disposers.push(() => tmp.destroy())

		const sealedPath = join(tmp.path, 'sealed.txt')
		writeFileSync(sealedPath, 'Sealed corpus phrase exceeding eight words minimum threshold.')
		const seal = new SealGuard({ database: join(tmp.path, 'seal.sqlite') })
		disposers.push(() => seal.close())
		seal.build({ sealed: [sealedPath], ledgers: [] })

		const lakeRoot = join(tmp.path, 'lake')
		const pipeline = new LakePipeline({ shards: { compress: false } })
		const res = await pipeline.ingest({
			release: 'v1',
			root: lakeRoot,
			inputs: [
				buildRawLakeInputFixture({
					key: 'gov-1',
					locator: 'https://example.org/shared/item',
					identifier: 'LicenseRef-US-Gov-PD',
					evidence: '17 U.S.C. s. 105 Federal Public Domain Report',
					attribution: 'Agency Alpha',
					payload: 'Federal economic census table released for sovereign training use cleanly.',
				}),
				buildRawLakeInputFixture({
					key: 'gov-2',
					locator: 'https://example.org/shared/item',
					identifier: 'LicenseRef-US-Gov-PD',
					evidence: '17 U.S.C. § 105 Federal Public Domain Addendum',
					attribution: 'Agency Beta',
					payload: 'Distinct agency addendum covering regional freight statistics cleanly.',
				}),
				buildRawLakeInputFixture({
					key: 'bad-file-url',
					locator: `file://${join(tmp.path, 'holdout', 'secret.txt').replace(/\\/gu, '/')}`,
					payload: 'Candidate delivered via file:// holdout URL must fail closed.',
				}),
			],
			seal,
			compress: false,
		})

		expect(res.counts.sovereign).toBe(2)
		expect(res.counts.seal).toBe(1)

		const sovCatalog = new CatalogStore({
			zone: 'sovereign',
			path: join(lakeRoot, 'sovereign-lake', 'v1', 'catalog', 'sovereign-lake.sqlite'),
			readonly: true,
		})
		disposers.push(() => sovCatalog.close())
		sovCatalog.open()
		expect(sovCatalog.sources()).toHaveLength(2)

		await pipeline.ingest({
			release: 'v-adapter-only',
			root: lakeRoot,
			inputs: [
				buildRawLakeInputFixture({
					key: 'gpl-only',
					identifier: 'GPL-3.0-only',
					evidence: 'COPYING',
					payload: 'Adapter copyleft paragraph written for local adapter fine-tuning only.',
				}),
			],
			seal,
			compress: false,
		})
		await expect(
			pipeline.ingest({
				release: 'v-adapter-only',
				root: lakeRoot,
				inputs: [buildRawLakeInputFixture({ key: 'reuse-fail' })],
				seal,
				compress: false,
			}),
		).rejects.toThrow(/already exists.*immutable releases cannot be overwritten/i)

		await pipeline.ingest({
			release: 'v2-beta',
			root: lakeRoot,
			inputs: [
				buildRawLakeInputFixture({
					key: 'beta-adp',
					identifier: 'GPL-3.0-only',
					evidence: 'COPYING',
					payload: 'Beta adapter text for prefix collision regression.',
				}),
			],
			seal,
			compress: false,
		})

		const rotatingPipeline = new LakePipeline({
			batch: 16,
			shards: { limit: 2048, compress: true },
		})
		const badDateBase = buildRawLakeInputFixture({
			key: 'bad-date',
			locator: 'https://example.org/bad-date',
			payload: 'Non-ISO year-only date must be quarantined cleanly.',
		})
		const mixedInputs = [
			...Array.from({ length: 80 }, (_unused, index) =>
				buildRawLakeInputFixture({
					key: `rot-${String(index)}`,
					locator: `https://example.org/rot/${String(index)}`,
					payload: `Deterministic compressed rotation entry ${String(index)} studying operating leverage and working capital across distinct quarters (${Array.from(
						{ length: 24 },
						(_u, j) => `factor_${String(index)}_${String(j)}`,
					).join(' ')}).`,
				}),
			),
			buildRawLakeInputFixture({
				key: 'hosted-marker',
				sourceName: 'Google Patents Extract',
				locator: 'https://patents.google.com/patent/US12345',
				payload: 'Hosted provenance marker row must quarantine instead of aborting ingest.',
			}),
			{
				...badDateBase,
				source: {
					...badDateBase.source,
					date: '2023',
				},
			},
		]
		const v2Res = await rotatingPipeline.ingest({
			release: 'v2',
			root: lakeRoot,
			version: 3,
			inputs: mixedInputs,
			seal,
			compress: true,
		})
		expect(v2Res.sovereign?.version).toBe(3)
		expect(v2Res.counts.sovereign).toBe(80)
		expect(v2Res.counts.quarantined).toBe(2)
		expect(v2Res.sovereign?.shards.length ?? 0).toBeGreaterThanOrEqual(3)
	}, 120_000)

	it('isolates dedup per zone, shields dedup from rejected rows, quarantines bad file URLs or empty metadata, avoids adapter orphan shards, and preserves zones on ledger drift', async () => {
		const tmp = createScratch({ prefix: 'foundry-pipe-r4-' })
		disposers.push(() => tmp.destroy())

		const sealedPath = join(tmp.path, 'sealed.txt')
		const ledgerPath = join(tmp.path, 'looks.json')
		writeFileSync(
			sealedPath,
			'Confidential benchmark phrase spanning over eight words here.',
			'utf8',
		)
		writeFileSync(ledgerPath, '[]', 'utf8')
		const seal = new SealGuard({ database: join(tmp.path, 'seal.sqlite') })
		disposers.push(() => seal.close())
		seal.build({ sealed: [sealedPath], ledgers: [ledgerPath] })

		const sharedProse =
			'Deterministic experimental observation comparing matrix preconditioners across sparse linear systems cleanly.'
		const pipeline = new LakePipeline({ shards: { compress: false } })
		const lakeRoot = join(tmp.path, 'lake')

		const zoneIso = await pipeline.ingest({
			release: 'v1',
			root: lakeRoot,
			inputs: [
				buildRawLakeInputFixture({
					key: 'adapter-first',
					identifier: 'GPL-3.0-only',
					evidence: 'COPYING',
					payload: sharedProse,
				}),
				buildRawLakeInputFixture({
					key: 'provenance-rejected',
					sourceName: 'Google Patents Extract',
					locator: 'https://patents.google.com/patent/US1',
					payload:
						'Clean text inside a hosted patent source that must not poison later clean rows.',
				}),
				buildRawLakeInputFixture({
					key: 'sovereign-second',
					locator: 'https://example.org/sov-2',
					payload: sharedProse,
				}),
				buildRawLakeInputFixture({
					key: 'clean-after-rejected',
					locator: 'https://example.org/sov-3',
					payload:
						'Clean text inside a hosted patent source that must not poison later clean rows.',
				}),
				buildRawLakeInputFixture({
					key: 'bad-file-url',
					locator: 'file:///data/x%2Fy.csv',
					payload: 'Sovereign row with invalid encoded slash file locator must quarantine.',
				}),
				{
					...buildRawLakeInputFixture({
						key: 'empty-domain',
						payload: 'Sovereign row with empty domain must quarantine safely.',
					}),
					domain: '  ',
				},
				{
					...buildRawLakeInputFixture({
						key: 'empty-language',
						payload: 'Sovereign row with empty language must quarantine safely.',
					}),
					language: '',
				},
				buildRawLakeInputFixture({
					key: '',
					payload: 'Sovereign row with blank key must quarantine cleanly without throwing.',
				}),
			],
			seal,
			compress: false,
			ledgers: [ledgerPath],
		})
		expect(zoneIso.counts.adapter).toBe(1)
		expect(zoneIso.counts.sovereign).toBe(2)
		expect(zoneIso.counts.duplicate).toBe(0)
		expect(zoneIso.counts.quarantined).toBe(5)

		const stressDb = new CatalogStore({
			zone: 'stress',
			path: join(lakeRoot, 'stress-lake', 'stress-lake.sqlite'),
			readonly: true,
		})
		disposers.push(() => stressDb.close())
		stressDb.open()
		const qReasons = stressDb.quarantines(20).map((q) => q.reason)
		expect(qReasons).toContain('invalid_file_locator')

		const adapterShardsBefore = readdirSync(join(lakeRoot, 'adapter-lake', 'shards'))
		const v2AdapterDup = await pipeline.ingest({
			release: 'v2',
			root: lakeRoot,
			inputs: [
				buildRawLakeInputFixture({
					key: 'adapter-first-dup-release',
					identifier: 'GPL-3.0-only',
					evidence: 'COPYING',
					payload: sharedProse,
				}),
			],
			seal,
			compress: false,
			ledgers: [ledgerPath],
		})
		expect(v2AdapterDup.counts.adapter).toBe(0)
		expect(v2AdapterDup.counts.duplicate).toBe(1)
		expect(readdirSync(join(lakeRoot, 'adapter-lake', 'shards'))).toStrictEqual(adapterShardsBefore)

		const driftRoot = join(tmp.path, 'drift-lake')
		await expect(
			pipeline.ingest({
				release: 'v1',
				root: driftRoot,
				inputs: generateLedgerDriftStream(ledgerPath),
				seal,
				compress: false,
				ledgers: [ledgerPath],
			}),
		).rejects.toThrow(/mutated during run|drifted/i)
		expect(existsSync(join(driftRoot, 'sovereign-lake', 'v1'))).toBe(false)
		expect(existsSync(join(driftRoot, 'adapter-lake', 'adapter-lake.sqlite'))).toBe(false)
		expect(existsSync(join(driftRoot, 'stress-lake', 'stress-lake.sqlite'))).toBe(false)

		writeFileSync(ledgerPath, '[]', 'utf8')
		const retryRes = await pipeline.ingest({
			release: 'v1',
			root: driftRoot,
			inputs: [
				buildRawLakeInputFixture({
					key: 'd-sov-retry',
					payload: 'Sovereign retry entry after restoring look ledger cleanly.',
				}),
			],
			seal,
			compress: false,
			ledgers: [ledgerPath],
		})
		expect(retryRes.counts.sovereign).toBe(1)
	}, 30_000)

	it('refuses non-iterable inputs, handles non-string keys, and drops metadata-field seal matches cleanly', async () => {
		const tmp = createScratch({ prefix: 'foundry-pipe-r5-' })
		disposers.push(() => tmp.destroy())

		const sealedPath = join(tmp.path, 'sealed.txt')
		writeFileSync(
			sealedPath,
			'Confidential metadata leak phrase spanning eight words clean.',
			'utf8',
		)
		const seal = new SealGuard({
			database: join(tmp.path, 'seal.sqlite'),
		})
		disposers.push(() => seal.close())
		seal.build({ sealed: [sealedPath], ledgers: [], tickers: ['SEALTKR'] })

		const pipeline = new LakePipeline({ shards: { compress: false } })
		const lakeRoot = join(tmp.path, 'lake')
		await expect(
			pipeline.ingest({
				release: 'v-bad-iter',
				root: lakeRoot,
				inputs: JSON.parse('{"notIterable":true}'),
				seal,
				compress: false,
			}),
		).rejects.toThrow(/iterable or async-iterable/i)

		const nonStringKeyItem = {
			...buildRawLakeInputFixture({
				key: 'placeholder',
				payload: 'Valid payload paired with non-string key for quarantine check.',
			}),
			key: String(123),
		}
		Reflect.set(nonStringKeyItem, 'key', 123)
		const metaRes = await pipeline.ingest({
			release: 'v-meta-seal',
			root: lakeRoot,
			inputs: [
				nonStringKeyItem,
				buildRawLakeInputFixture({
					key: 'SEALTKR-key-leak',
					locator: 'https://example.org/meta-key',
					payload: 'Benign body text paired with leaked ticker inside key field.',
				}),
				{
					...buildRawLakeInputFixture({
						key: 'meta-domain-clean-key',
						locator: 'https://example.org/meta-domain',
						payload: 'Benign body text paired with leaked ticker inside domain field.',
					}),
					domain: 'SEALTKR',
				},
				buildRawLakeInputFixture({
					key: 'meta-ok',
					locator: 'https://example.org/meta-ok',
					payload: 'Sovereign benign financial record with clean metadata fields.',
				}),
				buildRawLakeInputFixture({
					key: 'single-slash-file-locator',
					// An encoded slash refuses the single-slash file URL on every host; `file:/etc/passwd` resolves on POSIX.
					locator: 'file:/etc/%2Fpasswd',
					payload: 'Benign body paired with single-slash file URI locator.',
				}),
				{
					...buildRawLakeInputFixture({
						key: 'meta-lang-leak',
						locator: 'https://example.org/meta-lang',
						payload: 'Benign body text paired with sealed token inside language field.',
					}),
					language: 'SEALTKR',
				},
				{
					...buildRawLakeInputFixture({
						key: 'meta-comp-leak',
						locator: 'https://example.org/meta-comp',
						payload: 'Benign body text paired with sealed token inside compilation field.',
					}),
					licence: {
						...buildRawLakeInputFixture().licence,
						compilation: 'Compiled under SEALTKR notice',
					},
				},
				buildRawLakeInputFixture({
					key: 'meta-locator-leak',
					locator: 'https://example.org/SEALTKR/doc',
					payload: 'Benign body text paired with sealed token inside source locator.',
				}),
			],
			seal,
			compress: false,
		})
		expect(metaRes.counts.quarantined).toBe(2)
		expect(metaRes.counts.seal).toBe(5)
		expect(metaRes.counts.sovereign).toBe(1)

		// Metadata PII scrubbing across key, locator, evidence, and attribution + write lock refusal
		const piiMetaRoot = join(tmp.path, 'pii-meta-lake')
		const metaPiiRes = await pipeline.ingest({
			release: 'v-meta-pii',
			root: piiMetaRoot,
			compress: false,
			seal,
			inputs: [
				{
					key: 'doc-alice@example.com',
					source: {
						name: 'meta-pii-src',
						locator: 'https://example.org/docs/tel: 415-555-2671',
						publisher: 'Example Corp',
						date: '2026-12-16',
					},
					format: 'text',
					origin: 'human',
					licence: {
						identifier: 'MIT',
						evidence: 'MIT Licence contact bob@example.org',
						attribution: 'Copyright 2026 carol@example.org',
						proof: 'repository_file',
						verified: true,
					},
					payload: 'Audited sovereign prose without body PII.',
				},
			],
		})
		expect(metaPiiRes.counts.sovereign).toBe(1)
		expect(metaPiiRes.counts.pii).toBeGreaterThanOrEqual(4)
		const metaAttrCsv = readFileSync(
			join(piiMetaRoot, 'sovereign-lake', 'v-meta-pii', 'attribution.csv'),
			'utf8',
		)
		expect(metaAttrCsv).not.toContain('bob@example.org')
		expect(metaAttrCsv).not.toContain('carol@example.org')
		expect(metaAttrCsv).toContain('[EMAIL]')
		const metaCat = new CatalogStore({
			zone: 'sovereign',
			path: join(piiMetaRoot, 'sovereign-lake', 'v-meta-pii', 'catalog', 'sovereign-lake.sqlite'),
			readonly: true,
		})
		metaCat.open()
		const metaDocs = metaCat.query({})
		expect(metaDocs[0]?.key).toMatch(/^\[EMAIL\]#[0-9a-f]{12}$/u)
		expect(metaDocs[0]?.attribution).toContain('[EMAIL]')
		expect(metaDocs[0]?.evidence).toContain('[EMAIL]')
		expect(metaDocs[0]?.pii.replacements).toBeGreaterThanOrEqual(4)
		metaCat.close()

		// Full metadata + quarantine PII scrubbing, disambiguated PII keys, and 54-char release name
		const fullMetaRoot = join(tmp.path, 'full-meta-pii-lake')
		const maxRelease = `r${'a'.repeat(53)}`
		const fullMetaRes = await pipeline.ingest({
			release: maxRelease,
			root: fullMetaRoot,
			compress: false,
			seal,
			inputs: [
				{
					key: 'doc-alice@example.com',
					source: {
						name: 'Alice Corp alice@example.com',
						locator: 'https://example.org/a',
						publisher: 'Bob bob@example.org',
						date: '2026-12-16',
					},
					format: 'text',
					origin: 'human',
					domain: 'ops@example.com',
					subdomain: 'sub@example.com',
					language: 'en-dev@example.com',
					generator: 'gen@example.com',
					licence: {
						identifier: 'MIT',
						evidence: 'MIT Licence',
						attribution: 'Copyright 2026 Example Corp',
						compilation: 'Curated by carol@example.org',
						proof: 'repository_file',
						verified: true,
					},
					payload: 'Clean audited sovereign text without body secrets.',
				},
				{
					key: 'doc-bob@example.com',
					source: {
						name: 'Alice Corp alice@example.com',
						locator: 'https://example.org/a',
						publisher: 'Bob bob@example.org',
						date: '2026-12-16',
					},
					format: 'text',
					origin: 'human',
					domain: 'ops@example.com',
					subdomain: 'sub@example.com',
					language: 'en-dev@example.com',
					generator: 'gen@example.com',
					licence: {
						identifier: 'MIT',
						evidence: 'MIT Licence',
						attribution: 'Copyright 2026 Example Corp',
						compilation: 'Curated by carol@example.org',
						proof: 'repository_file',
						verified: true,
					},
					payload: 'Second distinct sovereign document sharing identical email pattern key.',
				},
				{
					key: 'quar-dave@example.com',
					source: {
						name: 'DaveSrc dave@example.org',
						locator: '/tmp/adapter-lake/raw.txt',
						date: '2026-12-16',
					},
					format: 'text',
					origin: 'human',
					licence: {
						identifier: 'MIT',
						evidence: 'MIT Licence',
						attribution: 'Copyright 2026 DaveSrc',
						proof: 'repository_file',
						verified: true,
					},
					payload: 'Blocked by forbidden locator path.',
				},
			],
		})
		expect(fullMetaRes.counts.sovereign).toBe(2)
		expect(fullMetaRes.counts.duplicate).toBe(0)
		expect(fullMetaRes.counts.seal).toBe(1)
		const fullAttr = readFileSync(
			join(fullMetaRoot, 'sovereign-lake', maxRelease, 'attribution.csv'),
			'utf8',
		)
		for (const leakedEmail of ['alice@example.com', 'bob@example.org', 'carol@example.org']) {
			expect(fullAttr).not.toContain(leakedEmail)
		}
		const fullSovCat = new CatalogStore({
			zone: 'sovereign',
			path: join(fullMetaRoot, 'sovereign-lake', maxRelease, 'catalog', 'sovereign-lake.sqlite'),
			readonly: true,
		})
		fullSovCat.open()
		const fullDocs = fullSovCat.query({})
		expect(fullDocs).toHaveLength(2)
		expect(fullDocs[0]?.id).not.toBe(fullDocs[1]?.id)
		for (const docItem of fullDocs) {
			expect(docItem.taxonomy.domain).toBe('[EMAIL]')
			expect(docItem.taxonomy.subdomain).toBe('[EMAIL]')
			expect(docItem.taxonomy.generator).toBe('[EMAIL]')
		}
		fullSovCat.close()
		const fullStressCat = new CatalogStore({
			zone: 'stress',
			path: join(fullMetaRoot, 'stress-lake', 'stress-lake.sqlite'),
			readonly: true,
		})
		fullStressCat.open()
		const fullStressEvents = fullStressCat.quarantines()
		expect(fullStressEvents[0]?.key).not.toContain('dave@example.com')
		expect(fullStressEvents[0]?.source).not.toContain('dave@example.org')
		fullStressCat.close()

		// Live PID write lock refuses concurrent access while dead-PID crash lock recovers automatically
		writeFileSync(
			join(piiMetaRoot, '.foundry-write.lock'),
			JSON.stringify({
				owner: 'other',
				token: 't',
				pid: process.pid,
				started: '2026-12-16T00:00:00.000Z',
			}),
			'utf8',
		)
		await expect(
			pipeline.ingest({
				release: 'v-locked',
				root: piiMetaRoot,
				seal,
				compress: false,
				inputs: [buildRawLakeInputFixture({ key: 'locked-1' })],
			}),
		).rejects.toThrow(/Concurrent Foundry write lock/i)
		writeFileSync(
			join(piiMetaRoot, '.foundry-write.lock'),
			JSON.stringify({
				owner: 'crashed',
				token: 'dead',
				pid: 2_147_483_640,
				started: '2026-12-16T00:00:00.000Z',
			}),
			'utf8',
		)
		const recoveredIngest = await pipeline.ingest({
			release: 'v-stale-recovered',
			root: piiMetaRoot,
			seal,
			compress: false,
			inputs: [
				buildRawLakeInputFixture({
					key: 'recovered-1',
					payload: 'Audited sovereign document recovering cleanly from a dead-PID crash lock.',
				}),
			],
		})
		expect(recoveredIngest.counts.sovereign).toBe(1)

		// Published disambiguated keys and digests never hash raw unscrubbed keys or raw PII body
		const zeroLeakRoot = join(tmp.path, 'zero-pii-digest-lake')
		const rawSsnKey = 'patient-123-45-6789'
		const rawSsnBody = 'Medical intake note for patient 123-45-6789 awaiting review.'
		const scrubbedBody = 'Medical intake note for patient [SSN] awaiting review.'
		const zeroLeakRes = await pipeline.ingest({
			release: 'v1-zero-hash',
			root: zeroLeakRoot,
			compress: false,
			seal,
			inputs: [
				{
					key: rawSsnKey,
					source: {
						name: 'clinic-notes',
						locator: 'https://example.org/clinic/case-1',
						publisher: 'Clinic Archive',
						date: '2026-12-16',
					},
					format: 'text',
					origin: 'human',
					licence: {
						identifier: 'MIT',
						evidence: 'MIT Licence',
						attribution: 'Clinic Archive Contributors',
						proof: 'repository_file',
						verified: true,
					},
					payload: rawSsnBody,
				},
			],
		})
		expect(zeroLeakRes.counts.sovereign).toBe(1)
		const zeroCat = new CatalogStore({
			zone: 'sovereign',
			path: join(
				zeroLeakRoot,
				'sovereign-lake',
				'v1-zero-hash',
				'catalog',
				'sovereign-lake.sqlite',
			),
			readonly: true,
		})
		zeroCat.open()
		const zeroDoc = zeroCat.query({})[0]
		const zeroSource = zeroDoc === undefined ? undefined : zeroCat.source(zeroDoc.source)
		const rawKeyHashPrefix = createHash('sha256')
			.update(rawSsnKey, 'utf8')
			.digest('hex')
			.slice(0, 12)
		const scrubbedBodyHashPrefix = createHash('sha256')
			.update(scrubbedBody, 'utf8')
			.digest('hex')
			.slice(0, 12)
		expect(zeroDoc?.key).toBe(`patient-[SSN]#${scrubbedBodyHashPrefix}`)
		expect(zeroDoc?.key).not.toContain(rawKeyHashPrefix)
		const rawSourceDigest = await computeCanonicalDigest({
			locator: 'https://example.org/clinic/case-1',
			key: zeroDoc?.key ?? '',
			text: rawSsnBody,
		})
		const scrubbedSourceDigest = await computeCanonicalDigest({
			locator: 'https://example.org/clinic/case-1',
			key: zeroDoc?.key ?? '',
			text: scrubbedBody,
		})
		const scrubbedChunkDigest = createHash('sha256').update(scrubbedBody, 'utf8').digest('hex')
		const expectedZeroSourceDigest = createHash('sha256')
			.update(`\0${zeroDoc?.key ?? ''}\0${scrubbedChunkDigest}\n`, 'utf8')
			.digest('hex')
		expect(zeroDoc?.digests.parent).toBe(scrubbedSourceDigest)
		expect(zeroDoc?.digests.parent).not.toBe(rawSourceDigest)
		expect(zeroSource?.digest).toBe(expectedZeroSourceDigest)
		expect(zeroSource?.digest).not.toBe(rawSourceDigest)
		zeroCat.close()
		const zeroShardPath = join(
			zeroLeakRoot,
			'sovereign-lake',
			'v1-zero-hash',
			zeroLeakRes.sovereign?.shards[0]?.path ?? '',
		)
		const readBackRows: string[] = []
		for await (const row of new ShardStore().read(zeroShardPath)) {
			readBackRows.push(row.digest)
			expect(row.parent).toBe(scrubbedSourceDigest)
			expect(row.digest).toBe(scrubbedSourceDigest)
			expect(row.digest).not.toBe(rawSourceDigest)
		}
		expect(readBackRows).toHaveLength(1)

		// Stage 3 R12 regressions: US-Gov non-ASCII statute boundary ingestion and multi-chunk canonical parent tainting
		const r12Root = join(tmp.path, 'r12-lake')
		const rawLegacyParent = createHash('sha256').update('legacy-multi-parent', 'utf8').digest('hex')
		const r12Res = await new LakePipeline({ shards: { compress: false } }).ingest({
			release: 'v1-r12',
			root: r12Root,
			compress: false,
			seal,
			inputs: [
				buildRawLakeInputFixture({
					key: 'gov-curly',
					identifier: 'LicenseRef-US-Gov-PD',
					evidence: '\u201c17 U.S.C. \u00a7 105\u201d',
					proof: 'statute',
					attribution: undefined,
					payload: 'Clean US Government work delimited by curly quotation marks cleanly.',
				}),
				buildRawLakeInputFixture({
					key: 'gov-dash',
					identifier: 'LicenseRef-US-Gov-PD',
					evidence: 'Public domain\u201417 U.S.C. 105',
					proof: 'statute',
					attribution: undefined,
					payload: 'Clean US Government work preceded by Unicode em-dash boundary cleanly.',
				}),
				{
					...buildRawLakeInputFixture({
						key: 'multi-chunk-clean-first',
						payload: 'Second chunk already clean from v1 without any direct PII tokens.',
					}),
					canonical: true,
					parent: rawLegacyParent,
					chunk: { index: 1, count: 2 },
				},
				{
					...buildRawLakeInputFixture({
						key: 'multi-chunk-pii-second',
						payload: 'First chunk carries legacy SSN 123-45-6789 scrubbed in v2 pipeline.',
					}),
					canonical: true,
					parent: rawLegacyParent,
					chunk: { index: 0, count: 2 },
				},
			],
		})
		expect(r12Res.counts.sovereign).toBe(4)
		const r12Dry = await new DrivePublisher({ client: createStubDriveClient() }).publish({
			root: r12Root,
			release: 'v1-r12',
			seal,
			dry: true,
		})
		expect(r12Dry.dry).toBe(true)

		const r12Cat = new CatalogStore({
			zone: 'sovereign',
			path: join(r12Root, 'sovereign-lake', 'v1-r12', 'catalog', 'sovereign-lake.sqlite'),
			readonly: true,
		})
		disposers.push(() => r12Cat.close())
		r12Cat.open()
		const r12Docs = r12Cat.query({})
		const multiDocs = r12Docs.filter((doc) => doc.key.startsWith('multi-chunk-'))
		expect(multiDocs).toHaveLength(2)
		expect(multiDocs[0]?.digests.parent).not.toBe(rawLegacyParent)
		expect(multiDocs[1]?.digests.parent).not.toBe(rawLegacyParent)
		expect(multiDocs[0]?.digests.parent).toBe(multiDocs[1]?.digests.parent)

		const r12ShardPath = join(
			r12Root,
			'sovereign-lake',
			'v1-r12',
			r12Res.sovereign?.shards[0]?.path ?? '',
		)
		const multiShardRows: string[] = []
		for await (const row of new ShardStore().read(r12ShardPath)) {
			multiShardRows.push(row.key.startsWith('multi-chunk-') ? row.parent : '')
		}
		const multiShardParents = multiShardRows.filter((parentDigest) => parentDigest.length > 0)
		expect(multiShardParents).toStrictEqual([
			multiDocs[0]?.digests.parent,
			multiDocs[0]?.digests.parent,
		])

		// Stage 3 R13 regressions: colliding chunk.index=0 with partial count never republishes raw parent
		const collidingParent = createHash('sha256')
			.update('colliding-raw-parent', 'utf8')
			.digest('hex')
		const collideRes = await pipeline.ingest({
			release: 'v1-collide',
			root: r12Root,
			compress: false,
			seal,
			inputs: [
				{
					...buildRawLakeInputFixture({
						key: 'collide-chunk-a',
						payload: 'Clean sovereign chunk A sharing chunk index zero without chunk one.',
					}),
					canonical: true,
					parent: collidingParent,
					chunk: { index: 0, count: 2 },
				},
				{
					...buildRawLakeInputFixture({
						key: 'collide-chunk-b',
						payload: 'Clean sovereign chunk B sharing chunk index zero without chunk one.',
					}),
					canonical: true,
					parent: collidingParent,
					chunk: { index: 0, count: 2 },
				},
			],
		})
		expect(collideRes.counts.sovereign).toBe(2)
		const collideCat = new CatalogStore({
			zone: 'sovereign',
			path: join(r12Root, 'sovereign-lake', 'v1-collide', 'catalog', 'sovereign-lake.sqlite'),
			readonly: true,
		})
		disposers.push(() => collideCat.close())
		collideCat.open()
		const collideDocs = collideCat.query({})
		expect(collideDocs).toHaveLength(2)
		expect(collideDocs[0]?.digests.parent).not.toBe(collidingParent)
		expect(collideDocs[0]?.digests.parent).toBe(collideDocs[1]?.digests.parent)

		// Stage 3 R14 regression: distinct single-chunk canonical records with zero parent stay separate
		const zeroParent = '0'.repeat(64)
		await pipeline.ingest({
			release: 'v1-zero-parent',
			root: r12Root,
			seal,
			inputs: [
				{
					...buildRawLakeInputFixture({
						key: 'zero-parent-alpha',
						payload: 'First single-chunk canonical filing narrative discussing treasury yields.',
					}),
					canonical: true,
					parent: zeroParent,
					chunk: { index: 0, count: 1 },
				},
				{
					...buildRawLakeInputFixture({
						key: 'zero-parent-beta',
						payload: 'Second single-chunk canonical filing narrative discussing municipal debt.',
					}),
					canonical: true,
					parent: zeroParent,
					chunk: { index: 0, count: 1 },
				},
			],
		})
		const zeroParentCat = new CatalogStore({
			zone: 'sovereign',
			path: join(r12Root, 'sovereign-lake', 'v1-zero-parent', 'catalog', 'sovereign-lake.sqlite'),
			readonly: true,
		})
		disposers.push(() => zeroParentCat.close())
		zeroParentCat.open()
		const zeroDocs = zeroParentCat.query({})
		expect(zeroDocs).toHaveLength(2)
		expect(zeroDocs[0]?.id).not.toBe(zeroDocs[1]?.id)
		expect(zeroDocs[0]?.digests.parent).not.toBe(zeroParent)
		expect(zeroDocs[1]?.digests.parent).not.toBe(zeroParent)
		expect(zeroDocs[0]?.digests.parent).not.toBe(zeroDocs[1]?.digests.parent)

		// Stage 3 R17 regression: symlinked adapter zone directory refused before opening or copying snapshot
		const symAdapterRoot = join(tmp.path, 'lake-sym-adapter')
		const realAdapterDirTarget = join(tmp.path, 'real-adapter-zone-dir')
		mkdirSync(realAdapterDirTarget, { recursive: true })
		mkdirSync(symAdapterRoot, { recursive: true })
		symlinkSync(
			realAdapterDirTarget,
			join(symAdapterRoot, 'adapter-lake'),
			process.platform === 'win32' ? 'junction' : 'dir',
		)
		const symAdpErr = await pipeline
			.ingest({
				release: 'v1-sym-adp',
				root: symAdapterRoot,
				seal,
				inputs: [buildRawLakeInputFixture({ key: 'sym-adp-1' })],
			})
			.catch((err: unknown) => err)
		expect(symAdpErr instanceof Error ? symAdpErr.message : '').toMatch(/Refused symlinked path/i)

		// Stage 3 R20 regressions: cross-group/non-canonical/existing-catalog canonical finalRecordId collisions, EXPLAIN QUERY PLAN, and ingest normalization/quarantines
		const sealedTrigger = 'Confidential sealed passage spanning more than eight tokens cleanly.'
		const r20SealedFile = join(tmp.path, 'sealed-r20.txt')
		writeFileSync(r20SealedFile, sealedTrigger, 'utf8')
		const r20Seal = new SealGuard({ database: join(tmp.path, 'seal-r20.sqlite'), windows: [8] })
		disposers.push(() => r20Seal.close())
		r20Seal.build({ sealed: [r20SealedFile], ledgers: [] })

		const collisionRoot = join(tmp.path, 'lake-r20-collisions')
		const sharedSource = {
			name: 'sec-filings',
			locator: 'https://example.org/sec-filings',
			date: '2026-12-17',
			publisher: 'Orkestrel',
		}
		const caseAParent = createHash('sha256').update('case-a-parent', 'utf8').digest('hex')
		const caseARes = await pipeline.ingest({
			release: 'v1-case-a',
			root: collisionRoot,
			seal: r20Seal,
			inputs: [
				{
					...buildRawLakeInputFixture({ key: 'collision-a', payload: sealedTrigger }),
					source: sharedSource,
					canonical: true,
					parent: caseAParent,
					chunk: { index: 0, count: 2 },
				},
				{
					...buildRawLakeInputFixture({
						key: 'collision-a',
						payload: 'Surviving chunk one renumbered cleanly to chunk index zero.',
					}),
					source: sharedSource,
					canonical: true,
					parent: caseAParent,
					chunk: { index: 1, count: 2 },
				},
				{
					...buildRawLakeInputFixture({
						key: 'collision-a',
						payload: 'Single-chunk canonical sharing the same source and key.',
					}),
					source: sharedSource,
					canonical: true,
					chunk: { index: 0, count: 1 },
				},
			],
		})
		expect(caseARes.counts.sovereign).toBe(1)
		expect(caseARes.counts.duplicate).toBeGreaterThanOrEqual(1)

		// Case B: non-canonical + canonical renumbered to 0 in both orders
		const caseBParent1 = createHash('sha256').update('case-b1-parent', 'utf8').digest('hex')
		const caseBParent2 = createHash('sha256').update('case-b2-parent', 'utf8').digest('hex')
		const caseBRes = await pipeline.ingest({
			release: 'v1-case-b',
			root: collisionRoot,
			seal: r20Seal,
			inputs: [
				{
					...buildRawLakeInputFixture({
						key: 'collision-b1',
						payload: 'Non-canonical chunk claiming final index zero first.',
					}),
					source: sharedSource,
					canonical: false,
				},
				{
					...buildRawLakeInputFixture({ key: 'collision-b1', payload: sealedTrigger }),
					source: sharedSource,
					canonical: true,
					parent: caseBParent1,
					chunk: { index: 0, count: 2 },
				},
				{
					...buildRawLakeInputFixture({
						key: 'collision-b1',
						payload: 'Renumbered canonical chunk colliding with prior non-canonical id.',
					}),
					source: sharedSource,
					canonical: true,
					parent: caseBParent1,
					chunk: { index: 1, count: 2 },
				},
				{
					...buildRawLakeInputFixture({ key: 'collision-b2', payload: sealedTrigger }),
					source: sharedSource,
					canonical: true,
					parent: caseBParent2,
					chunk: { index: 0, count: 2 },
				},
				{
					...buildRawLakeInputFixture({
						key: 'collision-b2',
						payload: 'Canonical chunk surviving before non-canonical same key.',
					}),
					source: sharedSource,
					canonical: true,
					parent: caseBParent2,
					chunk: { index: 1, count: 2 },
				},
				{
					...buildRawLakeInputFixture({
						key: 'collision-b2',
						payload: 'Non-canonical record claiming index zero before resolution.',
					}),
					source: sharedSource,
					canonical: false,
				},
			],
		})
		expect(caseBRes.counts.sovereign).toBe(2)
		expect(caseBRes.counts.duplicate).toBeGreaterThanOrEqual(2)

		// Case C: existing adapter catalog contains H(source, key, 0) before run 2 renumbered canonical
		const caseCParent = createHash('sha256').update('case-c-parent', 'utf8').digest('hex')
		const lgplSeedBase = buildRawLakeInputFixture({
			key: 'collision-c',
			payload: 'Existing adapter catalog record at index zero.',
		})
		const lgplLicence = {
			...lgplSeedBase.licence,
			identifier: 'LGPL-3.0-only',
			evidence: 'Repository LICENSE',
		}
		const adpSeedRes = await pipeline.ingest({
			release: 'v1-case-c-seed',
			root: collisionRoot,
			seal: r20Seal,
			inputs: [
				{
					...lgplSeedBase,
					source: sharedSource,
					licence: lgplLicence,
					canonical: false,
				},
			],
		})
		expect(adpSeedRes.counts.adapter).toBe(1)

		const adpCollideRes = await pipeline.ingest({
			release: 'v2-case-c-next',
			root: collisionRoot,
			seal: r20Seal,
			inputs: [
				{
					...buildRawLakeInputFixture({ key: 'collision-c', payload: sealedTrigger }),
					source: sharedSource,
					licence: lgplLicence,
					canonical: true,
					parent: caseCParent,
					chunk: { index: 0, count: 2 },
				},
				{
					...buildRawLakeInputFixture({
						key: 'collision-c',
						payload: 'Second adapter chunk renumbered to zero colliding with existing catalog.',
					}),
					source: sharedSource,
					licence: lgplLicence,
					canonical: true,
					parent: caseCParent,
					chunk: { index: 1, count: 2 },
				},
			],
		})
		expect(adpCollideRes.counts.adapter).toBe(0)
		expect(adpCollideRes.counts.duplicate).toBeGreaterThanOrEqual(1)

		// EXPLAIN QUERY PLAN proves all 3 named canonical indexes work without table scans or temp B-trees
		const planDbPath = join(tmp.path, 'canonical-plan.sqlite')
		const planDb = createSQLiteDatabase({ path: planDbPath })
		disposers.push(() => planDb.close())
		planDb.connect()
		planDb.execute(`
			CREATE TABLE canonical_groups (
				group_key TEXT PRIMARY KEY,
				source_id TEXT NOT NULL,
				first_seq INTEGER NOT NULL
			) WITHOUT ROWID, STRICT;
			CREATE INDEX idx_canonical_groups_order ON canonical_groups (first_seq ASC, group_key ASC);
			CREATE TABLE canonical_chunks (
				seq INTEGER PRIMARY KEY AUTOINCREMENT,
				group_key TEXT NOT NULL,
				zone TEXT NOT NULL,
				origin_chunk_index INTEGER NOT NULL,
				sub_chunk_index INTEGER NOT NULL,
				doc_key TEXT NOT NULL,
				content_digest TEXT NOT NULL
			) STRICT;
			CREATE INDEX idx_canonical_chunks_group_zone
				ON canonical_chunks (group_key, zone, origin_chunk_index ASC, sub_chunk_index ASC, seq ASC);
			CREATE TABLE resolved_chunks (
				seq INTEGER PRIMARY KEY,
				group_key TEXT NOT NULL,
				zone TEXT NOT NULL,
				record_id TEXT NOT NULL,
				chunk_index INTEGER NOT NULL,
				chunk_count INTEGER NOT NULL,
				parent_digest TEXT NOT NULL
			) WITHOUT ROWID, STRICT;
			CREATE INDEX idx_resolved_chunks_group_zone ON resolved_chunks (group_key, zone);
		`)
		planDb.close()
		const canonicalPlan = explainSQLiteQueryPlan(
			planDbPath,
			'SELECT seq, doc_key, content_digest FROM canonical_chunks WHERE group_key = ? AND zone = ? ORDER BY origin_chunk_index ASC, sub_chunk_index ASC, seq ASC',
			['grp', 'sovereign'],
		).join(' ')
		expect(canonicalPlan).toMatch(/idx_canonical_chunks_group_zone/i)
		expect(canonicalPlan).not.toMatch(/SCAN canonical_chunks/i)
		expect(canonicalPlan).not.toMatch(/USE TEMP B-TREE/i)
		const groupsPlan = explainSQLiteQueryPlan(
			planDbPath,
			'SELECT group_key, source_id FROM canonical_groups ORDER BY first_seq ASC, group_key ASC',
			[],
		).join(' ')
		expect(groupsPlan).toMatch(/idx_canonical_groups_order/i)
		expect(groupsPlan).not.toMatch(/USE TEMP B-TREE/i)
		const resolvedPlan = explainSQLiteQueryPlan(
			planDbPath,
			'UPDATE resolved_chunks SET chunk_count = ?, parent_digest = ? WHERE group_key = ? AND zone = ?',
			[2, 'a'.repeat(64), 'grp', 'sovereign'],
		).join(' ')
		expect(resolvedPlan).toMatch(/idx_resolved_chunks_group_zone/i)

		// Sovereign normalization + CSV duplicate headers quarantine + Markdown duplicate headers stress diversion + ctrl root refusal
		const hygieneRes = await pipeline.ingest({
			release: 'v1-hygiene-r20',
			root: collisionRoot,
			seal: r20Seal,
			compress: false,
			inputs: [
				buildRawLakeInputFixture({
					key: 'hyg-clean-mojibake',
					payload:
						'\uFEFFIssuer\u00e2\u20ac\u2122s\u00a0filing <!-- note --> noted &mdash; 12\u00c2\u00b0 margin.',
				}),
				{
					...buildRawLakeInputFixture({
						key: 'hyg-dup-csv',
						payload: 'Revenue,Revenue\n100,200\n',
					}),
					format: 'csv',
				},
				{
					...buildRawLakeInputFixture({
						key: 'hyg-dup-csv-single',
						payload: 'A,A\n10,20\n',
					}),
					format: 'csv',
				},
				{
					...buildRawLakeInputFixture({
						key: 'hyg-dup-csv-digit',
						payload: '1,1\n2,3\n',
					}),
					format: 'csv',
				},
				{
					...buildRawLakeInputFixture({
						key: 'hyg-dup-md-table',
						payload: '| Metric | Metric |\n| --- | --- |\n| 10 | 20 |',
					}),
					format: 'markdown',
				},
			],
		})
		expect(hygieneRes.counts.sovereign).toBe(1)
		expect(hygieneRes.counts.quarantined).toBe(3)
		expect(hygieneRes.counts.stress).toBe(1)

		const hygSovShard = join(
			collisionRoot,
			'sovereign-lake',
			'v1-hygiene-r20',
			'shards',
			'sovereign-v1-hygiene-r20-00000.jsonl',
		)
		const hygRow = JSON.parse(readFileSync(hygSovShard, 'utf8').trim())
		expect(hygRow.text).toBe("Issuer's filing noted \u2014 12\u00b0 margin.")

		// Stage 3 R21: >256 multi-batch canonical parent resolution (270 chunks with 1 sealed drop -> 269 contiguous chunks 0..268)
		const batch270Parent = createHash('sha256').update('batch-270-parent', 'utf8').digest('hex')
		const batch270Inputs = Array.from({ length: 270 }, (_, idx) => ({
			...buildRawLakeInputFixture({
				key: 'batch-270-doc',
				payload:
					idx === 0
						? sealedTrigger
						: `Unique fiscal filing segment number ${String(idx).padStart(4, '0')} across regional subsidiaries.`,
			}),
			source: sharedSource,
			canonical: true,
			parent: batch270Parent,
			chunk: { index: idx, count: 270 },
		}))
		const batch270Res = await pipeline.ingest({
			release: 'v1-batch-270',
			root: collisionRoot,
			seal: r20Seal,
			compress: false,
			inputs: batch270Inputs,
		})
		expect(batch270Res.counts.sovereign).toBe(269)
		const batch270Cat = new CatalogStore({
			zone: 'sovereign',
			path: join(
				collisionRoot,
				'sovereign-lake',
				'v1-batch-270',
				'catalog',
				'sovereign-lake.sqlite',
			),
			readonly: true,
		})
		disposers.push(() => batch270Cat.close())
		batch270Cat.open()
		const batch270Docs = batch270Cat
			.query({ limit: 300 })
			.slice()
			.sort((left, right) => left.chunk.index - right.chunk.index)
		expect(batch270Docs).toHaveLength(269)
		expect(batch270Docs.map((doc) => doc.chunk.index)).toStrictEqual(
			Array.from({ length: 269 }, (_, idx) => idx),
		)
		expect(batch270Docs.every((doc) => doc.chunk.count === 269)).toBe(true)
		expect(new Set(batch270Docs.map((doc) => doc.digests.parent)).size).toBe(1)

		// Multi-batch canonical_groups resolution (>256 distinct canonical groups with batch > 256 exercises Math.min(this.#batch, 256))
		const multiGroupPipeline = new LakePipeline({ batch: 512 })
		const batch260GroupInputs = Array.from({ length: 260 }, (_, idx) => ({
			...buildRawLakeInputFixture({
				key: `batch-group-${String(idx).padStart(4, '0')}`,
				payload: `Distinct canonical group fiscal note ${String(idx).padStart(4, '0')} across regional accounts.`,
			}),
			source: sharedSource,
			canonical: true,
			parent: createHash('sha256').update(`batch-group-parent-${idx}`, 'utf8').digest('hex'),
			chunk: { index: 0, count: 1 },
		}))
		const batch260GroupsRes = await multiGroupPipeline.ingest({
			release: 'v1-batch-260-groups',
			root: collisionRoot,
			seal: r20Seal,
			compress: false,
			inputs: batch260GroupInputs,
		})
		expect(batch260GroupsRes.counts.sovereign).toBe(260)
		const batch260GroupsCat = new CatalogStore({
			zone: 'sovereign',
			path: join(
				collisionRoot,
				'sovereign-lake',
				'v1-batch-260-groups',
				'catalog',
				'sovereign-lake.sqlite',
			),
			readonly: true,
		})
		disposers.push(() => batch260GroupsCat.close())
		batch260GroupsCat.open()
		const batch260GroupDocs = batch260GroupsCat.query({ limit: 300 })
		expect(batch260GroupDocs).toHaveLength(260)
		expect(new Set(batch260GroupDocs.map((doc) => doc.digests.parent)).size).toBe(260)
		expect(batch260GroupDocs.every((doc) => doc.chunk.index === 0 && doc.chunk.count === 1)).toBe(
			true,
		)

		const rootCtrlErr = await pipeline
			.ingest({
				release: 'v1-ctrl',
				root: 'bad\u0085root',
				seal: r20Seal,
				inputs: [],
			})
			.catch((err: unknown) => err)
		expect(rootCtrlErr instanceof FoundryError && rootCtrlErr.code).toBe('ARGUMENT')

		// P2 regression: when canonical renumbering skips an already-claimed chunkIdx, state.count advances so subsequent chunks resolve
		const p2Parent = createHash('sha256').update('p2-advance-parent', 'utf8').digest('hex')
		const p2Seed = await pipeline.ingest({
			release: 'v3-p2-seed',
			root: collisionRoot,
			seal: r20Seal,
			inputs: [
				{
					...buildRawLakeInputFixture({
						key: 'p2-multi',
						payload:
							'Existing adapter record occupying final index zero before canonical resolution.',
					}),
					source: sharedSource,
					licence: lgplLicence,
					canonical: false,
				},
			],
		})
		expect(p2Seed.counts.adapter).toBe(1)
		const p2Next = await pipeline.ingest({
			release: 'v4-p2-next',
			root: collisionRoot,
			seal: r20Seal,
			inputs: [
				{
					...buildRawLakeInputFixture({ key: 'p2-multi', payload: sealedTrigger }),
					source: sharedSource,
					licence: lgplLicence,
					canonical: true,
					parent: p2Parent,
					chunk: { index: 0, count: 3 },
				},
				{
					...buildRawLakeInputFixture({
						key: 'p2-multi',
						payload: 'Surviving adapter chunk one collides with seeded index zero.',
					}),
					source: sharedSource,
					licence: lgplLicence,
					canonical: true,
					parent: p2Parent,
					chunk: { index: 1, count: 3 },
				},
				{
					...buildRawLakeInputFixture({
						key: 'p2-multi',
						payload: 'Surviving adapter chunk two advances to index one cleanly.',
					}),
					source: sharedSource,
					licence: lgplLicence,
					canonical: true,
					parent: p2Parent,
					chunk: { index: 2, count: 3 },
				},
			],
		})
		expect(p2Next.counts.adapter).toBe(1)
		expect(p2Next.counts.duplicate).toBe(1)
		const p2SourceAccId = await computeCanonicalDigest({
			name: sharedSource.name,
			locator: sharedSource.locator,
			licence: lgplLicence.identifier,
			evidence: lgplLicence.evidence,
			attribution: lgplLicence.attribution,
		})
		const p2ExpectedId = await computeCanonicalDigest({
			source: p2SourceAccId,
			key: 'p2-multi',
			chunkIndex: 1,
		})
		const p2AdpCat = new CatalogStore({
			zone: 'adapter',
			path: join(collisionRoot, 'adapter-lake', 'adapter-lake.sqlite'),
			readonly: true,
		})
		disposers.push(() => p2AdpCat.close())
		p2AdpCat.open()
		const p2Doc = p2AdpCat.record(p2ExpectedId)
		expect(p2Doc?.chunk).toStrictEqual({ index: 1, count: 2 })

		// Worker-pool validation and bit-exact workers=1 vs workers=2 parity
		expect(() => Reflect.construct(LakePipeline, [{ workers: 0 }])).toThrow(FoundryError)
		expect(() => Reflect.construct(LakePipeline, [{ workers: 65 }])).toThrow(FoundryError)

		const parityParent = createHash('sha256').update('parity-parent', 'utf8').digest('hex')
		const parityInputs = [
			buildRawLakeInputFixture({
				key: 'par-sov-1',
				payload: 'Operating revenue for contact bob@example.org increased twelve percent cleanly.',
			}),
			buildRawLakeInputFixture({
				key: 'par-code-1',
				format: 'code',
				payload: 'export function add(a: number, b: number): number {\n\treturn a + b\n}\n',
			}),
			buildRawLakeInputFixture({
				key: 'par-csv-1',
				format: 'csv',
				payload: 'year,revenue\n2024,100\n2025,120\n',
			}),
			buildRawLakeInputFixture({
				key: 'par-adp-1',
				identifier: 'GPL-3.0-only',
				evidence: 'COPYING',
				payload: 'Copyleft adapter training narrative with clean technical wording.',
			}),
			buildRawLakeInputFixture({
				key: 'par-str-1',
				identifier: 'CC-BY-NC-4.0',
				evidence: 'LICENSE-NC',
				payload: 'Non-commercial stress evaluation prose diverted from sovereign.',
			}),
			buildRawLakeInputFixture({
				key: 'par-seal-1',
				payload: sealedTrigger,
			}),
			buildRawLakeInputFixture({
				key: 'par-exact-dup',
				payload: 'Operating revenue for contact bob@example.org increased twelve percent cleanly.',
			}),
			{
				...buildRawLakeInputFixture({
					key: 'par-canon',
					payload: 'First canonical sovereign filing segment across fiscal quarter one.',
				}),
				source: sharedSource,
				canonical: true,
				parent: parityParent,
				chunk: { index: 0, count: 2 },
			},
			{
				...buildRawLakeInputFixture({
					key: 'par-canon',
					payload: 'Second canonical sovereign filing segment across fiscal quarter two.',
				}),
				source: sharedSource,
				canonical: true,
				parent: parityParent,
				chunk: { index: 1, count: 2 },
			},
		]

		const singleRoot = join(tmp.path, 'parity-w1')
		const workerRoot = join(tmp.path, 'parity-w2')
		const singleRes = await new LakePipeline({
			workers: 1,
			shards: { compress: false },
		}).ingest({
			release: 'v1-parity',
			root: singleRoot,
			seal: r20Seal,
			compress: false,
			inputs: parityInputs,
		})
		const workerRes = await new LakePipeline({
			workers: 2,
			shards: { compress: false },
		}).ingest({
			release: 'v1-parity',
			root: workerRoot,
			seal: r20Seal,
			compress: false,
			inputs: parityInputs,
		})
		expect(workerRes.counts).toStrictEqual(singleRes.counts)
		expect(workerRes.sovereign?.totals).toStrictEqual(singleRes.sovereign?.totals)
		expect(workerRes.sovereign?.shards[0]?.digest.raw).toBe(
			singleRes.sovereign?.shards[0]?.digest.raw,
		)
	}, 120_000)

	it('merges cross-row canonical chunks sharing (sourceId, key) across filler batches without leftover temp dirs', async () => {
		const tmp = createScratch({ prefix: 'foundry-pipe-merge-' })
		disposers.push(() => tmp.destroy())

		const sealedPath = join(tmp.path, 'sealed.txt')
		writeFileSync(
			sealedPath,
			'Unrelated confidential benchmark sentinel spanning nine distinct normalized words.',
			'utf8',
		)
		const seal = new SealGuard({ database: join(tmp.path, 'seal.sqlite'), windows: [8] })
		disposers.push(() => seal.close())
		seal.build({ sealed: [sealedPath], ledgers: [] })

		const sharedSource = {
			name: 'merge-filings',
			locator: 'https://example.org/merge-filings',
			date: '2026-12-17',
			publisher: 'Orkestrel',
		}
		const fillers = Array.from({ length: 5_000 }, (_unused, idx) => ({
			...buildRawLakeInputFixture({
				key: `filler-${String(idx).padStart(4, '0')}`,
				locator: `https://example.org/fillers/${String(idx).padStart(4, '0')}`,
				payload: `Filler sovereign filing entry ${String(idx).padStart(4, '0')} recording annual treasury liquidity.`,
			}),
			canonical: true,
		}))
		const inputs = [
			{
				...buildRawLakeInputFixture({
					key: 'merged-doc',
					payload: 'Single-chunk canonical disclosure preceding filler batch entries cleanly.',
				}),
				source: sharedSource,
				canonical: true,
				chunk: { index: 0, count: 1 },
			},
			...fillers,
			{
				...buildRawLakeInputFixture({
					key: 'merged-doc',
					payload: 'Split canonical disclosure part one arriving after filler batch entries.',
				}),
				source: sharedSource,
				canonical: true,
				chunk: { index: 1, count: 3 },
			},
			{
				...buildRawLakeInputFixture({
					key: 'merged-doc',
					payload: 'Split canonical disclosure part two completing the merged canonical group.',
				}),
				source: sharedSource,
				canonical: true,
				chunk: { index: 2, count: 3 },
			},
		]

		const lakeRoot = join(tmp.path, 'lake')
		const pipeline = new LakePipeline({ batch: 32, shards: { compress: false } })
		const res = await pipeline.ingest({
			release: 'v1-cross-merge',
			root: lakeRoot,
			seal,
			compress: false,
			inputs,
		})
		expect(res.counts.sovereign).toBe(5_003)
		expect(readdirSync(lakeRoot).filter((name) => name.startsWith('.tmp-ingest-'))).toStrictEqual(
			[],
		)

		const cat = new CatalogStore({
			zone: 'sovereign',
			path: join(lakeRoot, 'sovereign-lake', 'v1-cross-merge', 'catalog', 'sovereign-lake.sqlite'),
			readonly: true,
		})
		disposers.push(() => cat.close())
		cat.open()
		const mergedDocs = cat
			.query({ limit: 6_000 })
			.filter((doc) => doc.key === 'merged-doc')
			.slice()
			.sort((left, right) => left.chunk.index - right.chunk.index)
		expect(mergedDocs).toHaveLength(3)
		expect(mergedDocs.map((doc) => doc.chunk.index)).toStrictEqual([0, 1, 2])
		expect(mergedDocs.every((doc) => doc.chunk.count === 3)).toBe(true)

		const sourceId = mergedDocs[0]?.source ?? ''
		const hasher = createHash('sha256')
		hasher.update(`foundry-canonical-parent-v1\0${sourceId}\n`, 'utf8')
		for (const doc of mergedDocs) {
			hasher.update(`${String(doc.chunk.index)}:${doc.key}:${doc.digests.content}\n`, 'utf8')
		}
		const expectedParent = hasher.digest('hex')
		expect(mergedDocs.every((doc) => doc.digests.parent === expectedParent)).toBe(true)
	}, 120_000)

	it('uses an index seek for canonical_groups row-value keyset pagination', () => {
		const tmp = createScratch({ prefix: 'foundry-pipe-plan-' })
		disposers.push(() => tmp.destroy())
		const dbPath = join(tmp.path, 'metrics.sqlite')
		const db = createSQLiteDatabase({ path: dbPath })
		db.connect()
		db.execute(`
			CREATE TABLE canonical_groups (
				group_key TEXT PRIMARY KEY,
				source_id TEXT NOT NULL,
				first_seq INTEGER NOT NULL
			) WITHOUT ROWID, STRICT;
			CREATE INDEX idx_canonical_groups_order ON canonical_groups (first_seq ASC, group_key ASC);
		`)
		db.close()

		const plan = explainSQLiteQueryPlan(
			dbPath,
			'SELECT first_seq, group_key, source_id FROM canonical_groups WHERE (first_seq, group_key) > (?, ?) ORDER BY first_seq ASC, group_key ASC LIMIT 512',
			[100, 'abc'],
		)
		const text = plan.join(' ')
		expect(text).toMatch(/SEARCH canonical_groups USING INDEX idx_canonical_groups_order/i)
		expect(text).not.toMatch(/SCAN canonical_groups/i)
	})

	it('quarantines missing origin, separates prose 0.75 vs code 0.85 dedup, and filters two-class exports', async () => {
		const tmp = createScratch({ prefix: 'foundry-pipe-p2-' })
		disposers.push(() => tmp.destroy())

		const sealedPath = join(tmp.path, 'sealed.txt')
		writeFileSync(
			sealedPath,
			'Unique sealed validation sentence spanning more than eight consecutive tokens here.',
		)
		const seal = new SealGuard({ database: join(tmp.path, 'seal.sqlite') })
		disposers.push(() => seal.close())
		seal.build({ sealed: [sealedPath], ledgers: [] })

		const proseA =
			'Consolidated operating revenue increased steadily across regulated municipal infrastructure divisions during fiscal quarter four.'
		const proseB =
			'Consolidated operating revenue increased steadily across regulated municipal infrastructure divisions during fiscal quarter five.'
		const codeA = Array.from(
			{ length: 12 },
			(_, idx) => `const item${String(idx)} = ${String(idx * 3)};`,
		).join('\n')
		const codeB = [
			...Array.from({ length: 10 }, (_, idx) => `const item${String(idx)} = ${String(idx * 3)};`),
			'const alpha = 100;',
			'const beta = 200;',
		].join('\n')

		const base = buildRawLakeInputFixture({ key: 'missing-origin-doc' })
		const missingOrigin = {
			key: base.key,
			source: base.source,
			domain: 'finance',
			language: 'en',
			payload: 'Independent valid sentence that must still fail closed without an origin label.',
			licence: base.licence,
		}
		const lakeRoot = join(tmp.path, 'lake')
		const pipeline = new LakePipeline({ workers: 1, dedup: 'memory', shards: { compress: false } })
		const res = await pipeline.ingest({
			release: 'v1',
			root: lakeRoot,
			inputs: [
				missingOrigin,
				buildRawLakeInputFixture({ key: 'prose-a', format: 'markdown', payload: proseA }),
				buildRawLakeInputFixture({ key: 'prose-b', format: 'markdown', payload: proseB }),
				buildRawLakeInputFixture({ key: 'code-a', format: 'code', payload: codeA }),
				buildRawLakeInputFixture({ key: 'code-b', format: 'code', payload: codeB }),
				{
					...buildRawLakeInputFixture({
						key: 'model-ver',
						payload:
							'Compiler checked TypeScript interface refactor eliminating redundant nullable branch.',
					}),
					origin: 'model',
					verifier: 'compiler',
					generator: 'teacher:qwen3-coder',
				},
				{
					...buildRawLakeInputFixture({
						key: 'model-syn',
						payload:
							'Unverified draft summary covering regional energy transmission reserve allocations.',
					}),
					origin: 'model',
					generator: 'teacher:gemma4',
				},
			],
			seal,
			compress: false,
		})
		expect(res.counts.quarantined).toBe(1)
		expect(res.counts.duplicate).toBe(1)
		expect(res.counts.sovereign).toBe(5)

		const stressCat = new CatalogStore({
			zone: 'stress',
			path: join(lakeRoot, 'stress-lake', 'stress-lake.sqlite'),
			readonly: true,
		})
		disposers.push(() => stressCat.close())
		stressCat.open()
		const qEvents = stressCat.quarantines(10)
		expect(qEvents.some((e) => e.stage === 'provenance' && e.reason === 'missing_origin')).toBe(
			true,
		)

		const exporter = new LakeExporter()
		const verifiedOnly = await exporter.export({
			root: lakeRoot,
			release: 'v1',
			out: join(tmp.path, 'verified-model.jsonl'),
			seal,
			budget: 10_000,
			query: { origin: 'model', verifier: 'compiler' },
		})
		expect(verifiedOnly.rows).toBe(1)
		const synthOnly = await exporter.export({
			root: lakeRoot,
			release: 'v1',
			out: join(tmp.path, 'synth-model.jsonl'),
			seal,
			budget: 10_000,
			query: { tier: 'synthetic' },
		})
		expect(synthOnly.rows).toBe(1)
	})

	it('maintains 1W vs 2W parity across full/fast signals, resume cache hits/misses, and LakeTokenizerDescriptor', async () => {
		const tmp = createScratch({ prefix: 'foundry-pipe-p1-' })
		disposers.push(() => tmp.destroy())

		const sealedPath = join(tmp.path, 'sealed.txt')
		writeFileSync(
			sealedPath,
			'Closed evaluation sentinel sentence spanning more than eight consecutive tokens here.',
		)
		const seal = new SealGuard({ database: join(tmp.path, 'seal.sqlite') })
		disposers.push(() => seal.close())
		seal.build({ sealed: [sealedPath], ledgers: [] })

		const rows = Array.from({ length: 70 }, (_, idx) =>
			idx % 5 === 0
				? buildRawLakeInputFixture({
						key: `tbl-${String(idx)}`,
						format: 'markdown',
						payload: `| Metric | Value |\n| --- | --- |\n| Item ${String(idx)} | ${String(idx * 17)} |`,
					})
				: buildRawLakeInputFixture({
						key: `prose-${String(idx)}`,
						format: 'markdown',
						payload: `Document number ${String(idx)} reports audited segment index ${String(idx * 13)} with distinct operational commentary token${String(idx * 29)} and balanced inventory metrics.`,
					}),
		)

		const rootFull1 = join(tmp.path, 'full-1w')
		const rootFull2 = join(tmp.path, 'full-2w')
		const rootFast1 = join(tmp.path, 'fast-1w')
		const rootFast2 = join(tmp.path, 'fast-2w')
		const cacheDir = join(tmp.path, 'bucket-cache')
		const rootWarm = join(tmp.path, 'fast-warm')
		const rootDrift = join(tmp.path, 'fast-drift')

		const full1 = await new LakePipeline({
			workers: 1,
			dedup: 'sqlite',
			signals: 'full',
			shards: { compress: false },
		}).ingest({ release: 'v1', root: rootFull1, inputs: rows, seal, compress: false })
		const full2 = await new LakePipeline({
			workers: 2,
			dedup: 'memory',
			signals: 'full',
			shards: { compress: false },
		}).ingest({ release: 'v1', root: rootFull2, inputs: rows, seal, compress: false })
		expect(full2.counts).toStrictEqual(full1.counts)
		expect(full2.sovereign?.totals).toStrictEqual(full1.sovereign?.totals)
		expect(full2.sovereign?.shards.map((s) => s.digest.raw)).toStrictEqual(
			full1.sovereign?.shards.map((s) => s.digest.raw),
		)

		const fast1 = await new LakePipeline({
			workers: 1,
			dedup: 'sqlite',
			signals: 'fast',
			shards: { compress: false },
		}).ingest({
			release: 'v1',
			root: rootFast1,
			inputs: rows,
			seal,
			compress: false,
			cache: { directory: cacheDir, key: 'unit-bucket', sourceDigest: 'a'.repeat(64) },
		})
		const fast2 = await new LakePipeline({
			workers: 2,
			dedup: 'memory',
			signals: 'fast',
			shards: { compress: false },
		}).ingest({ release: 'v1', root: rootFast2, inputs: rows, seal, compress: false })
		expect(fast2.counts).toStrictEqual(fast1.counts)
		expect(fast2.sovereign?.shards.map((s) => s.digest.raw)).toStrictEqual(
			fast1.sovereign?.shards.map((s) => s.digest.raw),
		)

		// Warm cache hit matches byte-for-byte.
		const fastWarm = await new LakePipeline({
			workers: 2,
			dedup: 'memory',
			signals: 'fast',
			shards: { compress: false },
		}).ingest({
			release: 'v1',
			root: rootWarm,
			inputs: rows,
			seal,
			compress: false,
			cache: { directory: cacheDir, key: 'unit-bucket', sourceDigest: 'a'.repeat(64) },
		})
		expect(fastWarm.sovereign?.shards.map((s) => s.digest.raw)).toStrictEqual(
			fast1.sovereign?.shards.map((s) => s.digest.raw),
		)

		// Drifted sourceDigest triggers a clean miss and recomputes.
		const fastDrift = await new LakePipeline({
			workers: 1,
			dedup: 'memory',
			signals: 'fast',
			shards: { compress: false },
		}).ingest({
			release: 'v1',
			root: rootDrift,
			inputs: rows.slice(0, 10),
			seal,
			compress: false,
			cache: { directory: cacheDir, key: 'unit-bucket', sourceDigest: 'b'.repeat(64) },
		})
		expect(fastDrift.counts.sovereign).toBe(10)

		const fastCat = new CatalogStore({
			zone: 'sovereign',
			path: join(rootFast1, 'sovereign-lake', 'v1', 'catalog', 'sovereign-lake.sqlite'),
			readonly: true,
		})
		disposers.push(() => fastCat.close())
		fastCat.open()
		const tblDoc = fastCat.query({}).find((d) => d.key === 'tbl-0')
		const proseDoc = fastCat.query({}).find((d) => d.key === 'prose-1')
		expect((tblDoc?.metrics.tables ?? 0) >= 1).toBe(true)
		expect(proseDoc?.metrics.declarations).toBe(0)
		expect(proseDoc?.metrics.tables).toBe(0)

		// Minimal self-contained byte-level BPE tokenizer.json for descriptor verification.
		const vocab: Record<string, number> = { '<|bos|>': 0, '<|eos|>': 1, Ċ: 2 }
		for (let code = 32; code < 127; code += 1) {
			const ch = code === 32 ? 'Ġ' : String.fromCharCode(code)
			vocab[ch] = Object.keys(vocab).length
		}
		const tokJSON = JSON.stringify({
			version: '1.0',
			normalizer: null,
			post_processor: null,
			added_tokens: [
				{ id: 0, content: '<|bos|>', special: true },
				{ id: 1, content: '<|eos|>', special: true },
			],
			pre_tokenizer: {
				type: 'ByteLevel',
				add_prefix_space: false,
				trim_offsets: true,
				use_regex: true,
			},
			decoder: { type: 'ByteLevel' },
			model: { type: 'BPE', vocab, merges: [] },
		})
		const tokPath = join(tmp.path, 'mini-tok.json')
		writeFileSync(tokPath, tokJSON, 'utf8')
		const tokDigest = createHash('sha256').update(tokJSON, 'utf8').digest('hex')

		const tok1 = await new LakePipeline({
			workers: 1,
			dedup: 'memory',
			shards: { compress: false },
		}).ingest({
			release: 'v1',
			root: join(tmp.path, 'tok-1w'),
			inputs: rows,
			seal,
			compress: false,
			tokenizer: { path: tokPath, digest: tokDigest },
		})
		const tok2 = await new LakePipeline({
			workers: 2,
			dedup: 'memory',
			shards: { compress: false },
		}).ingest({
			release: 'v1',
			root: join(tmp.path, 'tok-2w'),
			inputs: rows,
			seal,
			compress: false,
			tokenizer: { path: tokPath, digest: tokDigest },
		})
		expect(tok2.sovereign?.totals).toStrictEqual(tok1.sovereign?.totals)
		expect(tok2.sovereign?.shards.map((s) => s.digest.raw)).toStrictEqual(
			tok1.sovereign?.shards.map((s) => s.digest.raw),
		)

		await expect(
			new LakePipeline({ workers: 2, shards: { compress: false } }).ingest({
				release: 'v1',
				root: join(tmp.path, 'tok-bad'),
				inputs: rows,
				seal,
				compress: false,
				tokenizer: { path: tokPath, digest: '0'.repeat(64) },
			}),
		).rejects.toThrow(/SHA-256 mismatch/i)
	}, 120_000)

	it.each<{
		readonly label: string
		readonly options: { readonly reuse?: boolean }
		readonly workers: number
		readonly carried: boolean
	}>([
		{ label: 'absent', options: {}, workers: 1, carried: false },
		{ label: 'absent', options: {}, workers: 2, carried: false },
		{ label: 'false', options: { reuse: false }, workers: 1, carried: false },
		{ label: 'true', options: { reuse: true }, workers: 1, carried: true },
		{ label: 'true', options: { reuse: true }, workers: 2, carried: true },
	])(
		'carries input priors at $workers workers only when reuse is true: $label',
		async ({ options, workers, carried }) => {
			const tmp = createScratch({ prefix: 'foundry-pipe-reuse-' })
			disposers.push(() => tmp.destroy())
			const sealedPath = join(tmp.path, 'sealed.txt')
			writeFileSync(sealedPath, 'Sealed record excluding overlapping prose spans cleanly.')
			const seal = new SealGuard({ database: join(tmp.path, 'seal.sqlite') })
			disposers.push(() => seal.close())
			seal.build({ sealed: [sealedPath], ledgers: [] })
			expect(() => Reflect.construct(LakePipeline, [{ reuse: 'yes' }])).toThrow(FoundryError)

			const created = createRecorder<readonly [event: unknown, channel: string | symbol]>()
			subscribe('worker_threads', created.handler)
			disposers.push(() => {
				unsubscribe('worker_threads', created.handler)
			})
			const root = join(tmp.path, 'lake')
			// The 65th row outgrows the probe, so a count above 1 cleans through a pool.
			const result = await new LakePipeline({
				workers,
				shards: { compress: false },
				...options,
			}).ingest({
				release: 'v1',
				root,
				inputs: Array.from({ length: 65 }, (_, index) => {
					const payload = `Regional freight ledger ${String(index)} lists harbor tonnage ${String(index * 17)} beside rainfall marker${String(index * 31)} and orchard yields.`
					return {
						...buildRawLakeInputFixture({ key: `row-${String(index)}`, payload, format: 'text' }),
						structure: 'prose' as const,
						prior: buildLakeCleanPriorFixture(payload),
					}
				}),
				seal,
				compress: false,
			})
			expect(result.counts.sovereign).toBe(65)
			expect(created.count).toBe(workers === 1 ? 0 : workers)
			const catalog = new CatalogStore({
				zone: 'sovereign',
				path: join(root, 'sovereign-lake', 'v1', 'catalog', 'sovereign-lake.sqlite'),
				readonly: true,
			})
			disposers.push(() => catalog.close())
			catalog.open()
			const documents = catalog.query({})
			expect(documents).toHaveLength(65)
			expect(
				documents.filter(({ metrics, hygiene }) =>
					carried
						? metrics.declarations === 900_001 && hygiene.score === 0.123
						: metrics.declarations < 900_001 && hygiene.score === 1,
				),
			).toHaveLength(65)
		},
		120_000,
	)

	it('misses a clean cache entry stored under another signals version and writes it again', async () => {
		const tmp = createScratch({ prefix: 'foundry-pipe-signals-cache-' })
		disposers.push(() => tmp.destroy())

		const sealedPath = join(tmp.path, 'sealed.txt')
		writeFileSync(
			sealedPath,
			'Closed evaluation sentinel sentence spanning more than eight consecutive tokens here.',
		)
		const seal = new SealGuard({ database: join(tmp.path, 'seal.sqlite') })
		disposers.push(() => seal.close())
		seal.build({ sealed: [sealedPath], ledgers: [] })

		const rows = Array.from({ length: 3 }, (_, index) =>
			buildRawLakeInputFixture({
				key: `stamped-${String(index)}`,
				payload: `Regional freight ledger ${String(index)} lists harbor tonnage ${String(index * 17)} beside seasonal rainfall marker${String(index * 31)} and orchard yields.`,
			}),
		)
		const directory = join(tmp.path, 'bucket-cache')
		const cache = { directory, key: 'signals-bucket', sourceDigest: 'd'.repeat(64) }
		const pipeline = new LakePipeline({ workers: 1, shards: { compress: false } })
		const input = { release: 'v1', inputs: rows, seal, compress: false, cache }
		await pipeline.ingest({ ...input, root: join(tmp.path, 'cold') })

		const metadata = join(
			directory,
			readdirSync(directory).find((name) => name.endsWith('.cache.meta.json')) ?? '',
		)
		const stored = parseJSON(readFileSync(metadata, 'utf8'))
		expect(stored).toMatchObject({ signalsVersion: FOUNDRY_SIGNALS_VERSION })
		writeFileSync(
			metadata,
			JSON.stringify({ ...(isRecord(stored) ? stored : {}), signalsVersion: 'other-signals' }),
			'utf8',
		)

		const recorder = createRecorder<Parameters<FoundryMetricHandler>>()
		await pipeline.ingest({ ...input, root: join(tmp.path, 'again'), metric: recorder.handler })
		expect(collectMetricReadings(recorder.calls).get('clean')).toMatchObject({
			cache: { hits: 0, misses: 3 },
		})
		expect(parseJSON(readFileSync(metadata, 'utf8'))).toMatchObject({
			signalsVersion: FOUNDRY_SIGNALS_VERSION,
		})
	})

	it('keeps raw and compressed shard digests identical across 1W, 2W, and a warm clean cache', async () => {
		const tmp = createScratch({ prefix: 'foundry-pipe-zst-' })
		disposers.push(() => tmp.destroy())

		const sealedPath = join(tmp.path, 'sealed.txt')
		writeFileSync(
			sealedPath,
			'Closed evaluation sentinel sentence spanning more than eight consecutive tokens here.',
		)
		const seal = new SealGuard({ database: join(tmp.path, 'seal.sqlite') })
		disposers.push(() => seal.close())
		seal.build({ sealed: [sealedPath], ledgers: [] })

		const rows = Array.from({ length: 70 }, (_, idx) =>
			buildRawLakeInputFixture({
				key: `zst-${String(idx)}`,
				format: 'markdown',
				payload: `Document number ${String(idx)} reports audited segment index ${String(idx * 13)} with distinct operational commentary token${String(idx * 29)} and balanced inventory metrics.`,
			}),
		)
		const base = { release: 'v1', inputs: rows, seal, compress: true }
		const cache = {
			directory: join(tmp.path, 'bucket-cache'),
			key: 'zst-bucket',
			sourceDigest: 'c'.repeat(64),
		}
		const single = await new LakePipeline({ workers: 1, dedup: 'memory' }).ingest({
			...base,
			root: join(tmp.path, 'zst-1w'),
			cache,
		})
		const double = await new LakePipeline({ workers: 2, dedup: 'memory' }).ingest({
			...base,
			root: join(tmp.path, 'zst-2w'),
		})
		// Unread inputs prove the warm run is served from the cache alone.
		const warm = await new LakePipeline({ workers: 2, dedup: 'memory' }).ingest({
			...base,
			inputs: [],
			root: join(tmp.path, 'zst-warm'),
			cache,
		})

		const digests = single.sovereign?.shards.map((shard) => shard.digest) ?? []
		expect(digests.length).toBeGreaterThan(0)
		expect(digests.every((digest) => digest.compressed !== undefined)).toBe(true)
		expect(double.sovereign?.shards.map((shard) => shard.digest)).toStrictEqual(digests)
		expect(warm.sovereign?.shards.map((shard) => shard.digest)).toStrictEqual(digests)
	}, 120_000)

	it('scrubs repeated metadata on every row and separates tabular from prose modality', async () => {
		const tmp = createScratch({ prefix: 'foundry-pipe-meta-' })
		disposers.push(() => tmp.destroy())

		const sealedPath = join(tmp.path, 'sealed.txt')
		writeFileSync(
			sealedPath,
			'Closed evaluation sentinel sentence spanning more than eight consecutive tokens here.',
		)
		const seal = new SealGuard({ database: join(tmp.path, 'seal.sqlite') })
		disposers.push(() => seal.close())
		seal.build({ sealed: [sealedPath], ledgers: [] })

		// One dotted quad serves as both the prose name and the tabular locator.
		const quad = '10.20.30.40'
		const dirty = Array.from({ length: 3 }, (_, idx) =>
			buildRawLakeInputFixture({
				key: `dirty-${String(idx)}`,
				sourceName: quad,
				locator: quad,
				attribution: 'Maintained by ops@example.org',
				payload: `Document number ${String(idx)} reports audited segment index ${String(idx * 13)} with distinct operational commentary token${String(idx * 29)} and balanced inventory metrics.`,
			}),
		)
		const clean = Array.from({ length: 3 }, (_, idx) =>
			buildRawLakeInputFixture({
				key: `clean-${String(idx)}`,
				payload: `Regional freight ledger ${String(idx)} lists harbor tonnage ${String(idx * 17)} beside seasonal rainfall marker${String(idx * 31)} and orchard yields.`,
			}),
		)
		const root = join(tmp.path, 'lake')
		const res = await new LakePipeline({ workers: 1, shards: { compress: false } }).ingest({
			release: 'v1',
			root,
			inputs: [...dirty, ...clean],
			seal,
			compress: false,
		})
		expect(res.counts.sovereign).toBe(6)
		// Each dirty row counts its name and attribution, including rows served from the cache.
		expect(res.counts.pii).toBe(6)

		const catalog = new CatalogStore({
			zone: 'sovereign',
			path: join(root, 'sovereign-lake', 'v1', 'catalog', 'sovereign-lake.sqlite'),
			readonly: true,
		})
		disposers.push(() => catalog.close())
		catalog.open()
		const sources = catalog.sources()
		expect(sources).toHaveLength(2)
		expect(sources.find((source) => source.locator === quad)).toMatchObject({
			name: '[IP]',
			locator: quad,
			attribution: 'Maintained by [EMAIL]',
		})
		expect(sources.find((source) => source.locator !== quad)).toMatchObject({
			name: 'unit-source',
			locator: 'https://example.org/corpus',
			attribution: 'Orkestrel Corpus Contributors',
		})
	})

	it('matches 1W and 2W releases under a default guard and fails closed on mid-ingest vault drift', async () => {
		const tmp = createScratch({ prefix: 'foundry-pipe-epoch-' })
		disposers.push(() => tmp.destroy())

		const sealedPath = join(tmp.path, 'sealed.txt')
		writeFileSync(
			sealedPath,
			'Closed evaluation sentinel sentence spanning more than eight consecutive tokens here.',
		)
		const driftPath = join(tmp.path, 'drift.txt')
		writeFileSync(
			driftPath,
			'Replacement evaluation sentinel paragraph covering another group of consecutive tokens.',
		)
		const database = join(tmp.path, 'seal.sqlite')
		const seal = createSealGuard({ database })
		disposers.push(() => seal.close())
		seal.build({ sealed: [sealedPath], ledgers: [] })

		const rows = Array.from({ length: 72 }, (_, idx) =>
			buildRawLakeInputFixture({
				key: `epoch-${String(idx)}`,
				format: 'markdown',
				payload: `Document number ${String(idx)} reports audited segment index ${String(idx * 13)} with distinct operational commentary token${String(idx * 29)} and balanced inventory metrics from desk${String(idx)}@example.org.`,
			}),
		)
		const single = await new LakePipeline({ workers: 1, shards: { compress: false } }).ingest({
			release: 'v1',
			root: join(tmp.path, 'epoch-1w'),
			inputs: rows,
			seal,
			compress: false,
		})
		const double = await new LakePipeline({ workers: 2, shards: { compress: false } }).ingest({
			release: 'v1',
			root: join(tmp.path, 'epoch-2w'),
			inputs: rows,
			seal,
			compress: false,
		})
		expect(single.counts.sovereign).toBe(72)
		expect(single.counts.pii).toBe(72)
		expect(double.counts).toStrictEqual(single.counts)
		expect(double.sovereign?.totals).toStrictEqual(single.sovereign?.totals)
		// The catalog file embeds run timestamps, so parity digests every row the catalogs hold without them.
		const catalogDigests: string[] = []
		for (const name of ['epoch-1w', 'epoch-2w']) {
			const catalog = new CatalogStore({
				zone: 'sovereign',
				path: join(tmp.path, name, 'sovereign-lake', 'v1', 'catalog', 'sovereign-lake.sqlite'),
				readonly: true,
			})
			disposers.push(() => catalog.close())
			catalog.open()
			const records = [...catalog.scan()]
			expect(records).toHaveLength(72)
			catalogDigests.push(
				await computeCanonicalDigest({
					records,
					sources: catalog.sources(),
					shards: catalog
						.shards()
						.map((shard) => ({ id: shard.id, rows: shard.rows, digest: shard.digest })),
				}),
			)
		}
		expect(catalogDigests[1]).toBe(catalogDigests[0])
		expect(double.sovereign?.shards.map((shard) => shard.digest.raw)).toStrictEqual(
			single.sovereign?.shards.map((shard) => shard.digest.raw),
		)

		const driftRoot = join(tmp.path, 'epoch-drift')
		const rebuilder = createSealGuard({ database })
		disposers.push(() => rebuilder.close())
		const drift = { rebuilt: false }
		await expect(
			new LakePipeline({ workers: 1, shards: { compress: false } }).ingest({
				release: 'v1',
				root: driftRoot,
				inputs: {
					async *[Symbol.asyncIterator]() {
						for (const row of rows) {
							yield row
							if (drift.rebuilt) continue
							rebuilder.build({ sealed: [driftPath], ledgers: [] })
							drift.rebuilt = true
						}
					},
				},
				seal,
				compress: false,
			}),
		).rejects.toMatchObject({ code: 'SEAL' })
		expect(drift.rebuilt).toBe(true)
		expect(existsSync(join(driftRoot, 'sovereign-lake', 'v1'))).toBe(false)
	}, 120_000)

	it('preserves custom SealGuard patterns and wrapper scan overrides on the 1W path', async () => {
		const tmp = createScratch({ prefix: 'foundry-pipe-custom-seal-' })
		disposers.push(() => tmp.destroy())

		const sealedPath = join(tmp.path, 'sealed.txt')
		writeFileSync(
			sealedPath,
			'Closed evaluation sentinel sentence spanning more than eight consecutive tokens here.',
		)
		const database = join(tmp.path, 'seal.sqlite')
		const customSeal = createSealGuard({
			database,
			patterns: [/forbidden-custom-domain/iu],
		})
		disposers.push(() => customSeal.close())
		customSeal.build({ sealed: [sealedPath], ledgers: [] })

		const patternRes = await new LakePipeline({ workers: 1, shards: { compress: false } }).ingest({
			release: 'v1',
			root: join(tmp.path, 'custom-patterns'),
			inputs: [
				buildRawLakeInputFixture({
					key: 'blocked-locator',
					locator: join(tmp.path, 'forbidden-custom-domain.txt'),
					payload:
						'Document reporting audited quarterly freight statistics across three regional ports with balanced inventory.',
				}),
				buildRawLakeInputFixture({
					key: 'clean-locator',
					locator: 'https://allowed-domain.example/doc',
					payload:
						'Independent maritime ledger documenting seasonal harbor tonnage alongside verified dockside storage schedules.',
				}),
			],
			seal: customSeal,
			compress: false,
		})
		expect(patternRes.counts.seal).toBe(1)
		expect(patternRes.counts.quarantined).toBe(0)
		expect(patternRes.counts.sovereign).toBe(1)

		const baseSeal = createSealGuard({ database })
		disposers.push(() => baseSeal.close())
		const wrappedSeal = wrapSealWithBlockedToken(baseSeal, 'custom-wrapper-blocked-token')

		const wrapperRes = await new LakePipeline({ workers: 1, shards: { compress: false } }).ingest({
			release: 'v1',
			root: join(tmp.path, 'custom-wrapper'),
			inputs: [
				buildRawLakeInputFixture({
					key: 'wrapper-blocked',
					payload:
						'Operational summary carrying custom-wrapper-blocked-token beside ordinary financial reporting notes.',
				}),
				buildRawLakeInputFixture({
					key: 'wrapper-clean',
					payload:
						'Ordinary financial reporting note detailing municipal bridge inspections and annual maintenance budgets.',
				}),
			],
			seal: wrappedSeal,
			compress: false,
		})
		expect(wrapperRes.counts.seal).toBe(1)
		expect(wrapperRes.counts.sovereign).toBe(1)
	})
})
