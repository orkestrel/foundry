import type { Digest } from '@orkestrel/infer'
import type {
	FoundryRecord,
	FoundryScore,
	FoundryScorerInterface,
	FoundryScorerOptions,
} from './types.js'
import { isArray, isRecord, isString } from '@orkestrel/contract'
import { FOUNDRY_HYGIENE_CONFIG, FOUNDRY_HYGIENE_VERSION } from './constants.js'
import { FoundryError } from './errors.js'
import {
	computeHygieneMetrics,
	resolveFoundryScorerOptions,
	scanFoundryRecordHygiene,
} from './helpers.js'

/** Scores empty, mojibake, control, markup, leak, and spacing hygiene defects deterministically. */
export class HygieneScorer implements FoundryScorerInterface {
	readonly name = 'hygiene'
	readonly version: string
	readonly config: Digest

	/** Creates a deterministic `HygieneScorer` implementing `FoundryScorerInterface`. */
	constructor(options?: FoundryScorerOptions) {
		const resolved = resolveFoundryScorerOptions(
			options,
			FOUNDRY_HYGIENE_VERSION,
			FOUNDRY_HYGIENE_CONFIG,
		)
		this.version = resolved.version
		this.config = resolved.config
	}

	/** Scores prompt and completion hygiene dimensions on a single record. */
	score(record: FoundryRecord): FoundryScore {
		if (
			!isRecord(record) ||
			!isString(record.completion) ||
			(record.prompt !== undefined && !isString(record.prompt)) ||
			(record.notes !== undefined && (!isArray(record.notes) || !record.notes.every(isString)))
		) {
			throw new FoundryError('HygieneScorer requires a record with string completion.', {
				code: 'ARGUMENT',
			})
		}
		const findings = scanFoundryRecordHygiene(record)
		const metrics = computeHygieneMetrics(record, findings)
		return Object.freeze({ metrics, findings })
	}
}
