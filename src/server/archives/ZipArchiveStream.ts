import type {
	ArchiveEntry,
	ArchivePayload,
	ArchiveStreamChunk,
	ArchiveStreamOptions,
	ZipArchiveStreamInterface,
	ZipArchiveStreamOptions,
	ZipCentralEntry,
} from '../types.js'
import {
	attempt,
	defaultOption,
	groupOption,
	isSafeInteger,
	isString,
	optionFaultToError,
	resolveOptions,
	settle,
} from '@orkestrel/contract'
import { closeSync, fstatSync, openSync, readSync } from 'node:fs'
import { resolve } from 'node:path'
import { PassThrough, Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { crc32, createInflateRaw, inflateRawSync } from 'node:zlib'
import { FoundryError, isFoundryError } from '@src/core'
import {
	DEFAULT_ARCHIVE_ENTRIES,
	DEFAULT_ARCHIVE_ENTRY_BYTES,
	DEFAULT_ARCHIVE_RATIO_LIMIT,
	DEFAULT_ARCHIVE_STREAM_CHUNK,
	ZIP_LOCAL_SIGNATURE,
} from '../constants.js'
import { assertNoSymlinkPath, readZipCentralDirectory } from '../helpers.js'
import { isArchiveLimitCount, isArchiveRatioLimit } from '../validators.js'

/**
 * Streams verified `.zip` and ZIP64 entries incrementally using per-instance `#` state across awaits and yields.
 *
 * @example
 * ```ts
 * import { ZipArchiveStream } from '@orkestrel/foundry/server'
 *
 * const stream = new ZipArchiveStream('/tmp/sample.zip', { limits: { entries: 64 } })
 * typeof stream.stream // 'function'
 * ```
 */
export class ZipArchiveStream implements ZipArchiveStreamInterface {
	readonly #path: string
	readonly #maxEntries: number
	readonly #maxEntryBytes: number
	readonly #maxTotalBytes: number
	readonly #maxRatio: number
	#started = false
	#totalExtracted = 0
	#entryBytes = 0
	#entryCrc = 0

	/** Creates a single-use ZIP archive stream bound to `archivePath` and validated limits. */
	constructor(archivePath: string, options?: ZipArchiveStreamOptions) {
		if (!isString(archivePath) || archivePath.trim().length === 0 || /\p{Cc}/u.test(archivePath)) {
			throw new FoundryError('ZIP archive stream requires a non-empty archive path.', {
				code: 'ARCHIVE',
			})
		}
		const resolved = resolveOptions(
			options ?? {},
			{
				limits: groupOption({
					entries: defaultOption(isArchiveLimitCount, DEFAULT_ARCHIVE_ENTRIES),
					entry: defaultOption(isArchiveLimitCount, DEFAULT_ARCHIVE_ENTRY_BYTES),
					total: defaultOption(isArchiveLimitCount, DEFAULT_ARCHIVE_ENTRY_BYTES * 8),
					ratio: defaultOption(isArchiveRatioLimit, DEFAULT_ARCHIVE_RATIO_LIMIT),
				}),
			},
			{
				door: 'ZipArchiveStream',
				refuse: (fault) =>
					new FoundryError(optionFaultToError(fault).message, {
						code: 'ARCHIVE',
						context: { key: fault.key, reason: fault.reason },
					}),
			},
		)
		this.#path = resolve(archivePath)
		this.#maxEntries = resolved.limits.entries
		this.#maxEntryBytes = resolved.limits.entry
		this.#maxTotalBytes = resolved.limits.total
		this.#maxRatio = resolved.limits.ratio
	}

	/** Lists validated non-directory member entries without extracting payloads. */
	async *entries(): AsyncGenerator<ArchiveEntry> {
		if (this.#started) {
			throw new FoundryError(`ZipArchiveStream for "${this.#path}" cannot be iterated twice.`, {
				code: 'ARCHIVE',
			})
		}
		this.#started = true
		const { fd, size } = this.#openArchive()
		try {
			const validated = this.#readValidatedZipEntries(fd, size)
			for (const entry of validated) {
				yield Object.freeze({
					path: entry.path,
					bytes: Object.freeze({ compressed: entry.compressed, raw: entry.raw }),
				})
			}
		} finally {
			closeSync(fd)
		}
	}

	/** Materializes validated archive member payloads one entry at a time under `limits.entry`. */
	async *iterate(): AsyncGenerator<ArchivePayload> {
		if (this.#started) {
			throw new FoundryError(`ZipArchiveStream for "${this.#path}" cannot be iterated twice.`, {
				code: 'ARCHIVE',
			})
		}
		this.#started = true
		const { fd, size } = this.#openArchive()
		try {
			const validated = this.#readValidatedZipEntries(fd, size)
			for (const entry of validated) {
				const payloadOffset = this.#readZipPayloadOffset(fd, size, entry)
				const compressed = Buffer.allocUnsafe(entry.compressed)
				if (entry.compressed > 0) {
					const readOutcome = attempt(() =>
						readSync(fd, compressed, 0, entry.compressed, payloadOffset),
					)
					if (!readOutcome.success) {
						throw new FoundryError(
							`Failed reading ZIP payload for "${entry.path}": ${readOutcome.error instanceof Error ? readOutcome.error.message : String(readOutcome.error)}`,
							{ code: 'ARCHIVE', cause: readOutcome.error },
						)
					}
					if (readOutcome.value !== entry.compressed) {
						throw new FoundryError(`Truncated ZIP payload for "${entry.path}".`, {
							code: 'ARCHIVE',
						})
					}
				}
				const rawBytes =
					entry.method === 0
						? compressed.byteOffset === 0 && compressed.byteLength === compressed.buffer.byteLength
							? new Uint8Array(compressed.buffer, compressed.byteOffset, compressed.byteLength)
							: new Uint8Array(compressed)
						: entry.method === 8
							? this.#inflateZipEntry(compressed, entry)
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
				const actualCrc = crc32(rawBytes) >>> 0
				if (actualCrc !== entry.crc32) {
					throw new FoundryError(
						`ZIP entry "${entry.path}" CRC-32 mismatch: expected ${entry.crc32.toString(16)}, got ${actualCrc.toString(16)}.`,
						{ code: 'ARCHIVE' },
					)
				}
				this.#totalExtracted += rawBytes.length
				if (this.#totalExtracted > this.#maxTotalBytes) {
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

	#inflateZipEntry(compressed: Buffer, entry: ZipCentralEntry): Uint8Array {
		const inflated = attempt(() =>
			inflateRawSync(compressed, {
				maxOutputLength: Math.min(this.#maxEntryBytes, Math.max(1, entry.raw)),
			}),
		)
		if (!inflated.success) {
			throw new FoundryError(
				`Corrupt compressed ZIP payload for "${entry.path}": ${inflated.error instanceof Error ? inflated.error.message : String(inflated.error)}`,
				{ code: 'ARCHIVE', cause: inflated.error },
			)
		}
		const value = inflated.value
		return value.byteOffset === 0 && value.byteLength === value.buffer.byteLength
			? new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
			: new Uint8Array(value)
	}

	/** Streams regular-file payloads in bounded chunks (`O(1)` memory). */
	async *stream(options?: ArchiveStreamOptions): AsyncGenerator<ArchiveStreamChunk> {
		const chunkSize = options?.chunk ?? DEFAULT_ARCHIVE_STREAM_CHUNK
		if (!isSafeInteger(chunkSize) || chunkSize < 1 || chunkSize > 16 * 1024 * 1024) {
			throw new FoundryError('Archive stream chunk size must sit between 1 byte and 16 MiB.', {
				code: 'ARCHIVE',
			})
		}
		if (this.#started) {
			throw new FoundryError(`ZipArchiveStream for "${this.#path}" cannot be iterated twice.`, {
				code: 'ARCHIVE',
			})
		}
		this.#started = true
		const { fd, size } = this.#openArchive()
		try {
			const validated = this.#readValidatedZipEntries(fd, size).map((entry) => ({
				entry,
				payloadOffset: this.#readZipPayloadOffset(fd, size, entry),
			}))
			for (const item of validated) {
				yield* this.#streamZipEntry(fd, item.entry, item.payloadOffset, chunkSize)
			}
		} finally {
			closeSync(fd)
		}
	}

	#openArchive(): { readonly fd: number; readonly size: number } {
		const symOutcome = attempt(() => assertNoSymlinkPath(this.#path))
		if (!symOutcome.success) {
			throw new FoundryError(`Refused symlinked ZIP archive path "${this.#path}".`, {
				code: 'ARCHIVE',
				cause: symOutcome.error,
			})
		}
		const fdOutcome = attempt(() => openSync(this.#path, 'r'))
		if (!fdOutcome.success) {
			throw new FoundryError(
				`Failed opening ZIP archive "${this.#path}": ${fdOutcome.error instanceof Error ? fdOutcome.error.message : String(fdOutcome.error)}`,
				{ code: 'ARCHIVE', cause: fdOutcome.error },
			)
		}
		const fd = fdOutcome.value
		const statOutcome = attempt(() => fstatSync(fd))
		if (!statOutcome.success || !statOutcome.value.isFile()) {
			closeSync(fd)
			throw new FoundryError(`ZIP archive "${this.#path}" is missing or not a file.`, {
				code: 'ARCHIVE',
				...(statOutcome.success ? {} : { cause: statOutcome.error }),
			})
		}
		return Object.freeze({ fd, size: statOutcome.value.size })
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
		const headerRead = attempt(() => readSync(fd, localHeader, 0, 30, entry.offset))
		if (!headerRead.success) {
			throw new FoundryError(
				`Failed reading local ZIP header for "${entry.path}": ${headerRead.error instanceof Error ? headerRead.error.message : String(headerRead.error)}`,
				{ code: 'ARCHIVE', cause: headerRead.error },
			)
		}
		if (headerRead.value !== 30) {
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
		fd: number,
		entry: ZipCentralEntry,
		payloadOffset: number,
		chunkSize: number,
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
		const readState = { pos: payloadOffset, remaining: entry.compressed }
		const readStream = new Readable({
			highWaterMark: ioChunk,
			read() {
				if (readState.remaining <= 0) {
					this.push(null)
					return
				}
				const toRead = Math.min(readState.remaining, ioChunk)
				const chunk = Buffer.allocUnsafe(toRead)
				const readOutcome = attempt(() => readSync(fd, chunk, 0, toRead, readState.pos))
				if (!readOutcome.success) {
					this.destroy(
						new FoundryError(
							`Failed reading ZIP payload for "${entry.path}": ${readOutcome.error instanceof Error ? readOutcome.error.message : String(readOutcome.error)}`,
							{ code: 'ARCHIVE', cause: readOutcome.error },
						),
					)
					return
				}
				if (readOutcome.value <= 0) {
					this.destroy(
						new FoundryError(`Truncated ZIP payload for "${entry.path}".`, {
							code: 'ARCHIVE',
						}),
					)
					return
				}
				readState.pos += readOutcome.value
				readState.remaining -= readOutcome.value
				this.push(readOutcome.value === toRead ? chunk : chunk.subarray(0, readOutcome.value))
				if (readState.remaining <= 0) {
					this.push(null)
				}
			},
		})
		const inflater = entry.method === 8 ? createInflateRaw({ chunkSize: ioChunk }) : undefined
		const pass = new PassThrough()
		const abort = new AbortController()
		const pipePromise = settle(() =>
			inflater === undefined
				? pipeline(readStream, pass, { signal: abort.signal })
				: pipeline(readStream, inflater, pass, { signal: abort.signal }),
		)
		this.#entryBytes = 0
		this.#entryCrc = 0
		const ratioCap = Math.max(65_536, entry.compressed * this.#maxRatio)
		try {
			for await (const rawChunk of pass) {
				const buf = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk)
				for (let offset = 0; offset < buf.length; offset += chunkSize) {
					const end = Math.min(buf.length, offset + chunkSize)
					const slice = buf.subarray(offset, end)
					this.#entryBytes += slice.length
					this.#totalExtracted += slice.length
					this.#entryCrc = crc32(slice, this.#entryCrc)
					if (this.#entryBytes > this.#maxEntryBytes || this.#entryBytes > entry.raw) {
						throw new FoundryError(
							`Entry "${entry.path}" exceeds maxEntryBytes or declared size.`,
							{ code: 'ARCHIVE' },
						)
					}
					if (this.#entryBytes > ratioCap) {
						throw new FoundryError(`Entry "${entry.path}" exceeds maxRatio bomb cap.`, {
							code: 'ARCHIVE',
						})
					}
					if (this.#totalExtracted > this.#maxTotalBytes) {
						throw new FoundryError('Archive total extracted bytes exceeded cap.', {
							code: 'ARCHIVE',
						})
					}
					const bytes =
						slice.byteOffset === 0 && slice.byteLength === slice.buffer.byteLength
							? new Uint8Array(slice.buffer, slice.byteOffset, slice.byteLength)
							: new Uint8Array(slice)
					yield Object.freeze({
						path: entry.path,
						bytes,
						done: false,
					})
				}
			}
			const pipeOutcome = await pipePromise
			if (!pipeOutcome.success) {
				throw pipeOutcome.error
			}
			const finalCrc = this.#entryCrc >>> 0
			if (this.#entryBytes !== entry.raw) {
				throw new FoundryError(
					`ZIP entry "${entry.path}" size mismatch: declared ${String(entry.raw)}, extracted ${String(this.#entryBytes)}.`,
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
			if (isFoundryError(error)) throw error
			throw new FoundryError(
				`Failed streaming ZIP entry "${entry.path}": ${error instanceof Error ? error.message : String(error)}`,
				{ code: 'ARCHIVE', cause: error },
			)
		} finally {
			abort.abort()
			readStream.destroy()
			inflater?.destroy()
			pass.destroy()
			await pipePromise
		}
	}
}
