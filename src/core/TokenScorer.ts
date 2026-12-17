import type { Digest, TokenizerInterface } from '@orkestrel/infer'
import type {
	FoundryRecord,
	FoundryScore,
	FoundryScorerInterface,
	FoundryScorerOptions,
} from './types.js'
import { isArray, isRecord, isString } from '@orkestrel/contract'
import { FOUNDRY_TOKEN_CONFIG, FOUNDRY_TOKEN_VERSION } from './constants.js'
import { FoundryError } from './errors.js'
import { resolveFoundryScorerOptions } from './helpers.js'
import { isFoundryTokenizer } from './validators.js'

/** Encodes prompt and completion strings with an injected tokenizer to measure token budgets. */
export class TokenScorer implements FoundryScorerInterface {
	readonly name = 'token'
	readonly version: string
	readonly config: Digest
	readonly #tokenizer: TokenizerInterface

	/** Creates a tokenizer-backed `TokenScorer` over an injected `TokenizerInterface`. */
	constructor(tokenizer: TokenizerInterface, options?: FoundryScorerOptions) {
		if (!isFoundryTokenizer(tokenizer)) {
			throw new FoundryError('TokenScorer requires a valid TokenizerInterface instance.', {
				code: 'ARGUMENT',
			})
		}
		const resolved = resolveFoundryScorerOptions(
			options,
			FOUNDRY_TOKEN_VERSION,
			FOUNDRY_TOKEN_CONFIG,
		)
		this.#tokenizer = tokenizer
		this.version = resolved.version
		this.config = resolved.config
	}

	/** Encodes prompt and completion strings using the injected tokenizer and reports token counts. */
	score(record: FoundryRecord): FoundryScore {
		if (
			!isRecord(record) ||
			!isString(record.completion) ||
			(record.prompt !== undefined && !isString(record.prompt)) ||
			(record.notes !== undefined && (!isArray(record.notes) || !record.notes.every(isString)))
		) {
			throw new FoundryError('TokenScorer requires a record with string completion.', {
				code: 'ARGUMENT',
			})
		}
		const promptTokens =
			record.prompt !== undefined ? this.#tokenizer.encode(record.prompt).length : 0
		const completionTokens = this.#tokenizer.encode(record.completion).length
		const metrics: Readonly<Record<string, number>> = Object.freeze({
			'tokens.prompt': promptTokens,
			'tokens.completion': completionTokens,
			'tokens.total': promptTokens + completionTokens,
		})
		return Object.freeze({ metrics, findings: Object.freeze([]) })
	}
}
