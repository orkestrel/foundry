import type { DriveClientInterface, SealGuardInterface } from './types.js'
import { holds, isFunction, isObject, isSafeInteger } from '@orkestrel/contract'

import { FOUNDRY_INTERPRET_LENGTH } from './constants.js'

/** Checks whether an unknown value is a non-negative integer busy timeout. */
export function isCatalogTimeout(value: unknown): value is number {
	return isSafeInteger(value) && value >= 0
}

/** Checks whether an unknown value is a valid normalized coverage ratio in `[0, 1]`. */
export function isValidInterpretCoverage(value: unknown): value is number {
	return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1
}

/** Checks whether an unknown value is a valid bounded character threshold for `InterpretScorer`. */
export function isValidInterpretLength(value: unknown): value is number {
	return isSafeInteger(value) && value >= 1 && value <= FOUNDRY_INTERPRET_LENGTH
}

/** Checks whether an unknown value is a valid safe release identifier without traversal tokens. */
export function isSafeReleaseName(value: unknown): value is string {
	return typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/u.test(value)
}

/** Checks whether an unknown value is a valid word-window width (`3..64`). */
export function isSealWindowWidth(value: unknown): value is number {
	return isSafeInteger(value) && value >= 3 && value <= 64
}

/** Checks whether an unknown value implements `SealGuardInterface`. */
export function isSealGuardInterface(value: unknown): value is SealGuardInterface {
	return holds(
		() =>
			isObject(value) &&
			isFunction(Reflect.get(value, 'build')) &&
			isFunction(Reflect.get(value, 'snapshot')) &&
			isFunction(Reflect.get(value, 'guard')) &&
			isFunction(Reflect.get(value, 'scan')) &&
			isFunction(Reflect.get(value, 'ledgers')) &&
			isFunction(Reflect.get(value, 'close')),
	)
}

/** Checks whether an unknown value implements `DriveClientInterface`. */
export function isDriveClientInterface(value: unknown): value is DriveClientInterface {
	return holds(
		() =>
			isObject(value) &&
			isFunction(Reflect.get(value, 'mkdir')) &&
			isFunction(Reflect.get(value, 'upload')) &&
			isFunction(Reflect.get(value, 'list')),
	)
}
