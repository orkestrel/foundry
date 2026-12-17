import type { Digest } from '@orkestrel/infer'
import type {
	DriveClientInterface,
	DriveRemoteEntry,
	ExternalCommandFunction,
	GDriveClientOptions,
} from '../types.js'
import {
	attempt,
	defaultOption,
	isArray,
	isRecord,
	isSafeInteger,
	isString,
	optionalOption,
	optionFaultToError,
	parseJSON,
	resolveOptions,
} from '@orkestrel/contract'
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { FoundryError, parseFoundryValue } from '@src/core'
import { DEFAULT_GDRIVE_BUFFER_LIMIT, DEFAULT_GDRIVE_TIMEOUT } from '../constants.js'
import {
	assertNoSymlinkPath,
	computeFileDigestSync,
	executeExternalCommand,
	requireGDriveEntries,
	resolveContainedReleasePath,
} from '../helpers.js'
import {
	isExternalCommandFunction,
	isGDriveBufferLimit,
	isGDriveProject,
	isGDriveTimeout,
} from '../validators.js'

/** Provides an external `gdrive` CLI transport implementing `DriveClientInterface`. */
export class GDriveClient implements DriveClientInterface {
	readonly #timeout: number
	readonly #limit: number
	readonly #project: string | undefined
	readonly #runner: ExternalCommandFunction

	/** Creates a Google Drive CLI adapter configured with timeout, buffer cap, optional quota project, and runner. */
	constructor(options?: GDriveClientOptions) {
		const resolved = resolveOptions(
			options ?? {},
			{
				timeout: defaultOption(isGDriveTimeout, DEFAULT_GDRIVE_TIMEOUT),
				limit: defaultOption(isGDriveBufferLimit, DEFAULT_GDRIVE_BUFFER_LIMIT),
				project: optionalOption(isGDriveProject),
				runner: defaultOption(isExternalCommandFunction, executeExternalCommand),
			},
			{
				door: 'GDriveClient',
				refuse: (fault) =>
					new FoundryError(optionFaultToError(fault).message, {
						code: 'PUBLISH',
						context: { key: fault.key, reason: fault.reason },
					}),
			},
		)
		this.#timeout = resolved.timeout
		this.#limit = resolved.limit
		this.#project = resolved.project
		this.#runner = resolved.runner
	}

	/** Creates nested Google Drive folders recursively and returns the leaf folder id. */
	async mkdir(path: string): Promise<string> {
		if (
			!isString(path) ||
			path.trim().length === 0 ||
			path.trim() !== path ||
			path.includes('\\') ||
			/\p{Cc}/u.test(path)
		) {
			throw new FoundryError(`Invalid remote Drive folder path "${path}".`, { code: 'PUBLISH' })
		}
		const rawSegments = path.split('/').filter((seg) => seg.length > 0)
		if (
			rawSegments.length === 0 ||
			rawSegments.some(
				(seg) =>
					seg.trim().length === 0 ||
					seg.trim() !== seg ||
					seg === '.' ||
					seg === '..' ||
					seg.startsWith('-') ||
					seg.includes(':') ||
					seg.includes('\\') ||
					/\p{Cc}/u.test(seg),
			)
		) {
			throw new FoundryError(`Invalid remote Drive folder path "${path}".`, { code: 'PUBLISH' })
		}
		return await this.#ensureSegments(rawSegments, 0, undefined)
	}

	/** Uploads one local file into a target Drive folder and renames it when remote name differs. */
	async upload(localPath: string, folderId: string, name: string): Promise<DriveRemoteEntry> {
		const safeFolderId = this.#requireSafeDriveId(folderId, 'folder')
		if (
			!isString(localPath) ||
			localPath.trim().length === 0 ||
			localPath.trim() !== localPath ||
			/\p{Cc}/u.test(localPath)
		) {
			throw new FoundryError(`Invalid local upload file path "${localPath}".`, { code: 'PUBLISH' })
		}
		const full = resolve(localPath)
		const statOutcome = attempt(() => lstatSync(full))
		if (!statOutcome.success) {
			throw new FoundryError(`Cannot upload missing or non-file "${full}".`, { code: 'PUBLISH' })
		}
		if (statOutcome.value.isSymbolicLink()) {
			throw new FoundryError(`Refusing to upload symlinked file "${full}".`, { code: 'PUBLISH' })
		}
		const symOutcome = attempt(() => assertNoSymlinkPath(full))
		if (!symOutcome.success) {
			throw new FoundryError(`Refusing to upload symlinked file "${full}".`, {
				code: 'PUBLISH',
				cause: symOutcome.error,
			})
		}
		if (!statOutcome.value.isFile()) {
			throw new FoundryError(`Cannot upload missing or non-file "${full}".`, { code: 'PUBLISH' })
		}
		if (
			!isString(name) ||
			name.trim().length === 0 ||
			name.trim() !== name ||
			name.startsWith('-') ||
			name.includes('/') ||
			name.includes('\\') ||
			name.includes(':') ||
			/\p{Cc}/u.test(name) ||
			name === '.' ||
			name === '..'
		) {
			throw new FoundryError(`Invalid remote upload file name "${name}".`, { code: 'PUBLISH' })
		}
		const fileSize = statOutcome.value.size
		const uploadTimeout = this.#scaleTimeout(fileSize)
		const args = this.#withGlobalFlags([
			'mutate',
			'upload',
			full,
			'--parent',
			safeFolderId,
			'--json',
		])
		const res = await this.#runner('gdrive', args, {
			timeout: uploadTimeout,
			limit: this.#limit,
		})
		const uploaded = this.#parseUploadResponse(res.stdout, full, fileSize)
		if (uploaded.name !== name) {
			const renameRes = await this.#runner(
				'gdrive',
				this.#withGlobalFlags(['mutate', 'rename', uploaded.id, name, '--json']),
				{
					timeout: this.#timeout,
					limit: this.#limit,
				},
			)
			await this.#verifyRenameResponse(renameRes.stdout, uploaded.id, name, full)
		}
		return Object.freeze({
			id: uploaded.id,
			name,
			bytes: uploaded.bytes,
		})
	}

	/** Lists validated file entries inside `folderId`, failing closed on malformed JSON output. */
	async list(folderId: string): Promise<readonly DriveRemoteEntry[]> {
		const safeFolderId = this.#requireSafeDriveId(folderId, 'folder')
		const res = await this.#runner(
			'gdrive',
			this.#withGlobalFlags(['readonly', 'ls', safeFolderId, '--max', '0', '--json']),
			{
				timeout: this.#timeout,
				limit: this.#limit,
			},
		)
		return Object.freeze(requireGDriveEntries(res.stdout))
	}

	/** Downloads and reads UTF-8 text of remote file `fileId` through a bounded temporary directory. */
	async read(fileId: string, bytes?: number): Promise<string> {
		const safeFileId = this.#requireSafeDriveId(fileId, 'file')
		const timeout = this.#scaleTimeout(bytes)
		const scratchDir = mkdtempSync(resolve(tmpdir(), 'foundry-gdrive-read-'))
		const outPath = resolve(scratchDir, 'payload.txt')
		try {
			await this.#runner(
				'gdrive',
				this.#withGlobalFlags(['readonly', 'download', safeFileId, '--out', outPath]),
				{
					timeout,
					limit: this.#limit,
				},
			)
			if (!existsSync(outPath)) {
				throw new FoundryError(`Drive download did not materialize file for "${safeFileId}".`, {
					code: 'PUBLISH',
				})
			}
			return readFileSync(resolveContainedReleasePath(scratchDir, 'payload.txt'), 'utf8')
		} finally {
			rmSync(scratchDir, { recursive: true, force: true })
		}
	}

	/** Computes the SHA-256 hex digest of remote file `fileId` in bounded memory. */
	async digest(fileId: string, bytes?: number): Promise<Digest> {
		const safeFileId = this.#requireSafeDriveId(fileId, 'file')
		const timeout = this.#scaleTimeout(bytes)
		const scratchDir = mkdtempSync(resolve(tmpdir(), 'foundry-gdrive-digest-'))
		const outPath = resolve(scratchDir, 'payload.bin')
		try {
			await this.#runner(
				'gdrive',
				this.#withGlobalFlags(['readonly', 'download', safeFileId, '--out', outPath]),
				{
					timeout,
					limit: this.#limit,
				},
			)
			if (!existsSync(outPath)) {
				throw new FoundryError(`Drive download did not materialize file for "${safeFileId}".`, {
					code: 'PUBLISH',
				})
			}
			return computeFileDigestSync(resolveContainedReleasePath(scratchDir, 'payload.bin'))
		} finally {
			rmSync(scratchDir, { recursive: true, force: true })
		}
	}

	async #ensureSegments(
		segments: readonly string[],
		index: number,
		parent: string | undefined,
	): Promise<string> {
		const segment = segments[index]
		if (segment === undefined) {
			if (parent === undefined) {
				throw new FoundryError('Drive path must contain at least one folder segment.', {
					code: 'PUBLISH',
				})
			}
			return parent
		}
		const existing = await this.#findFolderId(segment, parent)
		if (existing !== undefined) {
			return await this.#ensureSegments(segments, index + 1, existing)
		}
		const args = this.#withGlobalFlags([
			'mutate',
			'mkdir',
			segment,
			...(parent === undefined ? [] : ['--parent', parent]),
			'--json',
		])
		const res = await this.#runner('gdrive', args, {
			timeout: this.#timeout,
			limit: this.#limit,
		})
		const id = this.#parseCreatedFolderId(res.stdout, segment)
		return await this.#ensureSegments(segments, index + 1, id)
	}

	#parseCreatedFolderId(stdout: string, segment: string): string {
		const trimmed = stdout.trim()
		const jsonValue = parseJSON(trimmed)
		if (jsonValue !== undefined) {
			if (
				!isRecord(jsonValue) ||
				!isString(jsonValue['id']) ||
				jsonValue['id'].trim().length === 0
			) {
				throw new FoundryError(`Failed to parse created Drive folder id for "${segment}".`, {
					code: 'PUBLISH',
				})
			}
			return this.#requireSafeDriveId(jsonValue['id'], 'folder')
		}
		const match = /^Created folder:\s+(.+)\s+\(ID:\s+([^\s()]+)\)$/u.exec(trimmed)
		if (match === null || match[1] !== segment || match[2] === undefined) {
			throw new FoundryError(`Failed to parse created Drive folder id for "${segment}".`, {
				code: 'PUBLISH',
			})
		}
		return this.#requireSafeDriveId(match[2], 'folder')
	}

	#parseUploadResponse(
		stdout: string,
		full: string,
		fileSize: number,
	): { readonly id: string; readonly name: string; readonly bytes: number } {
		const trimmed = stdout.trim()
		const jsonValue = parseJSON(trimmed)
		if (jsonValue !== undefined) {
			if (
				!isRecord(jsonValue) ||
				!isString(jsonValue['id']) ||
				jsonValue['id'].trim().length === 0
			) {
				throw new FoundryError(`Unexpected gdrive upload response for "${full}".`, {
					code: 'PUBLISH',
				})
			}
			const fileId = this.#requireSafeDriveId(jsonValue['id'], 'file')
			if (!isString(jsonValue['name']) || jsonValue['name'].trim().length === 0) {
				throw new FoundryError(`Unexpected gdrive upload response name for "${full}".`, {
					code: 'PUBLISH',
				})
			}
			const rawBytesCandidate = jsonValue['bytes'] ?? jsonValue['size']
			const parsedBytes =
				rawBytesCandidate === undefined || rawBytesCandidate === null || rawBytesCandidate === ''
					? fileSize
					: isSafeInteger(rawBytesCandidate) && rawBytesCandidate >= 0
						? rawBytesCandidate
						: isString(rawBytesCandidate) && /^\d+$/u.test(rawBytesCandidate)
							? Number.parseInt(rawBytesCandidate, 10)
							: undefined
			if (parsedBytes === undefined || !Number.isSafeInteger(parsedBytes) || parsedBytes < 0) {
				throw new FoundryError(`Unexpected gdrive upload response bytes for "${full}".`, {
					code: 'PUBLISH',
				})
			}
			return { id: fileId, name: jsonValue['name'], bytes: parsedBytes }
		}
		const match = /^Uploaded:\s+(.+)\s+\(ID:\s+([^\s()]+)\)$/u.exec(trimmed)
		if (match === null || match[1] === undefined || match[2] === undefined) {
			throw new FoundryError(`Unexpected gdrive upload response for "${full}".`, {
				code: 'PUBLISH',
			})
		}
		const uploadedName = match[1].trim()
		if (uploadedName.length === 0) {
			throw new FoundryError(`Unexpected gdrive upload response name for "${full}".`, {
				code: 'PUBLISH',
			})
		}
		return {
			id: this.#requireSafeDriveId(match[2], 'file'),
			name: uploadedName,
			bytes: fileSize,
		}
	}

	async #verifyRenameResponse(
		stdout: string,
		fileId: string,
		name: string,
		full: string,
	): Promise<void> {
		const trimmed = stdout.trim()
		const jsonValue = parseJSON(trimmed)
		if (jsonValue !== undefined) {
			if (!isRecord(jsonValue) || jsonValue['id'] !== fileId || jsonValue['name'] !== name) {
				throw new FoundryError(`Unexpected gdrive rename response for "${full}".`, {
					code: 'PUBLISH',
				})
			}
			return
		}
		const match = /^Renamed to:\s+(.+)$/u.exec(trimmed)
		if (match === null || match[1] !== name) {
			throw new FoundryError(`Unexpected gdrive rename response for "${full}".`, {
				code: 'PUBLISH',
			})
		}
		const infoRes = await this.#runner(
			'gdrive',
			this.#withGlobalFlags(['readonly', 'info', fileId, '--json']),
			{
				timeout: this.#timeout,
				limit: this.#limit,
			},
		)
		const infoParsed = parseFoundryValue(infoRes.stdout, isRecord)
		if (infoParsed === undefined || infoParsed['id'] !== fileId || infoParsed['name'] !== name) {
			throw new FoundryError(`Unexpected gdrive rename response for "${full}".`, {
				code: 'PUBLISH',
			})
		}
	}

	#requireSafeDriveId(id: unknown, label: string): string {
		if (
			!isString(id) ||
			id.trim().length === 0 ||
			id.trim() !== id ||
			id.startsWith('-') ||
			id === '.' ||
			id === '..' ||
			id.includes('..') ||
			/[\s/\\:]/u.test(id) ||
			/\p{Cc}/u.test(id)
		) {
			throw new FoundryError(`Invalid remote Drive ${label} identifier.`, { code: 'PUBLISH' })
		}
		return id
	}

	#scaleTimeout(bytes?: number): number {
		if (bytes === undefined || bytes <= 0) return this.#timeout
		return Math.max(this.#timeout, Math.min(86_400_000, Math.ceil(bytes / (256 * 1024)) * 1000))
	}

	async #findFolderId(name: string, parent: string | undefined): Promise<string | undefined> {
		const safeParent = parent === undefined ? undefined : this.#requireSafeDriveId(parent, 'folder')
		const args = this.#withGlobalFlags([
			'readonly',
			'ls',
			...(safeParent === undefined ? [] : [safeParent]),
			'--max',
			'0',
			'--json',
		])
		const res = await this.#runner('gdrive', args, {
			timeout: this.#timeout,
			limit: this.#limit,
		})
		const trimmed = res.stdout.trim()
		if (trimmed.length === 0) {
			throw new FoundryError('Drive CLI returned empty folder lookup output.', { code: 'PUBLISH' })
		}
		const parsed =
			trimmed === 'null'
				? null
				: parseFoundryValue(
						trimmed,
						(candidate): candidate is unknown => isArray(candidate) || isRecord(candidate),
					)
		const items =
			parsed === null
				? []
				: isArray(parsed)
					? parsed
					: isRecord(parsed) && isArray(parsed['files'])
						? parsed['files']
						: undefined
		if (items === undefined) {
			throw new FoundryError('Drive CLI returned malformed folder lookup JSON.', {
				code: 'PUBLISH',
			})
		}
		const matches: string[] = []
		for (const entry of items) {
			if (!isRecord(entry)) {
				throw new FoundryError('Drive CLI returned malformed folder entry JSON.', {
					code: 'PUBLISH',
				})
			}
			if (entry['name'] !== name) continue
			if (!isString(entry['mimeType'])) {
				throw new FoundryError(
					`Malformed remote Drive entry "${name}" missing mimeType in folder lookup.`,
					{ code: 'PUBLISH' },
				)
			}
			if (
				entry['mimeType'] === 'application/vnd.google-apps.shortcut' ||
				entry['type'] === 'shortcut'
			) {
				throw new FoundryError(`Refused remote Drive shortcut entry "${name}" in folder lookup.`, {
					code: 'PUBLISH',
				})
			}
			if (entry['mimeType'] === 'application/vnd.google-apps.folder') {
				if (!isString(entry['id']) || entry['id'].trim().length === 0) {
					throw new FoundryError(`Malformed remote Drive folder "${name}" missing id.`, {
						code: 'PUBLISH',
					})
				}
				matches.push(this.#requireSafeDriveId(entry['id'], 'folder'))
			} else if (entry['mimeType'].startsWith('application/vnd.google-apps.')) {
				throw new FoundryError(
					`Refused non-folder Google Workspace entry "${name}" (${entry['mimeType']}) in folder lookup.`,
					{ code: 'PUBLISH' },
				)
			}
		}
		if (matches.length > 1) {
			throw new FoundryError(
				`Ambiguous remote Drive folder "${name}": found ${String(matches.length)} matching folders.`,
				{ code: 'PUBLISH', context: { name, count: matches.length } },
			)
		}
		return matches[0]
	}

	#withGlobalFlags(args: readonly string[]): readonly string[] {
		return this.#project === undefined
			? args
			: Object.freeze([...args, '--quota_project_id', this.#project])
	}
}
