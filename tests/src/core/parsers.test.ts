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

	it('parses lake shard, release manifest, and feed row payloads while rejecting traversal paths', () => {
		const shard = buildFoundryShardCoreFixture()
		const release = buildFoundryReleaseManifestFixture()
		const feedRow = buildFoundryFeedRowCoreFixture()

		expect(parseLakeShard(JSON.stringify(shard))).toStrictEqual(shard)
		expect(parseLakeShard({ ...shard, path: '../escape.jsonl.zst' })).toBeUndefined()
		expect(parseLakeReleaseManifest(JSON.stringify(release))).toStrictEqual(release)
		expect(parseLakeReleaseManifest({ ...release, sums: '../SHA256SUMS' })).toBeUndefined()
		expect(parseLakeFeedRow(JSON.stringify(feedRow))).toStrictEqual(feedRow)
		expect(parseLakeFeedRow({})).toBeUndefined()
	})
})
