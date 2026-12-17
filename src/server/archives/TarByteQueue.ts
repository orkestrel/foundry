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
		const maxSteps = this.#chunks.length
		let written = 0
		for (let steps = 0; written < count && steps < maxSteps; steps += 1) {
			const current = this.#chunks[0]
			if (current === undefined) break
			const avail = current.length - this.#offset
			const takeNow = Math.min(avail, count - written)
			current.copy(out, written, this.#offset, this.#offset + takeNow)
			written += takeNow
			this.#offset += takeNow
			this.#total -= takeNow
			if (this.#offset >= current.length) {
				this.#chunks.shift()
				this.#offset = 0
			}
		}
		return out
	}

	#discard(count: number): boolean {
		const maxSteps = this.#chunks.length
		let remaining = count
		for (let steps = 0; remaining > 0 && steps < maxSteps; steps += 1) {
			const current = this.#chunks[0]
			if (current === undefined) break
			const step = Math.min(current.length - this.#offset, remaining)
			this.#offset += step
			this.#total -= step
			remaining -= step
			if (this.#offset >= current.length) {
				this.#chunks.shift()
				this.#offset = 0
			}
		}
		return true
	}
}
