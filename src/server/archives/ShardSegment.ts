import type { ShardSegmentInterface, ShardSegmentOptions } from '../types.js'
import {
	attempt,
	isString,
	optionFaultToError,
	requiredOption,
	resolveOptions,
} from '@orkestrel/contract'
import { createHash } from 'node:crypto'
import { closeSync, openSync } from 'node:fs'
import { resolve } from 'node:path'
import { FoundryError } from '@src/core'
import { assertNoSymlinkPath, writeAllSync } from '../helpers.js'
import { isSafeReleaseName, isShardIndex } from '../validators.js'

/**
 * Manages the open file descriptor and incremental SHA-256 hash of one active JSONL shard segment.
 *
 * @example
 * ```ts
 * import { ShardSegment } from '@orkestrel/foundry/server'
 *
 * const segment = new ShardSegment({ directory: '/tmp/shards', prefix: 'sovereign-v1', index: 0 })
 * segment.append(new TextEncoder().encode('{"ok":true}\n'))
 * segment.close()
 * segment.digest()
 * ```
 */
export class ShardSegment implements ShardSegmentInterface {
	readonly #id: string
	readonly #filename: string
	readonly #staging: string
	readonly #fd: number
	readonly #hash = createHash('sha256')
	readonly #writeBuf = Buffer.allocUnsafe(256 * 1024)
	#writePos = 0
	#rows = 0
	#bytes = 0
	#closed = false

	/** Opens a temporary `.jsonl` staging segment file inside `options.directory`. */
	constructor(options: ShardSegmentOptions) {
		const resolved = resolveOptions(
			options,
			{
				directory: requiredOption(
					(value): value is string =>
						isString(value) && value.trim().length > 0 && !/\p{Cc}/u.test(value),
				),
				prefix: requiredOption(
					(value): value is string =>
						isString(value) &&
						isSafeReleaseName(value.replace(/^(?:sovereign|adapter|stress)-/u, '')),
				),
				index: requiredOption(isShardIndex),
			},
			{
				door: 'ShardSegment',
				refuse: (fault) =>
					new FoundryError(optionFaultToError(fault).message, {
						code: 'ARCHIVE',
						context: { key: fault.key, reason: fault.reason },
					}),
			},
		)
		const padded = String(resolved.index).padStart(5, '0')
		this.#id = `${resolved.prefix}-${padded}`
		this.#filename = `${this.#id}.jsonl`
		this.#staging = resolve(resolve(resolved.directory), `.${this.#filename}.tmp`)
		const symOutcome = attempt(() => assertNoSymlinkPath(this.#staging))
		if (!symOutcome.success) {
			throw new FoundryError(`Refused symlinked shard staging path "${this.#staging}".`, {
				code: 'ARCHIVE',
				cause: symOutcome.error,
			})
		}
		this.#fd = openSync(this.#staging, 'w')
	}

	/** Returns the segment identifier without file extension. */
	get id(): string {
		return this.#id
	}

	/** Returns the final uncompressed `.jsonl` filename for this segment. */
	get filename(): string {
		return this.#filename
	}

	/** Returns the absolute temporary staging path before finalization or compression. */
	get staging(): string {
		return this.#staging
	}

	/** Returns the number of rows appended to this segment. */
	get rows(): number {
		return this.#rows
	}

	/** Returns the cumulative uncompressed byte count written to this segment. */
	get bytes(): number {
		return this.#bytes
	}

	/** Indicates whether the underlying staging file descriptor has been closed. */
	get closed(): boolean {
		return this.#closed
	}

	/** Appends encoded UTF-8 bytes to the active segment and returns its 1-based line and byte offset. */
	append(bytes: Uint8Array): { readonly line: number; readonly offset: number } {
		if (this.#closed) {
			throw new FoundryError(`Cannot write to closed shard segment "${this.#id}".`, {
				code: 'ARCHIVE',
			})
		}
		const offset = this.#bytes
		const line = this.#rows + 1
		if (bytes.byteLength >= this.#writeBuf.byteLength) {
			if (this.#writePos > 0) {
				const pending = this.#writePos
				this.#writePos = 0
				writeAllSync(this.#fd, this.#writeBuf.subarray(0, pending))
			}
			writeAllSync(this.#fd, bytes)
		} else if (this.#writePos + bytes.byteLength > this.#writeBuf.byteLength) {
			const pending = this.#writePos
			this.#writePos = 0
			writeAllSync(this.#fd, this.#writeBuf.subarray(0, pending))
			this.#writeBuf.set(bytes, 0)
			this.#writePos = bytes.byteLength
		} else {
			this.#writeBuf.set(bytes, this.#writePos)
			this.#writePos += bytes.byteLength
		}
		this.#hash.update(bytes)
		this.#rows += 1
		this.#bytes += bytes.byteLength
		return Object.freeze({ line, offset })
	}

	/** Closes the underlying file descriptor idempotently. */
	close(): void {
		if (this.#closed) return
		this.#closed = true
		try {
			if (this.#writePos > 0) {
				const pending = this.#writePos
				this.#writePos = 0
				writeAllSync(this.#fd, this.#writeBuf.subarray(0, pending))
			}
		} finally {
			closeSync(this.#fd)
		}
	}

	/** Finalizes and returns the lowercase SHA-256 hex digest of written raw bytes. */
	digest(): string {
		this.close()
		return this.#hash.digest('hex')
	}
}
