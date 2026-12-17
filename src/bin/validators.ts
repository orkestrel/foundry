import type { FoundryCLIVerb, FoundryOutputHandler } from './types.js'
import { isFunction, isSafeInteger, isString } from '@orkestrel/contract'
import { FOUNDRY_CLI_VERBS } from './constants.js'

/** Checks whether a candidate string matches one of the declared `foundry` CLI subcommands. */
export function isFoundryCLIVerb(value: unknown): value is FoundryCLIVerb {
	return isString(value) && FOUNDRY_CLI_VERBS.some((verb) => verb === value)
}

/** Checks whether an unknown runtime value is a callable CLI line handler. */
export function isFoundryOutputHandler(value: unknown): value is FoundryOutputHandler {
	return isFunction(value)
}

/** Checks whether an unknown value is a bounded byte chunk size in `[1, 16_777_216]`. */
export function isStreamChunkBytes(value: unknown): value is number {
	return isSafeInteger(value) && value >= 1 && value <= 16_777_216
}
