import { createScratch } from '@orkestrel/test/server'
import { parseJSON } from '@orkestrel/contract'
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { FoundryError } from '@src/core'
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
import { isUsageError, UsageError } from '../../../src/bin/errors.js'
import {
	collectSealedInputFiles,
	errorToExitCode,
	formatCLIError,
	formatCLIOutput,
	refuseBinOptionFault,
	renderFoundryUsage,
	requireIntegerFlag,
	requireStringFlag,
	validateBooleanFlag,
	validateFoundryCLIArgs,
	validateOptionalIntegerFlag,
	validateOptionalStringFlag,
	validateReleaseFlag,
	validateRepeatedStringFlag,
} from '../../../src/bin/helpers.js'

describe('CLI and verifier helpers', () => {
	it('formats JSON and human-readable CLI output and maps exit codes', () => {
		const payload = { verb: 'audit', rows: 42, verified: { manifest: true, seal: true } }
		const jsonLines = formatCLIOutput(payload, true)
		expect(jsonLines).toHaveLength(1)
		expect(parseJSON(jsonLines[0] ?? '')).toStrictEqual(payload)

		const humanLines = formatCLIOutput(payload, false)
		expect(humanLines).toStrictEqual([
			'verb: audit',
			'rows: 42',
			'verified: {"manifest":true,"seal":true}',
		])

		expect(renderFoundryUsage().length).toBeGreaterThan(3)
		expect(errorToExitCode(new UsageError('bad flag'))).toBe(FOUNDRY_EXIT_USAGE)
		expect(errorToExitCode(new FoundryError('seal hit', { code: 'SEAL' }))).toBe(
			FOUNDRY_EXIT_REFUSAL,
		)
		expect(formatCLIError(new Error('boom'))).toBe('boom')
		expect(formatCLIError('raw text')).toBe('raw text')
		expect(refuseBinOptionFault({ reason: 'unknown', key: 'bogus', path: 'bogus' }).code).toBe(
			'ARGUMENT',
		)
	})

	it('collects sorted sealed files recursively from directories', async () => {
		const scratch = createScratch({ prefix: 'foundry-bin-sealed-' })
		try {
			const nested = join(scratch.path, 'sub')
			mkdirSync(nested, { recursive: true })
			const fileB = join(scratch.path, 'b.jsonl')
			const fileA = join(nested, 'a.jsonl')
			writeFileSync(fileB, '{}\n', 'utf8')
			writeFileSync(fileA, '{}\n', 'utf8')

			const collected = collectSealedInputFiles([scratch.path])
			expect(collected).toStrictEqual([fileB, fileA])

			const callerVisited = new Set<string>(['/some/unrelated/dir'])
			expect(collectSealedInputFiles([scratch.path], callerVisited)).toStrictEqual([fileB, fileA])
			expect([...callerVisited]).toStrictEqual(['/some/unrelated/dir'])

			const externalScratch = createScratch({ prefix: 'foundry-bin-ext-' })
			const nestedLinked = join(externalScratch.path, 'c.jsonl')
			writeFileSync(nestedLinked, '{}\n', 'utf8')
			const linkDir = join(scratch.path, 'z-link')
			const linkType = process.platform === 'win32' ? 'junction' : 'dir'
			symlinkSync(externalScratch.path, linkDir, linkType)
			const withJunction = collectSealedInputFiles([scratch.path])
			expect(withJunction).toHaveLength(3)
			externalScratch.destroy()
			expect(() => collectSealedInputFiles([scratch.path])).toThrow(/broken sealed input symlink/i)
		} finally {
			scratch.destroy()
		}
	})

	it('validates CLI flag decoders, repeatable flags, publish timeout/resume, and strict verb options', () => {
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

		expect(validateFoundryCLIArgs(['--help'])).toStrictEqual({ help: true, json: false })
		expect(validateFoundryCLIArgs(['seal', '-h', '--json'])).toStrictEqual({
			help: true,
			json: true,
			verb: 'seal',
		})

		const published = validateFoundryCLIArgs([
			'publish',
			'--root',
			'lake',
			'--release',
			'v1',
			'--database',
			'seal.sqlite',
			'--timeout',
			'900000',
			'--resume',
		])
		expect(published).toMatchObject({
			help: false,
			verb: 'publish',
			timeout: 900_000,
			resume: true,
		})
		expect(
			validateFoundryCLIArgs([
				'ingest',
				'--root',
				'lake',
				'--release',
				'v1',
				'--inputs',
				'in.jsonl',
				'--database',
				'seal.sqlite',
				'--no-compress',
			]),
		).toMatchObject({
			help: false,
			verb: 'ingest',
			compress: false,
		})
		const reclean = ['reclean', '--root', 'lake', '--source', 'v1', '--release', 'v2']
		const sealed = ['--database', 'seal.sqlite']
		expect(validateFoundryCLIArgs([...reclean, ...sealed, '--no-reuse'])).toMatchObject({
			verb: 'reclean',
			reuse: false,
		})
		expect(validateFoundryCLIArgs([...reclean, ...sealed, '--reuse'])).toMatchObject({
			verb: 'reclean',
			reuse: true,
		})
		expect(validateFoundryCLIArgs([...reclean, ...sealed])).not.toHaveProperty('reuse')
		expect(() =>
			validateFoundryCLIArgs([
				'ingest',
				'--root',
				'lake',
				'--release',
				'v1',
				'--inputs',
				'in.jsonl',
				...sealed,
				'--no-reuse',
			]),
		).toThrow(UsageError)
		expect(() =>
			validateFoundryCLIArgs([
				'publish',
				'--root',
				'lake',
				'--release',
				'v1',
				'--database',
				'seal.sqlite',
				'--timeout',
				'0',
			]),
		).toThrow(/at least 1/u)
		expect(() =>
			validateFoundryCLIArgs([
				'publish',
				'--root',
				'lake',
				'--release',
				'v1',
				'--database',
				'seal.sqlite',
				'--timeout',
				'3600001',
			]),
		).toThrow(/at most 3600000/u)
		expect(() => validateFoundryCLIArgs([])).toThrow(/No subcommand provided/u)
		expect(() => validateFoundryCLIArgs(['bogus'])).toThrow(/Unknown subcommand/u)
		expect(() => validateFoundryCLIArgs(['verify', 'extra'])).toThrow(
			/Unexpected positional argument/u,
		)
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

		const exportWithContext = validateFoundryCLIArgs([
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
			'--context',
			'1024',
		])
		expect(exportWithContext.help).toBe(false)
		expect(Reflect.get(exportWithContext, 'context')).toBe(1024)
		expect(() =>
			validateFoundryCLIArgs([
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
				'--context',
				'32',
			]),
		).toThrow(/at least 64/u)
	})

	it('defines closed CLI verb and option constants and brands UsageError cleanly', () => {
		expect(FOUNDRY_EXECUTABLE_NAME).toBe('foundry')
		expect(FOUNDRY_EXIT_CLEAN).toBe(0)
		expect(FOUNDRY_EXIT_REFUSAL).toBe(1)
		expect(FOUNDRY_EXIT_USAGE).toBe(2)
		expect(typeof FOUNDRY_USAGE_ERROR_BRAND).toBe('symbol')
		expect(FOUNDRY_CLI_VERBS).toStrictEqual([
			'seal',
			'ingest',
			'reclean',
			'audit',
			'export',
			'publish',
			'verify',
		])
		expect(Object.isFrozen(FOUNDRY_COMMAND_OPTIONS)).toBe(true)
		expect(Object.isFrozen(FOUNDRY_VERB_OPTIONS)).toBe(true)
		expect(Object.isFrozen(FOUNDRY_USAGE_LINES)).toBe(true)
		expect(FOUNDRY_COMMAND_OPTIONS.inputs).toStrictEqual({ type: 'string', multiple: true })
		expect(FOUNDRY_COMMAND_OPTIONS.sealed).toStrictEqual({ type: 'string', multiple: true })
		expect(FOUNDRY_COMMAND_OPTIONS.ledger).toStrictEqual({ type: 'string', multiple: true })
		expect(FOUNDRY_COMMAND_OPTIONS.tickers).toStrictEqual({ type: 'string', multiple: true })
		expect(FOUNDRY_USAGE_LINES[0]).toBe('Usage: foundry <verb> [options]')
		expect(Object.keys(FOUNDRY_VERB_OPTIONS)).toStrictEqual([...FOUNDRY_CLI_VERBS])

		const error = new UsageError('Unknown subcommand.')
		expect(error).toBeInstanceOf(Error)
		expect(error.name).toBe('UsageError')
		expect(error.message).toBe('Unknown subcommand.')
		expect(Reflect.get(error, FOUNDRY_USAGE_ERROR_BRAND)).toBe(error)
		expect(isUsageError(error)).toBe(true)
		expect(isUsageError(new Error('plain'))).toBe(false)
		expect(isUsageError({ name: 'UsageError', message: 'stub' })).toBe(false)
		expect(isUsageError(null)).toBe(false)
		expect(isUsageError('usage')).toBe(false)
	})

	it('rejects oversized release identifier flags', () => {
		expect(() => validateReleaseFlag('bad/release', 'release')).toThrow(/1-54/u)
		expect(() => validateReleaseFlag('a'.repeat(55), 'release')).toThrow(/1-54/u)
	})
})
