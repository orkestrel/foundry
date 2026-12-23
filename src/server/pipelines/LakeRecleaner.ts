import type { Digest } from '@orkestrel/infer'
import type { LakeReleaseManifest, LakeSignalMode } from '@src/core'
import type {
	FoundryMetricHandler,
	LakeDedupMode,
	LakeIngestResult,
	LakeRecleanerInterface,
	LakeRecleanerOptions,
	LakeRecleanInput,
	LakeRecleanResult,
	RecleanScratchIndexInterface,
} from '../types.js'
import {
	attempt,
	defaultOption,
	isBoolean,
	isString,
	lazyOption,
	optionFaultToError,
	resolveOptions,
} from '@orkestrel/contract'
import { randomUUID } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { dirname, resolve } from 'node:path'
import { FoundryError, isFoundryError, isLakeSignalMode } from '@src/core'
import { ShardStore } from '../archives/ShardStore.js'
import { CatalogStore } from '../catalogs/CatalogStore.js'
import { DEFAULT_CATALOG_BATCH } from '../constants.js'
import { createFoundryStopwatch, createRecleanScratchIndex } from '../factories.js'
import {
	acquireLakeWriteLock,
	assertNoSymlinkPath,
	buildLakeRecleanDiff,
	commitLakeZoneSwap,
	computePipelineWorkers,
	iterateReleaseInputs,
	matchesZoneReleaseShardName,
	readReleaseManifestFile,
	recoverLakeZoneSwapJournal,
	resolveContainedReleasePath,
	resolveRecleanPrior,
	resolveZonePaths,
	takeIteratorBatch,
	verifyReleaseManifestChecksums,
} from '../helpers.js'
import {
	isCatalogBatchSize,
	isLakeDedupMode,
	isPipelineWorkerCount,
	isSafeReleaseName,
	isSealGuardInterface,
	isShardStoreOptions,
} from '../validators.js'
import { LakePipeline } from './LakePipeline.js'

/**
 * Re-cleans an existing immutable release into `v(N+1)` under upgraded cleaners and current seal index.
 */
export class LakeRecleaner implements LakeRecleanerInterface {
	readonly #batch: number
	readonly #workers: number
	readonly #dedup: LakeDedupMode
	readonly #signals: LakeSignalMode
	readonly #reuse: boolean
	readonly #shards: ShardStore
	readonly #pipeline: LakePipeline

	/** Creates a versioned re-cleaner producing immutable upgraded target releases. */
	constructor(options?: LakeRecleanerOptions) {
		const resolved = resolveOptions(
			options ?? {},
			{
				batch: defaultOption(isCatalogBatchSize, DEFAULT_CATALOG_BATCH),
				shards: defaultOption(isShardStoreOptions, {}),
				workers: lazyOption(isPipelineWorkerCount, () =>
					computePipelineWorkers(availableParallelism()),
				),
				dedup: defaultOption(isLakeDedupMode, 'auto'),
				signals: defaultOption(isLakeSignalMode, 'full'),
				reuse: defaultOption(isBoolean, true),
			},
			{
				door: 'LakeRecleaner',
				refuse: (fault) =>
					new FoundryError(optionFaultToError(fault).message, {
						code: 'ARGUMENT',
						context: { key: fault.key, reason: fault.reason },
					}),
			},
		)
		this.#batch = resolved.batch
		this.#workers = resolved.workers
		this.#dedup = resolved.dedup
		this.#signals = resolved.signals
		this.#reuse = resolved.reuse
		this.#shards = new ShardStore(resolved.shards)
		this.#pipeline = new LakePipeline({
			batch: this.#batch,
			shards: resolved.shards,
			workers: this.#workers,
			dedup: this.#dedup,
			signals: this.#signals,
			reuse: this.#reuse,
		})
	}

	/** Re-cleans every surviving record from `input.source` into a version-incremented release. */
	async reclean(input: LakeRecleanInput): Promise<LakeRecleanResult> {
		const metric = input.metric
		if (metric === undefined) return this.#recleanRelease(input, undefined)
		const stopwatch = createFoundryStopwatch({ metric })
		stopwatch.start('reclean')
		try {
			const result = await this.#recleanRelease(input, metric)
			stopwatch.tally('reclean', { rows: result.diff.scanned })
			return result
		} finally {
			stopwatch.stop()
		}
	}

	async #recleanRelease(
		input: LakeRecleanInput,
		metric: FoundryMetricHandler | undefined,
	): Promise<LakeRecleanResult> {
		if (!isSafeReleaseName(input.source) || !isSafeReleaseName(input.release)) {
			throw new FoundryError('LakeRecleaner requires valid source and release identifiers.', {
				code: 'ARGUMENT',
			})
		}
		if (input.source === input.release) {
			throw new FoundryError('Target reclean release must differ from source release.', {
				code: 'ARGUMENT',
			})
		}
		if (!isString(input.root) || input.root.trim().length === 0 || /\p{Cc}/u.test(input.root)) {
			throw new FoundryError('LakeRecleaner requires a non-empty root directory.', {
				code: 'ARGUMENT',
			})
		}
		if (!isSealGuardInterface(input.seal)) {
			throw new FoundryError('LakeRecleaner requires a valid SealGuardInterface.', {
				code: 'SEAL',
			})
		}
		if (input.compress !== undefined && !isBoolean(input.compress)) {
			throw new FoundryError('LakeRecleaner compress option must be boolean.', {
				code: 'ARGUMENT',
			})
		}

		const beforeLedgers = input.seal.ledgers(input.ledgers)
		const rootDir = resolve(input.root)
		assertNoSymlinkPath(rootDir)
		const sourcePaths = resolveZonePaths(input.root, input.source)
		const targetPaths = resolveZonePaths(input.root, input.release)
		assertNoSymlinkPath(sourcePaths.sovereign.directory, rootDir)
		assertNoSymlinkPath(targetPaths.sovereign.directory, rootDir)
		assertNoSymlinkPath(targetPaths.stress.shards, rootDir)
		for (const suffix of ['', '-wal', '-shm']) {
			assertNoSymlinkPath(`${targetPaths.stress.catalog}${suffix}`, rootDir)
		}
		const releaseLock = acquireLakeWriteLock(input.root, `reclean:${input.release}`)
		try {
			recoverLakeZoneSwapJournal(input.root)
			if (
				existsSync(targetPaths.sovereign.directory) ||
				(existsSync(targetPaths.stress.shards) &&
					readdirSync(targetPaths.stress.shards).some((entry) =>
						matchesZoneReleaseShardName(entry, 'stress', input.release),
					))
			) {
				throw new FoundryError(
					`Target release "${input.release}" already exists at "${targetPaths.sovereign.directory}".`,
					{ code: 'PUBLISH' },
				)
			}

			const sourceManifest = readReleaseManifestFile(sourcePaths.sovereign.directory)
			const sourceCatalogDigest = verifyReleaseManifestChecksums(
				sourcePaths.sovereign.directory,
				sourceManifest,
				{
					allowRevokedCatalog: true,
				},
			)
			const sourceCatalogPath = resolveContainedReleasePath(
				sourcePaths.sovereign.directory,
				sourceManifest.catalog.path,
			)

			const tmpDir = resolve(
				resolve(input.root),
				`.tmp-reclean-${input.release}-${String(Date.now())}-${randomUUID().slice(0, 8)}`,
			)
			const stageRoot = resolve(tmpDir, 'stage-root')
			const stagePaths = resolveZonePaths(stageRoot, input.release)
			const backupDir = resolve(tmpDir, 'swap-backups')
			mkdirSync(stageRoot, { recursive: true })
			const scratch = createRecleanScratchIndex(resolve(tmpDir, 'reclean-scratch.sqlite'))

			const sourceCatalog = new CatalogStore({
				zone: 'sovereign',
				path: sourceCatalogPath,
				readonly: true,
			})
			const nowIso = new Date().toISOString()
			for (const suffix of ['', '-wal', '-shm']) {
				const liveFile = `${targetPaths.stress.catalog}${suffix}`
				assertNoSymlinkPath(liveFile, rootDir)
				if (existsSync(liveFile)) {
					mkdirSync(dirname(stagePaths.stress.catalog), { recursive: true })
					cpSync(liveFile, `${stagePaths.stress.catalog}${suffix}`, {
						force: true,
						dereference: false,
					})
				}
			}

			try {
				const ingestResult = await this.#ingestRecleanedRows(
					sourceCatalog,
					sourceCatalogDigest,
					sourceManifest,
					sourcePaths.sovereign.directory,
					stageRoot,
					input,
					scratch,
					nowIso,
					metric,
				)

				if (ingestResult.sovereign === undefined) {
					throw new FoundryError(
						`Reclean of release "${input.source}" produced zero surviving sovereign rows.`,
						{ code: 'ARCHIVE' },
					)
				}

				input.seal.ledgers(input.ledgers, beforeLedgers)

				if (scratch.revoked > 0) {
					const stressCatalog = new CatalogStore({
						zone: 'stress',
						path: stagePaths.stress.catalog,
					})
					try {
						stressCatalog.open()
						for (const revBatch of scratch.quarantines(this.#batch)) {
							stressCatalog.quarantine(revBatch)
						}
						stressCatalog.stamp({
							seal: ingestResult.sovereign.seal,
							versions: ingestResult.sovereign.versions,
							...(ingestResult.sovereign.signals === undefined
								? {}
								: { signals: ingestResult.sovereign.signals }),
						})
						stressCatalog.compact()
					} finally {
						stressCatalog.close()
					}
				}

				const stageCatalogPath = resolveContainedReleasePath(
					stagePaths.sovereign.directory,
					ingestResult.sovereign.catalog.path,
				)
				const targetCatalog = new CatalogStore({
					zone: 'sovereign',
					path: stageCatalogPath,
					readonly: true,
				})
				try {
					targetCatalog.open()
					for (const record of targetCatalog.scan()) {
						scratch.compare({
							id: record.id,
							content: record.content,
							tables: record.tables,
							pii: record.pii,
						})
					}
				} finally {
					targetCatalog.close()
				}

				const versionedManifest = ingestResult.sovereign
				input.seal.ledgers(input.ledgers, beforeLedgers)
				if (input.seal.digest !== versionedManifest.seal) {
					throw new FoundryError(
						`Seal vault snapshot changed before reclean zone swap: expected ${versionedManifest.seal}, found ${input.seal.digest}.`,
						{ code: 'SEAL' },
					)
				}
				const comparison = scratch.summary()

				const stageStressShardNames = existsSync(stagePaths.stress.shards)
					? readdirSync(stagePaths.stress.shards).filter((name) =>
							matchesZoneReleaseShardName(name, 'stress', input.release),
						)
					: []
				const diff = buildLakeRecleanDiff({
					scanned: scratch.scanned,
					retained: comparison.retained,
					promoted: comparison.promoted,
					updated: comparison.updated,
					quarantined: ingestResult.counts.quarantined,
					sealDropped: ingestResult.counts.seal,
					duplicateDropped: ingestResult.counts.duplicate,
					revokedDropped: scratch.revoked,
					piiChanges: comparison.changes.pii,
					tableChanges: comparison.changes.tables,
					tokensBefore: scratch.tokens,
					tokensAfter: versionedManifest.totals.tokens,
				})

				scratch.close()
				commitLakeZoneSwap({
					root: input.root,
					staging: tmpDir,
					backup: backupDir,
					sovereign: {
						stage: stagePaths.sovereign.directory,
						live: targetPaths.sovereign.directory,
					},
					...(existsSync(stagePaths.stress.catalog)
						? {
								stress: {
									catalog: {
										stage: stagePaths.stress.catalog,
										live: targetPaths.stress.catalog,
									},
									...(stageStressShardNames.length > 0
										? {
												shards: {
													stage: stagePaths.stress.shards,
													live: targetPaths.stress.shards,
													names: stageStressShardNames,
												},
											}
										: {}),
								},
							}
						: {}),
				})
				attempt(() => {
					rmSync(tmpDir, { recursive: true, force: true })
				})
				return Object.freeze({
					release: input.release,
					manifest: versionedManifest,
					diff,
				})
			} catch (error) {
				scratch.close()
				const preserveTmp = isFoundryError(error) && error.context?.['preserveTmpDir'] === true
				if (!preserveTmp) {
					if (existsSync(targetPaths.stress.shards)) {
						for (const shardFile of readdirSync(targetPaths.stress.shards)) {
							if (
								matchesZoneReleaseShardName(shardFile, 'stress', input.release) ||
								(shardFile.startsWith(`.stress-${input.release}-`) && shardFile.endsWith('.tmp'))
							) {
								rmSync(resolve(targetPaths.stress.shards, shardFile), { force: true })
							}
						}
					}
					rmSync(tmpDir, { recursive: true, force: true })
				}
				throw error
			}
		} finally {
			releaseLock()
		}
	}

	async #ingestRecleanedRows(
		sourceCatalog: CatalogStore,
		sourceCatalogDigest: Digest,
		sourceManifest: LakeReleaseManifest,
		sourceSovereignDir: string,
		stageRoot: string,
		input: LakeRecleanInput,
		scratch: RecleanScratchIndexInterface,
		nowIso: string,
		metric: FoundryMetricHandler | undefined,
	): Promise<LakeIngestResult> {
		sourceCatalog.open()
		try {
			const stats = sourceCatalog.stats()
			if (sourceCatalogDigest !== sourceManifest.catalog.digest) {
				if (stats.revoked === 0) {
					throw new FoundryError(
						`Source catalog SHA-256 mismatch for "${input.source}" with zero revocations.`,
						{ code: 'DIGEST' },
					)
				}
				const meta = sourceCatalog.meta()
				const storedShards = sourceCatalog.shards()
				const shardsMatch =
					storedShards.length === sourceManifest.shards.length &&
					sourceManifest.shards.every((declared, idx) => {
						const stored = storedShards[idx]
						return (
							stored !== undefined &&
							stored.id === declared.id &&
							(stored.digest.compressed ?? stored.digest.raw) ===
								(declared.digest.compressed ?? declared.digest.raw)
						)
					})
				if (
					meta?.zone !== 'sovereign' ||
					stats.rows !== sourceManifest.totals.rows ||
					!shardsMatch
				) {
					throw new FoundryError(
						`Revoked source catalog integrity mismatch for "${input.source}".`,
						{ code: 'DIGEST' },
					)
				}
			}
			const revokedSourceCache = new Map<string, string>()
			const revokedIter = sourceCatalog.iterate({ revoked: true })
			while (true) {
				const records = takeIteratorBatch(revokedIter, this.#batch)
				if (records.length === 0) break
				scratch.add(
					records.map((record) => ({
						id: record.id,
						source: record.source,
						proof: record.proof,
						subdomain: record.taxonomy.subdomain,
						content: record.digests.content,
						tables: record.metrics.tables,
						revoked: record.revoked,
					})),
				)
				const revokedRecords = records.filter((record) => record.revoked)
				if (revokedRecords.length > 0) {
					scratch.quarantine(
						revokedRecords.map((record) => {
							const cachedSource = revokedSourceCache.get(record.source)
							const srcName =
								cachedSource ?? sourceCatalog.source(record.source)?.name ?? record.source
							if (cachedSource === undefined) {
								if (revokedSourceCache.size >= 4_096) revokedSourceCache.clear()
								revokedSourceCache.set(record.source, srcName)
							}
							return Object.freeze({
								key: record.key,
								source: srcName,
								format: record.taxonomy.format,
								stage: 'tombstone',
								reason: 'carried_revocation',
								detail: record.id,
								date: nowIso,
							})
						}),
					)
				}
			}

			const rawInputs = iterateReleaseInputs({
				shards: sourceManifest.shards,
				sourceDir: sourceSovereignDir,
				shardReader: this.#shards,
				catalog: sourceCatalog,
				scratch,
				...(this.#reuse
					? {
							prior: resolveRecleanPrior({
								manifest: sourceManifest,
								digest: sourceCatalogDigest,
								signals: this.#signals,
							}),
						}
					: {}),
			})
			return await this.#pipeline.ingest({
				release: input.release,
				root: stageRoot,
				version: sourceManifest.version + 1,
				inputs: rawInputs,
				seal: input.seal,
				...(input.tokenizer === undefined ? {} : { tokenizer: input.tokenizer }),
				...(input.compress === undefined ? {} : { compress: input.compress }),
				...(input.ledgers === undefined ? {} : { ledgers: input.ledgers }),
				...(metric === undefined ? {} : { metric }),
			})
		} finally {
			sourceCatalog.close()
		}
	}
}
