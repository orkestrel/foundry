import type { Digest } from '@orkestrel/infer'
import type { DriveRemoteEntry } from '@src/server'
import type { LocalDriveClientInterface, LocalDriveUpload } from './types.js'
import { attempt, isString } from '@orkestrel/contract'
import {
	cpSync,
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	realpathSync,
	statSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { FoundryError } from '@src/core'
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
		if (!isString(rootDir) || rootDir.trim().length === 0 || rootDir.includes('\0')) {
			throw new FoundryError(`Invalid local Drive mirror root path "${rootDir}".`, {
				code: 'PUBLISH',
			})
		}
		this.#base = resolve(rootDir)
		this.#assertNoSymlinkAncestors(this.#base)
		const baseStat = attempt(() => lstatSync(this.#base))
		if (baseStat.success && !baseStat.value.isDirectory()) {
			throw new FoundryError(`Invalid local Drive mirror root path "${this.#base}".`, {
				code: 'PUBLISH',
			})
		}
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
		if (
			!isString(folderPath) ||
			folderPath.trim().length === 0 ||
			folderPath.trim() !== folderPath ||
			folderPath.includes('\\') ||
			folderPath.includes('\0')
		) {
			throw new FoundryError(`Invalid local Drive mirror folder path "${folderPath}".`, {
				code: 'PUBLISH',
			})
		}
		const cleanSegments = folderPath.split('/').filter((seg) => seg.length > 0)
		const relPath = cleanSegments.join('/')
		if (
			cleanSegments.length === 0 ||
			cleanSegments.some(
				(seg) =>
					seg.trim().length === 0 ||
					seg.trim() !== seg ||
					seg.startsWith('-') ||
					seg === '.' ||
					seg === '..' ||
					seg.includes(':') ||
					seg.includes('\0'),
			)
		) {
			throw new FoundryError(`Invalid local Drive mirror folder path "${folderPath}".`, {
				code: 'PUBLISH',
			})
		}
		const targetDir = resolveContainedReleasePath(this.#base, relPath)
		this.#assertNoSymlinkAncestors(targetDir, this.#base)
		mkdirSync(targetDir, { recursive: true })
		this.#folders.set(folderPath, relPath)
		return relPath
	}

	/** Copies one local artifact into the mirrored folder and records upload order. */
	async upload(localPath: string, folderId: string, name: string): Promise<DriveRemoteEntry> {
		if (
			!isString(localPath) ||
			localPath.trim().length === 0 ||
			localPath.trim() !== localPath ||
			localPath.includes('\0')
		) {
			throw new FoundryError(`Invalid local upload file path "${localPath}".`, { code: 'PUBLISH' })
		}
		const resolvedLocal = resolve(localPath)
		const localStat = attempt(() => lstatSync(resolvedLocal))
		if (!localStat.success) {
			throw new FoundryError(`Cannot upload missing or non-file "${resolvedLocal}".`, {
				code: 'PUBLISH',
			})
		}
		if (localStat.value.isSymbolicLink()) {
			throw new FoundryError(`Refused symlinked upload file "${resolvedLocal}".`, {
				code: 'PUBLISH',
			})
		}
		this.#assertNoSymlinkAncestors(resolvedLocal)
		if (!localStat.value.isFile()) {
			throw new FoundryError(`Cannot upload missing or non-file "${resolvedLocal}".`, {
				code: 'PUBLISH',
			})
		}
		if (
			!isString(name) ||
			name.trim().length === 0 ||
			name.trim() !== name ||
			name.startsWith('-') ||
			name.includes('/') ||
			name.includes('\\') ||
			name.includes(':') ||
			name.includes('\0') ||
			name === '.' ||
			name === '..'
		) {
			throw new FoundryError(`Invalid upload artifact name "${name}".`, { code: 'PUBLISH' })
		}
		const targetDir = resolveContainedReleasePath(this.#base, folderId)
		this.#assertNoSymlinkAncestors(targetDir, this.#base)
		mkdirSync(targetDir, { recursive: true })
		const targetFile = resolveContainedReleasePath(targetDir, name)
		this.#assertNoSymlinkAncestors(targetFile, this.#base)
		cpSync(resolvedLocal, targetFile, { force: true, dereference: false })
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
		this.#assertNoSymlinkAncestors(targetDir, this.#base)
		if (!existsSync(targetDir)) return Object.freeze([])
		if (!lstatSync(targetDir).isDirectory()) {
			throw new FoundryError(`Mirrored Drive folder "${folderId}" is not a directory.`, {
				code: 'PUBLISH',
			})
		}
		const dirEntries = readdirSync(targetDir, { withFileTypes: true })
		for (const entry of dirEntries) {
			const entryStat = attempt(() => lstatSync(join(targetDir, entry.name)))
			if (
				entry.isSymbolicLink() ||
				(entryStat.success && entryStat.value.isSymbolicLink()) ||
				(!entry.isFile() && !entry.isDirectory())
			) {
				throw new FoundryError(
					`Refusing symlinked or non-file entry "${entry.name}" in mirrored Drive folder "${folderId}".`,
					{ code: 'PUBLISH' },
				)
			}
		}
		const entries = dirEntries
			.filter((entry) => entry.isFile())
			.toSorted((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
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
		return readFileSync(this.#resolveMirroredFile(fileId, 'read'), 'utf8')
	}

	/** Computes the SHA-256 hex digest of one mirrored artifact by relative identifier. */
	async digest(fileId: string, _bytes?: number): Promise<Digest> {
		return computeFileDigestSync(this.#resolveMirroredFile(fileId, 'digest'))
	}

	#resolveMirroredFile(fileId: string, action: string): string {
		const targetFile = resolveContainedReleasePath(this.#base, fileId)
		this.#assertNoSymlinkAncestors(targetFile, this.#base)
		const targetStat = attempt(() => lstatSync(targetFile))
		if (!targetStat.success) {
			throw new FoundryError(`Missing mirrored Drive file "${fileId}".`, { code: 'PUBLISH' })
		}
		if (!targetStat.value.isFile()) {
			throw new FoundryError(`Cannot ${action} non-file mirrored Drive entry "${fileId}".`, {
				code: 'PUBLISH',
			})
		}
		return targetFile
	}

	#assertNoSymlinkAncestors(targetPath: string, rootBoundary?: string): void {
		const resolvedTarget = resolve(targetPath)
		const boundary = rootBoundary === undefined ? undefined : resolve(rootBoundary)
		if (boundary !== undefined) {
			const boundaryStat = attempt(() => lstatSync(boundary))
			if (boundaryStat.success && boundaryStat.value.isSymbolicLink()) {
				throw new FoundryError(`Refused symlinked upload or mirrored path "${targetPath}".`, {
					code: 'PUBLISH',
				})
			}
		}
		const tmpResolved = resolve(tmpdir())
		const tmpRealOutcome = attempt(() => realpathSync(tmpResolved))
		const tmpRoots = [tmpResolved, ...(tmpRealOutcome.success ? [tmpRealOutcome.value] : [])]
		const insideTmpRoot =
			boundary !== undefined
				? boundary
				: tmpRoots.find(
						(root) => resolvedTarget === root || resolvedTarget.startsWith(`${root}${sep}`),
					)
		for (
			let current = resolvedTarget, prev = '';
			current !== prev;
			prev = current, current = dirname(current)
		) {
			if (insideTmpRoot !== undefined && current === insideTmpRoot) break
			const stat = attempt(() => lstatSync(current))
			if (stat.success && stat.value.isSymbolicLink()) {
				throw new FoundryError(`Refused symlinked upload or mirrored path "${targetPath}".`, {
					code: 'PUBLISH',
				})
			}
		}
	}
}
