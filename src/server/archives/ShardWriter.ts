import type { FoundryZone, LakeShard, LakeShardRow } from '@src/core'
import type {
	ShardRowLocation,
	ShardWriteResult,
	ShardWriterInterface,
	ShardWriterOptions,
} from '../types.js'
import {
	defaultOption,
	isBoolean,
	isFunction,
	optionFaultToError,
	optionalOption,
	requiredOption,
	resolveOptions,
} from '@orkestrel/contract'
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
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { constants as zlibConstants, createZstdCompress } from 'node:zlib'
import {
	FOUNDRY_SHARD_RAW_BYTES,
	FoundryError,
	isFoundryNonEmptyText,
	isFoundryZone,
} from '@src/core'
import { DEFAULT_ZSTD_LEVEL } from '../constants.js'
import { isSafeReleaseName, isShardLimit, isZstdLevel } from '../validators.js'

/**
 * Manages per-call streaming shard rotation, Zstandard compression, and location spool state.
 *
 * @example
 * ```ts
 * import { ShardWriter } from '@orkestrel/foundry/server'
 *
 * const writer = new ShardWriter({
 * 	directory: '/tmp/shards',
 * 	release: 'v1',
 * 	zone: 'sovereign',
 * 	compress: false,
 * })
 * const res = await writer.finish()
 * res.shards.length // 0
 * ```
 */
export class ShardWriter implements ShardWriterInterface {
	readonly #directory: string
	readonly #release: string
	readonly #zone: FoundryZone
	readonly #prefix: string
	readonly #limit: number
	readonly #compress: boolean
	readonly #level: number
	readonly #locate: ((location: ShardRowLocation) => void) | undefined
	readonly #shards: LakeShard[] = []
	readonly #locations: ShardRowLocation[] = []
	#nextIndex = 0
	#handle:
		| {
				readonly id: string
				readonly fileName: string
				readonly rawTempPath: string
				readonly fd: number
				readonly rawHash: ReturnType<typeof createHash>
		  }
		| undefined = undefined
	#activeRows = 0
	#activeBytesRaw = 0
	#activeClosed = false

	/** Creates a per-call streaming shard writer bound to validated `options`. */
	constructor(options: ShardWriterOptions) {
		const resolved = resolveOptions(
			options,
			{
				directory: requiredOption(isFoundryNonEmptyText),
				release: requiredOption(isSafeReleaseName),
				zone: requiredOption(isFoundryZone),
				prefix: optionalOption(isSafeReleaseName),
				limit: defaultOption(isShardLimit, FOUNDRY_SHARD_RAW_BYTES),
				compress: defaultOption(isBoolean, true),
				level: defaultOption(isZstdLevel, DEFAULT_ZSTD_LEVEL),
				locate: optionalOption((value): value is (location: ShardRowLocation) => void =>
					isFunction(value),
				),
			},
			{
				door: 'ShardWriter',
				refuse: (fault) =>
					new FoundryError(optionFaultToError(fault).message, {
						code: 'ARCHIVE',
						context: { key: fault.key, reason: fault.reason },
					}),
			},
		)
		const targetDir = resolve(resolved.directory)
		if (!existsSync(targetDir)) mkdirSync(targetDir, { recursive: true })
		this.#directory = targetDir
		this.#release = resolved.release
		this.#zone = resolved.zone
		this.#prefix = resolved.prefix ?? resolved.zone
		this.#limit = resolved.limit
		this.#compress = resolved.compress
		this.#level = resolved.level
		this.#locate = resolved.locate
	}

	/** Writes one canonical shard row, rotating to a new shard file when raw size exceeds limit. */
	async write(row: LakeShardRow): Promise<void> {
		const encodedLine = `${JSON.stringify(row)}\n`
		const lineBytes = UTF8_ENCODER.encode(encodedLine)
		if (
			this.#handle !== undefined &&
			this.#activeRows > 0 &&
			this.#activeBytesRaw + lineBytes.length > this.#limit
		) {
			this.#shards.push(await this.#finalizeActive())
		}
		if (this.#handle === undefined) {
			this.#openNext()
		}
		const handle = this.#handle
		if (handle === undefined) {
			throw new FoundryError('Failed to open shard file handle.', { code: 'ARCHIVE' })
		}
		const offset = this.#activeBytesRaw
		const line = this.#activeRows + 1
		writeSync(handle.fd, lineBytes)
		handle.rawHash.update(lineBytes)
		this.#activeRows += 1
		this.#activeBytesRaw += lineBytes.length
		const location: ShardRowLocation = Object.freeze({
			record: row.record,
			shard: handle.id,
			line,
			offset,
			length: lineBytes.length,
		})
		if (this.#locate !== undefined) {
			this.#locate(location)
		} else {
			this.#locations.push(location)
		}
	}

	/** Finalizes the active shard handle and returns all written shard descriptors and locations. */
	async finish(): Promise<ShardWriteResult> {
		if (this.#handle !== undefined && this.#activeRows > 0) {
			this.#shards.push(await this.#finalizeActive())
		} else {
			this.abort()
		}
		return Object.freeze({
			shards: Object.freeze([...this.#shards]),
			locations: Object.freeze([...this.#locations]),
		})
	}

	/** Closes and cleans up any unfinished temporary shard handle on failure or abort. */
	abort(): void {
		const handle = this.#handle
		if (handle === undefined) return
		this.#handle = undefined
		if (this.#locate === undefined && this.#activeRows > 0) {
			this.#locations.splice(Math.max(0, this.#locations.length - this.#activeRows))
		}
		this.#activeRows = 0
		this.#activeBytesRaw = 0
		if (!this.#activeClosed) {
			this.#activeClosed = true
			closeSync(handle.fd)
		}
		rmSync(handle.rawTempPath, { force: true })
	}

	#openNext(): void {
		const index = this.#nextIndex
		this.#nextIndex += 1
		const padded = String(index).padStart(5, '0')
		const id = `${this.#prefix}-${padded}`
		const fileName = `${id}.jsonl`
		const rawTempPath = resolve(this.#directory, `.${fileName}.tmp`)
		const fd = openSync(rawTempPath, 'w')
		this.#handle = {
			id,
			fileName,
			rawTempPath,
			fd,
			rawHash: createHash('sha256'),
		}
		this.#activeRows = 0
		this.#activeBytesRaw = 0
		this.#activeClosed = false
	}

	async #finalizeActive(): Promise<LakeShard> {
		const handle = this.#handle
		if (handle === undefined) {
			throw new FoundryError('No active shard handle to finalize.', { code: 'ARCHIVE' })
		}
		const rowCount = this.#activeRows
		const rawBytesCount = this.#activeBytesRaw
		this.#handle = undefined
		this.#activeRows = 0
		this.#activeBytesRaw = 0
		if (!this.#activeClosed) {
			this.#activeClosed = true
			closeSync(handle.fd)
		}
		const rawDigest = handle.rawHash.digest('hex')
		const created = new Date().toISOString()

		if (!this.#compress) {
			const finalPath = resolve(this.#directory, handle.fileName)
			renameSync(handle.rawTempPath, finalPath)
			return Object.freeze({
				id: handle.id,
				release: this.#release,
				zone: this.#zone,
				path: `shards/${handle.fileName}`,
				compression: 'none',
				rows: rowCount,
				bytes: Object.freeze({ raw: rawBytesCount, compressed: rawBytesCount }),
				digest: Object.freeze({ raw: rawDigest }),
				created,
			})
		}

		const zstName = `${handle.id}.jsonl.zst`
		const zstPath = resolve(this.#directory, zstName)
		const tmpZstPath = resolve(this.#directory, `.${zstName}.tmp`)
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
				createZstdCompress({ params: { [zlibConstants.ZSTD_c_compressionLevel]: this.#level } }),
				hasher,
				createWriteStream(tmpZstPath),
			)
			const compressedDigest = compressedHash.digest('hex')
			const compressedBytes = statSync(tmpZstPath).size
			renameSync(tmpZstPath, zstPath)
			rmSync(handle.rawTempPath, { force: true })

			return Object.freeze({
				id: handle.id,
				release: this.#release,
				zone: this.#zone,
				path: `shards/${zstName}`,
				compression: 'zstd',
				rows: rowCount,
				bytes: Object.freeze({ raw: rawBytesCount, compressed: compressedBytes }),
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
