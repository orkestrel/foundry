import type { FoundryZone, LakeShard, LakeShardRow } from '@src/core'
import type {
	FoundryStopwatchInterface,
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
import { existsSync, mkdirSync, renameSync, rmSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { FOUNDRY_SHARD_RAW_BYTES, FoundryError, isFoundryZone } from '@src/core'
import { DEFAULT_ZSTD_LEVEL } from '../constants.js'
import { assertNoSymlinkPath, assertZstdFrames, compressZstdFrames } from '../helpers.js'
import {
	isFoundryStopwatchInterface,
	isSafeReleaseName,
	isShardLimit,
	isZstdLevel,
} from '../validators.js'
import { ShardSegment } from './ShardSegment.js'

/**
 * Manages per-call streaming shard rotation, Zstandard compression, and location spool state.
 *
 * @remarks
 * When `compress` is `true`, construction refuses a runtime that fails `assertZstdFrames` before it
 * creates the target directory or any file.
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
	readonly #stopwatch: FoundryStopwatchInterface | undefined
	readonly #lineBuf = Buffer.allocUnsafe(128 * 1024)
	readonly #completed = new Map<number, LakeShard>()
	readonly #pending: Array<{
		readonly slot: number
		readonly id: string
		readonly rows: number
		readonly staging: string
		readonly tmpZst: string
		readonly zstPath: string
		readonly controller: AbortController
		readonly promise: Promise<LakeShard>
	}> = []
	readonly #locations: ShardRowLocation[] = []
	#nextIndex = 0
	#nextSlot = 0
	#active: ShardSegmentInterface | undefined = undefined
	#aborted = false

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
				stopwatch: optionalOption(isFoundryStopwatchInterface),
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
		if (resolved.compress) assertZstdFrames('ShardWriter')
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
		this.#stopwatch = resolved.stopwatch
	}

	/** Writes one canonical shard row, rotating to a new shard file when raw size exceeds limit. */
	async write(row: LakeShardRow): Promise<void> {
		this.#stopwatch?.start('shard')
		try {
			if (this.#aborted) {
				throw new FoundryError('ShardWriter has been aborted.', { code: 'ARCHIVE' })
			}
			const encodedLine = `${JSON.stringify(row)}\n`
			const lineByteLength = Buffer.byteLength(encodedLine, 'utf8')
			if (
				this.#active !== undefined &&
				this.#active.rows > 0 &&
				this.#active.bytes + lineByteLength > this.#limit
			) {
				await this.#rotateActive()
			}
			if (this.#active === undefined) {
				this.#active = this.#openNext()
			}
			const useScratch = encodedLine.length * 3 <= this.#lineBuf.byteLength
			const encoded = useScratch ? UTF8_ENCODER.encodeInto(encodedLine, this.#lineBuf) : undefined
			const lineBytes =
				encoded !== undefined
					? this.#lineBuf.subarray(0, encoded.written ?? 0)
					: UTF8_ENCODER.encode(encodedLine)
			const segment = this.#active
			const { line, offset } = segment.append(lineBytes)
			const location: ShardRowLocation = Object.freeze({
				record: row.record,
				shard: segment.id,
				line,
				offset,
				length: lineBytes.byteLength,
			})
			if (this.#locate !== undefined) {
				this.#locate(location)
			} else {
				this.#locations.push(location)
			}
		} finally {
			this.#stopwatch?.stop('shard')
		}
	}

	/** Finalizes the active shard handle and returns all written shard descriptors and locations. */
	async finish(): Promise<ShardWriteResult> {
		this.#stopwatch?.start('shard')
		try {
			if (this.#active !== undefined && this.#active.rows > 0) {
				await this.#rotateActive()
			} else if (this.#active !== undefined) {
				this.#discardActive()
			}
			const jobs = this.#pending.splice(0)
			const settled = await Promise.allSettled(jobs.map((job) => job.promise))
			const failure: { has: boolean; error: unknown } = { has: false, error: undefined }
			for (const [index, result] of settled.entries()) {
				const job = jobs[index]
				if (result.status === 'fulfilled' && job !== undefined) {
					this.#completed.set(job.slot, result.value)
				} else if (result.status === 'rejected' && !failure.has) {
					failure.has = true
					failure.error = result.reason
				}
			}
			if (failure.has) {
				throw failure.error
			}
			const shards: LakeShard[] = []
			for (let slot = 0; slot < this.#nextSlot; slot += 1) {
				const shard = this.#completed.get(slot)
				if (shard !== undefined) {
					shards.push(shard)
				}
			}
			// A writer that closed no segment still reports the zero it measured.
			this.#stopwatch?.tally('shard', { rows: 0, bytes: 0 })
			return Object.freeze({
				shards: Object.freeze(shards),
				locations: Object.freeze([...this.#locations]),
			})
		} finally {
			this.#stopwatch?.stop('shard')
		}
	}

	/** Closes, cancels in-flight compression, and cleans up unfinished shard files on failure or abort. */
	async abort(): Promise<void> {
		this.#aborted = true
		this.#discardActive()
		const jobs = this.#pending.splice(0)
		for (const job of jobs) {
			job.controller.abort()
		}
		await Promise.allSettled(jobs.map((job) => job.promise))
		for (const job of jobs) {
			this.#rollbackSegment(job.rows, job.staging, job.tmpZst, job.id)
			attempt(() => {
				rmSync(job.zstPath, { force: true })
			})
		}
		for (const shard of this.#completed.values()) {
			attempt(() => {
				rmSync(resolve(this.#directory, basename(shard.path)), { force: true })
			})
		}
		this.#completed.clear()
		this.#locations.length = 0
	}

	#discardActive(): void {
		const segment = this.#active
		if (segment === undefined) return
		this.#active = undefined
		attempt(() => {
			segment.close()
		})
		this.#rollbackSegment(segment.rows, segment.staging, undefined, segment.id)
	}

	#rollbackSegment(
		rowCount: number,
		stagingPath: string,
		tmpZstPath: string | undefined,
		segmentId: string,
	): void {
		if (this.#locate === undefined && rowCount > 0) {
			const kept = this.#locations.filter((location) => location.shard !== segmentId)
			this.#locations.length = 0
			for (const location of kept) {
				this.#locations.push(location)
			}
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

	async #rotateActive(): Promise<void> {
		const segment = this.#active
		if (segment === undefined) {
			throw new FoundryError('No active shard handle to finalize.', { code: 'ARCHIVE' })
		}
		this.#active = undefined
		try {
			segment.close()
		} catch (error) {
			this.#rollbackSegment(segment.rows, segment.staging, undefined, segment.id)
			throw error
		}
		const rowCount = segment.rows
		const rawBytesCount = segment.bytes
		this.#stopwatch?.tally('shard', { rows: rowCount, bytes: rawBytesCount })
		const rawDigest = segment.digest()
		const created = new Date().toISOString()
		const id = segment.id
		const filename = segment.filename
		const staging = segment.staging
		if (this.#compress) {
			try {
				while (this.#pending.length >= 3) {
					const oldest = this.#pending.shift()
					if (oldest === undefined) break
					const shard = await oldest.promise
					this.#completed.set(oldest.slot, shard)
				}
			} catch (error) {
				this.#rollbackSegment(rowCount, staging, undefined, id)
				throw error
			}
		}
		const slot = this.#nextSlot
		this.#nextSlot += 1

		if (!this.#compress) {
			try {
				const finalPath = resolve(this.#directory, filename)
				this.#assertShardPathSafe(finalPath)
				renameSync(staging, finalPath)
				this.#completed.set(
					slot,
					Object.freeze({
						id,
						release: this.#release,
						zone: this.#zone,
						path: `shards/${filename}`,
						compression: 'none',
						rows: rowCount,
						bytes: Object.freeze({ raw: rawBytesCount, compressed: rawBytesCount }),
						digest: Object.freeze({ raw: rawDigest }),
						created,
					}),
				)
				return
			} catch (error) {
				this.#rollbackSegment(rowCount, staging, undefined, id)
				throw error
			}
		}

		const zstName = `${id}.jsonl.zst`
		const zstPath = resolve(this.#directory, zstName)
		const tmpZstPath = resolve(this.#directory, `.${zstName}.tmp`)
		const controller = new AbortController()
		const promise = this.#compressSegment(
			slot,
			id,
			staging,
			rowCount,
			rawBytesCount,
			rawDigest,
			created,
			zstName,
			zstPath,
			tmpZstPath,
			controller,
		)
		promise.catch(() => undefined)
		this.#pending.push({
			slot,
			id,
			rows: rowCount,
			staging,
			tmpZst: tmpZstPath,
			zstPath,
			controller,
			promise,
		})
	}

	async #compressSegment(
		slot: number,
		segmentId: string,
		stagingPath: string,
		rowCount: number,
		rawBytesCount: number,
		rawDigest: string,
		created: string,
		zstName: string,
		zstPath: string,
		tmpZstPath: string,
		controller: AbortController,
	): Promise<LakeShard> {
		try {
			this.#assertShardPathSafe(tmpZstPath)
			this.#assertShardPathSafe(zstPath)
			// The frame writer refuses an existing target, such as one left by an interrupted run.
			rmSync(tmpZstPath, { force: true })
			const { bytes: compressedBytes, digest: compressedDigest } = await compressZstdFrames(
				stagingPath,
				tmpZstPath,
				{ level: this.#level, signal: controller.signal },
			)
			if (this.#aborted || controller.signal.aborted) {
				throw new FoundryError('Shard compression aborted.', { code: 'ARCHIVE' })
			}
			rmSync(stagingPath, { force: true })
			renameSync(tmpZstPath, zstPath)

			return Object.freeze({
				id: segmentId,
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
			this.#completed.delete(slot)
			this.#rollbackSegment(rowCount, stagingPath, tmpZstPath, segmentId)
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
