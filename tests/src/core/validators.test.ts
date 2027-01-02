import { describe, expect, it } from 'vitest'
import {
	FOUNDRY_CONTRACTS,
	isFoundryAdmission,
	isFoundryCause,
	isFoundryChunk,
	isFoundryDateString,
	isFoundryDiagnosticBucket,
	isFoundryDigestString,
	isFoundryErrorCode,
	isFoundryFormat,
	isFoundryHygiene,
	isFoundryManifest,
	isFoundryObservation,
	isFoundryOperation,
	isFoundryOrigin,
	isFoundryPolicy,
	isFoundryReasonEntry,
	isFoundryReceipt,
	isFoundryRecord,
	isFoundryRevocation,
	isFoundryScope,
	isFoundryScorer,
	isFoundryTier,
	isFoundryTokenizer,
	isFoundryTombstone,
	isFoundryTrack,
	isFoundryZone,
	isLakeDensityClass,
	isLakeFeedRow,
	isLakeModality,
	isLakeReleaseManifest,
	isLakeShard,
	isLakeSource,
	isLakeSourceFormat,
	isLakeStructure,
	isLakeTokenBucket,
	isProseArtifactCode,
	isProseEditClass,
	isSafeRelativeManifestPath,
	isStringSet,
	isUnitNumber,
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
} from '../../setup.js'

describe('foundry core validators', () => {
	it('validates enum literal guards across core vocabularies', () => {
		expect(isFoundryErrorCode('DIGEST')).toBe(true)
		expect(isFoundryErrorCode('UNKNOWN')).toBe(false)
		expect(isFoundryCause('licence')).toBe(true)
		expect(isFoundryTrack('language')).toBe(true)
		expect(isFoundryScope('sovereign')).toBe(true)
		expect(isFoundryZone('adapter')).toBe(true)
		expect(isFoundryOrigin('human')).toBe(true)
		expect(isFoundryOperation('clean')).toBe(true)
		expect(isFoundryFormat('prose')).toBe(true)
		expect(isFoundryTier('verified')).toBe(true)
		expect(isFoundryHygiene('mojibake')).toBe(true)
		expect(isFoundryDiagnosticBucket('clean_low')).toBe(true)
		expect(isFoundryRevocation('takedown')).toBe(true)
		expect(isLakeModality('code')).toBe(true)
		expect(isLakeStructure('table')).toBe(true)
		expect(isLakeSourceFormat('parquet')).toBe(true)
		expect(isLakeDensityClass('prose-clean')).toBe(true)
		expect(isLakeTokenBucket('xl')).toBe(true)
	})

	it('validates digests and calendar dates', () => {
		expect(isFoundryDigestString('0'.repeat(64))).toBe(true)
		expect(isFoundryDigestString('0'.repeat(63))).toBe(false)
		expect(isFoundryDateString('2026-12-16')).toBe(true)
		expect(isFoundryDateString('2024-02-29')).toBe(true)
		expect(isFoundryDateString('2026-02-31')).toBe(false)
		expect(isFoundryDateString('2025-02-29')).toBe(false)
	})

	it('validates safe relative manifest paths and rejects unsafe variants', () => {
		expect(isSafeRelativeManifestPath('shards/part-000.jsonl.zst')).toBe(true)
		expect(isSafeRelativeManifestPath('catalog/sovereign-lake.sqlite')).toBe(true)
		expect(isSafeRelativeManifestPath('SHA256SUMS')).toBe(true)
		expect(isSafeRelativeManifestPath('..')).toBe(false)
		expect(isSafeRelativeManifestPath('../secret.jsonl')).toBe(false)
		expect(isSafeRelativeManifestPath('shards/../secret.jsonl')).toBe(false)
		expect(isSafeRelativeManifestPath('./shards/part.jsonl')).toBe(false)
		expect(isSafeRelativeManifestPath('/abs/path')).toBe(false)
		expect(isSafeRelativeManifestPath('shards\\part.jsonl')).toBe(false)
		expect(isSafeRelativeManifestPath('C:shards/part.jsonl')).toBe(false)
		expect(isSafeRelativeManifestPath('c:/shards/part.jsonl')).toBe(false)
		expect(isSafeRelativeManifestPath('shards//part.jsonl')).toBe(false)
		expect(isSafeRelativeManifestPath('shards/')).toBe(false)
		expect(isSafeRelativeManifestPath('shards\0part')).toBe(false)
		expect(isSafeRelativeManifestPath('1:2')).toBe(false)
		expect(isSafeRelativeManifestPath(':stream')).toBe(false)
		expect(isSafeRelativeManifestPath('dir/0:alt')).toBe(false)
		expect(isSafeRelativeManifestPath(`dir/${String.fromCharCode(0x85)}c1`)).toBe(false)
		for (const unsafeRel of [
			'1:2',
			':stream',
			'dir/0:alt',
			'shards/bad\nline.jsonl',
			`shards/bad${String.fromCharCode(0x7f)}.jsonl`,
			`shards/bad${String.fromCharCode(0x85)}.jsonl`,
		]) {
			const shardCandidate = {
				id: 'a'.repeat(64),
				zone: 'sovereign',
				path: unsafeRel,
				rows: 1,
				tokens: 1,
				digest: { raw: 'b'.repeat(64) },
				bytes: { raw: 1 },
			}
			expect(FOUNDRY_CONTRACTS.shard.is(shardCandidate)).toBe(false)
			expect(isLakeShard(shardCandidate)).toBe(false)
		}
		expect(isSafeRelativeManifestPath('')).toBe(false)
		expect(isSafeRelativeManifestPath(123)).toBe(false)
	})

	it('validates reason entries safely against throwing proxies', () => {
		expect(
			isFoundryReasonEntry({ cause: 'bar', scorer: 'hygiene', metric: 'total', value: 1 }),
		).toBe(true)
		expect(isFoundryReasonEntry({ cause: 'licence', scorer: '' })).toBe(false)
		expect(isFoundryReasonEntry({ cause: 'licence', value: Number.NaN })).toBe(false)
		expect(isFoundryReasonEntry(buildFoundryThrowingProxy())).toBe(false)
	})

	it('validates tokenizer and scorer interface contracts', () => {
		const tokenizer = buildFoundryTokenizer()
		expect(isFoundryTokenizer(tokenizer)).toBe(true)
		expect(isFoundryTokenizer({ ...tokenizer, specials: {} })).toBe(false)
		expect(isFoundryTokenizer({ ...tokenizer, bytes: undefined })).toBe(false)
		expect(isFoundryTokenizer({ ...tokenizer, ends: ['bad'] })).toBe(false)
		expect(isFoundryTokenizer(buildFoundryThrowingProxy())).toBe(false)

		const scorer = buildFoundryScorerStub('s', '1.0.0', 'a'.repeat(64), () => ({
			metrics: {},
			findings: [],
		}))
		expect(isFoundryScorer(scorer)).toBe(true)
		expect(isFoundryScorer({ ...scorer, config: 'short' })).toBe(false)
		expect(isFoundryScorer(buildFoundryThrowingProxy())).toBe(false)
	})

	it('enforces CorpusOverlap fields inside isFoundryManifest', async () => {
		const valid = await buildFoundryManifestFixture()
		expect(isFoundryManifest(valid)).toBe(true)
		expect(isFoundryManifest({ ...valid, overlaps: [{}] })).toBe(false)
		expect(
			isFoundryManifest({
				...valid,
				overlaps: [{ split: '', exact: 0, windows: { 8: 0 } }],
			}),
		).toBe(false)
		expect(
			isFoundryManifest({
				...valid,
				overlaps: [{ split: 'seen', exact: -1, windows: { 8: 0 } }],
			}),
		).toBe(false)
		expect(
			isFoundryManifest({
				...valid,
				overlaps: [{ split: 'seen', exact: 0, windows: { bad: 0 } }],
			}),
		).toBe(false)
		expect(
			isFoundryManifest({
				...valid,
				overlaps: [{ split: 'seen', exact: 0, windows: { 8: -1 } }],
			}),
		).toBe(false)
		expect(isFoundryManifest(buildFoundryThrowingProxy())).toBe(false)
	})

	it('enforces shard zone parity and safe paths in release manifests and shards', () => {
		const validShard = buildFoundryShardCoreFixture({ zone: 'sovereign' })
		expect(isLakeShard(validShard)).toBe(true)
		expect(isLakeShard(buildFoundryShardCoreFixture({ path: '../escape.jsonl.zst' }))).toBe(false)

		const validManifest = buildFoundryReleaseManifestFixture()
		expect(isLakeReleaseManifest(validManifest)).toBe(true)
		expect(
			isLakeReleaseManifest(buildFoundryReleaseManifestFixture({ catalogPath: '../evil.sqlite' })),
		).toBe(false)
		expect(isLakeReleaseManifest(buildFoundryReleaseManifestFixture({ sums: '/SHA256SUMS' }))).toBe(
			false,
		)
		expect(
			isLakeReleaseManifest(buildFoundryReleaseManifestFixture({ attribution: 'C:\\attr.csv' })),
		).toBe(false)
		expect(
			isLakeReleaseManifest(
				buildFoundryReleaseManifestFixture({
					zone: 'sovereign',
					shards: [buildFoundryShardCoreFixture({ zone: 'adapter' })],
				}),
			),
		).toBe(false)

		const { signals: _mode, ...modeless } = validManifest
		const { signals: _version, ...legacyVersions } = validManifest.versions
		expect(isLakeReleaseManifest({ ...modeless, versions: legacyVersions })).toBe(true)
		expect(isLakeReleaseManifest(modeless)).toBe(false)
		expect(isLakeReleaseManifest({ ...validManifest, versions: legacyVersions })).toBe(false)
	})

	it('validates entity guards for record, observation, tombstone, policy, chunk, receipt, source, feed row, and admission', async () => {
		const rec = await buildFoundryRecordFixture('Valid record.')
		const obs = buildFoundryObservationFixture(rec.id)
		const tomb = buildFoundryTombstoneFixture(rec.id)
		const policy = buildFoundryPolicyFixture()
		const chunk = await buildFoundryChunkFixture([rec.id])
		const receipt = await buildFoundryReceiptFixture()
		const source = buildFoundrySourceCoreFixture()
		const feedRow = buildFoundryFeedRowCoreFixture()

		expect(isFoundryRecord(rec)).toBe(true)
		expect(isFoundryObservation(obs)).toBe(true)
		expect(isFoundryTombstone(tomb)).toBe(true)
		expect(isFoundryPolicy(policy)).toBe(true)
		expect(isFoundryChunk(chunk)).toBe(true)
		expect(isFoundryReceipt(receipt)).toBe(true)
		expect(isLakeSource(source)).toBe(true)
		expect(isLakeFeedRow(feedRow)).toBe(true)
		expect(
			isFoundryAdmission({
				record: rec.id,
				policy: 'a'.repeat(64),
				tier: 'verified',
				reasons: [],
			}),
		).toBe(true)
		expect(
			isFoundryAdmission({
				record: rec.id,
				policy: 'a'.repeat(64),
				reasons: [buildFoundryThrowingProxy()],
			}),
		).toBe(false)

		expect(isSafeRelativeManifestPath('shards/part-000.jsonl')).toBe(true)
		expect(isSafeRelativeManifestPath(`shards/bad${String.fromCharCode(1)}.jsonl`)).toBe(false)
		expect(isSafeRelativeManifestPath(`shards/bad${String.fromCharCode(7)}.jsonl`)).toBe(false)
		expect(isSafeRelativeManifestPath('shards/bad\nline.jsonl')).toBe(false)
		expect(isSafeRelativeManifestPath(`shards/bad${String.fromCharCode(127)}.jsonl`)).toBe(false)
	})

	it('validates prose curation unit, artifact, edit, and string-set guards', () => {
		expect(isUnitNumber(0)).toBe(true)
		expect(isUnitNumber(1)).toBe(true)
		expect(isUnitNumber(1.1)).toBe(false)
		expect(isProseArtifactCode('escaped_quote')).toBe(true)
		expect(isProseArtifactCode('unknown_strip')).toBe(false)
		expect(isProseEditClass('synthesized')).toBe(true)
		expect(isProseEditClass('legacy')).toBe(false)
		expect(isStringSet(new Set(['a', 'b']))).toBe(true)
		expect(isStringSet(new Set([1]))).toBe(false)
	})
})
