import { createScratch } from '@orkestrel/test/server'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
	buildFoundryIntake,
	createFoundryStopwatch,
	createGDriveClient,
	createSealGuard,
	createTarByteQueue,
	FOUNDRY_METRICS,
	isArchiveLimitCount,
	isArchiveRatioLimit,
	isArchiveReaderLimits,
	isCatalogBatchSize,
	isCatalogTimeout,
	isDriveClientInterface,
	isExternalCommandFunction,
	isFoundryMetricHandler,
	isFoundryMetricName,
	isFoundryReading,
	isFoundryStopwatchInterface,
	isGDriveBufferLimit,
	isGDriveTimeout,
	isIntakeObject,
	isLakeCleanChunkRecord,
	isLakeCleanPrior,
	isLakeCleanResultRecord,
	isLakeLicenceProof,
	isLakeParquetFunction,
	isLakeRawInputRecord,
	isLakeWorkerTelemetry,
	isNonEmptyInputString,
	isPipelineWorkerCount,
	isSafeArchiveMember,
	isSafeReleaseName,
	isSealGuardInterface,
	isSealWindowWidth,
	isShardIndex,
	isShardLimit,
	isShardStoreOptions,
	isTarByteQueue,
	isTokenizerBinding,
	isValidInterpretCoverage,
	isValidInterpretLength,
	isZstdLevel,
} from '@src/server'
import { buildFoundryThrowingProxy, buildFoundryTokenizer } from '../../setup.js'
import {
	buildLakeCleanPriorFixture,
	buildLakeShardRowFixture,
	buildRawLakeInputFixture,
} from '../../setupServer.js'

const disposers: Array<() => void> = []
const PRIOR = buildLakeCleanPriorFixture('Clean prose recorded by a stored release.')

describe('server type guards and option validators', () => {
	afterEach(() => {
		while (disposers.length > 0) {
			disposers.pop()?.()
		}
	})

	it('accepts exactly the listed stage names and callable handlers', () => {
		expect(FOUNDRY_METRICS.every(isFoundryMetricName)).toBe(true)
		expect(['accuracy', 'INGEST', '', 0, undefined].some(isFoundryMetricName)).toBe(false)
		expect(isFoundryMetricHandler(() => undefined)).toBe(true)
		expect(isFoundryMetricHandler({ metric: 'read' })).toBe(false)
	})

	it.each([
		{ label: 'an empty reading', value: {}, accepted: true },
		{
			label: 'a full reading',
			value: {
				worker: 0,
				rows: 1,
				bytes: 2,
				cpu: 0.5,
				cache: { hits: 1, misses: 0 },
				memory: { resident: -4, heap: 8 },
				queue: { peak: 1, wait: 0 },
			},
			accepted: true,
		},
		{ label: 'an array', value: [], accepted: false },
		{ label: 'a text row count', value: { rows: '1' }, accepted: false },
		{ label: 'a cpu that is not a number', value: { cpu: Number.NaN }, accepted: false },
		{ label: 'a cache without misses', value: { cache: { hits: 1 } }, accepted: false },
		{ label: 'a memory without heap', value: { memory: { resident: 1 } }, accepted: false },
		{ label: 'a queue without wait', value: { queue: { peak: 1 } }, accepted: false },
		{ label: 'a numeric queue', value: { queue: 3 }, accepted: false },
		{ label: 'a negative worker', value: { worker: -1 }, accepted: false },
		{ label: 'a negative row count', value: { rows: -5 }, accepted: false },
		{ label: 'a negative byte count', value: { bytes: -1 }, accepted: false },
		{ label: 'a negative cpu', value: { cpu: -0.5 }, accepted: false },
		{ label: 'negative hits', value: { cache: { hits: -1, misses: 0 } }, accepted: false },
		{ label: 'negative misses', value: { cache: { hits: 0, misses: -1 } }, accepted: false },
		{ label: 'a negative peak', value: { queue: { peak: -1, wait: 0 } }, accepted: false },
		{ label: 'a negative wait', value: { queue: { peak: 0, wait: -1 } }, accepted: false },
		{
			label: 'a throwing accessor',
			value: {
				get cache() {
					throw new Error('unreadable')
				},
			},
			accepted: false,
		},
		{
			label: 'a throwing proxy',
			value: new Proxy(
				{},
				{
					get() {
						throw new Error('unreadable')
					},
				},
			),
			accepted: false,
		},
	])('answers $accepted for $label', ({ value, accepted }) => {
		expect(isFoundryReading(value)).toBe(accepted)
	})

	it.each([
		{
			label: 'a complete setup',
			value: { worker: 0, spawned: 5n, resident: 4096 },
			accepted: true,
		},
		{ label: 'an absent setup', value: undefined, accepted: false },
		{ label: 'a setup without a baseline', value: { worker: 0, spawned: 5n }, accepted: false },
		{
			label: 'a numeric spawn stamp',
			value: { worker: 0, spawned: 5, resident: 4096 },
			accepted: false,
		},
		{
			label: 'a negative worker index',
			value: { worker: -1, spawned: 5n, resident: 4096 },
			accepted: false,
		},
		{
			label: 'a fractional baseline',
			value: { worker: 0, spawned: 5n, resident: 0.5 },
			accepted: false,
		},
		{
			label: 'a throwing accessor',
			value: {
				worker: 0,
				get spawned() {
					throw new Error('unreadable')
				},
				resident: 4096,
			},
			accepted: false,
		},
	])('answers $accepted for $label as worker telemetry', ({ value, accepted }) => {
		expect(isLakeWorkerTelemetry(value)).toBe(accepted)
	})

	it.each<{ readonly label: string; readonly value: unknown }>([
		{ label: 'both parts', value: PRIOR },
		{ label: 'the key alone', value: { ...PRIOR, hygiene: undefined, signals: undefined } },
		{
			label: 'an empty signature and no coverage',
			value: {
				...PRIOR,
				signals: {
					...PRIOR.signals,
					signature: '',
					metrics: { ...PRIOR.signals.metrics, coverage: undefined },
				},
			},
		},
		{
			label: 'a structured clone',
			value: structuredClone(PRIOR),
		},
		{
			label: 'every bound at its edge',
			value: {
				...PRIOR,
				hygiene: { status: 'quarantined', total: 9, score: 0 },
				signals: { ...PRIOR.signals, metrics: { ...PRIOR.signals.metrics, coverage: 1 } },
			},
		},
	])('accepts a prior holding $label', ({ value }) => {
		expect(isLakeCleanPrior(value)).toBe(true)
	})

	it.each<{ readonly label: string; readonly value: unknown }>([
		{ label: 'an absent value', value: undefined },
		{ label: 'a null', value: null },
		{ label: 'an array', value: [PRIOR] },
		{ label: 'a short content digest', value: { ...PRIOR, content: 'ab' } },
		{ label: 'an unknown format', value: { ...PRIOR, format: 'docx' } },
		{ label: 'an unknown origin', value: { ...PRIOR, origin: 'unknown' } },
		{ label: 'an unknown structure', value: { ...PRIOR, structure: 'poem' } },
		{ label: 'an absent structure', value: { ...PRIOR, structure: undefined } },
		{ label: 'a null hygiene', value: { ...PRIOR, hygiene: null } },
		{
			label: 'an unknown hygiene status',
			value: { ...PRIOR, hygiene: { ...PRIOR.hygiene, status: 'spotless' } },
		},
		{
			label: 'a negative hygiene total',
			value: { ...PRIOR, hygiene: { ...PRIOR.hygiene, total: -1 } },
		},
		{
			label: 'a hygiene score over 1',
			value: { ...PRIOR, hygiene: { ...PRIOR.hygiene, score: 1.01 } },
		},
		{ label: 'a null signals part', value: { ...PRIOR, signals: null } },
		{
			label: 'an unknown modality',
			value: { ...PRIOR, signals: { ...PRIOR.signals, modality: 'audio' } },
		},
		{
			label: 'absent metrics',
			value: { ...PRIOR, signals: { ...PRIOR.signals, metrics: undefined } },
		},
		...['declarations', 'tables', 'grouped', 'unreadable', 'foreign'].flatMap((metric) =>
			[-1, 0.5, Number.NaN, '1', undefined].map((figure) => ({
				label: `a ${metric} count of ${String(figure)} (${typeof figure})`,
				value: {
					...PRIOR,
					signals: {
						...PRIOR.signals,
						metrics: { ...PRIOR.signals.metrics, [metric]: figure },
					},
				},
			})),
		),
		...[-0.1, 1.1, Number.NaN, null].map((coverage) => ({
			label: `a coverage of ${String(coverage)}`,
			value: {
				...PRIOR,
				signals: { ...PRIOR.signals, metrics: { ...PRIOR.signals.metrics, coverage } },
			},
		})),
		...['numeric', 'threshold', 'worked'].map((flag) => ({
			label: `a ${flag} flag of 1`,
			value: {
				...PRIOR,
				signals: { ...PRIOR.signals, signals: { ...PRIOR.signals.signals, [flag]: 1 } },
			},
		})),
		{
			label: 'an unknown density',
			value: {
				...PRIOR,
				signals: { ...PRIOR.signals, signals: { ...PRIOR.signals.signals, density: 'thin' } },
			},
		},
		{ label: 'absent flags', value: { ...PRIOR, signals: { ...PRIOR.signals, signals: null } } },
		{
			label: 'a signature that is no digest',
			value: { ...PRIOR, signals: { ...PRIOR.signals, signature: 'table' } },
		},
		{
			label: 'a throwing accessor',
			value: {
				...PRIOR,
				get signals() {
					throw new Error('unreadable')
				},
			},
		},
		{ label: 'a throwing proxy', value: buildFoundryThrowingProxy() },
	])('refuses a prior holding $label', ({ value }) => {
		expect(isLakeCleanPrior(value)).toBe(false)
	})

	it('accepts a live stopwatch and refuses a partial or throwing one', () => {
		expect(isFoundryStopwatchInterface(createFoundryStopwatch({ metric: () => undefined }))).toBe(
			true,
		)
		expect(isFoundryStopwatchInterface({ start: () => true, stop: () => true })).toBe(false)
		expect(isFoundryStopwatchInterface(undefined)).toBe(false)
		expect(
			isFoundryStopwatchInterface({
				get start() {
					throw new Error('unreadable')
				},
			}),
		).toBe(false)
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

		expect(isPipelineWorkerCount(1)).toBe(true)
		expect(isPipelineWorkerCount(64)).toBe(true)
		expect(isPipelineWorkerCount(0)).toBe(false)
		expect(isPipelineWorkerCount(65)).toBe(false)
		expect(isNonEmptyInputString('valid')).toBe(true)
		expect(isNonEmptyInputString('  ')).toBe(false)
		expect(isNonEmptyInputString('bad\n')).toBe(false)

		const realIntake = buildFoundryIntake()
		disposers.push(() => realIntake.destroy())
		expect(isIntakeObject(realIntake)).toBe(true)
		expect(isIntakeObject({ extract: () => undefined })).toBe(false)

		const tok = buildFoundryTokenizer()
		const hex64 = createHash('sha256').update('tok', 'utf8').digest('hex')
		expect(isTokenizerBinding({ instance: tok, digest: hex64 })).toBe(true)
		expect(isTokenizerBinding({ instance: {}, digest: hex64 })).toBe(false)

		const sampleRaw = buildRawLakeInputFixture({ key: 'val-raw-1' })
		expect(isLakeRawInputRecord(sampleRaw)).toBe(true)
		expect(isLakeRawInputRecord({ key: 'only-key' })).toBe(false)

		const sampleChunk = {
			zone: 'sovereign' as const,
			canonical: false,
			deferred: false,
			source: {
				id: hex64,
				name: 'src',
				locator: 'https://example.org/src',
				digest: hex64,
				date: '2026-12-17',
				publisher: 'Org',
				licence: 'MIT',
				evidence: 'LICENSE',
				verified: true,
			},
			key: 'val-chunk-1',
			origin: 0,
			subchunk: 0,
			digest: hex64,
			signature: new Uint32Array(128),
			tokens: 12,
			row: buildLakeShardRowFixture(hex64, 'Clean sample prose.'),
			document: { id: hex64 },
			characters: 19,
		}
		expect(isLakeCleanChunkRecord(sampleChunk)).toBe(true)
		expect(isLakeCleanChunkRecord({ ...sampleChunk, signature: [] })).toBe(false)
		expect(
			isLakeCleanResultRecord({
				chunks: [sampleChunk],
				quarantines: [{ key: 'k', stage: 'licence' }],
				seal: 0,
				pii: 0,
			}),
		).toBe(true)
		expect(isLakeCleanResultRecord({ chunks: [], quarantines: [], seal: -1, pii: 0 })).toBe(false)
	})
})
