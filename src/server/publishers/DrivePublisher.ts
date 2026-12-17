import type { Digest } from '@orkestrel/infer'
import type { SQLiteDatabaseInterface } from '@orkestrel/sqlite'
import type { FoundryErrorCode, LakeReleaseManifest } from '@src/core'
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
	isObject,
	isRecord,
	isSafeInteger,
	isString,
	lazyOption,
	optionFaultToError,
	parseJSON,
	resolveOptions,
	settle,
} from '@orkestrel/contract'
import { createCSVWriter } from '@orkestrel/csv'
import { UTF8_ENCODER } from '@orkestrel/infer'
import { createSQLiteDatabase } from '@orkestrel/sqlite'
import { checkRowProvenance } from '@orkestrel/train'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, resolve } from 'node:path'
import { PassThrough } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createZstdDecompress } from 'node:zlib'
import {
	classifyFoundryLicence,
	FOUNDRY_APPLICATION_IDS,
	FOUNDRY_HYGIENE_VERSION,
	FOUNDRY_PII_VERSION,
	FOUNDRY_SOVEREIGN_LICENCES,
	FoundryError,
	isFoundryError,
	isLakeReleaseManifest,
	isSafeRelativeManifestPath,
	scrubFoundryPII,
} from '@src/core'
import { ShardStore } from '../archives/ShardStore.js'
import { CatalogStore } from '../catalogs/CatalogStore.js'
import { DEFAULT_CATALOG_TIMEOUT, DEFAULT_DRIVE_RELEASE_PREFIX } from '../constants.js'
import { createPublishSeenIndex } from '../factories.js'
import {
	buildLakeFeedRow,
	computeFileDigestSync,
	readSQLiteNumber,
	readSQLiteString,
	resolveContainedReleasePath,
	resolveZonePaths,
	rowToLakeSource,
	streamSealScanFile,
	verifyReleaseManifestChecksums,
	verifyReleaseSumsLedger,
} from '../helpers.js'
import { isDriveClientInterface, isSafeReleaseName, isSealGuardInterface } from '../validators.js'
import { GDriveClient } from './GDriveClient.js'

/**
 * Enforces the 4-gate zero-leak chokepoint before uploading immutable sovereign releases to Google Drive.
 */
export class DrivePublisher implements DrivePublisherInterface {
	readonly #client: DriveClientInterface
	readonly #shards: ShardStore

	/** Creates a release publisher backed by a lazy `GDriveClient` or injected transport. */
	constructor(options?: DrivePublisherOptions) {
		const resolved = resolveOptions(
			options ?? {},
			{
				client: lazyOption(isDriveClientInterface, () => new GDriveClient()),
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
		this.#shards = new ShardStore()
	}

	/** Validates all 4 zero-leak gates and publishes or dry-runs an immutable sovereign release. */
	async publish(input: DrivePublishInput): Promise<DrivePublishResult> {
		if (!isSafeReleaseName(input.release)) {
			throw new FoundryError(`Invalid release identifier "${String(input.release)}".`, {
				code: 'ARGUMENT',
				context: { gate: 'argument' },
			})
		}
		if (!isString(input.root) || input.root.trim().length === 0) {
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
			normalizedPrefix.split('/').some((segment) => segment.startsWith('-'))
		) {
			throw new FoundryError(
				`Invalid Drive release prefix "${String(input.prefix)}": must be a safe relative path without leading-hyphen segments.`,
				{ code: 'ARGUMENT', context: { gate: 'argument' } },
			)
		}

		// Gate 1: Seal snapshot freshness, look-ledger parity, and path prohibition
		const beforeLedgers = this.#executeGate('seal', 'SEAL', () => input.seal.ledgers(input.ledgers))
		const snap = this.#executeGate('seal', 'SEAL', () => input.seal.snapshot())
		const sealDigest = snap.digest
		const paths = resolveZonePaths(input.root, input.release)
		const releaseDir = paths.sovereign.directory
		this.#executeGate('seal', 'SEAL', () => {
			input.seal.guard(releaseDir)
		})

		// Gate 2: Manifest, sovereign zone, licence allowlist, SHA256SUMS, and catalog consistency
		this.#assertLakeStable(input.root)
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
			throw this.#wrapGateError('digest', 'PUBLISH', manifestOutcome.error)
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
				catalogMeta.versions.hygiene !== FOUNDRY_HYGIENE_VERSION
			) {
				throw new FoundryError(
					`Stale catalog cleaner versions on release "${input.release}" (expected pii=${FOUNDRY_PII_VERSION}, hygiene=${FOUNDRY_HYGIENE_VERSION}). Re-clean release before publishing.`,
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
					this.#verifyCatalogSchemaObjects(rawCheckDB)
					const quarantineCount = readSQLiteNumber(
						rawCheckDB.prepare('SELECT COUNT(*) AS cnt FROM quarantine_events').get(),
						'cnt',
					)
					if (quarantineCount !== 0) {
						throw new FoundryError(
							`Refusing sovereign release catalog carrying ${String(quarantineCount)} quarantine events.`,
							{ code: 'SEAL', context: { gate: 'provenance' } },
						)
					}
					for (const tombRow of rawCheckDB.prepare('SELECT evidence FROM tombstones').iterate()) {
						const evidence = readSQLiteString(tombRow, 'evidence')
						const tombScan = input.seal.scan(evidence)
						if (!tombScan.clean) {
							throw new FoundryError(
								'Sealed exclusion matched inside catalog tombstone evidence.',
								{ code: 'SEAL', context: { gate: 'provenance', match: tombScan.match } },
							)
						}
						if (scrubFoundryPII(evidence, { modality: 'tabular' }).replacements > 0) {
							throw new FoundryError('Unscrubbed PII detected inside catalog tombstone evidence.', {
								code: 'SEAL',
								context: { gate: 'provenance' },
							})
						}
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

			for (const shard of manifest.shards) {
				if (shard.zone !== 'sovereign') {
					throw new FoundryError(
						`Manifest shard "${shard.id}" zone "${shard.zone}" is not sovereign.`,
						{ code: 'SEAL', context: { gate: 'argument' } },
					)
				}
				const shardPath = this.#executeGate('seal', 'PUBLISH', () =>
					resolveContainedReleasePath(releaseDir, shard.path),
				)
				this.#executeGate('seal', 'SEAL', () => {
					input.seal.guard(shardPath)
				})
				const rowsBefore = publishSeen.rows
				const canonicalShardHash = createHash('sha256')
				const shardCursor = { line: 0, offset: 0, rawBytes: 0 }
				await this.#executeAsyncGate('digest', 'ARCHIVE', async () => {
					for await (const row of this.#shards.read(shardPath)) {
						shardCursor.line += 1
						if (!publishSeen.claim(row.record, row.tokens)) {
							throw new FoundryError(
								`Duplicate shard record "${row.record}" encountered across shards.`,
								{ code: 'PUBLISH', context: { gate: 'digest' } },
							)
						}
						if (row.seal !== sealDigest) {
							throw new FoundryError(
								`Shard row "${row.record}" carries stale seal digest "${row.seal}".`,
								{ code: 'SEAL', context: { gate: 'seal' } },
							)
						}
						const rowLicenceClass = classifyFoundryLicence({
							identifier: row.licence,
							evidence: row.evidence,
							...(row.attribution === undefined ? {} : { attribution: row.attribution }),
							verified: true,
						})
						if (!sovereignSet.has(row.licence) || rowLicenceClass.zone !== 'sovereign') {
							throw new FoundryError(
								`Non-sovereign licence "${row.licence}" in shard row "${row.record}".`,
								{ code: 'SEAL', context: { gate: 'provenance' } },
							)
						}
						const actualContent = createHash('sha256').update(row.text, 'utf8').digest('hex')
						if (actualContent !== row.content) {
							throw new FoundryError(
								`Shard text content digest mismatch on record "${row.record}".`,
								{ code: 'DIGEST', context: { gate: 'digest' } },
							)
						}
						const catalogRecord = catalog.record(row.record)
						const catalogSource =
							catalogRecord === undefined ? undefined : catalog.source(catalogRecord.source)
						if (
							catalogRecord === undefined ||
							!catalogRecord.eligible ||
							catalogRecord.revoked ||
							catalogRecord.zone !== 'sovereign' ||
							catalogRecord.seal.digest !== sealDigest ||
							catalogRecord.digests.content !== row.content ||
							catalogRecord.digests.parent !== row.parent ||
							catalogRecord.chunk.index !== row.chunk.index ||
							catalogRecord.chunk.count !== row.chunk.count ||
							catalogRecord.licence !== row.licence ||
							catalogRecord.tokens.count !== row.tokens ||
							catalogRecord.key !== row.key ||
							catalogRecord.taxonomy.category !== row.category ||
							catalogRecord.taxonomy.domain !== row.domain ||
							catalogRecord.taxonomy.language !== row.language ||
							catalogRecord.taxonomy.modality !== row.modality ||
							catalogRecord.taxonomy.structure !== row.structure ||
							catalogRecord.taxonomy.format !== row.format ||
							catalogRecord.taxonomy.origin !== row.origin ||
							catalogRecord.taxonomy.generator !== row.generator ||
							catalogRecord.location.shard !== shard.id ||
							catalogRecord.location.characters !== row.characters ||
							row.characters !== row.text.length ||
							catalogRecord.evidence !== row.evidence ||
							catalogRecord.attribution !== row.attribution ||
							catalogSource?.name !== row.source
						) {
							throw new FoundryError(
								`Shard record "${row.record}" failed 1:1 catalog reconciliation.`,
								{ code: 'PUBLISH', context: { gate: 'digest' } },
							)
						}
						this.#executeGate('provenance', 'SEAL', () => {
							checkRowProvenance(buildLakeFeedRow(row).provenance)
						})
						for (const candidateText of [
							row.text,
							row.source,
							row.key,
							row.generator,
							row.domain,
							row.language,
							row.evidence,
							catalogRecord.cluster,
							catalogRecord.taxonomy.category,
							...(row.attribution === undefined ? [] : [row.attribution]),
							...(catalogRecord.taxonomy.subdomain.length === 0
								? []
								: [catalogRecord.taxonomy.subdomain]),
							...(catalogRecord.digests.signature.length === 0
								? []
								: [catalogRecord.digests.signature]),
							...(catalogRecord.tokens.tokenizer === undefined
								? []
								: [catalogRecord.tokens.tokenizer]),
						]) {
							const scan = this.#executeGate('seal', 'SEAL', () => input.seal.scan(candidateText))
							if (!scan.clean) {
								throw new FoundryError(
									`Sealed exclusion matched inside shard "${shard.path}" record "${row.record}".`,
									{ code: 'SEAL', context: { gate: 'provenance', match: scan.match } },
								)
							}
						}
						const isTabularRow = row.format === 'csv' || row.format === 'tsv'
						if (
							scrubFoundryPII(row.text, isTabularRow ? { modality: 'tabular' } : undefined)
								.replacements > 0 ||
							scrubFoundryPII(row.source).replacements > 0 ||
							scrubFoundryPII(row.key, { modality: 'tabular' }).replacements > 0 ||
							scrubFoundryPII(row.generator).replacements > 0 ||
							scrubFoundryPII(row.domain).replacements > 0 ||
							scrubFoundryPII(row.language).replacements > 0 ||
							scrubFoundryPII(row.evidence, { modality: 'tabular' }).replacements > 0 ||
							(row.attribution !== undefined &&
								scrubFoundryPII(row.attribution).replacements > 0) ||
							(catalogRecord.taxonomy.subdomain.length > 0 &&
								scrubFoundryPII(catalogRecord.taxonomy.subdomain).replacements > 0) ||
							scrubFoundryPII(catalogRecord.cluster, { modality: 'tabular' }).replacements > 0 ||
							(catalogRecord.digests.signature.length > 0 &&
								scrubFoundryPII(catalogRecord.digests.signature, { modality: 'tabular' })
									.replacements > 0) ||
							(catalogRecord.tokens.tokenizer !== undefined &&
								scrubFoundryPII(catalogRecord.tokens.tokenizer, { modality: 'tabular' })
									.replacements > 0)
						) {
							throw new FoundryError(
								`Unscrubbed PII detected in shard "${shard.path}" record "${row.record}".`,
								{ code: 'SEAL', context: { gate: 'provenance' } },
							)
						}
						const canonicalLineBytes = UTF8_ENCODER.encode(`${JSON.stringify(row)}\n`)
						if (
							catalogRecord.location.line !== shardCursor.line ||
							catalogRecord.location.offset !== shardCursor.offset ||
							catalogRecord.location.length !== canonicalLineBytes.byteLength
						) {
							throw new FoundryError(
								`Shard record "${row.record}" location metadata failed 1:1 catalog reconciliation.`,
								{ code: 'PUBLISH', context: { gate: 'digest' } },
							)
						}
						canonicalShardHash.update(canonicalLineBytes)
						shardCursor.rawBytes += canonicalLineBytes.byteLength
						shardCursor.offset += canonicalLineBytes.byteLength
					}
					const actualRaw = await this.#digestShardRawStream(shardPath)
					if (
						shardCursor.rawBytes !== shard.bytes.raw ||
						canonicalShardHash.digest('hex') !== shard.digest.raw ||
						actualRaw.bytes !== shard.bytes.raw ||
						actualRaw.digest !== shard.digest.raw
					) {
						throw new FoundryError(
							`Shard "${shard.path}" raw canonical byte stream mismatches manifest digest/size.`,
							{ code: 'DIGEST', context: { gate: 'digest' } },
						)
					}
				})
				const shardRowCount = publishSeen.rows - rowsBefore
				if (shardRowCount !== shard.rows) {
					throw new FoundryError(
						`Shard "${shard.id}" row count (${String(shardRowCount)}) mismatches manifest declaration (${String(shard.rows)}).`,
						{ code: 'PUBLISH', context: { gate: 'digest' } },
					)
				}
				shardUploads.push(
					Object.freeze({
						localPath: shardPath,
						name: basename(shardPath),
						bytes: statSync(shardPath).size,
						digest: shard.digest.compressed ?? shard.digest.raw,
					}),
				)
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
			this.#executeGate('seal', 'SEAL', () => input.seal.ledgers(input.ledgers, beforeLedgers))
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
			for (const entry of existingShards) {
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
			}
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
		for (const shardItem of shardUploads) {
			if (existingShardMap.get(shardItem.name) === shardItem.bytes) continue
			this.#assertLocalArtifactDigest(shardItem.localPath, shardItem.digest, shardItem.name)
			await this.#executeAsyncGate('publish', 'PUBLISH', () =>
				this.#client.upload(shardItem.localPath, shardsFolderId, shardItem.name),
			)
		}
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
		for (const shardItem of shardUploads) {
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
		}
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

		this.#executeGate('seal', 'SEAL', () => input.seal.ledgers(input.ledgers, beforeLedgers))
		this.#assertLakeStable(input.root)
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

		this.#executeGate('seal', 'SEAL', () => input.seal.ledgers(input.ledgers, beforeLedgers))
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
		const parsed = parseJSON(manifestText)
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

	#assertLakeStable(root: string): void {
		const rootDir = resolve(root)
		if (existsSync(resolve(rootDir, '.foundry-swap-journal.json'))) {
			throw new FoundryError(
				`Interrupted lake zone swap journal present under "${rootDir}"; recover before publishing.`,
				{ code: 'CATALOG', context: { gate: 'digest' } },
			)
		}
		const lockPath = resolve(rootDir, '.foundry-write.lock')
		if (!existsSync(lockPath)) return
		const rawOutcome = attempt(() => readFileSync(lockPath, 'utf8'))
		const parsedOutcome = rawOutcome.success
			? attempt(() => parseJSON(rawOutcome.value))
			: undefined
		const existingPid =
			parsedOutcome?.success === true &&
			isRecord(parsedOutcome.value) &&
			isSafeInteger(parsedOutcome.value['pid']) &&
			parsedOutcome.value['pid'] > 0
				? parsedOutcome.value['pid']
				: undefined
		if (existingPid !== undefined) {
			const ping = attempt(() => process.kill(existingPid, 0))
			const errCode =
				!ping.success && isObject(ping.error) ? Reflect.get(ping.error, 'code') : undefined
			if (ping.success || errCode !== 'ESRCH') {
				throw new FoundryError(
					`Concurrent Foundry write lock is active on "${rootDir}"; finish writes before publishing.`,
					{ code: 'CATALOG', context: { gate: 'digest' } },
				)
			}
			return
		}
		const statOutcome = attempt(() => statSync(lockPath))
		if (!statOutcome.success || Date.now() - statOutcome.value.mtimeMs <= 5000) {
			throw new FoundryError(
				`Concurrent Foundry write lock is active on "${rootDir}"; finish writes before publishing.`,
				{ code: 'CATALOG', context: { gate: 'digest' } },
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

	#verifyCatalogSchemaObjects(rawCheckDB: SQLiteDatabaseInterface): void {
		const declaredColumns = new Map<string, readonly string[]>([
			[
				'catalog_meta',
				[
					'id',
					'schema_version',
					'zone',
					'seal_index_digest',
					'pii_version',
					'hygiene_version',
					'updated_at',
				],
			],
			[
				'sources',
				[
					'id',
					'name',
					'locator',
					'digest',
					'date',
					'publisher',
					'licence',
					'evidence',
					'attribution',
					'compilation',
					'verified',
				],
			],
			[
				'shards',
				[
					'id',
					'release',
					'zone',
					'path',
					'compression',
					'rows',
					'bytes_raw',
					'bytes_compressed',
					'sha256_raw',
					'sha256_compressed',
					'created',
				],
			],
			[
				'records',
				[
					'id',
					'parent',
					'source',
					'key',
					'cluster',
					'licence',
					'evidence',
					'proof',
					'attribution',
					'zone',
					'eligible',
					'tier',
					'revoked',
					'seal_verified',
					'seal_digest',
					'seal_date',
					'category',
					'domain',
					'subdomain',
					'language',
					'modality',
					'structure',
					'format',
					'origin',
					'generator',
					'hygiene_status',
					'hygiene_total',
					'quality_score',
					'pii_scrubbed',
					'pii_replacements',
					'decl_count',
					'table_count',
					'grouped_count',
					'unreadable_count',
					'foreign_count',
					'interpret_coverage',
					'signal_numeric',
					'signal_threshold',
					'signal_worked',
					'density',
					'content_sha256',
					'parent_sha256',
					'table_signature',
					'shard',
					'line_number',
					'byte_offset',
					'byte_length',
					'char_count',
					'chunk_index',
					'chunk_count',
					'token_count',
					'token_mode',
					'tokenizer',
					'token_bucket',
					'sample_key',
				],
			],
			['record_token_counts', ['record', 'tokenizer', 'tokens', 'date']],
			[
				'quarantine_events',
				['event_id', 'item_key', 'source', 'format', 'stage', 'reason', 'detail', 'date'],
			],
			['tombstones', ['tombstone_id', 'record', 'revocation', 'evidence', 'date']],
		])
		const declaredViews = new Set(['trainable'])
		const declaredTriggers = new Set([
			'trg_tombstones_no_update',
			'trg_tombstones_no_delete',
			'trg_tombstones_mark_revoked',
		])
		for (const masterRow of rawCheckDB
			.prepare("SELECT type, name, tbl_name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'")
			.iterate()) {
			const objType = readSQLiteString(masterRow, 'type')
			const objName = readSQLiteString(masterRow, 'name')
			const tblName = readSQLiteString(masterRow, 'tbl_name')
			if (objType === 'table') {
				if (!declaredColumns.has(objName)) {
					throw new FoundryError(
						`Unexpected user table "${objName}" inside sovereign release catalog.`,
						{ code: 'SEAL', context: { gate: 'provenance', table: objName } },
					)
				}
			} else if (objType === 'view') {
				if (!declaredViews.has(objName)) {
					throw new FoundryError(
						`Unexpected user view "${objName}" inside sovereign release catalog.`,
						{ code: 'SEAL', context: { gate: 'provenance', view: objName } },
					)
				}
			} else if (objType === 'trigger') {
				if (!declaredTriggers.has(objName)) {
					throw new FoundryError(
						`Unexpected user trigger "${objName}" inside sovereign release catalog.`,
						{ code: 'SEAL', context: { gate: 'provenance', trigger: objName } },
					)
				}
			} else if (objType === 'index') {
				if (!declaredColumns.has(tblName)) {
					throw new FoundryError(
						`Unexpected index "${objName}" on table "${tblName}" inside sovereign release catalog.`,
						{ code: 'SEAL', context: { gate: 'provenance', index: objName } },
					)
				}
			} else {
				throw new FoundryError(
					`Unexpected SQLite schema object "${objName}" (${objType}) inside sovereign release catalog.`,
					{ code: 'SEAL', context: { gate: 'provenance' } },
				)
			}
		}
		for (const [tableName, expectedCols] of declaredColumns) {
			const actualCols = rawCheckDB
				.prepare(`PRAGMA table_info(${tableName})`)
				.all()
				.map((colRow) => readSQLiteString(colRow, 'name'))
			const expectedSet = new Set(expectedCols)
			if (
				actualCols.length !== expectedCols.length ||
				actualCols.some((colName) => !expectedSet.has(colName))
			) {
				throw new FoundryError(`Unexpected schema columns on catalog table "${tableName}".`, {
					code: 'SEAL',
					context: { gate: 'provenance', table: tableName },
				})
			}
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

	async #digestShardRawStream(
		shardPath: string,
	): Promise<{ readonly digest: string; readonly bytes: number }> {
		const full = resolve(shardPath)
		const isCompressed = full.toLowerCase().endsWith('.zst')
		const rawStream = createReadStream(full)
		const decompress = isCompressed ? createZstdDecompress() : undefined
		const pass = isCompressed ? new PassThrough() : undefined
		const abort = isCompressed ? new AbortController() : undefined
		const pipePromise =
			decompress !== undefined && pass !== undefined && abort !== undefined
				? settle(() => pipeline(rawStream, decompress, pass, { signal: abort.signal }))
				: Promise.resolve({ success: true, value: undefined } as const)
		const source = pass ?? rawStream
		const hash = createHash('sha256')
		const tally = { bytes: 0 }
		try {
			for await (const chunk of source) {
				const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
				hash.update(buf)
				tally.bytes += buf.byteLength
			}
			const pipeOutcome = await pipePromise
			if (!pipeOutcome.success) {
				throw pipeOutcome.error
			}
			return Object.freeze({ digest: hash.digest('hex'), bytes: tally.bytes })
		} finally {
			abort?.abort()
			rawStream.destroy()
			decompress?.destroy()
			pass?.destroy()
			await pipePromise
		}
	}

	#executeGate<T>(
		gate: 'argument' | 'seal' | 'digest' | 'provenance' | 'publish',
		fallbackCode: FoundryErrorCode,
		step: () => T,
	): T {
		const outcome = attempt(step)
		if (outcome.success) return outcome.value
		throw this.#wrapGateError(gate, fallbackCode, outcome.error)
	}

	async #executeAsyncGate<T>(
		gate: 'argument' | 'seal' | 'digest' | 'provenance' | 'publish',
		fallbackCode: FoundryErrorCode,
		step: () => Promise<T>,
	): Promise<T> {
		const outcome = await settle(step)
		if (outcome.success) return outcome.value
		throw this.#wrapGateError(gate, fallbackCode, outcome.error)
	}

	#wrapGateError(
		gate: 'argument' | 'seal' | 'digest' | 'provenance' | 'publish',
		fallbackCode: FoundryErrorCode,
		error: unknown,
	): FoundryError {
		if (isFoundryError(error)) {
			if (error.context?.['gate'] !== undefined) return error
			return new FoundryError(error.message, {
				code: error.code,
				context: { ...error.context, gate },
				cause: error,
			})
		}
		const message = error instanceof Error ? error.message : String(error)
		return new FoundryError(message, {
			code: fallbackCode,
			context: { gate },
			cause: error,
		})
	}
}
