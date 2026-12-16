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
	ShardRowLocation,
} from '../types.js'
import {
	defaultOption,
	isBoolean,
	isString,
	optionalOption,
	optionFaultToError,
	resolveOptions,
} from '@orkestrel/contract'
import { parseLayoutProvenance } from '@orkestrel/markdown'
import { checkRowProvenance } from '@orkestrel/train'
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, openSync, renameSync, rmSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import {
	chunkFoundryText,
	classifyFoundryLicence,
	computeCanonicalDigest,
	FOUNDRY_HYGIENE_VERSION,
	FOUNDRY_PII_VERSION,
	FoundryError,
	isFoundryError,
	normalizeCanonicalText,
	scrubFoundryPII,
} from '@src/core'
import { ShardStore } from '../archives/ShardStore.js'
import { CatalogStore } from '../catalogs/CatalogStore.js'
import { DEFAULT_CATALOG_BATCH, DEFAULT_CHANNEL_HIGH_WATER } from '../constants.js'
import {
	assembleChunkRecords,
	attachSpoolEntryLocation,
	buildFoundryIntake,
	buildLakeFeedRow,
	buildQuarantineRecord,
	computeFileDigestSync,
	createAsyncRowChannel,
	createStreamingDedupIndex,
	evaluateChunkHygiene,
	evaluateChunkSignals,
	extractRawInputContent,
	iterateExpandedRawInputs,
	iterateSpoolBatches,
	resolveZonePaths,
	writeJsonLineSync,
	writeReleaseArtifacts,
} from '../helpers.js'
import {
	isCatalogBatchSize,
	isLakeLicenceProof,
	isLakeParquetFunction,
	isSafeReleaseName,
	isSealGuardInterface,
	isShardStoreOptions,
} from '../validators.js'

/**
 * Streams heterogeneous raw datasets through licence, seal, PII, interpret, and dedup gates into isolated zone catalogs.
 */
export class LakePipeline implements LakePipelineInterface {
	readonly #batch: number
	readonly #shards: ShardStore
	readonly #parquet: LakeParquetFunction | undefined

	/** Creates a streaming ingestion pipeline configured with batch size, shard, and Parquet options. */
	constructor(options?: LakePipelineOptions) {
		const resolved = resolveOptions(
			options ?? {},
			{
				batch: defaultOption(isCatalogBatchSize, DEFAULT_CATALOG_BATCH),
				shards: defaultOption(isShardStoreOptions, {}),
				parquet: optionalOption(isLakeParquetFunction),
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
		this.#batch = resolved.batch
		this.#shards = new ShardStore(resolved.shards)
		this.#parquet = resolved.parquet
	}

	/** Ingests raw records into isolated zone catalogs and writes an immutable release atomically. */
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

		const paths = resolveZonePaths(input.root, input.release)
		if (existsSync(paths.sovereignDir)) {
			throw new FoundryError(
				`Release "${input.release}" already exists at "${paths.sovereignDir}"; immutable releases cannot be overwritten.`,
				{ code: 'PUBLISH', context: { release: input.release } },
			)
		}

		const beforeLedgers = input.seal.ledgers(input.ledgers)
		const sealDigest = input.seal.digest
		const intake = buildFoundryIntake()
		const nowIso = new Date().toISOString()

		const runNonce = `${String(Date.now())}-${randomUUID().slice(0, 8)}`
		const tmpDir = resolve(paths.stressDir, `.tmp-ingest-${input.release}-${runNonce}`)
		const sovereignStageDir = resolve(
			dirname(paths.sovereignDir),
			`.tmp-${input.release}-${runNonce}`,
		)
		const sovereignStageShardsDir = resolve(sovereignStageDir, 'shards')
		const sovereignStageCatalogPath = resolve(sovereignStageDir, 'catalog', 'sovereign-lake.sqlite')
		mkdirSync(tmpDir, { recursive: true })
		mkdirSync(sovereignStageShardsDir, { recursive: true })

		const sovSpoolPath = resolve(tmpDir, 'sovereign.ndjson')
		const adpSpoolPath = resolve(tmpDir, 'adapter.ndjson')
		const strSpoolPath = resolve(tmpDir, 'stress.ndjson')

		const sovChannel = createAsyncRowChannel<LakeShardRow>(DEFAULT_CHANNEL_HIGH_WATER)
		const adpChannel = createAsyncRowChannel<LakeShardRow>(DEFAULT_CHANNEL_HIGH_WATER)
		const strChannel = createAsyncRowChannel<LakeShardRow>(DEFAULT_CHANNEL_HIGH_WATER)

		const spoolFds = {
			sov: { fd: openSync(sovSpoolPath, 'w'), closed: false },
			adp: { fd: openSync(adpSpoolPath, 'w'), closed: false },
			str: { fd: openSync(strSpoolPath, 'w'), closed: false },
		}

		const writeOptsBase = {
			release: input.release,
			...(input.compress === undefined ? {} : { compress: input.compress }),
		}
		const sovShardPromise = this.#shards
			.write(sovereignStageShardsDir, sovChannel.iterate(), {
				...writeOptsBase,
				zone: 'sovereign',
				prefix: `sovereign-${input.release}`,
			})
			.catch((error: unknown) => {
				sovChannel.fail(error)
				throw error
			})
		const adpShardPromise = this.#shards
			.write(paths.adapterShardsDir, adpChannel.iterate(), {
				...writeOptsBase,
				zone: 'adapter',
				prefix: `adapter-${input.release}`,
			})
			.catch((error: unknown) => {
				adpChannel.fail(error)
				throw error
			})
		const strShardPromise = this.#shards
			.write(paths.stressShardsDir, strChannel.iterate(), {
				...writeOptsBase,
				zone: 'stress',
				prefix: `stress-${input.release}`,
			})
			.catch((error: unknown) => {
				strChannel.fail(error)
				throw error
			})

		const dedupIndex = createStreamingDedupIndex(resolve(tmpDir, 'dedup-scratch.sqlite'))
		const locatorGuardCache = new Map<string, boolean>()
		const counters = {
			sovereign: 0,
			sovereignTokens: 0,
			adapter: 0,
			stress: 0,
			quarantined: 0,
			duplicate: 0,
			seal: 0,
			pii: 0,
			quarantinesWritten: 0,
		}
		const sovSourceHashers = new Map<
			Digest,
			{ readonly template: LakeSource; readonly hasher: ReturnType<typeof createHash> }
		>()
		const adpSourceHashers = new Map<
			Digest,
			{ readonly template: LakeSource; readonly hasher: ReturnType<typeof createHash> }
		>()
		const strSourceHashers = new Map<
			Digest,
			{ readonly template: LakeSource; readonly hasher: ReturnType<typeof createHash> }
		>()
		const quarantineBuffer: CatalogQuarantine[] = []
		const stressCatalog = new CatalogStore({
			zone: 'stress',
			path: paths.stressCatalogPath,
		})
		const stateFlags = {
			channelsClosed: false,
			stressOpen: false,
		}

		try {
			for await (const raw of iterateExpandedRawInputs(input.inputs, this.#parquet)) {
				if (!isLakeLicenceProof(raw.licence.proof)) {
					this.#recordQuarantine(
						buildQuarantineRecord(
							raw,
							'licence',
							'licence_missing_proof',
							nowIso,
							raw.licence.identifier,
							raw.format,
						),
						quarantineBuffer,
						stressCatalog,
						counters,
						stateFlags,
					)
					continue
				}

				const licenceClass = classifyFoundryLicence({
					identifier: raw.licence.identifier,
					evidence: raw.licence.evidence,
					...(raw.licence.attribution === undefined
						? {}
						: { attribution: raw.licence.attribution }),
					verified: raw.licence.verified === true,
				})
				if (licenceClass.zone === 'quarantine') {
					this.#recordQuarantine(
						buildQuarantineRecord(
							raw,
							'licence',
							licenceClass.reason ?? 'licence_quarantined',
							nowIso,
							raw.licence.identifier,
							raw.format,
						),
						quarantineBuffer,
						stressCatalog,
						counters,
						stateFlags,
					)
					continue
				}

				if (licenceClass.zone === 'sovereign') {
					const isUrlLocator = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//u.test(raw.source.locator)
					if (!isUrlLocator) {
						const cached = locatorGuardCache.get(raw.source.locator)
						const allowed = { ok: cached ?? true }
						if (cached === undefined) {
							try {
								input.seal.guard(raw.source.locator)
								locatorGuardCache.set(raw.source.locator, true)
							} catch (error) {
								if (isFoundryError(error) && error.code === 'SEAL') {
									allowed.ok = false
									locatorGuardCache.set(raw.source.locator, false)
								} else {
									throw error
								}
							}
						}
						if (!allowed.ok) {
							counters.seal += 1
							this.#recordQuarantine(
								buildQuarantineRecord(
									raw,
									'seal',
									'forbidden_locator_path',
									nowIso,
									raw.source.locator,
									raw.format,
								),
								quarantineBuffer,
								stressCatalog,
								counters,
								stateFlags,
							)
							continue
						}
					}
				}

				const extracted = await extractRawInputContent(raw, intake)
				if (!extracted.ok) {
					this.#recordQuarantine(
						buildQuarantineRecord(
							raw,
							extracted.stage,
							extracted.reason,
							nowIso,
							extracted.detail,
							extracted.format,
						),
						quarantineBuffer,
						stressCatalog,
						counters,
						stateFlags,
					)
					continue
				}

				const initialNormalized = normalizeCanonicalText(extracted.text)
				if (initialNormalized.length === 0) {
					this.#recordQuarantine(
						buildQuarantineRecord(
							raw,
							'normalize',
							'extract_empty',
							nowIso,
							undefined,
							extracted.format,
						),
						quarantineBuffer,
						stressCatalog,
						counters,
						stateFlags,
					)
					continue
				}

				const preScrubSeal = input.seal.scan(initialNormalized)
				if (!preScrubSeal.clean) {
					counters.seal += 1
					this.#recordQuarantine(
						buildQuarantineRecord(
							raw,
							'seal',
							preScrubSeal.match ?? 'seal_match',
							nowIso,
							preScrubSeal.detail,
							extracted.format,
						),
						quarantineBuffer,
						stressCatalog,
						counters,
						stateFlags,
					)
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
				const sourceTemplate: LakeSource = Object.freeze({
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
					verified: raw.licence.verified === true,
				})

				const isTabular = extracted.format === 'csv' || extracted.format === 'tsv'
				const piiResult = scrubFoundryPII(initialNormalized, {
					...(isTabular ? { modality: 'tabular' } : {}),
				})
				counters.pii += piiResult.replacements

				const chunks = await chunkFoundryText(piiResult.text)
				if (chunks.length === 0) {
					this.#recordQuarantine(
						buildQuarantineRecord(
							raw,
							'chunk',
							'extract_empty',
							nowIso,
							undefined,
							extracted.format,
						),
						quarantineBuffer,
						stressCatalog,
						counters,
						stateFlags,
					)
					continue
				}

				for (const chunk of chunks) {
					const sealScan = input.seal.scan(chunk.text)
					if (!sealScan.clean) {
						counters.seal += 1
						this.#recordQuarantine(
							buildQuarantineRecord(
								raw,
								'seal',
								sealScan.match ?? 'seal_match',
								nowIso,
								sealScan.detail,
								extracted.format,
							),
							quarantineBuffer,
							stressCatalog,
							counters,
							stateFlags,
						)
						continue
					}

					const hygiene = evaluateChunkHygiene(chunk.text, extracted.format)
					if (licenceClass.zone === 'sovereign' && hygiene.status === 'quarantined') {
						this.#recordQuarantine(
							buildQuarantineRecord(
								raw,
								'hygiene',
								'hygiene_quarantined',
								nowIso,
								`findings=${String(hygiene.total)}`,
								extracted.format,
							),
							quarantineBuffer,
							stressCatalog,
							counters,
							stateFlags,
						)
						continue
					}

					const dedupDecision = dedupIndex.classify(chunk.digest, chunk.text)
					if (dedupDecision.duplicate) {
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

					const [chunkLayout] = parseLayoutProvenance(
						extracted.format === 'code' ? chunk.text.slice(0, 8192) : chunk.text,
					)
					const signals = evaluateChunkSignals(raw, extracted.format, chunk.text, chunkLayout)
					const assembled = await assembleChunkRecords({
						raw,
						sourceRecord: sourceTemplate,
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

					if (!dedupIndex.claim(assembled.document.id)) {
						counters.duplicate += 1
						continue
					}
					checkRowProvenance(buildLakeFeedRow(assembled.shardRow).provenance)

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

					const sourceMap =
						targetZone === 'sovereign'
							? sovSourceHashers
							: targetZone === 'adapter'
								? adpSourceHashers
								: strSourceHashers
					const existingSourceAcc = sourceMap.get(sourceTemplate.id)
					if (existingSourceAcc !== undefined) {
						existingSourceAcc.hasher.update(`${raw.key}\0${chunk.digest}\n`, 'utf8')
					} else {
						const createdAcc = {
							template: sourceTemplate,
							hasher: createHash('sha256'),
						}
						createdAcc.hasher.update(`${raw.key}\0${chunk.digest}\n`, 'utf8')
						sourceMap.set(sourceTemplate.id, createdAcc)
					}

					if (targetZone === 'sovereign') {
						await sovChannel.push(assembled.shardRow)
						writeJsonLineSync(spoolFds.sov.fd, spoolPayload)
						counters.sovereign += 1
						counters.sovereignTokens += tokenCount
					} else if (targetZone === 'adapter') {
						await adpChannel.push(assembled.shardRow)
						writeJsonLineSync(spoolFds.adp.fd, spoolPayload)
						counters.adapter += 1
					} else {
						await strChannel.push(assembled.shardRow)
						writeJsonLineSync(spoolFds.str.fd, spoolPayload)
						counters.stress += 1
					}
				}
			}

			for (const handle of [spoolFds.sov, spoolFds.adp, spoolFds.str]) {
				if (!handle.closed) {
					closeSync(handle.fd)
					handle.closed = true
				}
			}

			sovChannel.close()
			adpChannel.close()
			strChannel.close()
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

			const sovSources = this.#finalizeSources(sovSourceHashers)
			const adpSources = this.#finalizeSources(adpSourceHashers)
			const strSources = this.#finalizeSources(strSourceHashers)

			const manifestResult: { value: LakeReleaseManifest | undefined } = { value: undefined }
			if (counters.sovereign > 0) {
				const sovCatalog = new CatalogStore({
					zone: 'sovereign',
					path: sovereignStageCatalogPath,
				})
				try {
					sovCatalog.open()
					await this.#flushZoneCatalog(
						sovCatalog,
						sovSpoolPath,
						sovSources,
						sovShardsRes.shards,
						sovShardsRes.locations,
					)
					sovCatalog.stamp(versionUpdate)
					sovCatalog.compact()
				} finally {
					sovCatalog.close()
				}

				if (input.seal.digest !== sealDigest) {
					throw new FoundryError('Seal digest changed while ingest was in flight.', {
						code: 'SEAL',
					})
				}

				const rawBytes = sovShardsRes.shards.reduce((acc, s) => acc + s.bytes.raw, 0)
				const compressedBytes = sovShardsRes.shards.reduce((acc, s) => acc + s.bytes.compressed, 0)
				const catalogDigest: Digest = computeFileDigestSync(sovereignStageCatalogPath)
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
				writeReleaseArtifacts(sovereignStageDir, manifest, sovSources)
				input.seal.ledgers(input.ledgers, beforeLedgers)
				mkdirSync(dirname(paths.sovereignDir), { recursive: true })
				renameSync(sovereignStageDir, paths.sovereignDir)
				manifestResult.value = manifest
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
						adpSources,
						adpShardsRes.shards,
						adpShardsRes.locations,
					)
					adpCatalog.stamp(versionUpdate)
					adpCatalog.compact()
				} finally {
					adpCatalog.close()
				}
			}

			if (counters.stress > 0 || quarantineBuffer.length > 0 || counters.quarantinesWritten > 0) {
				try {
					if (!stateFlags.stressOpen) {
						stressCatalog.open()
						stateFlags.stressOpen = true
					}
					if (counters.stress > 0) {
						await this.#flushZoneCatalog(
							stressCatalog,
							strSpoolPath,
							strSources,
							strShardsRes.shards,
							strShardsRes.locations,
						)
					}
					if (quarantineBuffer.length > 0) {
						counters.quarantinesWritten += stressCatalog.quarantine(
							quarantineBuffer.splice(0, quarantineBuffer.length),
						)
					}
					stressCatalog.stamp(versionUpdate)
					stressCatalog.compact()
				} finally {
					if (stateFlags.stressOpen) {
						stressCatalog.close()
						stateFlags.stressOpen = false
					}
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
			if (!stateFlags.channelsClosed) {
				sovChannel.fail(error)
				adpChannel.fail(error)
				strChannel.fail(error)
				await Promise.allSettled([sovShardPromise, adpShardPromise, strShardPromise])
			}
			throw error
		} finally {
			for (const handle of [spoolFds.sov, spoolFds.adp, spoolFds.str]) {
				if (!handle.closed) {
					closeSync(handle.fd)
					handle.closed = true
				}
			}
			if (stateFlags.stressOpen) {
				stressCatalog.close()
				stateFlags.stressOpen = false
			}
			dedupIndex.close()
			rmSync(sovereignStageDir, { recursive: true, force: true })
			rmSync(tmpDir, { recursive: true, force: true })
		}
	}

	#recordQuarantine(
		entry: CatalogQuarantine,
		quarantineBuffer: CatalogQuarantine[],
		stressCatalog: CatalogStore,
		counters: { quarantined: number; quarantinesWritten: number },
		stateFlags: { stressOpen: boolean },
	): void {
		quarantineBuffer.push(entry)
		counters.quarantined += 1
		if (quarantineBuffer.length >= this.#batch) {
			if (!stateFlags.stressOpen) {
				stressCatalog.open()
				stateFlags.stressOpen = true
			}
			counters.quarantinesWritten += stressCatalog.quarantine(
				quarantineBuffer.splice(0, quarantineBuffer.length),
			)
		}
	}

	#finalizeSources(
		accumulators: ReadonlyMap<
			Digest,
			{ readonly template: LakeSource; readonly hasher: ReturnType<typeof createHash> }
		>,
	): readonly LakeSource[] {
		const finalized: LakeSource[] = []
		for (const entry of accumulators.values()) {
			finalized.push(
				Object.freeze({
					...entry.template,
					digest: entry.hasher.digest('hex'),
				}),
			)
		}
		return Object.freeze(finalized)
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
				if (loc === undefined) {
					throw new FoundryError(
						`Spool exceeded written shard locations count (${String(locations.length)}).`,
						{ code: 'ARCHIVE' },
					)
				}
				const hydrated = attachSpoolEntryLocation(entry, loc)
				documents.push(hydrated.document)
				if (hydrated.count !== undefined) counts.push(hydrated.count)
			}
			const insertResult = catalog.insert({
				sources: cursor.seededMeta ? [] : sources,
				shards: cursor.seededMeta ? [] : shards,
				documents,
				...(counts.length === 0 ? {} : { counts }),
			})
			if (catalog.zone === 'sovereign' && insertResult.skipped > 0) {
				throw new FoundryError(
					`Sovereign catalog unexpectedly skipped ${String(insertResult.skipped)} records during atomic flush.`,
					{ code: 'CATALOG' },
				)
			}
			cursor.seededMeta = true
		}
		if (cursor.offset !== locations.length) {
			throw new FoundryError(
				`Spool row count (${String(cursor.offset)}) does not match shard locations (${String(locations.length)}).`,
				{ code: 'ARCHIVE' },
			)
		}
		if (!cursor.seededMeta && (sources.length > 0 || shards.length > 0)) {
			catalog.insert({ sources, shards, documents: [] })
		}
	}
}
