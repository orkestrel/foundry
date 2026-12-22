import type { Digest, TokenizerInterface } from '@orkestrel/infer'
import type { IntakeInterface } from '@orkestrel/intake'
import type { LakeSignalMode, LakeSource, PIIScrubResult } from '@src/core'
import type {
	CatalogQuarantine,
	LakeCleanChunk,
	LakeCleanResult,
	LakeCleanerInterface,
	LakeCleanerOptions,
	LakeRawInput,
	SealCheckResult,
	SealGuardInterface,
} from '../types.js'
import {
	attempt,
	defaultOption,
	isBoolean,
	isString,
	optionalOption,
	optionFaultToError,
	requiredOption,
	resolveOptions,
} from '@orkestrel/contract'
import { checkRowProvenance } from '@orkestrel/train'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import {
	classifyFoundryLicence,
	FOUNDRY_ZERO_DIGEST,
	FoundryError,
	isFoundryDateString,
	isFoundryDigestString,
	isFoundryError,
	isFoundryOrigin,
	isLakeSignalMode,
	normalizeUSGovEvidence,
	scrubFoundryPII,
} from '@src/core'
import {
	assembleChunkRecords,
	buildFoundryIntake,
	buildLakeFeedRow,
	buildQuarantineRecord,
	chunkFoundryTextSync,
	computeCanonicalDigestSync,
	computeFastMinHashFromWords,
	evaluateChunkHygiene,
	evaluateChunkSignals,
	extractCachedNormalizedWords,
	extractRawInputContent,
} from '../helpers.js'
import {
	isIntakeObject,
	isLakeCleanPrior,
	isLakeLicenceProof,
	isNonEmptyInputString,
	isSealGuardInterface,
	isTokenizerBinding,
} from '../validators.js'

/**
 * Cleans, scrubs, screens, chunks, and hashes individual raw corpus records against an active `SealGuard`.
 *
 * @example
 * ```ts
 * import { LakeCleaner } from './LakeCleaner.js'
 *
 * const cleaner = new LakeCleaner({ seal, digest: seal.digest, now: new Date().toISOString() })
 * ```
 */
export class LakeCleaner implements LakeCleanerInterface {
	readonly #seal: SealGuardInterface
	readonly #digest: Digest
	readonly #now: string
	readonly #intake: IntakeInterface
	readonly #tokenizer:
		| { readonly instance: TokenizerInterface; readonly digest: Digest }
		| undefined
	readonly #signals: LakeSignalMode
	readonly #reuse: boolean
	readonly #sourceCache = new Map<string, Digest>()
	readonly #locatorCache = new Map<string, boolean>()
	readonly #metaSealCache = new Map<string, SealCheckResult>()
	readonly #metaPIICache = new Map<string, PIIScrubResult>()

	/** Creates a reusable single-record cleaner bound to a vault snapshot digest and intake router. */
	constructor(options: LakeCleanerOptions) {
		const resolved = resolveOptions(
			options,
			{
				seal: requiredOption(isSealGuardInterface),
				digest: requiredOption(isFoundryDigestString),
				now: requiredOption(isNonEmptyInputString),
				intake: optionalOption(isIntakeObject),
				tokenizer: optionalOption(isTokenizerBinding),
				signals: defaultOption(isLakeSignalMode, 'full'),
				reuse: defaultOption(isBoolean, false),
			},
			{
				door: 'LakeCleaner',
				refuse: (fault) =>
					new FoundryError(optionFaultToError(fault).message, {
						code: 'ARGUMENT',
						context: { key: fault.key, reason: fault.reason },
					}),
			},
		)
		this.#seal = resolved.seal
		this.#digest = resolved.digest
		this.#now = resolved.now
		this.#intake = resolved.intake ?? buildFoundryIntake()
		this.#tokenizer = resolved.tokenizer
		this.#signals = resolved.signals
		this.#reuse = resolved.reuse
	}

	/** Executes all licence, seal, extraction, PII, hygiene, layout, and signature gates on one raw input. */
	async clean(raw: LakeRawInput): Promise<LakeCleanResult> {
		const prior = this.#reuse ? raw.prior : undefined
		if (prior !== undefined && !isLakeCleanPrior(prior)) {
			throw new FoundryError('LakeCleaner.clean requires a well-formed LakeCleanPrior.', {
				code: 'ARGUMENT',
				context: { key: 'prior' },
			})
		}
		if (!isString(raw.key) || raw.key.trim().length === 0) {
			return Object.freeze({
				chunks: [],
				quarantines: [
					buildQuarantineRecord(raw, 'key', 'invalid_record_key', this.#now, undefined, raw.format),
				],
				seal: 0,
				pii: 0,
			})
		}
		if (!isString(raw.source.name) || raw.source.name.trim().length === 0) {
			return Object.freeze({
				chunks: [],
				quarantines: [
					buildQuarantineRecord(
						raw,
						'source',
						'invalid_source_name',
						this.#now,
						undefined,
						raw.format,
					),
				],
				seal: 0,
				pii: 0,
			})
		}
		if (raw.domain !== undefined && (!isString(raw.domain) || raw.domain.trim().length === 0)) {
			return Object.freeze({
				chunks: [],
				quarantines: [
					buildQuarantineRecord(
						raw,
						'taxonomy',
						'invalid_empty_domain',
						this.#now,
						undefined,
						raw.format,
					),
				],
				seal: 0,
				pii: 0,
			})
		}
		if (
			raw.language !== undefined &&
			(!isString(raw.language) || raw.language.trim().length === 0)
		) {
			return Object.freeze({
				chunks: [],
				quarantines: [
					buildQuarantineRecord(
						raw,
						'taxonomy',
						'invalid_empty_language',
						this.#now,
						undefined,
						raw.format,
					),
				],
				seal: 0,
				pii: 0,
			})
		}
		if (!isFoundryOrigin(raw.origin)) {
			return Object.freeze({
				chunks: [],
				quarantines: [
					buildQuarantineRecord(
						raw,
						'provenance',
						raw.origin === undefined ? 'missing_origin' : 'invalid_origin',
						this.#now,
						undefined,
						raw.format,
					),
				],
				seal: 0,
				pii: 0,
			})
		}
		if (!isLakeLicenceProof(raw.licence.proof)) {
			return Object.freeze({
				chunks: [],
				quarantines: [
					buildQuarantineRecord(
						raw,
						'licence',
						'licence_missing_proof',
						this.#now,
						raw.licence.identifier,
						raw.format,
					),
				],
				seal: 0,
				pii: 0,
			})
		}

		const licenceClass = classifyFoundryLicence({
			identifier: raw.licence.identifier,
			evidence: raw.licence.evidence,
			...(raw.licence.attribution === undefined ? {} : { attribution: raw.licence.attribution }),
			verified: raw.licence.verified === true,
		})
		if (licenceClass.zone === 'quarantine') {
			return Object.freeze({
				chunks: [],
				quarantines: [
					buildQuarantineRecord(
						raw,
						'licence',
						licenceClass.reason ?? 'licence_quarantined',
						this.#now,
						raw.licence.identifier,
						raw.format,
					),
				],
				seal: 0,
				pii: 0,
			})
		}

		const matchedMetaSeal = this.#findMetadataSealMatch(raw)
		if (matchedMetaSeal !== undefined) {
			return Object.freeze({
				chunks: [],
				quarantines: [
					buildQuarantineRecord(
						raw,
						'seal',
						matchedMetaSeal.match ?? 'seal_match',
						this.#now,
						matchedMetaSeal.detail,
						raw.format,
					),
				],
				seal: 1,
				pii: 0,
			})
		}

		if (licenceClass.zone === 'sovereign') {
			const isFileURL = /^file:/iu.test(raw.source.locator)
			const isURLLocator = !isFileURL && /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//u.test(raw.source.locator)
			const guardTargetOutcome = isFileURL
				? attempt(() => fileURLToPath(raw.source.locator))
				: ({ success: true, value: raw.source.locator } as const)
			if (!guardTargetOutcome.success) {
				return Object.freeze({
					chunks: [],
					quarantines: [
						buildQuarantineRecord(
							raw,
							'locator',
							'invalid_file_locator',
							this.#now,
							raw.source.locator,
							raw.format,
						),
					],
					seal: 0,
					pii: 0,
				})
			}
			if (
				!isURLLocator &&
				!this.#passesLocatorGuard(raw.source.locator, guardTargetOutcome.value)
			) {
				return Object.freeze({
					chunks: [],
					quarantines: [
						buildQuarantineRecord(
							raw,
							'seal',
							'forbidden_locator_path',
							this.#now,
							raw.source.locator,
							raw.format,
						),
					],
					seal: 1,
					pii: 0,
				})
			}
		}

		const extracted = await extractRawInputContent(raw, this.#intake, { layout: false })
		if (!extracted.ok) {
			return Object.freeze({
				chunks: [],
				quarantines: [
					buildQuarantineRecord(
						raw,
						extracted.stage,
						extracted.reason,
						this.#now,
						extracted.detail,
						extracted.format,
					),
				],
				seal: 0,
				pii: 0,
			})
		}

		const initialNormalized = extracted.text
		if (initialNormalized.length === 0) {
			return Object.freeze({
				chunks: [],
				quarantines: [
					buildQuarantineRecord(
						raw,
						'normalize',
						'extract_empty',
						this.#now,
						undefined,
						extracted.format,
					),
				],
				seal: 0,
				pii: 0,
			})
		}

		const preScrubSeal = this.#seal.scan(initialNormalized)
		if (!preScrubSeal.clean) {
			return Object.freeze({
				chunks: [],
				quarantines: [
					buildQuarantineRecord(
						raw,
						'seal',
						preScrubSeal.match ?? 'seal_match',
						this.#now,
						preScrubSeal.detail,
						extracted.format,
					),
				],
				seal: 1,
				pii: 0,
			})
		}

		const isTabular = extracted.format === 'csv' || extracted.format === 'tsv'
		const piiResult = scrubFoundryPII(initialNormalized, {
			...(isTabular ? { modality: 'tabular' } : {}),
		})
		const normalizedEvidence = normalizeUSGovEvidence(
			raw.licence.identifier.trim(),
			raw.licence.evidence,
		)
		const { scrubbed: scrubbedRaw, replacements: metaPIIReplacements } = this.#scrubRawMetadata(
			raw,
			normalizedEvidence,
			piiResult.text,
		)
		const totalPIIReplacements = metaPIIReplacements + piiResult.replacements

		if (scrubbedRaw.source.date !== undefined && !isFoundryDateString(scrubbedRaw.source.date)) {
			return Object.freeze({
				chunks: [],
				quarantines: [
					buildQuarantineRecord(
						scrubbedRaw,
						'source',
						'invalid_source_date',
						this.#now,
						scrubbedRaw.source.date,
						extracted.format,
					),
				],
				seal: 0,
				pii: totalPIIReplacements,
			})
		}

		const sourceDigest = computeCanonicalDigestSync({
			locator: scrubbedRaw.source.locator,
			key: scrubbedRaw.key,
			text: piiResult.text,
		})
		const sourceIdKey = `${scrubbedRaw.source.name}\0${scrubbedRaw.source.locator}\0${scrubbedRaw.licence.identifier.trim()}\0${scrubbedRaw.licence.evidence}\0${scrubbedRaw.licence.attribution ?? ''}`
		const cachedSourceId = this.#sourceCache.get(sourceIdKey)
		const sourceId =
			cachedSourceId ??
			computeCanonicalDigestSync({
				name: scrubbedRaw.source.name,
				locator: scrubbedRaw.source.locator,
				licence: scrubbedRaw.licence.identifier.trim(),
				evidence: scrubbedRaw.licence.evidence,
				attribution: scrubbedRaw.licence.attribution ?? '',
			})
		if (cachedSourceId === undefined) {
			if (this.#sourceCache.size >= 4096) this.#sourceCache.clear()
			this.#sourceCache.set(sourceIdKey, sourceId)
		}
		const sourceTemplate: LakeSource = Object.freeze({
			id: sourceId,
			name: scrubbedRaw.source.name,
			locator: scrubbedRaw.source.locator,
			digest: sourceDigest,
			date: scrubbedRaw.source.date ?? this.#now.slice(0, 10),
			publisher: scrubbedRaw.source.publisher ?? scrubbedRaw.source.name,
			licence: scrubbedRaw.licence.identifier.trim(),
			evidence: scrubbedRaw.licence.evidence,
			...(scrubbedRaw.licence.attribution === undefined
				? {}
				: { attribution: scrubbedRaw.licence.attribution }),
			...(scrubbedRaw.licence.compilation === undefined
				? {}
				: { compilation: scrubbedRaw.licence.compilation }),
			verified: scrubbedRaw.licence.verified === true,
		})

		const chunks = chunkFoundryTextSync(piiResult.text)
		if (chunks.length === 0) {
			return Object.freeze({
				chunks: [],
				quarantines: [
					buildQuarantineRecord(
						scrubbedRaw,
						'chunk',
						'extract_empty',
						this.#now,
						undefined,
						extracted.format,
					),
				],
				seal: 0,
				pii: totalPIIReplacements,
			})
		}

		const isCanonical = raw.canonical === true
		const isMultiChunkGroup =
			raw.chunk !== undefined &&
			raw.chunk.count > 1 &&
			raw.parent !== undefined &&
			raw.parent !== FOUNDRY_ZERO_DIGEST
		const canonicalGroupKey = isCanonical
			? JSON.stringify(
					isMultiChunkGroup ? ['p', sourceId, raw.parent] : ['k', sourceId, scrubbedRaw.key],
				)
			: undefined
		const originChunkIndex = raw.chunk !== undefined ? raw.chunk.index : 0

		const kept: LakeCleanChunk[] = []
		const quarantines: CatalogQuarantine[] = []
		const tally = { seal: 0 }

		for (const chunk of chunks) {
			if (!(chunks.length === 1 && chunk.text === initialNormalized)) {
				const sealScan = this.#seal.scan(chunk.text)
				if (!sealScan.clean) {
					tally.seal += 1
					quarantines.push(
						buildQuarantineRecord(
							scrubbedRaw,
							'seal',
							sealScan.match ?? 'seal_match',
							this.#now,
							sealScan.detail,
							extracted.format,
						),
					)
					continue
				}
			}

			// UTF-8 maps every lone surrogate to one character, so an equal digest alone does not prove equal text.
			const stored =
				prior !== undefined &&
				prior.content === chunk.digest &&
				raw.payload === chunk.text &&
				prior.format === extracted.format
					? prior
					: undefined
			const hygiene = stored?.hygiene ?? evaluateChunkHygiene(chunk.text, extracted.format)
			if (licenceClass.zone === 'sovereign' && hygiene.status === 'quarantined') {
				quarantines.push(
					buildQuarantineRecord(
						scrubbedRaw,
						'hygiene',
						'hygiene_quarantined',
						this.#now,
						`findings=${String(hygiene.total)}`,
						extracted.format,
					),
				)
				continue
			}

			const targetZone =
				licenceClass.zone === 'sovereign' && hygiene.status !== 'clean'
					? 'stress'
					: licenceClass.zone
			const targetEligible = targetZone === 'sovereign'

			const exactTokens =
				this.#tokenizer !== undefined
					? Math.max(1, this.#tokenizer.instance.encode(chunk.text).length)
					: undefined
			const tokenCount = exactTokens ?? Math.max(1, Math.ceil(chunk.text.length / 4))
			const tokenMode = exactTokens !== undefined ? 'exact' : 'estimated'

			const readings =
				stored !== undefined &&
				this.#signals === 'full' &&
				stored.origin === scrubbedRaw.origin &&
				stored.structure === scrubbedRaw.structure
					? stored.signals
					: undefined
			const signals =
				stored === undefined || readings === undefined
					? evaluateChunkSignals(
							scrubbedRaw,
							extracted.format,
							chunk.text,
							undefined,
							this.#signals,
						)
					: {
							modality: readings.modality,
							structure: stored.structure,
							metrics: Object.freeze({
								declarations: readings.metrics.declarations,
								tables: readings.metrics.tables,
								grouped: readings.metrics.grouped,
								unreadable: readings.metrics.unreadable,
								foreign: readings.metrics.foreign,
								...(readings.metrics.coverage === undefined
									? {}
									: { coverage: readings.metrics.coverage }),
							}),
							signals: Object.freeze({
								numeric: readings.signals.numeric,
								threshold: readings.signals.threshold,
								worked: readings.signals.worked,
								density: readings.signals.density,
							}),
							tableSignature: readings.signature,
						}
			const assembled = await assembleChunkRecords({
				raw: scrubbedRaw,
				sourceRecord: sourceTemplate,
				format: extracted.format,
				zone: targetZone,
				eligible: targetEligible,
				sealedDigest: this.#digest,
				cleanedText: chunk.text,
				chunkIndex: chunk.index,
				chunkCount: chunk.count,
				chunkDigest: chunk.digest,
				parentDigest: sourceDigest,
				piiReplacements: totalPIIReplacements,
				hygiene,
				signals,
				tokenCount,
				tokenMode,
				...(this.#tokenizer === undefined ? {} : { tokenizerDigest: this.#tokenizer.digest }),
				nowIso: this.#now,
			})

			const provenanceCheck = attempt(() => {
				checkRowProvenance(buildLakeFeedRow(assembled.shardRow).provenance)
			})
			if (!provenanceCheck.success) {
				quarantines.push(
					buildQuarantineRecord(
						scrubbedRaw,
						'provenance',
						'provenance_refused',
						this.#now,
						provenanceCheck.error instanceof Error
							? provenanceCheck.error.message
							: String(provenanceCheck.error),
						extracted.format,
					),
				)
				continue
			}

			const { words, isAscii } = extractCachedNormalizedWords(chunk.text)
			kept.push(
				Object.freeze({
					zone: targetZone,
					canonical: isCanonical && canonicalGroupKey !== undefined,
					deferred: isCanonical && canonicalGroupKey !== undefined,
					...(canonicalGroupKey === undefined ? {} : { group: canonicalGroupKey }),
					source: sourceTemplate,
					key: scrubbedRaw.key,
					origin: originChunkIndex,
					subchunk: chunk.index,
					digest: chunk.digest,
					signature: computeFastMinHashFromWords(words, isAscii),
					tokens: tokenCount,
					row: assembled.shardRow,
					document: assembled.document,
					characters: chunk.text.length,
				}),
			)
		}

		return Object.freeze({
			chunks: Object.freeze(kept),
			quarantines: Object.freeze(quarantines),
			seal: tally.seal,
			pii: totalPIIReplacements,
		})
	}

	#passesLocatorGuard(locator: string, guardTarget: string): boolean {
		const cached = this.#locatorCache.get(locator)
		if (cached !== undefined) return cached
		try {
			this.#seal.guard(guardTarget)
			if (this.#locatorCache.size >= 10_000) this.#locatorCache.clear()
			this.#locatorCache.set(locator, true)
			return true
		} catch (error) {
			if (isFoundryError(error) && error.code === 'SEAL') {
				if (this.#locatorCache.size >= 10_000) this.#locatorCache.clear()
				this.#locatorCache.set(locator, false)
				return false
			}
			throw error
		}
	}

	#scrubRawMetadata(
		raw: LakeRawInput,
		normalizedEvidence: string,
		scrubbedBodyText: string,
	): { readonly scrubbed: LakeRawInput; readonly replacements: number } {
		const keyPII = scrubFoundryPII(raw.key, { modality: 'tabular' })
		const disambiguatedKey =
			keyPII.replacements > 0
				? `${keyPII.text}#${createHash('sha256').update(scrubbedBodyText, 'utf8').digest('hex').slice(0, 12)}`
				: keyPII.text
		const namePII = this.#scrubMetaValue(raw.source.name, false)
		const locatorPII = this.#scrubMetaValue(raw.source.locator, true)
		const publisherPII =
			raw.source.publisher === undefined
				? undefined
				: this.#scrubMetaValue(raw.source.publisher, false)
		const evidencePII = this.#scrubMetaValue(normalizedEvidence, true)
		const attributionPII =
			raw.licence.attribution === undefined
				? undefined
				: this.#scrubMetaValue(raw.licence.attribution, false)
		const compilationPII =
			raw.licence.compilation === undefined
				? undefined
				: this.#scrubMetaValue(raw.licence.compilation, false)
		const domainPII = raw.domain === undefined ? undefined : this.#scrubMetaValue(raw.domain, false)
		const subdomainPII =
			raw.subdomain === undefined ? undefined : this.#scrubMetaValue(raw.subdomain, false)
		const languagePII =
			raw.language === undefined ? undefined : this.#scrubMetaValue(raw.language, false)
		const generatorPII =
			raw.generator === undefined ? undefined : this.#scrubMetaValue(raw.generator, false)
		const replacements =
			keyPII.replacements +
			namePII.replacements +
			locatorPII.replacements +
			(publisherPII?.replacements ?? 0) +
			evidencePII.replacements +
			(attributionPII?.replacements ?? 0) +
			(compilationPII?.replacements ?? 0) +
			(domainPII?.replacements ?? 0) +
			(subdomainPII?.replacements ?? 0) +
			(languagePII?.replacements ?? 0) +
			(generatorPII?.replacements ?? 0)
		return Object.freeze({
			scrubbed: Object.freeze({
				...raw,
				key: disambiguatedKey,
				source: Object.freeze({
					...raw.source,
					name: namePII.text,
					locator: locatorPII.text,
					...(publisherPII === undefined ? {} : { publisher: publisherPII.text }),
				}),
				licence: Object.freeze({
					...raw.licence,
					evidence: evidencePII.text,
					...(attributionPII === undefined ? {} : { attribution: attributionPII.text }),
					...(compilationPII === undefined ? {} : { compilation: compilationPII.text }),
				}),
				...(domainPII === undefined ? {} : { domain: domainPII.text }),
				...(subdomainPII === undefined ? {} : { subdomain: subdomainPII.text }),
				...(languagePII === undefined ? {} : { language: languagePII.text }),
				...(generatorPII === undefined ? {} : { generator: generatorPII.text }),
			}),
			replacements,
		})
	}

	// Keys on modality because tabular scrubbing keeps unlabeled phones and dotted quads that prose removes.
	#scrubMetaValue(value: string, tabular: boolean): PIIScrubResult {
		const cacheKey = `${tabular ? 'tabular' : 'prose'}\0${value}`
		const cached = this.#metaPIICache.get(cacheKey)
		if (cached !== undefined) return cached
		const result = tabular
			? scrubFoundryPII(value, { modality: 'tabular' })
			: scrubFoundryPII(value)
		if (this.#metaPIICache.size >= 4_096) this.#metaPIICache.clear()
		this.#metaPIICache.set(cacheKey, result)
		return result
	}

	#findMetadataSealMatch(raw: LakeRawInput): SealCheckResult | undefined {
		if (isString(raw.key) && raw.key.length > 0) {
			const keyScan = this.#seal.scan(raw.key)
			if (!keyScan.clean) return keyScan
		}
		for (const value of [
			raw.source.name,
			raw.source.locator,
			raw.source.publisher,
			raw.domain,
			raw.subdomain,
			raw.language,
			raw.generator,
			raw.licence.evidence,
			raw.licence.attribution,
			raw.licence.compilation,
		]) {
			if (isString(value) && value.length > 0) {
				const cached = this.#metaSealCache.get(value)
				if (cached !== undefined) {
					if (!cached.clean) return cached
					continue
				}
				const scan = this.#seal.scan(value)
				if (this.#metaSealCache.size >= 4_096) this.#metaSealCache.clear()
				this.#metaSealCache.set(value, scan)
				if (!scan.clean) return scan
			}
		}
		return undefined
	}
}
