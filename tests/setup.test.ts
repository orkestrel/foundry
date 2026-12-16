import { describe, expect, it } from 'vitest'
import {
	isFoundryChunk,
	isFoundryError,
	isFoundryManifest,
	isFoundryObservation,
	isFoundryPolicy,
	isFoundryReceipt,
	isFoundryRecord,
	isFoundryScorer,
	isFoundryTokenizer,
	isFoundryTombstone,
	isLakeFeedRow,
	isLakeReleaseManifest,
	isLakeShard,
	isLakeSource,
} from '@src/core'
import {
	buildFoundryChunkFixture,
	buildFoundryFeedRowCoreFixture,
	buildFoundryManifestFixture,
	buildFoundryObservationFixture,
	buildFoundryPolicyFixture,
	buildFoundryReceiptFixture,
	buildFoundryRecordFixture,
	buildFoundryReleaseManifestFixture,
	buildFoundryScorerStub,
	buildFoundryShardCoreFixture,
	buildFoundrySourceCoreFixture,
	buildFoundryThrowingProxy,
	buildFoundryTokenizer,
	buildFoundryTombstoneFixture,
	FoundryTestSubError,
} from './setup.js'
import { matchesDistributionPackageTarget } from './setupDistribution.js'

describe('setup fixtures and distribution link', () => {
	it('verifies distribution package target helper resolution', () => {
		expect(matchesDistributionPackageTarget('./dist/src/core/index.js')).toBe(true)
		expect(matchesDistributionPackageTarget('../dist/src/core/index.js')).toBe(false)
	})

	it('constructs valid record fixtures with conditional attribution defaults', async () => {
		const mit = await buildFoundryRecordFixture('Sample sovereign completion.')
		const cc0 = await buildFoundryRecordFixture('Public domain completion.', { licence: 'CC0-1.0' })
		const custom = await buildFoundryRecordFixture('Custom attribution.', {
			attribution: 'Custom Author',
		})
		expect(isFoundryRecord(mit)).toBe(true)
		expect(mit.source.licence.attribution).toBe('Orkestrel Corpus Contributors')
		expect(isFoundryRecord(cc0)).toBe(true)
		expect(cc0.source.licence.attribution).toBeUndefined()
		expect(custom.source.licence.attribution).toBe('Custom Author')
	})

	it('builds valid policy, observation, tombstone, chunk, manifest, and receipt fixtures', async () => {
		const policy = buildFoundryPolicyFixture()
		const rec = await buildFoundryRecordFixture('Clean text.')
		const obs = buildFoundryObservationFixture(rec.id)
		const tomb = buildFoundryTombstoneFixture(rec.id)
		const chunk = await buildFoundryChunkFixture([rec.id])
		const manifest = await buildFoundryManifestFixture()
		const receipt = await buildFoundryReceiptFixture()

		expect(isFoundryPolicy(policy)).toBe(true)
		expect(isFoundryObservation(obs)).toBe(true)
		expect(isFoundryTombstone(tomb)).toBe(true)
		expect(isFoundryChunk(chunk)).toBe(true)
		expect(isFoundryManifest(manifest)).toBe(true)
		expect(isFoundryReceipt(receipt)).toBe(true)
	})

	it('builds valid shard, source, release manifest, and feed row fixtures', () => {
		expect(isLakeShard(buildFoundryShardCoreFixture())).toBe(true)
		expect(isLakeSource(buildFoundrySourceCoreFixture())).toBe(true)
		expect(isLakeReleaseManifest(buildFoundryReleaseManifestFixture())).toBe(true)
		expect(isLakeFeedRow(buildFoundryFeedRowCoreFixture())).toBe(true)
	})

	it('provides throwing proxy, tokenizer, scorer stub, and error subclass helpers', async () => {
		const proxy = buildFoundryThrowingProxy('Blocked trap.')
		expect(() => Reflect.get(proxy, 'probe')).toThrow('Blocked trap.')

		const tokenizer = buildFoundryTokenizer()
		expect(isFoundryTokenizer(tokenizer)).toBe(true)
		expect(tokenizer.encode('one two')).toHaveLength(2)

		const scorer = buildFoundryScorerStub('custom', '1.0.0', 'a'.repeat(64), () => ({
			metrics: { score: 1 },
			findings: [],
		}))
		expect(isFoundryScorer(scorer)).toBe(true)
		const rec = await buildFoundryRecordFixture('Test')
		expect(await scorer.score(rec)).toStrictEqual({ metrics: { score: 1 }, findings: [] })

		const sub = new FoundryTestSubError('Sub failure.', { code: 'DIGEST' })
		expect(isFoundryError(sub)).toBe(true)
		expect(sub.detail).toBe('subclass')
	})
})
