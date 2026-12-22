import { createRecorder, waitForCondition } from '@orkestrel/test'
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

	// A mark one minute old separates a value measured from `spawned` from one measured inside the handler.
	const spawned = process.hrtime.bigint() - 60_000_000_000n

	it.each([
		{
			label: 'no telemetry',
			setup: {},
			keys: [['ready'], ['batchId', 'results'], ['digest', 'shutdownAck']],
			figures: [],
		},
		{
			label: 'partial telemetry',
			setup: { telemetry: { worker: 5 } },
			keys: [['ready'], ['batchId', 'results'], ['digest', 'shutdownAck']],
			figures: [],
		},
		{
			label: 'complete telemetry',
			setup: {
				telemetry: { worker: 5, spawned, resident: 4096 },
			},
			keys: [
				['metric', 'reading', 'value'],
				['ready'],
				['batchId', 'results'],
				['metric', 'reading', 'value'],
				['digest', 'shutdownAck'],
			],
			figures: [
				{ metric: 'spawn', reading: { worker: 5 } },
				{ metric: 'clean', reading: { worker: 5, rows: 1, bytes: 21 } },
			],
		},
	])('posts only the message shapes $keys under $label', async ({ setup, keys, figures }) => {
		const tmp = createScratch({ prefix: 'foundry-handler-meter-' })
		disposers.push(() => tmp.destroy())

		const sealedFile = join(tmp.path, 'sealed.txt')
		writeFileSync(
			sealedFile,
			'Confidential proprietary evaluation sentence spanning more than eight tokens.',
			'utf8',
		)
		const seal = createSealGuard({ database: join(tmp.path, 'seal.sqlite'), windows: [8] })
		disposers.push(() => seal.close())
		const snap = seal.build({ sealed: [sealedFile], ledgers: [] })

		const channel = new MessageChannel()
		disposers.push(() => {
			channel.port1.close()
			channel.port2.close()
		})
		const recorder = createRecorder<readonly [message: unknown]>()
		channel.port2.on('message', recorder.handler)
		// The rows queue on the port until the worker is ready to read them.
		channel.port2.postMessage({
			batchId: 1,
			rows: [buildRawLakeInputFixture({ key: 'metered-1', payload: 'Clean réseau record.' })],
		})
		const opened = Number(process.hrtime.bigint() - spawned) / 1_000_000
		const serving = serveLakeCleanWorker(channel.port1, {
			database: seal.database,
			key: seal.key,
			digest: snap.digest,
			now: '2026-12-17T00:00:00.000Z',
			...setup,
		})
		await waitForCondition('the batch answer', () =>
			recorder.calls.some(([message]) => Reflect.has(Object(message), 'results')),
		)
		channel.port2.postMessage({ shutdown: true })
		await serving
		await waitForCondition('the shutdown answer', () => recorder.count >= keys.length)
		const messages = recorder.calls.map(([message]) => Object(message))
		expect(messages.map((message) => Object.keys(message).toSorted())).toStrictEqual(keys)
		const readings = messages.filter((message) => Reflect.has(message, 'metric'))
		expect(readings).toHaveLength(figures.length)
		expect(readings).toMatchObject(figures)
		expect(readings.every((message) => Reflect.get(message, 'value') > 0)).toBe(true)
		const served = Number(process.hrtime.bigint() - spawned) / 1_000_000
		expect(
			readings
				.filter((message) => Reflect.get(message, 'metric') === 'spawn')
				.map((message): number => Reflect.get(message, 'value'))
				.every((value) => value >= opened && value <= served),
		).toBe(true)
		expect(
			readings
				.map((message) => Object(Reflect.get(message, 'reading')))
				.every(
					(reading) =>
						Number.isFinite(Reflect.get(reading, 'cpu')) &&
						Reflect.get(reading, 'cpu') >= 0 &&
						Reflect.has(reading, 'memory'),
				),
		).toBe(true)
	})
})
