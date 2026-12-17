import type { LakeShardRow } from '@src/core'
import type {
	ShardStoreInterface,
	ShardStoreOptions,
	ShardWriteOptions,
	ShardWriteResult,
} from '../types.js'
import {
	attempt,
	defaultOption,
	isBoolean,
	isRecord,
	isString,
	optionFaultToError,
	resolveOptions,
	settle,
} from '@orkestrel/contract'
import { createNDJSONParser } from '@orkestrel/ndjson'
import { createReadStream, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { PassThrough } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createZstdDecompress } from 'node:zlib'
import { FOUNDRY_SHARD_RAW_BYTES, FoundryError, isFoundryError, parseFoundryValue } from '@src/core'
import { DEFAULT_ZSTD_LEVEL } from '../constants.js'
import { assertNoSymlinkPath, drainByteQueueLines, requireShardRow } from '../helpers.js'
import { isShardLimit, isZstdLevel } from '../validators.js'
import { ShardWriter } from './ShardWriter.js'
import { TarByteQueue } from './TarByteQueue.js'

/**
 * Writes and streams rotated `.jsonl` and `.jsonl.zst` shards using strict `\n` NDJSON framing.
 */
export class ShardStore implements ShardStoreInterface {
	readonly #limit: number
	readonly #compress: boolean
	readonly #level: number

	/** Creates a sharded storage adapter with validated rotation ceiling and compression defaults. */
	constructor(options?: ShardStoreOptions) {
		const resolved = resolveOptions(
			options ?? {},
			{
				limit: defaultOption(isShardLimit, FOUNDRY_SHARD_RAW_BYTES),
				compress: defaultOption(isBoolean, true),
				level: defaultOption(isZstdLevel, DEFAULT_ZSTD_LEVEL),
			},
			{
				door: 'ShardStore',
				refuse: (fault) =>
					new FoundryError(optionFaultToError(fault).message, {
						code: 'ARCHIVE',
						context: { key: fault.key, reason: fault.reason },
					}),
			},
		)
		this.#limit = resolved.limit
		this.#compress = resolved.compress
		this.#level = resolved.level
	}

	/** Streams shard rows into rotated files returning finalized descriptors and byte offsets. */
	async write(
		directory: string,
		rows: AsyncIterable<LakeShardRow> | Iterable<LakeShardRow>,
		options: ShardWriteOptions,
	): Promise<ShardWriteResult> {
		if (!isString(directory) || directory.trim().length === 0 || /\p{Cc}/u.test(directory)) {
			throw new FoundryError('ShardStore.write requires a non-empty target directory.', {
				code: 'ARCHIVE',
			})
		}
		const resolvedDir = resolve(directory)
		assertNoSymlinkPath(resolvedDir)
		const writer = new ShardWriter({
			directory,
			release: options.release,
			zone: options.zone,
			limit: options.limit ?? this.#limit,
			compress: options.compress ?? this.#compress,
			level: options.level ?? this.#level,
			...(options.prefix === undefined ? {} : { prefix: options.prefix }),
			...(options.locate === undefined ? {} : { locate: options.locate }),
		})
		try {
			for await (const row of rows) {
				await writer.write(row)
			}
			return await writer.finish()
		} catch (error) {
			writer.abort()
			throw error
		}
	}

	/** Lazily iterates strictly `\n`-delimited `LakeShardRow` entries from `.jsonl` or `.jsonl.zst`. */
	async *read(shardPath: string): AsyncGenerator<LakeShardRow> {
		if (!isString(shardPath) || shardPath.trim().length === 0 || /\p{Cc}/u.test(shardPath)) {
			throw new FoundryError('ShardStore.read requires a non-empty shard path.', {
				code: 'ARCHIVE',
			})
		}
		const full = resolve(shardPath)
		const symOutcome = attempt(() => {
			assertNoSymlinkPath(full)
			if (!statSync(full).isFile()) {
				throw new FoundryError(`Shard path "${full}" is not a regular file.`, { code: 'ARCHIVE' })
			}
		})
		if (!symOutcome.success) {
			throw new FoundryError(
				symOutcome.error instanceof Error ? symOutcome.error.message : String(symOutcome.error),
				{ code: 'ARCHIVE', cause: symOutcome.error },
			)
		}
		const isCompressed = full.toLowerCase().endsWith('.zst')
		const rawStream = createReadStream(full)
		const decompress = isCompressed ? createZstdDecompress() : undefined
		const pass = isCompressed ? new PassThrough() : undefined
		const abort = isCompressed ? new AbortController() : undefined
		const pipeResultPromise =
			decompress !== undefined && pass !== undefined && abort !== undefined
				? settle(() => pipeline(rawStream, decompress, pass, { signal: abort.signal }))
				: Promise.resolve({ success: true, value: undefined } as const)

		const source = pass ?? rawStream
		const decoder = new TextDecoder('utf-8', { fatal: true })
		const parser = createNDJSONParser({ strict: true })
		const pendingBytes = new TarByteQueue()

		try {
			for await (const chunk of source) {
				const bytes = Buffer.isBuffer(chunk)
					? chunk
					: Buffer.from(chunk instanceof Uint8Array ? chunk : String(chunk))
				for (const lineBuf of drainByteQueueLines(pendingBytes, bytes)) {
					const lineText = decoder.decode(lineBuf)
					for (const entry of parser.parse(`${lineText}\n`)) {
						if (!isRecord(entry) || parseFoundryValue(lineText.trim(), isRecord) === undefined) {
							throw new FoundryError(`Malformed shard row in "${full}".`, { code: 'ARCHIVE' })
						}
						yield requireShardRow(entry, full)
					}
				}
			}
			if (pendingBytes.length > 0) {
				const trailingText = decoder.decode(pendingBytes.take(pendingBytes.length))
				for (const entry of [...parser.parse(trailingText), ...parser.flush()]) {
					if (
						!isRecord(entry) ||
						(trailingText.trim().length > 0 &&
							parseFoundryValue(trailingText.trim(), isRecord) === undefined)
					) {
						throw new FoundryError(`Malformed trailing shard row in "${full}".`, {
							code: 'ARCHIVE',
						})
					}
					yield requireShardRow(entry, full)
				}
			} else {
				for (const entry of parser.flush()) {
					if (!isRecord(entry)) {
						throw new FoundryError(`Malformed trailing shard row in "${full}".`, {
							code: 'ARCHIVE',
						})
					}
					yield requireShardRow(entry, full)
				}
			}
			const pipeOutcome = await pipeResultPromise
			if (!pipeOutcome.success) {
				throw pipeOutcome.error
			}
		} catch (error) {
			if (isFoundryError(error)) throw error
			throw new FoundryError(
				`Failed streaming shard "${full}": ${error instanceof Error ? error.message : String(error)}`,
				{ code: 'ARCHIVE', cause: error },
			)
		} finally {
			abort?.abort()
			rawStream.destroy()
			decompress?.destroy()
			pass?.destroy()
			await pipeResultPromise
		}
	}
}
