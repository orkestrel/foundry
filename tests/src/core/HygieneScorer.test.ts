import { describe, expect, it } from 'vitest'
import { FOUNDRY_HYGIENE_CONFIG, FOUNDRY_HYGIENE_VERSION, HygieneScorer } from '@src/core'
import { buildFoundryRecordFixture } from '../../setup.js'

describe('HygieneScorer', () => {
	it('constructs with default version and config digest', () => {
		const scorer = new HygieneScorer()
		expect(scorer.name).toBe('hygiene')
		expect(scorer.version).toBe(FOUNDRY_HYGIENE_VERSION)
		expect(scorer.config).toBe(FOUNDRY_HYGIENE_CONFIG)
	})

	it('accepts custom version when explicit config digest is provided', () => {
		const customConfig = 'a'.repeat(64)
		const scorer = new HygieneScorer({ version: '2.0.0', config: customConfig })
		expect(scorer.version).toBe('2.0.0')
		expect(scorer.config).toBe(customConfig)
	})

	it('rejects non-default version without an explicit config digest', () => {
		expect(() => new HygieneScorer({ version: '2.0.0' })).toThrow(
			'Non-default scorer version requires an explicit config digest.',
		)
	})

	it('scores clean records with zero defects and flags dirty or empty completions', async () => {
		const scorer = new HygieneScorer()
		const clean = await buildFoundryRecordFixture('Net revenue increased 12 percent.')
		const cleanScore = scorer.score(clean)
		expect(cleanScore.metrics['hygiene.total']).toBe(0)
		expect(cleanScore.findings).toStrictEqual([])

		const emptyCompletion = await buildFoundryRecordFixture('   ', { prompt: 'Summarize.' })
		const dirtyScore = scorer.score(emptyCompletion)
		expect(dirtyScore.metrics['hygiene.empty']).toBe(1)
		expect(dirtyScore.metrics['hygiene.total']).toBeGreaterThanOrEqual(1)
	})

	it('throws on malformed record payloads passed to score', () => {
		const scorer = new HygieneScorer()
		expect(() => Reflect.apply(scorer.score, scorer, [JSON.parse('{}')])).toThrow(
			'HygieneScorer requires a record with string completion.',
		)
		expect(() =>
			Reflect.apply(scorer.score, scorer, [JSON.parse('{"completion":"ok","notes":"oops"}')]),
		).toThrow('HygieneScorer requires a record with string completion.')
		expect(() =>
			Reflect.apply(scorer.score, scorer, [JSON.parse('{"completion":"ok","notes":[123]}')]),
		).toThrow('HygieneScorer requires a record with string completion.')
	})

	it('scores duplicate table headers under hygiene.table and scans FoundryRecord.notes', async () => {
		const scorer = new HygieneScorer()
		const base = await buildFoundryRecordFixture('Clean summary line.')
		const tableScore = scorer.score({
			...base,
			notes: ['| Asset | Asset |\n| --- | --- |\n| 100 | 200 |'],
		})
		expect(tableScore.metrics['hygiene.table']).toBeGreaterThanOrEqual(1)
		expect(tableScore.findings.some((finding) => finding.code === 'table')).toBe(true)
	})
})
