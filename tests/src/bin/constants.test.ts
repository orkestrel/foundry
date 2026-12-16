import { describe, expect, it } from 'vitest'
import {
	FOUNDRY_CLI_VERBS,
	FOUNDRY_COMMAND_OPTIONS,
	FOUNDRY_EXECUTABLE_NAME,
	FOUNDRY_EXIT_CLEAN,
	FOUNDRY_EXIT_REFUSAL,
	FOUNDRY_EXIT_USAGE,
	FOUNDRY_USAGE_ERROR_BRAND,
	FOUNDRY_USAGE_LINES,
	FOUNDRY_VERB_OPTIONS,
} from '../../../src/bin/constants.js'

describe('bin constants', () => {
	it('defines the closed CLI verb list and exit codes', () => {
		expect(FOUNDRY_EXECUTABLE_NAME).toBe('foundry')
		expect(FOUNDRY_CLI_VERBS).toStrictEqual([
			'seal',
			'ingest',
			'reclean',
			'audit',
			'export',
			'publish',
			'verify',
		])
		expect(FOUNDRY_EXIT_CLEAN).toBe(0)
		expect(FOUNDRY_EXIT_REFUSAL).toBe(1)
		expect(FOUNDRY_EXIT_USAGE).toBe(2)
		expect(typeof FOUNDRY_USAGE_ERROR_BRAND).toBe('symbol')
	})

	it('freezes command options, per-verb option sets, and usage lines', () => {
		expect(Object.isFrozen(FOUNDRY_COMMAND_OPTIONS)).toBe(true)
		expect(Object.isFrozen(FOUNDRY_VERB_OPTIONS)).toBe(true)
		expect(Object.isFrozen(FOUNDRY_USAGE_LINES)).toBe(true)
		expect(FOUNDRY_COMMAND_OPTIONS.inputs).toStrictEqual({ type: 'string', multiple: true })
		expect(FOUNDRY_COMMAND_OPTIONS.sealed).toStrictEqual({ type: 'string', multiple: true })
		expect(FOUNDRY_COMMAND_OPTIONS.ledger).toStrictEqual({ type: 'string', multiple: true })
		expect(FOUNDRY_COMMAND_OPTIONS.tickers).toStrictEqual({ type: 'string', multiple: true })
		expect(FOUNDRY_USAGE_LINES[0]).toBe('Usage: foundry <verb> [options]')
		expect(Object.keys(FOUNDRY_VERB_OPTIONS)).toStrictEqual([...FOUNDRY_CLI_VERBS])
	})
})
