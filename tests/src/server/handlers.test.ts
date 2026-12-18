import { createScratch } from '@orkestrel/test/server'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { MessageChannel } from 'node:worker_threads'
import { afterEach, describe, expect, it } from 'vitest'
import { FoundryError } from '@src/core'
import { createSealGuard, serveLakeCleanWorker } from '@src/server'
import { buildRawLakeInputFixture } from '../../setupServer.js'

const disposers: Array<() => void> = []

describe('serveLakeCleanWorker port handler', () => {
	afterEach(() => {
		while (disposers.length > 0) {
			disposers.pop()?.()
		}
	})

	it('refuses invalid ports or setup and processes batches plus shutdown over a message channel', async () => {
		const tmp = createScratch({ prefix: 'foundry-handler-' })
		disposers.push(() => tmp.destroy())

		await expect(serveLakeCleanWorker(null, {})).rejects.toThrow(FoundryError)

		const sealedFile = join(tmp.path, 'sealed.txt')
		writeFileSync(
			sealedFile,
			'Confidential proprietary evaluation sentence spanning more than eight tokens.',
			'utf8',
		)
		const seal = createSealGuard({ database: join(tmp.path, 'seal.sqlite'), windows: [8] })
		disposers.push(() => seal.close())
		const snap = seal.build({ sealed: [sealedFile], ledgers: [] })

		const badChannel = new MessageChannel()
		disposers.push(() => {
			badChannel.port1.close()
			badChannel.port2.close()
		})
		await expect(
			serveLakeCleanWorker(badChannel.port1, { database: ' ', digest: 'bad', now: '' }),
		).rejects.toThrow(FoundryError)

		const channel = new MessageChannel()
		disposers.push(() => {
			channel.port1.close()
			channel.port2.close()
		})

		const received: unknown[] = []
		const readyPromise = new Promise<unknown>((resolveMsg) => {
			channel.port2.on('message', (msg: unknown) => {
				received.push(msg)
				if (typeof msg === 'object' && msg !== null && Reflect.get(msg, 'ready') === true) {
					channel.port2.removeAllListeners('message')
					resolveMsg(msg)
				}
			})
		})
		const servePromise = serveLakeCleanWorker(channel.port1, {
			database: seal.database,
			key: seal.key,
			digest: snap.digest,
			now: '2026-12-17T00:00:00.000Z',
		})

		await Promise.race([readyPromise, servePromise])

		const validBatchPromise = new Promise<unknown>((resolveMsg) => {
			channel.port2.on('message', (msg: unknown) => {
				received.push(msg)
				if (typeof msg === 'object' && msg !== null && Reflect.get(msg, 'batchId') === 1) {
					channel.port2.removeAllListeners('message')
					resolveMsg(msg)
				}
			})
		})
		channel.port2.postMessage({
			batchId: 1,
			rows: [
				buildRawLakeInputFixture({
					key: 'handler-1',
					payload: 'Clean technical record sent directly across worker MessagePort.',
				}),
			],
		})
		const batchReply = await validBatchPromise
		expect(Reflect.get(Object(batchReply), 'results')).toHaveLength(1)

		const badPayloadPromise = new Promise<unknown>((resolveMsg) => {
			channel.port2.on('message', (msg: unknown) => {
				received.push(msg)
				if (typeof msg === 'object' && msg !== null && Reflect.get(msg, 'batchId') === 2) {
					channel.port2.removeAllListeners('message')
					resolveMsg(msg)
				}
			})
		})
		channel.port2.postMessage({ batchId: 2, rows: 'not-an-array' })
		const badReply = await badPayloadPromise
		expect(String(Reflect.get(Object(badReply), 'error'))).toMatch(/Malformed/i)

		channel.port2.postMessage({ shutdown: true })
		await servePromise
		expect(received.length).toBeGreaterThanOrEqual(3)
	})
})
