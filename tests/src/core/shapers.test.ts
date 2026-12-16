import { describe, expect, it } from 'vitest'
import { createContract } from '@orkestrel/contract'
import {
	foundryBarShape,
	foundryDateShape,
	foundryDigestShape,
	foundryEvaluationShape,
	foundryFindingShape,
	foundryGradeShape,
	foundryLicenceShape,
	foundryManifestPathShape,
	foundryNonEmptyTextShape,
	foundrySourceShape,
	foundryTraceShape,
	foundryTransformShape,
	lakeShardShape,
	lakeSourceShape,
} from '@src/core'
import { buildFoundryShardCoreFixture, buildFoundrySourceCoreFixture } from '../../setup.js'

describe('foundry core shapers', () => {
	it('validates calendar dates and rejects impossible calendar dates', () => {
		const dateContract = createContract(foundryDateShape)
		expect(dateContract.is('2026-12-16')).toBe(true)
		expect(dateContract.is('2024-02-29')).toBe(true)
		expect(dateContract.is('2026-02-31')).toBe(false)
		expect(dateContract.is('2025-02-29')).toBe(false)
		expect(dateContract.is('2026-13-01')).toBe(false)
		expect(dateContract.is('2026-12-16T00:00:00Z')).toBe(false)
	})

	it('validates safe relative manifest paths and rejects traversal or drive paths', () => {
		const pathContract = createContract(foundryManifestPathShape)
		expect(pathContract.is('shards/part-000.jsonl.zst')).toBe(true)
		expect(pathContract.is('SHA256SUMS')).toBe(true)
		expect(pathContract.is('../escape.jsonl')).toBe(false)
		expect(pathContract.is('shards/../escape.jsonl')).toBe(false)
		expect(pathContract.is('/abs/path.jsonl')).toBe(false)
		expect(pathContract.is('shards\\part.jsonl')).toBe(false)
		expect(pathContract.is('C:shards/part.jsonl')).toBe(false)
		expect(pathContract.is('')).toBe(false)
	})

	it('validates digest, text, licence, source, transform, finding, bar, and grade shapes', () => {
		const digest = 'a'.repeat(64)
		expect(createContract(foundryDigestShape).is(digest)).toBe(true)
		expect(createContract(foundryDigestShape).is('A'.repeat(64))).toBe(false)
		expect(createContract(foundryNonEmptyTextShape).is('ok')).toBe(true)
		expect(createContract(foundryNonEmptyTextShape).is('')).toBe(false)

		const licence = { identifier: 'MIT', evidence: 'LICENSE', attribution: 'Author' }
		expect(createContract(foundryLicenceShape).is(licence)).toBe(true)
		expect(
			createContract(foundrySourceShape).is({
				name: 'src',
				locator: 'local://src',
				digest,
				date: '2026-12-16',
				licence,
			}),
		).toBe(true)
		expect(
			createContract(foundrySourceShape).is({
				name: 'src',
				locator: 'local://src',
				digest,
				date: '2026-02-31',
				licence,
			}),
		).toBe(false)

		expect(
			createContract(foundryTransformShape).is({
				operation: 'clean',
				generator: 'foundry',
				version: '1.0.0',
				date: '2026-12-16',
			}),
		).toBe(true)
		expect(createContract(foundryFindingShape).is({ code: 'empty', span: [0, 1] })).toBe(true)
		expect(
			createContract(foundryBarShape).is({
				scorer: 'hygiene',
				version: '1.2.0',
				config: digest,
				metric: 'hygiene.total',
				ceiling: 0,
			}),
		).toBe(true)
		expect(
			createContract(foundryGradeShape).is({
				tier: 'verified',
				origins: ['human'],
				bars: [],
				share: [0, 1],
			}),
		).toBe(true)
	})

	it('validates evaluation, trace, shard, and source shapes', () => {
		const digest = 'b'.repeat(64)
		expect(
			createContract(foundryEvaluationShape).is({
				suite: digest,
				rows: 10,
				score: 0.9,
				unsafe: 0,
			}),
		).toBe(true)
		expect(
			createContract(foundryTraceShape).is({ chunk: digest, delta: 0.1, alignment: 0.9 }),
		).toBe(true)
		expect(createContract(lakeShardShape).is(buildFoundryShardCoreFixture())).toBe(true)
		expect(
			createContract(lakeShardShape).is(buildFoundryShardCoreFixture({ path: '../escape.zst' })),
		).toBe(false)
		expect(createContract(lakeSourceShape).is(buildFoundrySourceCoreFixture())).toBe(true)
	})
})
