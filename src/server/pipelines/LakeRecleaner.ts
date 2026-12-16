import type { LakeSource } from '@src/core'
import type {
	LakeRecleanerInterface,
	LakeRecleanerOptions,
	LakeRecleanInput,
	LakeRecleanResult,
} from '../types.js'
import {
	defaultOption,
	isBoolean,
	isSafeInteger,
	isString,
	optionFaultToError,
	resolveOptions,
} from '@orkestrel/contract'
import { FoundryError } from '@src/core'
import { ShardStore } from '../archives/ShardStore.js'
import { CatalogStore } from '../catalogs/CatalogStore.js'
import { DEFAULT_CATALOG_BATCH } from '../constants.js'
import {
	buildLakeRecleanDiff,
	iterateReleaseInputs,
	readReleaseManifestFile,
	resolveSovereignCatalogPath,
	resolveZonePaths,
} from '../helpers.js'
import { isSafeReleaseName, isSealGuardInterface } from '../validators.js'
import { LakePipeline } from './LakePipeline.js'

/**
 * Re-cleans an existing immutable release into `v(N+1)` under upgraded cleaners and current seal index.
 */
export class LakeRecleaner implements LakeRecleanerInterface {
	readonly #batch: number
	readonly #shards: ShardStore
	readonly #pipeline: LakePipeline

	/** Creates a versioned `LakeRecleaner` emitting immutable target sovereign releases. */
	constructor(options?: LakeRecleanerOptions) {
		const resolved = resolveOptions(
			options ?? {},
			{
				batch: defaultOption(
					(value: unknown): value is number =>
						isSafeInteger(value) && value >= 1 && value <= 50_000,
					DEFAULT_CATALOG_BATCH,
				),
				shards: defaultOption(
					(value: unknown): value is NonNullable<LakeRecleanerOptions['shards']> =>
						typeof value === 'object' && value !== null,
					{},
				),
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
		this.#shards = new ShardStore(resolved.shards)
		this.#pipeline = new LakePipeline({ batch: this.#batch, shards: resolved.shards })
	}

	/** Re-cleans every row from `input.source` into an isolated `input.release` directory and catalog. */
	async reclean(input: LakeRecleanInput): Promise<LakeRecleanResult> {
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
		if (!isString(input.root) || input.root.trim().length === 0) {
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
		const sourcePaths = resolveZonePaths(input.root, input.source)
		const sourceManifest = readReleaseManifestFile(sourcePaths.sovereignDir)
		const sourceCatalogPath = resolveSovereignCatalogPath(sourcePaths.sovereignDir)

		const sourceCatalog = new CatalogStore({
			zone: 'sovereign',
			path: sourceCatalogPath,
			readonly: true,
		})
		const sourceByName = new Map<string, LakeSource>()
		const tallies = {
			scanned: 0,
			tokensBefore: 0,
			piiChanges: 0,
			oldTablesBefore: new Map<string, number>(),
			oldDigestById: new Map<string, string>(),
		}

		try {
			sourceCatalog.open()
			for (const src of sourceCatalog.sources()) {
				sourceByName.set(src.name, src)
			}
			for (const doc of sourceCatalog.iterate({ revoked: false })) {
				tallies.oldTablesBefore.set(doc.id, doc.metrics.tables)
				tallies.oldDigestById.set(doc.id, doc.digests.content)
			}
		} finally {
			sourceCatalog.close()
		}

		const ingestResult = await this.#pipeline.ingest({
			release: input.release,
			root: input.root,
			inputs: iterateReleaseInputs({
				shards: sourceManifest.shards,
				sourceDir: sourcePaths.sovereignDir,
				shardReader: this.#shards,
				sourceByName,
				tallies,
			}),
			seal: input.seal,
			...(input.tokenizer === undefined ? {} : { tokenizer: input.tokenizer }),
			...(input.compress === undefined ? {} : { compress: input.compress }),
			...(input.ledgers === undefined ? {} : { ledgers: input.ledgers }),
		})

		if (ingestResult.sovereign === undefined) {
			throw new FoundryError(
				`Reclean of release "${input.source}" produced zero surviving sovereign rows.`,
				{ code: 'ARCHIVE' },
			)
		}

		const targetPaths = resolveZonePaths(input.root, input.release)
		const targetCatalog = new CatalogStore({
			zone: 'sovereign',
			path: targetPaths.sovereignCatalogPath,
			readonly: true,
		})
		const compare = { retained: 0, updated: 0, promoted: 0, tableChanges: 0 }
		try {
			targetCatalog.open()
			for (const doc of targetCatalog.iterate({})) {
				const oldTables = tallies.oldTablesBefore.get(doc.id)
				const oldDigest = tallies.oldDigestById.get(doc.id)
				if (oldDigest === undefined) {
					compare.promoted += 1
				} else if (oldDigest === doc.digests.content) {
					compare.retained += 1
				} else {
					compare.updated += 1
				}
				if (oldTables !== undefined && oldTables !== doc.metrics.tables) {
					compare.tableChanges += 1
				}
				if (doc.pii.replacements > 0) {
					tallies.piiChanges += doc.pii.replacements
				}
			}
		} finally {
			targetCatalog.close()
		}

		input.seal.ledgers(input.ledgers, beforeLedgers)
		const diff = buildLakeRecleanDiff({
			scanned: tallies.scanned,
			retained: compare.retained,
			promoted: compare.promoted,
			updated: compare.updated,
			quarantined: ingestResult.counts.quarantined,
			sealDropped: ingestResult.counts.seal,
			duplicateDropped: ingestResult.counts.duplicate,
			piiChanges: tallies.piiChanges,
			tableChanges: compare.tableChanges,
			tokensBefore: tallies.tokensBefore,
			tokensAfter: ingestResult.sovereign.totals.tokens,
		})

		return Object.freeze({
			release: input.release,
			manifest: ingestResult.sovereign,
			diff,
		})
	}
}
