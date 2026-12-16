import type { DriveClientInterface, DriveRemoteEntry } from '../types.js'
import { isArray, isRecord, parseJSON } from '@orkestrel/contract'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { FoundryError } from '@src/core'
import { runExternalCommand } from '../helpers.js'

/** Provides an external `gdrive` CLI transport implementing `DriveClientInterface`. */
export class GdriveClient implements DriveClientInterface {
	/** Creates nested Google Drive folders recursively and returns the leaf folder id. */
	async mkdir(path: string): Promise<string> {
		const segments = path.split('/').filter((seg) => seg.length > 0)
		const state: { parent: string | undefined } = { parent: undefined }
		for (const segment of segments) {
			const existing = await this.#findFolderId(segment, state.parent)
			if (existing !== undefined) {
				state.parent = existing
				continue
			}
			const args = [
				'mutate',
				'mkdir',
				segment,
				...(state.parent === undefined ? [] : ['--parent', state.parent]),
				'--json',
			]
			const res = await runExternalCommand('gdrive', args)
			const parsed = parseJSON(res.stdout)
			const id = isRecord(parsed) && typeof parsed['id'] === 'string' ? parsed['id'] : undefined
			if (id === undefined) {
				throw new FoundryError(`Failed to parse created Drive folder id for "${segment}".`, {
					code: 'PUBLISH',
				})
			}
			state.parent = id
		}
		if (state.parent === undefined) {
			throw new FoundryError('Drive path must contain at least one folder segment.', {
				code: 'PUBLISH',
			})
		}
		return state.parent
	}

	/** Uploads one local file into a target Drive folder and returns its remote metadata. */
	async upload(localPath: string, folderId: string, name: string): Promise<DriveRemoteEntry> {
		const full = resolve(localPath)
		if (!existsSync(full)) {
			throw new FoundryError(`Cannot upload missing file "${full}".`, { code: 'PUBLISH' })
		}
		const args = ['mutate', 'upload', full, '--parent', folderId, '--json']
		const res = await runExternalCommand('gdrive', args)
		const parsed = parseJSON(res.stdout)
		if (!isRecord(parsed) || typeof parsed['id'] !== 'string') {
			throw new FoundryError(`Unexpected gdrive upload response for "${full}".`, {
				code: 'PUBLISH',
			})
		}
		const sizeVal = Number(parsed['size'] ?? 0)
		return Object.freeze({
			id: parsed['id'],
			name: typeof parsed['name'] === 'string' ? parsed['name'] : name,
			bytes: Number.isFinite(sizeVal) ? sizeVal : 0,
		})
	}

	/** Lists file entries directly inside a Drive folder id. */
	async list(folderId: string): Promise<readonly DriveRemoteEntry[]> {
		const res = await runExternalCommand('gdrive', ['readonly', 'ls', folderId, '--json'])
		const parsed = parseJSON(res.stdout)
		const items = isArray(parsed)
			? parsed
			: isRecord(parsed) && isArray(parsed['files'])
				? parsed['files']
				: []
		const out: DriveRemoteEntry[] = []
		for (const item of items) {
			if (!isRecord(item) || typeof item['id'] !== 'string') continue
			out.push(
				Object.freeze({
					id: item['id'],
					name: typeof item['name'] === 'string' ? item['name'] : '',
					bytes: Number(item['size'] ?? 0),
				}),
			)
		}
		return Object.freeze(out)
	}

	async #findFolderId(name: string, parent: string | undefined): Promise<string | undefined> {
		const args = ['readonly', 'ls', ...(parent === undefined ? [] : [parent]), '--json']
		const res = await runExternalCommand('gdrive', args)
		const parsed = parseJSON(res.stdout)
		const items = isArray(parsed)
			? parsed
			: isRecord(parsed) && isArray(parsed['files'])
				? parsed['files']
				: []
		for (const item of items) {
			if (
				isRecord(item) &&
				item['name'] === name &&
				item['mimeType'] === 'application/vnd.google-apps.folder' &&
				typeof item['id'] === 'string'
			) {
				return item['id']
			}
		}
		return undefined
	}
}
