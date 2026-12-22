import type { FoundryReading, FoundryStageInterface } from '../types.js'
import { pickDefined } from '@orkestrel/contract'
import { readProcessorTime } from '../helpers.js'

/**
 * Accumulates the spans and tallies of one stage on one thread.
 *
 * @example
 * ```ts
 * import { FoundryStage } from '@orkestrel/foundry/server'
 *
 * const stage = new FoundryStage(false)
 * stage.start()
 * stage.tally({ rows: 2 })
 * stage.stop() // true
 * stage.reading.rows // 2
 * ```
 */
export class FoundryStage implements FoundryStageInterface {
	readonly #carried: boolean
	#measured = false
	#spans = 0
	#opened: { readonly wall: number; readonly cpu: number } | undefined
	#wall = 0
	#cpu: number | undefined
	#rows: number | undefined
	#bytes: number | undefined
	#cache: FoundryReading['cache']
	#queue: FoundryReading['queue']
	#baseline: FoundryReading['memory']
	#memory: FoundryReading['memory']

	/** Creates an unmeasured stage that reads memory figures only when `memory` is true. */
	constructor(memory: boolean) {
		this.#carried = memory
	}

	/** Whether the stage was started or tallied. */
	get measured(): boolean {
		return this.#measured
	}

	/** The wall milliseconds covered by the union of the closed spans. */
	get value(): number {
		return this.#wall
	}

	/** The figures measured so far, without `worker`. */
	get reading(): Omit<FoundryReading, 'worker'> {
		return pickDefined({
			rows: this.#rows,
			bytes: this.#bytes,
			cpu: this.#cpu,
			cache: this.#cache,
			memory: this.#memory,
			queue: this.#queue,
		})
	}

	/** Opens one more span and marks the stage measured. */
	start(): void {
		this.#measured = true
		this.#spans += 1
		if (this.#spans > 1) return
		if (this.#carried && this.#baseline === undefined) {
			const usage = process.memoryUsage()
			this.#baseline = { resident: usage.rss, heap: usage.heapUsed }
		}
		this.#opened = { wall: performance.now(), cpu: readProcessorTime() }
	}

	/** Closes one span.
	 * @returns True if a span closed; false otherwise. */
	stop(): boolean {
		if (this.#spans === 0) return false
		this.#spans -= 1
		if (this.#spans === 0) this.#settle()
		return true
	}

	/** Closes every open span. */
	close(): void {
		if (this.#spans === 0) return
		this.#spans = 0
		this.#settle()
	}

	/** Tallies completed work and marks the stage measured: sums rows, bytes, hits, misses, and wait, and keeps the larger peak. */
	tally(work: Pick<FoundryReading, 'rows' | 'bytes' | 'cache' | 'queue'>): void {
		this.#measured = true
		if (work.rows !== undefined) this.#rows = (this.#rows ?? 0) + work.rows
		if (work.bytes !== undefined) this.#bytes = (this.#bytes ?? 0) + work.bytes
		if (work.cache !== undefined) {
			this.#cache = Object.freeze({
				hits: (this.#cache?.hits ?? 0) + work.cache.hits,
				misses: (this.#cache?.misses ?? 0) + work.cache.misses,
			})
		}
		if (work.queue !== undefined) {
			this.#queue = Object.freeze({
				peak: Math.max(this.#queue?.peak ?? 0, work.queue.peak),
				wait: (this.#queue?.wait ?? 0) + work.queue.wait,
			})
		}
	}

	// Reads the processor figure first on close and last on open, so its window sits inside the wall window.
	#settle(): void {
		const opened = this.#opened
		if (opened === undefined) return
		const cpu = readProcessorTime()
		const wall = performance.now()
		this.#opened = undefined
		this.#cpu = (this.#cpu ?? 0) + (cpu - opened.cpu)
		this.#wall += wall - opened.wall
		const baseline = this.#baseline
		if (baseline === undefined) return
		const usage = process.memoryUsage()
		this.#memory = Object.freeze({
			resident: usage.rss - baseline.resident,
			heap: usage.heapUsed - baseline.heap,
		})
	}
}
