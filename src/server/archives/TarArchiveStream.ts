import type {
	TarArchiveItem,
	TarArchiveStreamInterface,
	TarArchiveStreamOptions,
	TarByteQueueInterface,
	TarEntryHeader,
} from '../types.js'
import { optionalOption, optionFaultToError, resolveOptions, settle } from '@orkestrel/contract'
import { createReadStream, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { PassThrough } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createGunzip } from 'node:zlib'
import { FoundryError, isFoundryNonEmptyText } from '@src/core'
import {
	DEFAULT_ARCHIVE_ENTRIES,
	DEFAULT_ARCHIVE_ENTRY_BYTES,
	DEFAULT_ARCHIVE_RATIO_LIMIT,
	TAR_BLOCK_BYTES,
} from '../constants.js'
import { parsePAXHeaderRecords, parseTarHeaderBlock } from '../parsers.js'
import { isArchiveReaderLimits, isSafeArchiveMember, isTarByteQueue } from '../validators.js'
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
	#currentHeader: TarEntryHeader | undefined = undefined
	#nextLongName: string | undefined = undefined
	#nextLongLink: string | undefined = undefined
	#nextPax: ReadonlyMap<string, string> | undefined = undefined
	#globalPax: ReadonlyMap<string, string> | undefined = undefined

	/** Creates a single-use TAR archive stream bound to `archivePath` and validated limits. */
	constructor(archivePath: string, options?: TarArchiveStreamOptions) {
		if (!isFoundryNonEmptyText(archivePath)) {
			throw new FoundryError('TAR archive stream requires a non-empty archive path.', {
				code: 'ARCHIVE',
			})
		}
		const resolved = resolveOptions(
			options ?? {},
			{
				limits: optionalOption(isArchiveReaderLimits),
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
		this.#maxEntries = resolved.limits?.entries ?? DEFAULT_ARCHIVE_ENTRIES
		this.#maxEntryBytes = resolved.limits?.entry ?? DEFAULT_ARCHIVE_ENTRY_BYTES
		this.#maxTotalBytes = resolved.limits?.total ?? DEFAULT_ARCHIVE_ENTRY_BYTES * 8
		this.#maxRatio = resolved.limits?.ratio ?? DEFAULT_ARCHIVE_RATIO_LIMIT
	}

	/** Iterates decoded TAR archive entries safely under bounded memory and size limits. */
	async *iterate(): AsyncGenerator<TarArchiveItem> {
		if (this.#started) {
			throw new FoundryError(`TarArchiveStream for "${this.#path}" cannot be iterated twice.`, {
				code: 'ARCHIVE',
			})
		}
		this.#started = true
		const compressedSize = statSync(this.#path).size
		const readStream = createReadStream(this.#path)
		const gunzip = createGunzip()
		const pass = new PassThrough()
		const pipeResultPromise = settle(() => pipeline(readStream, gunzip, pass))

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
						const paxSizeRaw = this.#nextPax?.get('size') ?? this.#globalPax?.get('size')
						const resolvedSize =
							paxSizeRaw !== undefined && /^\d+$/u.test(paxSizeRaw)
								? Number.parseInt(paxSizeRaw, 10)
								: parsed.size
						if (
							!Number.isSafeInteger(resolvedSize) ||
							resolvedSize < 0 ||
							resolvedSize > this.#maxEntryBytes
						) {
							throw new FoundryError(
								`Archive tar entry "${parsed.name}" exceeds size cap ${String(this.#maxEntryBytes)}.`,
								{ code: 'ARCHIVE' },
							)
						}
						this.#currentHeader = Object.freeze({
							name: parsed.name,
							size: resolvedSize,
							typeFlag: parsed.typeFlag,
							linkName: parsed.linkName,
						})
						this.#padBytes = (TAR_BLOCK_BYTES - (resolvedSize % TAR_BLOCK_BYTES)) % TAR_BLOCK_BYTES
						this.#mode = 'payload'
					}

					if (this.#mode === 'payload') {
						const hdr = this.#currentHeader
						if (hdr === undefined) break
						const payloadBuf = this.#queue.take(hdr.size)
						if (payloadBuf === undefined) break
						const payload = new Uint8Array(payloadBuf)
						this.#mode = this.#padBytes > 0 ? 'padding' : 'header'

						if (hdr.typeFlag === 'x') {
							const pax = parsePAXHeaderRecords(payload)
							if (pax === undefined) {
								throw new FoundryError('Malformed PAX header record byte length.', {
									code: 'ARCHIVE',
								})
							}
							this.#nextPax = pax
						} else if (hdr.typeFlag === 'g') {
							const pax = parsePAXHeaderRecords(payload)
							if (pax === undefined) {
								throw new FoundryError('Malformed PAX global header record byte length.', {
									code: 'ARCHIVE',
								})
							}
							this.#globalPax = pax
						} else if (hdr.typeFlag === 'L') {
							const endZero = payload.indexOf(0)
							const nameSlice = endZero >= 0 ? payload.subarray(0, endZero) : payload
							this.#nextLongName = Buffer.from(nameSlice).toString('utf8')
						} else if (hdr.typeFlag === 'K') {
							const endZero = payload.indexOf(0)
							const linkSlice = endZero >= 0 ? payload.subarray(0, endZero) : payload
							this.#nextLongLink = Buffer.from(linkSlice).toString('utf8')
						} else {
							const finalPath =
								this.#nextPax?.get('path') ??
								this.#nextLongName ??
								this.#globalPax?.get('path') ??
								hdr.name
							const finalLink = this.#nextPax?.get('linkpath') ?? this.#nextLongLink ?? hdr.linkName
							this.#nextPax = undefined
							this.#nextLongName = undefined
							this.#nextLongLink = undefined

							if (!isSafeArchiveMember(finalPath)) {
								throw new FoundryError(`Refused unsafe tar path "${finalPath}".`, {
									code: 'ARCHIVE',
									context: { path: finalPath },
								})
							}
							if (
								(hdr.typeFlag === '1' || hdr.typeFlag === '2') &&
								finalLink.length > 0 &&
								!isSafeArchiveMember(finalLink)
							) {
								throw new FoundryError(`Refused unsafe tar link target "${finalLink}".`, {
									code: 'ARCHIVE',
								})
							}
							if (
								hdr.typeFlag !== '5' &&
								!finalPath.endsWith('/') &&
								(hdr.typeFlag === '0' || hdr.typeFlag === '\0')
							) {
								this.#entriesSeen += 1
								if (this.#entriesSeen > this.#maxEntries) {
									throw new FoundryError('Archive exceeded maximum entry limit.', {
										code: 'ARCHIVE',
									})
								}
								yield {
									entry: Object.freeze({
										path: finalPath,
										bytes: Object.freeze({ compressed: hdr.size, raw: hdr.size }),
									}),
									bytes: payload,
								}
							}
						}
						this.#currentHeader = undefined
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
			const pipeOutcome = await pipeResultPromise
			if (!pipeOutcome.success) {
				throw pipeOutcome.error
			}
		} catch (error) {
			if (error instanceof FoundryError) throw error
			throw new FoundryError(
				`Failed streaming tar archive "${this.#path}": ${error instanceof Error ? error.message : String(error)}`,
				{ code: 'ARCHIVE', cause: error },
			)
		} finally {
			readStream.destroy()
			gunzip.destroy()
			pass.destroy()
			await pipeResultPromise
		}
	}
}
