import { describe, expect, it } from 'vitest'
import {
	createFoundry,
	createHygieneScorer,
	createTokenScorer,
	FOUNDRY_HYGIENE_CONFIG,
	FOUNDRY_HYGIENE_VERSION,
	FOUNDRY_TOKEN_CONFIG,
	FOUNDRY_TOKEN_VERSION,
} from '@src/core'
import {
	buildFoundryPolicyFixture,
	buildFoundryRecordFixture,
	buildFoundryTokenizer,
} from '../../setup.js'

describe('foundry core factories', () => {
	it('creates working Foundry, HygieneScorer, and TokenScorer instances', async () => {
		const policy = buildFoundryPolicyFixture()
		const hygiene = createHygieneScorer()
		const token = createTokenScorer(buildFoundryTokenizer())
		const foundry = createFoundry({
			policy,
			date: '2026-12-16',
			scorers: [hygiene, token],
		})

		expect(hygiene.version).toBe(FOUNDRY_HYGIENE_VERSION)
		expect(hygiene.config).toBe(FOUNDRY_HYGIENE_CONFIG)
		expect(token.version).toBe(FOUNDRY_TOKEN_VERSION)
		expect(token.config).toBe(FOUNDRY_TOKEN_CONFIG)

		const rec = await buildFoundryRecordFixture('Clean factory test text.')
		expect(await foundry.add(rec)).toBe(true)
		const observations = await foundry.score(rec.id)
		expect(observations).toHaveLength(2)
		const decision = await foundry.admit(rec.id)
		expect(decision.tier).toBe('verified')
	})

	it('rejects non-default factory scorer versions without an explicit config digest', () => {
		expect(() => createHygieneScorer({ version: '2.0.0' })).toThrow(
			'Non-default scorer version requires an explicit config digest.',
		)
		expect(() => createTokenScorer(buildFoundryTokenizer(), { version: '2.0.0' })).toThrow(
			'Non-default scorer version requires an explicit config digest.',
		)
	})
})
