import type { Worker } from 'node:worker_threads'
import type {
	LakeCleanResult,
	LakeRawInput,
	LakeWorkerPoolInterface,
	LakeWorkerPoolOptions,
} from '../types.js'
import {
	defaultOption,
	isArray,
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
import { FoundryError, isFoundryDigestString } from '@src/core'
import { DEFAULT_CLEANER_WORKER_SOURCE } from '../constants.js'
import { resolveWorkerServerModuleURL } from '../helpers.js'
import {
	isLakeCleanResultRecord,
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
	readonly #idle: Worker[] = []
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
	readonly #readyPromise: Promise<void>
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

		const moduleHref = resolveWorkerServerModuleURL(import.meta.url)
		const readyPromises: Array<Promise<void>> = []
		const spawned: Worker[] = []

		for (let idx = 0; idx < resolved.workers; idx += 1) {
			const worker = new NodeWorker(DEFAULT_CLEANER_WORKER_SOURCE, {
				eval: true,
				workerData: {
					module: moduleHref,
					database: resolve(resolved.database),
					...(resolved.key === undefined ? {} : { key: resolve(resolved.key) }),
					digest: resolved.digest,
					now: resolved.now,
					recheck: resolved.recheck,
				},
			})
			spawned.push(worker)
			readyPromises.push(
				new Promise<void>((resolveReady, rejectReady) => {
					worker.on('message', (message: unknown) => {
						if (!isRecord(message)) return
						if (message['ready'] === true && !this.#readySet.has(worker)) {
							this.#readySet.add(worker)
							this.#idle.push(worker)
							this.#dispatchNext()
							resolveReady()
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
						if (!this.#closed) {
							this.#idle.push(worker)
							this.#dispatchNext()
						}
					})
					worker.on('error', (error) => {
						const active = this.#active.get(worker)
						this.#active.delete(worker)
						if (active !== undefined) active.reject(error)
						if (!this.#readySet.has(worker)) rejectReady(error)
						this.#rejectQueued(error)
					})
					worker.on('exit', (code) => {
						const active = this.#active.get(worker)
						this.#active.delete(worker)
						if (!this.#closed && code !== 0) {
							const err = new FoundryError(
								`Lake cleaner worker exited unexpectedly with code ${String(code)}.`,
								{ code: 'ARCHIVE' },
							)
							if (active !== undefined) active.reject(err)
							if (!this.#readySet.has(worker)) rejectReady(err)
							this.#rejectQueued(err)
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
		if (batch.length === 0) return Object.freeze([])
		await this.#readyPromise
		if (this.#closed) {
			throw new FoundryError('LakeWorkerPool is closed.', { code: 'ARCHIVE' })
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
		const closeErr = new FoundryError('LakeWorkerPool closed before batch completion.', {
			code: 'ARCHIVE',
		})
		for (const active of this.#active.values()) {
			active.reject(closeErr)
		}
		this.#active.clear()
		this.#rejectQueued(closeErr)
		this.#idle.length = 0
		await Promise.all(
			this.#workers.map(async (worker) => {
				try {
					worker.postMessage({ shutdown: true })
				} catch {
					// Ignore closed worker channel errors during teardown.
				}
				await worker.terminate()
			}),
		)
	}

	#dispatchNext(): void {
		if (this.#closed) return
		while (this.#idle.length > 0 && this.#queue.length > 0) {
			const worker = this.#idle.shift()
			const req = this.#queue.shift()
			if (worker === undefined || req === undefined) break
			this.#active.set(worker, req)
			worker.postMessage({ batchId: req.id, rows: req.batch })
		}
	}

	#rejectQueued(error: unknown): void {
		while (this.#queue.length > 0) {
			const pending = this.#queue.shift()
			pending?.reject(error)
		}
	}
}
