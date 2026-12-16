import type {
	DriveClientInterface,
	DrivePublisherInterface,
	DrivePublisherOptions,
	DrivePublishInput,
	DrivePublishResult,
} from '../types.js'
import {
	defaultOption,
	isBoolean,
	isString,
	optionFaultToError,
	resolveOptions,
} from '@orkestrel/contract'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { FOUNDRY_SOVEREIGN_LICENCES, FoundryError } from '@src/core'
import { ShardStore } from '../archives/ShardStore.js'
import { CatalogStore } from '../catalogs/CatalogStore.js'
import { DEFAULT_DRIVE_RELEASE_PREFIX } from '../constants.js'
import {
	readReleaseManifestFile,
	resolveZonePaths,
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

	/** Creates a `DrivePublisher` backed by the configured or default `DriveClientInterface`. */
	constructor(options?: DrivePublisherOptions) {
		const resolved = resolveOptions(
			options ?? {},
			{
				client: defaultOption(isDriveClientInterface, new GdriveClient()),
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
			})
		}
		if (!isString(input.root) || input.root.trim().length === 0) {
			throw new FoundryError('DrivePublisher requires a non-empty root directory.', {
				code: 'ARGUMENT',
			})
		}
		if (!isSealGuardInterface(input.seal)) {
			throw new FoundryError('DrivePublisher requires a valid SealGuardInterface.', {
				code: 'SEAL',
			})
		}
		if (input.dry !== undefined && !isBoolean(input.dry)) {
			throw new FoundryError('DrivePublisher dry option must be boolean.', {
				code: 'ARGUMENT',
			})
		}

		// Gate 1: Seal snapshot freshness, look-ledger parity, and path prohibition
		const beforeLedgers = input.seal.ledgers(input.ledgers)
		const sealDigest = input.seal.digest
		input.seal.snapshot()
		const paths = resolveZonePaths(input.root, input.release)
		const releaseDir = paths.sovereignDir
		input.seal.guard(releaseDir)

		// Gate 2: Manifest, sovereign zone, licence allowlist, and on-disk SHA-256 checksums
		const manifest = readReleaseManifestFile(releaseDir)
		if (manifest.release !== input.release) {
			throw new FoundryError(
				`Manifest release "${manifest.release}" does not match requested "${input.release}".`,
				{ code: 'PUBLISH' },
			)
		}
		if (manifest.zone !== 'sovereign' || !manifest.eligible) {
			throw new FoundryError(
				`Refusing non-sovereign release "${input.release}" (zone=${manifest.zone}).`,
				{ code: 'SEAL' },
			)
		}
		if (manifest.seal !== sealDigest) {
			throw new FoundryError(
				`Stale seal digest on release "${input.release}": expected ${sealDigest}, found ${manifest.seal}.`,
				{ code: 'SEAL' },
			)
		}
		verifyReleaseManifestChecksums(releaseDir, manifest)

		const catalogPath = resolve(releaseDir, manifest.catalog.path)
		input.seal.guard(catalogPath)
		const sovereignSet = new Set<string>(FOUNDRY_SOVEREIGN_LICENCES)
		const catalog = new CatalogStore({
			zone: 'sovereign',
			path: catalogPath,
			readonly: true,
		})
		try {
			catalog.open()
			const stats = catalog.stats()
			if (stats.zone !== 'sovereign') {
				throw new FoundryError(`Refusing catalog zone "${stats.zone}" for upload.`, {
					code: 'CATALOG',
				})
			}
			if (stats.seal !== sealDigest) {
				throw new FoundryError(
					`Catalog seal digest mismatch: expected ${sealDigest}, got ${stats.seal}.`,
					{ code: 'SEAL' },
				)
			}
			if (stats.rows !== manifest.totals.rows) {
				throw new FoundryError(
					`Catalog row count (${String(stats.rows)}) mismatches manifest totals (${String(manifest.totals.rows)}).`,
					{ code: 'PUBLISH' },
				)
			}
			for (const stat of stats.licences) {
				if (!sovereignSet.has(stat.licence)) {
					throw new FoundryError(
						`Disallowed non-sovereign licence "${stat.licence}" inside sovereign catalog.`,
						{ code: 'SEAL' },
					)
				}
			}
		} finally {
			catalog.close()
		}

		// Gate 3: Full text & metadata scan against sealed vault (guards zero leakage even on tampered files)
		const manifestFile = resolve(releaseDir, 'manifest.json')
		const sumsFile = resolve(releaseDir, manifest.sums)
		const attributionFile = resolve(releaseDir, manifest.attribution)
		for (const file of [manifestFile, sumsFile, attributionFile]) {
			if (!existsSync(file)) {
				throw new FoundryError(`Missing release metadata artifact "${file}".`, {
					code: 'PUBLISH',
				})
			}
			input.seal.guard(file)
			const scan = input.seal.scan(readFileSync(file, 'utf8'))
			if (!scan.clean) {
				throw new FoundryError(
					`Sealed exclusion matched in release artifact "${basename(file)}".`,
					{ code: 'SEAL', context: { match: scan.match } },
				)
			}
		}

		const shardUploads: Array<{
			readonly localPath: string
			readonly name: string
			readonly bytes: number
		}> = []
		for (const shard of manifest.shards) {
			const shardPath = resolve(releaseDir, shard.path)
			input.seal.guard(shardPath)
			for await (const row of this.#shards.read(shardPath)) {
				const scan = input.seal.scan(row.text)
				if (!scan.clean) {
					throw new FoundryError(
						`Sealed exclusion matched inside shard "${shard.path}" record "${row.record}".`,
						{ code: 'SEAL', context: { match: scan.match } },
					)
				}
			}
			shardUploads.push(
				Object.freeze({
					localPath: shardPath,
					name: basename(shardPath),
					bytes: statSync(shardPath).size,
				}),
			)
		}

		const catalogName = basename(catalogPath)
		const catalogBytes = statSync(catalogPath).size
		const sumsBytes = statSync(sumsFile).size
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
			input.seal.ledgers(input.ledgers, beforeLedgers)
			return Object.freeze({
				release: input.release,
				dry: true,
				files: totalFiles,
				bytes: totalBytes,
				seal: sealDigest,
				matched: true,
			})
		}

		// Gate 4: Upload shards, catalog, sums, attribution -> manifest.json STRICTLY LAST, then verify remote
		const prefix = input.prefix ?? DEFAULT_DRIVE_RELEASE_PREFIX
		const remoteReleasePath = `${prefix.replace(/\/+$/u, '')}/${input.release}`
		const releaseFolderId = await this.#client.mkdir(remoteReleasePath)
		const shardsFolderId = await this.#client.mkdir(`${remoteReleasePath}/shards`)
		const catalogFolderId = await this.#client.mkdir(`${remoteReleasePath}/catalog`)

		for (const shardItem of shardUploads) {
			await this.#client.upload(shardItem.localPath, shardsFolderId, shardItem.name)
		}
		await this.#client.upload(catalogPath, catalogFolderId, catalogName)
		await this.#client.upload(sumsFile, releaseFolderId, basename(sumsFile))
		await this.#client.upload(attributionFile, releaseFolderId, basename(attributionFile))
		await this.#client.upload(manifestFile, releaseFolderId, 'manifest.json')

		const [remoteRootFiles, remoteShardFiles, remoteCatalogFiles] = await Promise.all([
			this.#client.list(releaseFolderId),
			this.#client.list(shardsFolderId),
			this.#client.list(catalogFolderId),
		])

		const rootMap = new Map(remoteRootFiles.map((entry) => [entry.name, entry.bytes]))
		const shardMap = new Map(remoteShardFiles.map((entry) => [entry.name, entry.bytes]))
		const catalogMap = new Map(remoteCatalogFiles.map((entry) => [entry.name, entry.bytes]))

		for (const shardItem of shardUploads) {
			if (shardMap.get(shardItem.name) !== shardItem.bytes) {
				throw new FoundryError(`Remote verification failed for shard "${shardItem.name}".`, {
					code: 'PUBLISH',
				})
			}
		}
		if (catalogMap.get(catalogName) !== catalogBytes) {
			throw new FoundryError(`Remote verification failed for catalog "${catalogName}".`, {
				code: 'PUBLISH',
			})
		}
		if (
			rootMap.get(basename(sumsFile)) !== sumsBytes ||
			rootMap.get(basename(attributionFile)) !== attributionBytes ||
			rootMap.get('manifest.json') !== manifestBytes
		) {
			throw new FoundryError('Remote verification failed for release root artifacts.', {
				code: 'PUBLISH',
			})
		}

		input.seal.ledgers(input.ledgers, beforeLedgers)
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
}
