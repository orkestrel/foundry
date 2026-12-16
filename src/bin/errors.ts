import { holds, INTRINSICS, isError } from '@orkestrel/contract'
import { FOUNDRY_USAGE_ERROR_BRAND } from './constants.js'

/** Signals an invalid CLI verb, flag, or operand formatting usage error without stack trace noise. */
export class UsageError extends Error {
	override readonly name = 'UsageError'

	/** Creates a structured `UsageError` reporting a CLI invocation misuse. */
	constructor(message: string) {
		super(message)
		INTRINSICS.define(this, FOUNDRY_USAGE_ERROR_BRAND, { value: this })
	}
}

/** Checks whether an unknown error value is a branded {@link UsageError} cleanly across realm boundaries. */
export function isUsageError(value: unknown): value is UsageError {
	return holds(() => {
		if (!isError(value) || INTRINSICS.prototype(value) === INTRINSICS.error.prototype) {
			return false
		}
		return INTRINSICS.describe(value, FOUNDRY_USAGE_ERROR_BRAND)?.value === value
	})
}
