import type { LakeShard, LakeShardRow } from '@src/core'
import type {
	ShardRowLocation,
	ShardStoreInterface,
	ShardStoreOptions,
	ShardWriteOptions,
	ShardWriteResult,
} from '../types.js'
import { isSafeInteger, parseJSON } from '@orkestrel/contract'
import { UTF8_ENCODER } from '@orkestrel/infer'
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
import { createInterface } from 'node:readline'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { constants as zlibConstants, createZstdCompress, createZstdDecompress } from 'node:zlib'
import { FOUNDRY_SHARD_RAW_BYTES, FoundryError } from '@src/core'
import { DEFAULT_ZSTD_LEVEL } from '../constants.js'
import { parseShardRowObject } from '../helpers.js'

/**
 * Writes rotated deterministic `.jsonl` / `.jsonl.zst` shards using streaming `node:zlib` `zstd`.
 */
export class ShardStore implements ShardStoreInterface {
	readonly #limit: number
	readonly #compress: boolean
	readonly #level: number

	/** Creates a `ShardStore` configured with default rotation limit and `zstd` compression settings. */
	constructor(options?: ShardStoreOptions) {
		this.#limit =
			options?.limit !== undefined && isSafeInteger(options.limit) && options.limit >= 1024
				? options.limit
				: FOUNDRY_SHARD_RAW_BYTES
		this.#compress = options?.compress ?? true
		this.#level =
			options?.level !== undefined && isSafeInteger(options.level)
				? Math.max(1, Math.min(22, options.level))
				: DEFAULT_ZSTD_LEVEL
	}

	/** Streams shard rows into deterministic size-bounded files returning shards and row byte offsets. */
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
				  }
				| undefined
			nextIndex: number
		} = {
			handle: undefined,
			nextIndex: 0,
		}

		for await (const row of rows) {
			const encodedLine = `${JSON.stringify(row)}\n`
			const lineBytes = UTF8_ENCODER.encode(encodedLine)
			if (
				active.handle !== undefined &&
				active.handle.tally.rows > 0 &&
				active.handle.tally.bytesRaw + lineBytes.length > limit
			) {
				shards.push(await this.#finalize(active.handle, targetDir, options, compress, level))
				active.handle = undefined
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
			locations.push(
				Object.freeze({
					record: row.record,
					shard: handle.id,
					line,
					offset,
					length: lineBytes.length,
				}),
			)
		}

		if (active.handle !== undefined && active.handle.tally.rows > 0) {
			shards.push(await this.#finalize(active.handle, targetDir, options, compress, level))
		} else if (active.handle !== undefined) {
			closeSync(active.handle.fd)
			rmSync(active.handle.rawTempPath, { force: true })
		}

		return Object.freeze({
			shards: Object.freeze(shards),
			locations: Object.freeze(locations),
		})
	}

	/** Lazily iterates `LakeShardRow` entries from an uncompressed `.jsonl` or `.jsonl.zst` shard. */
	async *read(shardPath: string): AsyncGenerator<LakeShardRow> {
		const full = resolve(shardPath)
		const rawStream = createReadStream(full)
		const input = full.toLowerCase().endsWith('.zst')
			? rawStream.pipe(createZstdDecompress())
			: rawStream
		const lines = createInterface({ input, crlfDelay: Infinity })
		try {
			for await (const line of lines) {
				const trimmed = line.trim()
				if (trimmed.length === 0) continue
				const parsed = parseJSON(trimmed)
				if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
					throw new FoundryError(`Malformed shard row in "${full}".`, { code: 'ARCHIVE' })
				}
				yield parseShardRowObject(parsed, full)
			}
		} finally {
			lines.close()
			rawStream.destroy()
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
		},
		directory: string,
		options: ShardWriteOptions,
		compress: boolean,
		level: number,
	): Promise<LakeShard> {
		closeSync(handle.fd)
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
	}
}
