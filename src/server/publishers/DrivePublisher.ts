import type { Digest } from '@orkestrel/infer'
import type { SQLiteDatabaseInterface } from '@orkestrel/sqlite'
import type { FoundryErrorCode, LakeReleaseManifest, LakeShard } from '@src/core'
import type { Worker } from 'node:worker_threads'
import type {
	DriveClientInterface,
	DrivePublisherInterface,
	DrivePublisherOptions,
	DrivePublishInput,
	DrivePublishResult,
	PublishSeenIndexInterface,
	SealGuardInterface,
} from '../types.js'
import {
	attempt,
	isArray,
	isBoolean,
	isRecord,
	isSafeInteger,
	isString,
	lazyOption,
	optionFaultToError,
	resolveOptions,
	settle,
} from '@orkestrel/contract'
import { createCSVWriter } from '@orkestrel/csv'
import { createSQLiteDatabase } from '@orkestrel/sqlite'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { availableParallelism, tmpdir } from 'node:os'
import { basename, resolve } from 'node:path'
import { Worker as NodeWorker } from 'node:worker_threads'
import {
	classifyFoundryLicence,
	FOUNDRY_APPLICATION_IDS,
	FOUNDRY_ERROR_CODES,
	FOUNDRY_HYGIENE_VERSION,
	FOUNDRY_PII_VERSION,
	FOUNDRY_SOVEREIGN_LICENCES,
	FoundryError,
	isFoundryError,
	isLakeReleaseManifest,
	isSafeRelativeManifestPath,
	parseFoundryValue,
	scrubFoundryPII,
} from '@src/core'
import { CatalogStore } from '../catalogs/CatalogStore.js'
import {
	DEFAULT_CATALOG_TIMEOUT,
	DEFAULT_DRIVE_RELEASE_PREFIX,
	DEFAULT_PUBLISH_WORKER_SOURCE,
	FOUNDRY_CATALOG_CACHE_KB,
} from '../constants.js'
import { createPublishSeenIndex } from '../factories.js'
import {
	assertLakeWorkspaceStable,
	assertNoSymlinkPath,
	computeFileDigestSync,
	computePipelineWorkers,
	readSQLiteNumber,
	readSQLiteString,
	resolveContainedReleasePath,
	resolveWorkerServerModuleURL,
	resolveZonePaths,
	rowToLakeSource,
	streamSealScanFile,
	verifyPublishShard,
	verifyReleaseManifestChecksums,
	verifyReleaseSumsLedger,
	wrapPublishGateError,
} from '../helpers.js'
import {
	isDriveClientInterface,
	isPipelineWorkerCount,
	isSafeReleaseName,
	isSealGuardInterface,
} from '../validators.js'
import { GDriveClient } from './GDriveClient.js'

/**
 * Enforces the 4-gate zero-leak chokepoint before uploading immutable sovereign releases to Google Drive.
 */
export class DrivePublisher implements DrivePublisherInterface {
	readonly #client: DriveClientInterface
	readonly #workers: number

	/** Creates a release publisher backed by a lazy `GDriveClient` or injected transport and optional Gate 3/4 workers. */
	constructor(options?: DrivePublisherOptions) {
		const resolved = resolveOptions(
			options ?? {},
			{
				client: lazyOption(isDriveClientInterface, () => new GDriveClient()),
				workers: lazyOption(isPipelineWorkerCount, () =>
					computePipelineWorkers(availableParallelism()),
				),
			},
			{
				door: 'DrivePublisher',
				refuse: (fault) =>
					new FoundryError(optionFaultToError(fault).message, {
						code: 'ARGUMENT',
						context: { key: fault.key, reason: fault.reason },
					}),
			},
		)
		this.#client = resolved.client
		this.#workers = resolved.workers
	}

	/** Validates all 4 zero-leak gates and publishes or dry-runs an immutable sovereign release. */
	async publish(input: DrivePublishInput): Promise<DrivePublishResult> {
		if (!isSafeReleaseName(input.release)) {
			throw new FoundryError(`Invalid release identifier "${String(input.release)}".`, {
				code: 'ARGUMENT',
				context: { gate: 'argument' },
			})
		}
		if (!isString(input.root) || input.root.trim().length === 0 || /\p{Cc}/u.test(input.root)) {
			throw new FoundryError('DrivePublisher requires a non-empty root directory.', {
				code: 'ARGUMENT',
				context: { gate: 'argument' },
			})
		}
		if (!isSealGuardInterface(input.seal)) {
			throw new FoundryError('DrivePublisher requires a valid SealGuardInterface.', {
				code: 'SEAL',
				context: { gate: 'seal' },
			})
		}
		if (input.dry !== undefined && !isBoolean(input.dry)) {
			throw new FoundryError('DrivePublisher dry option must be boolean.', {
				code: 'ARGUMENT',
				context: { gate: 'argument' },
			})
		}
		if (input.resume !== undefined && !isBoolean(input.resume)) {
			throw new FoundryError('DrivePublisher resume option must be boolean.', {
				code: 'ARGUMENT',
				context: { gate: 'argument' },
			})
		}
		if (input.prefix !== undefined && !isString(input.prefix)) {
			throw new FoundryError('DrivePublisher prefix option must be a string.', {
				code: 'ARGUMENT',
				context: { gate: 'argument' },
			})
		}
		const normalizedPrefix = (input.prefix ?? DEFAULT_DRIVE_RELEASE_PREFIX).replace(/\/+$/u, '')
		if (
			!isSafeRelativeManifestPath(normalizedPrefix) ||
			normalizedPrefix
				.split('/')
				.some(
					(segment) =>
						segment.startsWith('-') || segment.trim() !== segment || segment.includes(':'),
				)
		) {
			throw new FoundryError(
				`Invalid Drive release prefix "${String(input.prefix)}": must be a safe relative path without control characters, colons, or leading-hyphen segments.`,
				{ code: 'ARGUMENT', context: { gate: 'argument' } },
			)
		}

		// Gate 1: Seal snapshot freshness, look-ledger bounds and anti-rollback, and path prohibition
		const beforeLedgers = this.#executeGate('seal', 'SEAL', () => input.seal.ledgers(input.ledgers))
		const snap = this.#executeGate('seal', 'SEAL', () => input.seal.snapshot())
		const sealDigest = snap.digest
		const paths = resolveZonePaths(input.root, input.release)
		const releaseDir = paths.sovereign.directory
		assertNoSymlinkPath(releaseDir, resolve(input.root))
		this.#executeGate('seal', 'SEAL', () => {
			input.seal.guard(releaseDir)
		})

		// Gate 2: Manifest, sovereign zone, licence allowlist, SHA256SUMS, and catalog consistency
		assertLakeWorkspaceStable(input.root, 'publish')
		const manifestOutcome = attempt(() => this.#readManifestAtomic(releaseDir, input.seal))
		if (!manifestOutcome.success) {
			if (isFoundryError(manifestOutcome.error)) {
				const reason = manifestOutcome.error.context?.['reason']
				const gate =
					reason === 'zone'
						? 'argument'
						: reason === 'missing' || reason === 'malformed'
							? 'digest'
							: 'seal'
				throw new FoundryError(manifestOutcome.error.message, {
					code: manifestOutcome.error.code,
					context: { ...manifestOutcome.error.context, gate },
					cause: manifestOutcome.error,
				})
			}
			throw wrapPublishGateError('digest', 'PUBLISH', manifestOutcome.error)
		}
		const {
			manifest,
			manifestFile,
			manifestText,
			digest: expectedManifestDigest,
			bytes: manifestBytes,
		} = manifestOutcome.value
		if (manifest.release !== input.release) {
			throw new FoundryError(
				`Manifest release "${manifest.release}" does not match requested "${input.release}".`,
				{ code: 'PUBLISH', context: { gate: 'argument' } },
			)
		}
		if (manifest.zone !== 'sovereign' || !manifest.eligible) {
			throw new FoundryError(
				`Refusing non-sovereign release "${input.release}" (zone=${manifest.zone}).`,
				{ code: 'SEAL', context: { gate: 'argument' } },
			)
		}
		if (manifest.seal !== sealDigest) {
			throw new FoundryError(
				`Stale seal digest on release "${input.release}": expected ${sealDigest}, found ${manifest.seal}.`,
				{ code: 'SEAL', context: { gate: 'seal' } },
			)
		}
		if (
			manifest.versions.pii !== FOUNDRY_PII_VERSION ||
			manifest.versions.hygiene !== FOUNDRY_HYGIENE_VERSION
		) {
			throw new FoundryError(
				`Stale cleaner versions on release "${input.release}" (manifest pii=${manifest.versions.pii}, hygiene=${manifest.versions.hygiene}; expected pii=${FOUNDRY_PII_VERSION}, hygiene=${FOUNDRY_HYGIENE_VERSION}). Re-clean release before publishing.`,
				{ code: 'PUBLISH', context: { gate: 'provenance' } },
			)
		}
		if (manifest.shards.length === 0 || manifest.totals.rows <= 0) {
			throw new FoundryError(`Refusing empty sovereign release "${input.release}".`, {
				code: 'PUBLISH',
				context: { gate: 'argument' },
			})
		}
		this.#executeGate('digest', 'DIGEST', () => {
			verifyReleaseManifestChecksums(releaseDir, manifest)
		})

		const sumsFile = this.#executeGate('seal', 'PUBLISH', () =>
			resolveContainedReleasePath(releaseDir, manifest.sums),
		)
		const attributionFile = this.#executeGate('seal', 'PUBLISH', () =>
			resolveContainedReleasePath(releaseDir, manifest.attribution),
		)
		const catalogPath = this.#executeGate('seal', 'PUBLISH', () =>
			resolveContainedReleasePath(releaseDir, manifest.catalog.path),
		)

		const sumsLedger = this.#executeGate('digest', 'DIGEST', () =>
			verifyReleaseSumsLedger(releaseDir, manifest),
		)
		const localSumsContent = sumsLedger.content
		const actualSumsDigest = this.#executeGate('digest', 'DIGEST', () =>
			createHash('sha256').update(localSumsContent, 'utf8').digest('hex'),
		)
		const actualAttrDigest = sumsLedger.attribution

		this.#executeGate('seal', 'SEAL', () => {
			input.seal.guard(catalogPath)
		})
		const sovereignSet = new Set<string>(FOUNDRY_SOVEREIGN_LICENCES)
		const catalog = new CatalogStore({
			zone: 'sovereign',
			path: catalogPath,
			readonly: true,
		})
		const publishScratch = this.#openPublishScratch()
		const publishSeen = publishScratch.index

		const shardUploads: Array<{
			readonly localPath: string
			readonly name: string
			readonly bytes: number
			readonly digest: string
		}> = []

		try {
			this.#executeGate('digest', 'CATALOG', () => {
				catalog.open()
			})
			const stats = this.#executeGate('digest', 'CATALOG', () => catalog.stats())
			if (stats.zone !== 'sovereign') {
				throw new FoundryError(`Refusing catalog zone "${stats.zone}" for upload.`, {
					code: 'CATALOG',
					context: { gate: 'argument' },
				})
			}
			if (stats.seal !== sealDigest) {
				throw new FoundryError(
					`Catalog seal digest mismatch: expected ${sealDigest}, got ${stats.seal}.`,
					{ code: 'SEAL', context: { gate: 'seal' } },
				)
			}
			const catalogMeta = this.#executeGate('digest', 'CATALOG', () => catalog.meta())
			if (
				catalogMeta === undefined ||
				catalogMeta.versions.pii !== FOUNDRY_PII_VERSION ||
				catalogMeta.versions.hygiene !== FOUNDRY_HYGIENE_VERSION ||
				catalogMeta.versions.signals !== manifest.versions.signals ||
				catalogMeta.signals !== manifest.signals
			) {
				const found =
					catalogMeta === undefined
						? 'no catalog metadata row'
						: `catalog pii=${catalogMeta.versions.pii}, hygiene=${catalogMeta.versions.hygiene}, versions.signals=${catalogMeta.versions.signals}, signals=${catalogMeta.signals}`
				throw new FoundryError(
					`Stale catalog cleaner versions or signal mode on release "${input.release}" (${found}; expected pii=${FOUNDRY_PII_VERSION}, hygiene=${FOUNDRY_HYGIENE_VERSION}, versions.signals=${manifest.versions.signals ?? 'absent'}, signals=${manifest.signals ?? 'absent'}). Re-clean release before publishing.`,
					{ code: 'PUBLISH', context: { gate: 'provenance' } },
				)
			}
			if (stats.revoked !== 0) {
				throw new FoundryError(
					`Refusing release containing ${String(stats.revoked)} revoked records.`,
					{ code: 'SEAL', context: { gate: 'provenance' } },
				)
			}
			if (stats.rows !== manifest.totals.rows || stats.tokens !== manifest.totals.tokens) {
				throw new FoundryError(
					`Catalog totals (rows=${String(stats.rows)}, tokens=${String(stats.tokens)}) mismatch manifest totals.`,
					{ code: 'PUBLISH', context: { gate: 'digest' } },
				)
			}
			for (const stat of stats.licences) {
				if (!sovereignSet.has(stat.licence)) {
					throw new FoundryError(
						`Disallowed non-sovereign licence "${stat.licence}" inside sovereign catalog.`,
						{ code: 'SEAL', context: { gate: 'provenance' } },
					)
				}
			}

			const rawCheckDB = createSQLiteDatabase({
				path: catalogPath,
				readonly: true,
				timeout: DEFAULT_CATALOG_TIMEOUT,
			})
			try {
				this.#executeGate('digest', 'CATALOG', () => {
					rawCheckDB.connect()
					rawCheckDB.execute(`PRAGMA cache_size = ${String(FOUNDRY_CATALOG_CACHE_KB)};`)
					if (rawCheckDB.prepare('PRAGMA database_list').all().length !== 1) {
						throw new FoundryError(`Refused attached databases on catalog "${catalogPath}".`, {
							code: 'CATALOG',
							context: { gate: 'seal' },
						})
					}
					const appId = readSQLiteNumber(
						rawCheckDB.prepare('PRAGMA application_id').get(),
						'application_id',
					)
					if (appId !== FOUNDRY_APPLICATION_IDS.sovereign) {
						throw new FoundryError(`Unexpected catalog application_id ${appId}.`, {
							code: 'CATALOG',
							context: { gate: 'seal' },
						})
					}
					const countsRow = rawCheckDB
						.prepare(
							'SELECT (SELECT COUNT(*) FROM quarantine_events) AS quarantine_count, (SELECT COUNT(*) FROM tombstones) AS tombstone_count, (SELECT COUNT(*) FROM sources) AS source_count, (SELECT COUNT(*) FROM sources WHERE verified != 1) AS invalid_source_count',
						)
						.get()
					const quarantineCount = readSQLiteNumber(countsRow, 'quarantine_count')
					if (quarantineCount !== 0) {
						throw new FoundryError(
							`Refusing sovereign release catalog carrying ${String(quarantineCount)} quarantine events.`,
							{ code: 'SEAL', context: { gate: 'provenance' } },
						)
					}
					const tombstoneCount = readSQLiteNumber(countsRow, 'tombstone_count')
					const sourceCount = readSQLiteNumber(countsRow, 'source_count')
					const invalidSourceCount = readSQLiteNumber(countsRow, 'invalid_source_count')
					if (tombstoneCount !== 0 || sourceCount === 0 || invalidSourceCount !== 0) {
						throw new FoundryError(
							`Refusing sovereign release catalog failing tombstone (${String(tombstoneCount)}) or source verification (${String(sourceCount)} total, ${String(invalidSourceCount)} unverified) checks.`,
							{ code: 'SEAL', context: { gate: 'provenance' } },
						)
					}
					for (const tcRow of rawCheckDB
						.prepare('SELECT DISTINCT tokenizer FROM record_token_counts')
						.iterate()) {
						const tokenizerId = readSQLiteString(tcRow, 'tokenizer')
						const tcScan = input.seal.scan(tokenizerId)
						if (!tcScan.clean) {
							throw new FoundryError(
								'Sealed exclusion matched inside catalog record_token_counts tokenizer.',
								{ code: 'SEAL', context: { gate: 'provenance', match: tcScan.match } },
							)
						}
						if (scrubFoundryPII(tokenizerId, { modality: 'tabular' }).replacements > 0) {
							throw new FoundryError(
								'Unscrubbed PII detected inside catalog record_token_counts tokenizer.',
								{ code: 'SEAL', context: { gate: 'provenance' } },
							)
						}
					}
					const trainableCount = readSQLiteNumber(
						rawCheckDB.prepare('SELECT COUNT(*) AS cnt FROM trainable').get(),
						'cnt',
					)
					if (trainableCount !== manifest.totals.rows) {
						throw new FoundryError(
							`Trainable view count (${String(trainableCount)}) mismatches manifest rows (${String(manifest.totals.rows)}).`,
							{ code: 'SEAL', context: { gate: 'provenance' } },
						)
					}
				})

				// Gate 3: Full metadata scan, provenance check, and 1:1 shard-to-catalog seal verification
				const manifestScan = this.#executeGate('seal', 'SEAL', () => input.seal.scan(manifestText))
				if (!manifestScan.clean) {
					throw new FoundryError(
						`Sealed exclusion matched in release artifact "${basename(manifestFile)}".`,
						{ code: 'SEAL', context: { gate: 'provenance', match: manifestScan.match } },
					)
				}
				if (scrubFoundryPII(manifestText, { modality: 'tabular' }).replacements > 0) {
					throw new FoundryError(
						`Unscrubbed PII detected in release artifact "${basename(manifestFile)}".`,
						{ code: 'SEAL', context: { gate: 'provenance' } },
					)
				}
				if (!existsSync(sumsFile)) {
					throw new FoundryError(`Missing release metadata artifact "${sumsFile}".`, {
						code: 'PUBLISH',
						context: { gate: 'digest' },
					})
				}
				this.#executeGate('seal', 'SEAL', () => {
					input.seal.guard(sumsFile)
				})
				const sumsScan = this.#executeGate('seal', 'SEAL', () => input.seal.scan(localSumsContent))
				if (!sumsScan.clean) {
					throw new FoundryError(
						`Sealed exclusion matched in release artifact "${basename(sumsFile)}".`,
						{ code: 'SEAL', context: { gate: 'provenance', match: sumsScan.match } },
					)
				}
				this.#executeGate('seal', 'SEAL', () => {
					input.seal.guard(attributionFile)
				})
				this.#executeGate('provenance', 'SEAL', () => {
					streamSealScanFile(attributionFile, input.seal)
				})
				this.#verifyCatalogSourcesAndAttribution(rawCheckDB, input.seal, actualAttrDigest)
			} finally {
				rawCheckDB.close()
			}

			const verifiedShards =
				this.#workers > 1 && manifest.shards.length > 1 && existsSync(input.seal.database)
					? await this.#verifyShardsParallel({
							shards: manifest.shards,
							releaseDir,
							catalogPath,
							seal: input.seal,
							sealDigest,
							publishSeen,
						})
					: await this.#verifyShardsSequential({
							shards: manifest.shards,
							releaseDir,
							catalog,
							sovereignSet,
							seal: input.seal,
							sealDigest,
							publishSeen,
						})
			for (const entry of verifiedShards) {
				shardUploads.push(entry)
			}

			const declaredShardRows = manifest.shards.reduce((sum, s) => sum + s.rows, 0)
			const declaredRawBytes = manifest.shards.reduce((sum, s) => sum + s.bytes.raw, 0)
			const declaredCompressedBytes = manifest.shards.reduce(
				(sum, s) => sum + s.bytes.compressed,
				0,
			)
			if (
				declaredShardRows !== manifest.totals.rows ||
				declaredRawBytes !== manifest.totals.raw ||
				declaredCompressedBytes !== manifest.totals.compressed
			) {
				throw new FoundryError('Manifest row/byte totals mismatch summed shard sizes.', {
					code: 'PUBLISH',
					context: { gate: 'digest' },
				})
			}
			if (publishSeen.rows !== stats.rows || publishSeen.tokens !== stats.tokens) {
				throw new FoundryError(
					`Shard row parity failed: scanned ${String(publishSeen.rows)} (${String(publishSeen.tokens)} tokens), catalog expects ${String(stats.rows)} (${String(stats.tokens)} tokens).`,
					{ code: 'PUBLISH', context: { gate: 'digest' } },
				)
			}
		} finally {
			catalog.close()
			publishScratch.dispose()
		}

		const catalogName = basename(catalogPath)
		const catalogBytes = statSync(catalogPath).size
		const sumsName = basename(sumsFile)
		const sumsBytes = statSync(sumsFile).size
		const attributionName = basename(attributionFile)
		const attributionBytes = statSync(attributionFile).size

		const totalFiles = shardUploads.length + 4
		const totalBytes =
			shardUploads.reduce((acc, entry) => acc + entry.bytes, 0) +
			catalogBytes +
			sumsBytes +
			attributionBytes +
			manifestBytes

		if (input.dry === true) {
			this.#executeGate('seal', 'SEAL', () =>
				this.#assertSealUnchanged(input.seal, input.ledgers, beforeLedgers, sealDigest),
			)
			return Object.freeze({
				release: input.release,
				dry: true,
				files: totalFiles,
				bytes: totalBytes,
				seal: sealDigest,
			})
		}

		// Gate 4: Refuse non-empty destination (or resume incomplete without manifest.json), upload -> verify -> manifest.json LAST
		const remoteReleasePath = `${normalizedPrefix}/${input.release}`
		const releaseFolderId = await this.#executeAsyncGate('publish', 'PUBLISH', () =>
			this.#client.mkdir(remoteReleasePath),
		)
		const shardsFolderId = await this.#executeAsyncGate('publish', 'PUBLISH', () =>
			this.#client.mkdir(`${remoteReleasePath}/shards`),
		)
		const catalogFolderId = await this.#executeAsyncGate('publish', 'PUBLISH', () =>
			this.#client.mkdir(`${remoteReleasePath}/catalog`),
		)

		const [existingRoot, existingShards, existingCatalog] = await this.#executeAsyncGate(
			'publish',
			'PUBLISH',
			() =>
				Promise.all([
					this.#client.list(releaseFolderId),
					this.#client.list(shardsFolderId),
					this.#client.list(catalogFolderId),
				]),
		)
		const existingRootEntryByName = new Map(existingRoot.map((entry) => [entry.name, entry]))
		const existingRootMap = new Map(existingRoot.map((entry) => [entry.name, entry.bytes]))
		const existingShardMap = new Map(existingShards.map((entry) => [entry.name, entry.bytes]))
		const existingCatalogMap = new Map(existingCatalog.map((entry) => [entry.name, entry.bytes]))
		const hasAnyExisting =
			existingRoot.length > 0 || existingShards.length > 0 || existingCatalog.length > 0

		const gate4Concurrency = Math.min(this.#workers, 2)
		if (hasAnyExisting) {
			if (input.resume !== true || existingRootMap.has('manifest.json')) {
				throw new FoundryError(
					`Refusing overwrite of non-empty remote release folder "${remoteReleasePath}".`,
					{ code: 'PUBLISH', context: { gate: 'publish' } },
				)
			}
			// Phase 1: Metadata validation from already-fetched remote listings.
			const expectedShardInfo = new Map(shardUploads.map((item) => [item.name, item] as const))
			for (const entry of existingShards) {
				const expectedShard = expectedShardInfo.get(entry.name)
				if (expectedShard === undefined || expectedShard.bytes !== entry.bytes) {
					throw new FoundryError(
						`Resume aborted: existing remote shard "${entry.name}" size (${String(entry.bytes)}) mismatches local artifact.`,
						{ code: 'PUBLISH', context: { gate: 'publish' } },
					)
				}
			}
			for (const entry of existingCatalog) {
				if (entry.name !== catalogName || entry.bytes !== catalogBytes) {
					throw new FoundryError(
						`Resume aborted: existing remote catalog "${entry.name}" mismatches local artifact.`,
						{ code: 'PUBLISH', context: { gate: 'publish' } },
					)
				}
			}
			const expectedRootBytes = new Map<string, number>([
				[sumsName, sumsBytes],
				[attributionName, attributionBytes],
			])
			for (const entry of existingRoot) {
				if (expectedRootBytes.get(entry.name) !== entry.bytes) {
					throw new FoundryError(
						`Resume aborted: existing remote artifact "${entry.name}" mismatches local byte size.`,
						{ code: 'PUBLISH', context: { gate: 'publish' } },
					)
				}
			}
			// Phase 2: Remote SHA256SUMS ledger verification before any per-file digest lookups.
			const existingSums = existingRootEntryByName.get(sumsName)
			if (existingSums === undefined || existingSums.bytes !== sumsBytes) {
				throw new FoundryError(
					'Resume aborted: remote SHA256SUMS ledger is missing or mismatches local byte size.',
					{ code: 'PUBLISH', context: { gate: 'publish' } },
				)
			}
			const remoteSumsContent = await this.#executeAsyncGate('publish', 'PUBLISH', () =>
				this.#client.read(existingSums.id, existingSums.bytes),
			)
			if (remoteSumsContent !== localSumsContent) {
				throw new FoundryError(
					'Resume aborted: remote SHA256SUMS digests mismatch local release artifacts.',
					{ code: 'PUBLISH', context: { gate: 'publish' } },
				)
			}
			// Phase 3: Cryptographic digest parity for existing remote shards, catalog, and attribution.
			await this.#runBounded(existingShards, gate4Concurrency, async (entry) => {
				const expectedShard = expectedShardInfo.get(entry.name)
				if (expectedShard === undefined) {
					throw new FoundryError(
						`Resume aborted: existing remote shard "${entry.name}" is unexpected.`,
						{ code: 'PUBLISH', context: { gate: 'publish' } },
					)
				}
				const remoteShardDigest = await this.#executeAsyncGate('publish', 'PUBLISH', () =>
					this.#client.digest(entry.id, entry.bytes),
				)
				if (remoteShardDigest !== expectedShard.digest) {
					throw new FoundryError(
						`Resume aborted: existing remote shard "${entry.name}" SHA-256 digest mismatches local artifact.`,
						{ code: 'PUBLISH', context: { gate: 'digest' } },
					)
				}
			})
			for (const entry of existingCatalog) {
				const remoteCatalogDigest = await this.#executeAsyncGate('publish', 'PUBLISH', () =>
					this.#client.digest(entry.id, entry.bytes),
				)
				if (remoteCatalogDigest !== manifest.catalog.digest) {
					throw new FoundryError(
						`Resume aborted: existing remote catalog "${entry.name}" SHA-256 digest mismatches local artifact.`,
						{ code: 'PUBLISH', context: { gate: 'digest' } },
					)
				}
			}
			const existingAttr = existingRootEntryByName.get(attributionName)
			if (existingAttr !== undefined) {
				const remoteAttrDigest = await this.#executeAsyncGate('publish', 'PUBLISH', () =>
					this.#client.digest(existingAttr.id, existingAttr.bytes),
				)
				if (remoteAttrDigest !== actualAttrDigest) {
					throw new FoundryError(
						'Resume aborted: remote attribution.csv SHA-256 digest mismatches local release artifacts.',
						{ code: 'PUBLISH', context: { gate: 'digest' } },
					)
				}
			}
		}

		if (existingRootMap.get(sumsName) !== sumsBytes) {
			this.#assertLocalArtifactDigest(sumsFile, actualSumsDigest, sumsName)
			await this.#executeAsyncGate('publish', 'PUBLISH', () =>
				this.#client.upload(sumsFile, releaseFolderId, sumsName),
			)
		}
		const pendingShardUploads = shardUploads.filter(
			(shardItem) => existingShardMap.get(shardItem.name) !== shardItem.bytes,
		)
		await this.#runBounded(pendingShardUploads, gate4Concurrency, async (shardItem) => {
			this.#assertLocalArtifactDigest(shardItem.localPath, shardItem.digest, shardItem.name)
			await this.#executeAsyncGate('publish', 'PUBLISH', () =>
				this.#client.upload(shardItem.localPath, shardsFolderId, shardItem.name),
			)
		})
		if (existingCatalogMap.get(catalogName) !== catalogBytes) {
			this.#assertLocalArtifactDigest(catalogPath, manifest.catalog.digest, catalogName)
			await this.#executeAsyncGate('publish', 'PUBLISH', () =>
				this.#client.upload(catalogPath, catalogFolderId, catalogName),
			)
		}
		if (existingRootMap.get(attributionName) !== attributionBytes) {
			this.#assertLocalArtifactDigest(attributionFile, actualAttrDigest, attributionName)
			await this.#executeAsyncGate('publish', 'PUBLISH', () =>
				this.#client.upload(attributionFile, releaseFolderId, attributionName),
			)
		}

		const [preManifestRoot, remoteShardFiles, remoteCatalogFiles] = await this.#executeAsyncGate(
			'publish',
			'PUBLISH',
			() =>
				Promise.all([
					this.#client.list(releaseFolderId),
					this.#client.list(shardsFolderId),
					this.#client.list(catalogFolderId),
				]),
		)
		const preRootByName = new Map(preManifestRoot.map((entry) => [entry.name, entry]))
		const remoteShardByName = new Map(remoteShardFiles.map((entry) => [entry.name, entry]))
		const preCatalogEntry = remoteCatalogFiles.find((entry) => entry.name === catalogName)
		if (remoteShardFiles.length !== shardUploads.length || remoteCatalogFiles.length !== 1) {
			throw new FoundryError('Remote shard or catalog file count parity check failed.', {
				code: 'PUBLISH',
				context: { gate: 'publish' },
			})
		}
		await this.#runBounded(shardUploads, gate4Concurrency, async (shardItem) => {
			const remoteEntry = remoteShardByName.get(shardItem.name)
			if (remoteEntry?.bytes !== shardItem.bytes) {
				throw new FoundryError(`Remote verification failed for shard "${shardItem.name}".`, {
					code: 'PUBLISH',
					context: { gate: 'publish' },
				})
			}
			const remoteShardDigest = await this.#executeAsyncGate('publish', 'PUBLISH', () =>
				this.#client.digest(remoteEntry.id, shardItem.bytes),
			)
			if (remoteShardDigest !== shardItem.digest) {
				throw new FoundryError(
					`Remote SHA-256 digest verification failed for shard "${shardItem.name}".`,
					{ code: 'PUBLISH', context: { gate: 'publish' } },
				)
			}
		})
		if (preCatalogEntry?.bytes !== catalogBytes) {
			throw new FoundryError(`Remote verification failed for catalog "${catalogName}".`, {
				code: 'PUBLISH',
				context: { gate: 'publish' },
			})
		}
		const remoteCatalogDigest = await this.#executeAsyncGate('publish', 'PUBLISH', () =>
			this.#client.digest(preCatalogEntry.id, catalogBytes),
		)
		if (remoteCatalogDigest !== manifest.catalog.digest) {
			throw new FoundryError(
				`Remote SHA-256 digest verification failed for catalog "${catalogName}".`,
				{ code: 'PUBLISH', context: { gate: 'publish' } },
			)
		}
		const preSumsEntry = preRootByName.get(sumsName)
		const preAttrEntry = preRootByName.get(attributionName)
		if (
			preManifestRoot.length !== 2 ||
			preSumsEntry?.bytes !== sumsBytes ||
			preAttrEntry?.bytes !== attributionBytes
		) {
			throw new FoundryError('Remote verification failed prior to manifest commit.', {
				code: 'PUBLISH',
				context: { gate: 'publish' },
			})
		}
		const preRemoteAttrDigest = await this.#executeAsyncGate('publish', 'PUBLISH', () =>
			this.#client.digest(preAttrEntry.id, attributionBytes),
		)
		if (preRemoteAttrDigest !== actualAttrDigest) {
			throw new FoundryError(
				'Remote attribution.csv SHA-256 digest verification failed prior to manifest commit.',
				{ code: 'PUBLISH', context: { gate: 'publish' } },
			)
		}
		const preRemoteSumsContent = await this.#executeAsyncGate('publish', 'PUBLISH', () =>
			this.#client.read(preSumsEntry.id, sumsBytes),
		)
		if (preRemoteSumsContent !== localSumsContent) {
			throw new FoundryError(
				'Remote SHA256SUMS digest verification failed prior to manifest commit.',
				{ code: 'PUBLISH', context: { gate: 'publish' } },
			)
		}

		this.#executeGate('seal', 'SEAL', () =>
			this.#assertSealUnchanged(input.seal, input.ledgers, beforeLedgers, sealDigest),
		)
		assertLakeWorkspaceStable(input.root, 'publish')
		this.#assertLocalArtifactDigest(manifestFile, expectedManifestDigest, 'manifest.json')

		await this.#executeAsyncGate('publish', 'PUBLISH', () =>
			this.#client.upload(manifestFile, releaseFolderId, 'manifest.json'),
		)
		const finalRootFiles = await this.#executeAsyncGate('publish', 'PUBLISH', () =>
			this.#client.list(releaseFolderId),
		)
		const finalRootMap = new Map(finalRootFiles.map((entry) => [entry.name, entry]))
		const manifestRemoteEntry = finalRootMap.get('manifest.json')
		if (
			finalRootFiles.length !== 3 ||
			finalRootMap.get(sumsName)?.bytes !== sumsBytes ||
			finalRootMap.get(attributionName)?.bytes !== attributionBytes ||
			manifestRemoteEntry?.bytes !== manifestBytes
		) {
			throw new FoundryError('Remote verification failed for committed release root artifacts.', {
				code: 'PUBLISH',
				context: { gate: 'publish' },
			})
		}
		const remoteManifestDigest = await this.#executeAsyncGate('publish', 'PUBLISH', () =>
			this.#client.digest(manifestRemoteEntry.id, manifestBytes),
		)
		if (remoteManifestDigest !== expectedManifestDigest) {
			throw new FoundryError('Remote SHA-256 digest verification failed for manifest.json.', {
				code: 'PUBLISH',
				context: { gate: 'publish' },
			})
		}

		this.#executeGate('seal', 'SEAL', () =>
			this.#assertSealUnchanged(input.seal, input.ledgers, beforeLedgers, sealDigest),
		)
		return Object.freeze({
			release: input.release,
			dry: false,
			folder: releaseFolderId,
			files: totalFiles,
			bytes: totalBytes,
			seal: sealDigest,
			matched: true,
		})
	}

	#readManifestAtomic(
		releaseDir: string,
		seal: SealGuardInterface,
	): {
		readonly manifest: LakeReleaseManifest
		readonly manifestFile: string
		readonly manifestText: string
		readonly digest: Digest
		readonly bytes: number
	} {
		const manifestFile = resolveContainedReleasePath(releaseDir, 'manifest.json')
		seal.guard(manifestFile)
		if (!existsSync(manifestFile)) {
			throw new FoundryError(`Missing manifest.json in "${releaseDir}".`, {
				code: 'PUBLISH',
				context: { reason: 'missing' },
			})
		}
		const rawBuf = readFileSync(manifestFile)
		const digest = createHash('sha256').update(rawBuf).digest('hex')
		const manifestText = rawBuf.toString('utf8')
		const parsed = parseFoundryValue(manifestText, isRecord)
		if (isRecord(parsed)) {
			if (isString(parsed['sums'])) resolveContainedReleasePath(releaseDir, parsed['sums'])
			if (isString(parsed['attribution'])) {
				resolveContainedReleasePath(releaseDir, parsed['attribution'])
			}
			if (isRecord(parsed['catalog']) && isString(parsed['catalog']['path'])) {
				resolveContainedReleasePath(releaseDir, parsed['catalog']['path'])
			}
			if (isArray(parsed['shards'])) {
				for (const entry of parsed['shards']) {
					if (isRecord(entry) && isString(entry['path'])) {
						resolveContainedReleasePath(releaseDir, entry['path'])
					}
				}
			}
		}
		if (!isLakeReleaseManifest(parsed)) {
			throw new FoundryError(`Invalid manifest.json payload in "${releaseDir}".`, {
				code: 'PUBLISH',
				context: { reason: 'malformed' },
			})
		}
		resolveContainedReleasePath(releaseDir, parsed.catalog.path)
		resolveContainedReleasePath(releaseDir, parsed.sums)
		resolveContainedReleasePath(releaseDir, parsed.attribution)
		for (const shard of parsed.shards) {
			if (shard.zone !== 'sovereign') {
				throw new FoundryError(
					`Manifest contains forbidden shard zone "${shard.zone}" on "${shard.id}".`,
					{ code: 'PUBLISH', context: { reason: 'zone', zone: shard.zone } },
				)
			}
			resolveContainedReleasePath(releaseDir, shard.path)
		}
		return { manifest: parsed, manifestFile, manifestText, digest, bytes: rawBuf.byteLength }
	}

	#assertSealUnchanged(
		seal: SealGuardInterface,
		ledgers: readonly string[] | undefined,
		beforeLedgers: Readonly<Record<string, string | undefined>>,
		expectedDigest: Digest,
	): void {
		seal.ledgers(ledgers, beforeLedgers)
		if (seal.digest !== expectedDigest) {
			throw new FoundryError(
				`Seal vault digest changed during publish: expected ${expectedDigest}, found ${seal.digest}.`,
				{ code: 'SEAL', context: { gate: 'seal' } },
			)
		}
	}

	#assertLocalArtifactDigest(filePath: string, expectedDigest: Digest, label: string): void {
		const actualDigest = this.#executeGate('digest', 'DIGEST', () =>
			computeFileDigestSync(filePath),
		)
		if (actualDigest !== expectedDigest) {
			throw new FoundryError(
				`Local ${label} changed between Gate 2 validation and Gate 4 upload.`,
				{ code: 'DIGEST', context: { gate: 'digest' } },
			)
		}
	}

	#verifyCatalogSourcesAndAttribution(
		rawCheckDB: SQLiteDatabaseInterface,
		seal: SealGuardInterface,
		actualAttrDigest: Digest,
	): void {
		const writer = createCSVWriter({
			columns: [
				'source',
				'locator',
				'publisher',
				'licence',
				'evidence',
				'attribution',
				'compilation',
			],
		})
		const attrHash = createHash('sha256')
		const hasSources =
			this.#executeGate('digest', 'CATALOG', () =>
				rawCheckDB.prepare('SELECT 1 AS present FROM sources LIMIT 1').get(),
			) !== undefined
		for (const rawRow of rawCheckDB
			.prepare('SELECT * FROM sources ORDER BY name ASC, id ASC')
			.iterate()) {
			const src = rowToLakeSource(rawRow)
			const sourceLicenceClass = classifyFoundryLicence({
				identifier: src.licence,
				evidence: src.evidence,
				...(src.attribution === undefined ? {} : { attribution: src.attribution }),
				verified: src.verified,
			})
			if (sourceLicenceClass.zone !== 'sovereign') {
				throw new FoundryError(
					`Catalog source "${src.id}" failed sovereign licence verification (${sourceLicenceClass.reason ?? sourceLicenceClass.zone}).`,
					{ code: 'SEAL', context: { gate: 'provenance' } },
				)
			}
			for (const val of [
				src.name,
				src.locator,
				src.publisher,
				src.evidence,
				...(src.attribution === undefined ? [] : [src.attribution]),
				...(src.compilation === undefined ? [] : [src.compilation]),
			]) {
				const scan = this.#executeGate('seal', 'SEAL', () => seal.scan(val))
				if (!scan.clean) {
					throw new FoundryError(`Sealed exclusion matched inside catalog source "${src.id}".`, {
						code: 'SEAL',
						context: { gate: 'provenance', match: scan.match },
					})
				}
			}
			if (
				scrubFoundryPII(src.name).replacements > 0 ||
				scrubFoundryPII(src.publisher).replacements > 0 ||
				scrubFoundryPII(src.locator, { modality: 'tabular' }).replacements > 0 ||
				scrubFoundryPII(src.evidence, { modality: 'tabular' }).replacements > 0 ||
				(src.attribution !== undefined && scrubFoundryPII(src.attribution).replacements > 0) ||
				(src.compilation !== undefined && scrubFoundryPII(src.compilation).replacements > 0)
			) {
				throw new FoundryError(`Unscrubbed PII detected in catalog source "${src.id}".`, {
					code: 'SEAL',
					context: { gate: 'provenance' },
				})
			}
			const chunk = writer.write([
				{
					source: src.name,
					locator: src.locator,
					publisher: src.publisher,
					licence: src.licence,
					evidence: src.evidence,
					attribution: src.attribution ?? '',
					compilation: src.compilation ?? '',
				},
			])
			if (chunk.length > 0) attrHash.update(chunk, 'utf8')
		}
		if (!hasSources) {
			attrHash.update(
				'source,locator,publisher,licence,evidence,attribution,compilation\r\n',
				'utf8',
			)
		}
		const expectedAttrCSVDigest = attrHash.digest('hex')
		if (expectedAttrCSVDigest !== actualAttrDigest) {
			throw new FoundryError('attribution.csv does not match catalog sources table.', {
				code: 'PUBLISH',
				context: { gate: 'digest' },
			})
		}
	}

	#openPublishScratch(): {
		readonly index: PublishSeenIndexInterface
		readonly dispose: () => void
	} {
		const scratchDir = mkdtempSync(resolve(tmpdir(), 'foundry-publish-'))
		try {
			const index = createPublishSeenIndex(resolve(scratchDir, 'seen.sqlite'))
			return Object.freeze({
				index,
				dispose() {
					attempt(() => {
						index.close()
					})
					attempt(() => {
						rmSync(scratchDir, { recursive: true, force: true })
					})
				},
			})
		} catch (error) {
			attempt(() => {
				rmSync(scratchDir, { recursive: true, force: true })
			})
			throw error
		}
	}

	async #verifyShardsSequential(input: {
		readonly shards: readonly LakeShard[]
		readonly releaseDir: string
		readonly catalog: CatalogStore
		readonly sovereignSet: ReadonlySet<string>
		readonly seal: SealGuardInterface
		readonly sealDigest: Digest
		readonly publishSeen: PublishSeenIndexInterface
	}): Promise<
		ReadonlyArray<{
			readonly localPath: string
			readonly name: string
			readonly bytes: number
			readonly digest: string
		}>
	> {
		const sourceNameCache = new Map<string, string | undefined>()
		const cleanMetaSeal = new Set<string>()
		const cleanPlainPii = new Set<string>()
		const cleanTabularPii = new Set<string>()
		const uploads: Array<{
			readonly localPath: string
			readonly name: string
			readonly bytes: number
			readonly digest: string
		}> = []
		for (const shard of input.shards) {
			if (shard.zone !== 'sovereign') {
				throw new FoundryError(
					`Manifest shard "${shard.id}" zone "${shard.zone}" is not sovereign.`,
					{ code: 'SEAL', context: { gate: 'argument' } },
				)
			}
			const shardPath = this.#executeGate('seal', 'PUBLISH', () =>
				resolveContainedReleasePath(input.releaseDir, shard.path),
			)
			this.#executeGate('seal', 'SEAL', () => {
				input.seal.guard(shardPath)
			})
			await verifyPublishShard({
				shard,
				shardPath,
				seal: input.seal,
				sealDigest: input.sealDigest,
				catalog: input.catalog,
				sovereignSet: input.sovereignSet,
				sourceNameCache,
				cleanMetaSeal,
				cleanPlainPii,
				cleanTabularPii,
				onRow: (record, tokens) => input.publishSeen.claim(record, tokens),
			})
			uploads.push(
				Object.freeze({
					localPath: shardPath,
					name: basename(shardPath),
					bytes: statSync(shardPath).size,
					digest: shard.digest.compressed ?? shard.digest.raw,
				}),
			)
		}
		return uploads
	}

	async #verifyShardsParallel(input: {
		readonly shards: readonly LakeShard[]
		readonly releaseDir: string
		readonly catalogPath: string
		readonly seal: SealGuardInterface
		readonly sealDigest: Digest
		readonly publishSeen: PublishSeenIndexInterface
	}): Promise<
		ReadonlyArray<{
			readonly localPath: string
			readonly name: string
			readonly bytes: number
			readonly digest: string
		}>
	> {
		const prepared = input.shards.map((shard, manifestIdx) => {
			if (shard.zone !== 'sovereign') {
				throw new FoundryError(
					`Manifest shard "${shard.id}" zone "${shard.zone}" is not sovereign.`,
					{ code: 'SEAL', context: { gate: 'argument' } },
				)
			}
			const shardPath = this.#executeGate('seal', 'PUBLISH', () =>
				resolveContainedReleasePath(input.releaseDir, shard.path),
			)
			this.#executeGate('seal', 'SEAL', () => {
				input.seal.guard(shardPath)
			})
			return { shard, shardPath, manifestIdx }
		})
		const uploads: Array<
			| {
					readonly localPath: string
					readonly name: string
					readonly bytes: number
					readonly digest: string
			  }
			| undefined
		> = Array.from({ length: prepared.length }, () => undefined)
		const queue = [...prepared].sort((a, b) => b.shard.bytes.raw - a.shard.bytes.raw)
		const poolSize = Math.min(this.#workers, queue.length)
		const moduleHref = resolveWorkerServerModuleURL(import.meta.url)
		const validCodes = new Set<string>(FOUNDRY_ERROR_CODES)
		const validGates = new Set<string>(['argument', 'seal', 'digest', 'provenance', 'publish'])
		const workers: Worker[] = []
		const readySet = new Set<Worker>()
		const liveSet = new Set<Worker>()
		const activeJob = new Map<
			Worker,
			{
				readonly jobId: number
				readonly shard: LakeShard
				readonly shardPath: string
				readonly manifestIdx: number
			}
		>()
		const shutdownResolvers = new Map<
			Worker,
			{
				readonly resolve: (ack: { readonly digest?: string; readonly error?: string }) => void
				timer: ReturnType<typeof setTimeout> | undefined
			}
		>()
		const state: {
			nextJobId: number
			completed: number
			closed: boolean
			fatal: unknown
			resolveDone: (() => void) | undefined
			rejectDone: ((reason: unknown) => void) | undefined
		} = {
			nextJobId: 0,
			completed: 0,
			closed: false,
			fatal: undefined,
			resolveDone: undefined,
			rejectDone: undefined,
		}
		const donePromise = new Promise<void>((resolveDone, rejectDone) => {
			state.resolveDone = resolveDone
			state.rejectDone = rejectDone
		})
		void donePromise.catch(() => undefined)

		const driftErrors: string[] = []
		try {
			const readyPromises: Array<Promise<void>> = []
			for (let idx = 0; idx < poolSize; idx += 1) {
				const worker = new NodeWorker(DEFAULT_PUBLISH_WORKER_SOURCE, {
					eval: true,
					workerData: {
						module: moduleHref,
						database: resolve(input.seal.database),
						key: resolve(input.seal.key),
						digest: input.sealDigest,
						catalogPath: resolve(input.catalogPath),
						releaseDir: resolve(input.releaseDir),
						recheck: 5_000,
					},
				})
				workers.push(worker)
				liveSet.add(worker)
				readyPromises.push(
					new Promise<void>((resolveReady, rejectReady) => {
						worker.on('message', (message: unknown) => {
							if (!isRecord(message)) return
							if (message['ready'] === true) {
								if (!readySet.has(worker)) {
									readySet.add(worker)
									resolveReady()
									this.#dispatchParallelVerify(worker, state, liveSet, queue, activeJob)
								}
								return
							}
							if (message['shutdownAck'] === true) {
								this.#settleWorkerShutdownAck(worker, shutdownResolvers, {
									...(isString(message['digest']) ? { digest: message['digest'] } : {}),
									...(isString(message['error']) ? { error: message['error'] } : {}),
								})
								return
							}
							if (state.closed || state.fatal !== undefined) return
							const currentJob = activeJob.get(worker)
							if (currentJob === undefined || message['jobId'] !== currentJob.jobId) return
							activeJob.delete(worker)
							if (isString(message['error'])) {
								const rawCode = message['code']
								const rawGate = message['gate']
								const code: FoundryErrorCode =
									isString(rawCode) && validCodes.has(rawCode)
										? (FOUNDRY_ERROR_CODES.find((entry) => entry === rawCode) ?? 'ARCHIVE')
										: 'ARCHIVE'
								const gate = isString(rawGate) && validGates.has(rawGate) ? rawGate : 'digest'
								const match = message['match']
								this.#failParallelVerify(
									state,
									new FoundryError(message['error'], {
										code,
										context: {
											gate,
											...(match === undefined ? {} : { match }),
										},
									}),
								)
								return
							}
							const rows = message['rows']
							const bytes = message['bytes']
							const recordBytes = message['recordBytes']
							const rowTokens = message['rowTokens']
							if (
								!isSafeInteger(rows) ||
								rows !== currentJob.shard.rows ||
								!isSafeInteger(bytes) ||
								bytes !== currentJob.shard.bytes.raw ||
								!(recordBytes instanceof Uint8Array) ||
								!(rowTokens instanceof Float64Array) ||
								recordBytes.byteLength !== rows * 64 ||
								rowTokens.length !== rows
							) {
								this.#failParallelVerify(
									state,
									new FoundryError(
										`Publish worker returned malformed verification response for shard "${currentJob.shard.id}".`,
										{ code: 'PUBLISH', context: { gate: 'digest' } },
									),
								)
								return
							}
							const claimOutcome = attempt(() => {
								for (let rowIdx = 0; rowIdx < rows; rowIdx += 1) {
									const id = Buffer.from(
										recordBytes.buffer,
										recordBytes.byteOffset + rowIdx * 64,
										64,
									).toString('ascii')
									const tokens = rowTokens[rowIdx] ?? 0
									if (!input.publishSeen.claim(id, tokens)) {
										throw new FoundryError(
											`Duplicate shard record "${id}" encountered across shards.`,
											{ code: 'PUBLISH', context: { gate: 'digest' } },
										)
									}
								}
							})
							if (!claimOutcome.success) {
								this.#failParallelVerify(
									state,
									wrapPublishGateError('digest', 'PUBLISH', claimOutcome.error),
								)
								return
							}
							uploads[currentJob.manifestIdx] = Object.freeze({
								localPath: currentJob.shardPath,
								name: basename(currentJob.shardPath),
								bytes: statSync(currentJob.shardPath).size,
								digest: currentJob.shard.digest.compressed ?? currentJob.shard.digest.raw,
							})
							state.completed += 1
							if (state.completed === prepared.length) {
								state.resolveDone?.()
								return
							}
							this.#dispatchParallelVerify(worker, state, liveSet, queue, activeJob)
						})
						worker.on('error', (error) => {
							liveSet.delete(worker)
							activeJob.delete(worker)
							const wrapped = wrapPublishGateError('digest', 'ARCHIVE', error)
							if (!readySet.has(worker)) rejectReady(wrapped)
							if (!state.closed) this.#failParallelVerify(state, wrapped)
						})
						worker.on('exit', (code) => {
							liveSet.delete(worker)
							activeJob.delete(worker)
							this.#settleWorkerShutdownAck(worker, shutdownResolvers, {})
							if (state.closed) return
							const exitErr = new FoundryError(
								`Publish gate worker exited unexpectedly with code ${String(code)}.`,
								{ code: 'ARCHIVE', context: { gate: 'digest' } },
							)
							if (!readySet.has(worker)) rejectReady(exitErr)
							if (state.completed < prepared.length) this.#failParallelVerify(state, exitErr)
						})
					}),
				)
			}
			await Promise.race([Promise.all(readyPromises), donePromise])
			await donePromise
		} finally {
			state.closed = true
			const hadFatal = state.fatal !== undefined
			await Promise.all(
				workers.map(async (worker) => {
					if (!hadFatal && readySet.has(worker) && liveSet.has(worker) && !activeJob.has(worker)) {
						const ack = await this.#awaitWorkerShutdownAck(worker, shutdownResolvers)
						if (ack.error !== undefined) {
							driftErrors.push(ack.error)
						} else if (ack.digest !== input.sealDigest) {
							driftErrors.push(
								`expected ${input.sealDigest}, got ${ack.digest ?? 'missing shutdown ack'}`,
							)
						}
					} else {
						attempt(() => {
							worker.postMessage({ shutdown: true })
						})
					}
					await worker.terminate()
				}),
			)
			liveSet.clear()
		}
		if (driftErrors.length > 0) {
			throw new FoundryError(
				`Worker seal snapshot digest drifted before publish shutdown: ${driftErrors.join('; ')}`,
				{ code: 'SEAL', context: { gate: 'seal' } },
			)
		}

		const ordered: Array<{
			readonly localPath: string
			readonly name: string
			readonly bytes: number
			readonly digest: string
		}> = []
		for (const item of uploads) {
			if (item === undefined) {
				throw new FoundryError('Parallel publish shard verification completed incompletely.', {
					code: 'PUBLISH',
					context: { gate: 'digest' },
				})
			}
			ordered.push(item)
		}
		return ordered
	}

	#failParallelVerify(
		state: {
			fatal: unknown
			rejectDone: ((reason: unknown) => void) | undefined
		},
		error: unknown,
	): void {
		if (state.fatal === undefined) {
			state.fatal = error
		}
		state.rejectDone?.(state.fatal)
	}

	#dispatchParallelVerify(
		worker: Worker,
		state: {
			nextJobId: number
			closed: boolean
			fatal: unknown
			rejectDone: ((reason: unknown) => void) | undefined
		},
		liveSet: ReadonlySet<Worker>,
		queue: Array<{
			readonly shard: LakeShard
			readonly shardPath: string
			readonly manifestIdx: number
		}>,
		activeJob: Map<
			Worker,
			{
				readonly jobId: number
				readonly shard: LakeShard
				readonly shardPath: string
				readonly manifestIdx: number
			}
		>,
	): void {
		if (state.closed || state.fatal !== undefined || !liveSet.has(worker)) return
		const job = queue.shift()
		if (job === undefined) return
		state.nextJobId += 1
		const jobId = state.nextJobId
		activeJob.set(worker, { jobId, ...job })
		const postOutcome = attempt(() => {
			worker.postMessage({ jobId, shard: job.shard })
		})
		if (!postOutcome.success) {
			activeJob.delete(worker)
			this.#failParallelVerify(state, wrapPublishGateError('digest', 'ARCHIVE', postOutcome.error))
		}
	}

	async #runBounded<T>(
		items: readonly T[],
		concurrency: number,
		task: (item: T) => Promise<void>,
	): Promise<void> {
		if (items.length === 0) return
		const slotCount = Math.max(1, Math.min(concurrency, items.length))
		if (slotCount === 1) {
			for (const item of items) {
				await task(item)
			}
			return
		}
		const cursor = { index: 0 }
		const failure: { error: unknown } = { error: undefined }
		await Promise.all(
			Array.from({ length: slotCount }, async () => {
				while (failure.error === undefined) {
					const idx = cursor.index
					if (idx >= items.length) return
					cursor.index = idx + 1
					const item = items[idx]
					if (item === undefined) return
					const outcome = await settle(() => task(item))
					if (!outcome.success && failure.error === undefined) {
						failure.error = outcome.error
					}
				}
			}),
		)
		if (failure.error !== undefined) {
			throw failure.error
		}
	}

	#awaitWorkerShutdownAck(
		worker: Worker,
		resolvers: Map<
			Worker,
			{
				readonly resolve: (ack: { readonly digest?: string; readonly error?: string }) => void
				timer: ReturnType<typeof setTimeout> | undefined
			}
		>,
	): Promise<{ readonly digest?: string; readonly error?: string }> {
		return new Promise((resolveAck) => {
			const entry: {
				readonly resolve: (ack: { readonly digest?: string; readonly error?: string }) => void
				timer: ReturnType<typeof setTimeout> | undefined
			} = {
				resolve: resolveAck,
				timer: undefined,
			}
			entry.timer = setTimeout(() => this.#settleWorkerShutdownAck(worker, resolvers, {}), 10_000)
			resolvers.set(worker, entry)
			worker.once('exit', () => this.#settleWorkerShutdownAck(worker, resolvers, {}))
			const postOutcome = attempt(() => {
				worker.postMessage({ shutdown: true })
			})
			if (!postOutcome.success) {
				this.#settleWorkerShutdownAck(worker, resolvers, {})
			}
		})
	}

	#settleWorkerShutdownAck(
		worker: Worker,
		resolvers: Map<
			Worker,
			{
				readonly resolve: (ack: { readonly digest?: string; readonly error?: string }) => void
				timer: ReturnType<typeof setTimeout> | undefined
			}
		>,
		result: { readonly digest?: string; readonly error?: string },
	): void {
		const entry = resolvers.get(worker)
		if (entry === undefined) return
		resolvers.delete(worker)
		if (entry.timer !== undefined) {
			clearTimeout(entry.timer)
			entry.timer = undefined
		}
		entry.resolve(result)
	}

	#executeGate<T>(
		gate: 'argument' | 'seal' | 'digest' | 'provenance' | 'publish',
		fallbackCode: FoundryErrorCode,
		step: () => T,
	): T {
		const outcome = attempt(step)
		if (outcome.success) return outcome.value
		throw wrapPublishGateError(gate, fallbackCode, outcome.error)
	}

	async #executeAsyncGate<T>(
		gate: 'argument' | 'seal' | 'digest' | 'provenance' | 'publish',
		fallbackCode: FoundryErrorCode,
		step: () => Promise<T>,
	): Promise<T> {
		const outcome = await settle(step)
		if (outcome.success) return outcome.value
		throw wrapPublishGateError(gate, fallbackCode, outcome.error)
	}
}
