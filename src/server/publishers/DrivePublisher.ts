import type { Digest } from '@orkestrel/infer'
import type { SQLiteDatabaseInterface } from '@orkestrel/sqlite'
import type { FoundryErrorCode, LakeReleaseManifest, LakeShardRow } from '@src/core'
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
	isString,
	lazyOption,
	optionFaultToError,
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
	parseFoundryValue,
	scrubFoundryPII,
} from '@src/core'
import { TarByteQueue } from '../archives/TarByteQueue.js'
import { CatalogStore } from '../catalogs/CatalogStore.js'
import {
	DEFAULT_CATALOG_TIMEOUT,
	DEFAULT_DRIVE_RELEASE_PREFIX,
	FOUNDRY_CATALOG_CACHE_KB,
	FOUNDRY_EMPTY_BUFFER,
} from '../constants.js'
import { createPublishSeenIndex } from '../factories.js'
import {
	assertLakeWorkspaceStable,
	assertNoSymlinkPath,
	computeFileDigestSync,
	drainByteQueueLines,
	readSQLiteNumber,
	readSQLiteString,
	requireShardRow,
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

			const sourceNameCache = new Map<string, string | undefined>()
			const cleanMetaSeal = new Set<string>()
			const cleanPlainPii = new Set<string>()
			const cleanTabularPii = new Set<string>()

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
				const frameState = { line: 0, offset: 0, bytes: 0 }
				const rawState = { hash: createHash('sha256'), bytes: 0 }
				await this.#executeAsyncGate('digest', 'ARCHIVE', async () => {
					const summaryIter = catalog.scan(shard.id)
					try {
						for await (const row of this.#streamShardWithRawDigest(shardPath, rawState)) {
							const rowLine = frameState.line + 1
							const rowOffset = frameState.offset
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
							const nextStep = summaryIter.next()
							if (nextStep.done) {
								throw new FoundryError(
									`Shard record "${row.record}" failed 1:1 catalog reconciliation.`,
									{ code: 'PUBLISH', context: { gate: 'digest' } },
								)
							}
							const summary = nextStep.value
							const cachedSource = sourceNameCache.has(summary.source)
							const sourceName = cachedSource
								? sourceNameCache.get(summary.source)
								: catalog.source(summary.source)?.name
							if (!cachedSource) {
								if (sourceNameCache.size >= 4_096) sourceNameCache.clear()
								sourceNameCache.set(summary.source, sourceName)
							}
							if (
								summary.id !== row.record ||
								!summary.eligible ||
								summary.revoked ||
								summary.zone !== 'sovereign' ||
								summary.seal !== sealDigest ||
								summary.content !== row.content ||
								summary.parent !== row.parent ||
								summary.chunk.index !== row.chunk.index ||
								summary.chunk.count !== row.chunk.count ||
								summary.licence !== row.licence ||
								summary.tokens !== row.tokens ||
								summary.key !== row.key ||
								summary.category !== row.category ||
								summary.domain !== row.domain ||
								summary.language !== row.language ||
								summary.modality !== row.modality ||
								summary.structure !== row.structure ||
								summary.format !== row.format ||
								summary.origin !== row.origin ||
								summary.generator !== row.generator ||
								summary.shard !== shard.id ||
								summary.characters !== row.characters ||
								row.characters !== row.text.length ||
								summary.evidence !== row.evidence ||
								summary.attribution !== row.attribution ||
								sourceName !== row.source
							) {
								throw new FoundryError(
									`Shard record "${row.record}" failed 1:1 catalog reconciliation.`,
									{ code: 'PUBLISH', context: { gate: 'digest' } },
								)
							}
							this.#executeGate('provenance', 'SEAL', () => {
								checkRowProvenance({
									source: row.source,
									licence: row.licence,
									generator: row.generator,
									date: row.date,
									digest: row.content,
								})
							})
							for (const candidateText of [
								row.text,
								row.key,
								summary.cluster,
								...(summary.signature.length === 0 ? [] : [summary.signature]),
							]) {
								const scan = this.#executeGate('seal', 'SEAL', () => input.seal.scan(candidateText))
								if (!scan.clean) {
									throw new FoundryError(
										`Sealed exclusion matched inside shard "${shard.path}" record "${row.record}".`,
										{ code: 'SEAL', context: { gate: 'provenance', match: scan.match } },
									)
								}
							}
							for (const metaText of [
								row.source,
								row.generator,
								row.domain,
								row.language,
								row.evidence,
								summary.category,
								...(row.attribution === undefined ? [] : [row.attribution]),
								...(summary.subdomain.length === 0 ? [] : [summary.subdomain]),
								...(summary.tokenizer === undefined ? [] : [summary.tokenizer]),
							]) {
								this.#scanMetaSeal(input.seal, metaText, cleanMetaSeal, shard.path, row.record)
							}
							const isTabularRow = row.format === 'csv' || row.format === 'tsv'
							if (
								scrubFoundryPII(row.text, isTabularRow ? { modality: 'tabular' } : undefined)
									.replacements > 0 ||
								scrubFoundryPII(row.key, { modality: 'tabular' }).replacements > 0 ||
								scrubFoundryPII(summary.cluster, { modality: 'tabular' }).replacements > 0 ||
								(summary.signature.length > 0 &&
									scrubFoundryPII(summary.signature, { modality: 'tabular' }).replacements > 0) ||
								this.#hasMetaPII(row.source, cleanPlainPii, false) ||
								this.#hasMetaPII(row.generator, cleanPlainPii, false) ||
								this.#hasMetaPII(row.domain, cleanPlainPii, false) ||
								this.#hasMetaPII(row.language, cleanPlainPii, false) ||
								this.#hasMetaPII(row.evidence, cleanTabularPii, true) ||
								(row.attribution !== undefined &&
									this.#hasMetaPII(row.attribution, cleanPlainPii, false)) ||
								(summary.subdomain.length > 0 &&
									this.#hasMetaPII(summary.subdomain, cleanPlainPii, false)) ||
								(summary.tokenizer !== undefined &&
									this.#hasMetaPII(summary.tokenizer, cleanTabularPii, true))
							) {
								throw new FoundryError(
									`Unscrubbed PII detected in shard "${shard.path}" record "${row.record}".`,
									{ code: 'SEAL', context: { gate: 'provenance' } },
								)
							}
							const canonicalLineBytes = UTF8_ENCODER.encode(`${JSON.stringify(row)}\n`)
							if (
								summary.line !== rowLine ||
								summary.offset !== rowOffset ||
								summary.length !== canonicalLineBytes.byteLength
							) {
								throw new FoundryError(
									`Shard record "${row.record}" location metadata failed 1:1 catalog reconciliation.`,
									{ code: 'PUBLISH', context: { gate: 'digest' } },
								)
							}
							canonicalShardHash.update(canonicalLineBytes)
							frameState.line = rowLine
							frameState.offset = rowOffset + canonicalLineBytes.byteLength
							frameState.bytes += canonicalLineBytes.byteLength
						}
						if (!summaryIter.next().done) {
							throw new FoundryError(
								`Shard "${shard.id}" catalog reconciliation found extra unreferenced catalog rows.`,
								{ code: 'PUBLISH', context: { gate: 'digest' } },
							)
						}
					} finally {
						summaryIter.return?.()
					}
					const canonicalRawBytes = frameState.bytes
					if (
						canonicalRawBytes !== shard.bytes.raw ||
						canonicalShardHash.digest('hex') !== shard.digest.raw ||
						rawState.bytes !== shard.bytes.raw ||
						rawState.hash.digest('hex') !== shard.digest.raw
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

	#scanMetaSeal(
		seal: SealGuardInterface,
		value: string,
		cache: Set<string>,
		shardPath: string,
		recordId: string,
	): void {
		const cacheable = value.length <= 256
		if (cacheable && cache.has(value)) return
		const scan = this.#executeGate('seal', 'SEAL', () => seal.scan(value))
		if (!scan.clean) {
			throw new FoundryError(
				`Sealed exclusion matched inside shard "${shardPath}" record "${recordId}".`,
				{ code: 'SEAL', context: { gate: 'provenance', match: scan.match } },
			)
		}
		if (cacheable) {
			if (cache.size >= 8_192) cache.clear()
			cache.add(value)
		}
	}

	#hasMetaPII(value: string, cache: Set<string>, tabular: boolean): boolean {
		const cacheable = value.length <= 256
		if (cacheable && cache.has(value)) return false
		const hits = scrubFoundryPII(value, tabular ? { modality: 'tabular' } : undefined).replacements
		if (hits > 0) return true
		if (cacheable) {
			if (cache.size >= 8_192) cache.clear()
			cache.add(value)
		}
		return false
	}

	async *#streamShardWithRawDigest(
		shardPath: string,
		rawState: { readonly hash: ReturnType<typeof createHash>; bytes: number },
	): AsyncGenerator<LakeShardRow> {
		if (!isString(shardPath) || shardPath.trim().length === 0 || /\p{Cc}/u.test(shardPath)) {
			throw new FoundryError('DrivePublisher requires a non-empty shard path.', {
				code: 'ARCHIVE',
			})
		}
		const full = resolve(shardPath)
		const symOutcome = attempt(() => {
			assertNoSymlinkPath(full)
			if (!statSync(full).isFile()) {
				throw new FoundryError(`Shard path "${full}" is not a regular file.`, { code: 'ARCHIVE' })
			}
		})
		if (!symOutcome.success) {
			throw new FoundryError(
				symOutcome.error instanceof Error ? symOutcome.error.message : String(symOutcome.error),
				{ code: 'ARCHIVE', cause: symOutcome.error },
			)
		}
		const isCompressed = full.toLowerCase().endsWith('.zst')
		const rawStream = createReadStream(full)
		const decompress = isCompressed ? createZstdDecompress() : undefined
		const pass = isCompressed ? new PassThrough() : undefined
		const abort = isCompressed ? new AbortController() : undefined
		const pipeResultPromise =
			decompress !== undefined && pass !== undefined && abort !== undefined
				? settle(() => pipeline(rawStream, decompress, pass, { signal: abort.signal }))
				: undefined
		const source = pass ?? rawStream
		const decoder = new TextDecoder('utf-8', { fatal: true })
		const pendingBytes = new TarByteQueue()
		try {
			for await (const chunk of source) {
				const bytes = Buffer.isBuffer(chunk)
					? chunk
					: chunk instanceof Uint8Array
						? Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
						: Buffer.from(String(chunk))
				rawState.hash.update(bytes)
				rawState.bytes += bytes.byteLength
				for (const lineBuf of drainByteQueueLines(pendingBytes, bytes)) {
					const trimmed = decoder.decode(lineBuf).trim()
					if (trimmed.length === 0) {
						continue
					}
					const entry = parseFoundryValue(trimmed, isRecord)
					if (entry === undefined) {
						throw new FoundryError(`Malformed shard row in "${full}".`, { code: 'ARCHIVE' })
					}
					yield requireShardRow(entry, full)
				}
			}
			if (pendingBytes.length > 0) {
				const trimmed = decoder
					.decode(pendingBytes.take(pendingBytes.length) ?? FOUNDRY_EMPTY_BUFFER)
					.trim()
				if (trimmed.length > 0) {
					const entry = parseFoundryValue(trimmed, isRecord)
					if (entry === undefined) {
						throw new FoundryError(`Malformed trailing shard row in "${full}".`, {
							code: 'ARCHIVE',
						})
					}
					yield requireShardRow(entry, full)
				}
			}
			if (pipeResultPromise !== undefined) {
				const pipeOutcome = await pipeResultPromise
				if (!pipeOutcome.success) {
					throw pipeOutcome.error
				}
			}
		} catch (error) {
			if (isFoundryError(error)) throw error
			throw new FoundryError(
				`Failed streaming shard "${full}": ${error instanceof Error ? error.message : String(error)}`,
				{ code: 'ARCHIVE', cause: error },
			)
		} finally {
			abort?.abort()
			rawStream.destroy()
			decompress?.destroy()
			pass?.destroy()
			if (pipeResultPromise !== undefined) {
				await pipeResultPromise
			}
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
