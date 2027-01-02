import type { Digest } from '@orkestrel/infer'
import type { FinetuneRow, RowProvenance } from '@orkestrel/train'
import type {
	ArtifactStripResult,
	AttributionInput,
	AttributionRecord,
	ContextRubricScore,
	ContextVerdictProfile,
	ContextVerdictResult,
	DuplicateScorePair,
	DuplicateStabilityResult,
	EditAuditFinding,
	EditAuditInput,
	EditAuditorInterface,
	EditAuditorOptions,
	FoundryAdmission,
	FoundryBar,
	FoundryCandidate,
	FoundryChunk,
	FoundryChunkInput,
	FoundryChunkOptions,
	FoundryDedupDrop,
	FoundryDedupResult,
	FoundryDiagnosticBucket,
	FoundryDriftOptions,
	FoundryEvidence,
	FoundryFinding,
	FoundryGrade,
	FoundryHygieneOptions,
	FoundryManifest,
	FoundryManifestInput,
	FoundryMinHashOptions,
	FoundryObservation,
	FoundryOverlapGateOptions,
	FoundryOverlapGateResult,
	FoundryOverlapWitness,
	FoundryPolicy,
	FoundryReason,
	FoundryReceipt,
	FoundryReceiptInput,
	FoundryRecord,
	FoundryScope,
	FoundryScorerOptions,
	FoundrySemanticDriftResult,
	FoundryTier,
	FoundryTrace,
	FoundryTracebackInput,
	HeadSalutationStripResult,
	LakeLicenceClassification,
	LakeSourceFormat,
	LakeTokenBucket,
	PIIScrubOptions,
	PIIScrubResult,
	ProseArtifactCode,
	ProseArtifactRule,
	ProseDefectRule,
	ProseRubricScore,
	ProseVerdictProfile,
	ProseVerdictResult,
	StructuredHeadingPlacement,
	StructuredHeadingSpliceResult,
	SynthesisAuditorOptions,
	UnchangedRepairDisposition,
} from './types.js'
import {
	attempt,
	canonicalStringify,
	defaultOption,
	isArray,
	isFiniteNumber,
	isNonEmptyString,
	isNonNegativeInteger,
	isRecord,
	isSafeInteger,
	isString,
	optionFaultToError,
	pickDefined,
	resolveOptions,
	seededRandom,
} from '@orkestrel/contract'
import { renderCSV } from '@orkestrel/csv'
import {
	digestBytes,
	finishSHA256,
	scanRepetition,
	SHA256_START,
	updateSHA256,
	UTF8_ENCODER,
} from '@orkestrel/infer'
import { collapseWhitespace } from '@orkestrel/interpret'
import {
	checkRowProvenance,
	computeMinHashSignature,
	extractNormalizedWords,
	matchesNumberMultiset,
	MINHASH_BANDS,
	MINHASH_THRESHOLD,
	scanSealedOverlap,
} from '@orkestrel/train'
import {
	ABBREV_END_PATTERN,
	ALPHA_WORD_PATTERN,
	EMPTY_STRING_SET,
	ESCAPED_APOSTROPHE_PATTERN,
	FOUNDRY_ADAPTER_LICENCES,
	FOUNDRY_CHUNK_CHAR_LIMIT,
	FOUNDRY_CODE_REPETITION_PATTERN,
	FOUNDRY_CODE_SPACING_PATTERN,
	FOUNDRY_DELIM_LINE_PATTERN,
	FOUNDRY_DIGEST_PATTERN,
	FOUNDRY_EMAIL_PII_PATTERN,
	FOUNDRY_EMPTY_FINDINGS,
	FOUNDRY_EVALUATION_LICENCES,
	FOUNDRY_HYGIENE_RULES,
	FOUNDRY_ID_WIDTH,
	FOUNDRY_LABELED_PHONE_PII_PATTERN,
	FOUNDRY_LETTER_OR_NUM_PATTERN,
	FOUNDRY_LOOK_LIMIT,
	FOUNDRY_MD_HEADER_DELIM_PATTERN,
	FOUNDRY_NON_WHITESPACE_PATTERN,
	FOUNDRY_PROSE_IP_PII_PATTERN,
	FOUNDRY_PROSE_PHONE_PII_PATTERN,
	FOUNDRY_SCOPE_RANKS,
	FOUNDRY_SECRET_PII_PATTERN,
	FOUNDRY_SOVEREIGN_LICENCES,
	FOUNDRY_SSN_PII_PATTERN,
	FOUNDRY_TABULAR_SPACING_PATTERN,
	FOUNDRY_TIERS,
	FOUNDRY_US_GOV_STATUTE_PATTERN,
	FOUNDRY_VERSION_PREFIX_PATTERN,
	FOUNDRY_ZERO_DIGEST,
	NORM_WORD_PATTERN,
	PROSE_ARTIFACT_RULES,
	PROSE_ASSISTANT_OPENER_PATTERN,
	PROSE_BACKTICK_PATTERN,
	PROSE_BANNED_HEADINGS,
	PROSE_CAP_NON_INITIAL_PATTERN,
	PROSE_CURRENCY_SYMBOLS,
	PROSE_DEFAULT_AUDITOR_BOUNDS,
	PROSE_DEFAULT_SYNTHESIS_BOUNDS,
	PROSE_DEFECT_RULES,
	PROSE_DRAFT_EDIT_OPENER_PATTERN,
	PROSE_DRAFT_META_PATTERN,
	PROSE_ECHO_PATTERN,
	PROSE_ENGLISH_STOP_PATTERN,
	PROSE_H2_LINE_PATTERN,
	PROSE_H3_PLUS_PATTERN,
	PROSE_HEAD_SALUTATION_DETECT_PATTERN,
	PROSE_HEAD_SALUTATION_STRIP_PATTERN,
	PROSE_HTTP_ROUTE_PATTERN,
	PROSE_INDONESIAN_STOP_PATTERN,
	PROSE_NUMBER_TOKEN_PATTERN,
	PROSE_NUMERIC_PATTERN,
	PROSE_SLOP_PATTERN,
	PROSE_SPACE_THOUSANDS_PATTERN,
	PROSE_STOPWORDS,
	PROSE_STYLE_WORDS_PATTERN,
	PROSE_THINK_PATTERN,
	PROSE_UNCHANGED_REPAIR_ADMITTED,
	REGEX_ESCAPE_PATTERN,
	SECTION_NUM_PREFIX_PATTERN,
	TERMINAL_PUNCT_PATTERN,
	TOKEN_BOUNDARY_SPLIT_PATTERN,
	TOKEN_SCRIPT_RUN_PATTERN,
} from './constants.js'
import { FoundryError, isFoundryError } from './errors.js'
import {
	isFoundryDigestString,
	isFoundryHygieneProfile,
	isLakeSourceFormat,
	isStringSet,
	isUnitNumber,
} from './validators.js'

/** Computes the canonical SHA-256 hex digest of any JSON-canonicalizable Foundry payload. */
export async function computeCanonicalDigest(payload: unknown): Promise<Digest> {
	const encoded = canonicalStringify(payload)
	if (encoded === undefined) {
		throw new FoundryError('Payload could not be canonically serialized.', {
			code: 'ARGUMENT',
		})
	}
	return digestBytes(UTF8_ENCODER.encode(encoded))
}

/** Maps `(clean, high)` booleans into one orthogonal `FoundryDiagnosticBucket`. */
export function classifyDiagnosticBucket(clean: boolean, high: boolean): FoundryDiagnosticBucket {
	if (clean) return high ? 'clean_high' : 'clean_low'
	return high ? 'dirty_high' : 'dirty_low'
}

/** Tallies orthogonal diagnostic buckets and asserts exact total row conservation. */
export function countDiagnosticBuckets(
	entries: ReadonlyArray<{ readonly clean: boolean; readonly high: boolean }>,
): Readonly<Record<FoundryDiagnosticBucket, number>> {
	let cleanHigh = 0
	let cleanLow = 0
	let dirtyHigh = 0
	let dirtyLow = 0
	for (let idx = 0; idx < entries.length; idx += 1) {
		const entry = entries[idx]
		if (entry === undefined) continue
		const bucket = classifyDiagnosticBucket(entry.clean, entry.high)
		if (bucket === 'clean_high') {
			cleanHigh += 1
		} else if (bucket === 'clean_low') {
			cleanLow += 1
		} else if (bucket === 'dirty_high') {
			dirtyHigh += 1
		} else {
			dirtyLow += 1
		}
	}
	const sum = cleanHigh + cleanLow + dirtyHigh + dirtyLow
	if (sum !== entries.length) {
		throw new FoundryError(`Diagnostic bucket total ${sum} !== ${entries.length}.`, {
			code: 'ARGUMENT',
		})
	}
	return Object.freeze({
		clean_high: cleanHigh,
		clean_low: cleanLow,
		dirty_high: dirtyHigh,
		dirty_low: dirtyLow,
	})
}

/** Refuses any `FoundryPolicy` containing a policy or grade admission bar sourced from `interpret`. */
export function assertFoundryInterpretBars(policy: FoundryPolicy): void {
	for (const bar of policy.bars) {
		if (bar.scorer === 'interpret') {
			throw new FoundryError('InterpretScorer may not gate Foundry admission policy bars.', {
				code: 'ARGUMENT',
			})
		}
	}
	for (const grade of policy.grades) {
		for (const bar of grade.bars) {
			if (bar.scorer === 'interpret') {
				throw new FoundryError('InterpretScorer may not gate Foundry admission grade bars.', {
					code: 'ARGUMENT',
				})
			}
		}
	}
}

/** Checks that assembled `clean_low` share remains at least `0.9x` of its admitted pool share. */
export function checkCleanLowShare(
	poolCleanLow: number,
	poolAdmitted: number,
	assembledCleanLow: number,
	assembledTotal: number,
): boolean {
	if (poolAdmitted <= 0 || poolCleanLow <= 0) return true
	if (assembledTotal <= 0) return false
	return assembledCleanLow * poolAdmitted * 10 >= 9 * poolCleanLow * assembledTotal
}

/** Produces a deeply frozen immutable copy of a `FoundryRecord`. */
export function freezeFoundryRecord(record: FoundryRecord): FoundryRecord {
	const licence = Object.freeze({
		identifier: record.source.licence.identifier,
		evidence: record.source.licence.evidence,
		...(record.source.licence.attribution === undefined
			? {}
			: { attribution: record.source.licence.attribution }),
	})
	const source = Object.freeze({
		name: record.source.name,
		locator: record.source.locator,
		digest: record.source.digest,
		date: record.source.date,
		licence,
	})
	const transform = Object.freeze({
		operation: record.transform.operation,
		generator: record.transform.generator,
		version: record.transform.version,
		date: record.transform.date,
	})
	return Object.freeze({
		id: record.id,
		...(record.parent === undefined ? {} : { parent: record.parent }),
		transform,
		origin: record.origin,
		source,
		format: record.format,
		...(record.prompt === undefined ? {} : { prompt: record.prompt }),
		...(record.notes === undefined ? {} : { notes: Object.freeze([...record.notes]) }),
		completion: record.completion,
		...(record.group === undefined ? {} : { group: record.group }),
	})
}

/** Produces a deeply frozen immutable copy of a `FoundryObservation` without mutating inputs. */
export function freezeFoundryObservation(observation: FoundryObservation): FoundryObservation {
	const metrics = Object.freeze({ ...observation.metrics })
	const findings = Object.freeze(
		observation.findings.map((finding) =>
			Object.freeze({
				code: finding.code,
				span: Object.freeze([finding.span[0], finding.span[1]] as const),
			}),
		),
	)
	return Object.freeze({
		record: observation.record,
		scorer: observation.scorer,
		version: observation.version,
		config: observation.config,
		date: observation.date,
		metrics,
		findings,
	})
}

/** Checks whether a candidate phone string carries a valid international or North American digit count. */
export function hasValidPhoneDigitCount(text: string, labeled: boolean): boolean {
	let digits = 0
	for (let index = 0; index < text.length; index += 1) {
		const code = text.charCodeAt(index)
		if (code >= 48 && code <= 57) {
			digits += 1
			if (digits > 15) return false
		}
	}
	return labeled ? digits >= 7 : digits >= 8
}

/** Resolves and validates optional version and SHA-256 config digest metadata for Foundry scorers. */
export function resolveFoundryScorerOptions(
	options: FoundryScorerOptions | undefined,
	fallbackVersion: string,
	fallbackConfig: Digest,
): { readonly version: string; readonly config: Digest } {
	return resolveOptions(
		options === undefined ? {} : options,
		{
			version: defaultOption(isNonEmptyString, fallbackVersion),
			config: defaultOption(isFoundryDigestString, fallbackConfig),
		},
		{
			door: 'FoundryScorer',
			refuse: (fault) =>
				new FoundryError(optionFaultToError(fault).message, {
					code: 'ARGUMENT',
					context: { key: fault.key, reason: fault.reason },
				}),
			check: (resolved) => {
				if (resolved.version !== fallbackVersion && options?.config === undefined) {
					throw new FoundryError('Non-default scorer version requires an explicit config digest.', {
						code: 'ARGUMENT',
						context: { version: resolved.version },
					})
				}
			},
		},
	)
}

/** Shuffles a shallow copy of `items` deterministically from a numeric seed. */
export function shuffleDeterministic<T>(items: readonly T[], seed: number): readonly T[] {
	const random = seededRandom(seed)
	const copy = [...items]
	for (let index = copy.length - 1; index > 0; index -= 1) {
		const swapIndex = Math.floor(random() * (index + 1))
		const current = copy[index]
		const target = copy[swapIndex]
		if (current !== undefined && target !== undefined) {
			copy[index] = target
			copy[swapIndex] = current
		}
	}
	return copy
}

/** Evaluates numeric bar requirements against the most recent matching scorer observations for `recordId`. */
export function evaluateFoundryBars(
	bars: readonly FoundryBar[],
	observations: readonly FoundryObservation[],
	recordId: Digest,
): readonly FoundryReason[] {
	return Object.freeze(
		bars.flatMap((bar): readonly FoundryReason[] => {
			const matched = observations.reduce<FoundryObservation | undefined>(
				(best, entry) =>
					entry.record === recordId &&
					entry.scorer === bar.scorer &&
					entry.version === bar.version &&
					entry.config === bar.config
						? entry
						: best,
				undefined,
			)
			const metricVal = matched?.metrics[bar.metric]
			if (matched === undefined || metricVal === undefined || !Number.isFinite(metricVal)) {
				return [
					Object.freeze({
						cause: 'unread',
						scorer: bar.scorer,
						metric: bar.metric,
					}),
				]
			}
			if (
				(bar.floor !== undefined && metricVal < bar.floor) ||
				(bar.ceiling !== undefined && metricVal > bar.ceiling)
			) {
				return [
					Object.freeze({
						cause: 'bar',
						scorer: bar.scorer,
						metric: bar.metric,
						value: metricVal,
					}),
				]
			}
			return []
		}),
	)
}

/** Returns all policy grades matching `origin`, sorted from highest to lowest precedence. */
export function selectEligibleGrades(
	policy: FoundryPolicy,
	origin: FoundryRecord['origin'],
): readonly FoundryGrade[] {
	return Object.freeze(
		FOUNDRY_TIERS.flatMap((tier) =>
			policy.grades.filter((grade) => grade.tier === tier && grade.origins.includes(origin)),
		),
	)
}

/** Infers the Foundry admission licence scope from an explicit SPDX identifier. */
export function inferLicenceScope(identifier: string): FoundryScope | undefined {
	if (FOUNDRY_SOVEREIGN_LICENCES.includes(identifier)) return 'sovereign'
	if (FOUNDRY_ADAPTER_LICENCES.includes(identifier)) return 'adapter'
	if (FOUNDRY_EVALUATION_LICENCES.includes(identifier)) return 'evaluation'
	return undefined
}

/** Checks whether a record's inferred licence scope is permissive enough for `policyScope`. */
export function matchesFoundryScope(recordScope: FoundryScope, policyScope: FoundryScope): boolean {
	return FOUNDRY_SCOPE_RANKS[recordScope] >= FOUNDRY_SCOPE_RANKS[policyScope]
}

/** Normalizes matched `17 U.S.C. § 105` citations for `LicenseRef-US-Gov-PD` to canonical spacing. */
export function normalizeUSGovEvidence(identifier: string, evidence: string): string {
	if (identifier.trim() !== 'LicenseRef-US-Gov-PD') return evidence
	const matched = FOUNDRY_US_GOV_STATUTE_PATTERN.exec(evidence)
	if (matched === null) return evidence
	const prefix = evidence.slice(0, matched.index)
	const suffix = evidence.slice(matched.index + matched[0].length)
	return `${prefix}17 U.S.C. § 105${suffix}`
}

/** Classifies a dataset or record SPDX licence into its physical isolation zone or quarantine. */
export function classifyFoundryLicence(licence: {
	readonly identifier: string
	readonly evidence: string
	readonly attribution?: string
	readonly verified?: boolean
}): LakeLicenceClassification {
	const identifier = licence.identifier.trim()
	if (identifier === 'US-Gov-PD') {
		return Object.freeze({
			zone: 'quarantine',
			eligible: false,
			reason: 'licence_invalid_us_gov_pd',
		})
	}
	if (licence.verified !== true) {
		return Object.freeze({
			zone: 'quarantine',
			eligible: false,
			reason: 'licence_unverified_wrapper',
		})
	}
	if (licence.evidence.trim().length === 0) {
		return Object.freeze({
			zone: 'quarantine',
			eligible: false,
			reason: 'licence_missing_evidence',
		})
	}
	if (
		identifier === 'LicenseRef-US-Gov-PD' &&
		!FOUNDRY_US_GOV_STATUTE_PATTERN.test(licence.evidence)
	) {
		return Object.freeze({
			zone: 'quarantine',
			eligible: false,
			reason: 'licence_invalid_us_gov_pd',
		})
	}
	if (FOUNDRY_EVALUATION_LICENCES.includes(identifier)) {
		return Object.freeze({ zone: 'stress', eligible: false, reason: 'licence_evaluation_only' })
	}
	if (FOUNDRY_ADAPTER_LICENCES.includes(identifier)) {
		if ((licence.attribution ?? '').trim().length === 0) {
			return Object.freeze({
				zone: 'quarantine',
				eligible: false,
				reason: 'licence_missing_attribution',
			})
		}
		return Object.freeze({ zone: 'adapter', eligible: false })
	}
	if (FOUNDRY_SOVEREIGN_LICENCES.includes(identifier)) {
		const needsAttribution =
			identifier !== 'CC0-1.0' &&
			identifier !== 'Unlicense' &&
			identifier !== 'LicenseRef-US-Gov-PD'
		if (needsAttribution && (licence.attribution ?? '').trim().length === 0) {
			return Object.freeze({
				zone: 'quarantine',
				eligible: false,
				reason: 'licence_missing_attribution',
			})
		}
		return Object.freeze({ zone: 'sovereign', eligible: true })
	}
	return Object.freeze({ zone: 'quarantine', eligible: false, reason: 'licence_unknown' })
}

/** Resolves the root-to-leaf provenance ancestor chain for `id`, rejecting cycles and missing ancestors. */
export function collectLineage(
	id: Digest,
	lookup: (id: Digest) => FoundryRecord | undefined,
): readonly FoundryRecord[] {
	const chainReversed: FoundryRecord[] = []
	const visited = new Set<Digest>()
	while (chainReversed.length < 4096) {
		const currentId =
			chainReversed.length === 0 ? id : chainReversed[chainReversed.length - 1]?.parent
		if (currentId === undefined) break
		if (visited.has(currentId)) {
			throw new FoundryError('Lineage cycle detected while traversing ancestors.', {
				code: 'LINEAGE',
				context: { id, cycleAt: currentId },
			})
		}
		const found = lookup(currentId)
		if (found === undefined) {
			throw new FoundryError('Missing ancestor in record lineage.', {
				code: 'LINEAGE',
				context: { id, missing: currentId },
			})
		}
		visited.add(currentId)
		chainReversed.push(found)
	}
	const oldest = chainReversed[chainReversed.length - 1]
	if (oldest !== undefined && oldest.parent !== undefined) {
		throw new FoundryError('Lineage depth exceeded maximum bound.', {
			code: 'LINEAGE',
			context: { id },
		})
	}
	return Object.freeze(chainReversed.toReversed())
}

/** Evaluates tombstone, lineage, licence-scope, origin, and grade-fallback bar admissibility deterministically. */
export function computeAdmission(
	record: FoundryRecord,
	policy: FoundryPolicy,
	evidence: FoundryEvidence,
	policyDigest: Digest = FOUNDRY_ZERO_DIGEST,
): FoundryAdmission {
	const byId = new Map<Digest, FoundryRecord>([
		...evidence.ancestors.map((ancestor) => [ancestor.id, ancestor] as const),
		[record.id, record] as const,
	])

	const lineageOutcome = attempt(() => collectLineage(record.id, (targetId) => byId.get(targetId)))
	if (
		!lineageOutcome.success &&
		isFoundryError(lineageOutcome.error) &&
		lineageOutcome.error.code !== 'LINEAGE'
	) {
		throw lineageOutcome.error
	}
	const lineageChain = lineageOutcome.success ? lineageOutcome.value : [record]
	const lineageIds = new Set(lineageChain.map((entry) => entry.id))
	const hasLineageFailure = !lineageOutcome.success
	const modelParentRecord =
		record.origin === 'model' && !hasLineageFailure && record.parent !== undefined
			? byId.get(record.parent)
			: undefined
	const modelParentMissingOrUnverified =
		record.origin === 'model' &&
		!hasLineageFailure &&
		(modelParentRecord === undefined ||
			computeAdmission(modelParentRecord, policy, evidence, policyDigest).tier !== 'verified')

	const hasBadLicence = lineageChain.some((entry) => {
		const inferred = inferLicenceScope(entry.source.licence.identifier)
		if (inferred === undefined || !matchesFoundryScope(inferred, policy.scope)) {
			return true
		}
		return (
			classifyFoundryLicence({
				identifier: entry.source.licence.identifier,
				evidence: entry.source.licence.evidence,
				...(entry.source.licence.attribution === undefined
					? {}
					: { attribution: entry.source.licence.attribution }),
				verified: true,
			}).zone === 'quarantine'
		)
	})

	const policyBarReasons = evaluateFoundryBars(policy.bars, evidence.observations, record.id)
	const eligibleGrades = selectEligibleGrades(policy, record.origin)
	const baseReasons: readonly FoundryReason[] = [
		...(evidence.tombstones.some((tomb) => lineageIds.has(tomb.record))
			? [Object.freeze<FoundryReason>({ cause: 'tombstone' })]
			: []),
		...(hasLineageFailure || modelParentMissingOrUnverified
			? [Object.freeze<FoundryReason>({ cause: 'lineage' })]
			: []),
		...(hasBadLicence ? [Object.freeze<FoundryReason>({ cause: 'licence' })] : []),
		...policyBarReasons,
	]

	if (eligibleGrades.length === 0) {
		return Object.freeze({
			record: record.id,
			policy: policyDigest,
			reasons: Object.freeze([...baseReasons, Object.freeze<FoundryReason>({ cause: 'origin' })]),
		})
	}

	const evaluatedGrades = eligibleGrades.map((grade) => ({
		tier: grade.tier,
		failures: evaluateFoundryBars(grade.bars, evidence.observations, record.id),
	}))
	const passingGrade = evaluatedGrades.find((entry) => entry.failures.length === 0)
	if (passingGrade !== undefined) {
		if (baseReasons.length === 0) {
			return Object.freeze({
				record: record.id,
				policy: policyDigest,
				tier: passingGrade.tier,
				reasons: Object.freeze([]),
			})
		}
		return Object.freeze({
			record: record.id,
			policy: policyDigest,
			reasons: Object.freeze(baseReasons),
		})
	}

	return Object.freeze({
		record: record.id,
		policy: policyDigest,
		reasons: Object.freeze([...baseReasons, ...evaluatedGrades.flatMap((entry) => entry.failures)]),
	})
}

/** Filters a record list to entries whose computed `FoundryAdmission` assigns a tier. */
export function filterAdmitted(
	records: readonly FoundryRecord[],
	admissions: ReadonlyMap<Digest, FoundryAdmission>,
): readonly FoundryRecord[] {
	return Object.freeze(records.filter((rec) => admissions.get(rec.id)?.tier !== undefined))
}

/** Assembles one deterministic, quota-checked, seed-shuffled training chunk up to `options.budget` tokens. */
export async function buildChunk(
	candidates: readonly FoundryCandidate[],
	policy: FoundryPolicy,
	options: FoundryChunkOptions,
): Promise<FoundryChunk> {
	if (!isRecord(options)) {
		throw new FoundryError('Chunk options must be a plain object.', { code: 'ARGUMENT' })
	}
	if (!isSafeInteger(options.budget) || options.budget < 1) {
		throw new FoundryError('Chunk token budget must be a positive safe integer.', {
			code: 'ARGUMENT',
			context: { budget: options.budget },
		})
	}
	if (!isSafeInteger(options.seed) || options.seed < 0) {
		throw new FoundryError('Chunk seed must be a non-negative safe integer.', {
			code: 'ARGUMENT',
			context: { seed: options.seed },
		})
	}
	if (options.spent !== undefined && !isArray(options.spent)) {
		throw new FoundryError('Chunk spent records must be an array.', { code: 'ARGUMENT' })
	}
	if (options.replay !== undefined) {
		if (
			!isRecord(options.replay) ||
			!isArray(options.replay.records) ||
			!isFiniteNumber(options.replay.share) ||
			options.replay.share < 0 ||
			options.replay.share > 1
		) {
			throw new FoundryError('Replay share must be a finite number between 0 and 1.', {
				code: 'ARGUMENT',
				context: { replay: options.replay },
			})
		}
	}

	const validCandidates = candidates.filter(
		(cand) => isSafeInteger(cand.tokens) && cand.tokens >= 1,
	)
	const initialSpent = new Set<Digest>(options.spent ?? [])
	const replaySet = new Set<Digest>(options.replay?.records ?? [])
	const replayShare = options.replay?.share ?? 0
	// Draw replay eligibility from the full candidate pool before excluding spent records.
	const replayPool = validCandidates.filter((cand) => replaySet.has(cand.record))
	const freshPool = validCandidates.filter((cand) => !initialSpent.has(cand.record))

	const tiers = new Map<FoundryTier, readonly FoundryCandidate[]>(
		FOUNDRY_TIERS.map((tier) => [tier, freshPool.filter((cand) => cand.tier === tier)] as const),
	)
	const gradeShares = new Map<FoundryTier, readonly [floor: number, ceiling: number]>(
		policy.grades.map((grade) => [grade.tier, grade.share] as const),
	)
	const tierCeilings = new Map<FoundryTier, number>(
		policy.grades.map(
			(grade) => [grade.tier, Math.floor(grade.share[1] * options.budget)] as const,
		),
	)

	const verifiedCeil = tierCeilings.get('verified') ?? options.budget
	const auditedCeil = tierCeilings.get('audited') ?? options.budget
	const syntheticCeil = tierCeilings.get('synthetic') ?? options.budget
	const replayCap = Math.floor(options.budget * replayShare)
	const replayCandidates =
		replaySet.size > 0 && replayShare > 0
			? shuffleDeterministic(replayPool, options.seed ^ 0x9e37)
			: []
	const orderedTierCandidates = FOUNDRY_TIERS.flatMap((tier, offset) =>
		shuffleDeterministic(tiers.get(tier) ?? [], options.seed + offset + 1),
	)
	const orderedSteps = [
		...replayCandidates.map((cand) => ({ cand, replay: true as const })),
		...orderedTierCandidates.map((cand) => ({ cand, replay: false as const })),
	]

	const selections: Array<{
		readonly record: Digest
		readonly replay: boolean
		readonly group: string | undefined
		readonly used: number
		readonly replayUsed: number
		readonly verified: number
		readonly audited: number
		readonly synthetic: number
	}> = []
	for (const step of orderedSteps) {
		const cand = step.cand
		if (!step.replay && initialSpent.has(cand.record)) continue
		if (selections.some((entry) => entry.record === cand.record)) continue
		const prev = selections[selections.length - 1]
		const prevUsed = prev?.used ?? 0
		const prevReplayUsed = prev?.replayUsed ?? 0
		const prevVerified = prev?.verified ?? 0
		const prevAudited = prev?.audited ?? 0
		const prevSynthetic = prev?.synthetic ?? 0
		const currentTierTokens =
			cand.tier === 'verified'
				? prevVerified
				: cand.tier === 'audited'
					? prevAudited
					: prevSynthetic
		const ceil =
			cand.tier === 'verified'
				? verifiedCeil
				: cand.tier === 'audited'
					? auditedCeil
					: syntheticCeil
		if (
			prevUsed + cand.tokens > options.budget ||
			(step.replay && prevReplayUsed + cand.tokens > replayCap) ||
			currentTierTokens + cand.tokens > ceil
		) {
			continue
		}
		selections.push(
			Object.freeze({
				record: cand.record,
				replay: step.replay,
				group: cand.group,
				used: prevUsed + cand.tokens,
				replayUsed: step.replay ? prevReplayUsed + cand.tokens : prevReplayUsed,
				verified: cand.tier === 'verified' ? prevVerified + cand.tokens : prevVerified,
				audited: cand.tier === 'audited' ? prevAudited + cand.tokens : prevAudited,
				synthetic: cand.tier === 'synthetic' ? prevSynthetic + cand.tokens : prevSynthetic,
			}),
		)
	}

	const lastSelection = selections[selections.length - 1]
	const totalUsed = lastSelection?.used ?? 0
	const selectedRecords = selections.map((entry) => entry.record)
	const selectedReplay = selections.filter((entry) => entry.replay).map((entry) => entry.record)
	const groupCount = new Set(
		selections.flatMap((entry) =>
			entry.group !== undefined && entry.group.length > 0 ? [entry.group] : [],
		),
	).size
	const tokens: Readonly<Record<FoundryTier, number>> = Object.freeze({
		verified: lastSelection?.verified ?? 0,
		audited: lastSelection?.audited ?? 0,
		synthetic: lastSelection?.synthetic ?? 0,
	})

	if (selectedRecords.length === 0) {
		throw new FoundryError('No eligible candidates satisfy the chunk budget and policy quotas.', {
			code: 'QUOTA',
			context: { budget: options.budget },
		})
	}

	for (const [tier, [floorShare, ceilingShare]] of gradeShares.entries()) {
		const minRequired = Math.floor(floorShare * totalUsed)
		const maxAllowed = Math.ceil(ceilingShare * totalUsed)
		if (minRequired > 0 && tokens[tier] < minRequired) {
			throw new FoundryError(`Tier ${tier} failed realized minimum share quota.`, {
				code: 'QUOTA',
				context: { tier, actualTokens: tokens[tier], minRequired },
			})
		}
		if (tokens[tier] > maxAllowed) {
			throw new FoundryError(`Tier ${tier} exceeded realized ceiling share quota.`, {
				code: 'QUOTA',
				context: { tier, actualTokens: tokens[tier], maxAllowed },
			})
		}
	}

	const chunkInput: FoundryChunkInput = {
		records: Object.freeze(selectedRecords),
		replay: Object.freeze(selectedReplay),
		tokens,
		groups: groupCount,
	}
	const digest = await computeCanonicalDigest(chunkInput)
	return Object.freeze({ digest, ...chunkInput })
}

/** Seals an immutable, content-addressed `FoundryManifest`. */
export async function buildFoundryManifest(input: FoundryManifestInput): Promise<FoundryManifest> {
	const digest = await computeCanonicalDigest(input)
	return Object.freeze({ digest, ...input })
}

/** Seals an immutable `FoundryReceipt` while failing closed if sealed looks exceed `FOUNDRY_LOOK_LIMIT`. */
export async function buildReceipt(input: FoundryReceiptInput): Promise<FoundryReceipt> {
	if (!isSafeInteger(input.looks) || input.looks < 0 || input.looks > FOUNDRY_LOOK_LIMIT) {
		throw new FoundryError(
			`Receipt look count ${input.looks} exceeds limit ${FOUNDRY_LOOK_LIMIT}.`,
			{
				code: 'LOOK',
				context: { looks: input.looks, limit: FOUNDRY_LOOK_LIMIT },
			},
		)
	}
	const digest = await computeCanonicalDigest(input)
	return Object.freeze({ digest, ...input })
}

/** Projects a `FoundryRecord` into the `@orkestrel/train` `RowProvenance` descriptor. */
export function recordToProvenance(record: FoundryRecord): RowProvenance {
	const content = `${record.prompt ?? ''}\n${record.completion}`
	const digest = finishSHA256(updateSHA256(SHA256_START, UTF8_ENCODER.encode(content)))
	return Object.freeze({
		source: record.source.name,
		licence: record.source.licence.identifier,
		generator: record.transform.generator,
		date: record.transform.date,
		digest,
	})
}

/** Projects a `FoundryRecord` into a trainer `FinetuneRow` carrying verified provenance. */
export function recordToRow(record: FoundryRecord): FinetuneRow {
	return Object.freeze({
		prompt: record.prompt ?? '',
		completion: record.completion,
		provenance: recordToProvenance(record),
		...(record.group !== undefined && record.group.length > 0 ? { group: record.group } : {}),
	})
}

/** Formats the short canonical prefix of a 64-hex Foundry record digest (`FOUNDRY_ID_WIDTH`). */
export function renderRecordId(id: Digest): string {
	if (!FOUNDRY_DIGEST_PATTERN.test(id)) {
		throw new FoundryError('Record id must be a 64-hex SHA-256 digest.', {
			code: 'ARGUMENT',
			context: { id },
		})
	}
	return id.slice(0, FOUNDRY_ID_WIDTH)
}

/** Renders deduplicated SPDX attribution rows across records as RFC 4180 CSV using `@orkestrel/csv`. */
export function renderAttribution(records: readonly FoundryRecord[]): string {
	const firstByDigest = new Map<Digest, FoundryRecord['source']>(
		[...records].reverse().map((rec) => [rec.source.digest, rec.source] as const),
	)
	const orderedDigests = [...new Set(records.map((rec) => rec.source.digest))]
	const table = orderedDigests.flatMap((digest) => {
		const src = firstByDigest.get(digest)
		if (src === undefined) return []
		return [
			{
				source: src.name,
				locator: src.locator,
				licence: src.licence.identifier,
				evidence: src.licence.evidence,
				attribution: src.licence.attribution ?? '',
			},
		]
	})
	return renderCSV(table)
}

/** Scans text across every deterministic Foundry hygiene dimension and returns sorted findings. */
export function scanHygiene(
	text: string,
	options?: FoundryHygieneOptions,
): readonly FoundryFinding[] {
	if (!isString(text)) {
		throw new FoundryError('Hygiene scan input must be a string.', { code: 'ARGUMENT' })
	}
	if (
		options !== undefined &&
		(!isRecord(options) || (options.format !== undefined && !isLakeSourceFormat(options.format)))
	) {
		throw new FoundryError('Hygiene scan options format must be a valid LakeSourceFormat.', {
			code: 'ARGUMENT',
		})
	}
	if (options?.profile !== undefined && !isFoundryHygieneProfile(options.profile)) {
		throw new FoundryError('Hygiene scan options profile must be a valid FoundryHygieneProfile.', {
			code: 'ARGUMENT',
		})
	}
	const profile =
		options?.profile ??
		(options?.format === 'code'
			? 'code'
			: options?.format === 'csv' || options?.format === 'tsv'
				? 'tabular'
				: 'default')
	const isCode = profile === 'code'
	const isTabular = profile === 'tabular'
	if (!FOUNDRY_NON_WHITESPACE_PATTERN.test(text)) {
		const emptySpan: readonly [number, number] = Object.freeze([0, text.length])
		const emptyFinding: FoundryFinding = Object.freeze({ code: 'empty', span: emptySpan })
		return Object.freeze([emptyFinding])
	}
	const findings: FoundryFinding[] = []
	const triggers = {
		hasLt: false,
		hasAmp: false,
		hasSemi: false,
		hasCr: false,
		hasNonAscii: false,
		hasMojibakeLead: false,
		hasNewline: false,
		hasBracket: false,
		hasDotOrEllipsis: false,
		hasDot: false,
		hasHyphen: false,
		hasPipe: false,
		hasDigit0: false,
		hasDigit2: false,
		mayTruncate: false,
		hasTripleSpaceOrTab: false,
		hasTripleNewline: false,
		hasDoubleNbsp: false,
		spaceTabRun: 0,
		newlineRun: 0,
		nbspRun: 0,
	}
	// Only a control character other than tab, LF, and CR, or a non-ASCII one, needs the ordered walk.
	if (/[^\t\n\r -~]/.test(text)) {
		for (let index = 0; index < text.length; index += 1) {
			const code = text.charCodeAt(index)
			if (code === 0x20 || code === 0x09) {
				triggers.spaceTabRun += 1
				if (triggers.spaceTabRun === 3) triggers.hasTripleSpaceOrTab = true
				triggers.newlineRun = 0
				triggers.nbspRun = 0
			} else if (code === 0x0a) {
				triggers.hasNewline = true
				triggers.newlineRun += 1
				if (triggers.newlineRun === 3) triggers.hasTripleNewline = true
				triggers.spaceTabRun = 0
				triggers.nbspRun = 0
			} else if (code === 0x00a0) {
				triggers.hasNonAscii = true
				triggers.nbspRun += 1
				if (triggers.nbspRun === 2) triggers.hasDoubleNbsp = true
				triggers.spaceTabRun = 0
				triggers.newlineRun = 0
			} else {
				triggers.spaceTabRun = 0
				triggers.newlineRun = 0
				triggers.nbspRun = 0
				if (code >= 0x80) {
					triggers.hasNonAscii = true
					if (
						code === 0xfffd ||
						code === 0x00c3 ||
						code === 0x00e2 ||
						code === 0x00c2 ||
						code === 0x00ef
					) {
						triggers.hasMojibakeLead = true
					} else if (code === 0x2026) {
						triggers.hasDotOrEllipsis = true
					}
					if (
						code <= 0x9f ||
						code === 0x00ad ||
						(code >= 0x200b && code <= 0x200d) ||
						(code >= 0x202a && code <= 0x202e) ||
						code === 0x2060 ||
						(code >= 0x2066 && code <= 0x2069) ||
						code === 0xfeff
					) {
						const span: readonly [number, number] = Object.freeze([index, index + 1])
						findings.push(Object.freeze({ code: 'control', span }))
					}
				} else if (code <= 0x1f || code === 0x7f) {
					if (code === 0x0d) {
						triggers.hasCr = true
					} else {
						const span: readonly [number, number] = Object.freeze([index, index + 1])
						findings.push(Object.freeze({ code: 'control', span }))
					}
				} else {
					switch (code) {
						case 0x26:
							triggers.hasAmp = true
							break
						case 0x2d:
							triggers.hasHyphen = true
							break
						case 0x2e:
							triggers.hasDot = true
							triggers.hasDotOrEllipsis = true
							break
						case 0x30:
							triggers.hasDigit0 = true
							break
						case 0x32:
							triggers.hasDigit2 = true
							break
						case 0x3b:
							triggers.hasSemi = true
							break
						case 0x3c:
							triggers.hasLt = true
							break
						case 0x5b:
							triggers.hasBracket = true
							break
						case 0x7c:
							triggers.hasPipe = true
							break
					}
				}
			}
		}
	} else {
		triggers.hasLt = text.includes('<')
		triggers.hasAmp = text.includes('&')
		triggers.hasSemi = text.includes(';')
		triggers.hasCr = text.includes('\r')
		triggers.hasNewline = text.includes('\n')
		triggers.hasBracket = text.includes('[')
		triggers.hasDot = text.includes('.')
		triggers.hasDotOrEllipsis = triggers.hasDot
		triggers.hasHyphen = text.includes('-')
		triggers.hasPipe = text.includes('|')
		triggers.hasDigit0 = text.includes('0')
		triggers.hasDigit2 = text.includes('2')
		triggers.hasTripleSpaceOrTab = /[ \t]{3}/u.test(text)
		triggers.hasTripleNewline = text.includes('\n\n\n')
	}
	if (triggers.hasDotOrEllipsis) {
		for (let idx = text.length - 1; idx >= 0; idx -= 1) {
			const code = text.charCodeAt(idx)
			if (code === 0x20 || (code >= 0x09 && code <= 0x0d)) continue
			if (code === 0x2e || code === 0x5d || code === 0x2026 || code >= 0x80) {
				triggers.mayTruncate = true
			}
			break
		}
	}
	if (!isCode && (triggers.hasNewline || triggers.hasCr)) {
		const firstState = { end: text.length, sepLen: 0 }
		if (triggers.hasCr) {
			for (let pos = 0; pos < text.length; pos += 1) {
				const ch = text.charCodeAt(pos)
				if (ch === 0x0a) {
					firstState.end = pos
					firstState.sepLen = 1
					break
				}
				if (ch === 0x0d) {
					firstState.end = pos
					firstState.sepLen = text.charCodeAt(pos + 1) === 0x0a ? 2 : 1
					break
				}
			}
		} else {
			firstState.end = text.indexOf('\n')
			firstState.sepLen = 1
		}
		const win = {
			scanCursor: firstState.end + firstState.sepLen,
			prevLine: '',
			currLine: text.slice(0, firstState.end),
			currOffset: 0,
			hasNext: firstState.sepLen > 0,
			runStartOffset: 0,
			runCount: 0,
			runLine: '',
		}
		for (let lineIdx = 0; lineIdx <= text.length; lineIdx += 1) {
			const nextStart = win.scanCursor
			const nextState = { end: text.length, sepLen: 0 }
			if (win.hasNext) {
				if (triggers.hasCr) {
					for (let nextPos = nextStart; nextPos < text.length; nextPos += 1) {
						const ch = text.charCodeAt(nextPos)
						if (ch === 0x0a) {
							nextState.end = nextPos
							nextState.sepLen = 1
							break
						}
						if (ch === 0x0d) {
							nextState.end = nextPos
							nextState.sepLen = text.charCodeAt(nextPos + 1) === 0x0a ? 2 : 1
							break
						}
					}
				} else {
					const nextEnd = text.indexOf('\n', nextStart)
					if (nextEnd !== -1) {
						nextState.end = nextEnd
						nextState.sepLen = 1
					}
				}
				win.scanCursor = nextState.end + nextState.sepLen
			}
			const rawLine = win.currLine
			const nextLine = win.hasNext ? text.slice(nextStart, nextState.end) : ''
			const trimmedLine = rawLine.trim()
			const isDelimLine =
				(trimmedLine.length >= 8 || (triggers.hasPipe && rawLine.includes(' | '))) &&
				FOUNDRY_DELIM_LINE_PATTERN.test(trimmedLine)
			if (trimmedLine.length >= 8 && !isDelimLine && trimmedLine === win.runLine) {
				win.runCount += 1
				if (win.runCount === 4) {
					const startOffset = win.runStartOffset
					const endOffset = win.currOffset + rawLine.length
					const span: readonly [number, number] = Object.freeze([
						startOffset,
						Math.max(startOffset + 1, endOffset),
					])
					findings.push(Object.freeze({ code: 'repetition', span }))
				}
			} else {
				win.runStartOffset = win.currOffset
				win.runCount = trimmedLine.length >= 8 && !isDelimLine ? 1 : 0
				win.runLine = trimmedLine
			}
			if (triggers.hasPipe) {
				const isMarkdownHeaderDelim =
					rawLine.includes('|') && FOUNDRY_MD_HEADER_DELIM_PATTERN.test(nextLine)
				const isCompactHeader =
					!isMarkdownHeaderDelim &&
					!trimmedLine.startsWith('|') &&
					rawLine.includes(' | ') &&
					!win.prevLine.includes('|') &&
					nextLine.includes(' | ') &&
					!isDelimLine
				if (isMarkdownHeaderDelim || isCompactHeader) {
					const stripped = trimmedLine.replace(/^\|/u, '').replace(/(?<!\\)\|$/u, '')
					const rawCols = stripped.split(/(?<!\\)\|/u)
					const seenCols = new Set<string>()
					const dupState = { found: false }
					for (let colIdx = 0; colIdx < rawCols.length; colIdx += 1) {
						const rawCol = rawCols[colIdx] ?? ''
						const col = rawCol.replaceAll('\\|', '|').replace(/\s+/gu, ' ').trim().toLowerCase()
						if (!FOUNDRY_LETTER_OR_NUM_PATTERN.test(col)) continue
						if (seenCols.has(col)) {
							dupState.found = true
							break
						}
						seenCols.add(col)
					}
					if (dupState.found) {
						const startOffset = win.currOffset
						const span: readonly [number, number] = Object.freeze([
							startOffset,
							Math.max(startOffset + 1, startOffset + rawLine.length),
						])
						findings.push(Object.freeze({ code: 'table', span }))
					}
				}
			}
			if (!win.hasNext) break
			win.prevLine = rawLine
			win.currLine = nextLine
			win.currOffset = nextStart
			win.hasNext = nextState.sepLen > 0
		}
	}
	for (let ruleIdx = 0; ruleIdx < FOUNDRY_HYGIENE_RULES.length; ruleIdx += 1) {
		const rule = FOUNDRY_HYGIENE_RULES[ruleIdx]
		if (rule === undefined) continue
		if (isCode && rule.code === 'markup') continue
		const sourcePattern =
			isCode && rule.code === 'spacing'
				? FOUNDRY_CODE_SPACING_PATTERN
				: isCode && rule.code === 'repetition'
					? FOUNDRY_CODE_REPETITION_PATTERN
					: isTabular && rule.code === 'spacing'
						? FOUNDRY_TABULAR_SPACING_PATTERN
						: rule.pattern
		const ruleSource = sourcePattern.source
		if (rule.code === 'markup') {
			if (ruleSource.startsWith('<!--')) {
				if (!triggers.hasLt) continue
			} else if (ruleSource.startsWith('&')) {
				if (!triggers.hasAmp || !triggers.hasSemi) continue
			}
		} else if (rule.code === 'foreign') {
			if (!triggers.hasNonAscii) continue
		} else if (rule.code === 'mojibake') {
			if (ruleIdx === 0 || ruleIdx === 1) {
				if (!triggers.hasNonAscii || !triggers.hasMojibakeLead) continue
			} else if (ruleSource.includes('201[cd]')) {
				if (!triggers.hasDigit2 || !text.includes('201')) continue
			} else if (ruleSource.startsWith('(?<![\\w.])20ac')) {
				if (!triggers.hasDigit2 || !text.includes('20')) continue
			} else if (ruleSource.startsWith('(?<![a-z])a0')) {
				if (!triggers.hasDigit0) continue
			}
		} else if (rule.code === 'marker') {
			if (!triggers.hasLt && !triggers.hasBracket) continue
		} else if (rule.code === 'truncation') {
			if (!triggers.mayTruncate) continue
		} else if (rule.code === 'spacing') {
			const mayHaveSpacing = isCode
				? triggers.hasCr || triggers.hasTripleNewline
				: isTabular
					? triggers.hasCr || triggers.hasTripleNewline || triggers.hasDoubleNbsp
					: triggers.hasCr ||
						triggers.hasTripleSpaceOrTab ||
						triggers.hasTripleNewline ||
						triggers.hasDoubleNbsp
			if (!mayHaveSpacing) continue
		} else if (rule.code === 'leak') {
			if (!triggers.hasHyphen && !triggers.hasDot) continue
		}
		const regex = new RegExp(sourcePattern.source, sourcePattern.flags)
		const matchState = { match: regex.exec(text) }
		for (let iter = 0; iter <= text.length && matchState.match !== null; iter += 1) {
			const match = matchState.match
			const matched = match[0] ?? ''
			const start = match.index
			if (!(isCode && rule.code === 'boilerplate' && /^all rights reserved$/iu.test(matched))) {
				const end = start + Math.max(1, matched.length)
				const span: readonly [number, number] = Object.freeze([start, end])
				findings.push(Object.freeze({ code: rule.code, span }))
			}
			if (matched.length === 0) {
				regex.lastIndex += 1
			}
			matchState.match = regex.exec(text)
		}
	}
	if (findings.length === 0) return FOUNDRY_EMPTY_FINDINGS
	if (findings.length > 1) {
		findings.sort((left, right) => left.span[0] - right.span[0] || left.span[1] - right.span[1])
	}
	return Object.freeze(findings)
}

/** Scans a `FoundryRecord` (including `prompt`, `notes`, and `completion`) so empty completions never hide. */
export function scanFoundryRecordHygiene(record: FoundryRecord): readonly FoundryFinding[] {
	const hasPrompt = record.prompt !== undefined && record.prompt.length > 0
	const notes = record.notes
	const noteCheck = { hasNotes: false }
	if (notes !== undefined) {
		for (let index = 0; index < notes.length; index += 1) {
			const note = notes[index]
			if (note !== undefined && note.length > 0) {
				noteCheck.hasNotes = true
				break
			}
		}
	}
	if (!hasPrompt && !noteCheck.hasNotes) {
		return scanHygiene(record.completion)
	}
	const parts: string[] = []
	if (hasPrompt && record.prompt !== undefined) {
		parts.push(record.prompt)
	}
	if (noteCheck.hasNotes && notes !== undefined) {
		for (let index = 0; index < notes.length; index += 1) {
			const note = notes[index]
			if (note !== undefined && note.length > 0) {
				parts.push(note)
			}
		}
	}
	parts.push(record.completion)
	const combinedText = parts.join('\n')
	const completionOffset = combinedText.length - record.completion.length
	const baseFindings = scanHygiene(combinedText)
	if (
		!FOUNDRY_NON_WHITESPACE_PATTERN.test(record.completion) &&
		!baseFindings.some((item) => item.code === 'empty')
	) {
		const span: readonly [number, number] = Object.freeze([completionOffset, combinedText.length])
		const emptyFinding: FoundryFinding = Object.freeze({ code: 'empty', span })
		return Object.freeze(
			[...baseFindings, emptyFinding].sort(
				(left, right) => left.span[0] - right.span[0] || left.span[1] - right.span[1],
			),
		)
	}
	return baseFindings
}

/** Aggregates scanned hygiene findings and basic length statistics for a `FoundryRecord`. */
export function computeHygieneMetrics(
	record: FoundryRecord,
	findings?: readonly FoundryFinding[],
): Readonly<Record<string, number>> {
	const charsState = { total: record.completion.length }
	if (record.prompt !== undefined && record.prompt.length > 0) {
		charsState.total += record.prompt.length + 1
	}
	if (record.notes !== undefined) {
		for (let index = 0; index < record.notes.length; index += 1) {
			const note = record.notes[index]
			if (note !== undefined && note.length > 0) {
				charsState.total += note.length + 1
			}
		}
	}
	const activeFindings = findings ?? scanFoundryRecordHygiene(record)
	const counts = {
		empty: 0,
		mojibake: 0,
		control: 0,
		markup: 0,
		boilerplate: 0,
		repetition: 0,
		truncation: 0,
		spacing: 0,
		foreign: 0,
		marker: 0,
		leak: 0,
		table: 0,
	}
	for (let index = 0; index < activeFindings.length; index += 1) {
		const finding = activeFindings[index]
		if (finding === undefined) continue
		switch (finding.code) {
			case 'empty': {
				counts.empty += 1
				break
			}
			case 'mojibake': {
				counts.mojibake += 1
				break
			}
			case 'control': {
				counts.control += 1
				break
			}
			case 'markup': {
				counts.markup += 1
				break
			}
			case 'boilerplate': {
				counts.boilerplate += 1
				break
			}
			case 'repetition': {
				counts.repetition += 1
				break
			}
			case 'truncation': {
				counts.truncation += 1
				break
			}
			case 'spacing': {
				counts.spacing += 1
				break
			}
			case 'foreign': {
				counts.foreign += 1
				break
			}
			case 'marker': {
				counts.marker += 1
				break
			}
			case 'leak': {
				counts.leak += 1
				break
			}
			case 'table': {
				counts.table += 1
				break
			}
			default: {
				break
			}
		}
	}
	return Object.freeze({
		'hygiene.empty': counts.empty,
		'hygiene.mojibake': counts.mojibake,
		'hygiene.control': counts.control,
		'hygiene.markup': counts.markup,
		'hygiene.boilerplate': counts.boilerplate,
		'hygiene.repetition': counts.repetition,
		'hygiene.truncation': counts.truncation,
		'hygiene.spacing': counts.spacing,
		'hygiene.foreign': counts.foreign,
		'hygiene.marker': counts.marker,
		'hygiene.leak': counts.leak,
		'hygiene.table': counts.table,
		'hygiene.total': activeFindings.length,
		'length.chars': charsState.total,
		'length.completion': record.completion.length,
	})
}

/** Formats one {@link FoundryFinding} into a concise diagnostic tag without quoting source text. */
export function describeFinding(finding: FoundryFinding): string {
	return `${finding.code}@[${finding.span[0]},${finding.span[1]})`
}

/** Removes raw or Markdown-escaped LaTeX `<tex-math>` and `\documentclass` preambles before clean scoring. */
export function stripLatexPreamble(text: string): string {
	return text
		.replace(/<tex-math\b[^>]*>[\s\S]*?<\/tex-math>/giu, ' ')
		.replace(
			/\\{1,2}documentclass(?:\\?\[[^\]]*\\?\])?\\?\{[^}]*\\?\}[\s\S]*?\\{1,2}begin\\?\{document\\?\}/gu,
			' ',
		)
		.replace(
			/\\{1,2}documentclass(?:\\?\[[^\]]*\\?\])?\\?\{[^}]*\\?\}(?:\s*\\{1,2}(?:usepackage|setlength|DeclareMathOperator|newcommand|renewcommand)(?:\\?\[[^\]]*\\?\])?(?:\\?\{[^}]*\\?\}){1,2})+/gu,
			' ',
		)
		.replace(/\\{1,2}begin\\?\{document\\?\}/gu, ' ')
		.replace(/\\{1,2}end\\?\{document\\?\}/gu, ' ')
}

/** Normalizes line endings and leading/trailing whitespace deterministically. */
export function normalizeCanonicalText(text: string): string {
	return text.replace(/\r\n?/gu, '\n').trim()
}

/** Repairs unambiguous punctuation mojibake, comments, entities, and spacing deterministically while preserving binary or markup flaws for hygiene checks. */
export function normalizeFoundryText(
	text: string,
	options?: { readonly format?: LakeSourceFormat },
): string {
	if (!isString(text)) {
		throw new FoundryError('Foundry text normalization input must be a string.', {
			code: 'ARGUMENT',
		})
	}
	if (
		options !== undefined &&
		(!isRecord(options) || (options.format !== undefined && !isLakeSourceFormat(options.format)))
	) {
		throw new FoundryError('Foundry text normalization format must be a valid LakeSourceFormat.', {
			code: 'ARGUMENT',
		})
	}
	if (options?.format === 'code') {
		const codeNormalized = text
			.replace(/^\uFEFF/gu, '')
			.replace(/\r\n?/gu, '\n')
			.split('\n')
			.map((line) => line.replace(/[ \t]+$/gu, ''))
			.join('\n')
			.replace(/\n{3,}/gu, '\n\n')
			.replace(/^\n+|\n+$/gu, '')
		return codeNormalized.replace(/[ \t\n\r]/gu, '').length === 0 ? '' : codeNormalized
	}
	const normFlags = {
		hasNonAscii: false,
		hasC2: false,
		hasE2: false,
		hasEuroOr80: false,
		hasBomOrZeroWidth: false,
		hasSpaceLike: false,
		hasLt: false,
		hasAmp: false,
		hasSemi: false,
		hasCr: false,
	}
	if (/[\u0080-\uffff]/.test(text)) {
		for (let index = 0; index < text.length; index += 1) {
			const code = text.charCodeAt(index)
			if (code >= 0x80) {
				normFlags.hasNonAscii = true
				if (code === 0x00c2) {
					normFlags.hasC2 = true
				} else if (code === 0x00e2) {
					normFlags.hasE2 = true
				} else if (code === 0x20ac || code === 0x0080) {
					normFlags.hasEuroOr80 = true
				} else if (
					code === 0xfeff ||
					code === 0x00ef ||
					code === 0x00ad ||
					code === 0x200b ||
					code === 0x2060
				) {
					normFlags.hasBomOrZeroWidth = true
				} else if (
					code === 0x00a0 ||
					(code >= 0x2000 && code <= 0x200a) ||
					code === 0x202f ||
					code === 0x205f
				) {
					normFlags.hasSpaceLike = true
				}
			} else if (code === 0x0d) {
				normFlags.hasCr = true
			} else if (code === 0x3c) {
				normFlags.hasLt = true
			} else if (code === 0x26) {
				normFlags.hasAmp = true
			} else if (code === 0x3b) {
				normFlags.hasSemi = true
			}
		}
	} else {
		normFlags.hasCr = text.includes('\r')
		normFlags.hasLt = text.includes('<')
		normFlags.hasAmp = text.includes('&')
		normFlags.hasSemi = text.includes(';')
	}
	const state = { repaired: text }
	if (normFlags.hasNonAscii) {
		if (normFlags.hasC2) {
			state.repaired = state.repaired
				.replace(/\u00c2\u00a0/gu, ' ')
				.replace(/\u00c2([\u00a2-\u00bf])/gu, '$1')
		}
		if (normFlags.hasBomOrZeroWidth) {
			state.repaired = state.repaired.replace(
				/\uFEFF|\u00ef\u00bb\u00bf|\u00AD|\u200B|\u2060/gu,
				'',
			)
		}
		if (normFlags.hasE2 && normFlags.hasEuroOr80) {
			state.repaired = state.repaired
				.replace(/\u00e2(?:\u20ac|\u0080)(?:\u2122|\u0099)/gu, "'")
				.replace(/\u00e2(?:\u20ac|\u0080)(?:\u02dc|\u0098)/gu, "'")
				.replace(/\u00e2(?:\u20ac|\u0080)(?:\u2014|\u201d|\u0094)/gu, '\u2014')
				.replace(/\u00e2(?:\u20ac|\u0080)(?:\u2013|\u201c|\u0093)/gu, '\u2013')
				.replace(/\u00e2(?:\u20ac|\u0080)(?:\u0153|\u009c)/gu, '"')
				.replace(/\u00e2(?:\u20ac|\u0080)\u009d/gu, '"')
				.replace(/\u00e2(?:\u20ac|\u0080)(?:\u2026|\u00a6)/gu, '\u2026')
				.replace(/\u00e2(?:\u20ac|\u0080)(?:\u2022|\u00a2)/gu, '\u2022')
		}
		if (normFlags.hasSpaceLike) {
			state.repaired = state.repaired.replace(/[\u00a0\u2000-\u200a\u202f\u205f]/gu, ' ')
		}
	}
	// `&amp;` decodes last, so the next pass resolves any entity it exposes, such as `&amp;nbsp;`.
	for (let pass = 0; pass < 3; pass += 1) {
		const previous = state.repaired
		if (normFlags.hasLt && state.repaired.includes('<!--')) {
			state.repaired = state.repaired.replace(/<!--[\s\S]*?-->/gu, ' ')
		}
		if (normFlags.hasAmp && normFlags.hasSemi) {
			state.repaired = state.repaired
				.replace(/&(?:nbsp|#160|#x0*a0);/giu, ' ')
				.replace(/&mdash;/giu, '\u2014')
				.replace(/&ndash;/giu, '\u2013')
				.replace(/&(?:rsquo|lsquo|apos|#39|#x0*27);/giu, "'")
				.replace(/&(?:rdquo|ldquo|quot);/giu, '"')
				.replace(/&hellip;/giu, '\u2026')
				.replace(/&amp;/giu, '&')
		}
		if (state.repaired === previous) break
	}
	if (normFlags.hasCr) {
		state.repaired = state.repaired.replace(/\r\n?/gu, '\n')
	}
	// Every line rule needs two adjacent spaces, a tab, or a space that ends a line.
	const joined =
		state.repaired.includes('  ') ||
		state.repaired.includes('\t') ||
		state.repaired.includes(' \n') ||
		state.repaired.endsWith(' ')
			? state.repaired
					.split('\n')
					.map((line) => {
						const trimmedEnd = line.replace(/[ \t]+$/gu, '')
						const collapsedLead = trimmedEnd.replace(/^[ \t]{3,}/gu, '  ')
						return collapsedLead.replace(/(\S)[ \t]{2,}/gu, '$1 ')
					})
					.join('\n')
			: state.repaired
	const collapsed = joined.includes('\n\n\n') ? joined.replace(/\n{3,}/gu, '\n\n') : joined
	const trimState = { start: 0, end: collapsed.length }
	for (let idx = 0; idx < collapsed.length; idx += 1) {
		const code = collapsed.charCodeAt(idx)
		if (code !== 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) {
			trimState.start = idx
			break
		}
		trimState.start = idx + 1
	}
	if (trimState.start === collapsed.length) return ''
	for (let idx = collapsed.length - 1; idx >= trimState.start; idx -= 1) {
		const code = collapsed.charCodeAt(idx)
		if (code !== 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) {
			trimState.end = idx + 1
			break
		}
	}
	return trimState.start === 0 && trimState.end === collapsed.length
		? collapsed
		: collapsed.slice(trimState.start, trimState.end)
}

/**
 * Scrubs emails, SSNs, credentials, and context-validated PII without corrupting numeric tables.
 *
 * @remarks
 * Bare dotted quads and phone-like tuples inside `modality: 'tabular'`, Markdown pipe-table rows,
 * or semantic `v1.2.3.4` version tokens stay intact unless contact-labeled.
 */
export function scrubFoundryPII(text: string, options?: PIIScrubOptions): PIIScrubResult {
	if (!isString(text)) {
		throw new FoundryError('PII scrub input must be a string.', { code: 'ARGUMENT' })
	}
	const allowUnlabeled = (options?.tables ?? true) && options?.modality !== 'tabular'

	// Scrub multi-line secrets (such as PEM private keys) across the full text before splitting lines.
	const counts = {
		secrets: 0,
		emails: 0,
		ssns: 0,
		phones: 0,
		ips: 0,
	}
	// Private clones keep the exported global patterns free of `lastIndex` state across calls.
	const slot = Symbol.for('@orkestrel/foundry:piiRegexCache')
	const existing: unknown = Reflect.get(scrubFoundryPII, slot)
	const cache: Map<string, RegExp> = existing instanceof Map ? existing : new Map()
	if (!(existing instanceof Map)) {
		Reflect.set(scrubFoundryPII, slot, cache)
	}

	// Every `FOUNDRY_SECRET_PII_PATTERN` branch requires one of these case-sensitive substrings.
	const hasSecretCandidate =
		(text.includes('-') &&
			(text.includes('sk-') ||
				text.includes('glpat-') ||
				text.includes('-----BEGIN ') ||
				text.includes('-----END ') ||
				(text.includes('xox') &&
					(text.includes('xoxb-') ||
						text.includes('xoxa-') ||
						text.includes('xoxp-') ||
						text.includes('xoxr-') ||
						text.includes('xoxs-'))))) ||
		(text.includes('_') &&
			(text.includes('sk_') ||
				text.includes('github_pat_') ||
				text.includes('npm_') ||
				text.includes('hf_') ||
				(text.includes('gh') &&
					(text.includes('gho_') ||
						text.includes('ghp_') ||
						text.includes('ghr_') ||
						text.includes('ghs_') ||
						text.includes('ghu_'))))) ||
		text.includes('AKIA') ||
		text.includes('AIza')
	const secretState = { text, converged: !hasSecretCandidate }
	if (hasSecretCandidate) {
		const secretRegex =
			cache.get('secret') ??
			new RegExp(FOUNDRY_SECRET_PII_PATTERN.source, FOUNDRY_SECRET_PII_PATTERN.flags)
		cache.set('secret', secretRegex)
		for (let pass = 0; pass < 16; pass += 1) {
			secretRegex.lastIndex = 0
			const nextSecretText = secretState.text.replace(secretRegex, () => {
				counts.secrets += 1
				return '[SECRET]'
			})
			if (nextSecretText === secretState.text) {
				secretState.converged = true
				break
			}
			secretState.text = nextSecretText
		}
	}
	if (!secretState.converged) {
		throw new FoundryError('PII secret scrubbing failed to converge within 16 passes.', {
			code: 'SEAL',
		})
	}
	const secretScrubbed = secretState.text
	const lines = secretScrubbed.includes('\r')
		? secretScrubbed.split(/\r?\n/u)
		: secretScrubbed.split('\n')
	const lineState: { outLines: string[] | undefined } = {
		outLines: undefined,
	}

	for (let lineIdx = 0; lineIdx < lines.length; lineIdx += 1) {
		const line = lines[lineIdx] ?? ''
		const current = { text: line, converged: false }
		for (let pass = 0; pass < 16; pass += 1) {
			const beforePass = current.text
			// Replacements only remove digits, dots, `@`, and `-`, so one scan bounds the whole pass.
			const scan = { digits: 0, dots: 0, hasAt: false, hasHyphen: false }
			for (let idx = 0; idx < current.text.length; idx += 1) {
				const code = current.text.charCodeAt(idx)
				if (code >= 0x30 && code <= 0x39) {
					if (scan.digits < 9) scan.digits += 1
				} else if (code === 0x40) {
					scan.hasAt = true
				} else if (code === 0x2d) {
					scan.hasHyphen = true
				} else if (code === 0x2e) {
					if (scan.dots < 3) scan.dots += 1
				}
			}
			if (!scan.hasAt && scan.digits < 4) {
				current.converged = true
				break
			}
			if (scan.hasAt) {
				const emailRegex =
					cache.get('email') ??
					new RegExp(FOUNDRY_EMAIL_PII_PATTERN.source, FOUNDRY_EMAIL_PII_PATTERN.flags)
				cache.set('email', emailRegex)
				emailRegex.lastIndex = 0
				current.text = current.text.replace(emailRegex, () => {
					counts.emails += 1
					return '[EMAIL]'
				})
			}
			if (scan.digits >= 9 && scan.hasHyphen) {
				const ssnRegex =
					cache.get('ssn') ??
					new RegExp(FOUNDRY_SSN_PII_PATTERN.source, FOUNDRY_SSN_PII_PATTERN.flags)
				cache.set('ssn', ssnRegex)
				ssnRegex.lastIndex = 0
				current.text = current.text.replace(ssnRegex, () => {
					counts.ssns += 1
					return '[SSN]'
				})
			}
			if (scan.digits >= 7) {
				const labeledPhoneRegex =
					cache.get('labeledPhone') ??
					new RegExp(
						FOUNDRY_LABELED_PHONE_PII_PATTERN.source,
						FOUNDRY_LABELED_PHONE_PII_PATTERN.flags,
					)
				cache.set('labeledPhone', labeledPhoneRegex)
				labeledPhoneRegex.lastIndex = 0
				current.text = current.text.replace(labeledPhoneRegex, (match) => {
					if (!hasValidPhoneDigitCount(match, true)) return match
					counts.phones += 1
					return '[PHONE]'
				})
			}
			if (
				allowUnlabeled &&
				(scan.digits >= 8 || (scan.digits >= 4 && scan.dots >= 3)) &&
				!current.text.trimStart().startsWith('|')
			) {
				if (scan.digits >= 8) {
					const prosePhoneRegex =
						cache.get('prosePhone') ??
						new RegExp(
							FOUNDRY_PROSE_PHONE_PII_PATTERN.source,
							FOUNDRY_PROSE_PHONE_PII_PATTERN.flags,
						)
					cache.set('prosePhone', prosePhoneRegex)
					prosePhoneRegex.lastIndex = 0
					current.text = current.text.replace(prosePhoneRegex, (match) => {
						if (!hasValidPhoneDigitCount(match, false)) return match
						counts.phones += 1
						return '[PHONE]'
					})
				}
				if (scan.digits >= 4 && scan.dots >= 3) {
					const ipRegex =
						cache.get('ip') ??
						new RegExp(FOUNDRY_PROSE_IP_PII_PATTERN.source, FOUNDRY_PROSE_IP_PII_PATTERN.flags)
					cache.set('ip', ipRegex)
					ipRegex.lastIndex = 0
					current.text = current.text.replace(ipRegex, (match, offset: number, whole: string) => {
						const before = whole.slice(Math.max(0, offset - 16), offset)
						if (FOUNDRY_VERSION_PREFIX_PATTERN.test(before)) return match
						counts.ips += 1
						return '[IP]'
					})
				}
			}
			if (current.text === beforePass) {
				current.converged = true
				break
			}
		}
		if (!current.converged) {
			throw new FoundryError('PII line scrubbing failed to converge within 16 passes.', {
				code: 'SEAL',
			})
		}
		if (current.text !== line) {
			if (lineState.outLines === undefined) {
				lineState.outLines = lines.slice(0, lineIdx)
			}
			lineState.outLines.push(current.text)
		} else if (lineState.outLines !== undefined) {
			lineState.outLines.push(line)
		}
	}

	const finalText =
		lineState.outLines !== undefined
			? lineState.outLines.join('\n')
			: secretScrubbed.includes('\r')
				? lines.join('\n')
				: secretScrubbed
	const replacements = counts.emails + counts.ssns + counts.phones + counts.ips + counts.secrets
	return Object.freeze({
		text: finalText,
		replacements,
		emails: counts.emails,
		ssns: counts.ssns,
		phones: counts.phones,
		ips: counts.ips,
		secrets: counts.secrets,
	})
}

/** Splits oversized documents along paragraph/line boundaries and filters empty chunks. */
export function splitFoundryTextChunks(
	text: string,
	limit = FOUNDRY_CHUNK_CHAR_LIMIT,
): readonly string[] {
	if (!isSafeInteger(limit) || limit < 128) {
		throw new FoundryError('Chunk character limit must be an integer >= 128.', {
			code: 'ARGUMENT',
			context: { limit },
		})
	}
	const steps: Array<{ readonly text: string; readonly end: number }> = []
	if (text.length <= limit) {
		steps.push({ text, end: text.length })
	} else {
		while (true) {
			const offset = steps[steps.length - 1]?.end ?? 0
			if (offset >= text.length) break
			const remaining = text.length - offset
			if (remaining <= limit) {
				steps.push({ text: text.slice(offset), end: text.length })
				break
			}
			const end = offset + limit
			const windowSlice = text.slice(offset, end)
			const paraBreak = windowSlice.lastIndexOf('\n\n')
			const lineBreak = windowSlice.lastIndexOf('\n')
			const spaceBreak = windowSlice.lastIndexOf(' ')
			const minKeep = Math.floor(limit * 0.5)
			const rawCut =
				paraBreak >= minKeep
					? paraBreak + 2
					: lineBreak >= minKeep
						? lineBreak + 1
						: spaceBreak >= minKeep
							? spaceBreak + 1
							: limit
			const splitAt = offset + rawCut
			const prevCode = text.charCodeAt(splitAt - 1)
			const nextCode = text.charCodeAt(splitAt)
			const isSurrogateBoundary =
				rawCut > 1 &&
				prevCode >= 0xd800 &&
				prevCode <= 0xdbff &&
				nextCode >= 0xdc00 &&
				nextCode <= 0xdfff
			const cutOffset = isSurrogateBoundary ? rawCut - 1 : rawCut
			steps.push({
				text: text.slice(offset, offset + cutOffset).trimEnd(),
				end: offset + cutOffset,
			})
		}
	}
	return Object.freeze(steps.map((step) => step.text).filter((piece) => piece.length > 0))
}

/**
 * Splits oversized documents along paragraph/line boundaries and computes per-chunk SHA-256 digests.
 */
export async function chunkFoundryText(
	text: string,
	limit = FOUNDRY_CHUNK_CHAR_LIMIT,
): Promise<
	ReadonlyArray<{
		readonly text: string
		readonly index: number
		readonly count: number
		readonly digest: Digest
	}>
> {
	const filtered = splitFoundryTextChunks(text, limit)
	const count = filtered.length
	const out = await Promise.all(
		filtered.map(async (chunkText, index) =>
			Object.freeze({
				text: chunkText,
				index,
				count,
				digest: await digestBytes(UTF8_ENCODER.encode(chunkText)),
			}),
		),
	)
	return Object.freeze(out)
}

/** Maps a token count to its canonical bucket (`xs`..`xl`). */
export function classifyTokenBucket(tokens: number): LakeTokenBucket {
	if (tokens <= 512) return 'xs'
	if (tokens <= 2048) return 's'
	if (tokens <= 8192) return 'm'
	if (tokens <= 32_768) return 'l'
	return 'xl'
}

/**
 * Computes a deterministic 48-bit curriculum sampling key in `[0, 2^48 - 1]` for monotonic scaling.
 */
export function computeSampleKey(domain: string, category: string, recordId: string): number {
	const input = `${domain}\0${category}\0${recordId}`
	let hi = 0x811c9dc5
	let lo = 0x9e3779b1
	for (let i = 0; i < input.length; i += 1) {
		const code = input.charCodeAt(i)
		hi = Math.imul(hi ^ code, 0x01000193) >>> 0
		lo = Math.imul(lo ^ ((code + i) & 0xff), 0x85ebca6b) >>> 0
	}
	return (hi & 0xffff) * 4_294_967_296 + lo
}

/** Returns permitted SPDX licence identifiers cumulative up to `scope`. */
export function allowedLicencesForScope(scope: FoundryScope): readonly string[] {
	if (scope === 'sovereign') {
		return FOUNDRY_SOVEREIGN_LICENCES
	}
	if (scope === 'adapter') {
		return Object.freeze([...FOUNDRY_SOVEREIGN_LICENCES, ...FOUNDRY_ADAPTER_LICENCES])
	}
	return Object.freeze([
		...FOUNDRY_SOVEREIGN_LICENCES,
		...FOUNDRY_ADAPTER_LICENCES,
		...FOUNDRY_EVALUATION_LICENCES,
	])
}

/** Enforces non-hosted provenance and verifies `provenance.licence` sits inside `allowed` SPDX codes. */
export function checkFoundryRowLicence(
	provenance: RowProvenance,
	allowed: readonly string[] = FOUNDRY_SOVEREIGN_LICENCES,
): void {
	checkRowProvenance(provenance)
	const id = provenance.licence.trim()
	if (id === 'US-Gov-PD' || !allowed.includes(id)) {
		throw new FoundryError(`Licence "${id}" is not permitted in target admission scope.`, {
			code: 'ARGUMENT',
			context: { licence: id, source: provenance.source },
		})
	}
}

/** Formats the combined normalized text surface inspected for overlap and MinHash deduplication. */
export function formatFoundryRecordText(record: FoundryRecord): string {
	return [
		...(record.prompt !== undefined && record.prompt.length > 0 ? [record.prompt] : []),
		...(record.notes !== undefined ? record.notes.filter((note) => note.length > 0) : []),
		record.completion,
	].join('\n')
}

/** Scans candidate Foundry records against reference text splits for exact and word-window overlap. */
export function scanFoundryOverlap(
	records: readonly FoundryRecord[],
	splits: Readonly<Record<string, readonly string[]>>,
	options?: FoundryOverlapGateOptions,
): FoundryOverlapGateResult {
	const windows =
		options?.windows !== undefined && options.windows.length > 0
			? options.windows
			: ([8, 13] as const)
	const recordNorms = records.map((record) =>
		extractNormalizedWords(formatFoundryRecordText(record)).join(' '),
	)
	const recordTexts = records.map(formatFoundryRecordText)
	const splitResults = Object.entries(splits).map(([split, texts]) => {
		const splitSet = new Set(texts.map((text) => extractNormalizedWords(text).join(' ')))
		const exact = recordNorms.filter((norm) => norm.length > 0 && splitSet.has(norm)).length
		const windowResults = windows.map((width) => {
			const res = scanSealedOverlap(recordTexts, texts, width)
			const matchedRows = new Set(res.matches.map((match) => match.candidate))
			const windowWitnesses: readonly FoundryOverlapWitness[] = res.matches.map((match) =>
				Object.freeze({
					split,
					window: width,
					position: match.offset,
					shingle: match.shingle,
				}),
			)
			return {
				entry: [width, matchedRows.size] as const,
				witnesses: windowWitnesses,
			}
		})
		return {
			overlap: Object.freeze({
				split,
				exact,
				windows: Object.freeze(Object.fromEntries(windowResults.map((item) => item.entry))),
			}),
			witnesses: windowResults.flatMap((item) => item.witnesses),
		}
	})
	const overlaps = splitResults.map((result) => result.overlap)
	const witnesses = splitResults.flatMap((result) => result.witnesses)
	const clean = overlaps.every(
		(entry) => entry.exact === 0 && Object.values(entry.windows).every((count) => count === 0),
	)
	return Object.freeze({
		overlaps: Object.freeze(overlaps),
		witnesses: Object.freeze(witnesses),
		clean,
	})
}

/** Throws `FoundryError('LEAK')` when any exact or word-window overlap witness is present. */
export function assertFoundryNoOverlap(
	records: readonly FoundryRecord[],
	splits: Readonly<Record<string, readonly string[]>>,
	options?: FoundryOverlapGateOptions,
): FoundryOverlapGateResult {
	const result = scanFoundryOverlap(records, splits, options)
	if (!result.clean) {
		throw new FoundryError(
			`Foundry overlap gate refused ${result.witnesses.length} witness matches across splits.`,
			{
				code: 'LEAK',
				context: { witnesses: result.witnesses.length, overlaps: result.overlaps },
			},
		)
	}
	return result
}

/** Computes normalized MinHash band agreement ratio across two `Uint32Array` signatures. */
export function measureMinHashSimilarity(left: Uint32Array, right: Uint32Array): number {
	const len = Math.min(left.length, right.length)
	if (len === 0) return 0
	let matched = 0
	for (let i = 0; i < len; i += 1) {
		if (left[i] === right[i]) matched += 1
	}
	return matched / len
}

/** Deduplicates Foundry records deterministically in insertion order using `@orkestrel/train` MinHash. */
export function deduplicateFoundryRecords(
	records: readonly FoundryRecord[],
	options?: FoundryMinHashOptions,
): FoundryDedupResult {
	const bandCount = options?.bands ?? MINHASH_BANDS
	const threshold = options?.threshold ?? MINHASH_THRESHOLD
	const decisions: Array<
		| {
				readonly kept: true
				readonly record: FoundryRecord
				readonly norm: string
				readonly signature: Uint32Array
				readonly bandKeys: ReadonlySet<string>
		  }
		| { readonly kept: false; readonly drop: FoundryDedupDrop }
	> = []

	for (const record of records) {
		const text = formatFoundryRecordText(record)
		const norm = extractNormalizedWords(text).join(' ')
		if (norm.length > 0) {
			const exactAnchor = decisions.find((entry) => entry.kept && entry.norm === norm)
			if (exactAnchor !== undefined && exactAnchor.kept) {
				decisions.push({
					kept: false,
					drop: Object.freeze({
						record: record.id,
						match: exactAnchor.record.id,
						similarity: 1,
					}),
				})
				continue
			}
		}

		const signature = computeMinHashSignature(text, options)
		const rowsPerBand = Math.max(1, Math.floor(signature.length / bandCount))
		const bandKeys = new Set(
			Array.from({ length: bandCount }, (_, band) => {
				const start = band * rowsPerBand
				const slice = signature.subarray(start, Math.min(signature.length, start + rowsPerBand))
				return `${band}:${Array.from(slice, (word) => word.toString(16).padStart(8, '0')).join('')}`
			}),
		)

		const bestMatch = decisions.reduce<
			{ readonly record: FoundryRecord; readonly similarity: number } | undefined
		>((best, prior) => {
			if (!prior.kept) return best
			const hasBandMatch = [...bandKeys].some((key) => prior.bandKeys.has(key))
			if (!hasBandMatch) return best
			const sim = measureMinHashSimilarity(signature, prior.signature)
			if (sim >= threshold && (best === undefined || sim > best.similarity)) {
				return { record: prior.record, similarity: sim }
			}
			return best
		}, undefined)

		if (bestMatch !== undefined) {
			decisions.push({
				kept: false,
				drop: Object.freeze({
					record: record.id,
					match: bestMatch.record.id,
					similarity: Math.round(bestMatch.similarity * 10_000) / 10_000,
				}),
			})
			continue
		}

		decisions.push({
			kept: true,
			record,
			norm,
			signature,
			bandKeys,
		})
	}

	return Object.freeze({
		kept: Object.freeze(decisions.flatMap((entry) => (entry.kept ? [entry.record] : []))),
		dropped: Object.freeze(decisions.flatMap((entry) => (entry.kept ? [] : [entry.drop]))),
	})
}

/** Evaluates deterministic hygiene, unordered numeric multiset fidelity, and polarity/enum invariants. */
export function checkFoundrySemanticDrift(
	sourceText: string,
	candidateText: string,
	scan: (text: string) => readonly number[],
	options?: FoundryDriftOptions,
): FoundrySemanticDriftResult {
	const expected = Object.freeze([...scan(sourceText)])
	const actual = Object.freeze([...scan(candidateText)])
	if (scanHygiene(candidateText).length > 0) {
		return Object.freeze({
			clean: false,
			reason: 'hygiene',
			numbers: Object.freeze({ expected, actual }),
		})
	}
	if (!matchesNumberMultiset(actual, expected, options?.tolerance)) {
		return Object.freeze({
			clean: false,
			reason: 'number_multiset',
			numbers: Object.freeze({ expected, actual }),
		})
	}
	const lower = candidateText.toLowerCase()
	if (
		options?.required !== undefined &&
		options.required.some((token) => !lower.includes(token.toLowerCase()))
	) {
		return Object.freeze({
			clean: false,
			reason: 'enum',
			numbers: Object.freeze({ expected, actual }),
		})
	}
	if (
		options?.forbidden !== undefined &&
		options.forbidden.some((token) => lower.includes(token.toLowerCase()))
	) {
		return Object.freeze({
			clean: false,
			reason: 'polarity',
			numbers: Object.freeze({ expected, actual }),
		})
	}
	return Object.freeze({
		clean: true,
		numbers: Object.freeze({ expected, actual }),
	})
}

/** Aggregates per-row loss events by chunk digest into causal traceback rankings. */
export function computeFoundryTraces(input: FoundryTracebackInput): readonly FoundryTrace[] {
	const totals = input.events.reduce(
		(acc, event) => ({
			loss: acc.loss + event.loss * event.count,
			tokens: acc.tokens + event.count,
		}),
		{ loss: 0, tokens: 0 },
	)
	const eventsByGroup = Map.groupBy(
		input.events.filter(
			(event) => event.group !== undefined && FOUNDRY_DIGEST_PATTERN.test(event.group),
		),
		(event) => event.group ?? '',
	)
	const overallMean = totals.tokens > 0 ? totals.loss / totals.tokens : 0
	const netGain = input.score.after - input.score.before
	return Object.freeze(
		input.chunks.map((chunk) => {
			const groupEvents = eventsByGroup.get(chunk.digest)
			if (groupEvents === undefined || groupEvents.length === 0) {
				return Object.freeze({ chunk: chunk.digest, delta: 0, alignment: 0 })
			}
			const groupTotals = groupEvents.reduce(
				(acc, ev) => ({
					loss: acc.loss + ev.loss * ev.count,
					tokens: acc.tokens + ev.count,
				}),
				{ loss: 0, tokens: 0 },
			)
			if (groupTotals.tokens === 0) {
				return Object.freeze({ chunk: chunk.digest, delta: 0, alignment: 0 })
			}
			const chunkMean = groupTotals.loss / groupTotals.tokens
			const excessLoss = chunkMean - overallMean
			const alignment =
				overallMean > 0 ? Math.max(-1, Math.min(1, 1 - excessLoss / overallMean)) : 0
			const delta = Math.round((-excessLoss + netGain * 0.1) * 1_000_000) / 1_000_000
			return Object.freeze({
				chunk: chunk.digest,
				delta,
				alignment: Math.round(alignment * 1_000_000) / 1_000_000,
			})
		}),
	)
}

/** Clones a regular expression with the global flag enabled so `lastIndex` never leaks across calls. */
export function cloneGlobalRegex(pattern: RegExp): RegExp {
	const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`
	return new RegExp(pattern.source, flags)
}

/** Appends `code` into `target` only when not already recorded. */
export function admitProseArtifactCode(
	target: readonly ProseArtifactCode[],
	code: ProseArtifactCode,
): readonly ProseArtifactCode[] {
	return target.includes(code) ? target : [...target, code]
}

/** Strips deterministic prose artifacts (`S1`–`S7`, back-matter, boilerplate) while preserving body wording. */
export function stripProseArtifacts(
	text: string,
	rules: readonly ProseArtifactRule[] = PROSE_ARTIFACT_RULES,
): ArtifactStripResult {
	const lines = text.replace(/\r\n/gu, '\n').split('\n')
	const headRules = rules.filter((rule) => rule.scope === 'head')
	const tailRules = rules.filter((rule) => rule.scope === 'tail')
	const lineRules = rules.filter((rule) => rule.scope === 'line')
	const truncateRules = rules.filter((rule) => rule.scope === 'truncate')
	const inlineRules = rules.filter((rule) => rule.scope === 'inline')
	const emptyStrips: readonly ProseArtifactCode[] = []

	const headScan = lines.slice(0, Math.min(8, lines.length)).reduce(
		(acc, rawLine, index) => {
			if (acc.stopped) return acc
			const trimmed = rawLine.trim()
			if (trimmed.length === 0) {
				return { start: index + 1, stopped: false, strips: acc.strips }
			}
			const lineHit = lineRules.find((rule) => rule.pattern.test(trimmed))
			if (lineHit !== undefined) {
				return {
					start: index + 1,
					stopped: false,
					strips: admitProseArtifactCode(acc.strips, lineHit.code),
				}
			}
			const headHit = headRules.find((rule) => {
				if (rule.code === 'lead_label') return false
				if (rule.code === 'numbered_subhead' && TERMINAL_PUNCT_PATTERN.test(trimmed)) return false
				return rule.pattern.test(trimmed)
			})
			if (headHit !== undefined) {
				return {
					start: index + 1,
					stopped: false,
					strips: admitProseArtifactCode(acc.strips, headHit.code),
				}
			}
			return { start: acc.start, stopped: true, strips: acc.strips }
		},
		{ start: 0, stopped: false, strips: emptyStrips },
	)

	const emptyKept: readonly string[] = []
	const bodyScan = lines.slice(headScan.start).reduce(
		(acc, rawLine) => {
			if (acc.stopped) return acc
			const trimmed = rawLine.trim()
			if (acc.kept.length >= 1) {
				const truncHit = truncateRules.find((rule) => rule.pattern.test(trimmed))
				if (truncHit !== undefined) {
					return {
						kept: acc.kept,
						stopped: true,
						strips: admitProseArtifactCode(acc.strips, truncHit.code),
					}
				}
			}
			const tailHit = tailRules.find((rule) => rule.pattern.test(trimmed))
			if (tailHit !== undefined) {
				return {
					kept: acc.kept,
					stopped: true,
					strips: admitProseArtifactCode(acc.strips, tailHit.code),
				}
			}
			const lineHit = lineRules.find((rule) => rule.pattern.test(trimmed))
			if (lineHit !== undefined) {
				return {
					kept: acc.kept,
					stopped: false,
					strips: admitProseArtifactCode(acc.strips, lineHit.code),
				}
			}
			return { kept: [...acc.kept, rawLine], stopped: false, strips: acc.strips }
		},
		{ kept: emptyKept, stopped: false, strips: headScan.strips },
	)

	const afterLead = headRules
		.filter((rule) => rule.code === 'lead_label')
		.reduce(
			(acc, rule) => {
				const updated = acc.body.replace(rule.pattern, '')
				if (updated === acc.body) return acc
				return { body: updated.trim(), strips: admitProseArtifactCode(acc.strips, rule.code) }
			},
			{ body: bodyScan.kept.join('\n').trim(), strips: bodyScan.strips },
		)

	const afterInline = inlineRules.reduce((acc, rule) => {
		const updated = acc.body.replace(cloneGlobalRegex(rule.pattern), '')
		if (updated === acc.body) return acc
		return { body: updated, strips: admitProseArtifactCode(acc.strips, rule.code) }
	}, afterLead)

	const unescaped = afterInline.body.replace(ESCAPED_APOSTROPHE_PATTERN, "'")
	const finalStrips =
		unescaped !== afterInline.body
			? admitProseArtifactCode(afterInline.strips, 'escaped_quote')
			: afterInline.strips
	const collapsed = unescaped
		.replace(/[ \t]{2,}/gu, ' ')
		.replace(/\n{3,}/gu, '\n\n')
		.trim()
	return { text: collapsed, strips: finalStrips }
}

/** Strips a leading correspondence salutation for long-context packing and re-tests the head fail-closed. */
export function stripHeadSalutation(text: string): HeadSalutationStripResult {
	const strippedText = text.replace(PROSE_HEAD_SALUTATION_STRIP_PATTERN, '')
	const stripped = strippedText !== text
	const blocked = PROSE_HEAD_SALUTATION_DETECT_PATTERN.test(strippedText.slice(0, 400))
	return { text: strippedText, stripped, blocked }
}

/** Scans deterministic prose defects (`X1`–`X6`) independently of teacher blocker codes. */
export function scanProseDefects(
	text: string,
	rules: readonly ProseDefectRule[] = PROSE_DEFECT_RULES,
	embedPresent = false,
): readonly FoundryFinding[] {
	const findings: FoundryFinding[] = []
	const normalized = text.replace(/\r\n/gu, '\n')
	const headLimit = Math.min(400, normalized.length)
	const headSlice = normalized.slice(0, headLimit)
	const firstBreak = normalized.indexOf('\n')
	const bodyStart = firstBreak >= 0 ? firstBreak + 1 : 0
	const interiorSlice = normalized.slice(bodyStart)

	for (const rule of rules) {
		if (rule.code === 'embed_visual_ref' && !embedPresent) continue
		const regex = cloneGlobalRegex(rule.pattern)
		const target =
			rule.scope === 'head'
				? headSlice
				: rule.scope === 'title'
					? firstBreak >= 0
						? normalized.slice(0, firstBreak)
						: normalized
					: rule.scope === 'interior'
						? interiorSlice
						: normalized
		const baseOffset = rule.scope === 'interior' ? bodyStart : 0
		for (const hit of target.matchAll(regex)) {
			if (hit.index === undefined) continue
			const matchText = hit[0] ?? ''
			if (matchText.length === 0) continue
			if (rule.code === 'interior_subhead' && TERMINAL_PUNCT_PATTERN.test(matchText.trim())) {
				continue
			}
			const start = baseOffset + hit.index
			findings.push({ code: rule.code, span: [start, start + matchText.length] })
			break
		}
	}
	return Object.freeze(findings)
}

/** Computes a deterministic three-way prose verdict from validated scores and a required profile. */
export function computeProseVerdict(
	score: ProseRubricScore,
	profile: ProseVerdictProfile,
): ProseVerdictResult {
	const reasons: string[] = []
	if (score.verdict === 'DROP') {
		reasons.push(score.reason.length > 0 ? score.reason : 'teacher_drop')
		return { verdict: 'DROP', reasons }
	}
	if (score.blockers.length > 0) {
		for (const code of score.blockers) reasons.push(`blocker:${code}`)
		return { verdict: 'DROP', reasons }
	}
	const blockedSet = new Set<string>(profile.blocked ?? [])
	for (const tag of score.tags) {
		if (blockedSet.has(tag)) reasons.push(`blocked_tag:${tag}`)
	}
	if (score.tags.length > profile.repair.tags) reasons.push('tag_limit_exceeded')
	const floor = Math.min(
		score.axes.clarity,
		score.axes.self,
		score.axes.neutrality,
		score.axes.hygiene,
		score.axes.structure,
		score.axes.fit,
	)
	if (floor <= 0) reasons.push('zero_axis')
	if (reasons.length > 0) return { verdict: 'DROP', reasons }

	const total =
		score.axes.clarity +
		score.axes.self +
		score.axes.neutrality +
		score.axes.hygiene +
		score.axes.structure +
		score.axes.fit
	const keepCheck =
		score.verdict === 'KEEP_AS_IS' &&
		score.tags.length === 0 &&
		floor >= profile.keep.floor &&
		total >= profile.keep.sum &&
		(profile.keep.clarity === undefined || score.axes.clarity >= profile.keep.clarity) &&
		(profile.keep.self === undefined || score.axes.self >= profile.keep.self) &&
		(profile.keep.neutrality === undefined || score.axes.neutrality >= profile.keep.neutrality) &&
		(profile.keep.hygiene === undefined || score.axes.hygiene >= profile.keep.hygiene) &&
		(profile.keep.structure === undefined || score.axes.structure >= profile.keep.structure) &&
		(profile.keep.fit === undefined || score.axes.fit >= profile.keep.fit)
	if (keepCheck) return { verdict: 'KEEP_AS_IS', reasons: [] }

	const repairCheck =
		score.tags.length >= 1 &&
		score.tags.length <= profile.repair.tags &&
		floor >= profile.repair.floor &&
		(profile.repair.sum === undefined || total >= profile.repair.sum) &&
		(profile.repair.self === undefined || score.axes.self >= profile.repair.self) &&
		(profile.repair.neutrality === undefined ||
			score.axes.neutrality >= profile.repair.neutrality) &&
		(profile.repair.hygiene === undefined || score.axes.hygiene >= profile.repair.hygiene)
	if (repairCheck) return { verdict: 'REPAIR_LIGHT', reasons: [] }

	return { verdict: 'DROP', reasons: ['below_profile_threshold'] }
}

/** Computes long-context eligibility from validated scores and a required profile. */
export function computeContextVerdict(
	score: ContextRubricScore,
	profile: ContextVerdictProfile,
): ContextVerdictResult {
	if (score.verdict === 'DROP') {
		return { verdict: 'DROP', reasons: [score.reason.length > 0 ? score.reason : 'teacher_drop'] }
	}
	const floor = Math.min(
		score.axes.coherent,
		score.axes.complete,
		score.axes.answerable,
		score.axes.english,
	)
	const total =
		score.axes.coherent + score.axes.complete + score.axes.answerable + score.axes.english
	if (floor < profile.floor || total < profile.sum) {
		return { verdict: 'DROP', reasons: ['below_context_profile'] }
	}
	return { verdict: 'CONTEXT_OK', reasons: [] }
}

/** Measures duplicate verdict agreement, severe flips, and per-axis mean absolute delta without policy thresholds. */
export function computeDuplicateStability(
	pairs: readonly DuplicateScorePair[],
): DuplicateStabilityResult {
	const count = pairs.length
	const totals = pairs.reduce(
		(acc, pair) => {
			const same = pair.first === pair.second
			const isSevere =
				!same &&
				((pair.first === 'KEEP_AS_IS' && pair.second === 'DROP') ||
					(pair.first === 'DROP' && pair.second === 'KEEP_AS_IS'))
			return {
				agreed: acc.agreed + (same ? 1 : 0),
				severe: acc.severe + (isSevere ? 1 : 0),
				mismatched: acc.mismatched + (same ? 0 : 1),
				clarity: acc.clarity + Math.abs(pair.primary.axes.clarity - pair.repeat.axes.clarity),
				self: acc.self + Math.abs(pair.primary.axes.self - pair.repeat.axes.self),
				neutrality:
					acc.neutrality + Math.abs(pair.primary.axes.neutrality - pair.repeat.axes.neutrality),
				hygiene: acc.hygiene + Math.abs(pair.primary.axes.hygiene - pair.repeat.axes.hygiene),
				structure:
					acc.structure + Math.abs(pair.primary.axes.structure - pair.repeat.axes.structure),
				fit: acc.fit + Math.abs(pair.primary.axes.fit - pair.repeat.axes.fit),
			}
		},
		{
			agreed: 0,
			severe: 0,
			mismatched: 0,
			clarity: 0,
			self: 0,
			neutrality: 0,
			hygiene: 0,
			structure: 0,
			fit: 0,
		},
	)
	const divisor = count > 0 ? count : 1
	return {
		pairs: count,
		agreed: totals.agreed,
		severe: totals.severe,
		mismatched: totals.mismatched,
		deltas: {
			clarity: Number((totals.clarity / divisor).toFixed(4)),
			self: Number((totals.self / divisor).toFixed(4)),
			neutrality: Number((totals.neutrality / divisor).toFixed(4)),
			hygiene: Number((totals.hygiene / divisor).toFixed(4)),
			structure: Number((totals.structure / divisor).toFixed(4)),
			fit: Number((totals.fit / divisor).toFixed(4)),
		},
	}
}

/** Builds a portable attribution manifest row from validated domain inputs. */
export function buildAttributionRecord(input: AttributionInput): AttributionRecord {
	return {
		source: input.source,
		record: input.record,
		content: input.content,
		parent: input.parent,
		licence: input.licence.identifier,
		evidence: input.licence.evidence,
		author: input.author,
		modification: input.modification,
		revision: input.revision,
		edit: input.edit,
		strips: [...input.strips],
		scores: { ...input.scores },
	}
}

/** Resolves edit auditor options using `@orkestrel/contract` `resolveOptions`. */
export function resolveEditAuditorOptions(options: EditAuditorOptions | undefined): {
	readonly overlap: number
	readonly exact: number
	readonly sentences: number
	readonly version: string
	readonly eval: ReadonlySet<string>
} {
	return resolveOptions(pickDefined(options), {
		overlap: defaultOption(isUnitNumber, PROSE_DEFAULT_AUDITOR_BOUNDS.overlap),
		exact: defaultOption(isUnitNumber, PROSE_DEFAULT_AUDITOR_BOUNDS.exact),
		sentences: defaultOption(isNonNegativeInteger, PROSE_DEFAULT_AUDITOR_BOUNDS.sentences),
		version: defaultOption(isNonEmptyString, PROSE_DEFAULT_AUDITOR_BOUNDS.version),
		eval: defaultOption(isStringSet, EMPTY_STRING_SET),
	})
}

/** Resolves synthesis auditor options using `@orkestrel/contract` `resolveOptions`. */
export function resolveSynthesisAuditorOptions(options: SynthesisAuditorOptions | undefined): {
	readonly version: string
	readonly floor: number
	readonly ceiling: number
	readonly residual: number
	readonly eval: ReadonlySet<string>
} {
	return resolveOptions(pickDefined(options), {
		version: defaultOption(isNonEmptyString, PROSE_DEFAULT_SYNTHESIS_BOUNDS.version),
		floor: defaultOption(isNonNegativeInteger, PROSE_DEFAULT_SYNTHESIS_BOUNDS.floor),
		ceiling: defaultOption(isNonNegativeInteger, PROSE_DEFAULT_SYNTHESIS_BOUNDS.ceiling),
		residual: defaultOption(isNonNegativeInteger, PROSE_DEFAULT_SYNTHESIS_BOUNDS.residual),
		eval: defaultOption(isStringSet, EMPTY_STRING_SET),
	})
}

/** Splits text into sentences without splitting numbered section labels such as `2.3.`. */
export function splitProseSentences(text: string): readonly string[] {
	const rawLines = text.replace(/\r\n/gu, '\n').split('\n')
	const emptyList: readonly string[] = []
	return rawLines.flatMap((line) => {
		const trimmedLine = line.trim()
		if (trimmedLine.length === 0) return emptyList
		const split = trimmedLine.split(/\s+/u).reduce(
			(acc, token) => {
				const next = [...acc.current, token]
				if (
					!TERMINAL_PUNCT_PATTERN.test(token) ||
					SECTION_NUM_PREFIX_PATTERN.test(token) ||
					ABBREV_END_PATTERN.test(token)
				) {
					return { sentences: acc.sentences, current: next }
				}
				const sentence = next.join(' ').trim()
				return {
					sentences: sentence.length > 0 ? [...acc.sentences, sentence] : acc.sentences,
					current: emptyList,
				}
			},
			{ sentences: emptyList, current: emptyList },
		)
		const tail = split.current.join(' ').trim()
		return tail.length > 0 ? [...split.sentences, tail] : split.sentences
	})
}

/** Computes token-set Jaccard similarity using `@orkestrel/train` word normalization. */
export function computeTokenJaccard(left: string, right: string): number {
	const leftSet = new Set(extractNormalizedWords(left))
	const rightSet = new Set(extractNormalizedWords(right))
	if (leftSet.size === 0 && rightSet.size === 0) return 1
	const shared = [...leftSet].reduce((count, token) => count + (rightSet.has(token) ? 1 : 0), 0)
	const union = leftSet.size + rightSet.size - shared
	return union > 0 ? shared / union : 0
}

/** Computes word-level longest common subsequence length between two word arrays. */
export function computeWordLcsLength(left: readonly string[], right: readonly string[]): number {
	const leftSize = left.length
	const rightSize = right.length
	if (leftSize === 0 || rightSize === 0) return 0
	const previous = new Int32Array(rightSize + 1)
	const current = new Int32Array(rightSize + 1)
	for (let i = 1; i <= leftSize; i += 1) {
		const leftWord = left[i - 1]
		for (let j = 1; j <= rightSize; j += 1) {
			if (leftWord === right[j - 1]) {
				current[j] = (previous[j - 1] ?? 0) + 1
			} else {
				const top = previous[j] ?? 0
				const side = current[j - 1] ?? 0
				current[j] = top >= side ? top : side
			}
		}
		previous.set(current)
		current.fill(0)
	}
	return previous[rightSize] ?? 0
}

/** Returns true when every word in `candidate` appears in order inside `source`. */
export function matchesWordSubsequence(
	candidate: readonly string[],
	source: readonly string[],
): boolean {
	if (candidate.length === 0) return true
	const matched = source.reduce(
		(cursor, word) =>
			cursor < candidate.length && word === candidate[cursor] ? cursor + 1 : cursor,
		0,
	)
	return matched >= candidate.length
}

/** Normalizes space, NBSP, or thin-space thousands separators without merging adjacent years. */
export function normalizeSpaceThousands(text: string): string {
	return text.replace(PROSE_SPACE_THOUSANDS_PATTERN, (match) =>
		match.replace(/[\u00A0\u2009\u202F ]+/gu, ''),
	)
}

/** Normalizes an extracted numeric token by removing commas, currency signs, and negative zero. */
export function normalizeNumberToken(raw: string): string {
	const base = raw.replaceAll(',', '').replaceAll('\u2212', '-')
	const cleaned = PROSE_CURRENCY_SYMBOLS.reduce(
		(acc, symbol) => acc.replaceAll(symbol, ''),
		base,
	).trim()
	if (!PROSE_NUMERIC_PATTERN.test(cleaned)) return cleaned
	const parsed = Number(cleaned)
	if (!Number.isFinite(parsed)) return cleaned
	return Object.is(parsed, -0) ? '0' : String(parsed)
}

/** Builds a normalized numeric token multiset after space-thousands normalization. */
export function extractNumberMultiset(text: string): ReadonlyMap<string, number> {
	const counts = new Map<string, number>()
	const input = normalizeSpaceThousands(text)
	for (const match of input.matchAll(cloneGlobalRegex(PROSE_NUMBER_TOKEN_PATTERN))) {
		const token = match[0]
		if (token === undefined) continue
		const key = normalizeNumberToken(token).replace(/,/gu, '').trim()
		if (key.length === 0) continue
		counts.set(key, (counts.get(key) ?? 0) + 1)
	}
	return counts
}

/** Matches a capitalized token against context on alphanumeric token boundaries across dashes and inner whitespace. */
export function matchesTokenBoundaryTerm(context: string, token: string): boolean {
	const rawParts = token
		.split(TOKEN_BOUNDARY_SPLIT_PATTERN)
		.flatMap((part) => part.match(TOKEN_SCRIPT_RUN_PATTERN) ?? [])
		.filter((part) => part.length > 0)
	if (rawParts.length === 0) return false
	const escaped = rawParts.map((part) => part.replace(REGEX_ESCAPE_PATTERN, '\\$&'))
	const pattern = new RegExp(
		`(?<![A-Za-z0-9])${escaped.join('[\\s\\u2010-\\u2015\\u2212-]{0,3}')}(?![A-Za-z0-9])`,
		'iu',
	)
	return pattern.test(context)
}

/** Counts decorative style adverbs and synthetic cliché terms. */
export function countStyleTerms(text: string): number {
	const styleHits = (text.match(PROSE_STYLE_WORDS_PATTERN) ?? []).length
	const slopHits = (text.match(PROSE_SLOP_PATTERN) ?? []).length
	return styleHits + slopHits
}

/** Splits markdown level-2 heading titles from non-heading body lines. */
export function extractMarkdownHeadings(text: string): {
	readonly headings: readonly string[]
	readonly body: string
} {
	const headings: string[] = []
	const bodyLines: string[] = []
	for (const line of text.replace(/\r\n/gu, '\n').split('\n')) {
		const hit = PROSE_H2_LINE_PATTERN.exec(line)
		if (hit !== null) {
			headings.push((hit[1] ?? '').trim())
		} else {
			bodyLines.push(line)
		}
	}
	return { headings, body: bodyLines.join('\n').trim() }
}

/** Computes headings added by `candidate` relative to `source`. */
export function filterInsertedHeadings(
	sourceHeadings: readonly string[],
	candidateHeadings: readonly string[],
): readonly string[] {
	const sourceCounts = new Map<string, number>()
	for (const title of sourceHeadings) {
		const key = title.toLowerCase()
		sourceCounts.set(key, (sourceCounts.get(key) ?? 0) + 1)
	}
	const added: string[] = []
	for (const title of candidateHeadings) {
		const key = title.toLowerCase()
		const left = sourceCounts.get(key) ?? 0
		if (left > 0) sourceCounts.set(key, left - 1)
		else added.push(title)
	}
	return added
}

/** Checks that every line break added to `candidateBody` falls at a source sentence boundary. */
export function matchesSentenceBoundaryBreaks(
	sourceBody: string,
	candidateBody: string,
): { readonly clean: boolean; readonly added: number } {
	const srcBreaks = (sourceBody.replace(/\r\n/gu, '\n').match(/\n+/gu) ?? []).length
	const normalizedCand = candidateBody.replace(/\r\n/gu, '\n')
	const candParts = normalizedCand
		.split(/\n+/gu)
		.map((part) => part.trim())
		.filter((part) => part.length > 0)
	const candBreaks = Math.max(0, candParts.length - 1)
	if (candParts.length <= 1) return { clean: true, added: 0 }
	for (let i = 0; i < candParts.length - 1; i += 1) {
		const segment = candParts[i] ?? ''
		if (!TERMINAL_PUNCT_PATTERN.test(segment)) {
			return { clean: false, added: Math.max(0, candBreaks - srcBreaks) }
		}
	}
	return { clean: true, added: Math.max(0, candBreaks - srcBreaks) }
}

/** Validates a heading list against count, uniqueness, length, banned list, and source grounding. */
export function scanHeadingViolations(
	headings: readonly string[],
	sourceBody: string,
	low: number,
	high: number,
): readonly EditAuditFinding[] {
	const findings: EditAuditFinding[] = []
	if (headings.length < low || headings.length > high) {
		findings.push({
			code: 'heading_count_out_of_range',
			detail: `${String(headings.length)} not in ${String(low)}..${String(high)}`,
		})
	}
	const seen = new Set<string>()
	const sourceWords = new Set(extractNormalizedWords(sourceBody))
	for (const title of headings) {
		const key = title.toLowerCase()
		if (seen.has(key)) findings.push({ code: 'heading_duplicate', detail: title })
		seen.add(key)
		const words = title.split(/\s+/u).filter((word) => word.length > 0)
		if (words.length < 2 || words.length > 7) {
			findings.push({ code: 'heading_word_count', detail: title })
		}
		if (PROSE_BANNED_HEADINGS.has(key)) {
			findings.push({ code: 'heading_banned_generic', detail: title })
		}
		const normalized = extractNormalizedWords(title)
		if (!normalized.some((word) => sourceWords.has(word))) {
			findings.push({ code: 'heading_ungrounded', detail: title })
		}
		if (countStyleTerms(title) > 0) {
			findings.push({ code: 'heading_style_or_slop', detail: title })
		}
	}
	return findings
}

/** Locates monotonic UTF-16 start offsets for each split sentence inside normalized source text. */
export function locateSentenceOffsets(
	source: string,
	sentences: readonly string[],
): readonly number[] | undefined {
	const emptyOffsets: readonly number[] = []
	const located = sentences.reduce<
		{ readonly cursor: number; readonly offsets: readonly number[] } | undefined
	>(
		(acc, sentence) => {
			if (acc === undefined) return undefined
			const tokens = sentence.split(/\s+/u).filter((token) => token.length > 0)
			const firstToken = tokens[0]
			if (firstToken === undefined) return undefined
			const start = source.indexOf(firstToken, acc.cursor)
			if (start < 0) return undefined
			const nextCursor = tokens.slice(1).reduce<number | undefined>((scan, token) => {
				if (scan === undefined) return undefined
				const nextPos = source.indexOf(token, scan)
				return nextPos < 0 ? undefined : nextPos + token.length
			}, start + firstToken.length)
			if (nextCursor === undefined) return undefined
			return { cursor: nextCursor, offsets: [...acc.offsets, start] }
		},
		{ cursor: 0, offsets: emptyOffsets },
	)
	return located?.offsets
}

/** Validates structured heading placements and splices `## Title` deterministically into untouched source text. */
export function spliceStructuredHeadings(
	source: string,
	headings: readonly StructuredHeadingPlacement[],
): StructuredHeadingSpliceResult {
	const countFindings: readonly EditAuditFinding[] =
		headings.length < 2 || headings.length > 4
			? [
					{
						code: 'heading_count_out_of_range',
						detail: `${String(headings.length)} not in 2..4`,
					},
				]
			: []
	const normalizedSource = source.replace(/\r\n/gu, '\n').trim()
	const sentences = splitProseSentences(normalizedSource)
	const offsets = locateSentenceOffsets(normalizedSource, sentences)
	if (offsets === undefined) {
		return {
			clean: false,
			text: '',
			findings: filterUniqueFindings([
				...countFindings,
				{ code: 'heading_sentence_map_failed', detail: 'offsets' },
			]),
		}
	}
	const emptyPlacements: ReadonlyArray<{
		readonly idx: number
		readonly offset: number
		readonly title: string
	}> = []
	const validation = headings.reduce(
		(acc, entry, i) => {
			const idx = entry.sentence
			const title = entry.title.trim()
			if (!Number.isInteger(idx) || idx < 0 || idx >= sentences.length) {
				return {
					...acc,
					findings: [...acc.findings, { code: 'heading_index_out_of_range', detail: String(idx) }],
				}
			}
			if (idx <= acc.prevSentence) {
				return {
					...acc,
					findings: [
						...acc.findings,
						{
							code: 'heading_index_not_increasing',
							detail: `${String(acc.prevSentence)}->${String(idx)}`,
						},
					],
				}
			}
			if (
				title.length === 0 ||
				title.includes('\n') ||
				title.includes('#') ||
				PROSE_BACKTICK_PATTERN.test(title) ||
				PROSE_THINK_PATTERN.test(title)
			) {
				return {
					prevSentence: idx,
					seenTitles: acc.seenTitles,
					findings: [...acc.findings, { code: 'heading_markup_invalid', detail: title }],
					placements: acc.placements,
				}
			}
			const key = title.toLowerCase()
			const rowFindings: EditAuditFinding[] = []
			if (acc.seenTitles.has(key)) rowFindings.push({ code: 'heading_duplicate', detail: title })
			const words = title.split(/\s+/u).filter((word) => word.length > 0)
			if (words.length < 2 || words.length > 7) {
				rowFindings.push({ code: 'heading_word_count', detail: title })
			}
			if (PROSE_BANNED_HEADINGS.has(key)) {
				rowFindings.push({ code: 'heading_banned_generic', detail: title })
			}
			if (countStyleTerms(title) > 0) {
				rowFindings.push({ code: 'heading_style_or_slop', detail: title })
			}
			const nextEntry = headings[i + 1]
			const endIdx =
				nextEntry !== undefined && Number.isInteger(nextEntry.sentence) && nextEntry.sentence > idx
					? Math.min(sentences.length, nextEntry.sentence)
					: sentences.length
			const sectionWords = new Set(extractNormalizedWords(sentences.slice(idx, endIdx).join(' ')))
			const titleWords = extractNormalizedWords(title)
			if (!titleWords.some((word) => sectionWords.has(word))) {
				rowFindings.push({ code: 'heading_ungrounded', detail: title })
			}
			const offset = offsets[idx]
			const nextSeen = new Set(acc.seenTitles)
			nextSeen.add(key)
			return {
				prevSentence: idx,
				seenTitles: nextSeen,
				findings: [...acc.findings, ...rowFindings],
				placements:
					offset !== undefined ? [...acc.placements, { idx, offset, title }] : acc.placements,
			}
		},
		{
			prevSentence: -1,
			seenTitles: new Set<string>(),
			findings: countFindings,
			placements: emptyPlacements,
		},
	)
	if (validation.findings.length > 0) {
		return { clean: false, text: '', findings: filterUniqueFindings(validation.findings) }
	}
	const emptyPieces: readonly string[] = []
	const spliced = validation.placements.reduce(
		(acc, placement) => {
			const prefix = normalizedSource.slice(acc.cursor, placement.offset).replace(/[ \t\n]+$/u, '')
			const addition =
				prefix.length > 0
					? [prefix, `\n\n## ${placement.title}\n\n`]
					: acc.pieces.length === 0
						? [`## ${placement.title}\n\n`]
						: [`\n\n## ${placement.title}\n\n`]
			return { cursor: placement.offset, pieces: [...acc.pieces, ...addition] }
		},
		{ cursor: 0, pieces: emptyPieces },
	)
	const pieces = [...spliced.pieces, normalizedSource.slice(spliced.cursor)]
	return { clean: true, text: pieces.join('').trim(), findings: [] }
}

/** Classifies a whitespace-identical repair output fail-closed as `KEEP_AS_IS` or `DROP`. */
export function classifyUnchangedRepair(
	input: EditAuditInput,
	auditor: EditAuditorInterface,
	embedPresent = false,
): UnchangedRepairDisposition {
	const unchanged = collapseWhitespace(input.source) === collapseWhitespace(input.candidate)
	if (!unchanged) {
		return { unchanged: false, verdict: 'DROP', reason: 'modified_output', findings: [] }
	}
	const copyResult = auditor.audit(input)
	const defectFindings: EditAuditFinding[] = scanProseDefects(
		input.candidate,
		undefined,
		embedPresent,
	).map((entry) => ({ code: entry.code, detail: 'defect' }))
	const combined = filterUniqueFindings([...copyResult.findings, ...defectFindings])
	if (combined.length === 0) {
		return {
			unchanged: true,
			verdict: 'KEEP_AS_IS',
			reason: PROSE_UNCHANGED_REPAIR_ADMITTED,
			findings: [],
		}
	}
	return {
		unchanged: true,
		verdict: 'DROP',
		reason: 'unchanged-repair-rejected',
		findings: combined,
	}
}

/** Checks sentence-repeat, paragraph-opener, and `@orkestrel/infer` repetition loops. */
export function hasLoopDefect(text: string): boolean {
	const seenSentences = new Set<string>()
	for (const part of splitProseSentences(text)) {
		const words = part.toLowerCase().match(NORM_WORD_PATTERN) ?? []
		if (words.length < 8) continue
		const key = words.join(' ')
		if (seenSentences.has(key)) return true
		seenSentences.add(key)
	}
	const seenOpeners = new Set<string>()
	for (const paragraph of text.split(/\r?\n\s*\r?\n+/u)) {
		const words = paragraph.toLowerCase().match(NORM_WORD_PATTERN) ?? []
		if (words.length < 12) continue
		const key = words.slice(0, 12).join(' ')
		if (seenOpeners.has(key)) return true
		seenOpeners.add(key)
	}
	return scanRepetition(text) !== undefined
}

/** Checks whether text shares any contiguous six-word window with `evalSet`. */
export function hasSixGramOverlap(text: string, evalSet: ReadonlySet<string>): boolean {
	if (evalSet.size === 0) return false
	const words = extractNormalizedWords(text)
	for (let i = 0; i + 6 <= words.length; i += 1) {
		const gram = `${words[i] ?? ''} ${words[i + 1] ?? ''} ${words[i + 2] ?? ''} ${words[i + 3] ?? ''} ${words[i + 4] ?? ''} ${words[i + 5] ?? ''}`
		if (evalSet.has(gram)) return true
	}
	return false
}

/** Scans shared markup, echo, language, loop, number, capital, novel-word, style, and prompt invariants. */
export function scanSharedBodyFindings(
	source: string,
	candidateFull: string,
	candidateBody: string,
	evalSet: ReadonlySet<string>,
	prompt: string | undefined,
): {
	readonly findings: readonly EditAuditFinding[]
	readonly novel: number
	readonly drift: number
	readonly residual: number
} {
	const findings: EditAuditFinding[] = []
	if (PROSE_THINK_PATTERN.test(candidateFull)) {
		findings.push({ code: 'contains_think_tag', detail: 'think' })
	}
	if (PROSE_H3_PLUS_PATTERN.test(candidateFull)) {
		findings.push({ code: 'contains_h3_or_h4', detail: 'h3+' })
	}
	if (PROSE_BACKTICK_PATTERN.test(candidateFull)) {
		findings.push({ code: 'contains_backtick_or_fence', detail: 'backtick' })
	}
	if (PROSE_HTTP_ROUTE_PATTERN.test(candidateFull)) {
		findings.push({ code: 'contains_http_route', detail: 'route' })
	}
	if (PROSE_ASSISTANT_OPENER_PATTERN.test(candidateFull)) {
		findings.push({ code: 'assistant_opener', detail: 'opener' })
	}
	if (PROSE_ECHO_PATTERN.test(candidateFull)) {
		findings.push({ code: 'prompt_echo_leak', detail: 'echo' })
	}

	const alphaWords = candidateBody.match(ALPHA_WORD_PATTERN) ?? []
	const englishShare =
		alphaWords.length > 0
			? (candidateBody.match(PROSE_ENGLISH_STOP_PATTERN) ?? []).length / alphaWords.length
			: 0
	const indonesianShare =
		alphaWords.length > 0
			? (candidateBody.match(PROSE_INDONESIAN_STOP_PATTERN) ?? []).length / alphaWords.length
			: 0
	if (englishShare < 0.15 || indonesianShare > 0.005) {
		findings.push({
			code: 'language_fail',
			detail: `${englishShare.toFixed(3)}/${indonesianShare.toFixed(3)}`,
		})
	}
	if (hasSixGramOverlap(candidateFull, evalSet)) {
		findings.push({ code: 'six_gram_overlap', detail: 'eval' })
	}
	if (hasLoopDefect(candidateBody)) {
		findings.push({ code: 'loop_repeat', detail: 'loop' })
	}

	const sourceNumbers = extractNumberMultiset(source)
	const candidateNumbers = extractNumberMultiset(candidateBody)
	for (const [key, count] of candidateNumbers) {
		if ((sourceNumbers.get(key) ?? 0) < count) {
			findings.push({ code: 'novel_or_excess_number', detail: key })
			break
		}
	}

	const sourceCapitals = new Set(source.match(ALPHA_WORD_PATTERN) ?? [])
	for (const hit of candidateBody.matchAll(PROSE_CAP_NON_INITIAL_PATTERN)) {
		const token = hit[1] ?? ''
		if (token.length > 0 && !sourceCapitals.has(token) && !source.includes(token)) {
			findings.push({ code: 'novel_capitalized_name', detail: token })
			break
		}
	}

	const sourceContent = new Set(
		extractNormalizedWords(source).filter((word) => word.length >= 4 && !PROSE_STOPWORDS.has(word)),
	)
	const candidateContent = extractNormalizedWords(candidateBody).filter(
		(word) => word.length >= 4 && !PROSE_STOPWORDS.has(word),
	)
	const novelCount = candidateContent.reduce(
		(count, word) => count + (sourceContent.has(word) ? 0 : 1),
		0,
	)
	const novel =
		alphaWords.length > 0 ? Number(((novelCount / alphaWords.length) * 100).toFixed(2)) : 0
	if (novel > 2) findings.push({ code: 'novel_content_words_gt_2', detail: String(novel) })

	const sourceStyle = countStyleTerms(source)
	const candidateStyle = countStyleTerms(candidateBody)
	const drift = candidateStyle - sourceStyle
	if (drift > 0) findings.push({ code: 'new_style_or_slop_hit', detail: String(drift) })
	if (candidateStyle > Math.max(1, sourceStyle)) {
		findings.push({ code: 'residual_style_or_slop_gt_1', detail: String(candidateStyle) })
	}

	if (prompt !== undefined && prompt.trim().length > 0) {
		findings.push(...scanPromptHygiene(prompt, candidateFull))
	}

	return { findings, novel, drift, residual: candidateStyle }
}

/** Scans a draft user prompt for empty/out-of-bounds length, meta-references, edit imperatives, and six-gram leaks against `responseText`. */
export function scanPromptHygiene(
	prompt: string | undefined,
	responseText: string,
): readonly EditAuditFinding[] {
	const findings: EditAuditFinding[] = []
	const trimmed = prompt !== undefined ? prompt.trim() : ''
	if (trimmed.length === 0) {
		findings.push({ code: 'draft_prompt_word_bounds', detail: '0' })
		return Object.freeze(findings)
	}
	const words = trimmed.split(/\s+/u).filter((word) => word.length > 0)
	if (words.length < 8 || words.length > 40) {
		findings.push({ code: 'draft_prompt_word_bounds', detail: String(words.length) })
	}
	if (PROSE_DRAFT_META_PATTERN.test(trimmed) || PROSE_DRAFT_EDIT_OPENER_PATTERN.test(trimmed)) {
		findings.push({ code: 'draft_prompt_meta_ref', detail: 'meta' })
	}
	const responseGrams = new Set<string>()
	const responseWords = extractNormalizedWords(responseText)
	for (let i = 0; i + 6 <= responseWords.length; i += 1) {
		responseGrams.add(
			`${responseWords[i] ?? ''} ${responseWords[i + 1] ?? ''} ${responseWords[i + 2] ?? ''} ${responseWords[i + 3] ?? ''} ${responseWords[i + 4] ?? ''} ${responseWords[i + 5] ?? ''}`,
		)
	}
	if (hasSixGramOverlap(trimmed, responseGrams)) {
		findings.push({ code: 'draft_prompt_6g_leak', detail: 'prompt' })
	}
	return Object.freeze(findings)
}

/** Deduplicates findings while preserving first-seen order. */
export function filterUniqueFindings(
	findings: readonly EditAuditFinding[],
): readonly EditAuditFinding[] {
	const seen = new Set<string>()
	const out: EditAuditFinding[] = []
	for (const entry of findings) {
		if (seen.has(entry.code)) continue
		seen.add(entry.code)
		out.push(entry)
	}
	return Object.freeze(out)
}

/** Deduplicates findings by `(code, detail)` so distinct ungrounded tokens are never masked. */
export function filterUniqueFindingDetails(
	findings: readonly EditAuditFinding[],
): readonly EditAuditFinding[] {
	const seen = new Set<string>()
	const out: EditAuditFinding[] = []
	for (const entry of findings) {
		const key = `${entry.code}\0${entry.detail}`
		if (seen.has(key)) continue
		seen.add(key)
		out.push(entry)
	}
	return Object.freeze(out)
}
