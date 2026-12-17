import { createScratch } from '@orkestrel/test/server'
import { mkdirSync, statSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { GDriveClient } from '@src/server'
import { createStubGDriveRunner } from '../../../setupServer.js'

const disposers: Array<() => void> = []

describe('GDriveClient CLI adapter and strict listing validation', () => {
	afterEach(() => {
		while (disposers.length > 0) {
			disposers.pop()?.()
		}
	})

	it('creates folders, scales upload timeout by artifact size, renames uploads, and lists files', async () => {
		const tmp = createScratch({ prefix: 'foundry-gd-' })
		disposers.push(() => tmp.destroy())

		const timeouts: Array<{ readonly op: string; readonly timeout: number | undefined }> = []
		const stub = createStubGDriveRunner()
		const client = new GDriveClient({
			timeout: 5000,
			limit: 8192,
			async runner(command, args, options) {
				timeouts.push({ op: `${args[0] ?? ''}:${args[1] ?? ''}`, timeout: options?.timeout })
				return stub.runner(command, args, options)
			},
		})
		const folderId = await client.mkdir('foundry/v1/sovereign/r1')

		const filePath = join(tmp.path, 'local-temp-name.json')
		writeFileSync(filePath, '{"ok":true}\n', 'utf8')
		const uploaded = await client.upload(filePath, folderId, 'manifest.json')
		expect(uploaded.name).toBe('manifest.json')

		const bigFilePath = join(tmp.path, 'large-shard.jsonl.zst')
		writeFileSync(bigFilePath, '', 'utf8')
		truncateSync(bigFilePath, 8 * 1024 * 1024)
		expect(statSync(bigFilePath).size).toBe(8 * 1024 * 1024)
		await client.upload(bigFilePath, folderId, 'large-shard.jsonl.zst')

		const uploadTimeouts = timeouts.filter((entry) => entry.op === 'mutate:upload')
		expect(uploadTimeouts[0]?.timeout).toBe(5000)
		expect(uploadTimeouts[1]?.timeout).toBeGreaterThanOrEqual(32_000)

		const uploadCall = stub.invocations.find((inv) => inv.args.includes('upload'))
		expect(uploadCall?.args).not.toContain('--name')
		const renameCall = stub.invocations.find((inv) => inv.args.includes('rename'))
		expect(renameCall?.args).toContain('manifest.json')

		const listing = await client.list(folderId)
		expect(listing.map((entry) => entry.name)).toStrictEqual([
			'manifest.json',
			'large-shard.jsonl.zst',
		])
		const lsCalls = stub.invocations.filter(
			(inv) => inv.args[0] === 'readonly' && inv.args[1] === 'ls',
		)
		expect(lsCalls.length).toBeGreaterThanOrEqual(1)
		for (const lsCall of lsCalls) {
			expect(lsCall.args).toContain('--max')
			expect(lsCall.args).toContain('0')
		}

		const downloadedText = await client.read(uploaded.id, uploaded.bytes)
		expect(downloadedText).toBe('{"ok":true}\n')
		const bigDigest = await client.digest(listing[1]?.id ?? '', 8 * 1024 * 1024)
		expect(bigDigest).toHaveLength(64)

		const downloadTimeouts = timeouts.filter((entry) => entry.op === 'readonly:download')
		expect(downloadTimeouts[0]?.timeout).toBe(5000)
		expect(downloadTimeouts[1]?.timeout).toBeGreaterThanOrEqual(32_000)

		await expect(client.mkdir('-flag/v1')).rejects.toThrow(
			/Invalid remote Drive folder path|leading hyphen/i,
		)
		await expect(client.upload(filePath, folderId, '-manifest.json')).rejects.toThrow(
			/Invalid remote upload file name|leading hyphen/i,
		)
		await expect(client.read('-bad-id')).rejects.toThrow(
			/Invalid remote Drive file identifier|leading hyphen/i,
		)
		await expect(client.digest('-bad-id')).rejects.toThrow(
			/Invalid remote Drive file identifier|leading hyphen/i,
		)
	})

	it('throws FoundryError when gdrive returns malformed listing JSON or duplicate folders', async () => {
		const bad = createStubGDriveRunner({ malformedList: true })
		const client = new GDriveClient({ runner: bad.runner })
		await expect(client.list('folder-1')).rejects.toThrow(/parse|json|unexpected/i)
		expect(() => new GDriveClient({ timeout: 0 })).toThrow(/timeout/i)
		await expect(client.mkdir('bad\\slash')).rejects.toThrow(/Invalid remote Drive folder path/i)
		await expect(client.mkdir('C:drive')).rejects.toThrow(/Invalid remote Drive folder path/i)

		const dupClient = new GDriveClient({
			async runner() {
				return {
					stdout: JSON.stringify([
						{ id: 'fld-1', name: 'release-a', mimeType: 'application/vnd.google-apps.folder' },
						{ id: 'fld-2', name: 'release-a', mimeType: 'application/vnd.google-apps.folder' },
					]),
					stderr: '',
				}
			},
		})
		await expect(dupClient.mkdir('release-a')).rejects.toThrow(/Ambiguous remote Drive folder/i)

		const scratch = createScratch({ prefix: 'foundry-gd-nosize-' })
		disposers.push(() => scratch.destroy())
		const payloadFile = join(scratch.path, 'small.txt')
		writeFileSync(payloadFile, 'hello', 'utf8')
		const noSizeStub = createStubGDriveRunner({ omitUploadSize: true })
		const noSizeClient = new GDriveClient({ runner: noSizeStub.runner })
		const uploadedFallback = await noSizeClient.upload(payloadFile, 'fld-z', 'small.txt')
		expect(uploadedFallback.bytes).toBe(5)

		await expect(noSizeClient.list('')).rejects.toThrow(/Invalid remote Drive folder identifier/i)
		await expect(noSizeClient.list('--all')).rejects.toThrow(
			/Invalid remote Drive folder identifier/i,
		)
		await expect(noSizeClient.upload(payloadFile, '', 'small.txt')).rejects.toThrow(
			/Invalid remote Drive folder identifier/i,
		)
		await expect(noSizeClient.upload(payloadFile, '--parent', 'small.txt')).rejects.toThrow(
			/Invalid remote Drive folder identifier/i,
		)

		const badIdClient = new GDriveClient({
			async runner(_command, args) {
				if (args[1] === 'ls') {
					return {
						stdout: JSON.stringify([
							{ id: '-bad-folder', name: 'rel', mimeType: 'application/vnd.google-apps.folder' },
						]),
						stderr: '',
					}
				}
				return { stdout: JSON.stringify({ id: '-bad-created', name: 'rel' }), stderr: '' }
			},
		})
		await expect(badIdClient.mkdir('rel')).rejects.toThrow(
			/Invalid remote Drive folder identifier/i,
		)
		await expect(badIdClient.upload(payloadFile, 'fld-ok', 'small.txt')).rejects.toThrow(
			/Invalid remote Drive file identifier/i,
		)

		// Rejects whitespace, leading-hyphen with spaces, untrimmed names, and directory localPath
		for (const badFolder of ['   ', ' -flag', 'foo/   /bar', ' leading']) {
			await expect(noSizeClient.mkdir(badFolder)).rejects.toThrow(/Invalid remote Drive folder/i)
		}
		for (const badName of ['   ', ' -flag', 'manifest.json ', ' leading.txt']) {
			await expect(noSizeClient.upload(payloadFile, 'fld-ok', badName)).rejects.toThrow(
				/Invalid remote upload file name/i,
			)
		}
		const subDir = join(scratch.path, 'folder-not-file')
		mkdirSync(subDir, { recursive: true })
		await expect(noSizeClient.upload(subDir, 'fld-ok', 'folder.txt')).rejects.toThrow(
			/missing or non-file/i,
		)

		const emptyBytesClient = new GDriveClient({
			async runner() {
				return {
					stdout: JSON.stringify({ id: 'fil-empty-bytes', name: 'small.txt', bytes: '', size: '' }),
					stderr: '',
				}
			},
		})
		const emptyBytesUpload = await emptyBytesClient.upload(payloadFile, 'fld-ok', 'small.txt')
		expect(emptyBytesUpload.bytes).toBe(5)

		const linkPath = join(scratch.path, 'sym-upload')
		const linkTarget = process.platform === 'win32' ? subDir : payloadFile
		const linkType = process.platform === 'win32' ? 'junction' : 'file'
		symlinkSync(linkTarget, linkPath, linkType)
		await expect(noSizeClient.upload(linkPath, 'fld-ok', 'sym.txt')).rejects.toThrow(
			/Refusing to upload symlinked file/i,
		)

		const missingMimeClient = new GDriveClient({
			async runner(_command, args) {
				if (args[1] === 'ls') {
					return {
						stdout: JSON.stringify([{ id: 'fld-1', name: 'release-a' }]),
						stderr: '',
					}
				}
				return { stdout: '{}', stderr: '' }
			},
		})
		await expect(missingMimeClient.mkdir('release-a')).rejects.toThrow(/missing mimeType/i)

		// Stage 3 R13 regressions: ancestor symlink refusal, malformed upload/rename responses, unsafe Drive IDs
		const realSub = join(scratch.path, 'real-sub')
		mkdirSync(realSub, { recursive: true })
		const innerFile = join(realSub, 'leaf.txt')
		writeFileSync(innerFile, 'leaf', 'utf8')
		const symParent = join(scratch.path, 'sym-parent')
		symlinkSync(realSub, symParent, process.platform === 'win32' ? 'junction' : 'dir')
		await expect(
			noSizeClient.upload(join(symParent, 'leaf.txt'), 'fld-ok', 'leaf.txt'),
		).rejects.toThrow(/Refusing to upload symlinked file/i)

		for (const badPayload of [
			{ id: 'fil-bad-bytes', name: 'small.txt', bytes: 'NaN' },
			{ id: 'fil-neg-bytes', name: 'small.txt', size: -5 },
			{ id: 'fil-bad-name', name: '   ', size: 5 },
		]) {
			const badRespClient = new GDriveClient({
				async runner() {
					return { stdout: JSON.stringify(badPayload), stderr: '' }
				},
			})
			await expect(badRespClient.upload(payloadFile, 'fld-ok', 'small.txt')).rejects.toThrow(
				/Unexpected gdrive upload response/i,
			)
		}

		const badRenameClient = new GDriveClient({
			async runner(_cmd, args) {
				if (args[1] === 'upload') {
					return { stdout: JSON.stringify({ id: 'fil-1', name: 'other.txt', size: 5 }), stderr: '' }
				}
				return { stdout: JSON.stringify({ id: 'fil-wrong', name: 'small.txt' }), stderr: '' }
			},
		})
		await expect(badRenameClient.upload(payloadFile, 'fld-ok', 'small.txt')).rejects.toThrow(
			/Unexpected gdrive rename response/i,
		)

		for (const unsafeId of ['..', 'fld/sub', 'fld sub', 'fld..sub']) {
			await expect(noSizeClient.list(unsafeId)).rejects.toThrow(
				/Invalid remote Drive folder identifier/i,
			)
			await expect(noSizeClient.read(unsafeId)).rejects.toThrow(
				/Invalid remote Drive file identifier/i,
			)
		}
	})

	it('refuses Drive shortcuts, non-folder targets, control characters, colon names, and missing upload response names', async () => {
		const tmp = createScratch({ prefix: 'foundry-gd-r14-' })
		disposers.push(() => tmp.destroy())

		const payloadFile = join(tmp.path, 'payload.txt')
		writeFileSync(payloadFile, 'hello', 'utf8')

		const shortcutClient = new GDriveClient({
			async runner(_cmd, args) {
				if (args[1] === 'ls') {
					return {
						stdout: JSON.stringify([
							{
								id: 'sh-1',
								name: 'sub',
								mimeType: 'application/vnd.google-apps.shortcut',
								type: 'shortcut',
							},
						]),
						stderr: '',
					}
				}
				return { stdout: '{}', stderr: '' }
			},
		})
		await expect(shortcutClient.list('fld-ok')).rejects.toThrow(/Drive CLI listing entry/i)
		await expect(shortcutClient.mkdir('sub')).rejects.toThrow(
			/Refused remote Drive shortcut entry/i,
		)

		const docFolderClient = new GDriveClient({
			async runner(_cmd, args) {
				if (args[1] === 'ls') {
					return {
						stdout: JSON.stringify([
							{
								id: 'doc-1',
								name: 'sub',
								mimeType: 'application/vnd.google-apps.document',
								size: 10,
							},
						]),
						stderr: '',
					}
				}
				return { stdout: JSON.stringify({ id: 'fld-new' }), stderr: '' }
			},
		})
		await expect(docFolderClient.mkdir('sub')).rejects.toThrow(
			/Refused non-folder Google Workspace entry/i,
		)
		await expect(docFolderClient.mkdir(`foundry/bad${String.fromCharCode(7)}dir`)).rejects.toThrow(
			/Invalid remote Drive folder path/i,
		)
		await expect(docFolderClient.mkdir('foundry/bad\ndir')).rejects.toThrow(
			/Invalid remote Drive folder path/i,
		)
		await expect(
			docFolderClient.mkdir(`foundry/bad${String.fromCharCode(127)}dir`),
		).rejects.toThrow(/Invalid remote Drive folder path/i)

		const missingNameUploadClient = new GDriveClient({
			async runner() {
				return { stdout: JSON.stringify({ id: 'fil-1', size: 5 }), stderr: '' }
			},
		})
		await expect(
			missingNameUploadClient.upload(payloadFile, 'fld-ok', 'small.txt'),
		).rejects.toThrow(/Unexpected gdrive upload response/i)
		await expect(
			missingNameUploadClient.upload(payloadFile, 'fld-ok', 'bad:name.txt'),
		).rejects.toThrow(/Invalid remote upload file name/i)
		await expect(
			missingNameUploadClient.upload(payloadFile, 'fld-ok', `bad${String.fromCharCode(7)}.txt`),
		).rejects.toThrow(/Invalid remote upload file name/i)

		// Stage 3 R17 regressions: C1 Unicode control characters (0x85, 0x9b) refused across all Drive API surfaces
		for (const c1Char of [String.fromCharCode(0x85), String.fromCharCode(0x9b)]) {
			await expect(docFolderClient.mkdir(`foundry/bad${c1Char}dir`)).rejects.toThrow(
				/Invalid remote Drive folder path/i,
			)
			await expect(
				missingNameUploadClient.upload(payloadFile, 'fld-ok', `bad${c1Char}.txt`),
			).rejects.toThrow(/Invalid remote upload file name/i)
			await expect(
				missingNameUploadClient.upload(`${payloadFile}${c1Char}`, 'fld-ok', 'ok.txt'),
			).rejects.toThrow(/Invalid local upload file path/i)
			await expect(missingNameUploadClient.list(`id${c1Char}1`)).rejects.toThrow(
				/Invalid remote Drive folder identifier/i,
			)
			await expect(missingNameUploadClient.read(`id${c1Char}1`)).rejects.toThrow(
				/Invalid remote Drive file identifier/i,
			)
			await expect(missingNameUploadClient.digest(`id${c1Char}1`)).rejects.toThrow(
				/Invalid remote Drive file identifier/i,
			)
		}

		const projectStub = createStubGDriveRunner()
		const projectClient = new GDriveClient({
			project: 'orkestrel-data-lake',
			runner: projectStub.runner,
		})
		const scopedFolder = await projectClient.mkdir('OrkestrelData/probe/sovereign')
		await projectClient.upload(payloadFile, scopedFolder, 'manifest.json')
		await projectClient.list(scopedFolder)
		await projectClient.read((await projectClient.list(scopedFolder))[0]?.id ?? '')
		expect(projectStub.invocations.length).toBeGreaterThanOrEqual(4)
		for (const inv of projectStub.invocations) {
			expect(inv.args.slice(-2)).toStrictEqual(['--quota_project_id', 'orkestrel-data-lake'])
		}
		expect(() => new GDriveClient({ project: '-bad-proj' })).toThrow(/project/i)
		expect(() => new GDriveClient({ project: 'UPPER_BAD' })).toThrow(/project/i)
		expect(() => new GDriveClient({ project: 'short' })).toThrow(/project/i)
		expect(() => new GDriveClient({ project: 'bad:proj' })).toThrow(/project/i)
	})
})
