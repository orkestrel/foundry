import { describe, expect, it } from 'vitest'
import { FOUNDRY_USAGE_ERROR_BRAND } from '../../../src/bin/constants.js'
import { isUsageError, UsageError } from '../../../src/bin/errors.js'

describe('UsageError', () => {
	it('brands instances and sets the error name', () => {
		const error = new UsageError('Unknown subcommand.')
		expect(error).toBeInstanceOf(Error)
		expect(error.name).toBe('UsageError')
		expect(error.message).toBe('Unknown subcommand.')
		expect(Reflect.get(error, FOUNDRY_USAGE_ERROR_BRAND)).toBe(error)
		expect(isUsageError(error)).toBe(true)
	})

	it('rejects plain errors and non-error values in isUsageError', () => {
		expect(isUsageError(new Error('plain'))).toBe(false)
		expect(isUsageError({ name: 'UsageError', message: 'fake' })).toBe(false)
		expect(isUsageError(null)).toBe(false)
		expect(isUsageError('usage')).toBe(false)
	})
})
