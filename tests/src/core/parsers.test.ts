import { describe, expect, it } from 'vitest'
import {
	isFoundryRecord,
	parseFoundryManifest,
	parseFoundryObservation,
	parseFoundryPolicy,
	parseFoundryReceipt,
	parseFoundryRecord,
	parseFoundryTombstone,
	parseFoundryValue,
	parseContextRubricScore,
	parseLakeFeedRow,
	parseLakeReleaseManifest,
	parseLakeShard,
	parseProseRubricScore,
	parseStructuredHeadingPlacement,
} from '@src/core'
import {
	buildFoundryFeedRowCoreFixture,
	buildFoundryManifestFixture,
	buildFoundryObservationFixture,
	buildFoundryPolicyFixture,
	buildFoundryReceiptFixture,
	buildFoundryRecordFixture,
	buildFoundryReleaseManifestFixture,
	buildFoundryShardCoreFixture,
	buildFoundryTombstoneFixture,
} from '../../setup.js'

describe('foundry core parsers', () => {
	it('parses valid values from objects and JSON strings through parseFoundryValue', async () => {
		const record = await buildFoundryRecordFixture('Parsed record.')
		expect(parseFoundryValue(record, isFoundryRecord)).toStrictEqual(record)
		expect(parseFoundryValue(JSON.stringify(record), isFoundryRecord)).toStrictEqual(record)
		expect(parseFoundryValue('{not json', isFoundryRecord)).toBeUndefined()
		expect(parseFoundryRecord(JSON.stringify(record))).toStrictEqual(record)
		expect(
			parseFoundryRecord({ ...record, transform: { ...record.transform, date: '2026-02-31' } }),
		).toBeUndefined()
	})

	it('parses observation, tombstone, policy, manifest, and receipt payloads', async () => {
		const record = await buildFoundryRecordFixture('Payload.')
		const obs = buildFoundryObservationFixture(record.id)
		const tomb = buildFoundryTombstoneFixture(record.id)
		const policy = buildFoundryPolicyFixture()
		const manifest = await buildFoundryManifestFixture()
		const receipt = await buildFoundryReceiptFixture()

		expect(parseFoundryObservation(JSON.stringify(obs))).toStrictEqual(obs)
		expect(parseFoundryObservation({})).toBeUndefined()
		expect(parseFoundryTombstone(JSON.stringify(tomb))).toStrictEqual(tomb)
		expect(parseFoundryTombstone({})).toBeUndefined()
		expect(parseFoundryPolicy(JSON.stringify(policy))).toStrictEqual(policy)
		expect(parseFoundryPolicy({})).toBeUndefined()
		expect(parseFoundryManifest(JSON.stringify(manifest))).toStrictEqual(manifest)
		expect(parseFoundryManifest({ ...manifest, overlaps: [{}] })).toBeUndefined()
		expect(parseFoundryReceipt(JSON.stringify(receipt))).toStrictEqual(receipt)
		expect(parseFoundryReceipt({})).toBeUndefined()
	})

	it('parses lake shard, release manifest, and feed row payloads while rejecting traversal paths', async () => {
		const shard = buildFoundryShardCoreFixture()
		const release = buildFoundryReleaseManifestFixture()
		const feedRow = buildFoundryFeedRowCoreFixture()

		expect(parseLakeShard(JSON.stringify(shard))).toStrictEqual(shard)
		expect(parseLakeShard({ ...shard, path: '../escape.jsonl.zst' })).toBeUndefined()
		expect(parseLakeReleaseManifest(JSON.stringify(release))).toStrictEqual(release)
		expect(parseLakeReleaseManifest({ ...release, sums: '../SHA256SUMS' })).toBeUndefined()
		expect(parseLakeFeedRow(JSON.stringify(feedRow))).toStrictEqual(feedRow)
		expect(parseLakeFeedRow({})).toBeUndefined()

		// Stage 3 R13 regressions: duplicate JSON object key rejection across nesting & Unicode escapes
		const record = await buildFoundryRecordFixture('Unique JSON keys check.')
		const recordJson = JSON.stringify(record)
		expect(
			parseFoundryValue(`{"id":"stale",${recordJson.slice(1)}`, isFoundryRecord),
		).toBeUndefined()
		expect(
			parseFoundryValue(
				JSON.stringify(record).replace('"origin":"', '"dup":{"k":1,"k":2},"origin":"'),
				isFoundryRecord,
			),
		).toBeUndefined()
		expect(parseFoundryRecord('{"a":1,"\\u0061":2}')).toBeUndefined()
		expect(
			parseFoundryValue(
				`${recordJson.slice(0, -1)},"text":"braces {k:1, k:2} and \\"quotes\\" stay valid"}`,
				(candidate): candidate is Record<string, unknown> =>
					typeof candidate === 'object' && candidate !== null && !Array.isArray(candidate),
			),
		).toBeDefined()
		const recWithNestedArray = await buildFoundryRecordFixture('Sibling array objects.')
		const arrayValid = `[${JSON.stringify(recWithNestedArray)},${JSON.stringify(recWithNestedArray)}]`
		expect(
			parseFoundryValue(arrayValid, (candidate): candidate is readonly unknown[] =>
				Array.isArray(candidate),
			),
		).toHaveLength(2)
		expect(
			parseFoundryValue(`[{"k":1,"k":2}]`, (candidate): candidate is readonly unknown[] =>
				Array.isArray(candidate),
			),
		).toBeUndefined()
	})

	it('rejects duplicate JSON keys across escapes, nested arrays, and malformed framing', () => {
		expect(
			parseFoundryValue(
				'{"a\\u0062":1,"ab":2}',
				(candidate): candidate is Record<string, unknown> =>
					typeof candidate === 'object' && candidate !== null && !Array.isArray(candidate),
			),
		).toBeUndefined()
		expect(
			parseFoundryValue(
				'{"ab":1,"a\\u0062":2}',
				(candidate): candidate is Record<string, unknown> =>
					typeof candidate === 'object' && candidate !== null && !Array.isArray(candidate),
			),
		).toBeUndefined()

		expect(
			parseFoundryValue(
				'{"a":"\\\\\\"","b":1}',
				(candidate): candidate is Record<string, unknown> =>
					typeof candidate === 'object' && candidate !== null && !Array.isArray(candidate),
			),
		).toStrictEqual({ a: '\\"', b: 1 })
		expect(
			parseFoundryValue(
				'{"a":"\\\\\\"","a":2}',
				(candidate): candidate is Record<string, unknown> =>
					typeof candidate === 'object' && candidate !== null && !Array.isArray(candidate),
			),
		).toBeUndefined()

		expect(
			parseFoundryValue(
				'{"a":"x\\\\","b":1}',
				(candidate): candidate is Record<string, unknown> =>
					typeof candidate === 'object' && candidate !== null && !Array.isArray(candidate),
			),
		).toStrictEqual({ a: 'x\\', b: 1 })
		expect(
			parseFoundryValue(
				'{"a":"x\\\\","a":2}',
				(candidate): candidate is Record<string, unknown> =>
					typeof candidate === 'object' && candidate !== null && !Array.isArray(candidate),
			),
		).toBeUndefined()

		expect(
			parseFoundryValue(
				'{"items":[{"k":1,"k":2}]}',
				(candidate): candidate is Record<string, unknown> =>
					typeof candidate === 'object' && candidate !== null && !Array.isArray(candidate),
			),
		).toBeUndefined()
		expect(
			parseFoundryValue(
				'{"items":[{"k":1},{"k":2}]}',
				(candidate): candidate is Record<string, unknown> =>
					typeof candidate === 'object' && candidate !== null && !Array.isArray(candidate),
			),
		).toStrictEqual({ items: [{ k: 1 }, { k: 2 }] })

		expect(
			parseFoundryValue(
				'{}{}',
				(candidate): candidate is Record<string, unknown> =>
					typeof candidate === 'object' && candidate !== null && !Array.isArray(candidate),
			),
		).toBeUndefined()
		expect(
			parseFoundryValue(
				'{"a":1}{"b":2}',
				(candidate): candidate is Record<string, unknown> =>
					typeof candidate === 'object' && candidate !== null && !Array.isArray(candidate),
			),
		).toBeUndefined()
		expect(
			parseFoundryValue(
				'\uFEFF{"a":1}',
				(candidate): candidate is Record<string, unknown> =>
					typeof candidate === 'object' && candidate !== null && !Array.isArray(candidate),
			),
		).toBeUndefined()
		// RFC 8259 permits trailing CR whitespace; duplicate-key scanning still rejects collisions
		expect(
			parseFoundryValue(
				'{"a":1}\r',
				(candidate): candidate is Record<string, unknown> =>
					typeof candidate === 'object' && candidate !== null && !Array.isArray(candidate),
			),
		).toStrictEqual({ a: 1 })
		expect(
			parseFoundryValue(
				'{"a":1,"a":2}\r',
				(candidate): candidate is Record<string, unknown> =>
					typeof candidate === 'object' && candidate !== null && !Array.isArray(candidate),
			),
		).toBeUndefined()
	})

	it('parses prose rubric, context rubric, and structured heading wire payloads strictly', () => {
		const validWire = {
			verdict: 'KEEP_AS_IS',
			scores: {
				clarity: 3,
				self_contained: 3,
				neutrality: 2,
				factual_hygiene: 3,
				structure: 2,
				prompt_fit: 2,
			},
			repair_tags: [],
			blockers: [],
			draft_prompt: 'How do urban trees reduce street surface heat during summer?',
			drop_reason: '',
		}
		const parsed = parseProseRubricScore(validWire)
		expect(parsed).toBeDefined()
		expect(parsed?.axes.self).toBe(3)
		expect(
			parseProseRubricScore({ ...validWire, scores: { ...validWire.scores, clarity: true } }),
		).toBeUndefined()
		expect(
			parseProseRubricScore({ ...validWire, verdict: 'REPAIR_LIGHT', repair_tags: ['bad_tag'] }),
		).toBeUndefined()
		expect(parseProseRubricScore({ ...validWire, blockers: ['made_up'] })).toBeUndefined()

		const validCtx = {
			context_verdict: 'CONTEXT_OK',
			scores: { coherent: 3, complete: 2, answerable: 2, english_clean: 2 },
			question: 'Explain why trees lower summer surface heat.',
			absent_detail: '',
		}
		expect(parseContextRubricScore(validCtx)).toBeDefined()
		expect(
			parseContextRubricScore({ ...validCtx, scores: { ...validCtx.scores, coherent: true } }),
		).toBeUndefined()

		expect(
			parseStructuredHeadingPlacement({ before_sentence: 2, title: 'Soil Layers' }),
		).toStrictEqual({
			sentence: 2,
			title: 'Soil Layers',
		})
		expect(parseStructuredHeadingPlacement({ before_sentence: -1, title: 'Bad' })).toBeUndefined()
		expect(
			parseStructuredHeadingPlacement({ sentence: 1, title: 'Missing wire key' }),
		).toBeUndefined()
	})
})
