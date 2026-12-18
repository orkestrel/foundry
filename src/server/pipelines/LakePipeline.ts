import type { Digest } from '@orkestrel/infer'
import type { SQLiteDatabaseInterface, SQLiteStatementInterface } from '@orkestrel/sqlite'
import type {
	LakeReleaseManifest,
	LakeShard,
	LakeShardRow,
	LakeSource,
	LakeTokenCount,
} from '@src/core'
import type {
	AsyncRowChannelInterface,
	CatalogQuarantine,
	LakeCleanResult,
	LakeIngestInput,
	LakeIngestResult,
	LakeParquetFunction,
	LakePipelineInterface,
	LakePipelineOptions,
	LakeRawInput,
	LakeWorkerPoolInterface,
	SourceAccumulatorInterface,
	StreamingDedupIndexInterface,
} from '../types.js'
import {
	attempt,
	defaultOption,
	isBoolean,
	isRecord,
	isSafeInteger,
	isString,
	optionalOption,
	optionFaultToError,
	resolveOptions,
} from '@orkestrel/contract'
import { createSQLiteDatabase } from '@orkestrel/sqlite'
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, cpSync, existsSync, mkdirSync, openSync, readdirSync, rmSync } from 'node:fs'
import { basename, dirname, resolve } from 'node:path'
import {
	computeSampleKey,
	FOUNDRY_HYGIENE_VERSION,
	FOUNDRY_PII_VERSION,
	FoundryError,
	isFoundryError,
	parseFoundryValue,
} from '@src/core'
import { ShardStore } from '../archives/ShardStore.js'
import { CatalogStore } from '../catalogs/CatalogStore.js'
import {
	DEFAULT_CATALOG_BATCH,
	DEFAULT_CHANNEL_HIGH_WATER,
	DEFAULT_PIPELINE_WORKER_BATCH,
	DEFAULT_PIPELINE_WORKER_BYTES,
	DEFAULT_PIPELINE_WORKERS,
} from '../constants.js'
import {
	createAsyncRowChannel,
	createLakeCleaner,
	createLakeWorkerPool,
	createSourceAccumulator,
	createStreamingDedupIndex,
} from '../factories.js'
import {
	acquireLakeWriteLock,
	assertNoSymlinkPath,
	attachSpoolEntryLocation,
	buildFoundryIntake,
	commitLakeZoneSwap,
	computeCanonicalDigestSync,
	computeFileDigestSync,
	iterateExpandedRawInputs,
	iterateLocationBatches,
	iterateSpoolBatches,
	matchesZoneReleaseShardName,
	readSQLiteNumber,
	readSQLiteString,
	recoverLakeZoneSwapJournal,
	requireCatalogField,
	resolveZonePaths,
	takeIteratorBatch,
	writeJSONLineSync,
	writeReleaseArtifacts,
} from '../helpers.js'
import {
	parseFoundryZoneValue,
	parseLakeSourceFormatValue,
	parseShardRowObject,
} from '../parsers.js'
import {
	isCatalogBatchSize,
	isLakeParquetFunction,
	isPipelineWorkerCount,
	isSafeReleaseName,
	isSealGuardInterface,
	isShardStoreOptions,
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
	readonly #preparedMetrics = new WeakMap<
		SQLiteDatabaseInterface,
		{
			readonly bump: SQLiteStatementInterface
			readonly read: SQLiteStatementInterface
			readonly quarantine: SQLiteStatementInterface
		}
	>()

	/** Creates a streaming ingestion pipeline configured with batch size, worker count, shard, and Parquet options. */
	constructor(options?: LakePipelineOptions) {
		const resolved = resolveOptions(
			options ?? {},
			{
				batch: defaultOption(isCatalogBatchSize, DEFAULT_CATALOG_BATCH),
				workers: defaultOption(isPipelineWorkerCount, DEFAULT_PIPELINE_WORKERS),
				shards: defaultOption(isShardStoreOptions, {}),
				parquet: optionalOption(isLakeParquetFunction),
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
	}

	/** Ingests raw records into isolated zone catalogs and writes an immutable release atomically. */
	async ingest(input: LakeIngestInput): Promise<LakeIngestResult> {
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
			const shardPromises: Array<Promise<unknown>> = []
			const closers: Array<() => void> = []

			try {
				mkdirSync(tmpDir, { recursive: true })
				mkdirSync(sovereignStageShardsDir, { recursive: true })
				mkdirSync(adapterStageShardsDir, { recursive: true })
				mkdirSync(stressStageShardsDir, { recursive: true })

				const sovChannel = createAsyncRowChannel<LakeShardRow>({
					limit: DEFAULT_CHANNEL_HIGH_WATER,
				})
				const adpChannel = createAsyncRowChannel<LakeShardRow>({
					limit: DEFAULT_CHANNEL_HIGH_WATER,
				})
				const strChannel = createAsyncRowChannel<LakeShardRow>({
					limit: DEFAULT_CHANNEL_HIGH_WATER,
				})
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

				const writeOptsBase = {
					release: input.release,
					...(input.compress === undefined ? {} : { compress: input.compress }),
				}
				const sovShardPromise = this.#shards
					.write(sovereignStageShardsDir, sovChannel.iterate(), {
						...writeOptsBase,
						zone: 'sovereign',
						prefix: `sovereign-${input.release}`,
						locate: (loc) => writeJSONLineSync(sovLocFd, loc),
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
						locate: (loc) => writeJSONLineSync(adpLocFd, loc),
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
						locate: (loc) => writeJSONLineSync(strLocFd, loc),
					})
					.catch((error: unknown) => {
						strChannel.fail(error)
						throw error
					})
				sovShardPromise.then(undefined, () => undefined)
				adpShardPromise.then(undefined, () => undefined)
				strShardPromise.then(undefined, () => undefined)
				shardPromises.push(sovShardPromise, adpShardPromise, strShardPromise)

				const sovDedup = createStreamingDedupIndex(resolve(tmpDir, 'dedup-sovereign.sqlite'))
				closers.push(() => sovDedup.close())
				const adpDedup = createStreamingDedupIndex(resolve(tmpDir, 'dedup-adapter.sqlite'))
				closers.push(() => adpDedup.close())
				const strDedup = createStreamingDedupIndex(resolve(tmpDir, 'dedup-stress.sqlite'))
				closers.push(() => strDedup.close())
				const sovSourceAcc = createSourceAccumulator(resolve(tmpDir, 'sov-sources.sqlite'))
				closers.push(() => sovSourceAcc.close())
				const adpSourceAcc = createSourceAccumulator(resolve(tmpDir, 'adp-sources.sqlite'))
				closers.push(() => adpSourceAcc.close())
				const strSourceAcc = createSourceAccumulator(resolve(tmpDir, 'str-sources.sqlite'))
				closers.push(() => strSourceAcc.close())
				const metricsDB = this.#openMetricsScratch(resolve(tmpDir, 'pipeline-metrics.sqlite'))
				closers.push(() => {
					this.#preparedMetrics.delete(metricsDB)
					metricsDB.close()
				})
				const stmtInsertGroup = metricsDB.prepare(
					'INSERT OR IGNORE INTO canonical_groups (group_key, source_id, first_seq) VALUES (?, ?, ?)',
				)
				const stmtInsertClaimed = metricsDB.prepare(
					'INSERT OR IGNORE INTO claimed_final_ids (zone, record_id) VALUES (?, ?)',
				)
				const groupOrder = { next: 0 }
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
					nowIso,
					tokenizer: input.tokenizer,
					existingAdpCatalog,
					existingStrCatalog,
					sovDedup,
					adpDedup,
					strDedup,
					sovSourceAcc,
					adpSourceAcc,
					strSourceAcc,
					sovChannel,
					adpChannel,
					strChannel,
					sovSpoolFd,
					adpSpoolFd,
					strSpoolFd,
					canonicalSpoolFd,
					stmtInsertGroup,
					stmtInsertClaimed,
					stmtInsertSource,
					stmtInsertChunk,
					groupOrder,
				}
				const useWorkerPool = this.#workers > 1 && input.tokenizer === undefined
				if (!useWorkerPool) {
					const cleaner = createLakeCleaner({
						seal: input.seal,
						digest: sealDigest,
						now: nowIso,
						intake,
						...(input.tokenizer === undefined ? {} : { tokenizer: input.tokenizer }),
					})
					for await (const raw of iterateExpandedRawInputs(input.inputs, this.#parquet)) {
						const cleaned = await cleaner.clean(raw)
						await this.#commitCleanedItem(cleaned, commitContext)
					}
				} else {
					const pool: LakeWorkerPoolInterface = createLakeWorkerPool({
						workers: this.#workers,
						database: input.seal.database,
						...(input.seal.key.length > 0 ? { key: input.seal.key } : {}),
						digest: sealDigest,
						now: nowIso,
					})
					const inFlight: Array<Promise<readonly LakeCleanResult[]>> = []
					try {
						const pendingBatch: LakeRawInput[] = []
						const batchBytesState = { bytes: 0 }
						for await (const raw of iterateExpandedRawInputs(input.inputs, this.#parquet)) {
							pendingBatch.push(raw)
							batchBytesState.bytes +=
								typeof raw.payload === 'string'
									? Buffer.byteLength(raw.payload, 'utf8')
									: raw.payload.byteLength
							if (
								pendingBatch.length >= DEFAULT_PIPELINE_WORKER_BATCH ||
								batchBytesState.bytes >= DEFAULT_PIPELINE_WORKER_BYTES
							) {
								const dispatched = pendingBatch.splice(0, pendingBatch.length)
								batchBytesState.bytes = 0
								inFlight.push(pool.clean(dispatched))
								if (inFlight.length >= this.#workers * 2) {
									const headPromise = inFlight.shift()
									if (headPromise !== undefined) {
										const headResults = await headPromise
										for (const cleaned of headResults) {
											await this.#commitCleanedItem(cleaned, commitContext)
										}
									}
								}
							}
						}
						if (pendingBatch.length > 0) {
							inFlight.push(pool.clean(pendingBatch.splice(0, pendingBatch.length)))
						}
						while (inFlight.length > 0) {
							const nextPromise = inFlight.shift()
							if (nextPromise !== undefined) {
								const nextResults = await nextPromise
								for (const cleaned of nextResults) {
									await this.#commitCleanedItem(cleaned, commitContext)
								}
							}
						}
					} finally {
						for (const pending of inFlight) void pending.catch(() => undefined)
						await pool.close()
					}
				}

				if (openFds.delete(canonicalSpoolFd)) closeSync(canonicalSpoolFd)
				const hasCanonicalSpooled =
					metricsDB.prepare('SELECT 1 AS hit FROM canonical_chunks LIMIT 1').get() !== undefined
				if (hasCanonicalSpooled) {
					await this.#flushCanonicalSpool({
						metricsDB,
						canonicalSpoolPath,
						channels: { sovereign: sovChannel, adapter: adpChannel, stress: strChannel },
						spoolFds: { sovereign: sovSpoolFd, adapter: adpSpoolFd, stress: strSpoolFd },
						sources: { sovereign: sovSourceAcc, adapter: adpSourceAcc, stress: strSourceAcc },
						existingCatalogs: { adapter: existingAdpCatalog, stress: existingStrCatalog },
					})
				}

				existingAdpCatalog?.close()
				existingStrCatalog?.close()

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

				for (const fd of [sovLocFd, adpLocFd, strLocFd]) {
					if (openFds.delete(fd)) closeSync(fd)
				}

				const sovCount = this.#readMetric(metricsDB, 'sovereign')
				const sovTokens = this.#readMetric(metricsDB, 'sovereignTokens')
				const adpCount = this.#readMetric(metricsDB, 'adapter')
				const strCount = this.#readMetric(metricsDB, 'stress')
				const quarantinedCount = this.#readMetric(metricsDB, 'quarantined')
				const stagedQuarantineCount = this.#readMetric(metricsDB, 'quarantinesStaged')
				const duplicateCount = this.#readMetric(metricsDB, 'duplicate')
				const sealCount = this.#readMetric(metricsDB, 'seal')
				const piiCount = this.#readMetric(metricsDB, 'pii')

				const versionUpdate = {
					seal: sealDigest,
					versions: { pii: FOUNDRY_PII_VERSION, hygiene: FOUNDRY_HYGIENE_VERSION },
				}

				const sovereignManifest: LakeReleaseManifest | undefined =
					sovCount > 0
						? await this.#stageSovereignRelease(
								sovereignStageDir,
								sovereignStageCatalogPath,
								sovSpoolPath,
								sovLocPath,
								sovSourceAcc,
								sovShardsRes.shards,
								releaseVersion,
								input.release,
								sealDigest,
								versionUpdate,
								nowIso,
								sovCount,
								sovTokens,
							)
						: undefined

				const adpStageCatalogPath = resolve(tmpDir, 'adapter.sqlite')
				const strStageCatalogPath = resolve(tmpDir, 'parser-stress.sqlite')
				if (adpCount > 0) {
					this.#copySQLiteSnapshot(paths.adapter.catalog, adpStageCatalogPath)
					const adpCatalog = new CatalogStore({ zone: 'adapter', path: adpStageCatalogPath })
					try {
						adpCatalog.open()
						await this.#flushZoneCatalog(
							adpCatalog,
							adpSpoolPath,
							adpLocPath,
							adpSourceAcc,
							adpShardsRes.shards,
						)
						adpCatalog.stamp(versionUpdate)
						adpCatalog.compact()
					} finally {
						adpCatalog.close()
					}
				}

				if (strCount > 0 || stagedQuarantineCount > 0) {
					this.#copySQLiteSnapshot(paths.stress.catalog, strStageCatalogPath)
					const stressCatalog = new CatalogStore({ zone: 'stress', path: strStageCatalogPath })
					try {
						stressCatalog.open()
						if (strCount > 0) {
							await this.#flushZoneCatalog(
								stressCatalog,
								strSpoolPath,
								strLocPath,
								strSourceAcc,
								strShardsRes.shards,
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
				if (activeChannels.size > 0) {
					for (const channel of activeChannels) {
						channel.fail(error)
					}
					activeChannels.clear()
					await Promise.allSettled(shardPromises)
				}
				for (const closeFn of [...closers].reverse()) {
					attempt(closeFn)
				}
				const preserveTmp = isFoundryError(error) && error.context?.['preserveTmpDir'] === true
				if (!preserveTmp) {
					rmSync(sovereignStageDir, { recursive: true, force: true })
					rmSync(tmpDir, { recursive: true, force: true })
				}
				throw error
			} finally {
				for (const closeFn of [...closers].reverse()) {
					attempt(closeFn)
				}
			}
		} finally {
			releaseLock()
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
			PRAGMA synchronous = OFF;
			PRAGMA temp_store = MEMORY;
			CREATE TABLE IF NOT EXISTS metrics (
				name TEXT PRIMARY KEY,
				value INTEGER NOT NULL
			) WITHOUT ROWID, STRICT;
			INSERT OR IGNORE INTO metrics (name, value) VALUES
				('sovereign', 0),
				('sovereignTokens', 0),
				('adapter', 0),
				('stress', 0),
				('quarantined', 0),
				('quarantinesStaged', 0),
				('duplicate', 0),
				('seal', 0),
				('pii', 0);
			CREATE TABLE IF NOT EXISTS staged_quarantines (
				seq INTEGER PRIMARY KEY AUTOINCREMENT,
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
				seq INTEGER PRIMARY KEY AUTOINCREMENT,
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
		this.#preparedMetrics.set(
			db,
			Object.freeze({
				bump: db.prepare('UPDATE metrics SET value = value + ? WHERE name = ?'),
				read: db.prepare('SELECT value FROM metrics WHERE name = ?'),
				quarantine: db.prepare(
					'INSERT INTO staged_quarantines (item_key, source, format, stage, reason, detail, date) VALUES (?, ?, ?, ?, ?, ?, ?)',
				),
			}),
		)
		return db
	}

	#loadCanonicalSource(
		sourceId: string,
		stmtSource: ReturnType<SQLiteDatabaseInterface['prepare']>,
		sourceCache: Map<string, LakeSource>,
	): LakeSource {
		const cached = sourceCache.get(sourceId)
		if (cached !== undefined) return cached
		const srcRow = stmtSource.get([sourceId])
		const rawSrcPayload = readSQLiteString(srcRow, 'payload')
		const parsed = this.#parseCanonicalSourceJSON(rawSrcPayload)
		if (sourceCache.size >= 256) sourceCache.clear()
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
		const stmtUpdateGroupResolved = metricsDB.prepare(
			'UPDATE resolved_chunks SET chunk_count = ?, parent_digest = ? WHERE group_key = ? AND zone = ?',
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
			'SELECT seq, doc_key, content_digest FROM canonical_chunks WHERE group_key = ? AND zone = ? ORDER BY origin_chunk_index ASC, sub_chunk_index ASC, seq ASC',
		)
		const stmtZones = metricsDB.prepare(
			'SELECT DISTINCT zone FROM canonical_chunks WHERE group_key = ?',
		)
		const groupsIter = metricsDB
			.prepare(
				'SELECT group_key, source_id FROM canonical_groups ORDER BY first_seq ASC, group_key ASC',
			)
			.iterate()
		const pendingResolved: Array<{
			readonly seq: number
			readonly recordId: string
			readonly chunkIdx: number
		}> = []
		const pendingSkipped: number[] = []
		const pendingClaimed = new Set<string>()
		while (true) {
			const groupBatch = takeIteratorBatch(groupsIter, Math.min(this.#batch, 256))
			if (groupBatch.length === 0) break
			for (const groupRow of groupBatch) {
				const groupKey = readSQLiteString(groupRow, 'group_key')
				const sourceId = readSQLiteString(groupRow, 'source_id')
				for (const zoneRow of stmtZones.all([groupKey])) {
					const zoneName = readSQLiteString(zoneRow, 'zone')
					const state = { count: 0, flushed: false }
					const hasher = createHash('sha256')
					hasher.update(`foundry-canonical-parent-v1\0${sourceId}\n`, 'utf8')
					pendingResolved.length = 0
					pendingSkipped.length = 0
					pendingClaimed.clear()
					const chunkIter = stmtChunks.iterate([groupKey, zoneName])
					while (true) {
						const batchRows = takeIteratorBatch(chunkIter, Math.min(this.#batch, 256))
						if (batchRows.length === 0) break
						for (const chunkRow of batchRows) {
							const seq = readSQLiteNumber(chunkRow, 'seq')
							const chunkKey = readSQLiteString(chunkRow, 'doc_key')
							const contentDigest = readSQLiteString(chunkRow, 'content_digest')
							const chunkIdx = state.count
							const finalRecordId = computeCanonicalDigestSync({
								source: sourceId,
								key: chunkKey,
								chunkIndex: chunkIdx,
							})
							const alreadyClaimed =
								pendingClaimed.has(finalRecordId) ||
								stmtHasClaimed.get([zoneName, finalRecordId]) !== undefined ||
								(zoneName === 'adapter' &&
									existingCatalogs.adapter?.record(finalRecordId) !== undefined) ||
								(zoneName === 'stress' &&
									existingCatalogs.stress?.record(finalRecordId) !== undefined)
							if (alreadyClaimed) {
								pendingSkipped.push(seq)
								state.count += 1
								continue
							}
							pendingClaimed.add(finalRecordId)
							hasher.update(`${String(chunkIdx)}:${chunkKey}:${contentDigest}\n`, 'utf8')
							pendingResolved.push({ seq, recordId: finalRecordId, chunkIdx })
							state.count += 1
						}
						if (pendingResolved.length >= 256 || pendingSkipped.length >= 256) {
							const hasNewResolved = pendingResolved.length > 0
							metricsDB.transact(() => {
								for (const resolved of pendingResolved) {
									stmtInsertClaimed.execute([zoneName, resolved.recordId])
									stmtInsertResolved.execute([
										resolved.seq,
										groupKey,
										zoneName,
										resolved.recordId,
										resolved.chunkIdx,
										0,
										'',
									])
								}
								for (const skippedSeq of pendingSkipped) {
									stmtInsertSkipped.execute([skippedSeq])
								}
							})
							if (hasNewResolved) state.flushed = true
							pendingResolved.length = 0
							pendingSkipped.length = 0
							pendingClaimed.clear()
						}
					}
					const finalCount = state.count
					const parentDigest = hasher.digest('hex')
					if (
						pendingResolved.length > 0 ||
						pendingSkipped.length > 0 ||
						(state.flushed && finalCount > 0)
					) {
						metricsDB.transact(() => {
							for (const resolved of pendingResolved) {
								stmtInsertClaimed.execute([zoneName, resolved.recordId])
								stmtInsertResolved.execute([
									resolved.seq,
									groupKey,
									zoneName,
									resolved.recordId,
									resolved.chunkIdx,
									finalCount,
									parentDigest,
								])
							}
							for (const skippedSeq of pendingSkipped) {
								stmtInsertSkipped.execute([skippedSeq])
							}
							if (state.flushed && finalCount > 0) {
								stmtUpdateGroupResolved.execute([finalCount, parentDigest, groupKey, zoneName])
							}
						})
					}
					pendingResolved.length = 0
					pendingSkipped.length = 0
					pendingClaimed.clear()
				}
			}
		}
	}

	async #flushCanonicalSpool(params: {
		readonly metricsDB: SQLiteDatabaseInterface
		readonly canonicalSpoolPath: string
		readonly channels: {
			readonly sovereign: AsyncRowChannelInterface<LakeShardRow>
			readonly adapter: AsyncRowChannelInterface<LakeShardRow>
			readonly stress: AsyncRowChannelInterface<LakeShardRow>
		}
		readonly spoolFds: {
			readonly sovereign: number
			readonly adapter: number
			readonly stress: number
		}
		readonly sources: {
			readonly sovereign: SourceAccumulatorInterface
			readonly adapter: SourceAccumulatorInterface
			readonly stress: SourceAccumulatorInterface
		}
		readonly existingCatalogs: {
			readonly adapter: CatalogStore | undefined
			readonly stress: CatalogStore | undefined
		}
	}): Promise<void> {
		await this.#resolveCanonicalParents(params.metricsDB, params.existingCatalogs)
		const stmtResolved = params.metricsDB.prepare(
			'SELECT record_id, chunk_index, chunk_count, parent_digest FROM resolved_chunks WHERE seq = ?',
		)
		const stmtSkipped = params.metricsDB.prepare(
			'SELECT 1 AS hit FROM skipped_canonical_chunks WHERE seq = ?',
		)
		const stmtSource = params.metricsDB.prepare(
			'SELECT payload FROM canonical_sources WHERE id = ?',
		)
		const sourceCache = new Map<string, LakeSource>()
		for await (const rawBatch of iterateSpoolBatches(params.canonicalSpoolPath, this.#batch)) {
			for (const entry of rawBatch) {
				const seq = entry['seq']
				const zone = parseFoundryZoneValue(entry['zone'])
				const groupKey = entry['groupKey']
				const sourceId = entry['sourceId']
				const parsedShardRow = parseShardRowObject(entry['shardRow'])
				const spoolRaw = entry['spoolPayload']
				const docRaw = isRecord(spoolRaw) ? spoolRaw['document'] : undefined
				const digestsRaw = isRecord(docRaw) ? docRaw['digests'] : undefined
				if (
					!isSafeInteger(seq) ||
					zone === undefined ||
					!isString(groupKey) ||
					!isString(sourceId) ||
					parsedShardRow === undefined ||
					!isRecord(spoolRaw) ||
					!isRecord(docRaw) ||
					!isRecord(digestsRaw)
				) {
					throw new FoundryError('Invalid entry in canonical reclean spool.', { code: 'ARCHIVE' })
				}
				if (stmtSkipped.get([seq]) !== undefined) {
					this.#bumpMetric(params.metricsDB, 'duplicate', 1)
					continue
				}
				const resolvedRow = stmtResolved.get([seq])
				const finalRecordId = readSQLiteString(resolvedRow, 'record_id')
				const resolvedIndex = readSQLiteNumber(resolvedRow, 'chunk_index', -1)
				const resolvedCount = readSQLiteNumber(resolvedRow, 'chunk_count', 0)
				const resolvedParent = readSQLiteString(resolvedRow, 'parent_digest')
				if (
					finalRecordId.length !== 64 ||
					resolvedIndex < 0 ||
					resolvedCount < 1 ||
					resolvedParent.length !== 64
				) {
					throw new FoundryError(`Missing resolved canonical chunk state for "${groupKey}".`, {
						code: 'ARCHIVE',
					})
				}
				const sourceTemplate = this.#loadCanonicalSource(sourceId, stmtSource, sourceCache)
				const updatedShardRow: LakeShardRow = Object.freeze({
					...parsedShardRow,
					record: finalRecordId,
					parent: resolvedParent,
					chunk: Object.freeze({ index: resolvedIndex, count: resolvedCount }),
				})
				const tokenCountRaw = spoolRaw['tokenCount']
				const updatedTokenCount = isRecord(tokenCountRaw)
					? { ...tokenCountRaw, record: finalRecordId }
					: undefined
				const updatedSpoolPayload = {
					...spoolRaw,
					document: {
						...docRaw,
						id: finalRecordId,
						cluster: finalRecordId.slice(0, 16),
						sample: computeSampleKey(parsedShardRow.domain, parsedShardRow.category, finalRecordId),
						chunk: Object.freeze({ index: resolvedIndex, count: resolvedCount }),
						digests: {
							...digestsRaw,
							parent: resolvedParent,
						},
					},
					...(updatedTokenCount === undefined ? {} : { tokenCount: updatedTokenCount }),
				}
				if (zone === 'sovereign') {
					params.sources.sovereign.record(
						sourceTemplate,
						updatedShardRow.key,
						updatedShardRow.content,
					)
					await params.channels.sovereign.push(updatedShardRow)
					writeJSONLineSync(params.spoolFds.sovereign, updatedSpoolPayload)
					this.#bumpMetric(params.metricsDB, 'sovereign', 1)
					this.#bumpMetric(params.metricsDB, 'sovereignTokens', updatedShardRow.tokens)
				} else if (zone === 'adapter') {
					params.sources.adapter.record(
						sourceTemplate,
						updatedShardRow.key,
						updatedShardRow.content,
					)
					await params.channels.adapter.push(updatedShardRow)
					writeJSONLineSync(params.spoolFds.adapter, updatedSpoolPayload)
					this.#bumpMetric(params.metricsDB, 'adapter', 1)
				} else {
					params.sources.stress.record(sourceTemplate, updatedShardRow.key, updatedShardRow.content)
					await params.channels.stress.push(updatedShardRow)
					writeJSONLineSync(params.spoolFds.stress, updatedSpoolPayload)
					this.#bumpMetric(params.metricsDB, 'stress', 1)
				}
			}
		}
	}

	#bumpMetric(db: SQLiteDatabaseInterface, name: string, delta: number): void {
		const cached = this.#preparedMetrics.get(db)
		const stmt = cached?.bump ?? db.prepare('UPDATE metrics SET value = value + ? WHERE name = ?')
		stmt.execute([delta, name])
	}

	#readMetric(db: SQLiteDatabaseInterface, name: string): number {
		const cached = this.#preparedMetrics.get(db)
		const stmt = cached?.read ?? db.prepare('SELECT value FROM metrics WHERE name = ?')
		return readSQLiteNumber(stmt.get([name]), 'value')
	}

	#stageQuarantine(
		db: SQLiteDatabaseInterface,
		entry: CatalogQuarantine,
		countAsQuarantined: boolean,
	): void {
		const cached = this.#preparedMetrics.get(db)
		const stmt =
			cached?.quarantine ??
			db.prepare(
				'INSERT INTO staged_quarantines (item_key, source, format, stage, reason, detail, date) VALUES (?, ?, ?, ?, ?, ?, ?)',
			)
		stmt.execute([
			entry.key,
			entry.source,
			entry.format ?? null,
			entry.stage,
			entry.reason,
			entry.detail ?? null,
			entry.date,
		])
		this.#bumpMetric(db, 'quarantinesStaged', 1)
		if (countAsQuarantined) {
			this.#bumpMetric(db, 'quarantined', 1)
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

	async #commitCleanedItem(
		cleaned: LakeCleanResult,
		ctx: {
			readonly metricsDB: SQLiteDatabaseInterface
			readonly nowIso: string
			readonly tokenizer: LakeIngestInput['tokenizer']
			readonly existingAdpCatalog: CatalogStore | undefined
			readonly existingStrCatalog: CatalogStore | undefined
			readonly sovDedup: StreamingDedupIndexInterface
			readonly adpDedup: StreamingDedupIndexInterface
			readonly strDedup: StreamingDedupIndexInterface
			readonly sovSourceAcc: SourceAccumulatorInterface
			readonly adpSourceAcc: SourceAccumulatorInterface
			readonly strSourceAcc: SourceAccumulatorInterface
			readonly sovChannel: AsyncRowChannelInterface<LakeShardRow>
			readonly adpChannel: AsyncRowChannelInterface<LakeShardRow>
			readonly strChannel: AsyncRowChannelInterface<LakeShardRow>
			readonly sovSpoolFd: number
			readonly adpSpoolFd: number
			readonly strSpoolFd: number
			readonly canonicalSpoolFd: number
			readonly stmtInsertGroup: SQLiteStatementInterface
			readonly stmtInsertClaimed: SQLiteStatementInterface
			readonly stmtInsertSource: SQLiteStatementInterface
			readonly stmtInsertChunk: SQLiteStatementInterface
			readonly groupOrder: { next: number }
		},
	): Promise<void> {
		if (cleaned.pii > 0) {
			this.#bumpMetric(ctx.metricsDB, 'pii', cleaned.pii)
		}
		if (cleaned.seal > 0) {
			this.#bumpMetric(ctx.metricsDB, 'seal', cleaned.seal)
		}
		for (const q of cleaned.quarantines) {
			this.#stageQuarantine(ctx.metricsDB, q, q.stage !== 'seal')
		}
		const registeredGroups = new Set<string>()
		for (const chunk of cleaned.chunks) {
			if (
				(chunk.zone === 'adapter' &&
					ctx.existingAdpCatalog?.has(chunk.document.id, chunk.document.digests.content) ===
						true) ||
				(chunk.zone === 'stress' &&
					ctx.existingStrCatalog?.has(chunk.document.id, chunk.document.digests.content) === true)
			) {
				this.#bumpMetric(ctx.metricsDB, 'duplicate', 1)
				continue
			}

			const zoneDedup =
				chunk.zone === 'sovereign'
					? ctx.sovDedup
					: chunk.zone === 'adapter'
						? ctx.adpDedup
						: ctx.strDedup
			if (!zoneDedup.claim(chunk.document.id)) {
				this.#bumpMetric(ctx.metricsDB, 'duplicate', 1)
				continue
			}
			const dedupDecision = zoneDedup.classify(chunk.digest, chunk.row.text, chunk.signature)
			if (dedupDecision.duplicate) {
				this.#bumpMetric(ctx.metricsDB, 'duplicate', 1)
				continue
			}

			const tokenEntry: LakeTokenCount | undefined =
				ctx.tokenizer === undefined
					? undefined
					: Object.freeze({
							record: chunk.document.id,
							tokenizer: ctx.tokenizer.digest,
							tokens: chunk.tokens,
							date: ctx.nowIso,
						})
			const spoolPayload = {
				document: chunk.document,
				characters: chunk.characters,
				...(tokenEntry === undefined ? {} : { tokenCount: tokenEntry }),
			}

			if (chunk.canonical && chunk.deferred && chunk.group !== undefined) {
				if (!registeredGroups.has(chunk.group)) {
					registeredGroups.add(chunk.group)
					ctx.stmtInsertGroup.execute([chunk.group, chunk.source.id, (ctx.groupOrder.next += 1)])
				}
				ctx.stmtInsertSource.execute([chunk.source.id, JSON.stringify(chunk.source)])
				const insertChunkRes = ctx.stmtInsertChunk.execute([
					chunk.group,
					chunk.zone,
					chunk.origin,
					chunk.subchunk,
					chunk.key,
					chunk.digest,
				])
				const seq = Number(insertChunkRes.rowid)
				writeJSONLineSync(ctx.canonicalSpoolFd, {
					seq,
					zone: chunk.zone,
					groupKey: chunk.group,
					sourceId: chunk.source.id,
					shardRow: chunk.row,
					spoolPayload,
				})
			} else {
				ctx.stmtInsertClaimed.execute([chunk.zone, chunk.document.id])
				const sourceAcc =
					chunk.zone === 'sovereign'
						? ctx.sovSourceAcc
						: chunk.zone === 'adapter'
							? ctx.adpSourceAcc
							: ctx.strSourceAcc
				sourceAcc.record(chunk.source, chunk.key, chunk.digest)

				if (chunk.zone === 'sovereign') {
					await ctx.sovChannel.push(chunk.row)
					writeJSONLineSync(ctx.sovSpoolFd, spoolPayload)
					this.#bumpMetric(ctx.metricsDB, 'sovereign', 1)
					this.#bumpMetric(ctx.metricsDB, 'sovereignTokens', chunk.tokens)
				} else if (chunk.zone === 'adapter') {
					await ctx.adpChannel.push(chunk.row)
					writeJSONLineSync(ctx.adpSpoolFd, spoolPayload)
					this.#bumpMetric(ctx.metricsDB, 'adapter', 1)
				} else {
					await ctx.strChannel.push(chunk.row)
					writeJSONLineSync(ctx.strSpoolFd, spoolPayload)
					this.#bumpMetric(ctx.metricsDB, 'stress', 1)
				}
			}
		}
	}

	async #flushZoneCatalog(
		catalog: CatalogStore,
		spoolPath: string,
		locPath: string,
		sources: SourceAccumulatorInterface,
		shards: readonly LakeShard[],
	): Promise<void> {
		catalog.insert({
			sources: [],
			shards,
			documents: [],
		})
		const sourceIter = sources.iterate()
		while (true) {
			const chunk = takeIteratorBatch(sourceIter, this.#batch)
			if (chunk.length === 0) break
			catalog.insert({
				sources: chunk,
				shards: [],
				documents: [],
			})
		}

		const locIter = iterateLocationBatches(locPath, this.#batch)
		for await (const rawBatch of iterateSpoolBatches(spoolPath, this.#batch)) {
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
			readonly versions: { readonly pii: string; readonly hygiene: string }
		},
		nowIso: string,
		sovCount: number,
		sovTokens: number,
	): Promise<LakeReleaseManifest> {
		const sovCatalog = new CatalogStore({
			zone: 'sovereign',
			path: sovereignStageCatalogPath,
		})
		try {
			sovCatalog.open()
			await this.#flushZoneCatalog(sovCatalog, sovSpoolPath, sovLocPath, sovSourceAcc, shards)
			sovCatalog.stamp(versionUpdate)
			sovCatalog.compact()
		} finally {
			sovCatalog.close()
		}

		const rawBytes = shards.reduce((acc, s) => acc + s.bytes.raw, 0)
		const compressedBytes = shards.reduce((acc, s) => acc + s.bytes.compressed, 0)
		const catalogDigest: Digest = computeFileDigestSync(sovereignStageCatalogPath)
		const manifest: LakeReleaseManifest = Object.freeze({
			version: releaseVersion,
			release,
			zone: 'sovereign',
			eligible: true,
			seal: sealDigest,
			versions: Object.freeze({
				pii: FOUNDRY_PII_VERSION,
				hygiene: FOUNDRY_HYGIENE_VERSION,
			}),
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
	}
}
