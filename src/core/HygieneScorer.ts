import type { Digest } from '@orkestrel/infer'
import type {
	FoundryRecord,
	FoundryScore,
	FoundryScorerInterface,
	FoundryScorerOptions,
} from './types.js'
import { FOUNDRY_HYGIENE_CONFIG, FOUNDRY_HYGIENE_VERSION } from './constants.js'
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
		const findings = scanFoundryRecordHygiene(record)
		const metrics = computeHygieneMetrics(record, findings)
		return Object.freeze({ metrics, findings })
	}
}
