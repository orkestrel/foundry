import { collect, waitForDelay } from '@orkestrel/test'
import { describe, expect, it } from 'vitest'
import { AsyncRowChannel, createAsyncRowChannel } from '@src/server'

describe('AsyncRowChannel', () => {
	it('streams bounded items, enforces backpressure, and propagates explicit failures', async () => {
		const channel = new AsyncRowChannel<string>({ limit: 2 })
		await channel.push('one')
		const secondPush = channel.push('two')
		const drained = collect(channel.iterate())
		await secondPush
		channel.close()
		await expect(drained).resolves.toStrictEqual(['one', 'two'])

		const failing = createAsyncRowChannel<string>({ limit: 2 })
		const failIter = collect(failing.iterate())
		failing.fail(new Error('stream aborted'))
		await expect(failIter).rejects.toThrow('stream aborted')
	})

	it('leaves queue undefined unless the channel is metered', async () => {
		expect(() => Reflect.construct(AsyncRowChannel, [{ metered: 1 }])).toThrow(/metered/)
		for (const channel of [
			createAsyncRowChannel<string>({ limit: 2 }),
			createAsyncRowChannel<string>({ limit: 2, metered: false }),
		]) {
			await channel.push('one')
			expect(channel.queue).toBeUndefined()
		}
		expect(createAsyncRowChannel<string>({ metered: true }).queue).toStrictEqual({
			peak: 0,
			wait: 0,
		})
	})

	it('records the queued peak and the milliseconds a producer stood parked', async () => {
		const channel = createAsyncRowChannel<string>({ limit: 3, metered: true })
		await channel.push('one')
		await channel.push('two')
		expect(channel.queue).toStrictEqual({ peak: 2, wait: 0 })

		const opened = performance.now()
		const parked = channel.push('three')
		const pushed = performance.now()
		await waitForDelay(25)
		// The park has not ended, so its time is not counted yet.
		expect(channel.queue).toStrictEqual({ peak: 3, wait: 0 })
		const held = performance.now() - pushed
		const drained = collect(channel.iterate())
		await parked
		const elapsed = performance.now() - opened
		channel.close()
		await expect(drained).resolves.toStrictEqual(['one', 'two', 'three'])
		expect(channel.queue?.peak).toBe(3)
		expect(channel.queue?.wait).toBeGreaterThanOrEqual(held)
		expect(channel.queue?.wait).toBeLessThanOrEqual(elapsed)
	})

	it('counts a park that ends in failure', async () => {
		const channel = createAsyncRowChannel<string>({ limit: 1, metered: true })
		const parked = channel.push('one')
		await waitForDelay(5)
		channel.fail(new Error('stream aborted'))
		await expect(parked).rejects.toThrow('stream aborted')
		expect(channel.queue?.peak).toBe(1)
		expect(channel.queue?.wait).toBeGreaterThan(0)
	})
})
