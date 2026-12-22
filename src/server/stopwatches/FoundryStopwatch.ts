import type {
	FoundryMetricHandler,
	FoundryMetricName,
	FoundryReading,
	FoundryStageInterface,
	FoundryStopwatchInterface,
	FoundryStopwatchOptions,
} from '../types.js'
import {
	attempt,
	isNonNegativeInteger,
	optionalOption,
	optionFaultToError,
	pickDefined,
	requiredOption,
	resolveOptions,
} from '@orkestrel/contract'
import { FoundryError } from '@src/core'
import { FOUNDRY_METRICS } from '../constants.js'
import { isFoundryMetricHandler } from '../validators.js'
import { FoundryStage } from './FoundryStage.js'

/**
 * Accumulates the stage spans and tallies of one metered call on one thread.
 *
 * @example
 * ```ts
 * import { FoundryStopwatch } from '@orkestrel/foundry/server'
 *
 * const stopwatch = new FoundryStopwatch({
 * 	metric: (name, value, reading) => console.log(name, value, reading.rows),
 * })
 * stopwatch.start('shard') // true
 * stopwatch.tally('shard', { rows: 2 }) // true
 * stopwatch.stop('shard') // true
 * stopwatch.stop() // reports `shard`
 * ```
 */
export class FoundryStopwatch implements FoundryStopwatchInterface {
	readonly #metric: FoundryMetricHandler
	readonly #worker: number | undefined
	readonly #stages: ReadonlyMap<FoundryMetricName, FoundryStageInterface>
	#stopped = false

	/** Creates a live stopwatch reporting to `options.metric`. */
	constructor(options: FoundryStopwatchOptions) {
		const resolved = resolveOptions(
			options,
			{
				metric: requiredOption(isFoundryMetricHandler),
				worker: optionalOption(isNonNegativeInteger),
			},
			{
				door: 'FoundryStopwatch',
				refuse: (fault) =>
					new FoundryError(optionFaultToError(fault).message, {
						code: 'ARGUMENT',
						context: { key: fault.key, reason: fault.reason },
					}),
			},
		)
		this.#metric = resolved.metric
		this.#worker = resolved.worker
		this.#stages = new Map(
			FOUNDRY_METRICS.map((name) => [name, new FoundryStage(this.#carries(name))]),
		)
	}

	/** Opens one more span of the named stage.
	 * @returns True if the span opened; false otherwise. */
	start(name: FoundryMetricName): boolean {
		const stage = this.#stages.get(name)
		if (this.#stopped || stage === undefined) return false
		stage.start()
		return true
	}

	/** Ends the stopwatch with `stop()`, or closes one span of the named stage with `stop(name)`; only `stop()` is final.
	 * @remarks `stop()` closes every open span and reports each measured stage in `FOUNDRY_METRICS`
	 * order. `stop(name)` leaves the stopwatch live, so a later `start` of that stage opens a span.
	 * @returns True if `stop(name)` closed a span; false otherwise. */
	stop(): void
	// Closes one span of the named stage and leaves the stopwatch live. True if a span closed; false otherwise.
	stop(name: FoundryMetricName): boolean
	stop(name?: FoundryMetricName): boolean | undefined {
		if (name !== undefined) return !this.#stopped && this.#stages.get(name)?.stop() === true
		if (this.#stopped) return undefined
		this.#stopped = true
		const measured = [...this.#stages].filter(([, stage]) => stage.measured)
		// Every span closes before the first report, so no stage's figures include a handler.
		for (const [, stage] of measured) stage.close()
		for (const [metric, stage] of measured) {
			attempt(() => this.#metric(metric, stage.value, this.#read(stage)))
		}
		return undefined
	}

	/** Tallies completed work into the named stage's reading and marks the stage measured: sums rows, bytes, hits, misses, and wait, and keeps the larger peak.
	 * @returns True if the work was tallied; false otherwise. */
	tally(
		name: FoundryMetricName,
		work: Pick<FoundryReading, 'rows' | 'bytes' | 'cache' | 'queue'>,
	): boolean {
		const stage = this.#stages.get(name)
		if (this.#stopped || stage === undefined) return false
		stage.tally(work)
		return true
	}

	// Checks whether the stage carries `memory` on this thread, per the `FoundryReading` contract.
	#carries(name: FoundryMetricName): boolean {
		return this.#worker === undefined
			? name === 'seal' || name === 'ingest' || name === 'reclean' || name === 'export'
			: name === 'spawn' || name === 'clean'
	}

	#read(stage: FoundryStageInterface): FoundryReading {
		return pickDefined({ worker: this.#worker, ...stage.reading })
	}
}
