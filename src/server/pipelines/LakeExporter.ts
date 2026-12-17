import type { Digest } from '@orkestrel/infer'
import type {
	LakeExporterInterface,
	LakeExporterOptions,
	LakeExportInput,
	LakeExportResult,
} from '../types.js'
import {
	defaultOption,
	isSafeInteger,
	isString,
	optionFaultToError,
	resolveOptions,
} from '@orkestrel/contract'
import { createSQLiteDatabase } from '@orkestrel/sqlite'
import { checkRowProvenance } from '@orkestrel/train'
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, openSync, renameSync, rmSync, writeSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { FOUNDRY_APPLICATION_IDS, FoundryError } from '@src/core'
import { ShardStore } from '../archives/ShardStore.js'
import { CatalogStore } from '../catalogs/CatalogStore.js'
import { DEFAULT_CATALOG_BATCH, DEFAULT_CATALOG_TIMEOUT } from '../constants.js'
import { createExportScratchIndex } from '../factories.js'
import {
	buildExportProjectionSQL,
	buildLakeFeedRow,
	readReleaseManifestFile,
	readSQLiteNumber,
	readSQLiteString,
	resolveContainedReleasePath,
	resolveSovereignCatalogPath,
	resolveZonePaths,
	scoreExportSample,
} from '../helpers.js'
import { isCatalogBatchSize, isSafeReleaseName, isSealGuardInterface } from '../validators.js'

/**
 * Materializes deterministic, seal-verified curriculum slices from `sovereign-lake.sqlite` into `kiln` JSONL feeds.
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
		if (!isSafeReleaseName(input.release)) {
			throw new FoundryError(`Invalid release identifier "${String(input.release)}".`, {
				code: 'ARGUMENT',
			})
		}
		if (!isString(input.root) || input.root.trim().length === 0) {
			throw new FoundryError('LakeExporter requires a non-empty root directory.', {
				code: 'ARGUMENT',
			})
		}
		if (!isString(input.out) || input.out.trim().length === 0) {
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

		const outPath = resolve(input.out)
		input.seal.guard(outPath)
		const beforeLedgers = input.seal.ledgers(input.ledgers)
		const sealDigest = input.seal.digest

		const paths = resolveZonePaths(input.root, input.release)
		input.seal.guard(paths.sovereignDir)
		const manifest = readReleaseManifestFile(paths.sovereignDir)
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
		const catalogPath = resolveSovereignCatalogPath(paths.sovereignDir)
		const catalog = new CatalogStore({
			zone: 'sovereign',
			path: catalogPath,
			readonly: true,
		})

		const shardRelativePathById = new Map<string, string>()
		const seed = input.seed ?? 0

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
			for (const shard of catalog.shards()) {
				shardRelativePathById.set(shard.id, shard.path)
			}
		} finally {
			catalog.close()
		}

		const outDir = dirname(outPath)
		if (!existsSync(outDir)) mkdirSync(outDir, { recursive: true })
		const scratchDir = resolve(
			outDir,
			`.tmp-export-${String(Date.now())}-${randomUUID().slice(0, 8)}`,
		)
		mkdirSync(scratchDir, { recursive: true })
		const scratch = createExportScratchIndex(resolve(scratchDir, 'export-scratch.sqlite'))
		const statsDb = createSQLiteDatabase({ path: resolve(scratchDir, 'export-stats.sqlite') })
		const tmpOut = `${outPath}.tmp-${randomUUID().slice(0, 8)}`
		const hasher = createHash('sha256')

		try {
			statsDb.connect()
			statsDb.execute(
				'CREATE TABLE export_stats (id INTEGER PRIMARY KEY, rows INTEGER NOT NULL, tokens INTEGER NOT NULL);',
			)
			statsDb.execute('INSERT INTO export_stats (id, rows, tokens) VALUES (1, 0, 0);')
			const stmtBumpStats = statsDb.prepare(
				'UPDATE export_stats SET rows = rows + 1, tokens = tokens + ? WHERE id = 1',
			)
			const stmtReadStats = statsDb.prepare('SELECT rows, tokens FROM export_stats WHERE id = 1')

			const rawDb = createSQLiteDatabase({
				path: catalogPath,
				readonly: true,
				timeout: DEFAULT_CATALOG_TIMEOUT,
			})
			try {
				rawDb.connect()
				const attachedDbs = rawDb.prepare('PRAGMA database_list').all()
				if (attachedDbs.length !== 1) {
					throw new FoundryError('Refusing export catalog with unexpected attached databases.', {
						code: 'CATALOG',
					})
				}
				const appId = readSQLiteNumber(
					rawDb.prepare('PRAGMA application_id').get(),
					'application_id',
				)
				if (appId !== FOUNDRY_APPLICATION_IDS.sovereign) {
					throw new FoundryError(`Export catalog application_id ${appId} mismatch.`, {
						code: 'CATALOG',
					})
				}
				const built = buildExportProjectionSQL(input.query ?? {})
				const batchRows: Array<{
					readonly rank: string
					readonly id: Digest
					readonly shard: string
					readonly tokens: number
					readonly content: Digest
				}> = []
				for (const row of rawDb.prepare(built.sql).iterate(built.params)) {
					const id = readSQLiteString(row, 'id')
					const shard = readSQLiteString(row, 'shard')
					const sample = readSQLiteNumber(row, 'sample_key')
					const tokens = readSQLiteNumber(row, 'token_count')
					const content = readSQLiteString(row, 'content_sha256')
					batchRows.push({
						rank: scoreExportSample(seed, sample, id),
						id,
						shard,
						tokens,
						content,
					})
					if (batchRows.length >= this.#batch) {
						scratch.add(batchRows.splice(0, batchRows.length))
					}
				}
				if (batchRows.length > 0) {
					scratch.add(batchRows.splice(0, batchRows.length))
				}
			} finally {
				rawDb.close()
			}

			const selection = scratch.select(input.budget)
			const exportFd = openSync(tmpOut, 'w')
			try {
				for (const shardId of scratch.shards()) {
					const relPath = shardRelativePathById.get(shardId)
					if (relPath === undefined) {
						throw new FoundryError(`Missing shard locator for "${shardId}".`, { code: 'ARCHIVE' })
					}
					const shardFile = resolveContainedReleasePath(paths.sovereignDir, relPath)
					input.seal.guard(shardFile)
					for await (const row of this.#shards.read(shardFile)) {
						const selected = scratch.get(row.record)
						if (selected === undefined) continue
						if (row.seal !== sealDigest) {
							throw new FoundryError(
								`Shard row "${row.record}" seal digest mismatch during export.`,
								{ code: 'SEAL' },
							)
						}
						if (row.tokens !== selected.tokens) {
							throw new FoundryError(
								`Shard row "${row.record}" token count (${String(row.tokens)}) mismatches catalog (${String(selected.tokens)}).`,
								{ code: 'DIGEST' },
							)
						}
						const actualContent = createHash('sha256').update(row.text, 'utf8').digest('hex')
						if (row.content !== selected.content || actualContent !== selected.content) {
							throw new FoundryError(
								`Content digest verification failed while exporting record "${row.record}".`,
								{ code: 'DIGEST' },
							)
						}
						for (const candidateText of [
							row.text,
							row.source,
							row.key,
							row.generator,
							row.domain,
							row.language,
							row.evidence,
							...(row.attribution === undefined ? [] : [row.attribution]),
						]) {
							const check = input.seal.scan(candidateText)
							if (!check.clean) {
								throw new FoundryError(
									`Sealed exclusion detected while exporting record "${row.record}".`,
									{ code: 'SEAL', context: { match: check.match } },
								)
							}
						}
						const feedRow = buildLakeFeedRow(row)
						checkRowProvenance(feedRow.provenance)
						const line = `${JSON.stringify(feedRow)}\n`
						writeSync(exportFd, line, undefined, 'utf8')
						hasher.update(line, 'utf8')
						stmtBumpStats.execute([row.tokens])
					}
				}

				const statsRow = stmtReadStats.get()
				const exportedRows = readSQLiteNumber(statsRow, 'rows', 0)
				if (exportedRows !== selection.rows) {
					throw new FoundryError(
						`Export row parity failed: selected ${String(selection.rows)}, wrote ${String(exportedRows)}.`,
						{ code: 'ARCHIVE' },
					)
				}
				input.seal.ledgers(input.ledgers, beforeLedgers)
			} finally {
				closeSync(exportFd)
			}

			const finalStats = stmtReadStats.get()
			const finalRows = readSQLiteNumber(finalStats, 'rows', 0)
			const finalTokens = readSQLiteNumber(finalStats, 'tokens', 0)
			renameSync(tmpOut, outPath)
			return Object.freeze({
				out: outPath,
				release: input.release,
				rows: finalRows,
				tokens: finalTokens,
				digest: hasher.digest('hex'),
				seal: sealDigest,
			})
		} catch (error) {
			rmSync(tmpOut, { force: true })
			throw error
		} finally {
			statsDb.close()
			scratch.close()
			rmSync(scratchDir, { recursive: true, force: true })
		}
	}
}
