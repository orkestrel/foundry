import type { Digest } from '@orkestrel/infer'
import type { DriveRemoteEntry } from '@src/server'
import type {
	FoundryCLIInterface,
	FoundryCLIOptions,
	FoundryVerifierInterface,
	FoundryVerifierOptions,
	LocalDriveClientInterface,
	LocalDriveUpload,
} from './types.js'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { FoundryError, isFoundryNonEmptyText } from '@src/core'
import { computeFileDigestSync, resolveContainedReleasePath } from '@src/server'
import { FoundryCLI } from './FoundryCLI.js'
import { FoundryVerifier } from './FoundryVerifier.js'

/** Creates a command-line runner implementing `FoundryCLIInterface`. */
export function createFoundryCLI(options?: FoundryCLIOptions): FoundryCLIInterface {
	return new FoundryCLI(options)
}

/** Creates an independent verification suite implementing `FoundryVerifierInterface`. */
export function createFoundryVerifier(options?: FoundryVerifierOptions): FoundryVerifierInterface {
	return new FoundryVerifier(options)
}

/** Creates a local filesystem-backed `LocalDriveClientInterface` mirroring folder and file transfers under `rootDir`. */
export function createLocalDriveClient(rootDir: string): LocalDriveClientInterface {
	const base = resolve(rootDir)
	mkdirSync(base, { recursive: true })
	const folders = new Map<string, string>()
	const uploads: LocalDriveUpload[] = []

	return {
		get uploads(): readonly LocalDriveUpload[] {
			return Object.freeze([...uploads])
		},
		get folders(): ReadonlyMap<string, string> {
			return new Map(folders)
		},
		async mkdir(folderPath: string): Promise<string> {
			if (!isFoundryNonEmptyText(folderPath)) {
				throw new FoundryError(`Invalid local Drive mirror folder path "${folderPath}".`, {
					code: 'PUBLISH',
				})
			}
			const cleanSegments = folderPath
				.replaceAll('\\', '/')
				.split('/')
				.filter((seg) => seg.length > 0)
			const relPath = cleanSegments.join('/')
			if (cleanSegments.some((seg) => seg === '.' || seg === '..' || seg.includes(':'))) {
				throw new FoundryError(`Invalid local Drive mirror folder path "${folderPath}".`, {
					code: 'PUBLISH',
				})
			}
			const targetDir = resolveContainedReleasePath(base, relPath)
			mkdirSync(targetDir, { recursive: true })
			folders.set(folderPath, relPath)
			return relPath
		},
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
			const targetDir = resolveContainedReleasePath(base, folderId)
			mkdirSync(targetDir, { recursive: true })
			const targetFile = resolveContainedReleasePath(targetDir, name)
			cpSync(resolve(localPath), targetFile, { force: true })
			const bytes = statSync(targetFile).size
			const id = `${folderId}/${name}`
			uploads.push(Object.freeze({ folder: folderId, name, bytes }))
			return Object.freeze({ id, name, bytes })
		},
		async list(folderId: string): Promise<readonly DriveRemoteEntry[]> {
			const targetDir = resolveContainedReleasePath(base, folderId)
			if (!existsSync(targetDir)) return Object.freeze([])
			const entries = readdirSync(targetDir, { withFileTypes: true })
				.filter((entry) => entry.isFile())
				.sort((a, b) => a.name.localeCompare(b.name))
				.map((entry) => {
					const bytes = statSync(join(targetDir, entry.name)).size
					return Object.freeze({
						id: `${folderId}/${entry.name}`,
						name: entry.name,
						bytes,
					})
				})
			return Object.freeze(entries)
		},
		async read(fileId: string): Promise<string> {
			const targetFile = resolveContainedReleasePath(base, fileId)
			if (!existsSync(targetFile)) {
				throw new FoundryError(`Missing mirrored Drive file "${fileId}".`, { code: 'PUBLISH' })
			}
			return readFileSync(targetFile, 'utf8')
		},
		async digest(fileId: string): Promise<Digest> {
			const targetFile = resolveContainedReleasePath(base, fileId)
			if (!existsSync(targetFile)) {
				throw new FoundryError(`Missing mirrored Drive file "${fileId}".`, { code: 'PUBLISH' })
			}
			return computeFileDigestSync(targetFile)
		},
	}
}
