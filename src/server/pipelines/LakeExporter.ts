import type { Digest } from '@orkestrel/infer'
import type {
	CatalogRecordSummary,
	ExportScratchIndexInterface,
	FoundryStopwatchInterface,
	LakeExporterInterface,
	LakeExporterOptions,
	LakeExportInput,
	LakeExportResult,
} from '../types.js'
import {
	attempt,
	defaultOption,
	isSafeInteger,
	isString,
	optionFaultToError,
	resolveOptions,
} from '@orkestrel/contract'
import { UTF8_ENCODER } from '@orkestrel/infer'
import { createSQLiteDatabase } from '@orkestrel/sqlite'
import { checkRowProvenance } from '@orkestrel/train'
import { createHash, randomUUID } from 'node:crypto'
import {
	closeSync,
	existsSync,
	mkdirSync,
	openSync,
	realpathSync,
	renameSync,
	rmSync,
	statSync,
} from 'node:fs'
import { basename, dirname, isAbsolute, parse, relative, resolve, sep } from 'node:path'
import { classifyFoundryLicence, FOUNDRY_APPLICATION_IDS, FoundryError } from '@src/core'
import { ShardStore } from '../archives/ShardStore.js'
import { CatalogStore } from '../catalogs/CatalogStore.js'
import {
	DEFAULT_CATALOG_BATCH,
	DEFAULT_CATALOG_TIMEOUT,
	FOUNDRY_SCRATCH_CACHE_KB,
} from '../constants.js'
import { createExportScratchIndex, createFoundryStopwatch } from '../factories.js'
import {
	assertLakeWorkspaceStable,
	assertNoSymlinkPath,
	buildExportProjectionSQL,
	buildLakeFeedRow,
	computeCacheCounts,
	findNearestExistingAncestor,
	measureExportTokens,
	readReleaseManifestFile,
	readSQLiteNumber,
	readSQLiteString,
	resolveContainedReleasePath,
	resolveSymlinkChain,
	resolveZonePaths,
	scoreExportSample,
	splitLakeFeedRowSync,
	takeIteratorBatch,
	verifyReleaseManifestChecksums,
	verifyReleaseSumsLedger,
	writeAllSync,
} from '../helpers.js'
import { isCatalogBatchSize, isSafeReleaseName, isSealGuardInterface } from '../validators.js'

/**
 * Materializes deterministic, seal-verified curriculum slices from `sovereign-lake.sqlite` into `kiln` JSONL feeds.
 *
 * @example
 * ```ts
 * import { LakeExporter } from './LakeExporter.js'
 *
 * const exporter = new LakeExporter({ batch: 5000 })
 * ```
 */
export class LakeExporter implements LakeExporterInterface {
	readonly #batch: number
	readonly #shards: ShardStore

	/** Creates a deterministic exporter configured with scratch SQLite streaming batch size. */
	constructor(options?: LakeExporterOptions) {
		const resolved = resolveOptions(
			options ?? {},
			{
				batch: defaultOption(isCatalogBatchSize, DEFAULT_CATALOG_BATCH),
			},
			{
				door: 'LakeExporter',
				refuse: (fault) =>
					new FoundryError(optionFaultToError(fault).message, {
						code: 'ARGUMENT',
						context: { key: fault.key, reason: fault.reason },
					}),
			},
		)
		this.#batch = resolved.batch
		this.#shards = new ShardStore()
	}

	/** Exports a deterministic seeded token-budgeted sovereign JSONL slice safe for training. */
	async export(input: LakeExportInput): Promise<LakeExportResult> {
		const metric = input.metric
		if (metric === undefined) return this.#exportFeed(input, undefined)
		const stopwatch = createFoundryStopwatch({ metric })
		stopwatch.start('export')
		try {
			const result = await this.#exportFeed(input, stopwatch)
			const size = attempt(() => statSync(result.out).size)
			stopwatch.tally('export', {
				rows: result.rows,
				...(size.success ? { bytes: size.value } : {}),
			})
			return result
		} finally {
			stopwatch.stop()
		}
	}

	async #exportFeed(
		input: LakeExportInput,
		stopwatch: FoundryStopwatchInterface | undefined,
	): Promise<LakeExportResult> {
		if (!isSafeReleaseName(input.release)) {
			throw new FoundryError(`Invalid release identifier "${String(input.release)}".`, {
				code: 'ARGUMENT',
			})
		}
		if (!isString(input.root) || input.root.trim().length === 0 || /\p{Cc}/u.test(input.root)) {
			throw new FoundryError('LakeExporter requires a non-empty root directory.', {
				code: 'ARGUMENT',
			})
		}
		if (!isString(input.out) || input.out.trim().length === 0 || /\p{Cc}/u.test(input.out)) {
			throw new FoundryError('LakeExporter requires a non-empty output path.', {
				code: 'ARGUMENT',
			})
		}
		if (!isSealGuardInterface(input.seal)) {
			throw new FoundryError('LakeExporter requires a valid SealGuardInterface.', {
				code: 'SEAL',
			})
		}
		if (!isSafeInteger(input.budget) || input.budget <= 0) {
			throw new FoundryError('LakeExporter budget must be a positive integer token budget.', {
				code: 'ARGUMENT',
			})
		}
		if (input.seed !== undefined && (!isSafeInteger(input.seed) || input.seed < 0)) {
			throw new FoundryError('LakeExporter seed must be a non-negative safe integer.', {
				code: 'ARGUMENT',
			})
		}
		if (input.context !== undefined && (!isSafeInteger(input.context) || input.context < 64)) {
			throw new FoundryError('Export context token limit must be a safe integer >= 64.', {
				code: 'PUBLISH',
			})
		}
		if (input.tokenizer !== undefined && typeof input.tokenizer !== 'function') {
			throw new FoundryError('LakeExporter tokenizer option must be a function.', {
				code: 'ARGUMENT',
			})
		}

		const paths = resolveZonePaths(input.root, input.release)
		assertLakeWorkspaceStable(input.root, 'export')
		const outPath = this.#guardExportOutputPath(input.root, paths.sovereign.directory, input.out)
		input.seal.guard(outPath)
		const beforeLedgers = input.seal.ledgers(input.ledgers)
		const sealDigest = input.seal.digest

		assertNoSymlinkPath(paths.sovereign.directory, resolve(input.root))
		input.seal.guard(paths.sovereign.directory)
		const manifest = readReleaseManifestFile(paths.sovereign.directory)
		if (manifest.release !== input.release || manifest.zone !== 'sovereign' || !manifest.eligible) {
			throw new FoundryError(
				'Release manifest metadata mismatches expected export release or sovereign eligibility.',
				{ code: 'PUBLISH' },
			)
		}
		if (manifest.seal !== sealDigest) {
			throw new FoundryError(
				`Release manifest seal digest mismatch: expected ${sealDigest}, found ${manifest.seal}. Re-clean release before exporting.`,
				{ code: 'SEAL' },
			)
		}
		verifyReleaseManifestChecksums(paths.sovereign.directory, manifest)
		const sumsFile = resolveContainedReleasePath(paths.sovereign.directory, manifest.sums)
		if (!existsSync(sumsFile)) {
			throw new FoundryError(`Missing release checksum ledger "${sumsFile}".`, { code: 'PUBLISH' })
		}
		input.seal.guard(sumsFile)
		const attributionFile = resolveContainedReleasePath(
			paths.sovereign.directory,
			manifest.attribution,
		)
		if (!existsSync(attributionFile)) {
			throw new FoundryError(`Missing release attribution file "${attributionFile}".`, {
				code: 'PUBLISH',
			})
		}
		input.seal.guard(attributionFile)
		verifyReleaseSumsLedger(paths.sovereign.directory, manifest)

		const catalogPath = resolveContainedReleasePath(
			paths.sovereign.directory,
			manifest.catalog.path,
		)
		input.seal.guard(catalogPath)
		const catalog = new CatalogStore({
			zone: 'sovereign',
			path: catalogPath,
			readonly: true,
		})

		const seed = input.seed ?? 0

		const outDir = dirname(outPath)
		if (!existsSync(outDir)) mkdirSync(outDir, { recursive: true })
		const scratchDir = resolve(
			outDir,
			`.tmp-export-${String(Date.now())}-${randomUUID().slice(0, 8)}`,
		)
		mkdirSync(scratchDir, { recursive: true })
		const scratch = createExportScratchIndex(resolve(scratchDir, 'export-scratch.sqlite'))
		const tmpOut = `${outPath}.tmp-${randomUUID().slice(0, 8)}`
		const hasher = createHash('sha256')

		try {
			catalog.open()
			const stats = catalog.stats()
			if (stats.zone !== 'sovereign') {
				throw new FoundryError(`Refusing export from non-sovereign zone "${stats.zone}".`, {
					code: 'CATALOG',
				})
			}
			if (stats.seal !== sealDigest) {
				throw new FoundryError(
					`Sovereign catalog seal digest mismatch: expected ${sealDigest}, found ${stats.seal}. Re-clean release before exporting.`,
					{ code: 'SEAL' },
				)
			}
			if (stats.revoked !== 0) {
				throw new FoundryError(
					`Refusing export from catalog containing ${String(stats.revoked)} revoked records.`,
					{ code: 'SEAL' },
				)
			}
			if (stats.rows !== manifest.totals.rows || stats.tokens !== manifest.totals.tokens) {
				throw new FoundryError(
					`Catalog totals (rows=${String(stats.rows)}, tokens=${String(stats.tokens)}) mismatch manifest totals.`,
					{ code: 'PUBLISH' },
				)
			}
			const shardRelativePathById = new Map<string, string>(
				catalog.shards().map((shard) => [shard.id, shard.path] as const),
			)

			const rawDB = createSQLiteDatabase({
				path: catalogPath,
				readonly: true,
				timeout: DEFAULT_CATALOG_TIMEOUT,
			})
			try {
				rawDB.connect()
				const attachedDBs = rawDB.prepare('PRAGMA database_list').all()
				if (attachedDBs.length !== 1) {
					throw new FoundryError('Refusing export catalog with unexpected attached databases.', {
						code: 'CATALOG',
					})
				}
				const appId = readSQLiteNumber(
					rawDB.prepare('PRAGMA application_id').get(),
					'application_id',
				)
				if (appId !== FOUNDRY_APPLICATION_IDS.sovereign) {
					throw new FoundryError(`Export catalog application_id ${appId} mismatch.`, {
						code: 'CATALOG',
					})
				}
				const quarantineCount = readSQLiteNumber(
					rawDB.prepare('SELECT COUNT(*) AS cnt FROM quarantine_events').get(),
					'cnt',
				)
				const tombstoneCount = readSQLiteNumber(
					rawDB.prepare('SELECT COUNT(*) AS cnt FROM tombstones').get(),
					'cnt',
				)
				const sourceCount = readSQLiteNumber(
					rawDB.prepare('SELECT COUNT(*) AS cnt FROM sources').get(),
					'cnt',
				)
				const invalidSourceCount = readSQLiteNumber(
					rawDB.prepare('SELECT COUNT(*) AS cnt FROM sources WHERE verified != 1').get(),
					'cnt',
				)
				if (
					quarantineCount !== 0 ||
					tombstoneCount !== 0 ||
					sourceCount === 0 ||
					invalidSourceCount !== 0
				) {
					throw new FoundryError(
						`Refusing export from catalog failing quarantine (${String(quarantineCount)}), tombstone (${String(tombstoneCount)}), or source verification checks.`,
						{ code: 'SEAL' },
					)
				}
				const built = buildExportProjectionSQL(input.query ?? {})
				if (input.tokenizer !== undefined) {
					await this.#populateTokenizedScratch({
						rawDB,
						sql: built.sql,
						params: built.params,
						seed,
						scratchDir,
						scratch,
						shardRelativePathById,
						releaseDir: paths.sovereign.directory,
						seal: input.seal,
						tokenizer: input.tokenizer,
						...(input.context === undefined ? {} : { context: input.context }),
					})
				} else {
					const rowIter = rawDB.prepare(built.sql).iterate(built.params)
					while (true) {
						const rows = takeIteratorBatch(rowIter, this.#batch)
						if (rows.length === 0) break
						scratch.add(
							rows.map((row) => {
								const id = readSQLiteString(row, 'id')
								return {
									rank: scoreExportSample(seed, readSQLiteNumber(row, 'sample_key'), id),
									id,
									shard: readSQLiteString(row, 'shard'),
									tokens: readSQLiteNumber(row, 'token_count'),
									content: readSQLiteString(row, 'content_sha256'),
									licence: readSQLiteString(row, 'licence'),
								}
							}),
						)
					}
				}
			} finally {
				rawDB.close()
			}

			const selection = scratch.select(input.budget)
			const exportFd = openSync(tmpOut, 'w')
			const outBuf = Buffer.allocUnsafe(256 * 1024)
			const outState = { pos: 0 }
			const cleanMetaSeal = new Set<string>()
			// An export that selects no row still reports the zero lookups it measured.
			stopwatch?.tally('export', { cache: { hits: 0, misses: 0 } })
			try {
				for (const shardId of scratch.shards()) {
					const relPath = shardRelativePathById.get(shardId)
					if (relPath === undefined) {
						throw new FoundryError(`Missing shard locator for "${shardId}".`, { code: 'ARCHIVE' })
					}
					const shardFile = resolveContainedReleasePath(paths.sovereign.directory, relPath)
					input.seal.guard(shardFile)
					const selectedSummaries = new Map<string, CatalogRecordSummary>()
					for (const summary of catalog.scan(shardId)) {
						if (scratch.get(summary.id) !== undefined) {
							selectedSummaries.set(summary.id, summary)
						}
					}
					for await (const row of this.#shards.read(shardFile)) {
						const selected = scratch.get(row.record)
						if (selected === undefined) continue
						if (row.seal !== sealDigest) {
							throw new FoundryError(
								`Shard row "${row.record}" seal digest mismatch during export.`,
								{ code: 'SEAL' },
							)
						}
						const catalogRecord = selectedSummaries.get(row.record)
						if (catalogRecord === undefined || catalogRecord.revoked || !catalogRecord.eligible) {
							throw new FoundryError(
								`Export record "${row.record}" missing or revoked in sovereign catalog.`,
								{ code: 'CATALOG' },
							)
						}
						if (
							row.tokens !== catalogRecord.tokens ||
							(input.tokenizer === undefined && row.tokens !== selected.tokens)
						) {
							throw new FoundryError(
								`Shard row "${row.record}" token count (${String(row.tokens)}) mismatches catalog (${String(catalogRecord.tokens)}).`,
								{ code: 'DIGEST' },
							)
						}
						if (row.licence !== selected.licence) {
							throw new FoundryError(
								`Shard row "${row.record}" licence "${row.licence}" mismatches catalog "${selected.licence}".`,
								{ code: 'SEAL' },
							)
						}
						const licenceClass = classifyFoundryLicence({
							identifier: row.licence,
							evidence: row.evidence,
							verified: true,
							...(row.attribution === undefined ? {} : { attribution: row.attribution }),
						})
						if (licenceClass.zone !== 'sovereign') {
							throw new FoundryError(
								`Refusing non-sovereign licence "${row.licence}" while exporting record "${row.record}".`,
								{ code: 'SEAL' },
							)
						}
						const actualContent = createHash('sha256').update(row.text, 'utf8').digest('hex')
						if (row.content !== selected.content || actualContent !== selected.content) {
							throw new FoundryError(
								`Content digest verification failed while exporting record "${row.record}".`,
								{ code: 'DIGEST' },
							)
						}
						for (const contentText of [row.text, row.key]) {
							const check = input.seal.scan(contentText)
							if (!check.clean) {
								throw new FoundryError(
									`Sealed exclusion detected while exporting record "${row.record}".`,
									{ code: 'SEAL', context: { match: check.match } },
								)
							}
						}
						const lookups: boolean[] | undefined = stopwatch === undefined ? undefined : []
						try {
							for (const candidateText of [
								row.source,
								row.generator,
								row.domain,
								row.category,
								row.language,
								row.evidence,
								catalogRecord.category,
								...(catalogRecord.subdomain.length === 0 ? [] : [catalogRecord.subdomain]),
								...(row.attribution === undefined ? [] : [row.attribution]),
							]) {
								const cacheable = candidateText.length <= 256
								const skipped = cacheable && cleanMetaSeal.has(candidateText)
								lookups?.push(skipped)
								if (skipped) continue
								const check = input.seal.scan(candidateText)
								if (!check.clean) {
									throw new FoundryError(
										`Sealed exclusion detected while exporting record "${row.record}".`,
										{ code: 'SEAL', context: { match: check.match } },
									)
								}
								if (cacheable) {
									if (cleanMetaSeal.size >= 8_192) cleanMetaSeal.clear()
									cleanMetaSeal.add(candidateText)
								}
							}
						} finally {
							if (lookups !== undefined) {
								stopwatch?.tally('export', { cache: computeCacheCounts(lookups) })
							}
						}
						const feedRows =
							input.context === undefined
								? [buildLakeFeedRow(row)]
								: splitLakeFeedRowSync(row, input.context, input.tokenizer)
						if (input.tokenizer !== undefined) {
							const exactTokens = feedRows.reduce(
								(sum, piece) => sum + Math.max(1, measureExportTokens(piece.text, input.tokenizer)),
								0,
							)
							if (exactTokens !== selected.tokens) {
								throw new FoundryError(
									`Export record "${row.record}" tokenized length (${String(exactTokens)}) changed between budget selection and stream write.`,
									{ code: 'DIGEST' },
								)
							}
						}
						for (const feedRow of feedRows) {
							checkRowProvenance(feedRow.provenance)
							const lineBytes = UTF8_ENCODER.encode(`${JSON.stringify(feedRow)}\n`)
							hasher.update(lineBytes)
							if (lineBytes.byteLength >= outBuf.byteLength) {
								if (outState.pos > 0) {
									writeAllSync(exportFd, outBuf.subarray(0, outState.pos))
									outState.pos = 0
								}
								writeAllSync(exportFd, lineBytes)
							} else if (outState.pos + lineBytes.byteLength > outBuf.byteLength) {
								writeAllSync(exportFd, outBuf.subarray(0, outState.pos))
								outState.pos = 0
								outBuf.set(lineBytes, 0)
								outState.pos = lineBytes.byteLength
							} else {
								outBuf.set(lineBytes, outState.pos)
								outState.pos += lineBytes.byteLength
							}
						}
						scratch.tally(selected.tokens, feedRows.length)
					}
					selectedSummaries.clear()
				}
				if (outState.pos > 0) {
					writeAllSync(exportFd, outBuf.subarray(0, outState.pos))
					outState.pos = 0
				}

				if (scratch.matched !== selection.rows) {
					throw new FoundryError(
						`Export row parity failed: selected ${String(selection.rows)}, matched ${String(scratch.matched)}.`,
						{ code: 'ARCHIVE' },
					)
				}
				input.seal.ledgers(input.ledgers, beforeLedgers)
				if (input.seal.digest !== sealDigest) {
					throw new FoundryError(
						`Seal vault digest changed during export: expected ${sealDigest}, found ${input.seal.digest}.`,
						{ code: 'SEAL' },
					)
				}
			} finally {
				closeSync(exportFd)
			}

			assertLakeWorkspaceStable(input.root, 'export')
			const finalWritten = scratch.written
			renameSync(tmpOut, outPath)
			return Object.freeze({
				out: outPath,
				release: input.release,
				rows: finalWritten.rows,
				tokens: finalWritten.tokens,
				digest: hasher.digest('hex'),
				seal: sealDigest,
			})
		} catch (error) {
			rmSync(tmpOut, { force: true })
			throw error
		} finally {
			catalog.close()
			scratch.close()
			rmSync(scratchDir, { recursive: true, force: true })
		}
	}

	async #populateTokenizedScratch(params: {
		readonly rawDB: ReturnType<typeof createSQLiteDatabase>
		readonly sql: string
		readonly params: ReadonlyArray<string | number | bigint | Uint8Array | null>
		readonly seed: number
		readonly scratchDir: string
		readonly scratch: ExportScratchIndexInterface
		readonly shardRelativePathById: ReadonlyMap<string, string>
		readonly releaseDir: string
		readonly seal: LakeExportInput['seal']
		readonly tokenizer: NonNullable<LakeExportInput['tokenizer']>
		readonly context?: number
	}): Promise<void> {
		const tokenDBPath = resolve(params.scratchDir, 'tokenized-candidates.sqlite')
		const tokenDB = createSQLiteDatabase({ path: tokenDBPath })
		tokenDB.connect()
		try {
			tokenDB.execute(`
				PRAGMA journal_mode = WAL;
				PRAGMA synchronous = OFF;
				PRAGMA temp_store = MEMORY;
				PRAGMA locking_mode = EXCLUSIVE;
				PRAGMA cache_size = ${String(FOUNDRY_SCRATCH_CACHE_KB)};
				PRAGMA mmap_size = 0;
				CREATE TABLE raw_candidates (
					id TEXT PRIMARY KEY,
					rank TEXT NOT NULL,
					shard TEXT NOT NULL,
					content_sha256 TEXT NOT NULL,
					licence TEXT NOT NULL,
					exact_tokens INTEGER
				) WITHOUT ROWID, STRICT;
				CREATE INDEX idx_raw_candidates_shard ON raw_candidates (shard, id);
			`)
			const stmtInsert = tokenDB.prepare(
				'INSERT INTO raw_candidates (id, rank, shard, content_sha256, licence, exact_tokens) VALUES (?, ?, ?, ?, ?, NULL)',
			)
			const stmtHas = tokenDB.prepare('SELECT 1 AS hit FROM raw_candidates WHERE id = ?')
			const stmtUpdate = tokenDB.prepare('UPDATE raw_candidates SET exact_tokens = ? WHERE id = ?')
			const rowIter = params.rawDB.prepare(params.sql).iterate(params.params)
			while (true) {
				const rows = takeIteratorBatch(rowIter, this.#batch)
				if (rows.length === 0) break
				const items = rows.map((row) => {
					const id = readSQLiteString(row, 'id')
					return {
						id,
						rank: scoreExportSample(params.seed, readSQLiteNumber(row, 'sample_key'), id),
						shard: readSQLiteString(row, 'shard'),
						content: readSQLiteString(row, 'content_sha256'),
						licence: readSQLiteString(row, 'licence'),
					}
				})
				tokenDB.transact(() => {
					for (const item of items) {
						stmtInsert.execute([item.id, item.rank, item.shard, item.content, item.licence])
					}
				})
			}

			const shardIds = tokenDB
				.prepare('SELECT DISTINCT shard FROM raw_candidates ORDER BY shard ASC')
				.all()
				.map((row) => readSQLiteString(row, 'shard'))
			for (const shardId of shardIds) {
				const relPath = params.shardRelativePathById.get(shardId)
				if (relPath === undefined) {
					throw new FoundryError(`Missing shard locator for "${shardId}".`, { code: 'ARCHIVE' })
				}
				const shardFile = resolveContainedReleasePath(params.releaseDir, relPath)
				params.seal.guard(shardFile)
				const shardIter = this.#shards.read(shardFile)
				try {
					while (true) {
						const shardRows = await this.#takeNextAsyncExportBatch(shardIter, this.#batch)
						if (shardRows.length === 0) break
						const updateItems: Array<{ readonly id: Digest; readonly tokens: number }> = []
						for (const row of shardRows) {
							if (stmtHas.get([row.record]) === undefined) continue
							const feedRows =
								params.context === undefined
									? [buildLakeFeedRow(row)]
									: splitLakeFeedRowSync(row, params.context, params.tokenizer)
							const exactTokens = feedRows.reduce(
								(sum, piece) =>
									sum + Math.max(1, measureExportTokens(piece.text, params.tokenizer)),
								0,
							)
							updateItems.push({ id: row.record, tokens: exactTokens })
						}
						if (updateItems.length > 0) {
							tokenDB.transact(() => {
								for (const item of updateItems) {
									stmtUpdate.execute([item.tokens, item.id])
								}
							})
						}
					}
				} finally {
					await shardIter.return(undefined)
				}
			}

			const missingRow = tokenDB
				.prepare('SELECT id FROM raw_candidates WHERE exact_tokens IS NULL LIMIT 1')
				.get()
			if (missingRow !== undefined) {
				throw new FoundryError(
					`Export candidate "${readSQLiteString(missingRow, 'id')}" missing from release shards.`,
					{ code: 'ARCHIVE' },
				)
			}

			const forwardIter = tokenDB
				.prepare(
					'SELECT rank, id, shard, exact_tokens, content_sha256, licence FROM raw_candidates',
				)
				.iterate()
			while (true) {
				const rows = takeIteratorBatch(forwardIter, this.#batch)
				if (rows.length === 0) break
				params.scratch.add(
					rows.map((row) => ({
						rank: readSQLiteString(row, 'rank'),
						id: readSQLiteString(row, 'id'),
						shard: readSQLiteString(row, 'shard'),
						tokens: readSQLiteNumber(row, 'exact_tokens'),
						content: readSQLiteString(row, 'content_sha256'),
						licence: readSQLiteString(row, 'licence'),
					})),
				)
			}
		} finally {
			tokenDB.close()
			rmSync(tokenDBPath, { force: true })
			rmSync(`${tokenDBPath}-wal`, { force: true })
			rmSync(`${tokenDBPath}-shm`, { force: true })
		}
	}

	#guardExportOutputPath(root: string, releaseDir: string, rawOut: string): string {
		const outPath = resolve(rawOut)
		const sovereignRoot = resolve(root, 'sovereign-lake')
		const realSovereignRoot = existsSync(sovereignRoot)
			? realpathSync(sovereignRoot)
			: sovereignRoot
		const resolvedRelease = resolve(releaseDir)
		const realReleaseDir = existsSync(resolvedRelease)
			? realpathSync(resolvedRelease)
			: resolvedRelease
		const ancestor = findNearestExistingAncestor(outPath, parse(outPath).root)
		const chain = resolveSymlinkChain(ancestor)
		const realOut = this.#resolvePhysicalOutputPath(outPath, ancestor, chain)

		const candidates = [outPath, realOut, ...chain.visited]
		const protectedDirs = [sovereignRoot, realSovereignRoot, resolvedRelease, realReleaseDir]
		for (const protectedDir of protectedDirs) {
			for (const candidate of candidates) {
				const rel = relative(protectedDir, candidate)
				const inside =
					rel === '' ||
					(rel !== '..' &&
						!rel.startsWith(`..${sep}`) &&
						!rel.startsWith('../') &&
						!isAbsolute(rel))
				if (inside) {
					throw new FoundryError(
						`Refused export output path "${rawOut}" inside immutable sovereign zone.`,
						{ code: 'PUBLISH', context: { out: rawOut, release: basename(releaseDir) } },
					)
				}
			}
		}
		assertNoSymlinkPath(outPath)
		return outPath
	}

	#resolvePhysicalOutputPath(
		outPath: string,
		ancestor: string,
		chain: ReturnType<typeof resolveSymlinkChain>,
	): string {
		if (!chain.dangling) {
			return resolve(realpathSync(chain.terminal), relative(ancestor, outPath))
		}
		const terminalAncestor = findNearestExistingAncestor(
			dirname(chain.terminal),
			parse(chain.terminal).root,
		)
		const realBase = existsSync(terminalAncestor)
			? realpathSync(terminalAncestor)
			: terminalAncestor
		return resolve(
			realBase,
			relative(terminalAncestor, chain.terminal),
			relative(ancestor, outPath),
		)
	}

	async #takeNextAsyncExportBatch<T>(
		iterator: AsyncIterator<T>,
		limit: number,
	): Promise<readonly T[]> {
		const batch: T[] = []
		while (batch.length < limit) {
			const step = await iterator.next()
			if (step.done) break
			batch.push(step.value)
		}
		return batch
	}
}
