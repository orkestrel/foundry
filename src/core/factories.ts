import type { TokenizerInterface } from '@orkestrel/infer'
import type {
	EditAuditorInterface,
	EditAuditorOptions,
	FoundryInterface,
	FoundryOptions,
	FoundryScorerInterface,
	FoundryScorerOptions,
	SynthesisAuditorInterface,
	SynthesisAuditorOptions,
} from './types.js'
import { CopyEditAuditor } from './CopyEditAuditor.js'
import { Foundry } from './Foundry.js'
import { HeadingEditAuditor } from './HeadingEditAuditor.js'
import { HygieneScorer } from './HygieneScorer.js'
import { MixedEditAuditor } from './MixedEditAuditor.js'
import { SynthesisAuditor } from './SynthesisAuditor.js'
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

/** Creates a deterministic {@link CopyEditAuditor} implementing {@link EditAuditorInterface}. */
export function createCopyEditAuditor(options?: EditAuditorOptions): EditAuditorInterface {
	return new CopyEditAuditor(options)
}

/** Creates a deterministic {@link HeadingEditAuditor} implementing {@link EditAuditorInterface}. */
export function createHeadingEditAuditor(options?: EditAuditorOptions): EditAuditorInterface {
	return new HeadingEditAuditor(options)
}

/** Creates a deterministic {@link MixedEditAuditor} implementing {@link EditAuditorInterface}. */
export function createMixedEditAuditor(options?: EditAuditorOptions): EditAuditorInterface {
	return new MixedEditAuditor(options)
}

/** Creates a deterministic {@link SynthesisAuditor} implementing {@link SynthesisAuditorInterface}. */
export function createSynthesisAuditor(
	options?: SynthesisAuditorOptions,
): SynthesisAuditorInterface {
	return new SynthesisAuditor(options)
}
