import { parseJSON } from '@orkestrel/contract'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { FoundryError } from '@src/core'
import { FOUNDRY_EXIT_REFUSAL, FOUNDRY_EXIT_USAGE } from '../../../src/bin/constants.js'
import { UsageError } from '../../../src/bin/errors.js'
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
} from '../../../src/bin/helpers.js'
import {
	createServerScratchDir,
	writeSyntheticTarGz,
	writeSyntheticZip,
} from '../../setupServer.js'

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

	it('collects sorted sealed files recursively from directories', () => {
		const scratch = createServerScratchDir('foundry-bin-sealed-')
		try {
			const nested = join(scratch.path, 'sub')
			mkdirSync(nested, { recursive: true })
			const fileB = join(scratch.path, 'b.jsonl')
			const fileA = join(nested, 'a.jsonl')
			writeFileSync(fileB, '{}\n', 'utf8')
			writeFileSync(fileA, '{}\n', 'utf8')

			const collected = collectSealedInputFiles([scratch.path])
			expect(collected).toStrictEqual([fileB, fileA])
		} finally {
			scratch.dispose()
		}
	})

	it('streams NDJSON, ZIP, and tar.gz inputs while preserving U+2028 inside strings', async () => {
		const scratch = createServerScratchDir('foundry-bin-stream-')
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
			scratch.dispose()
		}
	})

	it('refuses missing files and unsupported archive extensions', async () => {
		const scratch = createServerScratchDir('foundry-bin-bad-stream-')
		try {
			const txtPath = join(scratch.path, 'notes.txt')
			writeFileSync(txtPath, 'hello\n', 'utf8')
			const missingIter = streamFoundryInputs([join(scratch.path, 'missing.jsonl')])
			await expect(missingIter.next()).rejects.toThrow(/Missing input file/u)

			const unsupportedIter = streamFoundryInputs([txtPath])
			await expect(unsupportedIter.next()).rejects.toThrow(/Unsupported input file/u)
		} finally {
			scratch.dispose()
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
	})

	it('records folders and upload ordering in the in-memory Drive client', async () => {
		const scratch = createServerScratchDir('foundry-bin-drive-')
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
			scratch.dispose()
		}
	})

	it('exports audit helper signature without tampering regressions', () => {
		expect(typeof runFoundryAudit).toBe('function')
	})
})
