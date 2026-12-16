import type {
	ArchiveEntry,
	ArchivePayload,
	ArchiveReaderInterface,
	ArchiveReaderOptions,
} from '../types.js'
import { closeSync, openSync, readSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { inflateRawSync } from 'node:zlib'
import { FoundryError } from '@src/core'
import {
	DEFAULT_ARCHIVE_ENTRIES,
	DEFAULT_ARCHIVE_ENTRY_BYTES,
	DEFAULT_ARCHIVE_RATIO_LIMIT,
} from '../constants.js'
import { collectGunzippedTar, parseTarEntries, readZipCentralDirectory } from '../helpers.js'

/**
 * Reads ZIP and gzipped TAR containers with path-traversal and decompression-bomb safeguards.
 */
export class ArchiveReader implements ArchiveReaderInterface {
	readonly #maxEntries: number
	readonly #maxEntryBytes: number
	readonly #maxTotalBytes: number
	readonly #maxRatio: number

	/** Creates an `ArchiveReader` enforcing configured entry, byte, and ratio caps. */
	constructor(options?: ArchiveReaderOptions) {
		this.#maxEntries = options?.limits?.entries ?? DEFAULT_ARCHIVE_ENTRIES
		this.#maxEntryBytes = options?.limits?.entry ?? DEFAULT_ARCHIVE_ENTRY_BYTES
		this.#maxTotalBytes = options?.limits?.total ?? DEFAULT_ARCHIVE_ENTRY_BYTES * 8
		this.#maxRatio = options?.limits?.ratio ?? DEFAULT_ARCHIVE_RATIO_LIMIT
	}

	/** Lists validated non-directory member entries inside a `.zip` or `.tar.gz`/`.tgz` archive. */
	async list(archivePath: string): Promise<readonly ArchiveEntry[]> {
		const full = resolve(archivePath)
		const lower = full.toLowerCase()
		if (lower.endsWith('.tar.gz') || lower.endsWith('.tgz')) {
			const tar = await collectGunzippedTar(full, this.#maxTotalBytes)
			return Object.freeze(
				parseTarEntries(tar, this.#maxEntries, this.#maxEntryBytes).map((item) => item.entry),
			)
		}
		const stats = statSync(full)
		const fd = openSync(full, 'r')
		try {
			return Object.freeze(
				readZipCentralDirectory(fd, stats.size, this.#maxEntries).map((item) => item.entry),
			)
		} finally {
			closeSync(fd)
		}
	}

	/** Streams extracted member buffers safely while enforcing decompression byte and ratio limits. */
	async *extract(archivePath: string): AsyncGenerator<ArchivePayload> {
		const full = resolve(archivePath)
		const lower = full.toLowerCase()
		if (lower.endsWith('.tar.gz') || lower.endsWith('.tgz')) {
			const tar = await collectGunzippedTar(full, this.#maxTotalBytes)
			for (const item of parseTarEntries(tar, this.#maxEntries, this.#maxEntryBytes)) {
				yield Object.freeze({ path: item.entry.path, bytes: item.bytes })
			}
			return
		}

		const stats = statSync(full)
		const fd = openSync(full, 'r')
		try {
			const entries = readZipCentralDirectory(fd, stats.size, this.#maxEntries)
			const totalExtracted = { bytes: 0 }
			for (const { entry, method, localOffset } of entries) {
				if (entry.bytes.raw > this.#maxEntryBytes) {
					throw new FoundryError(`Entry "${entry.path}" exceeds maxEntryBytes.`, {
						code: 'ARCHIVE',
					})
				}
				if (
					entry.bytes.compressed > 0 &&
					entry.bytes.raw / entry.bytes.compressed > this.#maxRatio
				) {
					throw new FoundryError(`Entry "${entry.path}" exceeds maxRatio bomb cap.`, {
						code: 'ARCHIVE',
					})
				}
				const localHeader = Buffer.allocUnsafe(30)
				readSync(fd, localHeader, 0, 30, localOffset)
				if (localHeader.readUInt32LE(0) !== 0x04034b50) {
					throw new FoundryError(`Malformed local ZIP header for "${entry.path}".`, {
						code: 'ARCHIVE',
					})
				}
				const nameLen = localHeader.readUInt16LE(26)
				const extraLen = localHeader.readUInt16LE(28)
				const payloadOffset = localOffset + 30 + nameLen + extraLen
				const compressed = Buffer.allocUnsafe(entry.bytes.compressed)
				if (entry.bytes.compressed > 0) {
					readSync(fd, compressed, 0, entry.bytes.compressed, payloadOffset)
				}
				const rawBytes =
					method === 0
						? new Uint8Array(compressed)
						: method === 8
							? new Uint8Array(inflateRawSync(compressed, { maxOutputLength: this.#maxEntryBytes }))
							: undefined
				if (rawBytes === undefined) {
					throw new FoundryError(`Unsupported ZIP compression method ${String(method)}.`, {
						code: 'ARCHIVE',
					})
				}
				totalExtracted.bytes += rawBytes.length
				if (totalExtracted.bytes > this.#maxTotalBytes) {
					throw new FoundryError('Archive total extracted bytes exceeded cap.', {
						code: 'ARCHIVE',
					})
				}
				yield Object.freeze({ path: entry.path, bytes: rawBytes })
			}
		} finally {
			closeSync(fd)
		}
	}
}
