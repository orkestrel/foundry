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
import {
	closeSync,
	existsSync,
	mkdirSync,
	openSync,
	realpathSync,
	renameSync,
	rmSync,
} from 'node:fs'
import { basename, dirname, isAbsolute, parse, relative, resolve, sep } from 'node:path'
import { classifyFoundryLicence, FOUNDRY_APPLICATION_IDS, FoundryError } from '@src/core'
import { ShardStore } from '../archives/ShardStore.js'
import { CatalogStore } from '../catalogs/CatalogStore.js'
import { DEFAULT_CATALOG_BATCH, DEFAULT_CATALOG_TIMEOUT } from '../constants.js'
import { createExportScratchIndex } from '../factories.js'
import {
	buildExportProjectionSQL,
	buildLakeFeedRow,
	findNearestExistingAncestor,
	readReleaseManifestFile,
	readSQLiteNumber,
	readSQLiteString,
	resolveContainedReleasePath,
	resolveSovereignCatalogPath,
	resolveSymlinkChain,
	resolveZonePaths,
	scoreExportSample,
	splitLakeFeedRow,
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
		const outPath = this.#guardExportOutputPath(input.root, paths.sovereign.directory, input.out)
		input.seal.guard(outPath)
		const beforeLedgers = input.seal.ledgers(input.ledgers)
		const sealDigest = input.seal.digest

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

		const catalogPath = resolveSovereignCatalogPath(paths.sovereign.directory)
		input.seal.guard(catalogPath)
		const catalog = new CatalogStore({
			zone: 'sovereign',
			path: catalogPath,
			readonly: true,
		})

		const shardRelativePathById = new Map<string, string>()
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
			for (const shard of catalog.shards()) {
				shardRelativePathById.set(shard.id, shard.path)
			}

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
					readonly licence: string
				}> = []
				for (const row of rawDb.prepare(built.sql).iterate(built.params)) {
					const id = readSQLiteString(row, 'id')
					const shard = readSQLiteString(row, 'shard')
					const sample = readSQLiteNumber(row, 'sample_key')
					const tokens = readSQLiteNumber(row, 'token_count')
					const content = readSQLiteString(row, 'content_sha256')
					const licence = readSQLiteString(row, 'licence')
					batchRows.push({
						rank: scoreExportSample(seed, sample, id),
						id,
						shard,
						tokens,
						content,
						licence,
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
					const shardFile = resolveContainedReleasePath(paths.sovereign.directory, relPath)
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
						const catalogRecord = catalog.record(row.record)
						if (catalogRecord === undefined || catalogRecord.revoked || !catalogRecord.eligible) {
							throw new FoundryError(
								`Export record "${row.record}" missing or revoked in sovereign catalog.`,
								{ code: 'CATALOG' },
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
							row.category,
							row.language,
							row.evidence,
							catalogRecord.taxonomy.category,
							...(catalogRecord.taxonomy.subdomain.length === 0
								? []
								: [catalogRecord.taxonomy.subdomain]),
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
						const feedRows =
							input.context === undefined
								? [buildLakeFeedRow(row)]
								: await splitLakeFeedRow(row, input.context, input.tokenizer)
						for (const feedRow of feedRows) {
							checkRowProvenance(feedRow.provenance)
							const line = `${JSON.stringify(feedRow)}\n`
							writeAllSync(exportFd, line)
							hasher.update(line, 'utf8')
						}
						scratch.tally(row.tokens, feedRows.length)
					}
				}

				if (scratch.matched !== selection.rows) {
					throw new FoundryError(
						`Export row parity failed: selected ${String(selection.rows)}, matched ${String(scratch.matched)}.`,
						{ code: 'ARCHIVE' },
					)
				}
				input.seal.ledgers(input.ledgers, beforeLedgers)
			} finally {
				closeSync(exportFd)
			}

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

	#guardExportOutputPath(root: string, releaseDir: string, rawOut: string): string {
		const outPath = resolve(rawOut)
		const sovereignRoot = resolve(root, 'zone2a-sovereign')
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
}
