import { collect } from '@orkestrel/test'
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
import { createLocalDriveClient } from '../../../src/bin/factories.js'
import {
	collectSealedInputFiles,
	errorToExitCode,
	formatCLIError,
	formatCLIOutput,
	refuseBinOptionFault,
	renderFoundryUsage,
	requireIntegerFlag,
	requireStringFlag,
	runFoundryAudit,
	streamFoundryInputs,
	validateBooleanFlag,
	validateFoundryCLIArgs,
	validateOptionalIntegerFlag,
	validateOptionalStringFlag,
	validateReleaseFlag,
	validateRepeatedStringFlag,
	verifyIsolationCheck,
} from '../../../src/bin/helpers.js'
import { writeSyntheticTarGz, writeSyntheticZip } from '../../setupServer.js'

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

			const largeNdjson = join(scratch.path, 'multi-chunk.ndjson')
			const filler = 'x'.repeat(1024)
			const validLine = JSON.stringify({
				key: 'k',
				source: { name: 's', locator: 'local://s' },
				payload: filler,
				licence: {
					identifier: 'CC0-1.0',
					evidence: 'PD',
					proof: 'repository_file',
					verified: true,
				},
			})
			const badTailLine = JSON.stringify({ invalid: true })
			const lines = [...Array.from({ length: 70 }, () => validLine), badTailLine]
			writeFileSync(largeNdjson, `${lines.join('\n')}\n`, 'utf8')
			await expect(collect(streamFoundryInputs([largeNdjson]))).rejects.toThrow(/71/)
		} finally {
			scratch.destroy()
		}
	})

	it('streams NDJSON, ZIP, and tar.gz inputs while preserving U+2028 inside strings', async () => {
		const scratch = createScratch({ prefix: 'foundry-bin-stream-' })
		try {
			const rowA = {
				key: 'row-ndjson',
				source: { name: 'corpus-a', locator: 'local://a', date: '2026-12-16' },
				format: 'markdown',
				payload: 'Line separator\u2028inside sovereign text.',
				licence: {
					identifier: 'CC0-1.0',
					evidence: 'Public domain release',
					proof: 'repository_file',
					verified: true,
				},
			}
			const rowB = {
				key: 'row-zip',
				source: { name: 'corpus-b', locator: 'local://b', date: '2026-12-16' },
				format: 'text',
				payload: 'Clean record from zip archive.',
				licence: {
					identifier: 'MIT',
					evidence: 'Repository LICENSE',
					attribution: 'Orkestrel',
					proof: 'repository_file',
					verified: true,
				},
			}
			const rowC = {
				key: 'row-tgz',
				source: { name: 'corpus-c', locator: 'local://c', date: '2026-12-16' },
				format: 'text',
				payload: 'Clean record from tar.gz archive.',
				licence: {
					identifier: 'Unlicense',
					evidence: 'Public domain Unlicense',
					proof: 'repository_file',
					verified: true,
				},
			}

			const ndjsonPath = join(scratch.path, 'batch.ndjson')
			const zipPath = join(scratch.path, 'batch.zip')
			const tgzPath = join(scratch.path, 'batch.tar.gz')
			writeFileSync(ndjsonPath, `${JSON.stringify(rowA)}\n`, 'utf8')
			writeSyntheticZip(zipPath, [['part/rows.jsonl', `${JSON.stringify(rowB)}\n`]])
			writeSyntheticTarGz(tgzPath, [['part/rows.ndjson', `${JSON.stringify(rowC)}\n`]])

			const collected: string[] = []
			for await (const item of streamFoundryInputs([ndjsonPath, zipPath, tgzPath])) {
				collected.push(item.key)
			}
			expect(collected).toStrictEqual(['row-ndjson', 'row-zip', 'row-tgz'])
		} finally {
			scratch.destroy()
		}
	})

	it('refuses missing files and unsupported archive extensions', async () => {
		const scratch = createScratch({ prefix: 'foundry-bin-bad-stream-' })
		try {
			const txtPath = join(scratch.path, 'notes.txt')
			writeFileSync(txtPath, 'hello\n', 'utf8')
			const missingIter = streamFoundryInputs([join(scratch.path, 'missing.jsonl')])
			await expect(missingIter.next()).rejects.toThrow(/Missing input file/u)

			const unsupportedIter = streamFoundryInputs([txtPath])
			await expect(unsupportedIter.next()).rejects.toThrow(/Unsupported input file/u)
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

	it('records folders and upload ordering in the in-memory Drive client', async () => {
		const scratch = createScratch({ prefix: 'foundry-bin-drive-' })
		try {
			const filePath = join(scratch.path, 'manifest.json')
			writeFileSync(filePath, '{"release":"v1"}\n', 'utf8')
			const client = createLocalDriveClient(join(scratch.path, 'drive-mirror'))
			const folderId = await client.mkdir('foundry/v1/sovereign/v1')
			await client.upload(filePath, folderId, 'manifest.json')
			const listed = await client.list(folderId)
			expect(listed).toHaveLength(1)
			expect(listed[0]?.name).toBe('manifest.json')
			expect(client.uploads.at(-1)?.name).toBe('manifest.json')
			expect(await client.read(listed[0]?.id ?? '')).toBe('{"release":"v1"}\n')
		} finally {
			scratch.destroy()
		}
	})

	it('exports audit helper signature without tampering regressions', () => {
		expect(typeof runFoundryAudit).toBe('function')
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

	it('enforces local Drive traversal refusals across every method and runs verifyIsolationCheck cleanly', async () => {
		const scratch = createScratch({ prefix: 'foundry-bin-sec-' })
		try {
			const client = createLocalDriveClient(join(scratch.path, 'mirror'))
			const safeFile = join(scratch.path, 'safe.txt')
			writeFileSync(safeFile, 'ok', 'utf8')
			const validFolder = await client.mkdir('foundry/v1/sovereign/v1')

			for (const badPath of ['../escape', 'C:\\abs\\path', 'bad\\rel', 'sub/../up', '.']) {
				await expect(client.mkdir(badPath)).rejects.toThrow(
					/Refused unsafe relative|Invalid local Drive mirror|traversal|absolute|contained|segment/i,
				)
				await expect(client.list(badPath)).rejects.toThrow(
					/Refused unsafe relative|Invalid local Drive mirror|traversal|absolute|contained|segment/i,
				)
				await expect(client.read(badPath)).rejects.toThrow(
					/Refused unsafe relative|Invalid local Drive mirror|traversal|absolute|contained|segment/i,
				)
				await expect(client.digest(badPath)).rejects.toThrow(
					/Refused unsafe relative|Invalid local Drive mirror|traversal|absolute|contained|segment/i,
				)
			}
			expect(() => validateReleaseFlag('bad/release', 'release')).toThrow(/1-54/u)
			expect(() => validateReleaseFlag('a'.repeat(55), 'release')).toThrow(/1-54/u)
			await expect(client.upload(safeFile, validFolder, '../escape.txt')).rejects.toThrow(
				/Invalid upload artifact name|Refused unsafe relative|Invalid local Drive mirror/i,
			)
			await expect(client.upload(safeFile, '../escape', 'ok.txt')).rejects.toThrow(
				/Refused unsafe relative|Invalid local Drive mirror|traversal|absolute|contained|segment/i,
			)

			const uploaded = await client.upload(safeFile, validFolder, 'safe.txt')
			expect(await client.digest(uploaded.id)).toHaveLength(64)

			const isolationSummary = verifyIsolationCheck(join(scratch.path, 'iso-verify'), true)
			expect(isolationSummary).toContain('MIT attribution & US-Gov-PD statute checks')
		} finally {
			scratch.destroy()
		}
	})
})
