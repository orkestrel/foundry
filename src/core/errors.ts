import type { FoundryErrorCode, FoundryErrorOptions } from './types.js'
import {
	holds,
	INTRINSICS,
	isError,
	isRecord,
	isString,
	literalOf,
	optionFaultToError,
	optionalOption,
	requiredOption,
	resolveOptionFields,
} from '@orkestrel/contract'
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
		if (!isString(message)) {
			throw new FoundryError('FoundryError message must be a string.', { code: 'ARGUMENT' })
		}
		const resolved = resolveOptionFields(
			options,
			{
				code: requiredOption(literalOf(FOUNDRY_ERROR_CODES)),
				context: optionalOption(isRecord),
				cause: optionalOption((_value: unknown): _value is unknown => true),
			},
			{
				door: 'FoundryError',
				refuse: (fault) =>
					new FoundryError(
						`FoundryError: ${fault.key || 'options'} — ${optionFaultToError(fault).message}`,
						{
							code: 'ARGUMENT',
							context: { key: fault.key, reason: fault.reason },
						},
					),
			},
		)
		super(message, INTRINSICS.own(resolved, 'cause') ? { cause: resolved.cause } : undefined)
		INTRINSICS.define(this, FOUNDRY_ERROR_BRAND, { value: this })
		this.code = resolved.code
		this.context =
			resolved.context === undefined ? undefined : Object.freeze({ ...resolved.context })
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
			(context === undefined || isRecord(context))
		)
	})
}
