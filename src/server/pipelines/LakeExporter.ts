import type { LakeDocument } from '@src/core'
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
import { createHash } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, openSync, renameSync, writeSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { FoundryError } from '@src/core'
import { ShardStore } from '../archives/ShardStore.js'
import { CatalogStore } from '../catalogs/CatalogStore.js'
import { DEFAULT_CATALOG_BATCH } from '../constants.js'
import {
	buildLakeFeedRow,
	resolveSovereignCatalogPath,
	resolveZonePaths,
	scoreExportSample,
} from '../helpers.js'
import { isSafeReleaseName, isSealGuardInterface } from '../validators.js'

/**
 * Materializes deterministic, seal-verified curriculum slices from `sovereign-lake.sqlite` into `kiln` JSONL feeds.
 */
export class LakeExporter implements LakeExporterInterface {
	readonly #batch: number
	readonly #shards: ShardStore

	/** Creates a deterministic `LakeExporter` configured with streaming read batch size. */
	constructor(options?: LakeExporterOptions) {
		const resolved = resolveOptions(
			options ?? {},
			{
				batch: defaultOption(
					(value: unknown): value is number =>
						isSafeInteger(value) && value >= 1 && value <= 50_000,
					DEFAULT_CATALOG_BATCH,
				),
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

	/** Exports a deterministic seeded token-budgeted sovereign JSONL slice safe for `kiln`. */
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
		const catalogPath = resolveSovereignCatalogPath(paths.sovereignDir)
		const catalog = new CatalogStore({
			zone: 'sovereign',
			path: catalogPath,
			readonly: true,
		})

		const selected: LakeDocument[] = []
		const shardRelativePathById = new Map<string, string>()
		const seed = input.seed ?? 0

		try {
			catalog.open()
			const stats = catalog.stats()
			if (stats.seal !== sealDigest) {
				throw new FoundryError(
					`Sovereign catalog seal digest mismatch: expected ${sealDigest}, found ${stats.seal}. Re-clean release before exporting.`,
					{ code: 'SEAL' },
				)
			}
			for (const shard of catalog.shards()) {
				shardRelativePathById.set(shard.id, shard.path)
			}

			const candidates: Array<{ readonly rank: string; readonly doc: LakeDocument }> = []
			const filter = { ...(input.query ?? {}), revoked: false }
			for (const doc of catalog.iterate(filter)) {
				if (!doc.eligible || doc.zone !== 'sovereign' || doc.seal.digest !== sealDigest) {
					continue
				}
				candidates.push({
					rank: scoreExportSample(seed, doc.sample, doc.id),
					doc,
				})
			}
			candidates.sort((a, b) => a.rank.localeCompare(b.rank))

			const tally = { tokens: 0 }
			for (const item of candidates) {
				if (tally.tokens >= input.budget && selected.length > 0) break
				selected.push(item.doc)
				tally.tokens += item.doc.tokens.count
				if (selected.length >= this.#batch && tally.tokens >= input.budget) break
			}
		} finally {
			catalog.close()
		}

		const byShard = new Map<string, Map<string, LakeDocument>>()
		for (const doc of selected) {
			const existing = byShard.get(doc.location.shard)
			if (existing !== undefined) {
				existing.set(doc.id, doc)
			} else {
				const bucket = new Map<string, LakeDocument>()
				bucket.set(doc.id, doc)
				byShard.set(doc.location.shard, bucket)
			}
		}

		const outDir = dirname(outPath)
		if (!existsSync(outDir)) mkdirSync(outDir, { recursive: true })
		const tmpOut = `${outPath}.tmp`
		const fd = openSync(tmpOut, 'w')
		const hasher = createHash('sha256')
		const exportedStats = { rows: 0, tokens: 0, closed: false }

		try {
			const shardIds = [...byShard.keys()].sort()
			for (const shardId of shardIds) {
				const wanted = byShard.get(shardId)
				const relPath = shardRelativePathById.get(shardId)
				if (wanted === undefined || relPath === undefined) {
					throw new FoundryError(`Missing shard locator for "${shardId}".`, { code: 'ARCHIVE' })
				}
				const shardFile = resolve(paths.sovereignDir, relPath)
				input.seal.guard(shardFile)
				for await (const row of this.#shards.read(shardFile)) {
					if (!wanted.has(row.record)) continue
					const check = input.seal.scan(row.text)
					if (!check.clean) {
						throw new FoundryError(
							`Sealed exclusion detected while exporting record "${row.record}".`,
							{ code: 'SEAL', context: { match: check.match } },
						)
					}
					const feedRow = buildLakeFeedRow(row)
					const line = `${JSON.stringify(feedRow)}\n`
					writeSync(fd, line, undefined, 'utf8')
					hasher.update(line, 'utf8')
					exportedStats.rows += 1
					exportedStats.tokens += row.tokens
				}
			}
			closeSync(fd)
			exportedStats.closed = true
			renameSync(tmpOut, outPath)
		} catch (error) {
			if (!exportedStats.closed) {
				try {
					closeSync(fd)
				} catch {
					// Ignore close cleanup failure
				}
			}
			throw error
		}

		input.seal.ledgers(input.ledgers, beforeLedgers)
		return Object.freeze({
			out: outPath,
			release: input.release,
			rows: exportedStats.rows,
			tokens: exportedStats.tokens,
			digest: hasher.digest('hex'),
			seal: sealDigest,
		})
	}
}
