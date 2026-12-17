import type { Digest } from '@orkestrel/infer'
import type { LakeLicenceProof, LakeSource } from '@src/core'
import type {
	CatalogQuarantine,
	LakeRecleanerInterface,
	LakeRecleanerOptions,
	LakeRecleanInput,
	LakeRecleanResult,
} from '../types.js'
import {
	defaultOption,
	isBoolean,
	isString,
	optionFaultToError,
	resolveOptions,
} from '@orkestrel/contract'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { FoundryError } from '@src/core'
import { ShardStore } from '../archives/ShardStore.js'
import { CatalogStore } from '../catalogs/CatalogStore.js'
import { DEFAULT_CATALOG_BATCH } from '../constants.js'
import {
	buildLakeRecleanDiff,
	computeFileDigestSync,
	createRecleanScratchIndex,
	iterateReleaseInputs,
	readReleaseManifestFile,
	resolveSovereignCatalogPath,
	resolveZonePaths,
	verifyReleaseManifestChecksums,
} from '../helpers.js'
import {
	isCatalogBatchSize,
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
	readonly #shards: ShardStore
	readonly #pipeline: LakePipeline

	/** Creates a versioned re-cleaner producing immutable upgraded target releases. */
	constructor(options?: LakeRecleanerOptions) {
		const resolved = resolveOptions(
			options ?? {},
			{
				batch: defaultOption(isCatalogBatchSize, DEFAULT_CATALOG_BATCH),
				shards: defaultOption(isShardStoreOptions, {}),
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

	/** Re-cleans every surviving record from `input.source` into a version-incremented release. */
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
		const targetPaths = resolveZonePaths(input.root, input.release)
		if (existsSync(targetPaths.sovereignDir)) {
			throw new FoundryError(
				`Target release "${input.release}" already exists at "${targetPaths.sovereignDir}".`,
				{ code: 'PUBLISH' },
			)
		}

		const sourceManifest = readReleaseManifestFile(sourcePaths.sovereignDir)
		verifyReleaseManifestChecksums(sourcePaths.sovereignDir, sourceManifest, {
			allowRevokedCatalog: true,
		})
		const sourceCatalogPath = resolveSovereignCatalogPath(sourcePaths.sovereignDir)

		const tmpDir = resolve(
			targetPaths.stressDir,
			`.tmp-reclean-${input.release}-${String(Date.now())}-${randomUUID().slice(0, 8)}`,
		)
		mkdirSync(tmpDir, { recursive: true })
		const scratch = createRecleanScratchIndex(resolve(tmpDir, 'reclean-scratch.sqlite'))

		const sourceCatalog = new CatalogStore({
			zone: 'sovereign',
			path: sourceCatalogPath,
			readonly: true,
		})
		const sourceById = new Map<Digest, LakeSource>()
		const carriedRevocations: CatalogQuarantine[] = []
		const nowIso = new Date().toISOString()
		const tallies = {
			scanned: 0,
			tokensBefore: 0,
			piiChanges: 0,
		}

		try {
			try {
				sourceCatalog.open()
				if (
					computeFileDigestSync(sourceCatalogPath) !== sourceManifest.catalog.digest &&
					sourceCatalog.stats().revoked === 0
				) {
					throw new FoundryError(
						`Source catalog SHA-256 mismatch for "${input.source}" with zero revocations.`,
						{ code: 'DIGEST' },
					)
				}
				for (const src of sourceCatalog.sources()) {
					sourceById.set(src.id, src)
				}
				const batchBuffer: Array<{
					readonly id: Digest
					readonly source: Digest
					readonly proof: LakeLicenceProof
					readonly subdomain: string
					readonly content: Digest
					readonly tables: number
					readonly revoked: boolean
				}> = []
				for (const doc of sourceCatalog.iterate({ revoked: true })) {
					batchBuffer.push({
						id: doc.id,
						source: doc.source,
						proof: doc.proof,
						subdomain: doc.taxonomy.subdomain,
						content: doc.digests.content,
						tables: doc.metrics.tables,
						revoked: doc.revoked,
					})
					if (doc.revoked) {
						carriedRevocations.push(
							Object.freeze({
								key: doc.key,
								source: sourceById.get(doc.source)?.name ?? doc.source,
								format: doc.taxonomy.format,
								stage: 'tombstone',
								reason: 'carried_revocation',
								detail: doc.id,
								date: nowIso,
							}),
						)
					}
					if (batchBuffer.length >= this.#batch) {
						scratch.add(batchBuffer.splice(0, batchBuffer.length))
					}
				}
				if (batchBuffer.length > 0) {
					scratch.add(batchBuffer.splice(0, batchBuffer.length))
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
					sourceById,
					scratch,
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

			if (carriedRevocations.length > 0) {
				const stressCatalog = new CatalogStore({
					zone: 'stress',
					path: targetPaths.stressCatalogPath,
				})
				try {
					stressCatalog.open()
					stressCatalog.quarantine(carriedRevocations)
					stressCatalog.compact()
				} finally {
					stressCatalog.close()
				}
			}

			const targetCatalog = new CatalogStore({
				zone: 'sovereign',
				path: targetPaths.sovereignCatalogPath,
				readonly: true,
			})
			const compare = { retained: 0, updated: 0, promoted: 0, tableChanges: 0 }
			try {
				targetCatalog.open()
				for (const doc of targetCatalog.iterate({})) {
					const prev = scratch.lookup(doc.id)
					if (prev === undefined || prev.revoked) {
						compare.promoted += 1
					} else {
						scratch.mark(doc.id)
						if (prev.content === doc.digests.content) {
							compare.retained += 1
						} else {
							compare.updated += 1
						}
						if (prev.tables !== doc.metrics.tables) {
							compare.tableChanges += 1
						}
					}
					if (doc.pii.replacements > 0) {
						tallies.piiChanges += doc.pii.replacements
					}
				}
			} finally {
				targetCatalog.close()
			}

			const versionedManifest = Object.freeze({
				...ingestResult.sovereign,
				version: sourceManifest.version + 1,
			})
			const manifestPath = resolve(targetPaths.sovereignDir, 'manifest.json')
			const tmpManifestPath = resolve(
				targetPaths.sovereignDir,
				`.tmp-manifest-${randomUUID().slice(0, 8)}.json`,
			)
			writeFileSync(tmpManifestPath, `${JSON.stringify(versionedManifest, null, 2)}\n`, 'utf8')
			renameSync(tmpManifestPath, manifestPath)

			input.seal.ledgers(input.ledgers, beforeLedgers)
			const diff = buildLakeRecleanDiff({
				scanned: tallies.scanned,
				retained: compare.retained,
				promoted: compare.promoted,
				updated: compare.updated,
				quarantined: ingestResult.counts.quarantined,
				sealDropped: ingestResult.counts.seal,
				duplicateDropped: ingestResult.counts.duplicate,
				revokedDropped: carriedRevocations.length,
				piiChanges: tallies.piiChanges,
				tableChanges: compare.tableChanges,
				tokensBefore: tallies.tokensBefore,
				tokensAfter: versionedManifest.totals.tokens,
			})

			return Object.freeze({
				release: input.release,
				manifest: versionedManifest,
				diff,
			})
		} finally {
			scratch.close()
			rmSync(tmpDir, { recursive: true, force: true })
		}
	}
}
