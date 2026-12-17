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
	LakeIngestInput,
	LakeIngestResult,
	LakeParquetFunction,
	LakePipelineInterface,
	LakePipelineOptions,
	LakeRawInput,
	SealCheckResult,
	SealGuardInterface,
	SourceAccumulatorInterface,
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
import { parseLayoutProvenance } from '@orkestrel/markdown'
import { createSQLiteDatabase } from '@orkestrel/sqlite'
import { checkRowProvenance } from '@orkestrel/train'
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, cpSync, existsSync, mkdirSync, openSync, readdirSync, rmSync } from 'node:fs'
import { basename, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
	classifyFoundryLicence,
	computeSampleKey,
	FOUNDRY_HYGIENE_VERSION,
	FOUNDRY_PII_VERSION,
	FOUNDRY_ZERO_DIGEST,
	FoundryError,
	isFoundryDateString,
	isFoundryError,
	normalizeFoundryText,
	normalizeUSGovEvidence,
	parseFoundryValue,
	scrubFoundryPII,
} from '@src/core'
import { ShardStore } from '../archives/ShardStore.js'
import { CatalogStore } from '../catalogs/CatalogStore.js'
import { DEFAULT_CATALOG_BATCH, DEFAULT_CHANNEL_HIGH_WATER } from '../constants.js'
import {
	createAsyncRowChannel,
	createSourceAccumulator,
	createStreamingDedupIndex,
} from '../factories.js'
import {
	acquireLakeWriteLock,
	assembleChunkRecords,
	assertNoSymlinkPath,
	attachSpoolEntryLocation,
	buildFoundryIntake,
	buildLakeFeedRow,
	buildQuarantineRecord,
	chunkFoundryTextSync,
	commitLakeZoneSwap,
	computeCanonicalDigestSync,
	computeFileDigestSync,
	evaluateChunkHygiene,
	evaluateChunkSignals,
	extractRawInputContent,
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
	isLakeLicenceProof,
	isLakeParquetFunction,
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

	/** Creates a streaming ingestion pipeline configured with batch size, shard, and Parquet options. */
	constructor(options?: LakePipelineOptions) {
		const resolved = resolveOptions(
			options ?? {},
			{
				batch: defaultOption(isCatalogBatchSize, DEFAULT_CATALOG_BATCH),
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
			const locatorGuardCache = new Map<string, boolean>()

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
				const sourceIdCache = new Map<string, Digest>()
				for await (const raw of iterateExpandedRawInputs(input.inputs, this.#parquet)) {
					if (!isString(raw.key) || raw.key.trim().length === 0) {
						this.#stageQuarantine(
							metricsDB,
							buildQuarantineRecord(
								raw,
								'key',
								'invalid_record_key',
								nowIso,
								undefined,
								raw.format,
							),
							true,
						)
						continue
					}
					if (!isString(raw.source.name) || raw.source.name.trim().length === 0) {
						this.#stageQuarantine(
							metricsDB,
							buildQuarantineRecord(
								raw,
								'source',
								'invalid_source_name',
								nowIso,
								undefined,
								raw.format,
							),
							true,
						)
						continue
					}
					if (
						raw.domain !== undefined &&
						(!isString(raw.domain) || raw.domain.trim().length === 0)
					) {
						this.#stageQuarantine(
							metricsDB,
							buildQuarantineRecord(
								raw,
								'taxonomy',
								'invalid_empty_domain',
								nowIso,
								undefined,
								raw.format,
							),
							true,
						)
						continue
					}
					if (
						raw.language !== undefined &&
						(!isString(raw.language) || raw.language.trim().length === 0)
					) {
						this.#stageQuarantine(
							metricsDB,
							buildQuarantineRecord(
								raw,
								'taxonomy',
								'invalid_empty_language',
								nowIso,
								undefined,
								raw.format,
							),
							true,
						)
						continue
					}
					if (!isLakeLicenceProof(raw.licence.proof)) {
						this.#stageQuarantine(
							metricsDB,
							buildQuarantineRecord(
								raw,
								'licence',
								'licence_missing_proof',
								nowIso,
								raw.licence.identifier,
								raw.format,
							),
							true,
						)
						continue
					}

					const licenceClass = classifyFoundryLicence({
						identifier: raw.licence.identifier,
						evidence: raw.licence.evidence,
						...(raw.licence.attribution === undefined
							? {}
							: { attribution: raw.licence.attribution }),
						verified: raw.licence.verified === true,
					})
					if (licenceClass.zone === 'quarantine') {
						this.#stageQuarantine(
							metricsDB,
							buildQuarantineRecord(
								raw,
								'licence',
								licenceClass.reason ?? 'licence_quarantined',
								nowIso,
								raw.licence.identifier,
								raw.format,
							),
							true,
						)
						continue
					}

					const matchedMetaSeal = this.#findMetadataSealMatch(input.seal, raw)
					if (matchedMetaSeal !== undefined) {
						this.#bumpMetric(metricsDB, 'seal', 1)
						this.#stageQuarantine(
							metricsDB,
							buildQuarantineRecord(
								raw,
								'seal',
								matchedMetaSeal.match ?? 'seal_match',
								nowIso,
								matchedMetaSeal.detail,
								raw.format,
							),
							false,
						)
						continue
					}

					if (licenceClass.zone === 'sovereign') {
						const isFileURL = /^file:/iu.test(raw.source.locator)
						const isURLLocator =
							!isFileURL && /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//u.test(raw.source.locator)
						const guardTargetOutcome = isFileURL
							? attempt(() => fileURLToPath(raw.source.locator))
							: ({ success: true, value: raw.source.locator } as const)
						if (!guardTargetOutcome.success) {
							this.#stageQuarantine(
								metricsDB,
								buildQuarantineRecord(
									raw,
									'locator',
									'invalid_file_locator',
									nowIso,
									raw.source.locator,
									raw.format,
								),
								true,
							)
							continue
						}
						if (
							!isURLLocator &&
							!this.#passesLocatorGuard(
								input.seal,
								raw.source.locator,
								guardTargetOutcome.value,
								locatorGuardCache,
							)
						) {
							this.#bumpMetric(metricsDB, 'seal', 1)
							this.#stageQuarantine(
								metricsDB,
								buildQuarantineRecord(
									raw,
									'seal',
									'forbidden_locator_path',
									nowIso,
									raw.source.locator,
									raw.format,
								),
								false,
							)
							continue
						}
					}

					const extracted = await extractRawInputContent(raw, intake, { layout: false })
					if (!extracted.ok) {
						this.#stageQuarantine(
							metricsDB,
							buildQuarantineRecord(
								raw,
								extracted.stage,
								extracted.reason,
								nowIso,
								extracted.detail,
								extracted.format,
							),
							true,
						)
						continue
					}

					const initialNormalized = normalizeFoundryText(extracted.text, {
						format: extracted.format,
					})
					if (initialNormalized.length === 0) {
						this.#stageQuarantine(
							metricsDB,
							buildQuarantineRecord(
								raw,
								'normalize',
								'extract_empty',
								nowIso,
								undefined,
								extracted.format,
							),
							true,
						)
						continue
					}

					const preScrubSeal = input.seal.scan(initialNormalized)
					if (!preScrubSeal.clean) {
						this.#bumpMetric(metricsDB, 'seal', 1)
						this.#stageQuarantine(
							metricsDB,
							buildQuarantineRecord(
								raw,
								'seal',
								preScrubSeal.match ?? 'seal_match',
								nowIso,
								preScrubSeal.detail,
								extracted.format,
							),
							false,
						)
						continue
					}

					const isTabular = extracted.format === 'csv' || extracted.format === 'tsv'
					const piiResult = scrubFoundryPII(initialNormalized, {
						...(isTabular ? { modality: 'tabular' } : {}),
					})
					const normalizedEvidence = normalizeUSGovEvidence(
						raw.licence.identifier.trim(),
						raw.licence.evidence,
					)
					const { scrubbed: scrubbedRaw, replacements: metaPIIReplacements } =
						this.#scrubRawMetadata(raw, normalizedEvidence, piiResult.text)

					if (
						scrubbedRaw.source.date !== undefined &&
						!isFoundryDateString(scrubbedRaw.source.date)
					) {
						this.#stageQuarantine(
							metricsDB,
							buildQuarantineRecord(
								scrubbedRaw,
								'source',
								'invalid_source_date',
								nowIso,
								scrubbedRaw.source.date,
								extracted.format,
							),
							true,
						)
						continue
					}

					const totalPIIReplacements = metaPIIReplacements + piiResult.replacements
					if (totalPIIReplacements > 0) {
						this.#bumpMetric(metricsDB, 'pii', totalPIIReplacements)
					}

					const sourceDigest = computeCanonicalDigestSync({
						locator: scrubbedRaw.source.locator,
						key: scrubbedRaw.key,
						text: piiResult.text,
					})
					const sourceIdKey = `${scrubbedRaw.source.name}\0${scrubbedRaw.source.locator}\0${scrubbedRaw.licence.identifier.trim()}\0${scrubbedRaw.licence.evidence}\0${scrubbedRaw.licence.attribution ?? ''}`
					const cachedSourceId = sourceIdCache.get(sourceIdKey)
					const sourceId =
						cachedSourceId ??
						computeCanonicalDigestSync({
							name: scrubbedRaw.source.name,
							locator: scrubbedRaw.source.locator,
							licence: scrubbedRaw.licence.identifier.trim(),
							evidence: scrubbedRaw.licence.evidence,
							attribution: scrubbedRaw.licence.attribution ?? '',
						})
					if (cachedSourceId === undefined) {
						if (sourceIdCache.size >= 4096) sourceIdCache.clear()
						sourceIdCache.set(sourceIdKey, sourceId)
					}
					const sourceTemplate: LakeSource = Object.freeze({
						id: sourceId,
						name: scrubbedRaw.source.name,
						locator: scrubbedRaw.source.locator,
						digest: sourceDigest,
						date: scrubbedRaw.source.date ?? nowIso.slice(0, 10),
						publisher: scrubbedRaw.source.publisher ?? scrubbedRaw.source.name,
						licence: scrubbedRaw.licence.identifier.trim(),
						evidence: scrubbedRaw.licence.evidence,
						...(scrubbedRaw.licence.attribution === undefined
							? {}
							: { attribution: scrubbedRaw.licence.attribution }),
						...(scrubbedRaw.licence.compilation === undefined
							? {}
							: { compilation: scrubbedRaw.licence.compilation }),
						verified: scrubbedRaw.licence.verified === true,
					})

					const chunks = chunkFoundryTextSync(piiResult.text)
					if (chunks.length === 0) {
						this.#stageQuarantine(
							metricsDB,
							buildQuarantineRecord(
								scrubbedRaw,
								'chunk',
								'extract_empty',
								nowIso,
								undefined,
								extracted.format,
							),
							true,
						)
						continue
					}

					const isCanonical = raw.canonical === true
					const isMultiChunkGroup =
						raw.chunk !== undefined &&
						raw.chunk.count > 1 &&
						raw.parent !== undefined &&
						raw.parent !== FOUNDRY_ZERO_DIGEST
					const canonicalGroupKey = isCanonical
						? JSON.stringify(
								isMultiChunkGroup ? ['p', sourceId, raw.parent] : ['k', sourceId, scrubbedRaw.key],
							)
						: undefined
					if (isCanonical && canonicalGroupKey !== undefined) {
						stmtInsertGroup.execute([canonicalGroupKey, sourceId, (groupOrder.next += 1)])
					}

					for (const chunk of chunks) {
						if (!(chunks.length === 1 && chunk.text === initialNormalized)) {
							const sealScan = input.seal.scan(chunk.text)
							if (!sealScan.clean) {
								this.#bumpMetric(metricsDB, 'seal', 1)
								this.#stageQuarantine(
									metricsDB,
									buildQuarantineRecord(
										scrubbedRaw,
										'seal',
										sealScan.match ?? 'seal_match',
										nowIso,
										sealScan.detail,
										extracted.format,
									),
									false,
								)
								continue
							}
						}

						const hygiene = evaluateChunkHygiene(chunk.text, extracted.format)
						if (licenceClass.zone === 'sovereign' && hygiene.status === 'quarantined') {
							this.#stageQuarantine(
								metricsDB,
								buildQuarantineRecord(
									scrubbedRaw,
									'hygiene',
									'hygiene_quarantined',
									nowIso,
									`findings=${String(hygiene.total)}`,
									extracted.format,
								),
								true,
							)
							continue
						}

						const targetZone =
							licenceClass.zone === 'sovereign' && hygiene.status !== 'clean'
								? 'stress'
								: licenceClass.zone
						const targetEligible = targetZone === 'sovereign'

						const exactTokens =
							input.tokenizer !== undefined
								? Math.max(1, input.tokenizer.instance.encode(chunk.text).length)
								: undefined
						const tokenCount = exactTokens ?? Math.max(1, Math.ceil(chunk.text.length / 4))
						const tokenMode = exactTokens !== undefined ? 'exact' : 'estimated'

						const [chunkLayout] = parseLayoutProvenance(
							extracted.format === 'code' ? chunk.text.slice(0, 8192) : chunk.text,
						)
						const signals = evaluateChunkSignals(
							scrubbedRaw,
							extracted.format,
							chunk.text,
							chunkLayout,
						)
						const assembled = await assembleChunkRecords({
							raw: scrubbedRaw,
							sourceRecord: sourceTemplate,
							format: extracted.format,
							zone: targetZone,
							eligible: targetEligible,
							sealedDigest: sealDigest,
							cleanedText: chunk.text,
							chunkIndex: chunk.index,
							chunkCount: chunk.count,
							chunkDigest: chunk.digest,
							parentDigest: sourceDigest,
							piiReplacements: piiResult.replacements + metaPIIReplacements,
							hygiene,
							signals,
							tokenCount,
							tokenMode,
							...(input.tokenizer === undefined ? {} : { tokenizerDigest: input.tokenizer.digest }),
							nowIso,
						})

						const provenanceCheck = attempt(() => {
							checkRowProvenance(buildLakeFeedRow(assembled.shardRow).provenance)
						})
						if (!provenanceCheck.success) {
							this.#stageQuarantine(
								metricsDB,
								buildQuarantineRecord(
									scrubbedRaw,
									'provenance',
									'provenance_refused',
									nowIso,
									provenanceCheck.error instanceof Error
										? provenanceCheck.error.message
										: String(provenanceCheck.error),
									extracted.format,
								),
								true,
							)
							continue
						}

						if (
							(targetZone === 'adapter' &&
								existingAdpCatalog?.has(
									assembled.document.id,
									assembled.document.digests.content,
								) === true) ||
							(targetZone === 'stress' &&
								existingStrCatalog?.has(
									assembled.document.id,
									assembled.document.digests.content,
								) === true)
						) {
							this.#bumpMetric(metricsDB, 'duplicate', 1)
							continue
						}

						const zoneDedup =
							targetZone === 'sovereign' ? sovDedup : targetZone === 'adapter' ? adpDedup : strDedup
						if (!zoneDedup.claim(assembled.document.id)) {
							this.#bumpMetric(metricsDB, 'duplicate', 1)
							continue
						}
						const dedupDecision = zoneDedup.classify(chunk.digest, chunk.text)
						if (dedupDecision.duplicate) {
							this.#bumpMetric(metricsDB, 'duplicate', 1)
							continue
						}

						const tokenEntry: LakeTokenCount | undefined =
							input.tokenizer === undefined
								? undefined
								: Object.freeze({
										record: assembled.document.id,
										tokenizer: input.tokenizer.digest,
										tokens: tokenCount,
										date: nowIso,
									})
						const spoolPayload = {
							document: assembled.document,
							characters: chunk.text.length,
							...(tokenEntry === undefined ? {} : { tokenCount: tokenEntry }),
						}

						if (isCanonical && canonicalGroupKey !== undefined) {
							stmtInsertSource.execute([sourceTemplate.id, JSON.stringify(sourceTemplate)])
							const originChunkIndex = raw.chunk !== undefined ? raw.chunk.index : 0
							const insertChunkRes = stmtInsertChunk.execute([
								canonicalGroupKey,
								targetZone,
								originChunkIndex,
								chunk.index,
								scrubbedRaw.key,
								chunk.digest,
							])
							const seq = Number(insertChunkRes.rowid)
							writeJSONLineSync(canonicalSpoolFd, {
								seq,
								zone: targetZone,
								groupKey: canonicalGroupKey,
								sourceId: sourceTemplate.id,
								shardRow: assembled.shardRow,
								spoolPayload,
							})
						} else {
							stmtInsertClaimed.execute([targetZone, assembled.document.id])
							const sourceAcc =
								targetZone === 'sovereign'
									? sovSourceAcc
									: targetZone === 'adapter'
										? adpSourceAcc
										: strSourceAcc
							sourceAcc.record(sourceTemplate, scrubbedRaw.key, chunk.digest)

							if (targetZone === 'sovereign') {
								await sovChannel.push(assembled.shardRow)
								writeJSONLineSync(sovSpoolFd, spoolPayload)
								this.#bumpMetric(metricsDB, 'sovereign', 1)
								this.#bumpMetric(metricsDB, 'sovereignTokens', tokenCount)
							} else if (targetZone === 'adapter') {
								await adpChannel.push(assembled.shardRow)
								writeJSONLineSync(adpSpoolFd, spoolPayload)
								this.#bumpMetric(metricsDB, 'adapter', 1)
							} else {
								await strChannel.push(assembled.shardRow)
								writeJSONLineSync(strSpoolFd, spoolPayload)
								this.#bumpMetric(metricsDB, 'stress', 1)
							}
						}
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

	#passesLocatorGuard(
		seal: LakeIngestInput['seal'],
		locator: string,
		guardTarget: string,
		cache: Map<string, boolean>,
	): boolean {
		const cached = cache.get(locator)
		if (cached !== undefined) return cached
		try {
			seal.guard(guardTarget)
			if (cache.size >= 10_000) cache.clear()
			cache.set(locator, true)
			return true
		} catch (error) {
			if (isFoundryError(error) && error.code === 'SEAL') {
				if (cache.size >= 10_000) cache.clear()
				cache.set(locator, false)
				return false
			}
			throw error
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

	#scrubRawMetadata(
		raw: LakeRawInput,
		normalizedEvidence: string,
		scrubbedBodyText: string,
	): { readonly scrubbed: LakeRawInput; readonly replacements: number } {
		const keyPII = scrubFoundryPII(raw.key, { modality: 'tabular' })
		const disambiguatedKey =
			keyPII.replacements > 0
				? `${keyPII.text}#${createHash('sha256').update(scrubbedBodyText, 'utf8').digest('hex').slice(0, 12)}`
				: keyPII.text
		const namePII = scrubFoundryPII(raw.source.name)
		const locatorPII = scrubFoundryPII(raw.source.locator, { modality: 'tabular' })
		const publisherPII =
			raw.source.publisher === undefined ? undefined : scrubFoundryPII(raw.source.publisher)
		const evidencePII = scrubFoundryPII(normalizedEvidence, { modality: 'tabular' })
		const attributionPII =
			raw.licence.attribution === undefined ? undefined : scrubFoundryPII(raw.licence.attribution)
		const compilationPII =
			raw.licence.compilation === undefined ? undefined : scrubFoundryPII(raw.licence.compilation)
		const domainPII = raw.domain === undefined ? undefined : scrubFoundryPII(raw.domain)
		const subdomainPII = raw.subdomain === undefined ? undefined : scrubFoundryPII(raw.subdomain)
		const languagePII = raw.language === undefined ? undefined : scrubFoundryPII(raw.language)
		const generatorPII = raw.generator === undefined ? undefined : scrubFoundryPII(raw.generator)
		const replacements =
			keyPII.replacements +
			namePII.replacements +
			locatorPII.replacements +
			(publisherPII?.replacements ?? 0) +
			evidencePII.replacements +
			(attributionPII?.replacements ?? 0) +
			(compilationPII?.replacements ?? 0) +
			(domainPII?.replacements ?? 0) +
			(subdomainPII?.replacements ?? 0) +
			(languagePII?.replacements ?? 0) +
			(generatorPII?.replacements ?? 0)
		return Object.freeze({
			scrubbed: Object.freeze({
				...raw,
				key: disambiguatedKey,
				source: Object.freeze({
					...raw.source,
					name: namePII.text,
					locator: locatorPII.text,
					...(publisherPII === undefined ? {} : { publisher: publisherPII.text }),
				}),
				licence: Object.freeze({
					...raw.licence,
					evidence: evidencePII.text,
					...(attributionPII === undefined ? {} : { attribution: attributionPII.text }),
					...(compilationPII === undefined ? {} : { compilation: compilationPII.text }),
				}),
				...(domainPII === undefined ? {} : { domain: domainPII.text }),
				...(subdomainPII === undefined ? {} : { subdomain: subdomainPII.text }),
				...(languagePII === undefined ? {} : { language: languagePII.text }),
				...(generatorPII === undefined ? {} : { generator: generatorPII.text }),
			}),
			replacements,
		})
	}

	#findMetadataSealMatch(seal: SealGuardInterface, raw: LakeRawInput): SealCheckResult | undefined {
		for (const value of [
			raw.source.name,
			raw.source.locator,
			raw.source.publisher,
			raw.key,
			raw.domain,
			raw.subdomain,
			raw.language,
			raw.generator,
			raw.licence.evidence,
			raw.licence.attribution,
			raw.licence.compilation,
		]) {
			if (isString(value) && value.length > 0) {
				const scan = seal.scan(value)
				if (!scan.clean) return scan
			}
		}
		return undefined
	}
}
