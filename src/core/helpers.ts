import type { Digest } from '@orkestrel/infer'
import type { FinetuneRow, RowProvenance } from '@orkestrel/train'
import type {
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
	LakeLicenceClassification,
	LakeSourceFormat,
	LakeTokenBucket,
	PIIScrubOptions,
	PIIScrubResult,
} from './types.js'
import {
	attempt,
	canonicalStringify,
	defaultOption,
	isArray,
	isFiniteNumber,
	isNonEmptyString,
	isRecord,
	isSafeInteger,
	isString,
	optionFaultToError,
	resolveOptions,
	seededRandom,
} from '@orkestrel/contract'
import { renderCSV } from '@orkestrel/csv'
import {
	digestBytes,
	finishSHA256,
	SHA256_START,
	updateSHA256,
	UTF8_ENCODER,
} from '@orkestrel/infer'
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
	FOUNDRY_ADAPTER_LICENCES,
	FOUNDRY_CHUNK_CHAR_LIMIT,
	FOUNDRY_CODE_REPETITION_PATTERN,
	FOUNDRY_CODE_SPACING_PATTERN,
	FOUNDRY_DIGEST_PATTERN,
	FOUNDRY_EMAIL_PII_PATTERN,
	FOUNDRY_EVALUATION_LICENCES,
	FOUNDRY_HYGIENE,
	FOUNDRY_HYGIENE_RULES,
	FOUNDRY_ID_WIDTH,
	FOUNDRY_LABELED_PHONE_PII_PATTERN,
	FOUNDRY_LOOK_LIMIT,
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
} from './constants.js'
import { FoundryError, isFoundryError } from './errors.js'
import { isFoundryDigestString, isFoundryHygieneProfile, isLakeSourceFormat } from './validators.js'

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
	const digits = text.replace(/\D/gu, '').length
	return labeled ? digits >= 7 && digits <= 15 : digits >= 8 && digits <= 15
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
	if (text.trim().length === 0) {
		return Object.freeze([
			Object.freeze({ code: 'empty', span: Object.freeze([0, text.length] as const) }),
		])
	}
	const controlFindings: FoundryFinding[] = []
	for (let index = 0; index < text.length; index += 1) {
		const code = text.charCodeAt(index)
		if (
			code === 0x7f ||
			(code >= 0x00 && code <= 0x08) ||
			code === 0x0b ||
			code === 0x0c ||
			(code >= 0x0e && code <= 0x1f) ||
			(code >= 0x80 && code <= 0x9f) ||
			code === 0x00ad ||
			(code >= 0x200b && code <= 0x200d) ||
			(code >= 0x202a && code <= 0x202e) ||
			code === 0x2060 ||
			(code >= 0x2066 && code <= 0x2069) ||
			code === 0xfeff
		) {
			controlFindings.push(
				Object.freeze({
					code: 'control' as const,
					span: Object.freeze([index, index + 1] as const),
				}),
			)
		}
	}
	const lineRepeatAndHeaderFindings: FoundryFinding[] = []
	if (!isCode) {
		const parts = text.split(/(\r\n|\n|\r)/gu)
		const lines: string[] = []
		const lineOffsets: number[] = []
		const cursorState = { offset: 0 }
		for (let partIdx = 0; partIdx < parts.length; partIdx += 2) {
			const line = parts[partIdx] ?? ''
			const sep = parts[partIdx + 1] ?? ''
			lines.push(line)
			lineOffsets.push(cursorState.offset)
			cursorState.offset += line.length + sep.length
		}
		let runStart = 0
		let runCount = 0
		let runLine = ''
		for (let lineIdx = 0; lineIdx < lines.length; lineIdx += 1) {
			const rawLine = lines[lineIdx] ?? ''
			const trimmedLine = rawLine.trim()
			const isDelimLine = /^[|\s:-]+$/u.test(trimmedLine)
			if (trimmedLine.length >= 8 && !isDelimLine && trimmedLine === runLine) {
				runCount += 1
				if (runCount === 4) {
					const startOffset = lineOffsets[runStart] ?? 0
					const endOffset = (lineOffsets[lineIdx] ?? 0) + rawLine.length
					lineRepeatAndHeaderFindings.push(
						Object.freeze({
							code: 'repetition',
							span: Object.freeze([startOffset, Math.max(startOffset + 1, endOffset)] as const),
						}),
					)
				}
			} else {
				runStart = lineIdx
				runCount = trimmedLine.length >= 8 && !isDelimLine ? 1 : 0
				runLine = trimmedLine
			}

			const nextLine = lines[lineIdx + 1] ?? ''
			const prevLine = lines[lineIdx - 1] ?? ''
			const isMarkdownHeaderDelim =
				rawLine.includes('|') && /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)+\|?\s*$/u.test(nextLine)
			const isCompactHeader =
				!isMarkdownHeaderDelim &&
				!trimmedLine.startsWith('|') &&
				rawLine.includes(' | ') &&
				!prevLine.includes('|') &&
				nextLine.includes(' | ') &&
				!/^[|\s:-]+$/u.test(trimmedLine)
			if (isMarkdownHeaderDelim || isCompactHeader) {
				const stripped = rawLine
					.trim()
					.replace(/^\|/u, '')
					.replace(/(?<!\\)\|$/u, '')
				const cols = stripped
					.split(/(?<!\\)\|/u)
					.map((col) => col.replaceAll('\\|', '|').replace(/\s+/gu, ' ').trim().toLowerCase())
					.filter((col) => /[\p{L}\p{N}]/u.test(col))
				const seenCols = new Map<string, number>()
				for (const col of cols) {
					seenCols.set(col, (seenCols.get(col) ?? 0) + 1)
				}
				const repeatedCols = [...seenCols.entries()]
					.filter(([, count]) => count >= 2)
					.map(([col]) => col)
				if (
					repeatedCols.length > 0 &&
					(isMarkdownHeaderDelim || repeatedCols.some((col) => /[\p{L}\p{N}]/u.test(col)))
				) {
					const startOffset = lineOffsets[lineIdx] ?? 0
					lineRepeatAndHeaderFindings.push(
						Object.freeze({
							code: 'table',
							span: Object.freeze([
								startOffset,
								Math.max(startOffset + 1, startOffset + rawLine.length),
							] as const),
						}),
					)
				}
			}
		}
	}
	const ruleSlot = Symbol.for('@orkestrel/foundry:hygieneRegexCache')
	const cachedRuleMap: unknown = Reflect.get(scanHygiene, ruleSlot)
	const ruleCache = cachedRuleMap instanceof WeakMap ? cachedRuleMap : new WeakMap<RegExp, RegExp>()
	if (!(cachedRuleMap instanceof WeakMap)) {
		Reflect.set(scanHygiene, ruleSlot, ruleCache)
	}
	const ruleFindings = FOUNDRY_HYGIENE_RULES.flatMap((rule): readonly FoundryFinding[] => {
		if (isCode && rule.code === 'markup') return []
		const sourcePattern =
			isCode && rule.code === 'spacing'
				? FOUNDRY_CODE_SPACING_PATTERN
				: isCode && rule.code === 'repetition'
					? FOUNDRY_CODE_REPETITION_PATTERN
					: isTabular && rule.code === 'spacing'
						? FOUNDRY_TABULAR_SPACING_PATTERN
						: rule.pattern
		const cachedPattern: unknown = ruleCache.get(sourcePattern)
		const cloned =
			cachedPattern instanceof RegExp
				? cachedPattern
				: new RegExp(sourcePattern.source, sourcePattern.flags)
		if (!(cachedPattern instanceof RegExp)) {
			ruleCache.set(sourcePattern, cloned)
		}
		cloned.lastIndex = 0
		return [...text.matchAll(cloned)].flatMap((match) => {
			const start = match.index
			const matched = match[0] ?? ''
			if (isCode && rule.code === 'boilerplate' && /^all rights reserved$/iu.test(matched)) {
				return []
			}
			const end = start + Math.max(1, matched.length)
			return [Object.freeze({ code: rule.code, span: Object.freeze([start, end] as const) })]
		})
	})
	return Object.freeze(
		[...controlFindings, ...lineRepeatAndHeaderFindings, ...ruleFindings].sort(
			(left, right) => left.span[0] - right.span[0] || left.span[1] - right.span[1],
		),
	)
}

/** Scans a `FoundryRecord` (including `prompt`, `notes`, and `completion`) so empty completions never hide. */
export function scanFoundryRecordHygiene(record: FoundryRecord): readonly FoundryFinding[] {
	const nonEmptyNotes =
		record.notes !== undefined ? record.notes.filter((note) => note.length > 0) : []
	const hasPrompt = record.prompt !== undefined && record.prompt.length > 0
	const hasNotes = nonEmptyNotes.length > 0
	const parts = [...(hasPrompt ? [record.prompt ?? ''] : []), ...nonEmptyNotes, record.completion]
	const combinedText = parts.join('\n')
	const completionOffset = combinedText.length - record.completion.length
	const baseFindings = scanHygiene(combinedText)
	if (
		(hasPrompt || hasNotes) &&
		record.completion.trim().length === 0 &&
		!baseFindings.some((item) => item.code === 'empty')
	) {
		return Object.freeze(
			[
				...baseFindings,
				Object.freeze({
					code: 'empty' as const,
					span: Object.freeze([completionOffset, combinedText.length] as const),
				}),
			].sort((left, right) => left.span[0] - right.span[0] || left.span[1] - right.span[1]),
		)
	}
	return baseFindings
}

/** Aggregates scanned hygiene findings and basic length statistics for a `FoundryRecord`. */
export function computeHygieneMetrics(
	record: FoundryRecord,
	findings?: readonly FoundryFinding[],
): Readonly<Record<string, number>> {
	const text = [
		...(record.prompt !== undefined && record.prompt.length > 0 ? [record.prompt] : []),
		...(record.notes !== undefined ? record.notes.filter((note) => note.length > 0) : []),
		record.completion,
	].join('\n')
	const activeFindings = findings ?? scanFoundryRecordHygiene(record)
	const hygieneEntries = FOUNDRY_HYGIENE.map(
		(code) =>
			[
				`hygiene.${code}`,
				activeFindings.filter((finding) => finding.code === code).length,
			] as const,
	)
	return Object.freeze({
		...Object.fromEntries(hygieneEntries),
		'hygiene.total': activeFindings.length,
		'length.chars': text.length,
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
	const repaired = text
		.replace(/\u00c2\u00a0/gu, ' ')
		.replace(/\u00c2([\u00a2-\u00bf])/gu, '$1')
		.replace(/\uFEFF|\u00ef\u00bb\u00bf|\u00AD|\u200B|\u2060/gu, '')
		.replace(/\u00e2(?:\u20ac|\u0080)(?:\u2122|\u0099)/gu, "'")
		.replace(/\u00e2(?:\u20ac|\u0080)(?:\u02dc|\u0098)/gu, "'")
		.replace(/\u00e2(?:\u20ac|\u0080)(?:\u2014|\u201d|\u0094)/gu, '\u2014')
		.replace(/\u00e2(?:\u20ac|\u0080)(?:\u2013|\u201c|\u0093)/gu, '\u2013')
		.replace(/\u00e2(?:\u20ac|\u0080)(?:\u0153|\u009c)/gu, '"')
		.replace(/\u00e2(?:\u20ac|\u0080)\u009d/gu, '"')
		.replace(/\u00e2(?:\u20ac|\u0080)(?:\u2026|\u00a6)/gu, '\u2026')
		.replace(/\u00e2(?:\u20ac|\u0080)(?:\u2022|\u00a2)/gu, '\u2022')
		.replace(/[\u00a0\u2000-\u200a\u202f\u205f]/gu, ' ')
		.replace(/<!--[\s\S]*?-->/gu, ' ')
		.replace(/&(?:nbsp|#160|#x0*a0);/giu, ' ')
		.replace(/&mdash;/giu, '\u2014')
		.replace(/&ndash;/giu, '\u2013')
		.replace(/&(?:rsquo|lsquo|apos|#39|#x0*27);/giu, "'")
		.replace(/&(?:rdquo|ldquo|quot);/giu, '"')
		.replace(/&hellip;/giu, '\u2026')
		.replace(/&amp;/giu, '&')
		.replace(/\r\n?/gu, '\n')
	const normalizedLines = repaired.split('\n').map((line) => {
		const trimmedEnd = line.replace(/[ \t]+$/gu, '')
		const collapsedLead = trimmedEnd.replace(/^[ \t]{3,}/gu, '  ')
		return collapsedLead.replace(/(\S)[ \t]{2,}/gu, '$1 ')
	})
	return normalizedLines
		.join('\n')
		.replace(/\n{3,}/gu, '\n\n')
		.replace(/^[ \t\n\r]+|[ \t\n\r]+$/gu, '')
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
	const piiSlot = Symbol.for('@orkestrel/foundry:piiRegexBundle')
	const cachedBundle: unknown = Reflect.get(scrubFoundryPII, piiSlot)
	const bundle =
		isRecord(cachedBundle) &&
		cachedBundle['secret'] instanceof RegExp &&
		cachedBundle['email'] instanceof RegExp &&
		cachedBundle['ssn'] instanceof RegExp &&
		cachedBundle['labeledPhone'] instanceof RegExp &&
		cachedBundle['prosePhone'] instanceof RegExp &&
		cachedBundle['ip'] instanceof RegExp
			? {
					secret: cachedBundle['secret'],
					email: cachedBundle['email'],
					ssn: cachedBundle['ssn'],
					labeledPhone: cachedBundle['labeledPhone'],
					prosePhone: cachedBundle['prosePhone'],
					ip: cachedBundle['ip'],
				}
			: {
					secret: new RegExp(FOUNDRY_SECRET_PII_PATTERN.source, FOUNDRY_SECRET_PII_PATTERN.flags),
					email: new RegExp(FOUNDRY_EMAIL_PII_PATTERN.source, FOUNDRY_EMAIL_PII_PATTERN.flags),
					ssn: new RegExp(FOUNDRY_SSN_PII_PATTERN.source, FOUNDRY_SSN_PII_PATTERN.flags),
					labeledPhone: new RegExp(
						FOUNDRY_LABELED_PHONE_PII_PATTERN.source,
						FOUNDRY_LABELED_PHONE_PII_PATTERN.flags,
					),
					prosePhone: new RegExp(
						FOUNDRY_PROSE_PHONE_PII_PATTERN.source,
						FOUNDRY_PROSE_PHONE_PII_PATTERN.flags,
					),
					ip: new RegExp(FOUNDRY_PROSE_IP_PII_PATTERN.source, FOUNDRY_PROSE_IP_PII_PATTERN.flags),
				}
	if (!isRecord(cachedBundle)) {
		Reflect.set(scrubFoundryPII, piiSlot, bundle)
	}
	const secretRegex = bundle.secret
	secretRegex.lastIndex = 0
	const secrets = text.match(secretRegex)?.length ?? 0
	const secretScrubbed = secrets === 0 ? text : text.replace(secretRegex, '[SECRET]')
	const lines = secretScrubbed.split(/\r?\n/u)
	const emailRegex = bundle.email
	const ssnRegex = bundle.ssn
	const labeledPhoneRegex = bundle.labeledPhone
	const prosePhoneRegex = bundle.prosePhone
	const ipRegex = bundle.ip
	emailRegex.lastIndex = 0
	ssnRegex.lastIndex = 0
	labeledPhoneRegex.lastIndex = 0
	prosePhoneRegex.lastIndex = 0
	ipRegex.lastIndex = 0

	const processedLines = lines.map((line) => {
		const lineEmails = line.match(emailRegex)?.length ?? 0
		const afterEmail = lineEmails === 0 ? line : line.replace(emailRegex, '[EMAIL]')
		const lineSsns = afterEmail.match(ssnRegex)?.length ?? 0
		const afterSsn = lineSsns === 0 ? afterEmail : afterEmail.replace(ssnRegex, '[SSN]')
		const labeledMatches = (afterSsn.match(labeledPhoneRegex) ?? []).filter((match) =>
			hasValidPhoneDigitCount(match, true),
		)
		const lineLabeledPhones = labeledMatches.length
		const afterLabeledPhone =
			lineLabeledPhones === 0
				? afterSsn
				: afterSsn.replace(labeledPhoneRegex, (match) =>
						hasValidPhoneDigitCount(match, true) ? '[PHONE]' : match,
					)
		const isTableLine = afterLabeledPhone.trimStart().startsWith('|')
		if (!allowUnlabeled || isTableLine) {
			return {
				text: afterLabeledPhone,
				emails: lineEmails,
				ssns: lineSsns,
				phones: lineLabeledPhones,
				ips: 0,
			}
		}
		const proseMatches = (afterLabeledPhone.match(prosePhoneRegex) ?? []).filter((match) =>
			hasValidPhoneDigitCount(match, false),
		)
		const lineProsePhones = proseMatches.length
		const afterProsePhone =
			lineProsePhones === 0
				? afterLabeledPhone
				: afterLabeledPhone.replace(prosePhoneRegex, (match) =>
						hasValidPhoneDigitCount(match, false) ? '[PHONE]' : match,
					)
		ipRegex.lastIndex = 0
		const ipMatches = [...afterProsePhone.matchAll(ipRegex)]
		const lineIps = ipMatches.filter((match) => {
			const offset = match.index ?? 0
			const before = afterProsePhone.slice(Math.max(0, offset - 16), offset)
			return !FOUNDRY_VERSION_PREFIX_PATTERN.test(before)
		}).length
		const finalLine =
			lineIps === 0
				? afterProsePhone
				: afterProsePhone.replace(ipRegex, (match, offset: number, whole: string) => {
						const before = whole.slice(Math.max(0, offset - 16), offset)
						return FOUNDRY_VERSION_PREFIX_PATTERN.test(before) ? match : '[IP]'
					})
		return {
			text: finalLine,
			emails: lineEmails,
			ssns: lineSsns,
			phones: lineLabeledPhones + lineProsePhones,
			ips: lineIps,
		}
	})

	const emails = processedLines.reduce((acc, entry) => acc + entry.emails, 0)
	const ssns = processedLines.reduce((acc, entry) => acc + entry.ssns, 0)
	const phones = processedLines.reduce((acc, entry) => acc + entry.phones, 0)
	const ips = processedLines.reduce((acc, entry) => acc + entry.ips, 0)
	const replacements = emails + ssns + phones + ips + secrets
	return Object.freeze({
		text: processedLines.map((entry) => entry.text).join('\n'),
		replacements,
		emails,
		ssns,
		phones,
		ips,
		secrets,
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
