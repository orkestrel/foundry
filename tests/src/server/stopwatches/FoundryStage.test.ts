import { describe, expect, it } from 'vitest'
import { FoundryStage } from '@src/server'
import { burnProcessorTime } from '../../../setupServer.js'

describe('FoundryStage', () => {
	it('starts unmeasured and carries no figure', () => {
		const stage = new FoundryStage(true)
		expect(stage.measured).toBe(false)
		expect(stage.value).toBe(0)
		expect(stage.reading).toStrictEqual({})
		expect(stage.stop()).toBe(false)
		stage.close()
		expect(stage.measured).toBe(false)
	})

	it('settles nested spans only when the last one closes', () => {
		const stage = new FoundryStage(false)
		stage.start()
		stage.start()
		const burned = burnProcessorTime(1)
		expect(stage.stop()).toBe(true)
		expect(stage.value).toBe(0)
		expect(stage.reading).toStrictEqual({})
		expect(stage.stop()).toBe(true)
		expect(stage.stop()).toBe(false)
		expect(stage.value).toBeGreaterThan(0)
		expect(stage.reading.cpu).toBeGreaterThanOrEqual(burned)
	})

	it('closes every open span at one time', () => {
		const stage = new FoundryStage(false)
		stage.start()
		stage.start()
		stage.close()
		const { value } = stage
		expect(value).toBeGreaterThan(0)
		expect(stage.stop()).toBe(false)
		stage.close()
		expect(stage.value).toBe(value)
	})

	it.each([
		{ carried: true, members: ['cpu', 'memory'] },
		{ carried: false, members: ['cpu'] },
	])('carries only $members after one span when memory is $carried', ({ carried, members }) => {
		const stage = new FoundryStage(carried)
		stage.start()
		stage.stop()
		expect(Object.keys(stage.reading)).toStrictEqual(members)
	})

	it('sums tallied work and keeps the larger peak', () => {
		const stage = new FoundryStage(false)
		stage.tally({
			rows: 2,
			bytes: 5,
			cache: { hits: 1, misses: 2 },
			queue: { peak: 4, wait: 1.5 },
		})
		stage.tally({ rows: 3, cache: { hits: 0, misses: 1 }, queue: { peak: 3, wait: 0.5 } })
		expect(stage.measured).toBe(true)
		expect(stage.value).toBe(0)
		expect(stage.reading).toStrictEqual({
			rows: 5,
			bytes: 5,
			cache: { hits: 1, misses: 3 },
			queue: { peak: 4, wait: 2 },
		})
	})
})
