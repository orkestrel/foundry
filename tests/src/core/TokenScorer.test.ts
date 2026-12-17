import { describe, expect, it } from 'vitest'
import { FOUNDRY_TOKEN_CONFIG, FOUNDRY_TOKEN_VERSION, TokenScorer } from '@src/core'
import { buildFoundryRecordFixture, buildFoundryTokenizer } from '../../setup.js'

describe('TokenScorer', () => {
	it('constructs with default version and config digest for valid tokenizers', () => {
		const scorer = new TokenScorer(buildFoundryTokenizer())
		expect(scorer.name).toBe('token')
		expect(scorer.version).toBe(FOUNDRY_TOKEN_VERSION)
		expect(scorer.config).toBe(FOUNDRY_TOKEN_CONFIG)
	})

	it('accepts custom version when explicit config digest is provided', () => {
		const customConfig = 'b'.repeat(64)
		const scorer = new TokenScorer(buildFoundryTokenizer(), {
			version: '2.0.0',
			config: customConfig,
		})
		expect(scorer.version).toBe('2.0.0')
		expect(scorer.config).toBe(customConfig)
	})

	it('rejects non-default version without an explicit config digest', () => {
		expect(() => new TokenScorer(buildFoundryTokenizer(), { version: '2.0.0' })).toThrow(
			'Non-default scorer version requires an explicit config digest.',
		)
	})

	it('rejects invalid tokenizer implementations missing specials or bytes', () => {
		const badMissingSpecials = JSON.parse('{"span":4,"ends":[2]}')
		expect(() => new TokenScorer(badMissingSpecials)).toThrow(
			'TokenScorer requires a valid TokenizerInterface instance.',
		)
		const tokenizer = buildFoundryTokenizer()
		const nonSetSpecials = { ...tokenizer, specials: {} }
		expect(() => Reflect.construct(TokenScorer, [nonSetSpecials])).toThrow(
			'TokenScorer requires a valid TokenizerInterface instance.',
		)
	})

	it('scores prompt and completion token counts deterministically', async () => {
		const scorer = new TokenScorer(buildFoundryTokenizer())
		const withPrompt = await buildFoundryRecordFixture('three four five', { prompt: 'one two' })
		const promptScore = scorer.score(withPrompt)
		expect(promptScore.metrics['tokens.prompt']).toBe(2)
		expect(promptScore.metrics['tokens.completion']).toBe(3)
		expect(promptScore.metrics['tokens.total']).toBe(5)

		const completionOnly = await buildFoundryRecordFixture('alpha beta')
		const completionScore = scorer.score(completionOnly)
		expect(completionScore.metrics['tokens.prompt']).toBe(0)
		expect(completionScore.metrics['tokens.completion']).toBe(2)
		expect(completionScore.metrics['tokens.total']).toBe(2)
	})

	it('throws when score receives a malformed record object', () => {
		const scorer = new TokenScorer(buildFoundryTokenizer())
		expect(() => Reflect.apply(scorer.score, scorer, [JSON.parse('{}')])).toThrow(
			'TokenScorer requires a record with string completion.',
		)
		expect(() =>
			Reflect.apply(scorer.score, scorer, [JSON.parse('{"completion":"ok","notes":"oops"}')]),
		).toThrow('TokenScorer requires a record with string completion.')
		expect(() =>
			Reflect.apply(scorer.score, scorer, [JSON.parse('{"completion":"ok","notes":[123]}')]),
		).toThrow('TokenScorer requires a record with string completion.')
	})
})
