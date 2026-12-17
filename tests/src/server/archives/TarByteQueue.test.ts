import { describe, expect, it } from 'vitest'
import { createTarByteQueue, TarByteQueue } from '@src/server'

describe('TarByteQueue', () => {
	it('buffers, splits across chunks, and skips bytes in linear time', () => {
		const queue = new TarByteQueue()
		expect(queue.length).toBe(0)
		expect(queue.take(1)).toBeUndefined()
		expect(queue.skip(1)).toBe(false)

		queue.push(Buffer.alloc(0))
		queue.push(Buffer.from('abc', 'utf8'))
		queue.push(Buffer.from('defghi', 'utf8'))
		expect(queue.length).toBe(9)
		expect(queue.take(0)?.length).toBe(0)
		expect(queue.take(2)?.toString('utf8')).toBe('ab')
		expect(queue.take(3)?.toString('utf8')).toBe('cde')
		expect(queue.skip(2)).toBe(true)
		expect(queue.take(2)?.toString('utf8')).toBe('hi')
		expect(queue.length).toBe(0)

		for (const digit of Array.from({ length: 10 }, (_, idx) => String(idx))) {
			queue.push(Buffer.from(digit, 'utf8'))
		}
		expect(queue.length).toBe(10)
		expect(queue.take(10)?.toString('utf8')).toBe('0123456789')
		expect(queue.length).toBe(0)

		for (const digit of Array.from({ length: 10 }, (_, idx) => String(idx))) {
			queue.push(Buffer.from(digit, 'utf8'))
		}
		expect(queue.skip(10)).toBe(true)
		expect(queue.length).toBe(0)
		expect(createTarByteQueue()).toBeInstanceOf(TarByteQueue)
	})
})
