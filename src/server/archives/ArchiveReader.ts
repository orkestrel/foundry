import type {
	ArchiveEntry,
	ArchivePayload,
	ArchiveReaderInterface,
	ArchiveReaderOptions,
	ArchiveStreamChunk,
	ArchiveStreamOptions,
	ZipCentralEntry,
} from '../types.js'
import {
	isSafeInteger,
	optionalOption,
	optionFaultToError,
	resolveOptions,
	settle,
} from '@orkestrel/contract'
import { closeSync, createReadStream, openSync, readSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { PassThrough } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { crc32, createInflateRaw, inflateRawSync } from 'node:zlib'
import { FoundryError } from '@src/core'
import {
	DEFAULT_ARCHIVE_ENTRIES,
	DEFAULT_ARCHIVE_ENTRY_BYTES,
	DEFAULT_ARCHIVE_RATIO_LIMIT,
	DEFAULT_ARCHIVE_STREAM_CHUNK,
	ZIP_LOCAL_SIGNATURE,
} from '../constants.js'
import { createTarByteQueue } from '../factories.js'
import { computeArchiveCRC32, readZipCentralDirectory } from '../helpers.js'
import { isArchiveReaderLimits } from '../validators.js'
import { TarArchiveStream } from './TarArchiveStream.js'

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

	/** Lists validated non-directory member entries inside a `.zip` or `.tar.gz`/`.tgz` archive in `O(1)` memory. */
	async list(archivePath: string): Promise<readonly ArchiveEntry[]> {
		const full = resolve(archivePath)
		const lower = full.toLowerCase()
		if (lower.endsWith('.tar.gz') || lower.endsWith('.tgz')) {
			const entries: ArchiveEntry[] = []
			const tarStream = new TarArchiveStream(full, {
				limits: {
					entries: this.#maxEntries,
					entry: this.#maxEntryBytes,
					total: this.#maxTotalBytes,
					ratio: this.#maxRatio,
				},
				queue: createTarByteQueue(),
			})
			for await (const entry of tarStream.entries()) {
				entries.push(entry)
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

	/** Materializes validated archive member payloads one entry at a time under `limits.entry`. */
	async *extract(archivePath: string): AsyncGenerator<ArchivePayload> {
		const full = resolve(archivePath)
		const lower = full.toLowerCase()
		if (lower.endsWith('.tar.gz') || lower.endsWith('.tgz')) {
			const tarStream = new TarArchiveStream(full, {
				limits: {
					entries: this.#maxEntries,
					entry: this.#maxEntryBytes,
					total: this.#maxTotalBytes,
					ratio: this.#maxRatio,
				},
				queue: createTarByteQueue(),
			})
			for await (const entry of tarStream.iterate()) {
				if (entry.bytes !== undefined) {
					yield Object.freeze({ path: entry.entry.path, bytes: entry.bytes })
				}
			}
			return
		}

		const stats = statSync(full)
		const fd = openSync(full, 'r')
		try {
			const entries = this.#readValidatedZipEntries(fd, stats.size)
			for (const entry of entries) {
				const payloadOffset = this.#readZipPayloadOffset(fd, stats.size, entry)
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

	/** Streams verified archive member payloads in bounded chunks (`O(1)` memory). */
	async *stream(
		archivePath: string,
		options?: ArchiveStreamOptions,
	): AsyncGenerator<ArchiveStreamChunk> {
		const chunkSize = options?.chunk ?? DEFAULT_ARCHIVE_STREAM_CHUNK
		if (!isSafeInteger(chunkSize) || chunkSize < 1 || chunkSize > 16 * 1024 * 1024) {
			throw new FoundryError('Archive stream chunk size must sit between 1 byte and 16 MiB.', {
				code: 'ARCHIVE',
			})
		}
		const full = resolve(archivePath)
		const lower = full.toLowerCase()
		if (lower.endsWith('.tar.gz') || lower.endsWith('.tgz')) {
			const tarStream = new TarArchiveStream(full, {
				limits: {
					entries: this.#maxEntries,
					entry: this.#maxEntryBytes,
					total: this.#maxTotalBytes,
					ratio: this.#maxRatio,
				},
				queue: createTarByteQueue(),
			})
			yield* tarStream.stream({ chunk: chunkSize })
			return
		}

		const validated = this.#readZipStreamPlans(full)

		const counters = new Float64Array(1)
		for (const item of validated) {
			yield* this.#streamZipEntry(full, item.entry, item.payloadOffset, chunkSize, counters)
		}
	}

	#readZipStreamPlans(
		fullPath: string,
	): ReadonlyArray<{ readonly entry: ZipCentralEntry; readonly payloadOffset: number }> {
		const stats = statSync(fullPath)
		const fd = openSync(fullPath, 'r')
		try {
			const entries = this.#readValidatedZipEntries(fd, stats.size)
			return entries.map((entry) => ({
				entry,
				payloadOffset: this.#readZipPayloadOffset(fd, stats.size, entry),
			}))
		} finally {
			closeSync(fd)
		}
	}

	#readValidatedZipEntries(fd: number, fileSize: number): readonly ZipCentralEntry[] {
		const entries = readZipCentralDirectory(fd, fileSize, this.#maxEntries, this.#maxTotalBytes)
		const declaredTotal = entries.reduce((sum, entry) => sum + entry.raw, 0)
		if (declaredTotal > this.#maxTotalBytes) {
			throw new FoundryError('Archive total extracted bytes exceeded cap.', { code: 'ARCHIVE' })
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
		}
		return entries
	}

	#readZipPayloadOffset(fd: number, fileSize: number, entry: ZipCentralEntry): number {
		if (entry.offset < 0 || entry.offset + 30 > fileSize) {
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
		if (payloadOffset < 0 || payloadOffset + entry.compressed > fileSize) {
			throw new FoundryError(`ZIP payload slice out of bounds for "${entry.path}".`, {
				code: 'ARCHIVE',
			})
		}
		return payloadOffset
	}

	async *#streamZipEntry(
		fullPath: string,
		entry: ZipCentralEntry,
		payloadOffset: number,
		chunkSize: number,
		totalCounters: Float64Array,
	): AsyncGenerator<ArchiveStreamChunk> {
		if (entry.method !== 0 && entry.method !== 8) {
			throw new FoundryError(`Unsupported ZIP compression method ${String(entry.method)}.`, {
				code: 'ARCHIVE',
			})
		}
		if (entry.compressed === 0) {
			if (entry.raw !== 0 || entry.crc32 !== 0) {
				throw new FoundryError(
					`ZIP entry "${entry.path}" size or CRC-32 mismatches empty payload.`,
					{ code: 'ARCHIVE' },
				)
			}
			yield Object.freeze({ path: entry.path, bytes: new Uint8Array(0), done: true })
			return
		}

		const ioChunk = Math.max(1024, chunkSize)
		const readStream = createReadStream(fullPath, {
			start: payloadOffset,
			end: payloadOffset + entry.compressed - 1,
			highWaterMark: ioChunk,
		})
		const inflater = entry.method === 8 ? createInflateRaw({ chunkSize: ioChunk }) : undefined
		const pass = new PassThrough()
		const pipePromise = settle(() =>
			inflater === undefined ? pipeline(readStream, pass) : pipeline(readStream, inflater, pass),
		)
		const entryState = new Float64Array(2)
		const ratioCap = Math.max(65_536, entry.compressed * this.#maxRatio)
		try {
			for await (const rawChunk of pass) {
				const buf = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk)
				for (let offset = 0; offset < buf.length; offset += chunkSize) {
					const end = Math.min(buf.length, offset + chunkSize)
					const slice = buf.subarray(offset, end)
					entryState[0] = (entryState[0] ?? 0) + slice.length
					totalCounters[0] = (totalCounters[0] ?? 0) + slice.length
					entryState[1] = crc32(slice, entryState[1] ?? 0)
					const extracted = entryState[0] ?? 0
					const totalExtracted = totalCounters[0] ?? 0
					if (extracted > this.#maxEntryBytes || extracted > entry.raw) {
						throw new FoundryError(
							`Entry "${entry.path}" exceeds maxEntryBytes or declared size.`,
							{
								code: 'ARCHIVE',
							},
						)
					}
					if (extracted > ratioCap) {
						throw new FoundryError(`Entry "${entry.path}" exceeds maxRatio bomb cap.`, {
							code: 'ARCHIVE',
						})
					}
					if (totalExtracted > this.#maxTotalBytes) {
						throw new FoundryError('Archive total extracted bytes exceeded cap.', {
							code: 'ARCHIVE',
						})
					}
					yield Object.freeze({
						path: entry.path,
						bytes: new Uint8Array(slice),
						done: false,
					})
				}
			}
			const pipeOutcome = await pipePromise
			if (!pipeOutcome.success) {
				throw pipeOutcome.error
			}
			const finalBytes = entryState[0] ?? 0
			const finalCrc = (entryState[1] ?? 0) >>> 0
			if (finalBytes !== entry.raw) {
				throw new FoundryError(
					`ZIP entry "${entry.path}" size mismatch: declared ${String(entry.raw)}, extracted ${String(finalBytes)}.`,
					{ code: 'ARCHIVE' },
				)
			}
			if (finalCrc !== entry.crc32) {
				throw new FoundryError(
					`ZIP entry "${entry.path}" CRC-32 mismatch: expected ${entry.crc32.toString(16)}, got ${finalCrc.toString(16)}.`,
					{ code: 'ARCHIVE' },
				)
			}
			yield Object.freeze({ path: entry.path, bytes: new Uint8Array(0), done: true })
		} catch (error) {
			if (error instanceof FoundryError) throw error
			throw new FoundryError(
				`Failed streaming ZIP entry "${entry.path}": ${error instanceof Error ? error.message : String(error)}`,
				{ code: 'ARCHIVE', cause: error },
			)
		} finally {
			readStream.destroy()
			inflater?.destroy()
			pass.destroy()
			await pipePromise
		}
	}
}
