import type {
	ArchiveEntry,
	ArchiveStreamChunk,
	ArchiveStreamOptions,
	TarArchiveItem,
	TarArchiveStreamInterface,
	TarArchiveStreamOptions,
	TarByteQueueInterface,
	TarEntryHeader,
} from '../types.js'
import {
	attempt,
	defaultOption,
	groupOption,
	isSafeInteger,
	isString,
	optionalOption,
	optionFaultToError,
	resolveOptions,
	settle,
} from '@orkestrel/contract'
import { createReadStream, lstatSync } from 'node:fs'
import { resolve } from 'node:path'
import { PassThrough } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createGunzip } from 'node:zlib'
import { FoundryError, isFoundryError } from '@src/core'
import {
	DEFAULT_ARCHIVE_ENTRIES,
	DEFAULT_ARCHIVE_ENTRY_BYTES,
	DEFAULT_ARCHIVE_RATIO_LIMIT,
	DEFAULT_ARCHIVE_STREAM_CHUNK,
	DEFAULT_TAR_METADATA_BYTES,
	TAR_BLOCK_BYTES,
} from '../constants.js'
import { assertNoSymlinkPath } from '../helpers.js'
import { parsePAXHeaderRecords, parseTarHeaderBlock } from '../parsers.js'
import {
	isArchiveLimitCount,
	isArchiveRatioLimit,
	isSafeArchiveMember,
	isTarByteQueue,
} from '../validators.js'
import { TarByteQueue } from './TarByteQueue.js'

/**
 * Streams verified `.tar.gz`/`.tgz` entries incrementally using per-instance `#` state across awaits and yields.
 *
 * @example
 * ```ts
 * import { TarArchiveStream } from '@orkestrel/foundry/server'
 *
 * const stream = new TarArchiveStream('/tmp/sample.tar.gz', { limits: { entries: 64 } })
 * typeof stream.iterate // 'function'
 * ```
 */
export class TarArchiveStream implements TarArchiveStreamInterface {
	readonly #path: string
	readonly #queue: TarByteQueueInterface
	readonly #maxEntries: number
	readonly #maxEntryBytes: number
	readonly #maxTotalBytes: number
	readonly #maxRatio: number
	#started = false
	#mode: 'header' | 'payload' | 'padding' | 'done' = 'header'
	#zeroBlocks = 0
	#totalDecompressed = 0
	#entriesSeen = 0
	#padBytes = 0
	#remaining = 0
	#entryPending = false
	#activePath = ''
	#currentHeader: TarEntryHeader | undefined = undefined
	#nextLongName: string | undefined = undefined
	#nextLongLink: string | undefined = undefined
	#nextPAX: ReadonlyMap<string, string> | undefined = undefined
	#globalPAX: ReadonlyMap<string, string> | undefined = undefined

	/** Creates a single-use TAR archive stream bound to `archivePath` and validated limits. */
	constructor(archivePath: string, options?: TarArchiveStreamOptions) {
		if (!isString(archivePath) || archivePath.trim().length === 0 || /\p{Cc}/u.test(archivePath)) {
			throw new FoundryError('TAR archive stream requires a non-empty archive path.', {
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
				queue: optionalOption(isTarByteQueue),
			},
			{
				door: 'TarArchiveStream',
				refuse: (fault) =>
					new FoundryError(optionFaultToError(fault).message, {
						code: 'ARCHIVE',
						context: { key: fault.key, reason: fault.reason },
					}),
			},
		)
		this.#path = resolve(archivePath)
		this.#queue = resolved.queue ?? new TarByteQueue()
		this.#maxEntries = resolved.limits.entries
		this.#maxEntryBytes = resolved.limits.entry
		this.#maxTotalBytes = resolved.limits.total
		this.#maxRatio = resolved.limits.ratio
	}

	/** Iterates decoded TAR archive entries with full regular-file payloads bounded by `limits.entry`. */
	async *iterate(): AsyncGenerator<TarArchiveItem> {
		for await (const frame of this.#iterateFrames('item', DEFAULT_ARCHIVE_STREAM_CHUNK)) {
			if (frame.item !== undefined) {
				yield frame.item
			}
		}
	}

	/** Lists TAR archive entries while skipping regular-file payloads in `O(1)` memory. */
	async *entries(): AsyncGenerator<ArchiveEntry> {
		for await (const frame of this.#iterateFrames('entry', DEFAULT_ARCHIVE_STREAM_CHUNK)) {
			if (frame.entry !== undefined) {
				yield frame.entry
			}
		}
	}

	/** Streams regular-file payloads in bounded chunks (`O(1)` memory). */
	async *stream(options?: ArchiveStreamOptions): AsyncGenerator<ArchiveStreamChunk> {
		const chunkSize = options?.chunk ?? DEFAULT_ARCHIVE_STREAM_CHUNK
		if (!isSafeInteger(chunkSize) || chunkSize < 1 || chunkSize > 16 * 1024 * 1024) {
			throw new FoundryError('Archive stream chunk size must sit between 1 byte and 16 MiB.', {
				code: 'ARCHIVE',
			})
		}
		for await (const frame of this.#iterateFrames('chunk', chunkSize)) {
			if (frame.chunk !== undefined) {
				yield frame.chunk
			}
		}
	}

	async *#iterateFrames(
		delivery: 'item' | 'entry' | 'chunk',
		chunkSize: number,
	): AsyncGenerator<{
		readonly item?: TarArchiveItem
		readonly entry?: ArchiveEntry
		readonly chunk?: ArchiveStreamChunk
	}> {
		if (this.#started) {
			throw new FoundryError(`TarArchiveStream for "${this.#path}" cannot be iterated twice.`, {
				code: 'ARCHIVE',
			})
		}
		this.#started = true
		const symOutcome = attempt(() => assertNoSymlinkPath(this.#path))
		if (!symOutcome.success) {
			throw new FoundryError(`Refused symlinked tar archive path "${this.#path}".`, {
				code: 'ARCHIVE',
				cause: symOutcome.error,
			})
		}
		const statOutcome = attempt(() => lstatSync(this.#path))
		if (!statOutcome.success || statOutcome.value.isSymbolicLink() || !statOutcome.value.isFile()) {
			throw new FoundryError(
				`Failed opening tar archive "${this.#path}": ${!statOutcome.success && statOutcome.error instanceof Error ? statOutcome.error.message : 'missing or non-regular file'}`,
				{ code: 'ARCHIVE', ...(statOutcome.success ? {} : { cause: statOutcome.error }) },
			)
		}
		const compressedSize = statOutcome.value.size
		const ioChunk = Math.max(1024, chunkSize)
		const readStream = createReadStream(this.#path, { highWaterMark: ioChunk })
		const gunzip = createGunzip({ chunkSize: ioChunk })
		const pass = new PassThrough()
		const abort = new AbortController()
		const pipeResultPromise = settle(() =>
			pipeline(readStream, gunzip, pass, { signal: abort.signal }),
		)

		try {
			for await (const rawChunk of pass) {
				const chunkBuf = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk)
				this.#totalDecompressed += chunkBuf.length
				if (
					this.#totalDecompressed > this.#maxTotalBytes ||
					this.#totalDecompressed > Math.max(1024 * 1024, compressedSize * this.#maxRatio)
				) {
					throw new FoundryError(
						`Decompressed tar.gz exceeded safe limit (${String(this.#maxTotalBytes)} bytes / ${String(this.#maxRatio)}x ratio).`,
						{ code: 'ARCHIVE' },
					)
				}
				if (this.#mode === 'done') {
					continue
				}
				this.#queue.push(chunkBuf)

				while (true) {
					if (this.#mode === 'header') {
						const headerBlock = this.#queue.take(TAR_BLOCK_BYTES)
						if (headerBlock === undefined) break
						if (headerBlock.every((byte) => byte === 0)) {
							this.#zeroBlocks += 1
							if (this.#zeroBlocks >= 2) {
								this.#mode = 'done'
								this.#queue.skip(this.#queue.length)
								break
							}
							continue
						}
						this.#zeroBlocks = 0
						const parsed = parseTarHeaderBlock(headerBlock)
						if (parsed === undefined) {
							throw new FoundryError('Malformed or checksum-invalid tar header block.', {
								code: 'ARCHIVE',
							})
						}
						const isMetadata =
							parsed.category === 'x' ||
							parsed.category === 'g' ||
							parsed.category === 'L' ||
							parsed.category === 'K'
						const paxSizeRaw = isMetadata
							? undefined
							: (this.#nextPAX?.get('size') ?? this.#globalPAX?.get('size'))
						if (paxSizeRaw !== undefined && !/^\d+$/u.test(paxSizeRaw)) {
							throw new FoundryError(
								`Malformed PAX size "${paxSizeRaw}" on tar entry "${parsed.name}".`,
								{ code: 'ARCHIVE' },
							)
						}
						const resolvedSize =
							paxSizeRaw !== undefined ? Number.parseInt(paxSizeRaw, 10) : parsed.size
						const sizeCap = isMetadata
							? Math.min(this.#maxEntryBytes, DEFAULT_TAR_METADATA_BYTES)
							: this.#maxEntryBytes
						if (!Number.isSafeInteger(resolvedSize) || resolvedSize < 0 || resolvedSize > sizeCap) {
							throw new FoundryError(
								`Archive tar entry "${parsed.name}" exceeds size cap ${String(sizeCap)}.`,
								{ code: 'ARCHIVE' },
							)
						}
						this.#currentHeader = Object.freeze({
							name: parsed.name,
							size: resolvedSize,
							category: parsed.category,
							link: parsed.link,
						})
						this.#padBytes = (TAR_BLOCK_BYTES - (resolvedSize % TAR_BLOCK_BYTES)) % TAR_BLOCK_BYTES
						this.#remaining = resolvedSize
						this.#entryPending = !isMetadata
						this.#activePath = ''
						this.#mode = 'payload'
					}

					if (this.#mode === 'payload') {
						const hdr = this.#currentHeader
						if (hdr === undefined) break

						if (
							hdr.category === 'x' ||
							hdr.category === 'g' ||
							hdr.category === 'L' ||
							hdr.category === 'K'
						) {
							const metaBuf = this.#queue.take(hdr.size)
							if (metaBuf === undefined) break
							const metaPayload = new Uint8Array(metaBuf)
							this.#remaining = 0
							this.#mode = this.#padBytes > 0 ? 'padding' : 'header'
							if (hdr.category === 'x') {
								const pax = parsePAXHeaderRecords(metaPayload)
								if (pax === undefined) {
									throw new FoundryError('Malformed PAX header record byte length.', {
										code: 'ARCHIVE',
									})
								}
								this.#nextPAX = pax
							} else if (hdr.category === 'g') {
								const pax = parsePAXHeaderRecords(metaPayload)
								if (pax === undefined) {
									throw new FoundryError('Malformed PAX global header record byte length.', {
										code: 'ARCHIVE',
									})
								}
								const merged = new Map(this.#globalPAX)
								for (const [k, v] of pax) {
									if (v.length === 0) {
										merged.delete(k)
									} else {
										merged.set(k, v)
									}
								}
								this.#globalPAX = merged
							} else if (hdr.category === 'L') {
								const endZero = metaPayload.indexOf(0)
								const nameSlice = endZero >= 0 ? metaPayload.subarray(0, endZero) : metaPayload
								this.#nextLongName = Buffer.from(nameSlice).toString('utf8')
							} else {
								const endZero = metaPayload.indexOf(0)
								const linkSlice = endZero >= 0 ? metaPayload.subarray(0, endZero) : metaPayload
								this.#nextLongLink = Buffer.from(linkSlice).toString('utf8')
							}
							this.#currentHeader = undefined
						} else {
							if (this.#entryPending) {
								const finalPath =
									this.#nextPAX?.get('path') ??
									this.#nextLongName ??
									this.#globalPAX?.get('path') ??
									hdr.name
								const finalLink = this.#nextPAX?.get('linkpath') ?? this.#nextLongLink ?? hdr.link
								this.#nextPAX = undefined
								this.#nextLongName = undefined
								this.#nextLongLink = undefined
								this.#entryPending = false

								if (!isSafeArchiveMember(finalPath)) {
									throw new FoundryError(`Refused unsafe tar path "${finalPath}".`, {
										code: 'ARCHIVE',
										context: { path: finalPath },
									})
								}
								if (
									(hdr.category === '1' || hdr.category === '2') &&
									finalLink.length > 0 &&
									!isSafeArchiveMember(finalLink)
								) {
									throw new FoundryError(`Refused unsafe tar link target "${finalLink}".`, {
										code: 'ARCHIVE',
									})
								}
								const isRegular =
									hdr.category !== '5' &&
									!finalPath.endsWith('/') &&
									(hdr.category === '0' || hdr.category === '\0')
								if (isRegular) {
									this.#entriesSeen += 1
									if (this.#entriesSeen > this.#maxEntries) {
										throw new FoundryError('Archive exceeded maximum entry limit.', {
											code: 'ARCHIVE',
										})
									}
									this.#activePath = finalPath
									if (delivery === 'entry') {
										yield {
											entry: Object.freeze({
												path: finalPath,
												bytes: Object.freeze({ compressed: hdr.size, raw: hdr.size }),
											}),
										}
									} else if (delivery === 'chunk' && hdr.size === 0) {
										yield {
											chunk: Object.freeze({
												path: finalPath,
												bytes: new Uint8Array(0),
												done: true,
											}),
										}
									}
								}
							}

							if (delivery === 'item') {
								const payloadBuf = this.#queue.take(hdr.size)
								if (payloadBuf === undefined) break
								const payload = new Uint8Array(payloadBuf)
								this.#remaining = 0
								const emitPath = this.#activePath
								this.#activePath = ''
								this.#currentHeader = undefined
								this.#mode = this.#padBytes > 0 ? 'padding' : 'header'
								if (emitPath.length > 0) {
									yield {
										item: {
											entry: Object.freeze({
												path: emitPath,
												bytes: Object.freeze({ compressed: hdr.size, raw: hdr.size }),
											}),
											bytes: payload,
										},
									}
								}
							} else if (delivery === 'entry' || this.#activePath.length === 0) {
								const skipBytes = Math.min(this.#remaining, this.#queue.length)
								if (skipBytes > 0) {
									this.#queue.skip(skipBytes)
									this.#remaining -= skipBytes
								}
								if (this.#remaining > 0) break
								this.#activePath = ''
								this.#currentHeader = undefined
								this.#mode = this.#padBytes > 0 ? 'padding' : 'header'
							} else if (this.#remaining === 0) {
								this.#activePath = ''
								this.#currentHeader = undefined
								this.#mode = this.#padBytes > 0 ? 'padding' : 'header'
							} else {
								const step = Math.min(this.#remaining, chunkSize, this.#queue.length)
								if (step === 0) break
								const sliceBuf = this.#queue.take(step)
								if (sliceBuf === undefined) break
								this.#remaining -= step
								yield {
									chunk: Object.freeze({
										path: this.#activePath,
										bytes: new Uint8Array(sliceBuf),
										done: false,
									}),
								}
								if (this.#remaining === 0) {
									const donePath = this.#activePath
									this.#activePath = ''
									this.#currentHeader = undefined
									this.#mode = this.#padBytes > 0 ? 'padding' : 'header'
									yield {
										chunk: Object.freeze({
											path: donePath,
											bytes: new Uint8Array(0),
											done: true,
										}),
									}
								}
							}
						}
					}

					if (this.#mode === 'padding') {
						if (!this.#queue.skip(this.#padBytes)) break
						this.#padBytes = 0
						this.#mode = 'header'
					}
				}
			}

			if (this.#mode === 'payload') {
				throw new FoundryError('Truncated tar archive entry payload.', { code: 'ARCHIVE' })
			}
			if (this.#mode === 'padding') {
				throw new FoundryError('Truncated tar archive padding block.', { code: 'ARCHIVE' })
			}
			if (this.#queue.length > 0) {
				throw new FoundryError('Truncated tar archive trailing header block.', { code: 'ARCHIVE' })
			}
			if (this.#mode !== 'done') {
				throw new FoundryError('Truncated tar archive missing end-of-archive zero blocks.', {
					code: 'ARCHIVE',
				})
			}
			const pipeOutcome = await pipeResultPromise
			if (!pipeOutcome.success) {
				throw pipeOutcome.error
			}
		} catch (error) {
			if (isFoundryError(error)) throw error
			throw new FoundryError(
				`Failed streaming tar archive "${this.#path}": ${error instanceof Error ? error.message : String(error)}`,
				{ code: 'ARCHIVE', cause: error },
			)
		} finally {
			abort.abort()
			readStream.destroy()
			gunzip.destroy()
			pass.destroy()
			await pipeResultPromise
		}
	}
}
