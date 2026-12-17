import type { TokenizerInterface } from '@orkestrel/infer'
import type {
	FoundryInterface,
	FoundryOptions,
	FoundryScorerInterface,
	FoundryScorerOptions,
} from './types.js'
import { Foundry } from './Foundry.js'
import { HygieneScorer } from './HygieneScorer.js'
import { TokenScorer } from './TokenScorer.js'

/**
 * Creates a stateful {@link FoundryInterface} curation controller from options.
 *
 * @example Curate and verify a sovereign record
 * ```ts
 * import {
 * 	buildFoundryManifest,
 * 	createFoundry,
 * 	createHygieneScorer,
 * 	FOUNDRY_HYGIENE_CONFIG,
 * 	FOUNDRY_HYGIENE_VERSION,
 * } from '@orkestrel/foundry'
 *
 * const digest = 'a'.repeat(64)
 * const foundry = createFoundry({
 * 	policy: {
 * 		name: 'sovereign-v1',
 * 		version: 1,
 * 		track: 'language',
 * 		scope: 'sovereign',
 * 		bars: [
 * 			{
 * 				scorer: 'hygiene',
 * 				version: FOUNDRY_HYGIENE_VERSION,
 * 				config: FOUNDRY_HYGIENE_CONFIG,
 * 				metric: 'hygiene.total',
 * 				ceiling: 0,
 * 			},
 * 		],
 * 		grades: [{ tier: 'verified', origins: ['human', 'symbolic'], bars: [], share: [0.3, 1] }],
 * 	},
 * 	date: '2026-12-16',
 * 	scorers: [createHygieneScorer()],
 * })
 * foundry.clear()
 * const manifest = await buildFoundryManifest({
 * 	policy: digest,
 * 	tokenizer: digest,
 * 	seed: 1,
 * 	chunks: [],
 * 	overlaps: [],
 * })
 * manifest.digest.length // 64
 * ```
 */
export function createFoundry(options: FoundryOptions): FoundryInterface {
	return new Foundry(options)
}

/** Creates a deterministic {@link HygieneScorer} implementing {@link FoundryScorerInterface}. */
export function createHygieneScorer(options?: FoundryScorerOptions): FoundryScorerInterface {
	return new HygieneScorer(options)
}

/** Creates a tokenizer-backed {@link TokenScorer} implementing {@link FoundryScorerInterface}. */
export function createTokenScorer(
	tokenizer: TokenizerInterface,
	options?: FoundryScorerOptions,
): FoundryScorerInterface {
	return new TokenScorer(tokenizer, options)
}
