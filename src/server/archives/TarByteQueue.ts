import type { TarByteQueueInterface } from '../types.js'

/**
 * Buffers decompressed tar chunks in linear copy time for fixed-block tar header and payload extraction.
 *
 * @example
 * ```ts
 * import { TarByteQueue } from './TarByteQueue.js'
 *
 * const queue = new TarByteQueue()
 * queue.push(Buffer.from('abcdef'))
 * queue.take(3)?.toString('utf8') // 'abc'
 * ```
 */
export class TarByteQueue implements TarByteQueueInterface {
	readonly #chunks: Buffer[] = []
	#offset = 0
	#total = 0

	/** Returns the number of unread buffered bytes held in the queue. */
	get length(): number {
		return this.#total
	}

	/** Appends one decompressed byte chunk to the queue tail. */
	push(chunk: Buffer): void {
		if (chunk.length === 0) return
		this.#chunks.push(chunk)
		this.#total += chunk.length
	}

	/** Consumes and returns exactly `count` bytes when buffered, or undefined when more chunks are needed. */
	take(count: number): Buffer | undefined {
		if (this.#total < count) return undefined
		if (count === 0) return Buffer.alloc(0)
		const head = this.#chunks[0]
		if (head !== undefined && head.length - this.#offset >= count) {
			const slice = head.subarray(this.#offset, this.#offset + count)
			this.#offset += count
			this.#total -= count
			if (this.#offset >= head.length) {
				this.#chunks.shift()
				this.#offset = 0
			}
			return slice
		}
		const out = Buffer.allocUnsafe(count)
		return this.#drainInto(out, count)
	}

	/** Discards `count` buffered bytes in place and returns true when sufficient bytes were present. */
	skip(count: number): boolean {
		if (this.#total < count) return false
		return this.#discard(count)
	}

	#drainInto(out: Buffer, count: number): Buffer {
		let written = 0
		let dropCount = 0
		let endOffset = this.#offset
		for (let idx = 0; written < count && idx < this.#chunks.length; idx += 1) {
			const current = this.#chunks[idx]
			if (current === undefined) break
			const chunkStart = idx === 0 ? this.#offset : 0
			const avail = current.length - chunkStart
			const takeNow = Math.min(avail, count - written)
			current.copy(out, written, chunkStart, chunkStart + takeNow)
			written += takeNow
			if (chunkStart + takeNow >= current.length) {
				dropCount += 1
				endOffset = 0
			} else {
				endOffset = chunkStart + takeNow
			}
		}
		this.#offset = endOffset
		this.#total -= written
		if (dropCount > 0) {
			this.#chunks.splice(0, dropCount)
		}
		return out
	}

	#discard(count: number): boolean {
		let remaining = count
		let dropCount = 0
		let endOffset = this.#offset
		for (let idx = 0; remaining > 0 && idx < this.#chunks.length; idx += 1) {
			const current = this.#chunks[idx]
			if (current === undefined) break
			const chunkStart = idx === 0 ? this.#offset : 0
			const step = Math.min(current.length - chunkStart, remaining)
			remaining -= step
			if (chunkStart + step >= current.length) {
				dropCount += 1
				endOffset = 0
			} else {
				endOffset = chunkStart + step
			}
		}
		this.#offset = endOffset
		this.#total -= count - remaining
		if (dropCount > 0) {
			this.#chunks.splice(0, dropCount)
		}
		return true
	}
}
