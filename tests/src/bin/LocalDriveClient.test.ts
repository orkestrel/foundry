import { createScratch } from '@orkestrel/test/server'
import { createHash } from 'node:crypto'
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createLocalDriveClient } from '../../../src/bin/factories.js'
import { LocalDriveClient } from '../../../src/bin/LocalDriveClient.js'

const disposers: Array<() => void> = []

describe('LocalDriveClient contained filesystem Drive mirror', () => {
	afterEach(() => {
		while (disposers.length > 0) {
			disposers.pop()?.()
		}
	})

	it('creates folders, tracks uploads in order, lists sorted files, reads content, and hashes artifacts', async () => {
		const scratch = createScratch({ prefix: 'foundry-local-drive-' })
		disposers.push(() => scratch.destroy())

		expect(() => new LocalDriveClient('')).toThrow(/Invalid local Drive mirror root/i)

		const manifestFile = join(scratch.path, 'manifest.json')
		const sumsFile = join(scratch.path, 'SHA256SUMS')
		const manifestText = '{"release":"v1"}\n'
		const sumsText = 'abc123  manifest.json\n'
		writeFileSync(manifestFile, manifestText, 'utf8')
		writeFileSync(sumsFile, sumsText, 'utf8')

		const client = createLocalDriveClient(join(scratch.path, 'drive-mirror'))
		expect(client).toBeInstanceOf(LocalDriveClient)

		const folderId = await client.mkdir('foundry/v1/sovereign/v1')
		expect(folderId).toBe('foundry/v1/sovereign/v1')
		expect(client.folders.get('foundry/v1/sovereign/v1')).toBe('foundry/v1/sovereign/v1')
		expect(await client.list(folderId)).toStrictEqual([])

		const uploadedSums = await client.upload(sumsFile, folderId, 'SHA256SUMS')
		const uploadedManifest = await client.upload(manifestFile, folderId, 'manifest.json')
		expect(uploadedSums.bytes).toBe(Buffer.byteLength(sumsText, 'utf8'))
		expect(uploadedManifest.bytes).toBe(Buffer.byteLength(manifestText, 'utf8'))

		const listed = await client.list(folderId)
		expect(listed.map((entry) => entry.name)).toStrictEqual(['SHA256SUMS', 'manifest.json'])
		expect(client.uploads.map((entry) => entry.name)).toStrictEqual(['SHA256SUMS', 'manifest.json'])
		expect(Object.isFrozen(client.uploads)).toBe(true)

		expect(await client.read(uploadedManifest.id, uploadedManifest.bytes)).toBe(manifestText)
		expect(await client.digest(uploadedManifest.id, uploadedManifest.bytes)).toBe(
			createHash('sha256').update(manifestText, 'utf8').digest('hex'),
		)
	})

	it('refuses path traversal, backslashes, drive-letter paths, and missing remote files', async () => {
		const scratch = createScratch({ prefix: 'foundry-local-drive-sec-' })
		disposers.push(() => scratch.destroy())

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

		await expect(client.upload(safeFile, validFolder, '../escape.txt')).rejects.toThrow(
			/Invalid upload artifact name|Refused unsafe relative|Invalid local Drive mirror/i,
		)
		await expect(client.upload(safeFile, '../escape', 'ok.txt')).rejects.toThrow(
			/Refused unsafe relative|Invalid local Drive mirror|traversal|absolute|contained|segment/i,
		)
		await expect(client.read('foundry/v1/sovereign/v1/missing.txt')).rejects.toThrow(
			/Missing mirrored Drive file/i,
		)
		await expect(client.digest('foundry/v1/sovereign/v1/missing.txt')).rejects.toThrow(
			/Missing mirrored Drive file/i,
		)

		expect(() => new LocalDriveClient('   ')).toThrow(/Invalid local Drive mirror root/i)
		for (const badFolder of ['   ', ' -flag', 'foo/   /bar', ' leading']) {
			await expect(client.mkdir(badFolder)).rejects.toThrow(/Invalid local Drive mirror folder/i)
		}
		for (const badName of ['   ', ' -flag', 'manifest.json ', ' leading.txt']) {
			await expect(client.upload(safeFile, validFolder, badName)).rejects.toThrow(
				/Invalid upload artifact name/i,
			)
		}
		const subDir = join(scratch.path, 'mirror-subdir')
		mkdirSync(subDir, { recursive: true })
		await expect(client.upload(subDir, validFolder, 'dir.txt')).rejects.toThrow(
			/missing or non-file/i,
		)

		const symLink = join(scratch.path, 'sym-upload')
		const symTarget = process.platform === 'win32' ? subDir : safeFile
		const symType = process.platform === 'win32' ? 'junction' : 'file'
		symlinkSync(symTarget, symLink, symType)
		await expect(client.upload(symLink, validFolder, 'sym.txt')).rejects.toThrow(
			/Refused symlinked upload file/i,
		)

		// Stage 3 R13 regressions: ancestor symlink upload & rogue symlink inside mirror folder refuse
		const symAncestor = join(scratch.path, 'sym-ancestor')
		symlinkSync(subDir, symAncestor, process.platform === 'win32' ? 'junction' : 'dir')
		const nestedSafe = join(subDir, 'nested.txt')
		writeFileSync(nestedSafe, 'nested', 'utf8')
		await expect(
			client.upload(join(symAncestor, 'nested.txt'), validFolder, 'nested.txt'),
		).rejects.toThrow(/Refused symlinked (?:upload or mirrored )?path/i)

		const plantedLink = join(scratch.path, 'mirror', 'foundry', 'v1', 'sovereign', 'v1', 'rogue')
		symlinkSync(subDir, plantedLink, process.platform === 'win32' ? 'junction' : 'dir')
		await expect(client.list(validFolder)).rejects.toThrow(/Refusing symlinked or non-file/i)
		await expect(client.read('foundry/v1/sovereign/v1/rogue')).rejects.toThrow(
			/Symlink|Refused symlinked (?:upload or mirrored )?path/i,
		)
		await expect(client.digest('foundry/v1/sovereign/v1/rogue')).rejects.toThrow(
			/Symlink|Refused symlinked (?:upload or mirrored )?path/i,
		)

		// Stage 3 R15 regressions: non-NUL ASCII control characters rejected in mkdir and upload
		await expect(client.mkdir(`foundry/bad${String.fromCharCode(7)}dir`)).rejects.toThrow(
			/Invalid local Drive mirror folder path/i,
		)
		await expect(client.mkdir('foundry/bad\ndir')).rejects.toThrow(
			/Invalid local Drive mirror folder path/i,
		)
		await expect(client.mkdir(`foundry/bad${String.fromCharCode(127)}dir`)).rejects.toThrow(
			/Invalid local Drive mirror folder path/i,
		)
		await expect(
			client.upload(safeFile, validFolder, `bad${String.fromCharCode(7)}.txt`),
		).rejects.toThrow(/Invalid upload artifact name/i)
		await expect(client.upload(safeFile, validFolder, 'bad\n.txt')).rejects.toThrow(
			/Invalid upload artifact name/i,
		)
		await expect(
			client.upload(safeFile, validFolder, `bad${String.fromCharCode(127)}.txt`),
		).rejects.toThrow(/Invalid upload artifact name/i)
		await expect(
			client.upload(`${safeFile}${String.fromCharCode(7)}`, validFolder, 'ok.txt'),
		).rejects.toThrow(/Invalid local upload file path/i)

		// Stage 3 R16 regressions: non-letter colons and control chars refused across folderId/fileId containment
		for (const badId of [
			'1:2',
			':stream',
			'foundry/0:alt',
			`foundry/bad${String.fromCharCode(7)}`,
			'foundry/bad\n',
			`foundry/bad${String.fromCharCode(127)}`,
		]) {
			await expect(client.upload(safeFile, badId, 'ok.txt')).rejects.toThrow(
				/Refused unsafe relative release path/i,
			)
			await expect(client.list(badId)).rejects.toThrow(/Refused unsafe relative release path/i)
			await expect(client.read(badId)).rejects.toThrow(/Refused unsafe relative release path/i)
			await expect(client.digest(badId)).rejects.toThrow(/Refused unsafe relative release path/i)
		}
		expect(() =>
			Reflect.construct(client.constructor, [
				join(scratch.path, `bad${String.fromCharCode(0x85)}root`),
			]),
		).toThrow(/Invalid local Drive mirror root path/i)

		// Stage 3 R19 regression: C1 control U+0085 refused across mkdir, upload, list, read, and digest
		const nel = String.fromCharCode(0x85)
		await expect(client.mkdir(`foundry/bad${nel}dir`)).rejects.toThrow(
			/Invalid local Drive mirror folder path|Refused unsafe relative release path/i,
		)
		await expect(client.upload(`${safeFile}${nel}`, validFolder, 'ok.txt')).rejects.toThrow(
			/Invalid local upload file path/i,
		)
		await expect(client.upload(safeFile, `foundry/bad${nel}dir`, 'ok.txt')).rejects.toThrow(
			/Refused unsafe relative release path/i,
		)
		await expect(client.upload(safeFile, validFolder, `bad${nel}.txt`)).rejects.toThrow(
			/Invalid upload artifact name/i,
		)
		await expect(client.list(`foundry/bad${nel}dir`)).rejects.toThrow(
			/Refused unsafe relative release path/i,
		)
		await expect(client.read(`foundry/bad${nel}file.txt`)).rejects.toThrow(
			/Refused unsafe relative release path/i,
		)
		await expect(client.digest(`foundry/bad${nel}file.txt`)).rejects.toThrow(
			/Refused unsafe relative release path/i,
		)
	})
})
