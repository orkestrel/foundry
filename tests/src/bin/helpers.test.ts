import { parseJSON } from '@orkestrel/contract'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { FoundryError } from '@src/core'
import { FOUNDRY_EXIT_REFUSAL, FOUNDRY_EXIT_USAGE } from '../../../src/bin/constants.js'
import { UsageError } from '../../../src/bin/errors.js'
import {
	collectSealedInputFiles,
	createMemoryDriveClient,
	errorToExitCode,
	formatCLIError,
	formatCLIOutput,
	parseLakeRawInputLine,
	refuseBinOptionFault,
	renderFoundryUsage,
	streamFoundryInputs,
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

	it('refuses invalid input lines, missing files, and unsupported extensions', async () => {
		expect(() => parseLakeRawInputLine('{bad', 'bad.jsonl', 1)).toThrow(/Expected JSON object/u)
		expect(() => parseLakeRawInputLine('{"key":"x"}', 'bad.jsonl', 2)).toThrow(
			/Malformed LakeRawInput fields/u,
		)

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

	it('records folders and upload ordering in the in-memory Drive client', async () => {
		const scratch = createServerScratchDir('foundry-bin-drive-')
		try {
			const filePath = join(scratch.path, 'manifest.json')
			writeFileSync(filePath, '{"release":"v1"}\n', 'utf8')
			const client = createMemoryDriveClient()
			const folderId = await client.mkdir('foundry/v1/sovereign/v1')
			await client.upload(filePath, folderId, 'manifest.json')
			const listed = await client.list(folderId)
			expect(listed).toHaveLength(1)
			expect(listed[0]?.name).toBe('manifest.json')
			expect(client.uploads.at(-1)?.name).toBe('manifest.json')
		} finally {
			scratch.dispose()
		}
	})
})
