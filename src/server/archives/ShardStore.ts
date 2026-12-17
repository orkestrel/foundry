import type { LakeShard, LakeShardRow } from '@src/core'
import type {
	ShardRowLocation,
	ShardStoreInterface,
	ShardStoreOptions,
	ShardWriteOptions,
	ShardWriteResult,
} from '../types.js'
import {
	defaultOption,
	isBoolean,
	isRecord,
	optionFaultToError,
	resolveOptions,
	settle,
} from '@orkestrel/contract'
import { UTF8_ENCODER } from '@orkestrel/infer'
import { createNDJSONParser } from '@orkestrel/ndjson'
import { createHash } from 'node:crypto'
import {
	closeSync,
	createReadStream,
	createWriteStream,
	existsSync,
	mkdirSync,
	openSync,
	renameSync,
	rmSync,
	statSync,
	writeSync,
} from 'node:fs'
import { resolve } from 'node:path'
import { PassThrough, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { constants as zlibConstants, createZstdCompress, createZstdDecompress } from 'node:zlib'
import { FOUNDRY_SHARD_RAW_BYTES, FoundryError } from '@src/core'
import { DEFAULT_ZSTD_LEVEL } from '../constants.js'
import { parseShardRowObject } from '../parsers.js'
import { isShardLimit, isZstdLevel } from '../validators.js'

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
		const targetDir = resolve(directory)
		if (!existsSync(targetDir)) mkdirSync(targetDir, { recursive: true })
		const prefix = options.prefix ?? options.zone
		const limit = options.limit ?? this.#limit
		const compress = options.compress ?? this.#compress
		const level = options.level ?? this.#level
		if (!isShardLimit(limit)) {
			throw new FoundryError('Shard write limit must be a positive safe integer.', {
				code: 'ARCHIVE',
			})
		}
		if (!isZstdLevel(level)) {
			throw new FoundryError('Shard Zstandard compression level must be in [1, 22].', {
				code: 'ARCHIVE',
			})
		}

		const shards: LakeShard[] = []
		const locations: ShardRowLocation[] = []
		const active: {
			handle:
				| {
						readonly index: number
						readonly id: string
						readonly fileName: string
						readonly rawTempPath: string
						readonly fd: number
						readonly rawHash: ReturnType<typeof createHash>
						readonly tally: { rows: number; bytesRaw: number }
						closed: boolean
				  }
				| undefined
			nextIndex: number
		} = {
			handle: undefined,
			nextIndex: 0,
		}

		try {
			for await (const row of rows) {
				const encodedLine = `${JSON.stringify(row)}\n`
				const lineBytes = UTF8_ENCODER.encode(encodedLine)
				if (
					active.handle !== undefined &&
					active.handle.tally.rows > 0 &&
					active.handle.tally.bytesRaw + lineBytes.length > limit
				) {
					const closing = active.handle
					active.handle = undefined
					shards.push(await this.#finalize(closing, targetDir, options, compress, level))
				}
				if (active.handle === undefined) {
					active.handle = this.#openNext(targetDir, prefix, active.nextIndex)
					active.nextIndex += 1
				}
				const handle = active.handle
				const offset = handle.tally.bytesRaw
				const line = handle.tally.rows + 1
				writeSync(handle.fd, lineBytes)
				handle.rawHash.update(lineBytes)
				handle.tally.rows += 1
				handle.tally.bytesRaw += lineBytes.length
				const location: ShardRowLocation = Object.freeze({
					record: row.record,
					shard: handle.id,
					line,
					offset,
					length: lineBytes.length,
				})
				if (options.locate !== undefined) {
					options.locate(location)
				} else {
					locations.push(location)
				}
			}

			if (active.handle !== undefined && active.handle.tally.rows > 0) {
				const closing = active.handle
				active.handle = undefined
				shards.push(await this.#finalize(closing, targetDir, options, compress, level))
			} else if (active.handle !== undefined) {
				const trailing = active.handle
				active.handle = undefined
				if (!trailing.closed) {
					trailing.closed = true
					closeSync(trailing.fd)
				}
				rmSync(trailing.rawTempPath, { force: true })
			}

			return Object.freeze({
				shards: Object.freeze(shards),
				locations: Object.freeze(locations),
			})
		} finally {
			if (active.handle !== undefined) {
				if (!active.handle.closed) {
					active.handle.closed = true
					closeSync(active.handle.fd)
				}
				rmSync(active.handle.rawTempPath, { force: true })
			}
		}
	}

	/** Lazily iterates strictly `\n`-delimited `LakeShardRow` entries from `.jsonl` or `.jsonl.zst`. */
	async *read(shardPath: string): AsyncGenerator<LakeShardRow> {
		const full = resolve(shardPath)
		const isCompressed = full.toLowerCase().endsWith('.zst')
		const rawStream = createReadStream(full)
		const decompress = isCompressed ? createZstdDecompress() : undefined
		const pass = isCompressed ? new PassThrough() : undefined
		const streamState = { aborted: false }
		const pipeResultPromise =
			decompress !== undefined && pass !== undefined
				? settle(() => pipeline(rawStream, decompress, pass))
				: Promise.resolve({ success: true, value: undefined } as const)

		const source = pass ?? rawStream
		const decoder = new TextDecoder('utf-8', { fatal: true })
		const parser = createNDJSONParser({ strict: true })

		try {
			for await (const chunk of source) {
				const bytes =
					chunk instanceof Uint8Array
						? chunk
						: UTF8_ENCODER.encode(typeof chunk === 'string' ? chunk : String(chunk))
				const text = decoder.decode(bytes, { stream: true })
				for (const entry of parser.parse(text)) {
					if (!isRecord(entry)) {
						throw new FoundryError(`Malformed shard row in "${full}".`, { code: 'ARCHIVE' })
					}
					yield parseShardRowObject(entry, full)
				}
			}
			const tailText = decoder.decode()
			for (const entry of parser.parse(tailText)) {
				if (!isRecord(entry)) {
					throw new FoundryError(`Malformed shard row in "${full}".`, { code: 'ARCHIVE' })
				}
				yield parseShardRowObject(entry, full)
			}
			for (const entry of parser.flush()) {
				if (!isRecord(entry)) {
					throw new FoundryError(`Malformed trailing shard row in "${full}".`, {
						code: 'ARCHIVE',
					})
				}
				yield parseShardRowObject(entry, full)
			}
			const pipeOutcome = await pipeResultPromise
			if (!pipeOutcome.success && !streamState.aborted) {
				throw pipeOutcome.error
			}
		} catch (error) {
			streamState.aborted = true
			if (error instanceof FoundryError) throw error
			throw new FoundryError(
				`Failed streaming shard "${full}": ${error instanceof Error ? error.message : String(error)}`,
				{ code: 'ARCHIVE', cause: error },
			)
		} finally {
			streamState.aborted = true
			rawStream.destroy()
			decompress?.destroy()
			pass?.destroy()
			await pipeResultPromise
		}
	}

	#openNext(
		directory: string,
		prefix: string,
		index: number,
	): {
		readonly index: number
		readonly id: string
		readonly fileName: string
		readonly rawTempPath: string
		readonly fd: number
		readonly rawHash: ReturnType<typeof createHash>
		readonly tally: { rows: number; bytesRaw: number }
		closed: boolean
	} {
		const padded = String(index).padStart(5, '0')
		const id = `${prefix}-${padded}`
		const fileName = `${id}.jsonl`
		const rawTempPath = resolve(directory, `.${fileName}.tmp`)
		const fd = openSync(rawTempPath, 'w')
		return {
			index,
			id,
			fileName,
			rawTempPath,
			fd,
			rawHash: createHash('sha256'),
			tally: { rows: 0, bytesRaw: 0 },
			closed: false,
		}
	}

	async #finalize(
		handle: {
			readonly index: number
			readonly id: string
			readonly fileName: string
			readonly rawTempPath: string
			readonly fd: number
			readonly rawHash: ReturnType<typeof createHash>
			readonly tally: { rows: number; bytesRaw: number }
			closed: boolean
		},
		directory: string,
		options: ShardWriteOptions,
		compress: boolean,
		level: number,
	): Promise<LakeShard> {
		if (!handle.closed) {
			handle.closed = true
			closeSync(handle.fd)
		}
		const rawDigest = handle.rawHash.digest('hex')
		const created = new Date().toISOString()

		if (!compress) {
			const finalPath = resolve(directory, handle.fileName)
			renameSync(handle.rawTempPath, finalPath)
			return Object.freeze({
				id: handle.id,
				release: options.release,
				zone: options.zone,
				path: `shards/${handle.fileName}`,
				compression: 'none',
				rows: handle.tally.rows,
				bytes: Object.freeze({ raw: handle.tally.bytesRaw, compressed: handle.tally.bytesRaw }),
				digest: Object.freeze({ raw: rawDigest }),
				created,
			})
		}

		const zstName = `${handle.id}.jsonl.zst`
		const zstPath = resolve(directory, zstName)
		const tmpZstPath = resolve(directory, `.${zstName}.tmp`)
		const compressedHash = createHash('sha256')
		const hasher = new Transform({
			transform(chunk, _encoding, callback) {
				compressedHash.update(chunk)
				callback(null, chunk)
			},
		})
		try {
			await pipeline(
				createReadStream(handle.rawTempPath),
				createZstdCompress({ params: { [zlibConstants.ZSTD_c_compressionLevel]: level } }),
				hasher,
				createWriteStream(tmpZstPath),
			)
			const compressedDigest = compressedHash.digest('hex')
			const compressedBytes = statSync(tmpZstPath).size
			renameSync(tmpZstPath, zstPath)
			rmSync(handle.rawTempPath, { force: true })

			return Object.freeze({
				id: handle.id,
				release: options.release,
				zone: options.zone,
				path: `shards/${zstName}`,
				compression: 'zstd',
				rows: handle.tally.rows,
				bytes: Object.freeze({ raw: handle.tally.bytesRaw, compressed: compressedBytes }),
				digest: Object.freeze({ raw: rawDigest, compressed: compressedDigest }),
				created,
			})
		} catch (error) {
			rmSync(tmpZstPath, { force: true })
			rmSync(handle.rawTempPath, { force: true })
			throw error
		}
	}
}
