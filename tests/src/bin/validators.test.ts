import { describe, expect, it } from 'vitest'
import { UsageError } from '../../../src/bin/errors.js'
import {
	isFoundryCLIVerb,
	isFoundryOutputHandler,
	requireIntegerFlag,
	requireStringFlag,
	validateBooleanFlag,
	validateFoundryCLIArgs,
	validateOptionalIntegerFlag,
	validateOptionalStringFlag,
	validateReleaseFlag,
	validateRepeatedStringFlag,
} from '../../../src/bin/validators.js'

describe('CLI validators', () => {
	it('recognizes valid verbs and callable output handlers', () => {
		expect(isFoundryCLIVerb('seal')).toBe(true)
		expect(isFoundryCLIVerb('verify')).toBe(true)
		expect(isFoundryCLIVerb('unknown')).toBe(false)
		expect(isFoundryCLIVerb(42)).toBe(false)
		expect(isFoundryOutputHandler(() => {})).toBe(true)
		expect(isFoundryOutputHandler('stdout')).toBe(false)
	})

	it('validates string, boolean, integer, and repeated comma-flattened flags', () => {
		expect(requireStringFlag('  v1  ', 'release')).toBe('v1')
		expect(() => requireStringFlag('', 'release')).toThrow(UsageError)
		expect(validateOptionalStringFlag(undefined, 'key')).toBeUndefined()
		expect(() => validateOptionalStringFlag('   ', 'key')).toThrow(/Invalid value/u)

		expect(validateRepeatedStringFlag(undefined, 'inputs')).toStrictEqual([])
		expect(validateRepeatedStringFlag(['a.jsonl, b.jsonl', 'c.zip'], 'inputs', true)).toStrictEqual(
			['a.jsonl', 'b.jsonl', 'c.zip'],
		)
		expect(() => validateRepeatedStringFlag(undefined, 'inputs', true)).toThrow(
			/Missing required flag --inputs/u,
		)
		expect(() => validateRepeatedStringFlag(['a.jsonl,,b.jsonl'], 'inputs')).toThrow(
			/Invalid empty entry/u,
		)

		expect(validateBooleanFlag(true, 'dry')).toBe(true)
		expect(() => validateBooleanFlag('true', 'dry')).toThrow(/Invalid boolean flag/u)

		expect(requireIntegerFlag('1024', 'budget', { min: 1 })).toBe(1024)
		expect(() => requireIntegerFlag('0', 'budget', { min: 1 })).toThrow(/at least 1/u)
		expect(() => requireIntegerFlag('abc', 'budget')).toThrow(/Invalid integer flag/u)
		expect(validateOptionalIntegerFlag(undefined, 'seed', { min: 0 })).toBeUndefined()
		expect(() => validateReleaseFlag('../escape', 'release')).toThrow(/Invalid release identifier/u)
	})

	it('parses help, all seven verbs, and repeated flags strictly', () => {
		expect(validateFoundryCLIArgs(['--help'])).toStrictEqual({ help: true, json: false })
		expect(validateFoundryCLIArgs(['seal', '-h', '--json'])).toStrictEqual({
			help: true,
			json: true,
			verb: 'seal',
		})

		const seal = validateFoundryCLIArgs([
			'seal',
			'--database',
			'seal.sqlite',
			'--sealed',
			'a.jsonl,b.jsonl',
			'--sealed',
			'c.jsonl',
			'--tickers',
			'NVDA',
			'--tickers',
			'AAPL,MSFT',
			'--ledger',
			'looks.json',
		])
		expect(seal).toMatchObject({
			help: false,
			verb: 'seal',
			database: 'seal.sqlite',
			sealed: ['a.jsonl', 'b.jsonl', 'c.jsonl'],
			tickers: ['NVDA', 'AAPL', 'MSFT'],
			ledger: ['looks.json'],
		})

		const exported = validateFoundryCLIArgs([
			'export',
			'--root',
			'lake',
			'--release',
			'v1',
			'--out',
			'feed.jsonl',
			'--database',
			'seal.sqlite',
			'--budget',
			'5000',
			'--seed',
			'7',
			'--modality',
			'tabular',
			'--bucket',
			's',
			'--density',
			'dense-table',
			'--json',
		])
		expect(exported).toMatchObject({
			help: false,
			verb: 'export',
			budget: 5000,
			seed: 7,
			json: true,
			query: { modality: 'tabular', bucket: 's', density: 'dense-table' },
		})

		const audited = validateFoundryCLIArgs([
			'audit',
			'--root',
			'lake',
			'--release',
			'v1',
			'--zone',
			'adapter',
		])
		expect(audited).toMatchObject({
			help: false,
			verb: 'audit',
			zone: 'adapter',
		})
	})

	it('refuses missing verbs, unknown verbs, extra positionals, and forbidden verb flags', () => {
		expect(() => validateFoundryCLIArgs([])).toThrow(/No subcommand provided/u)
		expect(() => validateFoundryCLIArgs(['bogus'])).toThrow(/Unknown subcommand "bogus"/u)
		expect(() => validateFoundryCLIArgs(['verify', 'extra'])).toThrow(
			/Unexpected positional argument/u,
		)
		expect(() => validateFoundryCLIArgs(['verify', '--unknown'])).toThrow(UsageError)
		expect(() => validateFoundryCLIArgs(['seal', '--dry'])).toThrow(
			/Subcommand "seal" does not accept --dry/u,
		)
		expect(() =>
			validateFoundryCLIArgs([
				'reclean',
				'--root',
				'lake',
				'--source',
				'v1',
				'--release',
				'v1',
				'--database',
				'seal.sqlite',
			]),
		).toThrow(/Target --release must differ from --source/u)
		expect(() =>
			validateFoundryCLIArgs(['audit', '--root', 'lake', '--release', 'v1', '--key', 'seal.key']),
		).toThrow(/requires --database/u)
	})
})
