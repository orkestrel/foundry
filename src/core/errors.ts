import type { FoundryErrorCode, FoundryErrorOptions } from './types.js'
import { holds, INTRINSICS, isError, isFunction, isObject } from '@orkestrel/contract'
import { FOUNDRY_ERROR_BRAND, FOUNDRY_ERROR_CODES } from './constants.js'

/**
 * Reports one Foundry failure under a stable condition code.
 *
 * @example
 * ```ts
 * import { FoundryError, isFoundryError } from '@orkestrel/foundry'
 *
 * const error = new FoundryError('Digest mismatch.', { code: 'DIGEST' })
 * isFoundryError(error) // true
 * ```
 */
export class FoundryError extends Error {
	override readonly name = 'FoundryError'
	readonly code: FoundryErrorCode
	readonly context: Readonly<Record<string, unknown>> | undefined

	/**
	 * Creates one classified Foundry failure.
	 *
	 * @param message - Human-readable description of what failed
	 * @param options - Condition code, optional context, and optional cause
	 */
	constructor(message: string, options: FoundryErrorOptions) {
		super(message, INTRINSICS.own(options, 'cause') ? { cause: options.cause } : undefined)
		INTRINSICS.define(this, FOUNDRY_ERROR_BRAND, { value: this })
		this.code = options.code
		this.context = options.context
	}
}

/**
 * Checks whether an unknown value is a branded {@link FoundryError}.
 *
 * @param value - Unknown candidate value
 * @returns True if `value` carries a valid `FoundryError` brand and declared code; false otherwise
 */
export function isFoundryError(value: unknown): value is FoundryError {
	return holds(() => {
		if (!isError(value) || INTRINSICS.prototype(value) === INTRINSICS.error.prototype) {
			return false
		}
		if (INTRINSICS.describe(value, FOUNDRY_ERROR_BRAND)?.value !== value) {
			return false
		}
		const code: unknown = INTRINSICS.reflect.read(value, 'code')
		const context: unknown = INTRINSICS.reflect.read(value, 'context')
		return (
			FOUNDRY_ERROR_CODES.some((declared) => declared === code) &&
			(context === undefined || isObject(context) || isFunction(context))
		)
	})
}
