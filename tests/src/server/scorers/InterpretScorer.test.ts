import { attempt, parseJSON } from '@orkestrel/contract'
import { describe, expect, it } from 'vitest'
import { isFoundryError } from '@src/core'
import { FOUNDRY_INTERPRET_CONFIG, InterpretScorer } from '@src/server'
import { buildFoundryRecordFixture } from '../../../setup.js'

describe('InterpretScorer structural numeric evaluator', () => {
	it('constructs default scorer and requires explicit config digest on threshold overrides', () => {
		const scorer = new InterpretScorer()
		expect(scorer.name).toBe('interpret')
		expect(scorer.config).toBe(FOUNDRY_INTERPRET_CONFIG)

		expect(() => new InterpretScorer({ coverage: 0.9 })).toThrow(/explicit config digest/i)
		expect(() => new InterpretScorer({ length: 1024 })).toThrow(/explicit config digest/i)
		const custom = new InterpretScorer({
			coverage: 0.5,
			length: 2048,
			config: 'a'.repeat(64),
		})
		expect(custom.config).toBe('a'.repeat(64))
	})

	it('scores clean financial text positively and fails closed on empty or over-limit inputs', async () => {
		const scorer = new InterpretScorer({
			coverage: 0.1,
			length: 256,
			config: 'b'.repeat(64),
		})
		const clean = await scorer.score(
			await buildFoundryRecordFixture('Operating profit reached $42 million across fiscal 2025.', {
				prompt: 'Operating profit reached $42 million across fiscal 2025.',
			}),
		)
		expect(clean.metrics['interpret.refused']).toBe(0)

		const emptyRes = await scorer.score(await buildFoundryRecordFixture('   ', { prompt: '   ' }))
		expect(emptyRes.metrics['interpret.refused']).toBe(1)

		const oversizeRes = await scorer.score(
			await buildFoundryRecordFixture('x'.repeat(500), { prompt: 'x'.repeat(500) }),
		)
		expect(oversizeRes.metrics['interpret.refused']).toBe(1)

		for (const malformed of [
			parseJSON('null'),
			parseJSON('{}'),
			parseJSON('{"completion":123}'),
			parseJSON('{"completion":"ok","prompt":42}'),
		]) {
			const outcome = attempt(() => Reflect.apply(scorer.score, scorer, [malformed]))
			expect(outcome.success).toBe(false)
			expect(
				!outcome.success && isFoundryError(outcome.error) ? outcome.error.code : undefined,
			).toBe('ARGUMENT')
		}
	})
})
