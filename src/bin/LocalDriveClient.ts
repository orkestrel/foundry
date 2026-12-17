import type { Digest } from '@orkestrel/infer'
import type { DriveRemoteEntry } from '@src/server'
import type { LocalDriveClientInterface, LocalDriveUpload } from './types.js'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { FoundryError, isFoundryNonEmptyText } from '@src/core'
import { computeFileDigestSync, resolveContainedReleasePath } from '@src/server'

/**
 * Mirrors Google Drive folder creation, artifact upload, listing, reading, and hashing onto a local directory.
 *
 * @example
 * ```ts
 * import { LocalDriveClient } from './LocalDriveClient.js'
 *
 * const client = new LocalDriveClient('/tmp/drive-mirror')
 * ```
 */
export class LocalDriveClient implements LocalDriveClientInterface {
	readonly #base: string
	readonly #folders = new Map<string, string>()
	#uploads: readonly LocalDriveUpload[] = Object.freeze([])

	/** Initializes a contained local filesystem Drive mirror rooted at `rootDir`. */
	constructor(rootDir: string) {
		if (!isFoundryNonEmptyText(rootDir)) {
			throw new FoundryError(`Invalid local Drive mirror root path "${rootDir}".`, {
				code: 'PUBLISH',
			})
		}
		this.#base = resolve(rootDir)
		mkdirSync(this.#base, { recursive: true })
	}

	/** Returns an immutable snapshot of artifact uploads in exact transfer order. */
	get uploads(): readonly LocalDriveUpload[] {
		return Object.freeze([...this.#uploads])
	}

	/** Returns an immutable map of requested folder paths to relative mirror directories. */
	get folders(): ReadonlyMap<string, string> {
		return new Map(this.#folders)
	}

	/** Creates or resolves a folder directory relative to the local mirror root. */
	async mkdir(folderPath: string): Promise<string> {
		if (!isFoundryNonEmptyText(folderPath) || folderPath.includes('\\')) {
			throw new FoundryError(`Invalid local Drive mirror folder path "${folderPath}".`, {
				code: 'PUBLISH',
			})
		}
		const cleanSegments = folderPath.split('/').filter((seg) => seg.length > 0)
		const relPath = cleanSegments.join('/')
		if (
			cleanSegments.length === 0 ||
			cleanSegments.some((seg) => seg === '.' || seg === '..' || seg.includes(':'))
		) {
			throw new FoundryError(`Invalid local Drive mirror folder path "${folderPath}".`, {
				code: 'PUBLISH',
			})
		}
		const targetDir = resolveContainedReleasePath(this.#base, relPath)
		mkdirSync(targetDir, { recursive: true })
		this.#folders.set(folderPath, relPath)
		return relPath
	}

	/** Copies one local artifact into the mirrored folder and records upload order. */
	async upload(localPath: string, folderId: string, name: string): Promise<DriveRemoteEntry> {
		if (
			!isFoundryNonEmptyText(name) ||
			name.includes('/') ||
			name.includes('\\') ||
			name === '.' ||
			name === '..' ||
			name.includes(':')
		) {
			throw new FoundryError(`Invalid upload artifact name "${name}".`, { code: 'PUBLISH' })
		}
		const targetDir = resolveContainedReleasePath(this.#base, folderId)
		mkdirSync(targetDir, { recursive: true })
		const targetFile = resolveContainedReleasePath(targetDir, name)
		cpSync(resolve(localPath), targetFile, { force: true })
		const bytes = statSync(targetFile).size
		const id = `${folderId}/${name}`
		this.#uploads = Object.freeze([
			...this.#uploads,
			Object.freeze({ folder: folderId, name, bytes }),
		])
		return Object.freeze({ id, name, bytes })
	}

	/** Lists files stored inside one mirrored folder sorted by filename. */
	async list(folderId: string): Promise<readonly DriveRemoteEntry[]> {
		const targetDir = resolveContainedReleasePath(this.#base, folderId)
		if (!existsSync(targetDir)) return Object.freeze([])
		const entries = readdirSync(targetDir, { withFileTypes: true })
			.filter((entry) => entry.isFile())
			.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
			.map((entry) => {
				const bytes = statSync(join(targetDir, entry.name)).size
				return Object.freeze({
					id: `${folderId}/${entry.name}`,
					name: entry.name,
					bytes,
				})
			})
		return Object.freeze(entries)
	}

	/** Reads UTF-8 text content of one mirrored artifact by relative identifier. */
	async read(fileId: string, _bytes?: number): Promise<string> {
		const targetFile = resolveContainedReleasePath(this.#base, fileId)
		if (!existsSync(targetFile)) {
			throw new FoundryError(`Missing mirrored Drive file "${fileId}".`, { code: 'PUBLISH' })
		}
		return readFileSync(targetFile, 'utf8')
	}

	/** Computes the SHA-256 hex digest of one mirrored artifact by relative identifier. */
	async digest(fileId: string, _bytes?: number): Promise<Digest> {
		const targetFile = resolveContainedReleasePath(this.#base, fileId)
		if (!existsSync(targetFile)) {
			throw new FoundryError(`Missing mirrored Drive file "${fileId}".`, { code: 'PUBLISH' })
		}
		return computeFileDigestSync(targetFile)
	}
}
