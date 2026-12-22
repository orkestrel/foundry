import type { FoundryMetricHandler } from '@src/server'
import { createRecorder, waitForDelay } from '@orkestrel/test'
import { describe, expect, it } from 'vitest'
import { FoundryError } from '@src/core'
import { createFoundryStopwatch, FOUNDRY_METRICS, FoundryStopwatch } from '@src/server'
import { burnProcessorTime, collectMetricReadings } from '../../../setupServer.js'

describe('FoundryStopwatch', () => {
	it('refuses a missing handler and a worker index that is not a non-negative integer', () => {
		const { handler } = createRecorder<Parameters<FoundryMetricHandler>>()
		expect(() => Reflect.construct(FoundryStopwatch, [{}])).toThrow(FoundryError)
		expect(() => Reflect.construct(FoundryStopwatch, [{ metric: 'log' }])).toThrow(/metric/)
		expect(() => createFoundryStopwatch({ metric: handler, worker: -1 })).toThrow(/worker/)
		expect(() => createFoundryStopwatch({ metric: handler, worker: 0.5 })).toThrow(/worker/)
	})

	it('reports nothing before first use', () => {
		const recorder = createRecorder<Parameters<FoundryMetricHandler>>()
		const stopwatch = createFoundryStopwatch({ metric: recorder.handler })
		expect(stopwatch.stop('read')).toBe(false)
		stopwatch.stop()
		expect(recorder.count).toBe(0)
	})

	it('unions nested spans by count within the enclosing wall time', async () => {
		const recorder = createRecorder<Parameters<FoundryMetricHandler>>()
		const stopwatch = createFoundryStopwatch({ metric: recorder.handler })
		const opened = performance.now()
		expect(stopwatch.start('shard')).toBe(true)
		expect(stopwatch.start('shard')).toBe(true)
		expect(stopwatch.start('shard')).toBe(true)
		const started = performance.now()
		await waitForDelay(20)
		expect(stopwatch.stop('shard')).toBe(true)
		expect(stopwatch.stop('shard')).toBe(true)
		await waitForDelay(20)
		const covered = performance.now() - started
		expect(stopwatch.stop('shard')).toBe(true)
		const elapsed = performance.now() - opened
		expect(stopwatch.stop('shard')).toBe(false)
		stopwatch.stop()

		const shard = collectMetricReadings(recorder.calls).get('shard')
		// Three spans summed instead of unioned would exceed the enclosing time.
		expect(shard?.value).toBeLessThanOrEqual(elapsed)
		// The outermost span stays open through both waits.
		expect(shard?.value).toBeGreaterThanOrEqual(covered)
	})

	it('excludes the time between two spans of one stage', async () => {
		const recorder = createRecorder<Parameters<FoundryMetricHandler>>()
		const stopwatch = createFoundryStopwatch({ metric: recorder.handler })
		const opened = performance.now()
		stopwatch.start('clean')
		const first = performance.now()
		await waitForDelay(10)
		const firstSpan = performance.now() - first
		stopwatch.stop('clean')
		const parked = performance.now()
		await waitForDelay(30)
		const gap = performance.now() - parked
		stopwatch.start('clean')
		const second = performance.now()
		await waitForDelay(10)
		const secondSpan = performance.now() - second
		stopwatch.stop('clean')
		const elapsed = performance.now() - opened
		stopwatch.stop()
		const clean = collectMetricReadings(recorder.calls).get('clean')
		expect(clean?.value).toBeGreaterThanOrEqual(firstSpan + secondSpan)
		expect(clean?.value).toBeLessThanOrEqual(elapsed - gap)
	})

	it('reads processor time over the spans, so a busy span outweighs a parked one', async () => {
		const recorder = createRecorder<Parameters<FoundryMetricHandler>>()
		const stopwatch = createFoundryStopwatch({ metric: recorder.handler })
		stopwatch.start('order')
		// Exceeds several steps of the processor clock, so a step inside the parked span cannot match it.
		const burned = burnProcessorTime(60)
		stopwatch.stop('order')
		stopwatch.start('read')
		await waitForDelay(60)
		stopwatch.stop('read')
		stopwatch.stop()

		const readings = collectMetricReadings(recorder.calls)
		expect(readings.get('order')?.cpu).toBeGreaterThanOrEqual(burned)
		expect(readings.get('order')?.cpu).toBeGreaterThan(readings.get('read')?.cpu ?? Infinity)
	})

	it('sums tallied figures and keeps the larger peak', () => {
		const recorder = createRecorder<Parameters<FoundryMetricHandler>>()
		const stopwatch = createFoundryStopwatch({ metric: recorder.handler })
		expect(stopwatch.tally('clean', { rows: 2, bytes: 10 })).toBe(true)
		stopwatch.tally('clean', { rows: 3, cache: { hits: 1, misses: 4 } })
		stopwatch.tally('clean', { cache: { hits: 2, misses: 0 }, queue: { peak: 7, wait: 1.5 } })
		stopwatch.tally('clean', { queue: { peak: 3, wait: 2 } })
		stopwatch.stop()
		expect(recorder.calls).toStrictEqual([
			[
				'clean',
				0,
				{ rows: 5, bytes: 10, cache: { hits: 3, misses: 4 }, queue: { peak: 7, wait: 3.5 } },
			],
		])
	})

	it('reports a tallied stage with value 0 and only its tallied members', () => {
		const recorder = createRecorder<Parameters<FoundryMetricHandler>>()
		const stopwatch = createFoundryStopwatch({ metric: recorder.handler })
		stopwatch.tally('ingest', {})
		stopwatch.tally('read', { rows: 0 })
		stopwatch.stop()
		expect(recorder.calls).toStrictEqual([
			['read', 0, { rows: 0 }],
			['ingest', 0, {}],
		])
	})

	it('reports every measured stage in list order and copies the worker index to each', () => {
		const recorder = createRecorder<Parameters<FoundryMetricHandler>>()
		const stopwatch = createFoundryStopwatch({ metric: recorder.handler, worker: 3 })
		for (const name of FOUNDRY_METRICS.toReversed()) stopwatch.start(name)
		stopwatch.stop()
		expect(recorder.calls.map(([name]) => name)).toStrictEqual([...FOUNDRY_METRICS])
		expect(recorder.calls.every(([, , reading]) => reading.worker === 3)).toBe(true)
		expect(recorder.calls.every(([, value]) => value > 0)).toBe(true)
	})

	it.each([
		{ worker: undefined, stages: ['seal', 'ingest', 'reclean', 'export'] },
		{ worker: 0, stages: ['spawn', 'clean'] },
	])('carries memory only on $stages when worker is $worker', ({ worker, stages }) => {
		const recorder = createRecorder<Parameters<FoundryMetricHandler>>()
		const stopwatch = createFoundryStopwatch({
			metric: recorder.handler,
			...(worker === undefined ? {} : { worker }),
		})
		for (const name of FOUNDRY_METRICS) stopwatch.start(name)
		stopwatch.stop()
		expect(
			recorder.calls.filter(([, , reading]) => reading.memory !== undefined).map(([name]) => name),
		).toStrictEqual(stages)
	})

	it('measures memory from the first open to the last close of a stage', () => {
		const recorder = createRecorder<Parameters<FoundryMetricHandler>>()
		const stopwatch = createFoundryStopwatch({ metric: recorder.handler })
		stopwatch.start('ingest')
		stopwatch.stop('ingest')
		// Outweighs the module garbage a collection between the spans can free.
		const held = Array.from<number>({ length: 8_000_000 }).fill(0)
		stopwatch.start('ingest')
		stopwatch.stop('ingest')
		stopwatch.stop()
		expect(held).toHaveLength(8_000_000)
		// The allocation falls between the two spans, inside the memory window.
		expect(collectMetricReadings(recorder.calls).get('ingest')?.memory?.heap).toBeGreaterThan(
			1_000_000,
		)
	})

	it('has no effect after the final stop and reports one time', () => {
		const recorder = createRecorder<Parameters<FoundryMetricHandler>>()
		const stopwatch = createFoundryStopwatch({ metric: recorder.handler })
		stopwatch.start('read')
		stopwatch.stop()
		expect(stopwatch.start('read')).toBe(false)
		expect(stopwatch.tally('read', { rows: 1 })).toBe(false)
		expect(stopwatch.stop('read')).toBe(false)
		stopwatch.stop()
		expect(recorder.calls.map(([name]) => name)).toStrictEqual(['read'])
		expect(recorder.calls[0]?.[2].rows).toBeUndefined()
	})

	it('contains a handler throw and still reports the remaining stages', () => {
		const recorder = createRecorder<Parameters<FoundryMetricHandler>>()
		const stopwatch = createFoundryStopwatch({
			metric: (name, value, reading) => {
				recorder.handler(name, value, reading)
				throw new Error('handler refused')
			},
		})
		stopwatch.start('seal')
		stopwatch.start('export')
		expect(() => stopwatch.stop()).not.toThrow()
		expect(recorder.calls.map(([name]) => name)).toStrictEqual(['seal', 'export'])
	})

	it('stays inert inside the handler during the final stop', () => {
		const recorder = createRecorder<Parameters<FoundryMetricHandler>>()
		const answers = createRecorder<readonly [answer: boolean]>()
		const stopwatch = new FoundryStopwatch({
			metric: (name, value, reading) => {
				recorder.handler(name, value, reading)
				answers.handler(stopwatch.start('export'))
				answers.handler(stopwatch.tally('order', { rows: 9 }))
				answers.handler(stopwatch.stop('order'))
				stopwatch.stop()
			},
		})
		stopwatch.start('read')
		stopwatch.start('order')
		stopwatch.stop()
		expect(recorder.calls.map(([name]) => name)).toStrictEqual(['read', 'order'])
		expect(recorder.calls[1]?.[2].rows).toBeUndefined()
		expect(answers.calls.flat()).toStrictEqual([false, false, false, false, false, false])
	})
})
