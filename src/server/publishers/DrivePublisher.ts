import type {
	DriveClientInterface,
	DrivePublisherInterface,
	DrivePublisherOptions,
	DrivePublishInput,
	DrivePublishResult,
} from '../types.js'
import {
	attempt,
	isBoolean,
	isString,
	lazyOption,
	optionFaultToError,
	resolveOptions,
} from '@orkestrel/contract'
import { createSQLiteDatabase } from '@orkestrel/sqlite'
import { checkRowProvenance } from '@orkestrel/train'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, resolve } from 'node:path'
import {
	FOUNDRY_APPLICATION_IDS,
	FOUNDRY_SOVEREIGN_LICENCES,
	FoundryError,
	isFoundryError,
} from '@src/core'
import { ShardStore } from '../archives/ShardStore.js'
import { CatalogStore } from '../catalogs/CatalogStore.js'
import { DEFAULT_CATALOG_TIMEOUT, DEFAULT_DRIVE_RELEASE_PREFIX } from '../constants.js'
import {
	buildLakeFeedRow,
	computeFileDigestSync,
	createPublishSeenIndex,
	readReleaseManifestFile,
	readSQLiteNumber,
	resolveContainedReleasePath,
	resolveZonePaths,
	streamSealScanFile,
	verifyReleaseManifestChecksums,
} from '../helpers.js'
import { isDriveClientInterface, isSafeReleaseName, isSealGuardInterface } from '../validators.js'
import { GdriveClient } from './GdriveClient.js'

/**
 * Enforces the 4-gate zero-leak chokepoint before uploading immutable sovereign releases to Google Drive.
 */
export class DrivePublisher implements DrivePublisherInterface {
	readonly #client: DriveClientInterface
	readonly #shards: ShardStore

	/** Creates a release publisher backed by a lazy `GdriveClient` or injected transport. */
	constructor(options?: DrivePublisherOptions) {
		const resolved = resolveOptions(
			options ?? {},
			{
				client: lazyOption(isDriveClientInterface, () => new GdriveClient()),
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

		// Gate 1: Seal snapshot freshness, look-ledger parity, and path prohibition
		const beforeLedgers = this.#runGate('seal', () => input.seal.ledgers(input.ledgers))
		const sealDigest = input.seal.digest
		this.#runGate('seal', () => {
			input.seal.snapshot()
		})
		const paths = resolveZonePaths(input.root, input.release)
		const releaseDir = paths.sovereignDir
		this.#runGate('seal', () => {
			input.seal.guard(releaseDir)
		})

		// Gate 2: Manifest, sovereign zone, licence allowlist, SHA256SUMS, and catalog consistency
		const manifestOutcome = attempt(() => readReleaseManifestFile(releaseDir))
		if (!manifestOutcome.success) {
			if (isFoundryError(manifestOutcome.error)) {
				const gate = /forbidden shard zone/iu.test(manifestOutcome.error.message)
					? 'argument'
					: 'seal'
				throw new FoundryError(manifestOutcome.error.message, {
					code: manifestOutcome.error.code,
					context: { ...manifestOutcome.error.context, gate },
					cause: manifestOutcome.error,
				})
			}
			throw manifestOutcome.error
		}
		const manifest = manifestOutcome.value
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
		if (manifest.shards.length === 0 || manifest.totals.rows <= 0) {
			throw new FoundryError(`Refusing empty sovereign release "${input.release}".`, {
				code: 'PUBLISH',
				context: { gate: 'argument' },
			})
		}
		this.#runGate('digest', () => {
			verifyReleaseManifestChecksums(releaseDir, manifest)
		})

		const manifestFile = resolveContainedReleasePath(releaseDir, 'manifest.json')
		const sumsFile = resolveContainedReleasePath(releaseDir, manifest.sums)
		const attributionFile = resolveContainedReleasePath(releaseDir, manifest.attribution)
		const catalogPath = resolveContainedReleasePath(releaseDir, manifest.catalog.path)

		if (!existsSync(sumsFile)) {
			throw new FoundryError(`Missing release checksum ledger "${sumsFile}".`, {
				code: 'PUBLISH',
				context: { gate: 'digest' },
			})
		}
		if (!existsSync(attributionFile)) {
			throw new FoundryError(`Missing release attribution file "${attributionFile}".`, {
				code: 'PUBLISH',
				context: { gate: 'digest' },
			})
		}
		const sumEntries = new Map<string, string>()
		for (const rawLine of readFileSync(sumsFile, 'utf8').split(/\r?\n/u)) {
			if (rawLine.trim().length === 0) continue
			const match = /^([0-9a-f]{64})  (.+)$/u.exec(rawLine)
			if (match === null) {
				throw new FoundryError(`Malformed line in SHA256SUMS: "${rawLine}".`, {
					code: 'DIGEST',
					context: { gate: 'digest' },
				})
			}
			const digest = match[1] ?? ''
			const relTarget = match[2] ?? ''
			resolveContainedReleasePath(releaseDir, relTarget)
			if (sumEntries.has(relTarget)) {
				throw new FoundryError(`Duplicate entry "${relTarget}" in SHA256SUMS.`, {
					code: 'DIGEST',
					context: { gate: 'digest' },
				})
			}
			sumEntries.set(relTarget, digest)
		}
		if (sumEntries.get(manifest.catalog.path) !== manifest.catalog.digest) {
			throw new FoundryError('SHA256SUMS catalog digest mismatch against manifest.', {
				code: 'DIGEST',
				context: { gate: 'digest' },
			})
		}
		const actualAttrDigest = computeFileDigestSync(attributionFile)
		if (sumEntries.get(manifest.attribution) !== actualAttrDigest) {
			throw new FoundryError('SHA256SUMS attribution.csv digest mismatch.', {
				code: 'DIGEST',
				context: { gate: 'digest' },
			})
		}
		for (const shard of manifest.shards) {
			const expected = shard.digest.compressed ?? shard.digest.raw
			if (sumEntries.get(shard.path) !== expected) {
				throw new FoundryError(
					`SHA256SUMS shard "${shard.path}" digest mismatch against manifest.`,
					{ code: 'DIGEST', context: { gate: 'digest' } },
				)
			}
		}
		if (sumEntries.size !== manifest.shards.length + 2) {
			throw new FoundryError(
				`SHA256SUMS entry count (${String(sumEntries.size)}) mismatches declared release artifacts (${String(manifest.shards.length + 2)}).`,
				{ code: 'DIGEST', context: { gate: 'digest' } },
			)
		}

		this.#runGate('seal', () => {
			input.seal.guard(catalogPath)
		})
		const sovereignSet = new Set<string>(FOUNDRY_SOVEREIGN_LICENCES)
		const catalog = new CatalogStore({
			zone: 'sovereign',
			path: catalogPath,
			readonly: true,
		})
		const scratchDir = mkdtempSync(resolve(tmpdir(), 'foundry-publish-'))
		const seenIndex = createPublishSeenIndex(resolve(scratchDir, 'seen.sqlite'))

		const shardUploads: Array<{
			readonly localPath: string
			readonly name: string
			readonly bytes: number
		}> = []

		try {
			catalog.open()
			const stats = catalog.stats()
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

			const rawCheckDb = createSQLiteDatabase({
				path: catalogPath,
				readonly: true,
				timeout: DEFAULT_CATALOG_TIMEOUT,
			})
			try {
				rawCheckDb.connect()
				const appId = readSQLiteNumber(
					rawCheckDb.prepare('PRAGMA application_id').get(),
					'application_id',
				)
				if (appId !== FOUNDRY_APPLICATION_IDS.sovereign) {
					throw new FoundryError(`Unexpected catalog application_id ${appId}.`, {
						code: 'CATALOG',
						context: { gate: 'seal' },
					})
				}
				const trainableCount = readSQLiteNumber(
					rawCheckDb.prepare('SELECT COUNT(*) AS cnt FROM trainable').get(),
					'cnt',
				)
				if (trainableCount !== manifest.totals.rows) {
					throw new FoundryError(
						`Trainable view count (${String(trainableCount)}) mismatches manifest rows (${String(manifest.totals.rows)}).`,
						{ code: 'SEAL', context: { gate: 'provenance' } },
					)
				}
			} finally {
				rawCheckDb.close()
			}

			// Gate 3: Full metadata scan, provenance check, and 1:1 shard-to-catalog seal verification
			for (const file of [manifestFile, sumsFile]) {
				if (!existsSync(file)) {
					throw new FoundryError(`Missing release metadata artifact "${file}".`, {
						code: 'PUBLISH',
						context: { gate: 'digest' },
					})
				}
				this.#runGate('seal', () => {
					input.seal.guard(file)
				})
				const scan = input.seal.scan(readFileSync(file, 'utf8'))
				if (!scan.clean) {
					throw new FoundryError(
						`Sealed exclusion matched in release artifact "${basename(file)}".`,
						{ code: 'SEAL', context: { gate: 'provenance', match: scan.match } },
					)
				}
			}
			this.#runGate('seal', () => {
				input.seal.guard(attributionFile)
			})
			this.#runGate('provenance', () => {
				streamSealScanFile(attributionFile, input.seal)
			})

			const shardTotals = { rows: 0, rawBytes: 0, compressedBytes: 0 }
			for (const shard of manifest.shards) {
				if (shard.zone !== 'sovereign') {
					throw new FoundryError(
						`Manifest shard "${shard.id}" zone "${shard.zone}" is not sovereign.`,
						{ code: 'SEAL', context: { gate: 'argument' } },
					)
				}
				shardTotals.rows += shard.rows
				shardTotals.rawBytes += shard.bytes.raw
				shardTotals.compressedBytes += shard.bytes.compressed
				const shardPath = resolveContainedReleasePath(releaseDir, shard.path)
				this.#runGate('seal', () => {
					input.seal.guard(shardPath)
				})
				const streamedShard = { rows: 0 }
				for await (const row of this.#shards.read(shardPath)) {
					streamedShard.rows += 1
					if (!seenIndex.claim(row.record)) {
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
					if (!sovereignSet.has(row.licence)) {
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
					const catalogDoc = catalog.record(row.record)
					if (
						catalogDoc === undefined ||
						!catalogDoc.eligible ||
						catalogDoc.revoked ||
						catalogDoc.zone !== 'sovereign' ||
						catalogDoc.seal.digest !== sealDigest ||
						catalogDoc.digests.content !== row.content ||
						catalogDoc.licence !== row.licence ||
						catalogDoc.tokens.count !== row.tokens
					) {
						throw new FoundryError(
							`Shard record "${row.record}" failed 1:1 catalog reconciliation.`,
							{ code: 'PUBLISH', context: { gate: 'digest' } },
						)
					}
					this.#runGate('provenance', () => {
						checkRowProvenance(buildLakeFeedRow(row).provenance)
					})
					for (const candidateText of [
						row.text,
						row.source,
						row.key,
						row.generator,
						row.domain,
						row.evidence,
						...(row.attribution === undefined ? [] : [row.attribution]),
						...(catalogDoc.taxonomy.subdomain.length === 0 ? [] : [catalogDoc.taxonomy.subdomain]),
					]) {
						const scan = input.seal.scan(candidateText)
						if (!scan.clean) {
							throw new FoundryError(
								`Sealed exclusion matched inside shard "${shard.path}" record "${row.record}".`,
								{ code: 'SEAL', context: { gate: 'provenance', match: scan.match } },
							)
						}
					}
				}
				if (streamedShard.rows !== shard.rows) {
					throw new FoundryError(
						`Shard "${shard.id}" row count (${String(streamedShard.rows)}) mismatches manifest declaration (${String(shard.rows)}).`,
						{ code: 'PUBLISH', context: { gate: 'digest' } },
					)
				}
				shardUploads.push(
					Object.freeze({
						localPath: shardPath,
						name: basename(shardPath),
						bytes: statSync(shardPath).size,
					}),
				)
			}

			if (
				shardTotals.rows !== manifest.totals.rows ||
				shardTotals.rawBytes !== manifest.totals.raw ||
				shardTotals.compressedBytes !== manifest.totals.compressed
			) {
				throw new FoundryError('Manifest row/byte totals mismatch summed shard sizes.', {
					code: 'PUBLISH',
					context: { gate: 'digest' },
				})
			}
			if (seenIndex.count !== stats.rows) {
				throw new FoundryError(
					`Shard row parity failed: scanned ${String(seenIndex.count)}, catalog expects ${String(stats.rows)}.`,
					{ code: 'PUBLISH', context: { gate: 'digest' } },
				)
			}
		} finally {
			catalog.close()
			seenIndex.close()
			rmSync(scratchDir, { recursive: true, force: true })
		}

		const catalogName = basename(catalogPath)
		const catalogBytes = statSync(catalogPath).size
		const sumsName = basename(sumsFile)
		const sumsBytes = statSync(sumsFile).size
		const attributionName = basename(attributionFile)
		const attributionBytes = statSync(attributionFile).size
		const manifestBytes = statSync(manifestFile).size

		const totalFiles = shardUploads.length + 4
		const totalBytes =
			shardUploads.reduce((acc, item) => acc + item.bytes, 0) +
			catalogBytes +
			sumsBytes +
			attributionBytes +
			manifestBytes

		if (input.dry === true) {
			this.#runGate('seal', () => input.seal.ledgers(input.ledgers, beforeLedgers))
			return Object.freeze({
				release: input.release,
				dry: true,
				files: totalFiles,
				bytes: totalBytes,
				seal: sealDigest,
			})
		}

		// Gate 4: Refuse non-empty destination (or resume incomplete without manifest.json), upload -> verify -> manifest.json LAST
		const prefix = input.prefix ?? DEFAULT_DRIVE_RELEASE_PREFIX
		const remoteReleasePath = `${prefix.replace(/\/+$/u, '')}/${input.release}`
		const releaseFolderId = await this.#client.mkdir(remoteReleasePath)
		const shardsFolderId = await this.#client.mkdir(`${remoteReleasePath}/shards`)
		const catalogFolderId = await this.#client.mkdir(`${remoteReleasePath}/catalog`)

		const [existingRoot, existingShards, existingCatalog] = await Promise.all([
			this.#client.list(releaseFolderId),
			this.#client.list(shardsFolderId),
			this.#client.list(catalogFolderId),
		])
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
			const expectedShardBytes = new Map(shardUploads.map((item) => [item.name, item.bytes]))
			for (const entry of existingShards) {
				if (expectedShardBytes.get(entry.name) !== entry.bytes) {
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
		}

		for (const shardItem of shardUploads) {
			if (existingShardMap.get(shardItem.name) === shardItem.bytes) continue
			await this.#client.upload(shardItem.localPath, shardsFolderId, shardItem.name)
		}
		if (existingCatalogMap.get(catalogName) !== catalogBytes) {
			await this.#client.upload(catalogPath, catalogFolderId, catalogName)
		}
		if (existingRootMap.get(sumsName) !== sumsBytes) {
			await this.#client.upload(sumsFile, releaseFolderId, sumsName)
		}
		if (existingRootMap.get(attributionName) !== attributionBytes) {
			await this.#client.upload(attributionFile, releaseFolderId, attributionName)
		}

		const [preManifestRoot, remoteShardFiles, remoteCatalogFiles] = await Promise.all([
			this.#client.list(releaseFolderId),
			this.#client.list(shardsFolderId),
			this.#client.list(catalogFolderId),
		])
		const preRootMap = new Map(preManifestRoot.map((entry) => [entry.name, entry.bytes]))
		const shardMap = new Map(remoteShardFiles.map((entry) => [entry.name, entry.bytes]))
		const catalogMap = new Map(remoteCatalogFiles.map((entry) => [entry.name, entry.bytes]))

		if (remoteShardFiles.length !== shardUploads.length || remoteCatalogFiles.length !== 1) {
			throw new FoundryError('Remote shard or catalog file count parity check failed.', {
				code: 'PUBLISH',
				context: { gate: 'publish' },
			})
		}
		for (const shardItem of shardUploads) {
			if (shardMap.get(shardItem.name) !== shardItem.bytes) {
				throw new FoundryError(`Remote verification failed for shard "${shardItem.name}".`, {
					code: 'PUBLISH',
					context: { gate: 'publish' },
				})
			}
		}
		if (catalogMap.get(catalogName) !== catalogBytes) {
			throw new FoundryError(`Remote verification failed for catalog "${catalogName}".`, {
				code: 'PUBLISH',
				context: { gate: 'publish' },
			})
		}
		if (
			preRootMap.get(sumsName) !== sumsBytes ||
			preRootMap.get(attributionName) !== attributionBytes
		) {
			throw new FoundryError('Remote verification failed prior to manifest commit.', {
				code: 'PUBLISH',
				context: { gate: 'publish' },
			})
		}

		await this.#client.upload(manifestFile, releaseFolderId, 'manifest.json')
		const finalRootFiles = await this.#client.list(releaseFolderId)
		const finalRootMap = new Map(finalRootFiles.map((entry) => [entry.name, entry.bytes]))
		if (
			finalRootFiles.length !== 3 ||
			finalRootMap.get(sumsName) !== sumsBytes ||
			finalRootMap.get(attributionName) !== attributionBytes ||
			finalRootMap.get('manifest.json') !== manifestBytes
		) {
			throw new FoundryError('Remote verification failed for committed release root artifacts.', {
				code: 'PUBLISH',
				context: { gate: 'publish' },
			})
		}

		this.#runGate('seal', () => input.seal.ledgers(input.ledgers, beforeLedgers))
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

	#runGate<T>(gate: 'argument' | 'seal' | 'digest' | 'provenance' | 'publish', step: () => T): T {
		const outcome = attempt(step)
		if (outcome.success) return outcome.value
		if (isFoundryError(outcome.error) && outcome.error.context?.['gate'] === undefined) {
			throw new FoundryError(outcome.error.message, {
				code: outcome.error.code,
				context: { ...outcome.error.context, gate },
				cause: outcome.error,
			})
		}
		throw outcome.error
	}
}
