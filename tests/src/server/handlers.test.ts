import { isRecord } from '@orkestrel/contract'
import { createRecorder, waitForCondition } from '@orkestrel/test'
import { createScratch } from '@orkestrel/test/server'
import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { MessageChannel } from 'node:worker_threads'
import { afterEach, describe, expect, it } from 'vitest'
import { FoundryError } from '@src/core'
import { createSealGuard, serveLakeCleanWorker } from '@src/server'
import { buildLakeCleanPriorFixture, buildRawLakeInputFixture } from '../../setupServer.js'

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

	it.each([
		{ label: 'absent', setup: {}, tokens: 'estimated', score: 1, declarations: 0 },
		{ label: 'false', setup: { reuse: false }, tokens: 'estimated', score: 1, declarations: 0 },
		{
			label: 'true',
			setup: { reuse: true },
			tokens: 'estimated',
			score: 0.123,
			declarations: 900_001,
		},
		{ label: 'absent', setup: {}, tokens: 'exact', score: 1, declarations: 0 },
		{ label: 'true', setup: { reuse: true }, tokens: 'exact', score: 0.123, declarations: 900_001 },
	])('carries a prior beside $tokens tokens only when reuse is true: $label', async (entry) => {
		const tmp = createScratch({ prefix: 'foundry-handler-reuse-' })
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
		// Minimal byte-level BPE vocabulary: two specials, a newline, and printable ASCII.
		const symbols = [
			'<|bos|>',
			'<|eos|>',
			'Ċ',
			'Ġ',
			...Array.from({ length: 94 }, (_, index) => String.fromCharCode(33 + index)),
		]
		const tokenizerText = JSON.stringify({
			version: '1.0',
			normalizer: null,
			post_processor: null,
			added_tokens: symbols.slice(0, 2).map((content, id) => ({ id, content, special: true })),
			pre_tokenizer: {
				type: 'ByteLevel',
				add_prefix_space: false,
				trim_offsets: true,
				use_regex: true,
			},
			decoder: { type: 'ByteLevel' },
			model: {
				type: 'BPE',
				vocab: Object.fromEntries(symbols.map((symbol, id) => [symbol, id])),
				merges: [],
			},
		})
		const path = join(tmp.path, 'tokenizer.json')
		writeFileSync(path, tokenizerText, 'utf8')
		const tokenizer = {
			path,
			digest: createHash('sha256').update(tokenizerText, 'utf8').digest('hex'),
		}
		const worker = {
			database: seal.database,
			key: seal.key,
			digest: snap.digest,
			now: '2026-12-17T00:00:00.000Z',
			...(entry.tokens === 'exact' ? { tokenizer } : {}),
		}
		await expect(
			serveLakeCleanWorker(channel.port1, { ...worker, reuse: 'true' }),
		).rejects.toMatchObject({ code: 'ARGUMENT' })

		const recorder = createRecorder<readonly [message: unknown]>()
		channel.port2.on('message', recorder.handler)
		const payload = 'Clean technical record carried across a worker port.'
		const prior = buildLakeCleanPriorFixture(payload)
		channel.port2.postMessage({
			batchId: 1,
			rows: [
				{
					...buildRawLakeInputFixture({ payload, format: 'text' }),
					structure: 'prose',
					prior,
				},
			],
		})
		const serving = serveLakeCleanWorker(channel.port1, { ...worker, ...entry.setup })
		await waitForCondition('the batch answer', () =>
			recorder.calls.some(([message]) => isRecord(message) && Object.hasOwn(message, 'results')),
		)
		channel.port2.postMessage({ shutdown: true })
		await serving
		const answers = recorder.calls
			.map(([message]) => (isRecord(message) ? message['results'] : undefined))
			.filter((results) => results !== undefined)
		expect(answers).toMatchObject([
			[
				{
					chunks: [
						{
							document: {
								hygiene: { score: entry.score },
								metrics: { declarations: entry.declarations },
								tokens: { mode: entry.tokens },
							},
						},
					],
				},
			],
		])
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
