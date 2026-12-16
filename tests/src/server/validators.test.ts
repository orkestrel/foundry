import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
	createGdriveClient,
	createSealGuard,
	isArchiveLimitCount,
	isArchiveRatioLimit,
	isArchiveReaderLimits,
	isCatalogBatchSize,
	isCatalogTimeout,
	isDriveClientInterface,
	isExternalCommandFunction,
	isGdriveBufferLimit,
	isGdriveTimeout,
	isLakeLicenceProof,
	isLakeParquetFunction,
	isSafeArchiveMember,
	isSafeRelativePath,
	isSafeReleaseName,
	isSealGuardInterface,
	isSealWindowWidth,
	isShardLimit,
	isShardStoreOptions,
	isValidInterpretCoverage,
	isValidInterpretLength,
	isZstdLevel,
} from '@src/server'
import { createServerScratchDir } from '../../setupServer.js'

const disposers: Array<() => void> = []

describe('server type guards and option validators', () => {
	afterEach(() => {
		while (disposers.length > 0) {
			disposers.pop()?.()
		}
	})

	it('validates numeric bounds, path safety, and enum literals strictly', () => {
		expect(isCatalogTimeout(0)).toBe(true)
		expect(isCatalogTimeout(-1)).toBe(false)
		expect(isCatalogBatchSize(5000)).toBe(true)
		expect(isCatalogBatchSize(0)).toBe(false)
		expect(isCatalogBatchSize(2_000_000)).toBe(false)
		expect(isValidInterpretCoverage(0.5)).toBe(true)
		expect(isValidInterpretCoverage(1.5)).toBe(false)
		expect(isValidInterpretLength(32_768)).toBe(true)
		expect(isValidInterpretLength(100_000)).toBe(false)
		expect(isSafeReleaseName('v1.2-sovereign')).toBe(true)
		expect(isSafeReleaseName('../escape')).toBe(false)
		expect(isSafeRelativePath('shards/sovereign-00000.jsonl.zst')).toBe(true)
		expect(isSafeRelativePath('../escape.json')).toBe(false)
		expect(isSafeArchiveMember('docs/a.txt')).toBe(true)
		expect(isSafeArchiveMember('../../etc/passwd')).toBe(false)
		expect(isSafeArchiveMember('C:\\windows\\system32')).toBe(false)
		expect(isSealWindowWidth(8)).toBe(true)
		expect(isSealWindowWidth(2)).toBe(false)
		expect(isShardLimit(1024)).toBe(true)
		expect(isShardLimit(0)).toBe(false)
		expect(isZstdLevel(6)).toBe(true)
		expect(isZstdLevel(23)).toBe(false)
		expect(isGdriveTimeout(120_000)).toBe(true)
		expect(isGdriveTimeout(0)).toBe(false)
		expect(isGdriveBufferLimit(16_384)).toBe(true)
		expect(isGdriveBufferLimit(64)).toBe(false)
		expect(isLakeLicenceProof('repository_file')).toBe(true)
		expect(isLakeLicenceProof('unknown_proof')).toBe(false)
	})

	it('validates structured option objects and callback guards without unsafe casts', () => {
		expect(isArchiveLimitCount(10)).toBe(true)
		expect(isArchiveRatioLimit(200)).toBe(true)
		expect(isArchiveReaderLimits({ entries: 100, entry: 1024, total: 4096, ratio: 50 })).toBe(true)
		expect(isArchiveReaderLimits({ entries: 0 })).toBe(false)
		expect(isShardStoreOptions({ limit: 4096, compress: true, level: 6 })).toBe(true)
		expect(isShardStoreOptions({ level: 0 })).toBe(false)
		expect(isExternalCommandFunction(async () => ({ stdout: '', stderr: '' }))).toBe(true)
		expect(isLakeParquetFunction(async function* () {})).toBe(true)
	})

	it('requires a valid digest property on SealGuardInterface checks', () => {
		const tmp = createServerScratchDir('foundry-val-')
		disposers.push(() => tmp.dispose())

		const guard = createSealGuard({ database: join(tmp.path, 'seal.sqlite') })
		expect(
			isSealGuardInterface({
				build: () => guard.snapshot(),
				snapshot: () => guard.snapshot(),
				guard: (p: string) => guard.guard(p),
				scan: (c: string) => guard.scan(c),
				ledgers: () => ({}),
				close: () => guard.close(),
			}),
		).toBe(false)

		expect(
			isSealGuardInterface({
				digest: 'a'.repeat(64),
				build: () => guard.snapshot(),
				snapshot: () => guard.snapshot(),
				guard: (p: string) => guard.guard(p),
				scan: (c: string) => guard.scan(c),
				ledgers: () => ({}),
				close: () => guard.close(),
			}),
		).toBe(true)
		expect(isDriveClientInterface(createGdriveClient())).toBe(true)
	})
})
