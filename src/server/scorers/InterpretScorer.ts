import type { Digest } from '@orkestrel/infer'
import type { FoundryRecord, FoundryScore, FoundryScorerInterface } from '@src/core'
import type { FoundryInterpretScorerOptions } from '../types.js'
import {
	attempt,
	defaultOption,
	isFiniteNumber,
	isNonEmptyString,
	isRecord,
	isString,
	optionFaultToError,
	resolveOptions,
} from '@orkestrel/contract'
import { FoundryError, isFoundryDigestString } from '@src/core'
import {
	FOUNDRY_INTERPRET_CONFIG,
	FOUNDRY_INTERPRET_COVERAGE,
	FOUNDRY_INTERPRET_EXPECTED_UNREADABLE,
	FOUNDRY_INTERPRET_LENGTH,
	FOUNDRY_INTERPRET_VERSION,
} from '../constants.js'
import { failClosedInterpretScore, scanInterpretText } from '../helpers.js'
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
				version: defaultOption(isNonEmptyString, FOUNDRY_INTERPRET_VERSION),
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
		if (
			!isRecord(record) ||
			!isString(record.completion) ||
			(record.prompt !== undefined && !isString(record.prompt))
		) {
			throw new FoundryError('InterpretScorer requires a record with string completion.', {
				code: 'ARGUMENT',
			})
		}
		const input = record.prompt !== undefined ? record.prompt : record.completion
		if (input.trim().length === 0 || input.length > this.#length) {
			return failClosedInterpretScore()
		}
		const scanned = attempt(() => scanInterpretText(input))
		if (!scanned.success) {
			return failClosedInterpretScore()
		}
		const { numbers, declarations } = scanned.value
		const declSpans = new Set<number>()
		for (let idx = 0; idx < declarations.length; idx += 1) {
			const declaration = declarations[idx]
			if (declaration !== undefined) {
				declSpans.add(declaration.reading.start * 67_108_864 + declaration.reading.end)
			}
		}
		let foreign = 0
		let expected = 0
		let unexplained = 0
		let eligible = 0
		let bound = 0
		for (let idx = 0; idx < numbers.length; idx += 1) {
			const reading = numbers[idx]
			if (reading === undefined) continue
			if (reading.foreign !== undefined) {
				foreign += 1
				continue
			}
			if (reading.unreadable !== undefined) {
				if (FOUNDRY_INTERPRET_EXPECTED_UNREADABLE.includes(reading.unreadable)) {
					expected += 1
				} else {
					unexplained += 1
				}
				continue
			}
			if (isFiniteNumber(reading.value)) {
				eligible += 1
				if (declSpans.has(reading.start * 67_108_864 + reading.end)) {
					bound += 1
				}
			}
		}
		const coverage = eligible === 0 ? 0 : bound / eligible
		const high = eligible > 0 && coverage >= this.#coverage && unexplained === 0 ? 1 : 0
		const metrics: Readonly<Record<string, number>> = Object.freeze({
			'interpret.numbers': eligible,
			'interpret.declarations': declarations.length,
			'interpret.coverage': coverage,
			'interpret.expected': expected,
			'interpret.unexplained': unexplained,
			'interpret.foreign': foreign,
			'interpret.refused': 0,
			'interpret.high': high,
		})
		return Object.freeze({ metrics, findings: Object.freeze([]) })
	}
}
