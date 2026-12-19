import type { FoundryZone, LakeShard, LakeShardRow } from '@src/core'
import type {
	ShardRowLocation,
	ShardSegmentInterface,
	ShardWriteResult,
	ShardWriterInterface,
	ShardWriterOptions,
} from '../types.js'
import {
	attempt,
	defaultOption,
	isBoolean,
	isFunction,
	isString,
	optionFaultToError,
	optionalOption,
	requiredOption,
	resolveOptions,
} from '@orkestrel/contract'
import { UTF8_ENCODER } from '@orkestrel/infer'
import { createHash } from 'node:crypto'
import {
	createReadStream,
	createWriteStream,
	existsSync,
	mkdirSync,
	renameSync,
	rmSync,
	statSync,
} from 'node:fs'
import { resolve } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { constants as zlibConstants, createZstdCompress } from 'node:zlib'
import { FOUNDRY_SHARD_RAW_BYTES, FoundryError, isFoundryZone } from '@src/core'
import { DEFAULT_ZSTD_LEVEL } from '../constants.js'
import { assertNoSymlinkPath } from '../helpers.js'
import { isSafeReleaseName, isShardLimit, isZstdLevel } from '../validators.js'
import { ShardSegment } from './ShardSegment.js'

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
	#active: ShardSegmentInterface | undefined = undefined

	/** Creates a per-call streaming shard writer bound to validated `options`. */
	constructor(options: ShardWriterOptions) {
		const resolved = resolveOptions(
			options,
			{
				directory: requiredOption(
					(value): value is string =>
						isString(value) && value.trim().length > 0 && !/\p{Cc}/u.test(value),
				),
				release: requiredOption(isSafeReleaseName),
				zone: requiredOption(isFoundryZone),
				prefix: optionalOption(
					(value): value is string =>
						isString(value) &&
						isSafeReleaseName(value.replace(/^(?:sovereign|adapter|stress)-/u, '')),
				),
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
		const symOutcome = attempt(() => assertNoSymlinkPath(targetDir))
		if (!symOutcome.success) {
			throw new FoundryError(`Refused symlinked shard directory "${targetDir}".`, {
				code: 'ARCHIVE',
				cause: symOutcome.error,
			})
		}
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
			this.#active !== undefined &&
			this.#active.rows > 0 &&
			this.#active.bytes + lineBytes.length > this.#limit
		) {
			this.#shards.push(await this.#finalizeActive())
		}
		if (this.#active === undefined) {
			this.#active = this.#openNext()
		}
		const segment = this.#active
		const { line, offset } = segment.append(lineBytes)
		const location: ShardRowLocation = Object.freeze({
			record: row.record,
			shard: segment.id,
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
		if (this.#active !== undefined && this.#active.rows > 0) {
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
		const segment = this.#active
		if (segment === undefined) return
		this.#active = undefined
		segment.close()
		this.#rollbackSegment(segment.rows, segment.staging)
	}

	#rollbackSegment(rowCount: number, stagingPath: string, tmpZstPath?: string): void {
		if (this.#locate === undefined && rowCount > 0) {
			this.#locations.splice(Math.max(0, this.#locations.length - rowCount))
		}
		if (tmpZstPath !== undefined) {
			attempt(() => {
				rmSync(tmpZstPath, { force: true })
			})
		}
		attempt(() => {
			rmSync(stagingPath, { force: true })
		})
	}

	#openNext(): ShardSegmentInterface {
		const index = this.#nextIndex
		this.#nextIndex += 1
		return new ShardSegment({
			directory: this.#directory,
			prefix: this.#prefix,
			index,
		})
	}

	async #finalizeActive(): Promise<LakeShard> {
		const segment = this.#active
		if (segment === undefined) {
			throw new FoundryError('No active shard handle to finalize.', { code: 'ARCHIVE' })
		}
		this.#active = undefined
		segment.close()
		const rowCount = segment.rows
		const rawBytesCount = segment.bytes
		const rawDigest = segment.digest()
		const created = new Date().toISOString()

		if (!this.#compress) {
			try {
				const finalPath = resolve(this.#directory, segment.filename)
				this.#assertShardPathSafe(finalPath)
				renameSync(segment.staging, finalPath)
				return Object.freeze({
					id: segment.id,
					release: this.#release,
					zone: this.#zone,
					path: `shards/${segment.filename}`,
					compression: 'none',
					rows: rowCount,
					bytes: Object.freeze({ raw: rawBytesCount, compressed: rawBytesCount }),
					digest: Object.freeze({ raw: rawDigest }),
					created,
				})
			} catch (error) {
				this.#rollbackSegment(rowCount, segment.staging)
				throw error
			}
		}

		const zstName = `${segment.id}.jsonl.zst`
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
			this.#assertShardPathSafe(tmpZstPath)
			this.#assertShardPathSafe(zstPath)
			await pipeline(
				createReadStream(segment.staging),
				createZstdCompress({ params: { [zlibConstants.ZSTD_c_compressionLevel]: this.#level } }),
				hasher,
				createWriteStream(tmpZstPath),
			)
			const compressedDigest = compressedHash.digest('hex')
			const compressedBytes = statSync(tmpZstPath).size
			rmSync(segment.staging, { force: true })
			renameSync(tmpZstPath, zstPath)

			return Object.freeze({
				id: segment.id,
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
			this.#rollbackSegment(rowCount, segment.staging, tmpZstPath)
			throw error
		}
	}

	#assertShardPathSafe(targetPath: string): void {
		const symOutcome = attempt(() => assertNoSymlinkPath(targetPath))
		if (!symOutcome.success) {
			throw new FoundryError(`Refused symlinked shard staging path "${targetPath}".`, {
				code: 'ARCHIVE',
				cause: symOutcome.error,
			})
		}
	}
}
