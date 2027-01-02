import type { Digest } from '@orkestrel/infer'
import type { IntakeInterface } from '@orkestrel/intake'
import type { SQLiteDatabaseInterface, SQLiteStatementInterface } from '@orkestrel/sqlite'
import type {
	FoundryZone,
	LakeReleaseManifest,
	LakeShard,
	LakeShardRow,
	LakeSignalMode,
	LakeSource,
	LakeTokenCount,
} from '@src/core'
import type {
	AsyncRowChannelInterface,
	CatalogQuarantine,
	FoundryMetricHandler,
	FoundryMetricName,
	FoundryStopwatchInterface,
	LakeCleanCacheOptions,
	LakeCleanerInterface,
	LakeCleanResult,
	LakeDedupMode,
	LakeIngestInput,
	LakeIngestResult,
	LakeParquetFunction,
	LakePipelineInterface,
	LakePipelineOptions,
	LakeRawInput,
	LakeTokenizerDescriptor,
	LakeWorkerPoolInterface,
	SealGuardInterface,
	SourceAccumulatorInterface,
	StreamingDedupIndexInterface,
} from '../types.js'
import {
	attempt,
	defaultOption,
	isArray,
	isBoolean,
	isRecord,
	isSafeInteger,
	isString,
	lazyOption,
	optionalOption,
	optionFaultToError,
	resolveOptions,
	settle,
} from '@orkestrel/contract'
import { createTokenizer, tokenizerToMetadata } from '@orkestrel/infer'
import { createNDJSONParser } from '@orkestrel/ndjson'
import { createSQLiteDatabase } from '@orkestrel/sqlite'
import { createHash, randomUUID } from 'node:crypto'
import {
	closeSync,
	cpSync,
	createReadStream,
	existsSync,
	mkdirSync,
	openSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from 'node:fs'
import { availableParallelism, totalmem } from 'node:os'
import { basename, dirname, resolve } from 'node:path'
import { PassThrough } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createZstdDecompress } from 'node:zlib'
import {
	computeSampleKey,
	FOUNDRY_HYGIENE_VERSION,
	FOUNDRY_NORMALIZER_VERSION,
	FOUNDRY_PII_VERSION,
	FoundryError,
	isFoundryDateString,
	isFoundryDigestString,
	isFoundryError,
	isLakeSignalMode,
	parseFoundryValue,
} from '@src/core'
import { ShardStore } from '../archives/ShardStore.js'
import { CatalogStore } from '../catalogs/CatalogStore.js'
import {
	DEFAULT_CATALOG_BATCH,
	DEFAULT_CHANNEL_HIGH_WATER,
	DEFAULT_MEMORY_DEDUP_MIN_RAM_BYTES,
	DEFAULT_MINHASH_CODE_THRESHOLD,
	DEFAULT_MINHASH_PROSE_THRESHOLD,
	FOUNDRY_SIGNALS_VERSION,
	DEFAULT_PIPELINE_WORKER_BATCH,
	DEFAULT_PIPELINE_WORKER_BYTES,
	DEFAULT_SPOOL_BUFFER_BYTES,
	FOUNDRY_SCRATCH_CACHE_KB,
} from '../constants.js'
import {
	createAsyncRowChannel,
	createFoundryStopwatch,
	createLakeCleaner,
	createLakeWorkerPool,
	createMemoryDedupIndex,
	createSealGuard,
	createSourceAccumulator,
	createStreamingDedupIndex,
} from '../factories.js'
import {
	acquireLakeWriteLock,
	assertNoSymlinkPath,
	assertZstdFrames,
	attachSpoolEntryLocation,
	buildFoundryIntake,
	commitLakeZoneSwap,
	computeCacheCounts,
	computeCanonicalDigestSync,
	computeFileDigestSync,
	computePipelineWorkers,
	decodeStrictUTF8,
	iterateExpandedRawInputs,
	iterateLocationBatches,
	iterateSpoolBatches,
	matchesZoneReleaseShardName,
	measurePayloadBytes,
	openZstdFrameWriter,
	readSQLiteNumber,
	readSQLiteString,
	recoverLakeZoneSwapJournal,
	requireCatalogField,
	resolveZonePaths,
	takeIteratorBatch,
	writeAllSync,
	writeReleaseArtifacts,
} from '../helpers.js'
import { SealGuard } from '../seals/SealGuard.js'
import {
	parseFoundryOriginValue,
	parseFoundryVerifierClass,
	parseFoundryZoneValue,
	parseLakeModalityValue,
	parseLakeSourceFormatValue,
	parseLakeStructureValue,
} from '../parsers.js'
import {
	isCatalogBatchSize,
	isLakeCleanCacheOptions,
	isLakeCleanResultRecord,
	isLakeDedupMode,
	isLakeParquetFunction,
	isLakeTokenizerDescriptor,
	isNonEmptyInputString,
	isPipelineWorkerCount,
	isSafeReleaseName,
	isSealGuardInterface,
	isSealWindowWidth,
	isShardStoreOptions,
	isTokenizerBinding,
} from '../validators.js'

/**
 * Streams heterogeneous raw datasets through licence, seal, PII, interpret, and dedup gates into isolated zone catalogs.
 *
 * @example
 * ```ts
 * import { LakePipeline } from './LakePipeline.js'
 *
 * const pipeline = new LakePipeline({ shards: { compress: false } })
 * ```
 */
export class LakePipeline implements LakePipelineInterface {
	readonly #batch: number
	readonly #workers: number
	readonly #shards: ShardStore
	readonly #parquet: LakeParquetFunction | undefined
	readonly #dedup: LakeDedupMode
	readonly #signals: LakeSignalMode
	readonly #reuse: boolean

	/** Creates a streaming ingestion pipeline configured with batch, worker, shard, Parquet, dedup, signal, and reuse options. */
	constructor(options?: LakePipelineOptions) {
		const resolved = resolveOptions(
			options ?? {},
			{
				batch: defaultOption(isCatalogBatchSize, DEFAULT_CATALOG_BATCH),
				workers: lazyOption(isPipelineWorkerCount, () =>
					computePipelineWorkers(availableParallelism()),
				),
				shards: defaultOption(isShardStoreOptions, {}),
				parquet: optionalOption(isLakeParquetFunction),
				dedup: defaultOption(isLakeDedupMode, 'auto'),
				signals: defaultOption(isLakeSignalMode, 'full'),
				reuse: defaultOption(isBoolean, false),
			},
			{
				door: 'LakePipeline',
				refuse: (fault) =>
					new FoundryError(optionFaultToError(fault).message, {
						code: 'ARGUMENT',
						context: { key: fault.key, reason: fault.reason },
					}),
			},
		)
		this.#batch = resolved.batch
		this.#workers = resolved.workers
		this.#shards = new ShardStore(resolved.shards)
		this.#parquet = resolved.parquet
		this.#dedup = resolved.dedup
		this.#signals = resolved.signals
		this.#reuse = resolved.reuse
	}

	/** Ingests raw records into isolated zone catalogs and writes an immutable release atomically. */
	async ingest(input: LakeIngestInput): Promise<LakeIngestResult> {
		const metric = input.metric
		if (metric === undefined) return this.#ingestRelease(input, undefined, undefined)
		const stopwatch = createFoundryStopwatch({ metric })
		stopwatch.start('ingest')
		try {
			const result = await this.#ingestRelease(input, metric, stopwatch)
			const { sovereign, adapter, stress } = result.counts
			stopwatch.tally('ingest', { rows: sovereign + adapter + stress })
			return result
		} finally {
			stopwatch.stop()
		}
	}

	async #ingestRelease(
		input: LakeIngestInput,
		metric: FoundryMetricHandler | undefined,
		stopwatch: FoundryStopwatchInterface | undefined,
	): Promise<LakeIngestResult> {
		if (!isSafeReleaseName(input.release)) {
			throw new FoundryError(`Invalid release identifier "${String(input.release)}".`, {
				code: 'ARGUMENT',
			})
		}
		if (!isString(input.root) || input.root.trim().length === 0 || /\p{Cc}/u.test(input.root)) {
			throw new FoundryError('LakePipeline.ingest requires a non-empty root directory.', {
				code: 'ARGUMENT',
			})
		}
		if (!isSealGuardInterface(input.seal)) {
			throw new FoundryError('LakePipeline.ingest requires a valid SealGuardInterface.', {
				code: 'SEAL',
			})
		}
		if (input.compress !== undefined && !isBoolean(input.compress)) {
			throw new FoundryError('LakePipeline.ingest compress option must be boolean.', {
				code: 'ARGUMENT',
			})
		}
		if (input.version !== undefined && (!isSafeInteger(input.version) || input.version < 1)) {
			throw new FoundryError(
				'LakePipeline.ingest version option must be a positive safe integer.',
				{
					code: 'ARGUMENT',
				},
			)
		}
		if (
			typeof input.inputs !== 'object' ||
			input.inputs === null ||
			(!(Symbol.asyncIterator in input.inputs) && !(Symbol.iterator in input.inputs))
		) {
			throw new FoundryError(
				'LakePipeline.ingest requires an iterable or async-iterable inputs stream.',
				{ code: 'ARGUMENT' },
			)
		}
		if (
			input.tokenizer !== undefined &&
			!isTokenizerBinding(input.tokenizer) &&
			!isLakeTokenizerDescriptor(input.tokenizer)
		) {
			throw new FoundryError(
				'LakePipeline.ingest tokenizer must bind an instance and digest, or a path and digest.',
				{ code: 'ARGUMENT' },
			)
		}
		const tokenizerPath = input.tokenizer?.path
		if (tokenizerPath !== undefined && !isNonEmptyInputString(tokenizerPath)) {
			throw new FoundryError('LakePipeline.ingest tokenizer path must be a non-empty string.', {
				code: 'ARGUMENT',
			})
		}
		if (input.cache !== undefined && !isLakeCleanCacheOptions(input.cache)) {
			throw new FoundryError(
				'LakePipeline.ingest cache requires a directory, a key, and a source digest.',
				{ code: 'ARGUMENT' },
			)
		}
		// The cache identity names no carried reading, so a replay could not tell one from a computed one.
		if (input.cache !== undefined && this.#reuse) {
			throw new FoundryError('LakePipeline.ingest refuses a cache together with reuse.', {
				code: 'ARGUMENT',
				context: { key: 'cache' },
			})
		}
		const tokenizerDigest = input.tokenizer?.digest
		const releaseVersion = input.version ?? 1
		const rootDir = resolve(input.root)
		assertNoSymlinkPath(rootDir)
		const paths = resolveZonePaths(input.root, input.release)
		assertNoSymlinkPath(dirname(paths.sovereign.directory), rootDir)
		assertNoSymlinkPath(paths.sovereign.directory, rootDir)
		assertNoSymlinkPath(paths.adapter.shards, rootDir)
		assertNoSymlinkPath(paths.stress.shards, rootDir)
		for (const suffix of ['', '-wal', '-shm']) {
			assertNoSymlinkPath(`${paths.adapter.catalog}${suffix}`, rootDir)
			assertNoSymlinkPath(`${paths.stress.catalog}${suffix}`, rootDir)
		}
		const releaseLock = acquireLakeWriteLock(input.root, `ingest:${input.release}`)
		try {
			recoverLakeZoneSwapJournal(input.root)
			if (
				existsSync(paths.sovereign.directory) ||
				(existsSync(paths.adapter.shards) &&
					readdirSync(paths.adapter.shards).some((n) =>
						matchesZoneReleaseShardName(n, 'adapter', input.release),
					)) ||
				(existsSync(paths.stress.shards) &&
					readdirSync(paths.stress.shards).some((n) =>
						matchesZoneReleaseShardName(n, 'stress', input.release),
					))
			) {
				throw new FoundryError(
					`Release "${input.release}" already exists under "${input.root}"; immutable releases cannot be overwritten.`,
					{ code: 'PUBLISH', context: { release: input.release } },
				)
			}

			const beforeLedgers = input.seal.ledgers(input.ledgers)
			const sealDigest = input.seal.digest
			const intake = buildFoundryIntake()
			const nowIso = new Date().toISOString()

			const runNonce = `${String(Date.now())}-${randomUUID().slice(0, 8)}`
			const tmpDir = resolve(resolve(input.root), `.tmp-ingest-${input.release}-${runNonce}`)
			const sovereignStageDir = resolve(
				dirname(paths.sovereign.directory),
				`.tmp-${input.release}-${runNonce}`,
			)
			const sovereignStageShardsDir = resolve(sovereignStageDir, 'shards')
			const adapterStageShardsDir = resolve(tmpDir, 'adapter-shards')
			const stressStageShardsDir = resolve(tmpDir, 'stress-shards')
			const sovereignStageCatalogPath = resolve(
				sovereignStageDir,
				'catalog',
				'sovereign-lake.sqlite',
			)

			const sovSpoolPath = resolve(tmpDir, 'sovereign.ndjson')
			const adpSpoolPath = resolve(tmpDir, 'adapter.ndjson')
			const strSpoolPath = resolve(tmpDir, 'stress.ndjson')
			const sovLocPath = resolve(tmpDir, 'sovereign-loc.ndjson')
			const adpLocPath = resolve(tmpDir, 'adapter-loc.ndjson')
			const strLocPath = resolve(tmpDir, 'stress-loc.ndjson')
			const canonicalSpoolPath = resolve(tmpDir, 'canonical.ndjson')

			const activeChannels = new Set<AsyncRowChannelInterface<LakeShardRow>>()
			const allChannels: Array<AsyncRowChannelInterface<LakeShardRow>> = []
			const shardPromises: Array<Promise<unknown>> = []
			const closers: Array<() => void> = []

			try {
				mkdirSync(tmpDir, { recursive: true })
				mkdirSync(sovereignStageShardsDir, { recursive: true })
				mkdirSync(adapterStageShardsDir, { recursive: true })
				mkdirSync(stressStageShardsDir, { recursive: true })

				const channelOptions = {
					limit: DEFAULT_CHANNEL_HIGH_WATER,
					...(stopwatch === undefined ? {} : { metered: true }),
				}
				const sovChannel = createAsyncRowChannel<LakeShardRow>(channelOptions)
				const adpChannel = createAsyncRowChannel<LakeShardRow>(channelOptions)
				const strChannel = createAsyncRowChannel<LakeShardRow>(channelOptions)
				activeChannels.add(sovChannel)
				activeChannels.add(adpChannel)
				activeChannels.add(strChannel)

				const openFds = new Set<number>()
				const sovSpoolFd = openSync(sovSpoolPath, 'w')
				openFds.add(sovSpoolFd)
				closers.push(() => {
					if (openFds.delete(sovSpoolFd)) closeSync(sovSpoolFd)
				})
				const adpSpoolFd = openSync(adpSpoolPath, 'w')
				openFds.add(adpSpoolFd)
				closers.push(() => {
					if (openFds.delete(adpSpoolFd)) closeSync(adpSpoolFd)
				})
				const strSpoolFd = openSync(strSpoolPath, 'w')
				openFds.add(strSpoolFd)
				closers.push(() => {
					if (openFds.delete(strSpoolFd)) closeSync(strSpoolFd)
				})
				const sovLocFd = openSync(sovLocPath, 'w')
				openFds.add(sovLocFd)
				closers.push(() => {
					if (openFds.delete(sovLocFd)) closeSync(sovLocFd)
				})
				const adpLocFd = openSync(adpLocPath, 'w')
				openFds.add(adpLocFd)
				closers.push(() => {
					if (openFds.delete(adpLocFd)) closeSync(adpLocFd)
				})
				const strLocFd = openSync(strLocPath, 'w')
				openFds.add(strLocFd)
				closers.push(() => {
					if (openFds.delete(strLocFd)) closeSync(strLocFd)
				})
				const canonicalSpoolFd = openSync(canonicalSpoolPath, 'w')
				openFds.add(canonicalSpoolFd)
				closers.push(() => {
					if (openFds.delete(canonicalSpoolFd)) closeSync(canonicalSpoolFd)
				})
				const sovSpool = this.#openSpoolWriter(sovSpoolFd, DEFAULT_SPOOL_BUFFER_BYTES)
				const adpSpool = this.#openSpoolWriter(adpSpoolFd, DEFAULT_SPOOL_BUFFER_BYTES)
				const strSpool = this.#openSpoolWriter(strSpoolFd, DEFAULT_SPOOL_BUFFER_BYTES)
				const sovLocSpool = this.#openSpoolWriter(sovLocFd, DEFAULT_SPOOL_BUFFER_BYTES)
				const adpLocSpool = this.#openSpoolWriter(adpLocFd, DEFAULT_SPOOL_BUFFER_BYTES)
				const strLocSpool = this.#openSpoolWriter(strLocFd, DEFAULT_SPOOL_BUFFER_BYTES)
				const canonicalSpool = this.#openSpoolWriter(canonicalSpoolFd, DEFAULT_SPOOL_BUFFER_BYTES)

				const writeOptsBase = {
					release: input.release,
					...(input.compress === undefined ? {} : { compress: input.compress }),
					...(stopwatch === undefined ? {} : { stopwatch }),
				}
				const sovShardPromise = this.#shards
					.write(sovereignStageShardsDir, sovChannel.iterate(), {
						...writeOptsBase,
						zone: 'sovereign',
						prefix: `sovereign-${input.release}`,
						locate: (loc) => sovLocSpool.write(loc),
					})
					.catch((error: unknown) => {
						sovChannel.fail(error)
						throw error
					})
				const adpShardPromise = this.#shards
					.write(adapterStageShardsDir, adpChannel.iterate(), {
						...writeOptsBase,
						zone: 'adapter',
						prefix: `adapter-${input.release}`,
						locate: (loc) => adpLocSpool.write(loc),
					})
					.catch((error: unknown) => {
						adpChannel.fail(error)
						throw error
					})
				const strShardPromise = this.#shards
					.write(stressStageShardsDir, strChannel.iterate(), {
						...writeOptsBase,
						zone: 'stress',
						prefix: `stress-${input.release}`,
						locate: (loc) => strLocSpool.write(loc),
					})
					.catch((error: unknown) => {
						strChannel.fail(error)
						throw error
					})
				sovShardPromise.then(undefined, () => undefined)
				adpShardPromise.then(undefined, () => undefined)
				strShardPromise.then(undefined, () => undefined)
				allChannels.push(sovChannel, adpChannel, strChannel)
				shardPromises.push(sovShardPromise, adpShardPromise, strShardPromise)

				const dedupPaths: Record<FoundryZone, string> = {
					sovereign: resolve(tmpDir, 'dedup-sovereign.sqlite'),
					adapter: resolve(tmpDir, 'dedup-adapter.sqlite'),
					stress: resolve(tmpDir, 'dedup-stress.sqlite'),
				}
				const sourceAccPaths: Record<FoundryZone, string> = {
					sovereign: resolve(tmpDir, 'sov-sources.sqlite'),
					adapter: resolve(tmpDir, 'adp-sources.sqlite'),
					stress: resolve(tmpDir, 'str-sources.sqlite'),
				}
				const dedupMap = new Map<FoundryZone, StreamingDedupIndexInterface>()
				const sourceAccMap = new Map<FoundryZone, SourceAccumulatorInterface>()
				const createdDedupPaths = new Set<string>()
				const metrics = {
					sovereign: 0,
					sovereignTokens: 0,
					adapter: 0,
					stress: 0,
					quarantined: 0,
					quarantinesStaged: 0,
					duplicate: 0,
					seal: 0,
					pii: 0,
				}
				const metricsDB = this.#openMetricsScratch(resolve(tmpDir, 'pipeline-metrics.sqlite'))
				closers.push(() => metricsDB.close())
				const stmtStageQuarantine = metricsDB.prepare(
					'INSERT INTO staged_quarantines (item_key, source, format, stage, reason, detail, date) VALUES (?, ?, ?, ?, ?, ?, ?)',
				)
				const stmtInsertGroup = metricsDB.prepare(
					'INSERT OR IGNORE INTO canonical_groups (group_key, source_id, first_seq) VALUES (?, ?, ?)',
				)
				const stmtInsertClaimed = metricsDB.prepare(
					'INSERT OR IGNORE INTO claimed_final_ids (zone, record_id) VALUES (?, ?)',
				)
				const groupOrder = { next: 0 }
				const seenSourceIds = new Set<string>()
				const stmtInsertSource = metricsDB.prepare(
					'INSERT OR IGNORE INTO canonical_sources (id, payload) VALUES (?, ?)',
				)
				const stmtInsertChunk = metricsDB.prepare(
					'INSERT INTO canonical_chunks (group_key, zone, origin_chunk_index, sub_chunk_index, doc_key, content_digest) VALUES (?, ?, ?, ?, ?, ?)',
				)
				const existingAdpCatalog = existsSync(paths.adapter.catalog)
					? new CatalogStore({ zone: 'adapter', path: paths.adapter.catalog, readonly: true })
					: undefined
				if (existingAdpCatalog !== undefined) {
					closers.push(() => existingAdpCatalog.close())
				}
				const existingStrCatalog = existsSync(paths.stress.catalog)
					? new CatalogStore({ zone: 'stress', path: paths.stress.catalog, readonly: true })
					: undefined
				if (existingStrCatalog !== undefined) {
					closers.push(() => existingStrCatalog.close())
				}
				existingAdpCatalog?.open()
				existingStrCatalog?.open()
				const commitContext = {
					metricsDB,
					metrics,
					nowIso,
					tokenizerDigest,
					existingAdpCatalog,
					existingStrCatalog,
					dedupMap,
					dedupPaths,
					createdDedupPaths,
					sourceAccMap,
					sourceAccPaths,
					closers,
					sovChannel,
					adpChannel,
					strChannel,
					sovSpool,
					adpSpool,
					strSpool,
					canonicalSpool,
					stmtStageQuarantine,
					stmtInsertGroup,
					stmtInsertClaimed,
					stmtInsertSource,
					stmtInsertChunk,
					groupOrder,
					seenSourceIds,
				}
				const cachePlan =
					input.cache === undefined
						? undefined
						: this.#resolveCleanCache(input.cache, sealDigest, tokenizerDigest)
				const cachedPlan =
					cachePlan !== undefined && this.#matchesCleanCache(cachePlan) ? cachePlan : undefined
				const recorder =
					cachePlan === undefined || cachedPlan !== undefined
						? undefined
						: this.#openCleanCacheWriter(cachePlan)
				const cleanedBatches =
					cachedPlan === undefined
						? this.#cleanInputs(input, sealDigest, nowIso, intake, metric, stopwatch)
						: stopwatch === undefined
							? this.#readCleanCache(cachedPlan.file)
							: this.#replayCleanCache(cachedPlan.file, stopwatch)
				if (cachePlan !== undefined) {
					stopwatch?.tally('clean', { cache: { hits: 0, misses: 0 } })
				}
				try {
					for await (const cleanedBatch of cleanedBatches) {
						await recorder?.write(cleanedBatch)
						await this.#commitCleanedBatch(cleanedBatch, commitContext, stopwatch)
					}
					if (recorder !== undefined) {
						if (input.seal.digest !== sealDigest) {
							throw new FoundryError('Seal digest changed while ingest was in flight.', {
								code: 'SEAL',
							})
						}
						await recorder.commit()
					}
				} catch (error) {
					await recorder?.abort()
					throw error
				}

				for (const dedup of dedupMap.values()) {
					attempt(() => dedup.close())
				}
				dedupMap.clear()
				for (const dbPath of createdDedupPaths) {
					for (const suffix of ['', '-wal', '-shm']) {
						attempt(() => {
							rmSync(`${dbPath}${suffix}`, { force: true })
						})
					}
				}
				createdDedupPaths.clear()

				canonicalSpool.flush()
				if (openFds.delete(canonicalSpoolFd)) closeSync(canonicalSpoolFd)
				const hasCanonicalSpooled =
					metricsDB.prepare('SELECT 1 AS hit FROM canonical_chunks LIMIT 1').get() !== undefined
				if (hasCanonicalSpooled) {
					stopwatch?.start('order')
					try {
						await this.#flushCanonicalSpool({
							metricsDB,
							metrics,
							canonicalSpoolPath,
							channels: { sovereign: sovChannel, adapter: adpChannel, stress: strChannel },
							spools: { sovereign: sovSpool, adapter: adpSpool, stress: strSpool },
							getSourceAcc: (zone) =>
								this.#ensureZoneSourceAcc(zone, sourceAccMap, sourceAccPaths, closers),
							existingCatalogs: { adapter: existingAdpCatalog, stress: existingStrCatalog },
							stopwatch,
						})
					} finally {
						stopwatch?.stop('order')
					}
				}
				attempt(() => {
					rmSync(canonicalSpoolPath, { force: true })
				})

				existingAdpCatalog?.close()
				existingStrCatalog?.close()

				for (const spool of [sovSpool, adpSpool, strSpool]) spool.flush()
				for (const fd of [sovSpoolFd, adpSpoolFd, strSpoolFd]) {
					if (openFds.delete(fd)) closeSync(fd)
				}

				for (const channel of [sovChannel, adpChannel, strChannel]) {
					if (activeChannels.delete(channel)) channel.close()
				}

				const [sovShardsRes, adpShardsRes, strShardsRes] = await Promise.all([
					sovShardPromise,
					adpShardPromise,
					strShardPromise,
				])
				shardPromises.length = 0

				for (const spool of [sovLocSpool, adpLocSpool, strLocSpool]) spool.flush()
				for (const fd of [sovLocFd, adpLocFd, strLocFd]) {
					if (openFds.delete(fd)) closeSync(fd)
				}

				const sovCount = metrics.sovereign
				const sovTokens = metrics.sovereignTokens
				const adpCount = metrics.adapter
				const strCount = metrics.stress
				const quarantinedCount = metrics.quarantined
				const stagedQuarantineCount = metrics.quarantinesStaged
				const duplicateCount = metrics.duplicate
				const sealCount = metrics.seal
				const piiCount = metrics.pii

				const versionUpdate = {
					seal: sealDigest,
					versions: Object.freeze({
						pii: FOUNDRY_PII_VERSION,
						hygiene: FOUNDRY_HYGIENE_VERSION,
						signals: FOUNDRY_SIGNALS_VERSION,
					}),
					signals: this.#signals,
				}

				const sovereignManifest: LakeReleaseManifest | undefined =
					sovCount > 0
						? await this.#stageSovereignRelease(
								sovereignStageDir,
								sovereignStageCatalogPath,
								sovSpoolPath,
								sovLocPath,
								sourceAccMap.get('sovereign') ??
									this.#ensureZoneSourceAcc('sovereign', sourceAccMap, sourceAccPaths, closers),
								sovShardsRes.shards,
								releaseVersion,
								input.release,
								sealDigest,
								versionUpdate,
								nowIso,
								sovCount,
								sovTokens,
								stopwatch,
							)
						: undefined

				const adpStageCatalogPath = resolve(tmpDir, 'adapter.sqlite')
				const strStageCatalogPath = resolve(tmpDir, 'stress-lake.sqlite')
				if (adpCount > 0) {
					stopwatch?.start('catalog')
					try {
						this.#copySQLiteSnapshot(paths.adapter.catalog, adpStageCatalogPath)
						const adpCatalog = new CatalogStore({ zone: 'adapter', path: adpStageCatalogPath })
						try {
							adpCatalog.open()
							await this.#flushZoneCatalog(
								adpCatalog,
								adpSpoolPath,
								adpLocPath,
								sourceAccMap.get('adapter') ??
									this.#ensureZoneSourceAcc('adapter', sourceAccMap, sourceAccPaths, closers),
								adpShardsRes.shards,
								stopwatch,
							)
							adpCatalog.stamp(versionUpdate)
							adpCatalog.compact()
						} finally {
							adpCatalog.close()
						}
					} finally {
						stopwatch?.stop('catalog')
					}
				}

				if (strCount > 0 || stagedQuarantineCount > 0) {
					stopwatch?.start('catalog')
					try {
						this.#copySQLiteSnapshot(paths.stress.catalog, strStageCatalogPath)
						const stressCatalog = new CatalogStore({ zone: 'stress', path: strStageCatalogPath })
						try {
							stressCatalog.open()
							if (strCount > 0) {
								await this.#flushZoneCatalog(
									stressCatalog,
									strSpoolPath,
									strLocPath,
									sourceAccMap.get('stress') ??
										this.#ensureZoneSourceAcc('stress', sourceAccMap, sourceAccPaths, closers),
									strShardsRes.shards,
									stopwatch,
								)
							}
							if (stagedQuarantineCount > 0) {
								this.#flushStagedQuarantines(metricsDB, stressCatalog)
							}
							stressCatalog.stamp(versionUpdate)
							stressCatalog.compact()
						} finally {
							stressCatalog.close()
						}
						// A quarantine-only catalog inserts no document, so it reports the zero it measured.
						stopwatch?.tally('catalog', { rows: 0 })
					} finally {
						stopwatch?.stop('catalog')
					}
				}

				if (input.seal.digest !== sealDigest) {
					throw new FoundryError('Seal digest changed while ingest was in flight.', {
						code: 'SEAL',
					})
				}
				input.seal.ledgers(input.ledgers, beforeLedgers)

				for (const closeFn of [...closers].reverse()) {
					attempt(closeFn)
				}
				closers.length = 0
				const backupDir = resolve(tmpDir, 'swap-backups')
				commitLakeZoneSwap({
					root: input.root,
					staging: tmpDir,
					backup: backupDir,
					...(sovereignManifest === undefined
						? {}
						: { sovereign: { stage: sovereignStageDir, live: paths.sovereign.directory } }),
					...(adpCount > 0
						? {
								adapter: {
									catalog: { stage: adpStageCatalogPath, live: paths.adapter.catalog },
									shards: {
										stage: adapterStageShardsDir,
										live: paths.adapter.shards,
										names: adpShardsRes.shards.map((shard) => basename(shard.path)),
									},
								},
							}
						: {}),
					...(strCount > 0 || stagedQuarantineCount > 0
						? {
								stress: {
									catalog: { stage: strStageCatalogPath, live: paths.stress.catalog },
									...(strCount > 0
										? {
												shards: {
													stage: stressStageShardsDir,
													live: paths.stress.shards,
													names: strShardsRes.shards.map((shard) => basename(shard.path)),
												},
											}
										: {}),
								},
							}
						: {}),
				})
				attempt(() => {
					rmSync(sovereignStageDir, { recursive: true, force: true })
				})
				attempt(() => {
					rmSync(tmpDir, { recursive: true, force: true })
				})
				return Object.freeze({
					release: input.release,
					...(sovereignManifest === undefined ? {} : { sovereign: sovereignManifest }),
					counts: Object.freeze({
						sovereign: sovCount,
						adapter: adpCount,
						stress: strCount,
						quarantined: quarantinedCount,
						duplicate: duplicateCount,
						seal: sealCount,
						pii: piiCount,
					}),
				})
			} catch (error) {
				for (const channel of allChannels) {
					channel.fail(error)
				}
				activeChannels.clear()
				if (shardPromises.length > 0) {
					await Promise.allSettled(shardPromises)
					shardPromises.length = 0
				}
				for (const closeFn of [...closers].reverse()) {
					attempt(closeFn)
				}
				const preserveTmp = isFoundryError(error) && error.context?.['preserveTmpDir'] === true
				if (!preserveTmp) {
					attempt(() => {
						rmSync(sovereignStageDir, { recursive: true, force: true })
					})
					attempt(() => {
						rmSync(tmpDir, { recursive: true, force: true })
					})
				}
				throw error
			} finally {
				for (const closeFn of [...closers].reverse()) {
					attempt(closeFn)
				}
				if (stopwatch !== undefined) {
					for (const { queue } of allChannels) {
						if (queue !== undefined) stopwatch.tally('shard', { queue })
					}
				}
			}
		} finally {
			releaseLock()
		}
	}

	// Coalesces JSON lines into one buffer; the caller flushes before it closes the descriptor.
	#openSpoolWriter(
		fd: number,
		limit: number,
	): { readonly write: (payload: unknown) => void; readonly flush: () => void } {
		const buffer = Buffer.allocUnsafe(limit)
		const state = { used: 0 }
		return {
			write: (payload) => {
				const line = `${JSON.stringify(payload)}\n`
				const size = Buffer.byteLength(line, 'utf8')
				if (state.used > 0 && state.used + size > limit) {
					writeAllSync(fd, buffer.subarray(0, state.used))
					state.used = 0
				}
				if (size > limit) {
					writeAllSync(fd, line)
					return
				}
				state.used += buffer.write(line, state.used, 'utf8')
			},
			flush: () => {
				if (state.used === 0) return
				writeAllSync(fd, buffer.subarray(0, state.used))
				state.used = 0
			},
		}
	}

	#loadTokenizer(descriptor: LakeTokenizerDescriptor): {
		readonly instance: ReturnType<typeof createTokenizer>
		readonly digest: Digest
	} {
		const bytes = readFileSync(descriptor.path)
		if (createHash('sha256').update(bytes).digest('hex') !== descriptor.digest) {
			throw new FoundryError(`Tokenizer SHA-256 mismatch for "${descriptor.path}".`, {
				code: 'DIGEST',
				context: { path: descriptor.path },
			})
		}
		const text = decodeStrictUTF8(bytes)
		if (text === undefined) {
			throw new FoundryError(`Tokenizer "${descriptor.path}" is not valid UTF-8.`, {
				code: 'ARGUMENT',
				context: { path: descriptor.path },
			})
		}
		return { instance: createTokenizer(tokenizerToMetadata(text)), digest: descriptor.digest }
	}

	// Opens the throttled guard the worker threads use, so an in-process clean skips a vault stat per scan.
	// `ingest` still brackets the run with unthrottled `digest` and `ledgers` checks on the caller's guard.
	#openThrottledCleanerSeal(
		seal: SealGuardInterface,
		expectedDigest: Digest,
	): { readonly seal: SealGuardInterface; readonly close: () => void } {
		if (!(seal instanceof SealGuard)) {
			return { seal, close: () => undefined }
		}
		if (Reflect.get(seal, Symbol.for('@orkestrel/foundry:sealCustomPatterns')) === true) {
			return { seal, close: () => undefined }
		}
		if (!isString(seal.database) || seal.database.length === 0 || !existsSync(seal.database)) {
			return { seal, close: () => undefined }
		}
		const windowsProbe = attempt(() => {
			const probeDb = createSQLiteDatabase({ path: seal.database, readonly: true, timeout: 5000 })
			try {
				probeDb.connect()
				const row = probeDb.prepare('SELECT windows_json FROM seal_snapshot WHERE id = 1').get()
				const rawWindows = row !== undefined ? row['windows_json'] : undefined
				const parsed = parseFoundryValue(rawWindows, isArray)
				return parsed !== undefined && parsed.length > 0 && parsed.every(isSealWindowWidth)
					? parsed
					: undefined
			} finally {
				attempt(() => probeDb.close())
			}
		})
		const windows = windowsProbe.success ? windowsProbe.value : undefined
		const configuredWindows: unknown = Reflect.get(
			seal,
			Symbol.for('@orkestrel/foundry:sealWindows'),
		)
		if (
			isArray(configuredWindows) &&
			windows !== undefined &&
			(configuredWindows.length !== windows.length ||
				configuredWindows.some((width, idx) => width !== windows[idx]))
		) {
			return { seal, close: () => undefined }
		}
		const openOutcome = attempt(() =>
			createSealGuard({
				database: seal.database,
				...(seal.key.length > 0 ? { key: seal.key } : {}),
				...(windows === undefined ? {} : { windows }),
				recheck: 5_000,
			}),
		)
		if (!openOutcome.success) return { seal, close: () => undefined }
		const throttled = openOutcome.value
		const snapOutcome = attempt(() => throttled.snapshot())
		if (!snapOutcome.success) {
			attempt(() => throttled.close())
			return { seal, close: () => undefined }
		}
		if (snapOutcome.value.digest !== expectedDigest) {
			attempt(() => throttled.close())
			throw new FoundryError('Seal snapshot digest drifted from pipeline digest.', {
				code: 'SEAL',
			})
		}
		return {
			seal: throttled,
			close: () => {
				attempt(() => throttled.close())
			},
		}
	}

	// Yields cleaned batches in input order, spawning workers only once the input outgrows a small probe.
	async *#cleanInputs(
		input: LakeIngestInput,
		sealDigest: Digest,
		nowIso: string,
		intake: IntakeInterface,
		metric: FoundryMetricHandler | undefined,
		stopwatch: FoundryStopwatchInterface | undefined,
	): AsyncGenerator<readonly LakeCleanResult[]> {
		const tokenizer = input.tokenizer
		const descriptor: LakeTokenizerDescriptor | undefined =
			tokenizer?.path === undefined
				? undefined
				: { path: resolve(tokenizer.path), digest: tokenizer.digest }
		const canUseWorkerPool =
			this.#workers > 1 && (tokenizer === undefined || descriptor !== undefined)
		const pending: LakeRawInput[] = []
		const inFlight: Array<Promise<readonly LakeCleanResult[]>> = []
		const state: { bytes: number; pool: LakeWorkerPoolInterface | undefined } = {
			bytes: 0,
			pool: undefined,
		}
		const cleanup: { closeSeal: (() => void) | undefined } = { closeSeal: undefined }
		const expanded = iterateExpandedRawInputs(input.inputs, this.#parquet)
		const inputs = stopwatch === undefined ? expanded : this.#meterInputs(expanded, stopwatch)
		const cached = input.cache !== undefined
		try {
			if (canUseWorkerPool) {
				for await (const raw of inputs) {
					const rowBytes = measurePayloadBytes(raw.payload)
					if (
						state.pool !== undefined &&
						pending.length > 0 &&
						state.bytes + rowBytes > DEFAULT_PIPELINE_WORKER_BYTES
					) {
						const batch = pending.splice(0, pending.length)
						this.#dispatchBatch(state.pool, batch, inFlight, cached, stopwatch)
						state.bytes = 0
						if (inFlight.length >= this.#workers * 4) {
							const head = inFlight.shift()
							if (head !== undefined) {
								yield await (stopwatch === undefined ? head : this.#awaitWindow(head, stopwatch))
							}
						}
					}
					pending.push(raw)
					state.bytes += rowBytes
					if (state.pool === undefined && pending.length <= 64 && state.bytes <= 524_288) continue
					const pool =
						state.pool ??
						createLakeWorkerPool({
							workers: this.#workers,
							database: input.seal.database,
							...(input.seal.key.length > 0 ? { key: input.seal.key } : {}),
							digest: sealDigest,
							now: nowIso,
							signals: this.#signals,
							reuse: this.#reuse,
							...(descriptor === undefined ? {} : { tokenizer: descriptor }),
							...(metric === undefined ? {} : { metric }),
						})
					state.pool = pool
					if (
						pending.length < DEFAULT_PIPELINE_WORKER_BATCH &&
						state.bytes < DEFAULT_PIPELINE_WORKER_BYTES
					) {
						continue
					}
					this.#dispatchBatch(pool, pending.splice(0, pending.length), inFlight, cached, stopwatch)
					state.bytes = 0
					if (inFlight.length >= this.#workers * 4) {
						const head = inFlight.shift()
						if (head !== undefined) {
							yield await (stopwatch === undefined ? head : this.#awaitWindow(head, stopwatch))
						}
					}
				}
				if (state.pool !== undefined) {
					if (pending.length > 0) {
						const batch = pending.splice(0, pending.length)
						this.#dispatchBatch(state.pool, batch, inFlight, cached, stopwatch)
					}
					for (const cleaning of inFlight) yield await cleaning
					return
				}
				if (pending.length === 0) return
			}

			const binding =
				tokenizer !== undefined && 'instance' in tokenizer
					? { instance: tokenizer.instance, digest: tokenizer.digest }
					: descriptor === undefined
						? undefined
						: this.#loadTokenizer(descriptor)
			const cleanerSeal = this.#openThrottledCleanerSeal(input.seal, sealDigest)
			cleanup.closeSeal = cleanerSeal.close
			const cleaner = createLakeCleaner({
				seal: cleanerSeal.seal,
				digest: sealDigest,
				now: nowIso,
				intake,
				signals: this.#signals,
				reuse: this.#reuse,
				...(binding === undefined ? {} : { tokenizer: binding }),
			})
			if (stopwatch !== undefined) {
				const rows = canUseWorkerPool ? pending.values() : inputs
				yield* this.#meterCleaning(rows, cleaner, cached, stopwatch)
				return
			}
			const results: LakeCleanResult[] = []
			for await (const raw of canUseWorkerPool ? pending : inputs) {
				results.push(await cleaner.clean(raw))
				if (results.length >= 64) yield results.splice(0, results.length)
			}
			if (results.length > 0) yield results
		} finally {
			cleanup.closeSeal?.()
			await state.pool?.close()
		}
	}

	// Yields the inputs unchanged while timing each pull, so the time a consumer holds a row stays out of `read`.
	async *#meterInputs(
		inputs: AsyncGenerator<LakeRawInput>,
		stopwatch: FoundryStopwatchInterface,
	): AsyncGenerator<LakeRawInput> {
		try {
			while (true) {
				const sizes: number[] = []
				try {
					while (sizes.length < 64) {
						const step = await this.#pull(inputs, 'read', stopwatch)
						if (step.done === true) return
						sizes.push(measurePayloadBytes(step.value.payload))
						yield step.value
					}
				} finally {
					this.#tallyInputs('read', sizes, stopwatch)
				}
			}
		} finally {
			await inputs.return(undefined)
		}
	}

	// Cleans in process while timing each row, and tallies on every exit so rows cleaned before a throw still count.
	async *#meterCleaning(
		rows: Iterator<LakeRawInput> | AsyncIterator<LakeRawInput>,
		cleaner: LakeCleanerInterface,
		cached: boolean,
		stopwatch: FoundryStopwatchInterface,
	): AsyncGenerator<readonly LakeCleanResult[]> {
		try {
			while (true) {
				const sizes: number[] = []
				const results: LakeCleanResult[] = []
				try {
					while (sizes.length < 64) {
						const step = await rows.next()
						if (step.done === true) break
						stopwatch.start('clean')
						try {
							results.push(await cleaner.clean(step.value))
						} finally {
							stopwatch.stop('clean')
						}
						sizes.push(measurePayloadBytes(step.value.payload))
					}
				} finally {
					if (sizes.length > 0) {
						this.#tallyInputs('clean', sizes, stopwatch)
						if (cached) stopwatch.tally('clean', { cache: { hits: 0, misses: sizes.length } })
					}
				}
				if (results.length > 0) yield results
				if (sizes.length < 64) return
			}
		} catch (error) {
			// Discards a failure to close the rows, as the unmetered loop does, so the first error survives.
			await settle(() => rows.return?.(undefined))
			throw error
		} finally {
			await rows.return?.(undefined)
		}
	}

	async #pull<T>(
		source: AsyncGenerator<T>,
		name: FoundryMetricName,
		stopwatch: FoundryStopwatchInterface,
	): Promise<IteratorResult<T>> {
		stopwatch.start(name)
		try {
			return await source.next()
		} finally {
			stopwatch.stop(name)
		}
	}

	// Tallies one batch of rows from the log of their payload sizes.
	#tallyInputs(
		name: FoundryMetricName,
		sizes: readonly number[],
		stopwatch: FoundryStopwatchInterface,
	): void {
		stopwatch.tally(name, {
			rows: sizes.length,
			bytes: sizes.reduce((sum, size) => sum + size, 0),
		})
	}

	// Marks a failed batch as handled, because the ordered consumer awaits it only after earlier batches.
	#dispatchBatch(
		pool: LakeWorkerPoolInterface,
		batch: readonly LakeRawInput[],
		inFlight: Array<Promise<readonly LakeCleanResult[]>>,
		cached: boolean,
		stopwatch: FoundryStopwatchInterface | undefined,
	): void {
		const cleaning = pool.clean(batch)
		void cleaning.catch(() => undefined)
		inFlight.push(cleaning)
		if (stopwatch === undefined) return
		stopwatch.tally('read', { queue: { peak: inFlight.length, wait: 0 } })
		if (!cached) return
		// Counts at fulfilment, because a consumer that throws never reaches a batch already cleaned.
		void cleaning.then(
			(results) => stopwatch.tally('clean', { cache: { hits: 0, misses: results.length } }),
			() => undefined,
		)
	}

	// Awaits the oldest batch of a full window, during which the reads stand parked.
	async #awaitWindow(
		head: Promise<readonly LakeCleanResult[]>,
		stopwatch: FoundryStopwatchInterface,
	): Promise<readonly LakeCleanResult[]> {
		const parked = performance.now()
		try {
			return await head
		} finally {
			stopwatch.tally('read', { queue: { peak: 0, wait: performance.now() - parked } })
		}
	}

	#resolveCleanCache(
		cache: LakeCleanCacheOptions,
		sealDigest: Digest,
		tokenizerDigest: Digest | undefined,
	): {
		readonly file: string
		readonly metadata: string
		readonly stem: string
		readonly identity: Readonly<Record<string, string | number | null>>
	} {
		const directory = resolve(cache.directory)
		assertNoSymlinkPath(directory)
		mkdirSync(directory, { recursive: true })
		const slug = cache.key
			.replace(/[^a-zA-Z0-9_-]+/gu, '-')
			.slice(0, 64)
			.replace(/^-+|-+$/gu, '')
		const keyDigest = createHash('sha256').update(cache.key, 'utf8').digest('hex').slice(0, 16)
		const stem = resolve(directory, `${slug.length === 0 ? 'bucket' : slug}-${keyDigest}`)
		const file = `${stem}.cache.jsonl.zst`
		const metadata = `${stem}.cache.meta.json`
		assertNoSymlinkPath(file)
		assertNoSymlinkPath(metadata)
		return {
			file,
			metadata,
			stem,
			identity: {
				version: 1,
				key: cache.key,
				sourceDigest: cache.sourceDigest,
				sealDigest,
				piiVersion: FOUNDRY_PII_VERSION,
				hygieneVersion: FOUNDRY_HYGIENE_VERSION,
				signalsVersion: FOUNDRY_SIGNALS_VERSION,
				normalizerVersion: FOUNDRY_NORMALIZER_VERSION,
				signals: this.#signals,
				tokenizerDigest: tokenizerDigest ?? null,
			},
		}
	}

	#matchesCleanCache(plan: {
		readonly file: string
		readonly metadata: string
		readonly identity: Readonly<Record<string, string | number | null>>
	}): boolean {
		const outcome = attempt(() => {
			if (!statSync(plan.file).isFile() || !statSync(plan.metadata).isFile()) return false
			const stored = parseFoundryValue(readFileSync(plan.metadata, 'utf8'), isRecord)
			if (stored === undefined) return false
			const fields = Object.entries(plan.identity)
			return (
				Object.keys(stored).length === fields.length + 1 &&
				fields.every(([field, value]) => stored[field] === value) &&
				isFoundryDigestString(stored['dataDigest']) &&
				computeFileDigestSync(plan.file) === stored['dataDigest']
			)
		})
		return outcome.success && outcome.value
	}

	#openCleanCacheWriter(plan: {
		readonly file: string
		readonly metadata: string
		readonly stem: string
		readonly identity: Readonly<Record<string, string | number | null>>
	}): {
		readonly write: (results: readonly LakeCleanResult[]) => Promise<void>
		readonly commit: () => Promise<void>
		readonly abort: () => Promise<void>
	} {
		const nonce = randomUUID().slice(0, 8)
		const stagedFile = `${plan.stem}.tmp-${nonce}.cache.jsonl.zst`
		const stagedMetadata = `${plan.stem}.tmp-${nonce}.cache.meta.json`
		const controller = new AbortController()
		const writer = openZstdFrameWriter(stagedFile, { level: 3, signal: controller.signal })
		return {
			write: async (results) => {
				if (results.length === 0) return
				await writer.write(results.map((result) => this.#renderCachedResult(result)).join(''))
			},
			commit: async () => {
				const { digest } = await writer.finish()
				writeFileSync(
					stagedMetadata,
					`${JSON.stringify({ ...plan.identity, dataDigest: digest })}\n`,
					{ encoding: 'utf8', flag: 'wx' },
				)
				renameSync(stagedFile, plan.file)
				renameSync(stagedMetadata, plan.metadata)
			},
			abort: async () => {
				controller.abort()
				await writer.abort()
				for (const staged of [stagedFile, stagedMetadata]) {
					attempt(() => {
						rmSync(staged, { force: true })
					})
				}
			},
		}
	}

	#renderCachedResult(result: LakeCleanResult): string {
		const chunks = result.chunks.map(({ signature, ...chunk }) => ({
			...chunk,
			minHashB64: Buffer.from(
				signature.buffer,
				signature.byteOffset,
				signature.byteLength,
			).toString('base64'),
		}))
		return `${JSON.stringify({ ...result, chunks })}\n`
	}

	#hydrateCachedResult(entry: unknown, file: string): LakeCleanResult {
		const chunks = isRecord(entry) ? entry['chunks'] : undefined
		const candidate: unknown =
			isRecord(entry) && isArray(chunks)
				? {
						...entry,
						chunks: chunks.map((chunk) => {
							if (!isRecord(chunk) || !isString(chunk['minHashB64'])) return undefined
							const { minHashB64, ...fields } = chunk
							const bytes = Buffer.from(String(minHashB64), 'base64')
							if (bytes.byteLength === 0 || bytes.byteLength % 4 !== 0) return undefined
							const signature = new Uint32Array(bytes.byteLength / 4)
							new Uint8Array(signature.buffer).set(bytes)
							return { ...fields, signature }
						}),
					}
				: undefined
		if (!isLakeCleanResultRecord(candidate)) {
			throw new FoundryError(`Malformed clean cache entry in "${file}".`, { code: 'ARCHIVE' })
		}
		return candidate
	}

	async *#readCleanCache(file: string): AsyncGenerator<readonly LakeCleanResult[]> {
		assertZstdFrames('LakePipeline.ingest')
		const source = createReadStream(file, { highWaterMark: DEFAULT_SPOOL_BUFFER_BYTES })
		const lines = new PassThrough({ encoding: 'utf8' })
		const controller = new AbortController()
		const piping = settle(() =>
			pipeline(source, createZstdDecompress(), lines, { signal: controller.signal }),
		)
		const parser = createNDJSONParser({ strict: true })
		const results: LakeCleanResult[] = []
		try {
			for await (const piece of lines) {
				for (const entry of parser.parse(String(piece))) {
					results.push(this.#hydrateCachedResult(entry, file))
					if (results.length >= 64) yield results.splice(0, results.length)
				}
			}
			for (const entry of parser.flush()) {
				results.push(this.#hydrateCachedResult(entry, file))
			}
			const outcome = await piping
			if (!outcome.success) throw outcome.error
			if (results.length > 0) yield results
		} finally {
			controller.abort()
			await piping
		}
	}

	async *#replayCleanCache(
		file: string,
		stopwatch: FoundryStopwatchInterface,
	): AsyncGenerator<readonly LakeCleanResult[]> {
		const batches = this.#readCleanCache(file)
		try {
			while (true) {
				const step = await this.#pull(batches, 'clean', stopwatch)
				if (step.done === true) return
				const hits = step.value.length
				stopwatch.tally('clean', { rows: hits, cache: { hits, misses: 0 } })
				yield step.value
			}
		} finally {
			stopwatch.tally('clean', { rows: 0 })
			await batches.return(undefined)
		}
	}

	#copySQLiteSnapshot(srcPath: string, destPath: string): void {
		for (const suffix of ['', '-wal', '-shm']) {
			const srcFile = `${srcPath}${suffix}`
			const destFile = `${destPath}${suffix}`
			assertNoSymlinkPath(srcFile)
			assertNoSymlinkPath(destFile)
			if (existsSync(srcFile)) {
				cpSync(srcFile, destFile, { force: true, dereference: false })
			}
		}
	}

	#openMetricsScratch(scratchPath: string): SQLiteDatabaseInterface {
		const db = createSQLiteDatabase({ path: scratchPath })
		db.connect()
		db.execute(`
			PRAGMA journal_mode = WAL;
			PRAGMA journal_size_limit = 67108864;
			PRAGMA synchronous = OFF;
			PRAGMA temp_store = MEMORY;
			PRAGMA locking_mode = EXCLUSIVE;
			PRAGMA cache_size = ${String(FOUNDRY_SCRATCH_CACHE_KB)};
			PRAGMA mmap_size = 0;
			CREATE TABLE IF NOT EXISTS staged_quarantines (
				seq INTEGER PRIMARY KEY,
				item_key TEXT NOT NULL,
				source TEXT NOT NULL,
				format TEXT,
				stage TEXT NOT NULL,
				reason TEXT NOT NULL,
				detail TEXT,
				date TEXT NOT NULL
			) STRICT;
			CREATE TABLE IF NOT EXISTS canonical_groups (
				group_key TEXT PRIMARY KEY,
				source_id TEXT NOT NULL,
				first_seq INTEGER NOT NULL
			) WITHOUT ROWID, STRICT;
			CREATE INDEX IF NOT EXISTS idx_canonical_groups_order ON canonical_groups (first_seq ASC, group_key ASC);
			CREATE TABLE IF NOT EXISTS canonical_chunks (
				seq INTEGER PRIMARY KEY,
				group_key TEXT NOT NULL,
				zone TEXT NOT NULL,
				origin_chunk_index INTEGER NOT NULL,
				sub_chunk_index INTEGER NOT NULL,
				doc_key TEXT NOT NULL,
				content_digest TEXT NOT NULL
			) STRICT;
			CREATE INDEX IF NOT EXISTS idx_canonical_chunks_group_zone
				ON canonical_chunks (group_key, zone, origin_chunk_index ASC, sub_chunk_index ASC, seq ASC);
			CREATE TABLE IF NOT EXISTS canonical_sources (
				id TEXT PRIMARY KEY,
				payload TEXT NOT NULL
			) WITHOUT ROWID, STRICT;
			CREATE TABLE IF NOT EXISTS resolved_chunks (
				seq INTEGER PRIMARY KEY,
				group_key TEXT NOT NULL,
				zone TEXT NOT NULL,
				record_id TEXT NOT NULL,
				chunk_index INTEGER NOT NULL,
				chunk_count INTEGER NOT NULL,
				parent_digest TEXT NOT NULL
			) WITHOUT ROWID, STRICT;
			CREATE INDEX IF NOT EXISTS idx_resolved_chunks_group_zone ON resolved_chunks (group_key, zone);
			CREATE TABLE IF NOT EXISTS claimed_final_ids (
				zone TEXT NOT NULL,
				record_id TEXT NOT NULL,
				PRIMARY KEY (zone, record_id)
			) WITHOUT ROWID, STRICT;
			CREATE TABLE IF NOT EXISTS skipped_canonical_chunks (
				seq INTEGER PRIMARY KEY
			) WITHOUT ROWID, STRICT;
		`)
		return db
	}

	#loadCanonicalSource(
		sourceId: string,
		stmtSource: ReturnType<SQLiteDatabaseInterface['prepare']>,
		sourceCache: Map<string, LakeSource>,
		lookups: boolean[] | undefined,
	): LakeSource {
		const cached = sourceCache.get(sourceId)
		lookups?.push(cached !== undefined)
		if (cached !== undefined) return cached
		const srcRow = stmtSource.get([sourceId])
		const rawSrcPayload = readSQLiteString(srcRow, 'payload')
		const parsed = this.#parseCanonicalSourceJSON(rawSrcPayload)
		if (sourceCache.size >= 4_096) sourceCache.clear()
		sourceCache.set(sourceId, parsed)
		return parsed
	}

	#parseCanonicalSourceJSON(sourcePayload: string): LakeSource {
		const parsed = parseFoundryValue(sourcePayload, isRecord)
		if (
			parsed === undefined ||
			!isString(parsed['id']) ||
			!isString(parsed['name']) ||
			!isString(parsed['locator']) ||
			!isString(parsed['digest']) ||
			!isString(parsed['date']) ||
			!isString(parsed['publisher']) ||
			!isString(parsed['licence']) ||
			!isString(parsed['evidence']) ||
			typeof parsed['verified'] !== 'boolean'
		) {
			throw new FoundryError('Corrupt canonical source record in pipeline scratch store.', {
				code: 'ARCHIVE',
			})
		}
		const attribution = parsed['attribution']
		const compilation = parsed['compilation']
		return Object.freeze({
			id: parsed['id'],
			name: parsed['name'],
			locator: parsed['locator'],
			digest: parsed['digest'],
			date: parsed['date'],
			publisher: parsed['publisher'],
			licence: parsed['licence'],
			evidence: parsed['evidence'],
			...(isString(attribution) ? { attribution } : {}),
			...(isString(compilation) ? { compilation } : {}),
			verified: parsed['verified'],
		})
	}

	async #resolveCanonicalParents(
		metricsDB: SQLiteDatabaseInterface,
		existingCatalogs: {
			readonly adapter: CatalogStore | undefined
			readonly stress: CatalogStore | undefined
		},
	): Promise<void> {
		const stmtInsertResolved = metricsDB.prepare(
			'INSERT OR REPLACE INTO resolved_chunks (seq, group_key, zone, record_id, chunk_index, chunk_count, parent_digest) VALUES (?, ?, ?, ?, ?, ?, ?)',
		)
		const stmtInsertClaimed = metricsDB.prepare(
			'INSERT OR IGNORE INTO claimed_final_ids (zone, record_id) VALUES (?, ?)',
		)
		const stmtHasClaimed = metricsDB.prepare(
			'SELECT 1 AS hit FROM claimed_final_ids WHERE zone = ? AND record_id = ?',
		)
		const stmtInsertSkipped = metricsDB.prepare(
			'INSERT OR IGNORE INTO skipped_canonical_chunks (seq) VALUES (?)',
		)
		const stmtChunks = metricsDB.prepare(
			'SELECT zone, seq, doc_key, content_digest FROM canonical_chunks WHERE group_key = ? ORDER BY zone ASC, origin_chunk_index ASC, sub_chunk_index ASC, seq ASC',
		)
		const stmtGroupPage = metricsDB.prepare(
			'SELECT first_seq, group_key, source_id FROM canonical_groups WHERE (first_seq, group_key) > (?, ?) ORDER BY first_seq ASC, group_key ASC LIMIT 512',
		)
		const pendingResolved: Array<{
			readonly seq: number
			readonly groupKey: string
			readonly zoneName: string
			readonly recordId: string
			readonly chunkIdx: number
			readonly chunkCount: number
			readonly parentDigest: string
		}> = []
		const pendingSkipped: number[] = []
		const pageClaimed = new Set<string>()
		const pageCursor = { firstSeq: 0, groupKey: '' }
		const pageState = { count: 0 }
		while (true) {
			const groupRows = stmtGroupPage.all([pageCursor.firstSeq, pageCursor.groupKey])
			if (groupRows.length === 0) break
			const lastGroup = groupRows[groupRows.length - 1]
			if (lastGroup !== undefined) {
				pageCursor.firstSeq = readSQLiteNumber(lastGroup, 'first_seq')
				pageCursor.groupKey = readSQLiteString(lastGroup, 'group_key')
			}
			for (const groupRow of groupRows) {
				const groupKey = readSQLiteString(groupRow, 'group_key')
				const sourceId = readSQLiteString(groupRow, 'source_id')
				const chunkRows = stmtChunks.all([groupKey])
				const zoneSlices: Array<{
					readonly zoneName: string
					readonly rows: Array<{
						readonly seq: number
						readonly chunkKey: string
						readonly contentDigest: string
					}>
				}> = []
				for (const chunkRow of chunkRows) {
					const zoneName = readSQLiteString(chunkRow, 'zone')
					const seq = readSQLiteNumber(chunkRow, 'seq')
					const chunkKey = readSQLiteString(chunkRow, 'doc_key')
					const contentDigest = readSQLiteString(chunkRow, 'content_digest')
					const tail = zoneSlices[zoneSlices.length - 1]
					if (tail !== undefined && tail.zoneName === zoneName) {
						tail.rows.push({ seq, chunkKey, contentDigest })
					} else {
						zoneSlices.push({ zoneName, rows: [{ seq, chunkKey, contentDigest }] })
					}
				}
				for (const slice of zoneSlices) {
					const { zoneName, rows } = slice
					const finalCount = rows.length
					const hasher = createHash('sha256')
					hasher.update(`foundry-canonical-parent-v1\0${sourceId}\n`, 'utf8')
					const sliceResolved: Array<{
						readonly seq: number
						readonly recordId: string
						readonly chunkIdx: number
					}> = []
					for (let chunkIdx = 0; chunkIdx < finalCount; chunkIdx += 1) {
						const entry = rows[chunkIdx]
						if (entry === undefined) continue
						const finalRecordId = computeCanonicalDigestSync({
							source: sourceId,
							key: entry.chunkKey,
							chunkIndex: chunkIdx,
						})
						const claimedKey = `${zoneName}\0${finalRecordId}`
						const alreadyClaimed =
							pageClaimed.has(claimedKey) ||
							stmtHasClaimed.get([zoneName, finalRecordId]) !== undefined ||
							(zoneName === 'adapter' && existingCatalogs.adapter?.has(finalRecordId) === true) ||
							(zoneName === 'stress' && existingCatalogs.stress?.has(finalRecordId) === true)
						if (alreadyClaimed) {
							pendingSkipped.push(entry.seq)
							continue
						}
						pageClaimed.add(claimedKey)
						hasher.update(`${String(chunkIdx)}:${entry.chunkKey}:${entry.contentDigest}\n`, 'utf8')
						sliceResolved.push({ seq: entry.seq, recordId: finalRecordId, chunkIdx })
					}
					const parentDigest = hasher.digest('hex')
					for (const resolved of sliceResolved) {
						pendingResolved.push({
							seq: resolved.seq,
							groupKey,
							zoneName,
							recordId: resolved.recordId,
							chunkIdx: resolved.chunkIdx,
							chunkCount: finalCount,
							parentDigest,
						})
					}
					if (pendingResolved.length + pendingSkipped.length >= 4_096) {
						this.#flushPendingResolved(
							metricsDB,
							pendingResolved,
							pendingSkipped,
							pageClaimed,
							stmtInsertClaimed,
							stmtInsertResolved,
							stmtInsertSkipped,
						)
					}
				}
			}
			this.#flushPendingResolved(
				metricsDB,
				pendingResolved,
				pendingSkipped,
				pageClaimed,
				stmtInsertClaimed,
				stmtInsertResolved,
				stmtInsertSkipped,
			)
			pageState.count += 1
			if (pageState.count % 16 === 0) {
				attempt(() => metricsDB.prepare('PRAGMA wal_checkpoint(PASSIVE)').get())
			}
			if (groupRows.length < 512) break
		}
	}

	async #flushCanonicalSpool(params: {
		readonly metricsDB: SQLiteDatabaseInterface
		readonly metrics: {
			sovereign: number
			sovereignTokens: number
			adapter: number
			stress: number
			duplicate: number
		}
		readonly canonicalSpoolPath: string
		readonly channels: {
			readonly sovereign: AsyncRowChannelInterface<LakeShardRow>
			readonly adapter: AsyncRowChannelInterface<LakeShardRow>
			readonly stress: AsyncRowChannelInterface<LakeShardRow>
		}
		readonly spools: Readonly<Record<FoundryZone, { readonly write: (payload: unknown) => void }>>
		readonly getSourceAcc: (zone: FoundryZone) => SourceAccumulatorInterface
		readonly existingCatalogs: {
			readonly adapter: CatalogStore | undefined
			readonly stress: CatalogStore | undefined
		}
		readonly stopwatch: FoundryStopwatchInterface | undefined
	}): Promise<void> {
		await this.#resolveCanonicalParents(params.metricsDB, params.existingCatalogs)
		const stmtResolvedRange = params.metricsDB.prepare(
			'SELECT seq, record_id, chunk_index, chunk_count, parent_digest FROM resolved_chunks WHERE seq BETWEEN ? AND ?',
		)
		const stmtSkippedRange = params.metricsDB.prepare(
			'SELECT seq FROM skipped_canonical_chunks WHERE seq BETWEEN ? AND ?',
		)
		const stmtSource = params.metricsDB.prepare(
			'SELECT payload FROM canonical_sources WHERE id = ?',
		)
		const sourceCache = new Map<string, LakeSource>()
		for await (const rawBatch of iterateSpoolBatches(params.canonicalSpoolPath, this.#batch)) {
			if (rawBatch.length === 0) continue
			const seqBounds = { min: Number.POSITIVE_INFINITY, max: Number.NEGATIVE_INFINITY }
			for (const entry of rawBatch) {
				const entrySeq = entry['seq']
				if (!isSafeInteger(entrySeq)) {
					throw new FoundryError('Invalid entry in canonical reclean spool.', { code: 'ARCHIVE' })
				}
				if (entrySeq < seqBounds.min) seqBounds.min = entrySeq
				if (entrySeq > seqBounds.max) seqBounds.max = entrySeq
			}
			const resolvedMap = new Map<
				number,
				{
					readonly recordId: string
					readonly chunkIndex: number
					readonly chunkCount: number
					readonly parentDigest: string
				}
			>()
			for (const row of stmtResolvedRange.all([seqBounds.min, seqBounds.max])) {
				resolvedMap.set(readSQLiteNumber(row, 'seq'), {
					recordId: readSQLiteString(row, 'record_id'),
					chunkIndex: readSQLiteNumber(row, 'chunk_index', -1),
					chunkCount: readSQLiteNumber(row, 'chunk_count', 0),
					parentDigest: readSQLiteString(row, 'parent_digest'),
				})
			}
			const skippedSet = new Set<number>()
			for (const row of stmtSkippedRange.all([seqBounds.min, seqBounds.max])) {
				skippedSet.add(readSQLiteNumber(row, 'seq'))
			}
			const lookups: boolean[] | undefined = params.stopwatch === undefined ? undefined : []
			try {
				for (const entry of rawBatch) {
					const seq = entry['seq']
					const zone = parseFoundryZoneValue(entry['zone'])
					const groupKey = entry['groupKey']
					const sourceId = entry['sourceId']
					const text = entry['text']
					const date = entry['date']
					const sourceName = entry['sourceName']
					const sourceDigest = entry['sourceDigest']
					const docRaw = entry['document']
					const characters = entry['characters']
					const sealRaw = isRecord(docRaw) ? docRaw['seal'] : undefined
					const taxRaw = isRecord(docRaw) ? docRaw['taxonomy'] : undefined
					const digestsRaw = isRecord(docRaw) ? docRaw['digests'] : undefined
					const tokensRaw = isRecord(docRaw) ? docRaw['tokens'] : undefined
					const modality = isRecord(taxRaw) ? parseLakeModalityValue(taxRaw['modality']) : undefined
					const structure = isRecord(taxRaw)
						? parseLakeStructureValue(taxRaw['structure'])
						: undefined
					const format = isRecord(taxRaw) ? parseLakeSourceFormatValue(taxRaw['format']) : undefined
					const origin = isRecord(taxRaw) ? parseFoundryOriginValue(taxRaw['origin']) : undefined
					const verifierRaw = isRecord(taxRaw) ? taxRaw['verifier'] : undefined
					const verifier = parseFoundryVerifierClass(verifierRaw)
					const key = isRecord(docRaw) ? docRaw['key'] : undefined
					const domain = isRecord(taxRaw) ? taxRaw['domain'] : undefined
					const category = isRecord(taxRaw) ? taxRaw['category'] : undefined
					const language = isRecord(taxRaw) ? taxRaw['language'] : undefined
					const generator = isRecord(taxRaw) ? taxRaw['generator'] : undefined
					const licence = isRecord(docRaw) ? docRaw['licence'] : undefined
					const evidence = isRecord(docRaw) ? docRaw['evidence'] : undefined
					const attribution = isRecord(docRaw) ? docRaw['attribution'] : undefined
					const contentDigest = isRecord(digestsRaw) ? digestsRaw['content'] : undefined
					const sealDigest = isRecord(sealRaw) ? sealRaw['digest'] : undefined
					const tokenCount = isRecord(tokensRaw) ? tokensRaw['count'] : undefined
					if (
						!isSafeInteger(seq) ||
						zone === undefined ||
						!isString(groupKey) ||
						!isString(sourceId) ||
						!isString(text) ||
						text.length === 0 ||
						!isFoundryDateString(date) ||
						!isString(sourceName) ||
						sourceName.length === 0 ||
						!isFoundryDigestString(sourceDigest) ||
						!isRecord(docRaw) ||
						!isRecord(sealRaw) ||
						!isRecord(taxRaw) ||
						!isRecord(digestsRaw) ||
						!isRecord(tokensRaw) ||
						!isString(key) ||
						key.length === 0 ||
						!isString(domain) ||
						domain.length === 0 ||
						!isString(category) ||
						category.length === 0 ||
						!isString(language) ||
						language.length === 0 ||
						modality === undefined ||
						structure === undefined ||
						format === undefined ||
						origin === undefined ||
						(verifierRaw !== undefined && verifier === undefined) ||
						!isString(generator) ||
						generator.length === 0 ||
						!isString(licence) ||
						licence.length === 0 ||
						!isString(evidence) ||
						evidence.length === 0 ||
						(attribution !== undefined && !isString(attribution)) ||
						!isFoundryDigestString(contentDigest) ||
						!isFoundryDigestString(sealDigest) ||
						!isSafeInteger(characters) ||
						characters <= 0 ||
						!isSafeInteger(tokenCount) ||
						tokenCount <= 0
					) {
						throw new FoundryError('Invalid entry in canonical reclean spool.', { code: 'ARCHIVE' })
					}
					if (skippedSet.has(seq)) {
						params.metrics.duplicate += 1
						continue
					}
					const resolved = resolvedMap.get(seq)
					if (
						resolved === undefined ||
						!isFoundryDigestString(resolved.recordId) ||
						resolved.chunkIndex < 0 ||
						resolved.chunkCount < 1 ||
						resolved.chunkIndex >= resolved.chunkCount ||
						!isFoundryDigestString(resolved.parentDigest)
					) {
						throw new FoundryError(`Missing resolved canonical chunk state for "${groupKey}".`, {
							code: 'ARCHIVE',
						})
					}
					const sourceTemplate = this.#loadCanonicalSource(
						sourceId,
						stmtSource,
						sourceCache,
						lookups,
					)
					const updatedShardRow: LakeShardRow = Object.freeze({
						record: resolved.recordId,
						text,
						source: sourceName,
						key,
						domain,
						category,
						language,
						modality,
						structure,
						format,
						origin,
						...(verifier === undefined ? {} : { verifier }),
						generator,
						date,
						licence,
						evidence,
						...(attribution === undefined ? {} : { attribution }),
						digest: sourceDigest,
						content: contentDigest,
						parent: resolved.parentDigest,
						chunk: Object.freeze({ index: resolved.chunkIndex, count: resolved.chunkCount }),
						seal: sealDigest,
						characters,
						tokens: tokenCount,
					})
					const tokenCountRaw = entry['tokenCount']
					const updatedTokenCount = isRecord(tokenCountRaw)
						? { ...tokenCountRaw, record: resolved.recordId }
						: undefined
					const updatedSpoolPayload = {
						document: {
							...docRaw,
							id: resolved.recordId,
							cluster: resolved.recordId.slice(0, 16),
							sample: computeSampleKey(domain, category, resolved.recordId),
							chunk: Object.freeze({ index: resolved.chunkIndex, count: resolved.chunkCount }),
							digests: {
								...digestsRaw,
								parent: resolved.parentDigest,
							},
						},
						characters,
						...(updatedTokenCount === undefined ? {} : { tokenCount: updatedTokenCount }),
					}
					params
						.getSourceAcc(zone)
						.record(sourceTemplate, updatedShardRow.key, updatedShardRow.content)
					if (zone === 'sovereign') {
						await params.channels.sovereign.push(updatedShardRow)
						params.spools.sovereign.write(updatedSpoolPayload)
						params.metrics.sovereign += 1
						params.metrics.sovereignTokens += updatedShardRow.tokens
					} else if (zone === 'adapter') {
						await params.channels.adapter.push(updatedShardRow)
						params.spools.adapter.write(updatedSpoolPayload)
						params.metrics.adapter += 1
					} else {
						await params.channels.stress.push(updatedShardRow)
						params.spools.stress.write(updatedSpoolPayload)
						params.metrics.stress += 1
					}
				}
			} finally {
				if (lookups !== undefined) {
					params.stopwatch?.tally('order', { cache: computeCacheCounts(lookups) })
				}
			}
		}
	}

	#stageQuarantine(
		stmtStageQuarantine: SQLiteStatementInterface,
		entry: CatalogQuarantine,
		countAsQuarantined: boolean,
		metrics: { quarantined: number; quarantinesStaged: number },
	): void {
		stmtStageQuarantine.execute([
			entry.key,
			entry.source,
			entry.format ?? null,
			entry.stage,
			entry.reason,
			entry.detail ?? null,
			entry.date,
		])
		metrics.quarantinesStaged += 1
		if (countAsQuarantined) {
			metrics.quarantined += 1
		}
	}

	#flushStagedQuarantines(db: SQLiteDatabaseInterface, stressCatalog: CatalogStore): void {
		const iter = db
			.prepare(
				'SELECT item_key, source, format, stage, reason, detail, date FROM staged_quarantines ORDER BY seq ASC',
			)
			.iterate()
		while (true) {
			const rows = takeIteratorBatch(iter, this.#batch)
			if (rows.length === 0) break
			stressCatalog.quarantine(
				rows.map((row) => {
					const rawFormat = row['format']
					const rawDetail = row['detail']
					const format =
						typeof rawFormat === 'string' && rawFormat.length > 0
							? requireCatalogField(
									parseLakeSourceFormatValue(rawFormat),
									'source format',
									rawFormat,
								)
							: undefined
					return Object.freeze({
						key: readSQLiteString(row, 'item_key'),
						source: readSQLiteString(row, 'source'),
						...(format === undefined ? {} : { format }),
						stage: readSQLiteString(row, 'stage'),
						reason: readSQLiteString(row, 'reason'),
						...(typeof rawDetail === 'string' ? { detail: rawDetail } : {}),
						date: readSQLiteString(row, 'date'),
					})
				}),
			)
		}
	}

	async #commitCleanedBatch(
		items: readonly LakeCleanResult[],
		ctx: {
			readonly metricsDB: SQLiteDatabaseInterface
			readonly metrics: {
				sovereign: number
				sovereignTokens: number
				adapter: number
				stress: number
				quarantined: number
				quarantinesStaged: number
				duplicate: number
				seal: number
				pii: number
			}
			readonly nowIso: string
			readonly tokenizerDigest: Digest | undefined
			readonly existingAdpCatalog: CatalogStore | undefined
			readonly existingStrCatalog: CatalogStore | undefined
			readonly dedupMap: Map<FoundryZone, StreamingDedupIndexInterface>
			readonly dedupPaths: Readonly<Record<FoundryZone, string>>
			readonly createdDedupPaths: Set<string>
			readonly sourceAccMap: Map<FoundryZone, SourceAccumulatorInterface>
			readonly sourceAccPaths: Readonly<Record<FoundryZone, string>>
			readonly closers: Array<() => void>
			readonly sovChannel: AsyncRowChannelInterface<LakeShardRow>
			readonly adpChannel: AsyncRowChannelInterface<LakeShardRow>
			readonly strChannel: AsyncRowChannelInterface<LakeShardRow>
			readonly sovSpool: { readonly write: (payload: unknown) => void }
			readonly adpSpool: { readonly write: (payload: unknown) => void }
			readonly strSpool: { readonly write: (payload: unknown) => void }
			readonly canonicalSpool: { readonly write: (payload: unknown) => void }
			readonly stmtStageQuarantine: SQLiteStatementInterface
			readonly stmtInsertGroup: SQLiteStatementInterface
			readonly stmtInsertClaimed: SQLiteStatementInterface
			readonly stmtInsertSource: SQLiteStatementInterface
			readonly stmtInsertChunk: SQLiteStatementInterface
			readonly groupOrder: { next: number }
			readonly seenSourceIds: Set<string>
		},
		stopwatch: FoundryStopwatchInterface | undefined,
	): Promise<void> {
		if (items.length === 0) return
		const channelWrites: Array<{
			readonly zone: FoundryZone
			readonly source: LakeSource
			readonly key: string
			readonly digest: Digest
			readonly tokens: number
			readonly row: LakeShardRow
			readonly spoolPayload: Readonly<Record<string, unknown>>
		}> = []
		const presentDedup: StreamingDedupIndexInterface[] = []
		const seenZones = new Set<FoundryZone>()
		for (const cleaned of items) {
			for (const chunk of cleaned.chunks) {
				if (!seenZones.has(chunk.zone)) {
					const alreadyInCatalog =
						(chunk.zone === 'adapter' &&
							ctx.existingAdpCatalog?.has(chunk.document.id, chunk.document.digests.content) ===
								true) ||
						(chunk.zone === 'stress' &&
							ctx.existingStrCatalog?.has(chunk.document.id, chunk.document.digests.content) ===
								true)
					if (!alreadyInCatalog) {
						seenZones.add(chunk.zone)
						presentDedup.push(
							this.#ensureZoneDedup(
								chunk.zone,
								ctx.dedupMap,
								ctx.dedupPaths,
								ctx.createdDedupPaths,
								ctx.closers,
							),
						)
					}
				}
			}
		}
		stopwatch?.start('order')
		try {
			ctx.metricsDB.transact(() =>
				this.#runWithDedupTxns(presentDedup, 0, items, ctx, channelWrites),
			)
		} finally {
			stopwatch?.stop('order')
		}
		stopwatch?.tally('order', {
			rows: items.reduce((sum, cleaned) => sum + cleaned.chunks.length, 0),
		})
		for (const item of channelWrites) {
			this.#ensureZoneSourceAcc(
				item.zone,
				ctx.sourceAccMap,
				ctx.sourceAccPaths,
				ctx.closers,
			).record(item.source, item.key, item.digest)
			if (item.zone === 'sovereign') {
				await ctx.sovChannel.push(item.row)
				ctx.sovSpool.write(item.spoolPayload)
				ctx.metrics.sovereign += 1
				ctx.metrics.sovereignTokens += item.tokens
			} else if (item.zone === 'adapter') {
				await ctx.adpChannel.push(item.row)
				ctx.adpSpool.write(item.spoolPayload)
				ctx.metrics.adapter += 1
			} else {
				await ctx.strChannel.push(item.row)
				ctx.strSpool.write(item.spoolPayload)
				ctx.metrics.stress += 1
			}
		}
	}

	async #flushZoneCatalog(
		catalog: CatalogStore,
		spoolPath: string,
		locPath: string,
		sources: SourceAccumulatorInterface,
		shards: readonly LakeShard[],
		stopwatch: FoundryStopwatchInterface | undefined,
	): Promise<void> {
		catalog.insert({
			sources: [],
			shards,
			documents: [],
		})
		const flushBatch = Math.max(this.#batch, 2_000)
		const sourceIter = sources.iterate()
		while (true) {
			const chunk = takeIteratorBatch(sourceIter, flushBatch)
			if (chunk.length === 0) break
			catalog.insert({
				sources: chunk,
				shards: [],
				documents: [],
			})
		}

		const locIter = iterateLocationBatches(locPath, flushBatch)
		try {
			for await (const rawBatch of iterateSpoolBatches(spoolPath, flushBatch)) {
				const locStep = await locIter.next()
				const locBatch = locStep.done ? undefined : locStep.value
				if (locBatch === undefined || locBatch.length !== rawBatch.length) {
					throw new FoundryError(
						`Spool batch size (${String(rawBatch.length)}) mismatches shard location batch.`,
						{ code: 'ARCHIVE' },
					)
				}
				const hydratedEntries = rawBatch.map((entry, idx) => {
					const loc = locBatch[idx]
					if (loc === undefined) {
						throw new FoundryError('Missing aligned shard location entry.', { code: 'ARCHIVE' })
					}
					return attachSpoolEntryLocation(entry, loc)
				})
				const documents = hydratedEntries.map((hydrated) => hydrated.document)
				const counts = hydratedEntries.flatMap((hydrated) =>
					hydrated.count === undefined ? [] : [hydrated.count],
				)
				const insertResult = catalog.insert({
					sources: [],
					shards: [],
					documents,
					...(counts.length === 0 ? {} : { counts }),
				})
				stopwatch?.tally('catalog', { rows: documents.length })
				if (catalog.zone === 'sovereign' && insertResult.skipped > 0) {
					throw new FoundryError(
						`Sovereign catalog unexpectedly skipped ${String(insertResult.skipped)} records during atomic flush.`,
						{ code: 'CATALOG' },
					)
				}
			}
			const trailingLoc = await locIter.next()
			if (!trailingLoc.done && trailingLoc.value.length > 0) {
				throw new FoundryError('Location spool contains extra trailing shard entries.', {
					code: 'ARCHIVE',
				})
			}
		} finally {
			await locIter.return(undefined)
		}
		attempt(() => {
			rmSync(spoolPath, { force: true })
		})
		attempt(() => {
			rmSync(locPath, { force: true })
		})
	}

	async #stageSovereignRelease(
		sovereignStageDir: string,
		sovereignStageCatalogPath: string,
		sovSpoolPath: string,
		sovLocPath: string,
		sovSourceAcc: SourceAccumulatorInterface,
		shards: readonly LakeShard[],
		releaseVersion: number,
		release: string,
		sealDigest: Digest,
		versionUpdate: {
			readonly seal: Digest
			readonly versions: {
				readonly pii: string
				readonly hygiene: string
				readonly signals: string
			}
			readonly signals: LakeSignalMode
		},
		nowIso: string,
		sovCount: number,
		sovTokens: number,
		stopwatch: FoundryStopwatchInterface | undefined,
	): Promise<LakeReleaseManifest> {
		stopwatch?.start('catalog')
		try {
			const sovCatalog = new CatalogStore({
				zone: 'sovereign',
				path: sovereignStageCatalogPath,
			})
			try {
				sovCatalog.open()
				await this.#flushZoneCatalog(
					sovCatalog,
					sovSpoolPath,
					sovLocPath,
					sovSourceAcc,
					shards,
					stopwatch,
				)
				sovCatalog.stamp(versionUpdate)
				sovCatalog.compact()
			} finally {
				sovCatalog.close()
			}
		} finally {
			stopwatch?.stop('catalog')
		}

		stopwatch?.start('manifest')
		try {
			const rawBytes = shards.reduce((acc, s) => acc + s.bytes.raw, 0)
			const compressedBytes = shards.reduce((acc, s) => acc + s.bytes.compressed, 0)
			const catalogDigest: Digest = computeFileDigestSync(sovereignStageCatalogPath)
			const manifest: LakeReleaseManifest = Object.freeze({
				version: releaseVersion,
				release,
				zone: 'sovereign',
				eligible: true,
				seal: sealDigest,
				versions: versionUpdate.versions,
				signals: versionUpdate.signals,
				created: nowIso,
				totals: Object.freeze({
					rows: sovCount,
					tokens: sovTokens,
					raw: rawBytes,
					compressed: compressedBytes,
				}),
				shards,
				catalog: Object.freeze({
					path: 'catalog/sovereign-lake.sqlite',
					digest: catalogDigest,
				}),
				sums: 'SHA256SUMS',
				attribution: 'attribution.csv',
			})
			writeReleaseArtifacts(sovereignStageDir, manifest, sovSourceAcc.iterate())
			return manifest
		} finally {
			stopwatch?.stop('manifest')
		}
	}

	#ensureZoneDedup(
		zone: FoundryZone,
		dedupMap: Map<FoundryZone, StreamingDedupIndexInterface>,
		dedupPaths: Readonly<Record<FoundryZone, string>>,
		createdDedupPaths: Set<string>,
		closers: Array<() => void>,
	): StreamingDedupIndexInterface {
		const existing = dedupMap.get(zone)
		if (existing !== undefined) return existing
		const dbPath = dedupPaths[zone]
		const inMemory =
			this.#dedup === 'memory' ||
			(this.#dedup === 'auto' && totalmem() >= DEFAULT_MEMORY_DEDUP_MIN_RAM_BYTES)
		const created = inMemory ? createMemoryDedupIndex() : createStreamingDedupIndex(dbPath)
		dedupMap.set(zone, created)
		if (!inMemory) createdDedupPaths.add(dbPath)
		closers.push(() => created.close())
		return created
	}

	#ensureZoneSourceAcc(
		zone: FoundryZone,
		sourceAccMap: Map<FoundryZone, SourceAccumulatorInterface>,
		sourceAccPaths: Readonly<Record<FoundryZone, string>>,
		closers: Array<() => void>,
	): SourceAccumulatorInterface {
		const existing = sourceAccMap.get(zone)
		if (existing !== undefined) return existing
		const dbPath = sourceAccPaths[zone]
		const created = createSourceAccumulator(dbPath)
		sourceAccMap.set(zone, created)
		closers.push(() => created.close())
		return created
	}

	#flushPendingResolved(
		metricsDB: SQLiteDatabaseInterface,
		pendingResolved: Array<{
			readonly seq: number
			readonly groupKey: string
			readonly zoneName: string
			readonly recordId: string
			readonly chunkIdx: number
			readonly chunkCount: number
			readonly parentDigest: string
		}>,
		pendingSkipped: number[],
		pageClaimed: Set<string>,
		stmtInsertClaimed: SQLiteStatementInterface,
		stmtInsertResolved: SQLiteStatementInterface,
		stmtInsertSkipped: SQLiteStatementInterface,
	): void {
		if (pendingResolved.length === 0 && pendingSkipped.length === 0) return
		metricsDB.transact(() => {
			for (const resolved of pendingResolved) {
				stmtInsertClaimed.execute([resolved.zoneName, resolved.recordId])
				stmtInsertResolved.execute([
					resolved.seq,
					resolved.groupKey,
					resolved.zoneName,
					resolved.recordId,
					resolved.chunkIdx,
					resolved.chunkCount,
					resolved.parentDigest,
				])
			}
			for (const skippedSeq of pendingSkipped) {
				stmtInsertSkipped.execute([skippedSeq])
			}
		})
		pendingResolved.length = 0
		pendingSkipped.length = 0
		pageClaimed.clear()
	}

	#runWithDedupTxns(
		presentDedup: readonly StreamingDedupIndexInterface[],
		index: number,
		items: readonly LakeCleanResult[],
		ctx: {
			readonly metricsDB: SQLiteDatabaseInterface
			readonly metrics: {
				sovereign: number
				sovereignTokens: number
				adapter: number
				stress: number
				quarantined: number
				quarantinesStaged: number
				duplicate: number
				seal: number
				pii: number
			}
			readonly nowIso: string
			readonly tokenizerDigest: Digest | undefined
			readonly existingAdpCatalog: CatalogStore | undefined
			readonly existingStrCatalog: CatalogStore | undefined
			readonly dedupMap: Map<FoundryZone, StreamingDedupIndexInterface>
			readonly dedupPaths: Readonly<Record<FoundryZone, string>>
			readonly createdDedupPaths: Set<string>
			readonly closers: Array<() => void>
			readonly canonicalSpool: { readonly write: (payload: unknown) => void }
			readonly stmtStageQuarantine: SQLiteStatementInterface
			readonly stmtInsertGroup: SQLiteStatementInterface
			readonly stmtInsertClaimed: SQLiteStatementInterface
			readonly stmtInsertSource: SQLiteStatementInterface
			readonly stmtInsertChunk: SQLiteStatementInterface
			readonly groupOrder: { next: number }
			readonly seenSourceIds: Set<string>
		},
		channelWrites: Array<{
			readonly zone: FoundryZone
			readonly source: LakeSource
			readonly key: string
			readonly digest: Digest
			readonly tokens: number
			readonly row: LakeShardRow
			readonly spoolPayload: Record<string, unknown>
		}>,
	): void {
		const dedup = presentDedup[index]
		if (dedup !== undefined) {
			dedup.transact(() =>
				this.#runWithDedupTxns(presentDedup, index + 1, items, ctx, channelWrites),
			)
			return
		}
		this.#commitPhase1(items, ctx, channelWrites)
	}

	#commitPhase1(
		items: readonly LakeCleanResult[],
		ctx: {
			readonly metrics: {
				sovereign: number
				sovereignTokens: number
				adapter: number
				stress: number
				quarantined: number
				quarantinesStaged: number
				duplicate: number
				seal: number
				pii: number
			}
			readonly nowIso: string
			readonly tokenizerDigest: Digest | undefined
			readonly existingAdpCatalog: CatalogStore | undefined
			readonly existingStrCatalog: CatalogStore | undefined
			readonly dedupMap: Map<FoundryZone, StreamingDedupIndexInterface>
			readonly dedupPaths: Readonly<Record<FoundryZone, string>>
			readonly createdDedupPaths: Set<string>
			readonly closers: Array<() => void>
			readonly canonicalSpool: { readonly write: (payload: unknown) => void }
			readonly stmtStageQuarantine: SQLiteStatementInterface
			readonly stmtInsertGroup: SQLiteStatementInterface
			readonly stmtInsertClaimed: SQLiteStatementInterface
			readonly stmtInsertSource: SQLiteStatementInterface
			readonly stmtInsertChunk: SQLiteStatementInterface
			readonly groupOrder: { next: number }
			readonly seenSourceIds: Set<string>
		},
		channelWrites: Array<{
			readonly zone: FoundryZone
			readonly source: LakeSource
			readonly key: string
			readonly digest: Digest
			readonly tokens: number
			readonly row: LakeShardRow
			readonly spoolPayload: Record<string, unknown>
		}>,
	): void {
		const groupState: { set: Set<string> | undefined } = { set: undefined }
		for (const cleaned of items) {
			if (cleaned.pii > 0) {
				ctx.metrics.pii += cleaned.pii
			}
			if (cleaned.seal > 0) {
				ctx.metrics.seal += cleaned.seal
			}
			for (const q of cleaned.quarantines) {
				this.#stageQuarantine(ctx.stmtStageQuarantine, q, q.stage !== 'seal', ctx.metrics)
			}
			for (const chunk of cleaned.chunks) {
				if (
					(chunk.zone === 'adapter' &&
						ctx.existingAdpCatalog?.has(chunk.document.id, chunk.document.digests.content) ===
							true) ||
					(chunk.zone === 'stress' &&
						ctx.existingStrCatalog?.has(chunk.document.id, chunk.document.digests.content) === true)
				) {
					ctx.metrics.duplicate += 1
					continue
				}
				const zoneDedup = this.#ensureZoneDedup(
					chunk.zone,
					ctx.dedupMap,
					ctx.dedupPaths,
					ctx.createdDedupPaths,
					ctx.closers,
				)
				if (!zoneDedup.claim(chunk.document.id)) {
					ctx.metrics.duplicate += 1
					continue
				}
				const threshold =
					chunk.row.modality === 'code' || chunk.row.format === 'code'
						? DEFAULT_MINHASH_CODE_THRESHOLD
						: DEFAULT_MINHASH_PROSE_THRESHOLD
				const dedupDecision = zoneDedup.classify(
					chunk.digest,
					chunk.row.text,
					chunk.signature,
					threshold,
				)
				if (dedupDecision.duplicate) {
					ctx.metrics.duplicate += 1
					continue
				}
				const tokenEntry: LakeTokenCount | undefined =
					ctx.tokenizerDigest === undefined
						? undefined
						: Object.freeze({
								record: chunk.document.id,
								tokenizer: ctx.tokenizerDigest,
								tokens: chunk.tokens,
								date: ctx.nowIso,
							})
				if (chunk.canonical && chunk.deferred && chunk.group !== undefined) {
					if (groupState.set === undefined) {
						groupState.set = new Set<string>()
					}
					if (!groupState.set.has(chunk.group)) {
						groupState.set.add(chunk.group)
						ctx.stmtInsertGroup.execute([chunk.group, chunk.source.id, (ctx.groupOrder.next += 1)])
					}
					if (!ctx.seenSourceIds.has(chunk.source.id)) {
						if (ctx.seenSourceIds.size >= 4_096) ctx.seenSourceIds.clear()
						ctx.stmtInsertSource.execute([chunk.source.id, JSON.stringify(chunk.source)])
						ctx.seenSourceIds.add(chunk.source.id)
					}
					const insertChunkRes = ctx.stmtInsertChunk.execute([
						chunk.group,
						chunk.zone,
						chunk.origin,
						chunk.subchunk,
						chunk.key,
						chunk.digest,
					])
					const seq = Number(insertChunkRes.rowid)
					ctx.canonicalSpool.write({
						seq,
						zone: chunk.zone,
						groupKey: chunk.group,
						sourceId: chunk.source.id,
						text: chunk.row.text,
						date: chunk.row.date,
						sourceName: chunk.row.source,
						sourceDigest: chunk.row.digest,
						document: chunk.document,
						characters: chunk.characters,
						...(tokenEntry === undefined ? {} : { tokenCount: tokenEntry }),
					})
				} else {
					ctx.stmtInsertClaimed.execute([chunk.zone, chunk.document.id])
					const spoolPayload = {
						document: chunk.document,
						characters: chunk.characters,
						...(tokenEntry === undefined ? {} : { tokenCount: tokenEntry }),
					}
					channelWrites.push({
						zone: chunk.zone,
						source: chunk.source,
						key: chunk.key,
						digest: chunk.digest,
						tokens: chunk.tokens,
						row: chunk.row,
						spoolPayload,
					})
				}
			}
		}
	}
}
