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
		expect(lsCalls[0]?.args[2]).toBe('root')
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

	it('parses real plain-text gdrive mutate responses and fails closed on invalid or mismatched plain text', async () => {
		const tmp = createScratch({ prefix: 'foundry-gd-text-' })
		disposers.push(() => tmp.destroy())

		const sameNameFile = join(tmp.path, 'manifest.json')
		writeFileSync(sameNameFile, '{"ok":true}\n', 'utf8')
		const renamedSrcFile = join(tmp.path, 'local-staged.json')
		writeFileSync(renamedSrcFile, '{"renamed":true}\n', 'utf8')

		const calls: Array<readonly string[]> = []
		const plainTextClient = new GDriveClient({
			project: 'orkestrel-data-lake',
			async runner(_command, args) {
				calls.push(args)
				if (args[0] === 'readonly' && args[1] === 'ls') {
					return { stdout: '[]\n', stderr: '' }
				}
				if (args[0] === 'mutate' && args[1] === 'mkdir') {
					const name = args[2] ?? 'unknown'
					return { stdout: `Created folder: ${name} (ID: fld_${name}_123)\n`, stderr: '' }
				}
				if (args[0] === 'mutate' && args[1] === 'upload') {
					const localArg = args[2] ?? ''
					const baseName = localArg.endsWith('manifest.json')
						? 'manifest.json'
						: 'local-staged.json'
					const uploadedId = baseName === 'manifest.json' ? 'fil_same_123' : 'fil_renamed_456'
					return { stdout: `Uploaded: ${baseName} (ID: ${uploadedId})\n`, stderr: '' }
				}
				if (args[0] === 'mutate' && args[1] === 'rename') {
					const targetName = args[3] ?? ''
					return { stdout: `Renamed to: ${targetName}\n`, stderr: '' }
				}
				if (args[0] === 'readonly' && args[1] === 'info') {
					const fileId = args[2] ?? ''
					return {
						stdout: JSON.stringify({ id: fileId, name: 'final-manifest.json', size: '17' }),
						stderr: '',
					}
				}
				return { stdout: '', stderr: '' }
			},
		})

		const createdFolder = await plainTextClient.mkdir('OrkestrelData/probe/sovereign')
		expect(createdFolder).toBe('fld_sovereign_123')

		const sameUpload = await plainTextClient.upload(sameNameFile, createdFolder, 'manifest.json')
		expect(sameUpload).toStrictEqual({
			id: 'fil_same_123',
			name: 'manifest.json',
			bytes: 12,
		})
		expect(calls.some((inv) => inv[0] === 'readonly' && inv[1] === 'info')).toBe(false)

		const renamedUpload = await plainTextClient.upload(
			renamedSrcFile,
			createdFolder,
			'final-manifest.json',
		)
		expect(renamedUpload).toStrictEqual({
			id: 'fil_renamed_456',
			name: 'final-manifest.json',
			bytes: 17,
		})
		expect(
			calls.some(
				(inv) =>
					inv[0] === 'readonly' &&
					inv[1] === 'info' &&
					inv[2] === 'fil_renamed_456' &&
					inv.slice(-2).join(' ') === '--quota_project_id orkestrel-data-lake',
			),
		).toBe(true)

		// Fail closed on wrong created folder name, unsafe ID in plain text, bad upload text, or mismatched info after rename
		const wrongFolderClient = new GDriveClient({
			async runner(_cmd, args) {
				if (args[1] === 'ls') return { stdout: '[]', stderr: '' }
				return { stdout: 'Created folder: wrong-name (ID: fld_ok_123)\n', stderr: '' }
			},
		})
		await expect(wrongFolderClient.mkdir('expected-name')).rejects.toThrow(
			/Failed to parse created Drive folder id/i,
		)

		const unsafePlainIdClient = new GDriveClient({
			async runner(_cmd, args) {
				if (args[1] === 'ls') return { stdout: '[]', stderr: '' }
				if (args[1] === 'mkdir') {
					return { stdout: 'Created folder: rel (ID: -bad-folder)\n', stderr: '' }
				}
				return { stdout: 'Uploaded: local.txt (ID: -bad-file)\n', stderr: '' }
			},
		})
		await expect(unsafePlainIdClient.mkdir('rel')).rejects.toThrow(
			/Invalid remote Drive folder identifier/i,
		)
		await expect(
			unsafePlainIdClient.upload(sameNameFile, 'fld-ok', 'manifest.json'),
		).rejects.toThrow(/Invalid remote Drive file identifier/i)

		const badUploadTextClient = new GDriveClient({
			async runner() {
				return { stdout: 'Upload failed softly\n', stderr: '' }
			},
		})
		await expect(
			badUploadTextClient.upload(sameNameFile, 'fld-ok', 'manifest.json'),
		).rejects.toThrow(/Unexpected gdrive upload response/i)

		const mismatchedRenameInfoClient = new GDriveClient({
			async runner(_cmd, args) {
				if (args[1] === 'upload') {
					return { stdout: 'Uploaded: local-staged.json (ID: fil_999)\n', stderr: '' }
				}
				if (args[1] === 'rename') {
					return { stdout: 'Renamed to: final.json\n', stderr: '' }
				}
				return {
					stdout: JSON.stringify({ id: 'fil_999', name: 'wrong-remote-name.json' }),
					stderr: '',
				}
			},
		})
		await expect(
			mismatchedRenameInfoClient.upload(renamedSrcFile, 'fld-ok', 'final.json'),
		).rejects.toThrow(/Unexpected gdrive rename response/i)
	})

	it('retries transient rate-limit and server errors safely without duplicating folders or uploads', async () => {
		const tmp = createScratch({ prefix: 'foundry-gd-retry-' })
		disposers.push(() => tmp.destroy())

		expect(() => new GDriveClient({ retries: -1 })).toThrow(/retries/i)
		expect(() => new GDriveClient({ retries: 11 })).toThrow(/retries/i)
		expect(() => new GDriveClient({ delay: -1 })).toThrow(/delay/i)
		expect(() => new GDriveClient({ delay: 60_001 })).toThrow(/delay/i)

		const payloadFile = join(tmp.path, 'shard.jsonl.zst')
		writeFileSync(payloadFile, 'hello-world', 'utf8')

		// 1. list, read, and digest recover cleanly from 403 RATE_LIMIT_EXCEEDED, 429, and 503
		const readOps = { list: 0, dl: 0 }
		const readRetryClient = new GDriveClient({
			retries: 3,
			delay: 0,
			async runner(_command, args) {
				if (args[0] === 'readonly' && args[1] === 'ls') {
					readOps.list += 1
					if (readOps.list === 1) throw new Error('403 RATE_LIMIT_EXCEEDED on Drive API')
					return { stdout: JSON.stringify([{ id: 'f1', name: 'a.txt', size: '5' }]), stderr: '' }
				}
				if (args[0] === 'readonly' && args[1] === 'download') {
					readOps.dl += 1
					if (readOps.dl === 1) throw new Error('429 Too Many Requests')
					if (readOps.dl === 3) throw new Error('503 Backend Error')
					const outIdx = args.indexOf('--out')
					writeFileSync(args[outIdx + 1] ?? '', 'hello', 'utf8')
					return { stdout: '', stderr: '' }
				}
				return { stdout: '', stderr: '' }
			},
		})
		const listed = await readRetryClient.list('fld-1')
		expect(listed).toStrictEqual([{ id: 'f1', name: 'a.txt', bytes: 5 }])
		expect(readOps.list).toBe(2)
		expect(await readRetryClient.read('f1', 5)).toBe('hello')
		expect(await readRetryClient.digest('f1', 5)).toHaveLength(64)
		expect(readOps.dl).toBe(4)

		// 2. mkdir discovers an already-created folder after transient 503 without duplicating
		const mkdirState = { ls: 0, mkdir: 0 }
		const mkdirRetryClient = new GDriveClient({
			retries: 3,
			delay: 0,
			async runner(_command, args) {
				if (args[0] === 'readonly' && args[1] === 'ls') {
					mkdirState.ls += 1
					if (mkdirState.ls === 1) return { stdout: '[]', stderr: '' }
					return {
						stdout: JSON.stringify([
							{
								id: 'fld-created',
								name: 'foundry',
								mimeType: 'application/vnd.google-apps.folder',
							},
						]),
						stderr: '',
					}
				}
				mkdirState.mkdir += 1
				throw new Error('503 Service Unavailable')
			},
		})
		expect(await mkdirRetryClient.mkdir('foundry')).toBe('fld-created')
		expect(mkdirState.mkdir).toBe(1)
		expect(mkdirState.ls).toBe(2)

		// 3. upload retries on 403 rateLimitExceeded when missing, reuses when landed, and refuses size mismatch
		const uploadMissing = { upload: 0, ls: 0 }
		const uploadMissingClient = new GDriveClient({
			retries: 3,
			delay: 0,
			async runner(_command, args) {
				if (args[0] === 'readonly' && args[1] === 'ls') {
					uploadMissing.ls += 1
					return { stdout: '[]', stderr: '' }
				}
				uploadMissing.upload += 1
				if (uploadMissing.upload === 1) throw new Error('403 rateLimitExceeded')
				return {
					stdout: JSON.stringify({ id: 'fil-ok', name: 'shard.jsonl.zst', size: 11 }),
					stderr: '',
				}
			},
		})
		expect(await uploadMissingClient.upload(payloadFile, 'fld-1', 'shard.jsonl.zst')).toStrictEqual(
			{ id: 'fil-ok', name: 'shard.jsonl.zst', bytes: 11 },
		)
		expect(uploadMissing.upload).toBe(2)
		expect(uploadMissing.ls).toBe(1)

		const uploadLanded = { upload: 0, ls: 0 }
		const uploadLandedClient = new GDriveClient({
			retries: 3,
			delay: 0,
			async runner(_command, args) {
				if (args[0] === 'readonly' && args[1] === 'ls') {
					uploadLanded.ls += 1
					return {
						stdout: JSON.stringify([{ id: 'fil-landed', name: 'shard.jsonl.zst', size: '11' }]),
						stderr: '',
					}
				}
				uploadLanded.upload += 1
				throw new Error('503 Backend Error')
			},
		})
		expect(await uploadLandedClient.upload(payloadFile, 'fld-1', 'shard.jsonl.zst')).toStrictEqual({
			id: 'fil-landed',
			name: 'shard.jsonl.zst',
			bytes: 11,
		})
		expect(uploadLanded.upload).toBe(1)

		const uploadMismatchClient = new GDriveClient({
			retries: 3,
			delay: 0,
			async runner(_command, args) {
				if (args[0] === 'readonly' && args[1] === 'ls') {
					return {
						stdout: JSON.stringify([{ id: 'fil-bad', name: 'shard.jsonl.zst', size: '99' }]),
						stderr: '',
					}
				}
				throw new Error('503 Backend Error')
			},
		})
		await expect(
			uploadMismatchClient.upload(payloadFile, 'fld-1', 'shard.jsonl.zst'),
		).rejects.toThrow(/mismatches local artifact/i)

		// 4. Non-transient errors abort immediately on attempt 1
		for (const permanentMsg of [
			'401 Unauthorized',
			'404 Not Found',
			'403 insufficientFilePermissions',
			'no credentials found',
		]) {
			const permCalls = { count: 0 }
			const permClient = new GDriveClient({
				retries: 3,
				delay: 0,
				async runner() {
					permCalls.count += 1
					throw new Error(permanentMsg)
				},
			})
			await expect(permClient.list('fld-1')).rejects.toThrow(permanentMsg)
			expect(permCalls.count).toBe(1)
		}
	})
})
