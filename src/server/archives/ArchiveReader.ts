import type {
	ArchiveEntry,
	ArchivePayload,
	ArchiveReaderInterface,
	ArchiveReaderOptions,
} from '../types.js'
import { optionalOption, optionFaultToError, resolveOptions } from '@orkestrel/contract'
import { closeSync, openSync, readSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { inflateRawSync } from 'node:zlib'
import { FoundryError } from '@src/core'
import {
	DEFAULT_ARCHIVE_ENTRIES,
	DEFAULT_ARCHIVE_ENTRY_BYTES,
	DEFAULT_ARCHIVE_RATIO_LIMIT,
	ZIP_LOCAL_SIGNATURE,
} from '../constants.js'
import { createTarByteQueue } from '../factories.js'
import {
	computeArchiveCRC32,
	iterateTarArchiveEntries,
	readZipCentralDirectory,
} from '../helpers.js'
import { isArchiveReaderLimits } from '../validators.js'

/**
 * Reads ZIP, ZIP64, and gzipped TAR containers with strict traversal, CRC-32, and zip-bomb caps.
 */
export class ArchiveReader implements ArchiveReaderInterface {
	readonly #maxEntries: number
	readonly #maxEntryBytes: number
	readonly #maxTotalBytes: number
	readonly #maxRatio: number

	/** Creates a bounded streaming container reader enforcing entry, byte, and ratio ceilings. */
	constructor(options?: ArchiveReaderOptions) {
		const resolved = resolveOptions(
			options ?? {},
			{
				limits: optionalOption(isArchiveReaderLimits),
			},
			{
				door: 'ArchiveReader',
				refuse: (fault) =>
					new FoundryError(optionFaultToError(fault).message, {
						code: 'ARCHIVE',
						context: { key: fault.key, reason: fault.reason },
					}),
			},
		)
		this.#maxEntries = resolved.limits?.entries ?? DEFAULT_ARCHIVE_ENTRIES
		this.#maxEntryBytes = resolved.limits?.entry ?? DEFAULT_ARCHIVE_ENTRY_BYTES
		this.#maxTotalBytes = resolved.limits?.total ?? DEFAULT_ARCHIVE_ENTRY_BYTES * 8
		this.#maxRatio = resolved.limits?.ratio ?? DEFAULT_ARCHIVE_RATIO_LIMIT
	}

	/** Lists validated non-directory member entries inside a `.zip` or `.tar.gz`/`.tgz` archive. */
	async list(archivePath: string): Promise<readonly ArchiveEntry[]> {
		const full = resolve(archivePath)
		const lower = full.toLowerCase()
		if (lower.endsWith('.tar.gz') || lower.endsWith('.tgz')) {
			const entries: ArchiveEntry[] = []
			for await (const entry of iterateTarArchiveEntries(
				full,
				{
					entries: this.#maxEntries,
					entry: this.#maxEntryBytes,
					total: this.#maxTotalBytes,
					ratio: this.#maxRatio,
				},
				createTarByteQueue(),
			)) {
				entries.push(entry.entry)
			}
			return Object.freeze(entries)
		}
		const stats = statSync(full)
		const fd = openSync(full, 'r')
		try {
			return Object.freeze(
				readZipCentralDirectory(fd, stats.size, this.#maxEntries, this.#maxTotalBytes).map(
					(entry) =>
						Object.freeze({
							path: entry.path,
							bytes: Object.freeze({ compressed: entry.compressed, raw: entry.raw }),
						}),
				),
			)
		} finally {
			closeSync(fd)
		}
	}

	/** Streams extracted member payloads while validating spans, CRC-32 checksums, and bomb caps. */
	async *extract(archivePath: string): AsyncGenerator<ArchivePayload> {
		const full = resolve(archivePath)
		const lower = full.toLowerCase()
		if (lower.endsWith('.tar.gz') || lower.endsWith('.tgz')) {
			for await (const entry of iterateTarArchiveEntries(
				full,
				{
					entries: this.#maxEntries,
					entry: this.#maxEntryBytes,
					total: this.#maxTotalBytes,
					ratio: this.#maxRatio,
				},
				createTarByteQueue(),
			)) {
				if (entry.bytes !== undefined) {
					yield Object.freeze({ path: entry.entry.path, bytes: entry.bytes })
				}
			}
			return
		}

		const stats = statSync(full)
		const fd = openSync(full, 'r')
		try {
			const entries = readZipCentralDirectory(fd, stats.size, this.#maxEntries, this.#maxTotalBytes)
			const declaredTotal = entries.reduce((sum, entry) => sum + entry.raw, 0)
			if (declaredTotal > this.#maxTotalBytes) {
				throw new FoundryError('Archive total extracted bytes exceeded cap.', {
					code: 'ARCHIVE',
				})
			}
			for (const entry of entries) {
				if (entry.raw > this.#maxEntryBytes || entry.compressed > this.#maxEntryBytes) {
					throw new FoundryError(`Entry "${entry.path}" exceeds maxEntryBytes.`, {
						code: 'ARCHIVE',
					})
				}
				if (
					(entry.compressed === 0 && entry.raw > 0 && entry.method !== 0) ||
					(entry.compressed > 0 && entry.raw > Math.max(65_536, entry.compressed * this.#maxRatio))
				) {
					throw new FoundryError(`Entry "${entry.path}" exceeds maxRatio bomb cap.`, {
						code: 'ARCHIVE',
					})
				}
				if (entry.offset < 0 || entry.offset + 30 > stats.size) {
					throw new FoundryError(`Local ZIP header out of bounds for "${entry.path}".`, {
						code: 'ARCHIVE',
					})
				}
				const localHeader = Buffer.allocUnsafe(30)
				if (readSync(fd, localHeader, 0, 30, entry.offset) !== 30) {
					throw new FoundryError(`Truncated local ZIP header for "${entry.path}".`, {
						code: 'ARCHIVE',
					})
				}
				if (localHeader.readUInt32LE(0) !== ZIP_LOCAL_SIGNATURE) {
					throw new FoundryError(`Malformed local ZIP header for "${entry.path}".`, {
						code: 'ARCHIVE',
					})
				}
				const localFlags = localHeader.readUInt16LE(6)
				if ((entry.flags & 0x0001) !== 0 || (localFlags & 0x0001) !== 0) {
					throw new FoundryError(`Refused encrypted ZIP archive entry "${entry.path}".`, {
						code: 'ARCHIVE',
						context: { path: entry.path },
					})
				}
				const nameLen = localHeader.readUInt16LE(26)
				const extraLen = localHeader.readUInt16LE(28)
				const payloadOffset = entry.offset + 30 + nameLen + extraLen
				if (payloadOffset < 0 || payloadOffset + entry.compressed > stats.size) {
					throw new FoundryError(`ZIP payload slice out of bounds for "${entry.path}".`, {
						code: 'ARCHIVE',
					})
				}
				const compressed = Buffer.allocUnsafe(entry.compressed)
				if (entry.compressed > 0) {
					const readBytes = readSync(fd, compressed, 0, entry.compressed, payloadOffset)
					if (readBytes !== entry.compressed) {
						throw new FoundryError(`Truncated ZIP payload for "${entry.path}".`, {
							code: 'ARCHIVE',
						})
					}
				}
				const rawBytes =
					entry.method === 0
						? new Uint8Array(compressed)
						: entry.method === 8
							? new Uint8Array(
									inflateRawSync(compressed, {
										maxOutputLength: Math.min(this.#maxEntryBytes, Math.max(1, entry.raw)),
									}),
								)
							: undefined
				if (rawBytes === undefined) {
					throw new FoundryError(`Unsupported ZIP compression method ${String(entry.method)}.`, {
						code: 'ARCHIVE',
					})
				}
				if (rawBytes.length !== entry.raw) {
					throw new FoundryError(
						`ZIP entry "${entry.path}" size mismatch: declared ${String(entry.raw)}, extracted ${String(rawBytes.length)}.`,
						{ code: 'ARCHIVE' },
					)
				}
				const actualCrc = computeArchiveCRC32(rawBytes)
				if (actualCrc !== entry.crc32) {
					throw new FoundryError(
						`ZIP entry "${entry.path}" CRC-32 mismatch: expected ${entry.crc32.toString(16)}, got ${actualCrc.toString(16)}.`,
						{ code: 'ARCHIVE' },
					)
				}
				yield Object.freeze({ path: entry.path, bytes: rawBytes })
			}
		} finally {
			closeSync(fd)
		}
	}
}
