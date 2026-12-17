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
	parseLakeFeedRow,
	parseLakeReleaseManifest,
	parseLakeShard,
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
})
