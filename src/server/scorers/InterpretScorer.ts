import type { Digest } from '@orkestrel/infer'
import type { FoundryRecord, FoundryScore, FoundryScorerInterface } from '@src/core'
import type { FoundryInterpretScorerOptions } from '../types.js'
import {
	attempt,
	defaultOption,
	isFiniteNumber,
	optionFaultToError,
	resolveOptions,
} from '@orkestrel/contract'
import { FoundryError, isFoundryDigestString, isFoundryNonEmptyText } from '@src/core'
import {
	FOUNDRY_INTERPRET_CONFIG,
	FOUNDRY_INTERPRET_COVERAGE,
	FOUNDRY_INTERPRET_EXPECTED_UNREADABLE,
	FOUNDRY_INTERPRET_LENGTH,
	FOUNDRY_INTERPRET_VERSION,
} from '../constants.js'
import { failClosedInterpretScore, runInterpretScans } from '../helpers.js'
import { isValidInterpretCoverage, isValidInterpretLength } from '../validators.js'

/** Measures deterministic structural numeric and declaration coverage using `@orkestrel/interpret`. */
export class InterpretScorer implements FoundryScorerInterface {
	readonly name = 'interpret'
	readonly version: string
	readonly config: Digest
	readonly #coverage: number
	readonly #length: number

	/** Creates a structural `@orkestrel/interpret` scorer implementing `FoundryScorerInterface`. */
	constructor(options?: FoundryInterpretScorerOptions) {
		const resolved = resolveOptions(
			options ?? {},
			{
				version: defaultOption(isFoundryNonEmptyText, FOUNDRY_INTERPRET_VERSION),
				config: defaultOption(isFoundryDigestString, FOUNDRY_INTERPRET_CONFIG),
				coverage: defaultOption(isValidInterpretCoverage, FOUNDRY_INTERPRET_COVERAGE),
				length: defaultOption(isValidInterpretLength, FOUNDRY_INTERPRET_LENGTH),
			},
			{
				door: 'InterpretScorer',
				refuse: (fault) =>
					new FoundryError(optionFaultToError(fault).message, {
						code: 'ARGUMENT',
						context: { key: fault.key, reason: fault.reason },
					}),
			},
		)
		const nonDefaultThreshold =
			resolved.coverage !== FOUNDRY_INTERPRET_COVERAGE ||
			resolved.length !== FOUNDRY_INTERPRET_LENGTH ||
			resolved.version !== FOUNDRY_INTERPRET_VERSION
		if (nonDefaultThreshold && options?.config === undefined) {
			throw new FoundryError(
				'Non-default InterpretScorer version or thresholds require an explicit config digest.',
				{ code: 'ARGUMENT' },
			)
		}
		this.version = resolved.version
		this.config = resolved.config
		this.#coverage = resolved.coverage
		this.#length = resolved.length
	}

	/** Scores prompt-first structural numeric and declaration coverage on a single record. */
	score(record: FoundryRecord): FoundryScore {
		const input = record.prompt !== undefined ? record.prompt : record.completion
		if (input.trim().length === 0 || input.length > this.#length) {
			return failClosedInterpretScore()
		}
		const scanned = attempt(() => runInterpretScans(input))
		if (!scanned.success) {
			return failClosedInterpretScore()
		}
		const { numbers, declarations } = scanned.value
		const declSpans = new Set(declarations.map((d) => `${d.reading.start}:${d.reading.end}`))
		const counts = { foreign: 0, expected: 0, unexplained: 0, eligible: 0, bound: 0 }
		for (const reading of numbers) {
			if (reading.foreign !== undefined) {
				counts.foreign += 1
				continue
			}
			if (reading.unreadable !== undefined) {
				if (FOUNDRY_INTERPRET_EXPECTED_UNREADABLE.includes(reading.unreadable)) {
					counts.expected += 1
				} else {
					counts.unexplained += 1
				}
				continue
			}
			if (isFiniteNumber(reading.value)) {
				counts.eligible += 1
				if (declSpans.has(`${reading.start}:${reading.end}`)) {
					counts.bound += 1
				}
			}
		}
		const coverage = counts.eligible === 0 ? 0 : counts.bound / counts.eligible
		const high =
			counts.eligible > 0 && coverage >= this.#coverage && counts.unexplained === 0 ? 1 : 0
		const metrics: Readonly<Record<string, number>> = Object.freeze({
			'interpret.numbers': counts.eligible,
			'interpret.declarations': declarations.length,
			'interpret.coverage': coverage,
			'interpret.expected': counts.expected,
			'interpret.unexplained': counts.unexplained,
			'interpret.foreign': counts.foreign,
			'interpret.refused': 0,
			'interpret.high': high,
		})
		return Object.freeze({ metrics, findings: Object.freeze([]) })
	}
}
