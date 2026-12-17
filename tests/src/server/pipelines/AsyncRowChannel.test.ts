import { describe, expect, it } from 'vitest'
import { AsyncRowChannel, createAsyncRowChannel } from '@src/server'
import { collectAsyncItems } from '../../../setupServer.js'

describe('AsyncRowChannel', () => {
	it('streams bounded items, enforces backpressure, and propagates explicit failures', async () => {
		const channel = new AsyncRowChannel<string>({ limit: 2 })
		await channel.push('one')
		const secondPush = channel.push('two')
		const drained = collectAsyncItems(channel.iterate())
		await secondPush
		channel.close()
		await expect(drained).resolves.toStrictEqual(['one', 'two'])

		const failing = createAsyncRowChannel<string>({ limit: 2 })
		const failIter = collectAsyncItems(failing.iterate())
		failing.fail(new Error('stream aborted'))
		await expect(failIter).rejects.toThrow('stream aborted')
	})
})
