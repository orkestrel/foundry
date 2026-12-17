import type { FoundryCLIVerb, FoundryOutputHandler } from './types.js'
import { isFunction, isString } from '@orkestrel/contract'
import { FOUNDRY_CLI_VERBS } from './constants.js'

/** Checks whether a candidate string matches one of the declared `foundry` CLI subcommands. */
export function isFoundryCLIVerb(value: unknown): value is FoundryCLIVerb {
	return isString(value) && FOUNDRY_CLI_VERBS.some((verb) => verb === value)
}

/** Checks whether an unknown runtime value is a callable CLI line handler. */
export function isFoundryOutputHandler(value: unknown): value is FoundryOutputHandler {
	return isFunction(value)
}
