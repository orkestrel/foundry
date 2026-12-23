import { describe, expect, it } from 'vitest'
import {
	FOUNDRY_BAR_CONTRACT,
	FOUNDRY_CHUNK_CONTRACT,
	FOUNDRY_CONTRACTS,
	FOUNDRY_GRADE_CONTRACT,
	FOUNDRY_OBSERVATION_CONTRACT,
	FOUNDRY_POLICY_CONTRACT,
	FOUNDRY_RECEIPT_CONTRACT,
	FOUNDRY_RECORD_CONTRACT,
	FOUNDRY_RELEASE_MANIFEST_CONTRACT,
	FOUNDRY_SHARD_CONTRACT,
	FOUNDRY_SOURCE_CONTRACT,
	FOUNDRY_TOMBSTONE_CONTRACT,
} from '@src/core'
import {
	buildFoundryChunkFixture,
	buildFoundryObservationFixture,
	buildFoundryPolicyFixture,
	buildFoundryReceiptFixture,
	buildFoundryRecordFixture,
	buildFoundryReleaseManifestFixture,
	buildFoundryShardCoreFixture,
	buildFoundrySourceCoreFixture,
	buildFoundryTombstoneFixture,
} from '../../setup.js'

describe('foundry core contracts', () => {
	it('admits valid policy, grade, bar, record, observation, and tombstone payloads', async () => {
		const policy = buildFoundryPolicyFixture()
		const firstBar = policy.bars[0]
		const firstGrade = policy.grades[0]
		if (firstBar === undefined || firstGrade === undefined) {
			throw new Error('Policy fixture missing bar or grade.')
		}
		const record = await buildFoundryRecordFixture('Clean contract text.')
		const obs = buildFoundryObservationFixture(record.id)
		const tomb = buildFoundryTombstoneFixture(record.id)

		expect(FOUNDRY_BAR_CONTRACT.is(firstBar)).toBe(true)
		expect(FOUNDRY_GRADE_CONTRACT.is(firstGrade)).toBe(true)
		expect(FOUNDRY_POLICY_CONTRACT.is(policy)).toBe(true)
		expect(FOUNDRY_RECORD_CONTRACT.is(record)).toBe(true)
		expect(FOUNDRY_OBSERVATION_CONTRACT.is(obs)).toBe(true)
		expect(FOUNDRY_TOMBSTONE_CONTRACT.is(tomb)).toBe(true)

		expect(FOUNDRY_OBSERVATION_CONTRACT.is({ ...obs, date: '2026-02-31' })).toBe(false)
		expect(FOUNDRY_TOMBSTONE_CONTRACT.is({ ...tomb, date: '2026-02-31' })).toBe(false)
	})

	it('admits valid chunk, receipt, shard, source, and release manifest contracts', async () => {
		const chunk = await buildFoundryChunkFixture()
		const receipt = await buildFoundryReceiptFixture()
		const shard = buildFoundryShardCoreFixture()
		const source = buildFoundrySourceCoreFixture()
		const release = buildFoundryReleaseManifestFixture()

		expect(FOUNDRY_CHUNK_CONTRACT.is(chunk)).toBe(true)
		expect(FOUNDRY_RECEIPT_CONTRACT.is(receipt)).toBe(true)
		expect(FOUNDRY_SHARD_CONTRACT.is(shard)).toBe(true)
		expect(FOUNDRY_SOURCE_CONTRACT.is(source)).toBe(true)
		expect(FOUNDRY_RELEASE_MANIFEST_CONTRACT.is(release)).toBe(true)

		expect(FOUNDRY_CONTRACTS.policy.is(buildFoundryPolicyFixture())).toBe(true)
		expect(FOUNDRY_CONTRACTS.release.is({ ...release, sums: '../SHA256SUMS' })).toBe(false)
		expect(FOUNDRY_CONTRACTS.release.is({ ...release, attribution: '/etc/passwd' })).toBe(false)
		expect(
			FOUNDRY_CONTRACTS.release.is({
				...release,
				catalog: { ...release.catalog, path: 'C:\\catalog.sqlite' },
			}),
		).toBe(false)
	})

	it('admits matched-pair signals present or absent and refuses half-stamped or invalid release manifests', () => {
		const release = buildFoundryReleaseManifestFixture()
		const { signals: _mode, ...modeless } = release
		const { signals: _version, ...versions } = release.versions
		const legacy = { ...modeless, versions }

		expect(FOUNDRY_CONTRACTS.release.is(release)).toBe(true)
		expect(FOUNDRY_CONTRACTS.release.is({ ...release, signals: 'fast' })).toBe(true)
		expect(FOUNDRY_CONTRACTS.release.is(legacy)).toBe(true)
		expect(FOUNDRY_CONTRACTS.release.is(modeless)).toBe(false)
		expect(FOUNDRY_CONTRACTS.release.is({ ...release, versions })).toBe(false)
		expect(FOUNDRY_CONTRACTS.release.is({ ...release, signals: 'slow' })).toBe(false)
		expect(
			FOUNDRY_CONTRACTS.release.is({ ...release, versions: { ...release.versions, signals: '' } }),
		).toBe(false)
		expect(
			FOUNDRY_CONTRACTS.release.is({
				...modeless,
				versions: { ...versions, signals: undefined },
				signals: undefined,
			}),
		).toBe(false)
	})
})
