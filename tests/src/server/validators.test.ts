import { createScratch } from '@orkestrel/test/server'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
	createGDriveClient,
	createSealGuard,
	createTarByteQueue,
	isArchiveLimitCount,
	isArchiveRatioLimit,
	isArchiveReaderLimits,
	isCatalogBatchSize,
	isCatalogTimeout,
	isDriveClientInterface,
	isExternalCommandFunction,
	isGDriveBufferLimit,
	isGDriveTimeout,
	isLakeLicenceProof,
	isLakeParquetFunction,
	isSafeArchiveMember,
	isSafeReleaseName,
	isSealGuardInterface,
	isSealWindowWidth,
	isShardIndex,
	isShardLimit,
	isShardStoreOptions,
	isTarByteQueue,
	isValidInterpretCoverage,
	isValidInterpretLength,
	isZstdLevel,
} from '@src/server'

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
		expect(isSafeReleaseName('a'.repeat(54))).toBe(true)
		expect(isSafeReleaseName('a'.repeat(55))).toBe(false)
		expect(isSafeReleaseName('../escape')).toBe(false)
		expect(isSafeArchiveMember('docs/a.txt')).toBe(true)
		expect(isSafeArchiveMember('../../etc/passwd')).toBe(false)
		expect(isSafeArchiveMember('C:\\windows\\system32')).toBe(false)
		expect(isSafeArchiveMember('1:2')).toBe(false)
		expect(isSafeArchiveMember(':stream')).toBe(false)
		expect(isSafeArchiveMember('dir/0:alt.txt')).toBe(false)
		expect(isSafeArchiveMember(`docs/a${String.fromCharCode(7)}.txt`)).toBe(false)
		expect(isSafeArchiveMember('docs/a\n.txt')).toBe(false)
		expect(isSafeArchiveMember(`docs/a${String.fromCharCode(127)}.txt`)).toBe(false)
		expect(isSealWindowWidth(8)).toBe(true)
		expect(isSealWindowWidth(2)).toBe(false)
		expect(isShardLimit(1024)).toBe(true)
		expect(isShardLimit(0)).toBe(false)
		expect(isZstdLevel(6)).toBe(true)
		expect(isZstdLevel(23)).toBe(false)
		expect(isGDriveTimeout(120_000)).toBe(true)
		expect(isGDriveTimeout(0)).toBe(false)
		expect(isGDriveBufferLimit(16_384)).toBe(true)
		expect(isGDriveBufferLimit(64)).toBe(false)
		expect(isTarByteQueue(createTarByteQueue())).toBe(true)
		expect(isTarByteQueue({})).toBe(false)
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
		const tmp = createScratch({ prefix: 'foundry-val-' })
		disposers.push(() => tmp.destroy())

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
		expect(isDriveClientInterface(createGDriveClient())).toBe(true)
		expect(isShardIndex(0)).toBe(true)
		expect(isShardIndex(12)).toBe(true)
		expect(isShardIndex(-1)).toBe(false)
		expect(isShardIndex(1.5)).toBe(false)
	})
})
