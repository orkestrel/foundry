import type {
	ArchiveEntry,
	ArchivePayload,
	ArchiveReaderInterface,
	ArchiveReaderOptions,
	ArchiveStreamChunk,
	ArchiveStreamOptions,
} from '../types.js'
import {
	attempt,
	defaultOption,
	groupOption,
	isSafeInteger,
	isString,
	optionFaultToError,
	resolveOptions,
} from '@orkestrel/contract'
import { resolve } from 'node:path'
import { FoundryError } from '@src/core'
import {
	DEFAULT_ARCHIVE_ENTRIES,
	DEFAULT_ARCHIVE_ENTRY_BYTES,
	DEFAULT_ARCHIVE_RATIO_LIMIT,
	DEFAULT_ARCHIVE_STREAM_CHUNK,
} from '../constants.js'
import { createTarByteQueue } from '../factories.js'
import { assertNoSymlinkPath } from '../helpers.js'
import { isArchiveLimitCount, isArchiveRatioLimit } from '../validators.js'
import { TarArchiveStream } from './TarArchiveStream.js'
import { ZipArchiveStream } from './ZipArchiveStream.js'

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
				limits: groupOption({
					entries: defaultOption(isArchiveLimitCount, DEFAULT_ARCHIVE_ENTRIES),
					entry: defaultOption(isArchiveLimitCount, DEFAULT_ARCHIVE_ENTRY_BYTES),
					total: defaultOption(isArchiveLimitCount, DEFAULT_ARCHIVE_ENTRY_BYTES * 8),
					ratio: defaultOption(isArchiveRatioLimit, DEFAULT_ARCHIVE_RATIO_LIMIT),
				}),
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
		this.#maxEntries = resolved.limits.entries
		this.#maxEntryBytes = resolved.limits.entry
		this.#maxTotalBytes = resolved.limits.total
		this.#maxRatio = resolved.limits.ratio
	}

	/** Lists validated non-directory member entries inside a `.zip` or `.tar.gz`/`.tgz` archive in `O(1)` memory. */
	async list(archivePath: string): Promise<readonly ArchiveEntry[]> {
		const full = this.#resolveArchivePath(archivePath)
		const lower = full.toLowerCase()
		const limits = {
			entries: this.#maxEntries,
			entry: this.#maxEntryBytes,
			total: this.#maxTotalBytes,
			ratio: this.#maxRatio,
		}
		const entries: ArchiveEntry[] = []
		if (lower.endsWith('.tar.gz') || lower.endsWith('.tgz')) {
			const tarStream = new TarArchiveStream(full, { limits, queue: createTarByteQueue() })
			for await (const entry of tarStream.entries()) {
				entries.push(entry)
			}
			return Object.freeze(entries)
		}
		const zipStream = new ZipArchiveStream(full, { limits })
		for await (const entry of zipStream.entries()) {
			entries.push(entry)
		}
		return Object.freeze(entries)
	}

	/** Materializes validated archive member payloads one entry at a time under `limits.entry`. */
	async *extract(archivePath: string): AsyncGenerator<ArchivePayload> {
		const full = this.#resolveArchivePath(archivePath)
		const lower = full.toLowerCase()
		const limits = {
			entries: this.#maxEntries,
			entry: this.#maxEntryBytes,
			total: this.#maxTotalBytes,
			ratio: this.#maxRatio,
		}
		if (lower.endsWith('.tar.gz') || lower.endsWith('.tgz')) {
			const tarStream = new TarArchiveStream(full, { limits, queue: createTarByteQueue() })
			for await (const entry of tarStream.iterate()) {
				if (entry.bytes !== undefined) {
					yield Object.freeze({ path: entry.entry.path, bytes: entry.bytes })
				}
			}
			return
		}
		const zipStream = new ZipArchiveStream(full, { limits })
		yield* zipStream.iterate()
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
		const full = this.#resolveArchivePath(archivePath)
		const lower = full.toLowerCase()
		const limits = {
			entries: this.#maxEntries,
			entry: this.#maxEntryBytes,
			total: this.#maxTotalBytes,
			ratio: this.#maxRatio,
		}
		if (lower.endsWith('.tar.gz') || lower.endsWith('.tgz')) {
			const tarStream = new TarArchiveStream(full, { limits, queue: createTarByteQueue() })
			yield* tarStream.stream({ chunk: chunkSize })
			return
		}
		const zipStream = new ZipArchiveStream(full, { limits })
		yield* zipStream.stream({ chunk: chunkSize })
	}

	#resolveArchivePath(archivePath: string): string {
		if (!isString(archivePath) || archivePath.trim().length === 0 || /\p{Cc}/u.test(archivePath)) {
			throw new FoundryError('ArchiveReader requires a non-empty archive path.', {
				code: 'ARCHIVE',
			})
		}
		const full = resolve(archivePath)
		const symOutcome = attempt(() => assertNoSymlinkPath(full))
		if (!symOutcome.success) {
			throw new FoundryError(`Refused symlinked archive path "${full}".`, {
				code: 'ARCHIVE',
				cause: symOutcome.error,
			})
		}
		return full
	}
}
