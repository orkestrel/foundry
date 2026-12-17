import { describe, expect, it } from 'vitest'
import {
	isFoundryCLIVerb,
	isFoundryOutputHandler,
	isStreamChunkBytes,
} from '../../../src/bin/validators.js'

describe('CLI validators', () => {
	it('recognizes valid verbs, callable output handlers, and stream chunk bounds', () => {
		expect(isFoundryCLIVerb('seal')).toBe(true)
		expect(isFoundryCLIVerb('verify')).toBe(true)
		expect(isFoundryCLIVerb('unknown')).toBe(false)
		expect(isFoundryCLIVerb(42)).toBe(false)
		expect(isFoundryOutputHandler(() => {})).toBe(true)
		expect(isFoundryOutputHandler('stdout')).toBe(false)
		expect(isStreamChunkBytes(64)).toBe(true)
		expect(isStreamChunkBytes(16_777_216)).toBe(true)
		expect(isStreamChunkBytes(0)).toBe(false)
		expect(isStreamChunkBytes(16_777_217)).toBe(false)
	})
})
