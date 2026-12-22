import type { Digest } from '@orkestrel/infer'
import type { Worker } from 'node:worker_threads'
import type {
	FoundryMetricHandler,
	LakeCleanResult,
	LakeRawInput,
	LakeWorkerPoolInterface,
	LakeWorkerPoolOptions,
	LakeWorkerTelemetry,
} from '../types.js'
import {
	attempt,
	defaultOption,
	isArray,
	isBoolean,
	isNonNegativeNumber,
	isRecord,
	isSafeInteger,
	isString,
	optionalOption,
	optionFaultToError,
	requiredOption,
	resolveOptions,
} from '@orkestrel/contract'
import { resolve } from 'node:path'
import { Worker as NodeWorker } from 'node:worker_threads'
import { FoundryError, isFoundryDigestString, isLakeSignalMode } from '@src/core'
import { DEFAULT_CLEANER_WORKER_SOURCE } from '../constants.js'
import { resolveWorkerServerModuleURL } from '../helpers.js'
import {
	isFoundryMetricHandler,
	isFoundryMetricName,
	isFoundryReading,
	isLakeCleanResultRecord,
	isLakeTokenizerDescriptor,
	isNonEmptyInputString,
	isPipelineWorkerCount,
} from '../validators.js'

/**
 * Executes `LakeCleaner` batches concurrently across bounded Node `worker_threads` workers.
 *
 * @example
 * ```ts
 * import { LakeWorkerPool } from './LakeWorkerPool.js'
 *
 * const pool = new LakeWorkerPool({ workers: 4, database: seal.database, key: seal.key, digest: seal.digest, now: new Date().toISOString() })
 * await pool.close()
 * ```
 */
export class LakeWorkerPool implements LakeWorkerPoolInterface {
	readonly #workers: readonly Worker[]
	readonly #expectedDigest: Digest
	readonly #metric: FoundryMetricHandler | undefined
	readonly #idle: Worker[] = []
	readonly #shutdownResolvers = new Map<
		Worker,
		{
			readonly resolve: (ack: { readonly digest?: string; readonly error?: string }) => void
			timer: ReturnType<typeof setTimeout> | undefined
		}
	>()
	readonly #queue: Array<{
		readonly id: number
		readonly batch: readonly LakeRawInput[]
		readonly resolve: (value: readonly LakeCleanResult[]) => void
		readonly reject: (reason: unknown) => void
	}> = []
	readonly #active = new Map<
		Worker,
		{
			readonly id: number
			readonly batch: readonly LakeRawInput[]
			readonly resolve: (value: readonly LakeCleanResult[]) => void
			readonly reject: (reason: unknown) => void
		}
	>()
	readonly #readySet = new Set<Worker>()
	readonly #live = new Set<Worker>()
	readonly #readyRejectors = new Set<(reason: unknown) => void>()
	readonly #readyPromise: Promise<void>
	#fatal: unknown = undefined
	#nextBatchId = 0
	#closed = false

	/** Spawns and initializes a worker pool backed by read-only local `SealGuard` snapshots. */
	constructor(options: LakeWorkerPoolOptions) {
		const resolved = resolveOptions(
			options,
			{
				workers: requiredOption(isPipelineWorkerCount),
				database: requiredOption(isNonEmptyInputString),
				key: optionalOption(isNonEmptyInputString),
				digest: requiredOption(isFoundryDigestString),
				now: requiredOption(isNonEmptyInputString),
				recheck: defaultOption(
					(value): value is number => isSafeInteger(value) && value >= 0,
					5_000,
				),
				tokenizer: optionalOption(isLakeTokenizerDescriptor),
				signals: defaultOption(isLakeSignalMode, 'full'),
				reuse: defaultOption(isBoolean, false),
				metric: optionalOption(isFoundryMetricHandler),
			},
			{
				door: 'LakeWorkerPool',
				refuse: (fault) =>
					new FoundryError(optionFaultToError(fault).message, {
						code: 'ARGUMENT',
						context: { key: fault.key, reason: fault.reason },
					}),
			},
		)

		this.#expectedDigest = resolved.digest
		this.#metric = resolved.metric
		const moduleHref = resolveWorkerServerModuleURL(import.meta.url)
		const readyPromises: Array<Promise<void>> = []
		const spawned: Worker[] = []

		for (let idx = 0; idx < resolved.workers; idx += 1) {
			const telemetry: LakeWorkerTelemetry | undefined =
				resolved.metric === undefined
					? undefined
					: {
							worker: idx,
							spawned: process.hrtime.bigint(),
							resident: process.memoryUsage.rss(),
						}
			const worker = new NodeWorker(DEFAULT_CLEANER_WORKER_SOURCE, {
				eval: true,
				workerData: {
					module: moduleHref,
					database: resolve(resolved.database),
					...(resolved.key === undefined ? {} : { key: resolve(resolved.key) }),
					digest: resolved.digest,
					now: resolved.now,
					recheck: resolved.recheck,
					signals: resolved.signals,
					reuse: resolved.reuse,
					...(resolved.tokenizer === undefined
						? {}
						: {
								tokenizer: {
									path: resolve(resolved.tokenizer.path),
									digest: resolved.tokenizer.digest,
								},
							}),
					...(telemetry === undefined ? {} : { telemetry }),
				},
			})
			spawned.push(worker)
			this.#live.add(worker)
			readyPromises.push(
				new Promise<void>((resolveReady, rejectReady) => {
					this.#readyRejectors.add(rejectReady)
					worker.on('message', (message: unknown) => {
						if (!isRecord(message)) return
						if (this.#metric !== undefined && message['metric'] !== undefined) {
							this.#forwardReading(worker, idx, message)
							return
						}
						if (message['ready'] === true) {
							if (this.#closed || !this.#live.has(worker)) return
							if (!this.#readySet.has(worker)) {
								this.#readySet.add(worker)
								this.#readyRejectors.delete(rejectReady)
								this.#idle.push(worker)
								this.#dispatchNext()
								resolveReady()
							}
							return
						}
						if (message['shutdownAck'] === true) {
							this.#settleShutdownAck(worker, {
								...(isString(message['digest']) ? { digest: message['digest'] } : {}),
								...(isString(message['error']) ? { error: message['error'] } : {}),
							})
							return
						}
						const active = this.#active.get(worker)
						const batchId = message['batchId']
						if (active === undefined || batchId !== active.id) return
						this.#active.delete(worker)
						const errorMsg = message['error']
						if (isString(errorMsg)) {
							active.reject(new FoundryError(errorMsg, { code: 'ARCHIVE' }))
						} else if (
							isArray(message['results']) &&
							message['results'].every(isLakeCleanResultRecord)
						) {
							active.resolve(Object.freeze(message['results']))
						} else {
							active.reject(
								new FoundryError('Worker returned malformed cleaning response.', {
									code: 'ARCHIVE',
								}),
							)
						}
						if (!this.#closed && this.#live.has(worker)) {
							this.#idle.push(worker)
							this.#dispatchNext()
						}
					})
					worker.on('error', (error) => {
						this.#retireWorker(worker, error)
						if (!this.#readySet.has(worker)) {
							this.#readyRejectors.delete(rejectReady)
							rejectReady(error)
						}
					})
					worker.on('exit', (code) => {
						const exitErr = this.#closed
							? new FoundryError('LakeWorkerPool closed before worker initialization completed.', {
									code: 'ARCHIVE',
								})
							: new FoundryError(
									`Lake cleaner worker exited unexpectedly with code ${String(code)}.`,
									{ code: 'ARCHIVE' },
								)
						this.#retireWorker(worker, exitErr)
						if (!this.#readySet.has(worker)) {
							this.#readyRejectors.delete(rejectReady)
							rejectReady(exitErr)
						}
					})
				}),
			)
		}

		this.#workers = Object.freeze(spawned)
		this.#readyPromise = Promise.all(readyPromises).then(() => undefined)
		void this.#readyPromise.catch(() => undefined)
	}

	/** Cleans a batch of raw inputs across the worker pool in input order. */
	async clean(batch: readonly LakeRawInput[]): Promise<readonly LakeCleanResult[]> {
		if (this.#closed) {
			throw new FoundryError('LakeWorkerPool is closed.', { code: 'ARCHIVE' })
		}
		if (this.#fatal !== undefined) {
			throw this.#fatal
		}
		if (batch.length === 0) return Object.freeze([])
		await this.#readyPromise
		if (this.#closed) {
			throw new FoundryError('LakeWorkerPool is closed.', { code: 'ARCHIVE' })
		}
		if (this.#fatal !== undefined) {
			throw this.#fatal
		}
		if (this.#live.size === 0) {
			throw new FoundryError('LakeWorkerPool has no live workers.', { code: 'ARCHIVE' })
		}
		return new Promise<readonly LakeCleanResult[]>((resolvePromise, rejectPromise) => {
			this.#nextBatchId += 1
			this.#queue.push({
				id: this.#nextBatchId,
				batch,
				resolve: resolvePromise,
				reject: rejectPromise,
			})
			this.#dispatchNext()
		})
	}

	/** Terminates every worker thread cleanly and cancels pending queued work. */
	async close(): Promise<void> {
		if (this.#closed) return
		this.#closed = true
		const hadFatal = this.#fatal !== undefined
		const busyWorkers = new Set<Worker>(this.#active.keys())
		const closeErr = new FoundryError('LakeWorkerPool closed before batch completion.', {
			code: 'ARCHIVE',
		})
		for (const rejectReady of this.#readyRejectors) {
			rejectReady(closeErr)
		}
		this.#readyRejectors.clear()
		for (const active of this.#active.values()) {
			active.reject(closeErr)
		}
		this.#active.clear()
		this.#rejectQueued(closeErr)
		this.#idle.length = 0
		const driftErrors: string[] = []
		await Promise.all(
			this.#workers.map(async (worker) => {
				if (
					!hadFatal &&
					this.#readySet.has(worker) &&
					this.#live.has(worker) &&
					!busyWorkers.has(worker)
				) {
					const ack = await this.#awaitShutdownAck(worker)
					if (ack.error !== undefined) {
						driftErrors.push(ack.error)
					} else if (ack.digest !== this.#expectedDigest) {
						driftErrors.push(
							`expected ${this.#expectedDigest}, got ${ack.digest ?? 'missing shutdown ack'}`,
						)
					}
					await worker.terminate()
				} else {
					try {
						worker.postMessage({ shutdown: true })
					} catch {
						// Ignore closed worker channel errors during teardown.
					}
					await worker.terminate()
				}
			}),
		)
		this.#live.clear()
		if (driftErrors.length > 0) {
			throw new FoundryError(
				`Worker seal snapshot digest drifted before pool shutdown: ${driftErrors.join('; ')}`,
				{ code: 'SEAL' },
			)
		}
	}

	// Forwards one worker reading. During `close`, only a worker still owing its shutdown answer reports,
	// so a worker terminated while busy or before readiness reports nothing.
	#forwardReading(
		worker: Worker,
		index: number,
		message: Readonly<Record<PropertyKey, unknown>>,
	): void {
		const metric = this.#metric
		const name = message['metric']
		const value = message['value']
		const reading = message['reading']
		if (
			metric === undefined ||
			(this.#closed && !this.#shutdownResolvers.has(worker)) ||
			!isFoundryMetricName(name) ||
			!isNonNegativeNumber(value) ||
			!isFoundryReading(reading)
		) {
			return
		}
		attempt(() => metric(name, value, Object.freeze({ ...reading, worker: index })))
	}

	#retireWorker(worker: Worker, error: unknown): void {
		this.#live.delete(worker)
		const idleIndex = this.#idle.indexOf(worker)
		if (idleIndex >= 0) {
			this.#idle.splice(idleIndex, 1)
		}
		const active = this.#active.get(worker)
		this.#active.delete(worker)
		if (active !== undefined) active.reject(error)
		if (this.#live.size === 0 && this.#fatal === undefined) {
			this.#fatal = error
		}
		this.#rejectQueued(error)
	}

	#dispatchNext(): void {
		if (this.#closed) return
		while (this.#idle.length > 0 && this.#queue.length > 0) {
			const worker = this.#idle.shift()
			const req = this.#queue.shift()
			if (worker === undefined || req === undefined) break
			if (!this.#live.has(worker)) {
				this.#queue.unshift(req)
				continue
			}
			this.#active.set(worker, req)
			const postOutcome = attempt(() => {
				worker.postMessage({ batchId: req.id, rows: req.batch })
			})
			if (!postOutcome.success) {
				this.#retireWorker(worker, postOutcome.error)
			}
		}
	}

	#rejectQueued(error: unknown): void {
		while (this.#queue.length > 0) {
			const pending = this.#queue.shift()
			pending?.reject(error)
		}
	}

	#awaitShutdownAck(
		worker: Worker,
	): Promise<{ readonly digest?: string; readonly error?: string }> {
		return new Promise((resolveAck) => {
			const entry: {
				readonly resolve: (ack: { readonly digest?: string; readonly error?: string }) => void
				timer: ReturnType<typeof setTimeout> | undefined
			} = {
				resolve: resolveAck,
				timer: undefined,
			}
			entry.timer = setTimeout(() => this.#settleShutdownAck(worker, {}), 10_000)
			this.#shutdownResolvers.set(worker, entry)
			worker.once('exit', () => this.#settleShutdownAck(worker, {}))
			try {
				worker.postMessage({ shutdown: true })
			} catch {
				this.#settleShutdownAck(worker, {})
			}
		})
	}

	#settleShutdownAck(
		worker: Worker,
		result: { readonly digest?: string; readonly error?: string },
	): void {
		const entry = this.#shutdownResolvers.get(worker)
		if (entry === undefined) return
		this.#shutdownResolvers.delete(worker)
		if (entry.timer !== undefined) {
			clearTimeout(entry.timer)
			entry.timer = undefined
		}
		entry.resolve(result)
	}
}
