import type { AsyncRowChannelInterface, AsyncRowChannelOptions } from '../types.js'
import { defaultOption, isBoolean, optionFaultToError, resolveOptions } from '@orkestrel/contract'
import { FoundryError } from '@src/core'
import { DEFAULT_CHANNEL_HIGH_WATER } from '../constants.js'
import { isCatalogBatchSize } from '../validators.js'

/**
 * Coordinates bounded producer-consumer row streaming with explicit backpressure and error propagation.
 *
 * @example
 * ```ts
 * import { AsyncRowChannel } from './AsyncRowChannel.js'
 *
 * const channel = new AsyncRowChannel<string>({ limit: 8 })
 * await channel.push('row-1')
 * channel.close()
 * ```
 */
export class AsyncRowChannel<T> implements AsyncRowChannelInterface<T> {
	readonly #limit: number
	readonly #queue: T[] = []
	readonly #consumerWaiters: Array<{
		readonly resolve: (step: IteratorResult<T>) => void
		readonly reject: (reason: unknown) => void
	}> = []
	readonly #drainWaiters: Array<{
		readonly resolve: () => void
		readonly reject: (reason: unknown) => void
	}> = []
	readonly #metered: boolean
	#peak = 0
	#wait = 0
	#done = false
	#error: unknown = undefined

	/** Creates a bounded streaming channel enforcing backpressure at `options.limit` queued items. */
	constructor(options?: AsyncRowChannelOptions) {
		const resolved = resolveOptions(
			options ?? {},
			{
				limit: defaultOption(isCatalogBatchSize, DEFAULT_CHANNEL_HIGH_WATER),
				metered: defaultOption(isBoolean, false),
			},
			{
				door: 'AsyncRowChannel',
				refuse: (fault) =>
					new FoundryError(optionFaultToError(fault).message, {
						code: 'ARCHIVE',
						context: { key: fault.key, reason: fault.reason },
					}),
			},
		)
		this.#limit = resolved.limit
		this.#metered = resolved.metered
	}

	/** Returns the backpressure figures so far, or `undefined` on an unmetered channel. */
	get queue(): { readonly peak: number; readonly wait: number } | undefined {
		return this.#metered ? Object.freeze({ peak: this.#peak, wait: this.#wait }) : undefined
	}

	/** Enqueues one item onto the bounded channel, suspending when at capacity. */
	async push(value: T): Promise<void> {
		if (this.#error !== undefined) {
			throw this.#error
		}
		if (this.#done) {
			throw new FoundryError('Cannot push into closed streaming row channel.', {
				code: 'ARCHIVE',
			})
		}
		const consumer = this.#consumerWaiters.shift()
		if (consumer !== undefined) {
			consumer.resolve({ value, done: false })
			return
		}
		this.#queue.push(value)
		if (this.#metered) this.#peak = Math.max(this.#peak, this.#queue.length)
		if (this.#queue.length >= this.#limit) {
			const parked = this.#metered ? performance.now() : undefined
			try {
				await new Promise<void>((resolveDrain, rejectDrain) => {
					this.#drainWaiters.push({ resolve: resolveDrain, reject: rejectDrain })
				})
			} finally {
				if (parked !== undefined) this.#wait += performance.now() - parked
			}
		}
	}

	/** Signals clean end-of-stream after all queued items drain. */
	close(): void {
		this.#done = true
		while (this.#consumerWaiters.length > 0) {
			this.#consumerWaiters.shift()?.resolve({ value: undefined, done: true })
		}
		while (this.#drainWaiters.length > 0) {
			this.#drainWaiters.shift()?.resolve()
		}
	}

	/** Aborts the channel immediately and propagates `error` to waiting producers and consumers. */
	fail(error: unknown): void {
		if (this.#error !== undefined) return
		this.#error = error
		this.#done = true
		this.#queue.length = 0
		while (this.#consumerWaiters.length > 0) {
			this.#consumerWaiters.shift()?.reject(error)
		}
		while (this.#drainWaiters.length > 0) {
			this.#drainWaiters.shift()?.reject(error)
		}
	}

	/** Consumes queued items asynchronously in FIFO order until closed or failed. */
	async *iterate(): AsyncGenerator<T> {
		try {
			while (true) {
				if (this.#queue.length > 0) {
					const nextItem = this.#queue.shift()
					while (this.#queue.length < this.#limit && this.#drainWaiters.length > 0) {
						this.#drainWaiters.shift()?.resolve()
					}
					if (nextItem !== undefined) yield nextItem
					continue
				}
				if (this.#error !== undefined) {
					throw this.#error
				}
				if (this.#done) {
					return
				}
				const step = await new Promise<IteratorResult<T>>((resolveNext, rejectNext) => {
					this.#consumerWaiters.push({ resolve: resolveNext, reject: rejectNext })
				})
				if (step.done) return
				yield step.value
			}
		} finally {
			if (!this.#done && this.#error === undefined) {
				this.#done = true
			}
			while (this.#drainWaiters.length > 0) {
				this.#drainWaiters.shift()?.resolve()
			}
		}
	}
}
