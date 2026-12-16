import type { Digest } from '@orkestrel/infer'
import type {
	LakeDocument,
	LakeReleaseManifest,
	LakeShard,
	LakeShardRow,
	LakeSource,
	LakeTokenCount,
} from '@src/core'
import type {
	CatalogQuarantine,
	LakeIngestInput,
	LakeIngestResult,
	LakeParquetFunction,
	LakePipelineInterface,
	LakePipelineOptions,
	LakeRawInput,
	ShardRowLocation,
	ShardStoreOptions,
} from '../types.js'
import {
	defaultOption,
	isBoolean,
	isFunction,
	isSafeInteger,
	isString,
	optionFaultToError,
	resolveOptions,
} from '@orkestrel/contract'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'
import {
	chunkFoundryText,
	computeCanonicalDigest,
	FOUNDRY_HYGIENE_VERSION,
	FOUNDRY_PII_VERSION,
	FoundryError,
	normalizeCanonicalText,
	scrubFoundryPII,
} from '@src/core'
import { ShardStore } from '../archives/ShardStore.js'
import { CatalogStore } from '../catalogs/CatalogStore.js'
import { DEFAULT_CATALOG_BATCH } from '../constants.js'
import {
	assembleChunkRecords,
	attachSpoolEntryLocation,
	buildFoundryIntake,
	buildQuarantineRecord,
	closeDescriptorSafe,
	computeFileDigestSync,
	createAsyncRowChannel,
	createStreamingDedupState,
	evaluateChunkHygiene,
	evaluateChunkSignals,
	evaluateInputLicenceZone,
	extractRawInputContent,
	iterateSpoolBatches,
	openSpoolDescriptor,
	registerStreamingDeduplication,
	resolveZonePaths,
	writeJsonLineSync,
	writeReleaseArtifacts,
} from '../helpers.js'
import { isSafeReleaseName, isSealGuardInterface } from '../validators.js'

/**
 * Streams heterogeneous raw datasets through licence, seal, PII, interpret, and dedup gates into isolated zone catalogs.
 */
export class LakePipeline implements LakePipelineInterface {
	readonly #batch: number
	readonly #shards: ShardStore
	readonly #parquet: LakeParquetFunction | undefined

	/** Creates a streaming `LakePipeline` configured with transaction batch and shard defaults. */
	constructor(options?: LakePipelineOptions) {
		const resolved = resolveOptions(
			options ?? {},
			{
				batch: defaultOption(
					(value: unknown): value is number =>
						isSafeInteger(value) && value >= 1 && value <= 50_000,
					DEFAULT_CATALOG_BATCH,
				),
				shards: defaultOption(
					(value: unknown): value is ShardStoreOptions =>
						typeof value === 'object' && value !== null,
					{},
				),
			},
			{
				door: 'LakePipeline',
				refuse: (fault) =>
					new FoundryError(optionFaultToError(fault).message, {
						code: 'ARGUMENT',
						context: { key: fault.key, reason: fault.reason },
					}),
			},
		)
		if (options?.parquet !== undefined && !isFunction(options.parquet)) {
			throw new FoundryError('LakePipeline parquet adapter must be a function.', {
				code: 'ARGUMENT',
			})
		}
		this.#batch = resolved.batch
		this.#shards = new ShardStore(resolved.shards)
		this.#parquet = options?.parquet !== undefined ? options.parquet : undefined
	}

	/** Ingests an iterable stream of raw records into zone-isolated shards and SQLite catalogs. */
	async ingest(input: LakeIngestInput): Promise<LakeIngestResult> {
		if (!isSafeReleaseName(input.release)) {
			throw new FoundryError(`Invalid release identifier "${String(input.release)}".`, {
				code: 'ARGUMENT',
			})
		}
		if (!isString(input.root) || input.root.trim().length === 0) {
			throw new FoundryError('LakePipeline.ingest requires a non-empty root directory.', {
				code: 'ARGUMENT',
			})
		}
		if (!isSealGuardInterface(input.seal)) {
			throw new FoundryError('LakePipeline.ingest requires a valid SealGuardInterface.', {
				code: 'SEAL',
			})
		}
		if (input.compress !== undefined && !isBoolean(input.compress)) {
			throw new FoundryError('LakePipeline.ingest compress option must be boolean.', {
				code: 'ARGUMENT',
			})
		}

		const beforeLedgers = input.seal.ledgers(input.ledgers)
		const sealDigest = input.seal.digest
		const paths = resolveZonePaths(input.root, input.release)
		const intake = buildFoundryIntake()
		const nowIso = new Date().toISOString()

		const tmpDir = resolve(paths.stressDir, `.tmp-ingest-${input.release}-${String(Date.now())}`)
		mkdirSync(tmpDir, { recursive: true })

		const sovSpoolPath = resolve(tmpDir, 'sovereign.ndjson')
		const adpSpoolPath = resolve(tmpDir, 'adapter.ndjson')
		const strSpoolPath = resolve(tmpDir, 'stress.ndjson')

		const sovChannel = createAsyncRowChannel<LakeShardRow>()
		const adpChannel = createAsyncRowChannel<LakeShardRow>()
		const strChannel = createAsyncRowChannel<LakeShardRow>()

		const sovSpoolFd = openSpoolDescriptor(sovSpoolPath)
		const adpSpoolFd = openSpoolDescriptor(adpSpoolPath)
		const strSpoolFd = openSpoolDescriptor(strSpoolPath)

		const writeOptsBase = {
			release: input.release,
			...(input.compress === undefined ? {} : { compress: input.compress }),
		}
		const sovShardPromise = this.#shards.write(paths.sovereignShardsDir, sovChannel.iterate(), {
			...writeOptsBase,
			zone: 'sovereign',
			prefix: `sovereign-${input.release}`,
		})
		const adpShardPromise = this.#shards.write(paths.adapterShardsDir, adpChannel.iterate(), {
			...writeOptsBase,
			zone: 'adapter',
			prefix: `adapter-${input.release}`,
		})
		const strShardPromise = this.#shards.write(paths.stressShardsDir, strChannel.iterate(), {
			...writeOptsBase,
			zone: 'stress',
			prefix: `stress-${input.release}`,
		})

		const dedupState = createStreamingDedupState()
		const counters = {
			sovereign: 0,
			sovereignTokens: 0,
			adapter: 0,
			stress: 0,
			quarantined: 0,
			duplicate: 0,
			seal: 0,
			pii: 0,
		}
		const sovSources = new Map<string, LakeSource>()
		const adpSources = new Map<string, LakeSource>()
		const strSources = new Map<string, LakeSource>()
		const quarantines: CatalogQuarantine[] = []

		const stateFlags = { channelsClosed: false, descriptorsClosed: false }
		try {
			for await (const rawItem of input.inputs) {
				const expandedItems: LakeRawInput[] = []
				if (
					rawItem.format === 'parquet' &&
					typeof rawItem.payload === 'string' &&
					this.#parquet !== undefined
				) {
					for await (const parquetRow of this.#parquet(rawItem.payload)) {
						expandedItems.push(parquetRow)
					}
				} else {
					expandedItems.push(rawItem)
				}

				for (const raw of expandedItems) {
					const licenceClass = evaluateInputLicenceZone(raw)
					if (licenceClass.zone === 'quarantine') {
						quarantines.push(
							buildQuarantineRecord(
								raw,
								'licence',
								licenceClass.reason ?? 'licence_quarantined',
								nowIso,
								raw.licence.identifier,
								raw.format,
							),
						)
						counters.quarantined += 1
						continue
					}

					if (licenceClass.zone === 'sovereign') {
						const locatorSafe = { ok: true }
						try {
							input.seal.guard(raw.source.locator)
						} catch {
							locatorSafe.ok = false
						}
						if (!locatorSafe.ok) {
							quarantines.push(
								buildQuarantineRecord(
									raw,
									'seal',
									'forbidden_locator_path',
									nowIso,
									raw.source.locator,
									raw.format,
								),
							)
							counters.seal += 1
							counters.quarantined += 1
							continue
						}
					}

					const extracted = await extractRawInputContent(raw, intake)
					if (!extracted.ok) {
						quarantines.push(
							buildQuarantineRecord(
								raw,
								extracted.stage,
								extracted.reason,
								nowIso,
								extracted.detail,
								extracted.format,
							),
						)
						counters.quarantined += 1
						continue
					}

					const sourceDigest = await computeCanonicalDigest({
						locator: raw.source.locator,
						key: raw.key,
						text: extracted.text,
					})
					const sourceId = await computeCanonicalDigest({
						name: raw.source.name,
						locator: raw.source.locator,
						licence: raw.licence.identifier.trim(),
						evidence: raw.licence.evidence,
					})
					const sourceRecord: LakeSource = Object.freeze({
						id: sourceId,
						name: raw.source.name,
						locator: raw.source.locator,
						digest: sourceDigest,
						date: raw.source.date ?? nowIso.slice(0, 10),
						publisher: raw.source.publisher ?? raw.source.name,
						licence: raw.licence.identifier.trim(),
						evidence: raw.licence.evidence,
						...(raw.licence.attribution === undefined
							? {}
							: { attribution: raw.licence.attribution }),
						...(raw.licence.compilation === undefined
							? {}
							: { compilation: raw.licence.compilation }),
						verified: raw.licence.verified ?? true,
					})

					const initialNormalized = normalizeCanonicalText(extracted.text)
					if (initialNormalized.length === 0) {
						quarantines.push(
							buildQuarantineRecord(
								raw,
								'normalize',
								'extract_empty',
								nowIso,
								undefined,
								extracted.format,
							),
						)
						counters.quarantined += 1
						continue
					}

					const isTabular = extracted.format === 'csv' || extracted.format === 'tsv'
					const piiResult = scrubFoundryPII(initialNormalized, {
						...(isTabular ? { modality: 'tabular' } : {}),
					})
					counters.pii += piiResult.replacements

					const chunks = await chunkFoundryText(piiResult.text)
					if (chunks.length === 0) {
						quarantines.push(
							buildQuarantineRecord(
								raw,
								'chunk',
								'extract_empty',
								nowIso,
								undefined,
								extracted.format,
							),
						)
						counters.quarantined += 1
						continue
					}

					for (const chunk of chunks) {
						const sealScan = input.seal.scan(chunk.text)
						if (!sealScan.clean) {
							quarantines.push(
								buildQuarantineRecord(
									raw,
									'seal',
									sealScan.match ?? 'seal_match',
									nowIso,
									sealScan.detail,
									extracted.format,
								),
							)
							counters.seal += 1
							counters.quarantined += 1
							continue
						}

						const hygiene = evaluateChunkHygiene(chunk.text)
						if (licenceClass.zone === 'sovereign' && hygiene.status === 'quarantined') {
							quarantines.push(
								buildQuarantineRecord(
									raw,
									'hygiene',
									'hygiene_quarantined',
									nowIso,
									`findings=${String(hygiene.total)}`,
									extracted.format,
								),
							)
							counters.quarantined += 1
							continue
						}

						const isDup = registerStreamingDeduplication(dedupState, chunk.digest, chunk.text)
						if (isDup) {
							counters.duplicate += 1
							continue
						}

						const targetZone =
							licenceClass.zone === 'sovereign' && hygiene.status !== 'clean'
								? 'stress'
								: licenceClass.zone
						const targetEligible = targetZone === 'sovereign'

						const exactTokens =
							input.tokenizer !== undefined
								? Math.max(1, input.tokenizer.instance.encode(chunk.text).length)
								: undefined
						const tokenCount = exactTokens ?? Math.max(1, Math.ceil(chunk.text.length / 4))
						const tokenMode = exactTokens !== undefined ? 'exact' : 'estimated'

						const signals = evaluateChunkSignals(
							raw,
							extracted.format,
							chunk.text,
							extracted.layout,
						)
						const assembled = await assembleChunkRecords({
							raw,
							sourceRecord,
							format: extracted.format,
							zone: targetZone,
							eligible: targetEligible,
							sealedDigest: sealDigest,
							cleanedText: chunk.text,
							chunkIndex: chunk.index,
							chunkCount: chunk.count,
							chunkDigest: chunk.digest,
							parentDigest: sourceDigest,
							piiReplacements: piiResult.replacements,
							hygiene,
							signals,
							tokenCount,
							tokenMode,
							...(input.tokenizer === undefined ? {} : { tokenizerDigest: input.tokenizer.digest }),
							nowIso,
						})

						const tokenEntry: LakeTokenCount | undefined =
							input.tokenizer === undefined
								? undefined
								: Object.freeze({
										record: assembled.document.id,
										tokenizer: input.tokenizer.digest,
										tokens: tokenCount,
										date: nowIso,
									})
						const spoolPayload = {
							document: assembled.document,
							characters: chunk.text.length,
							...(tokenEntry === undefined ? {} : { tokenCount: tokenEntry }),
						}

						if (targetZone === 'sovereign') {
							sovSources.set(sourceRecord.id, sourceRecord)
							sovChannel.push(assembled.shardRow)
							writeJsonLineSync(sovSpoolFd, spoolPayload)
							counters.sovereign += 1
							counters.sovereignTokens += tokenCount
						} else if (targetZone === 'adapter') {
							adpSources.set(sourceRecord.id, sourceRecord)
							adpChannel.push(assembled.shardRow)
							writeJsonLineSync(adpSpoolFd, spoolPayload)
							counters.adapter += 1
						} else {
							strSources.set(sourceRecord.id, sourceRecord)
							strChannel.push(assembled.shardRow)
							writeJsonLineSync(strSpoolFd, spoolPayload)
							counters.stress += 1
						}
					}
				}
			}

			closeDescriptorSafe(sovSpoolFd)
			closeDescriptorSafe(adpSpoolFd)
			closeDescriptorSafe(strSpoolFd)
			stateFlags.descriptorsClosed = true

			sovChannel.finish()
			adpChannel.finish()
			strChannel.finish()
			stateFlags.channelsClosed = true

			const [sovShardsRes, adpShardsRes, strShardsRes] = await Promise.all([
				sovShardPromise,
				adpShardPromise,
				strShardPromise,
			])

			const versionUpdate = {
				seal: sealDigest,
				versions: { pii: FOUNDRY_PII_VERSION, hygiene: FOUNDRY_HYGIENE_VERSION },
			}

			const manifestResult: { value: LakeReleaseManifest | undefined } = { value: undefined }
			if (counters.sovereign > 0) {
				const sovCatalog = new CatalogStore({
					zone: 'sovereign',
					path: paths.sovereignCatalogPath,
				})
				try {
					sovCatalog.open()
					await this.#flushZoneCatalog(
						sovCatalog,
						sovSpoolPath,
						[...sovSources.values()],
						sovShardsRes.shards,
						sovShardsRes.locations,
					)
					sovCatalog.stamp(versionUpdate)
					sovCatalog.compact()
				} finally {
					sovCatalog.close()
				}

				const rawBytes = sovShardsRes.shards.reduce((acc, s) => acc + s.bytes.raw, 0)
				const compressedBytes = sovShardsRes.shards.reduce((acc, s) => acc + s.bytes.compressed, 0)
				const catalogDigest: Digest = computeFileDigestSync(paths.sovereignCatalogPath)
				const manifest: LakeReleaseManifest = Object.freeze({
					version: 1,
					release: input.release,
					zone: 'sovereign',
					eligible: true,
					seal: sealDigest,
					versions: Object.freeze({
						pii: FOUNDRY_PII_VERSION,
						hygiene: FOUNDRY_HYGIENE_VERSION,
					}),
					created: nowIso,
					totals: Object.freeze({
						rows: counters.sovereign,
						tokens: counters.sovereignTokens,
						raw: rawBytes,
						compressed: compressedBytes,
					}),
					shards: sovShardsRes.shards,
					catalog: Object.freeze({
						path: 'catalog/sovereign-lake.sqlite',
						digest: catalogDigest,
					}),
					sums: 'SHA256SUMS',
					attribution: 'attribution.csv',
				})
				writeReleaseArtifacts(paths.sovereignDir, manifest, [...sovSources.values()])
				manifestResult.value = manifest
			} else if (existsSync(paths.sovereignShardsDir)) {
				rmSync(paths.sovereignShardsDir, { recursive: true, force: true })
			}

			if (counters.adapter > 0) {
				const adpCatalog = new CatalogStore({
					zone: 'adapter',
					path: paths.adapterCatalogPath,
				})
				try {
					adpCatalog.open()
					await this.#flushZoneCatalog(
						adpCatalog,
						adpSpoolPath,
						[...adpSources.values()],
						adpShardsRes.shards,
						adpShardsRes.locations,
					)
					adpCatalog.stamp(versionUpdate)
					adpCatalog.compact()
				} finally {
					adpCatalog.close()
				}
			}

			if (counters.stress > 0 || quarantines.length > 0) {
				const strCatalog = new CatalogStore({
					zone: 'stress',
					path: paths.stressCatalogPath,
				})
				try {
					strCatalog.open()
					if (counters.stress > 0) {
						await this.#flushZoneCatalog(
							strCatalog,
							strSpoolPath,
							[...strSources.values()],
							strShardsRes.shards,
							strShardsRes.locations,
						)
					}
					if (quarantines.length > 0) {
						strCatalog.quarantine(quarantines)
					}
					strCatalog.stamp(versionUpdate)
					strCatalog.compact()
				} finally {
					strCatalog.close()
				}
			}

			input.seal.ledgers(input.ledgers, beforeLedgers)
			return Object.freeze({
				release: input.release,
				...(manifestResult.value === undefined ? {} : { sovereign: manifestResult.value }),
				counts: Object.freeze({
					sovereign: counters.sovereign,
					adapter: counters.adapter,
					stress: counters.stress,
					quarantined: counters.quarantined,
					duplicate: counters.duplicate,
					seal: counters.seal,
					pii: counters.pii,
				}),
			})
		} catch (error) {
			if (!stateFlags.descriptorsClosed) {
				try {
					closeDescriptorSafe(sovSpoolFd)
				} catch {
					// Ignore close cleanup failure
				}
				try {
					closeDescriptorSafe(adpSpoolFd)
				} catch {
					// Ignore close cleanup failure
				}
				try {
					closeDescriptorSafe(strSpoolFd)
				} catch {
					// Ignore close cleanup failure
				}
			}
			if (!stateFlags.channelsClosed) {
				sovChannel.fail(error)
				adpChannel.fail(error)
				strChannel.fail(error)
				await Promise.allSettled([sovShardPromise, adpShardPromise, strShardPromise])
			}
			throw error
		} finally {
			rmSync(tmpDir, { recursive: true, force: true })
		}
	}

	async #flushZoneCatalog(
		catalog: CatalogStore,
		spoolPath: string,
		sources: readonly LakeSource[],
		shards: readonly LakeShard[],
		locations: readonly ShardRowLocation[],
	): Promise<void> {
		const cursor = { offset: 0, seededMeta: false }
		for await (const rawBatch of iterateSpoolBatches(spoolPath, this.#batch)) {
			const documents: LakeDocument[] = []
			const counts: LakeTokenCount[] = []
			for (const entry of rawBatch) {
				const loc = locations[cursor.offset]
				cursor.offset += 1
				if (loc === undefined) continue
				const hydrated = attachSpoolEntryLocation(entry, loc)
				if (hydrated === undefined) continue
				documents.push(hydrated.document)
				if (hydrated.count !== undefined) counts.push(hydrated.count)
			}
			catalog.insert({
				sources: cursor.seededMeta ? [] : sources,
				shards: cursor.seededMeta ? [] : shards,
				documents,
				...(counts.length === 0 ? {} : { counts }),
			})
			cursor.seededMeta = true
		}
		if (!cursor.seededMeta && (sources.length > 0 || shards.length > 0)) {
			catalog.insert({ sources, shards, documents: [] })
		}
	}
}
