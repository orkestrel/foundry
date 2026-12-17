import { describe, expect, it } from 'vitest'
import { isFoundryCLIVerb, isFoundryOutputHandler } from '../../../src/bin/validators.js'

describe('CLI validators', () => {
	it('recognizes valid verbs and callable output handlers', () => {
		expect(isFoundryCLIVerb('seal')).toBe(true)
		expect(isFoundryCLIVerb('verify')).toBe(true)
		expect(isFoundryCLIVerb('unknown')).toBe(false)
		expect(isFoundryCLIVerb(42)).toBe(false)
		expect(isFoundryOutputHandler(() => {})).toBe(true)
		expect(isFoundryOutputHandler('stdout')).toBe(false)
	})
})
