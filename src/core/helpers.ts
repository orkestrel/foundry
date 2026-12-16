import type { Digest } from '@orkestrel/infer'
import type { CorpusOverlap, FinetuneRow, RowProvenance } from '@orkestrel/train'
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
	canonicalStringify,
	defaultOption,
	isArray,
	isFiniteNumber,
	isRecord,
	isSafeInteger,
	isString,
	optionFaultToError,
	resolveOptions,
	seededRandom,
} from '@orkestrel/contract'
import { renderCSV } from '@orkestrel/csv'
import { digestBytes, UTF8_ENCODER } from '@orkestrel/infer'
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
	FOUNDRY_TIERS,
	FOUNDRY_US_GOV_STATUTE_PATTERN,
	FOUNDRY_VERSION_PREFIX_PATTERN,
	FOUNDRY_ZERO_DIGEST,
} from './constants.js'
import { FoundryError, isFoundryError } from './errors.js'
import { isFoundryDigestString, isFoundryNonEmptyText, isLakeSourceFormat } from './validators.js'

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
	const counts = {
		clean_high: 0,
		clean_low: 0,
		dirty_high: 0,
		dirty_low: 0,
	}
	for (const entry of entries) {
		const bucket = classifyDiagnosticBucket(entry.clean, entry.high)
		counts[bucket] += 1
	}
	const sum = counts.clean_high + counts.clean_low + counts.dirty_high + counts.dirty_low
	if (sum !== entries.length) {
		throw new FoundryError(`Diagnostic bucket total ${sum} !== ${entries.length}.`, {
			code: 'ARGUMENT',
		})
	}
	return Object.freeze(counts)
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
		completion: record.completion,
		...(record.group === undefined ? {} : { group: record.group }),
	})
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
			version: defaultOption(isFoundryNonEmptyText, fallbackVersion),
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

/** Evaluates numeric bar requirements against the latest matching scorer observations for `recordId`. */
export function evaluateFoundryBars(
	bars: readonly FoundryBar[],
	observations: readonly FoundryObservation[],
	recordId: Digest,
): readonly FoundryReason[] {
	const reasons: FoundryReason[] = []
	for (const bar of bars) {
		const matchState: { obs: FoundryObservation | undefined } = { obs: undefined }
		for (let i = observations.length - 1; i >= 0; i -= 1) {
			const entry = observations[i]
			if (
				entry !== undefined &&
				entry.record === recordId &&
				entry.scorer === bar.scorer &&
				entry.version === bar.version &&
				entry.config === bar.config
			) {
				matchState.obs = entry
				break
			}
		}
		const metricVal = matchState.obs?.metrics[bar.metric]
		if (matchState.obs === undefined || metricVal === undefined || !Number.isFinite(metricVal)) {
			reasons.push(
				Object.freeze({
					cause: 'unread',
					scorer: bar.scorer,
					metric: bar.metric,
				}),
			)
			continue
		}
		if (
			(bar.floor !== undefined && metricVal < bar.floor) ||
			(bar.ceiling !== undefined && metricVal > bar.ceiling)
		) {
			reasons.push(
				Object.freeze({
					cause: 'bar',
					scorer: bar.scorer,
					metric: bar.metric,
					value: metricVal,
				}),
			)
		}
	}
	return reasons
}

/** Returns all policy grades matching `origin`, sorted from highest to lowest precedence. */
export function selectEligibleGrades(
	policy: FoundryPolicy,
	origin: FoundryRecord['origin'],
): readonly FoundryGrade[] {
	const matches: FoundryGrade[] = []
	for (const tier of FOUNDRY_TIERS) {
		for (const grade of policy.grades) {
			if (grade.tier === tier && grade.origins.includes(origin)) {
				matches.push(grade)
			}
		}
	}
	return Object.freeze(matches)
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
	if (licence.verified === false) {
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
		if (licence.verified !== true) {
			return Object.freeze({
				zone: 'quarantine',
				eligible: false,
				reason: 'licence_unverified_wrapper',
			})
		}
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
	const cursor: { next: Digest | undefined } = { next: id }

	for (let step = 0; cursor.next !== undefined && step < 4096; step += 1) {
		const currentId = cursor.next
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
		cursor.next = found.parent
	}
	if (cursor.next !== undefined) {
		throw new FoundryError('Lineage depth exceeded maximum bound.', {
			code: 'LINEAGE',
			context: { id },
		})
	}
	return Object.freeze(chainReversed.reverse())
}

/** Evaluates tombstone, lineage, licence-scope, origin, and grade-fallback bar admissibility deterministically. */
export function computeAdmission(
	record: FoundryRecord,
	policy: FoundryPolicy,
	evidence: FoundryEvidence,
	policyDigest: Digest = FOUNDRY_ZERO_DIGEST,
): FoundryAdmission {
	const byId = new Map<Digest, FoundryRecord>()
	byId.set(record.id, record)
	for (const ancestor of evidence.ancestors) {
		byId.set(ancestor.id, ancestor)
	}

	const reasons: FoundryReason[] = []
	const lineageState: { chain: readonly FoundryRecord[] } = { chain: [record] }
	try {
		lineageState.chain = collectLineage(record.id, (targetId) => byId.get(targetId))
	} catch (error) {
		reasons.push(Object.freeze({ cause: 'lineage' }))
		if (isFoundryError(error) && error.code !== 'LINEAGE') {
			throw error
		}
	}

	const lineageIds = new Set(lineageState.chain.map((entry) => entry.id))
	if (evidence.tombstones.some((tomb) => lineageIds.has(tomb.record))) {
		reasons.push(Object.freeze({ cause: 'tombstone' }))
	}

	if (record.origin === 'model' && !reasons.some((r) => r.cause === 'lineage')) {
		const parentRecord = record.parent !== undefined ? byId.get(record.parent) : undefined
		if (parentRecord === undefined) {
			reasons.push(Object.freeze({ cause: 'lineage' }))
		} else {
			const parentAdmission = computeAdmission(parentRecord, policy, evidence, policyDigest)
			if (parentAdmission.tier !== 'verified') {
				reasons.push(Object.freeze({ cause: 'lineage' }))
			}
		}
	}

	const hasBadLicence = lineageState.chain.some((entry) => {
		const inferred = inferLicenceScope(entry.source.licence.identifier)
		return inferred === undefined || !matchesFoundryScope(inferred, policy.scope)
	})
	if (hasBadLicence) {
		reasons.push(Object.freeze({ cause: 'licence' }))
	}

	reasons.push(...evaluateFoundryBars(policy.bars, evidence.observations, record.id))

	const eligibleGrades = selectEligibleGrades(policy, record.origin)
	if (eligibleGrades.length === 0) {
		reasons.push(Object.freeze({ cause: 'origin' }))
		return Object.freeze({
			record: record.id,
			policy: policyDigest,
			reasons: Object.freeze(reasons),
		})
	}

	const gradeReasons: FoundryReason[] = []
	for (const grade of eligibleGrades) {
		const barFailures = evaluateFoundryBars(grade.bars, evidence.observations, record.id)
		if (barFailures.length === 0) {
			if (reasons.length === 0) {
				return Object.freeze({
					record: record.id,
					policy: policyDigest,
					tier: grade.tier,
					reasons: Object.freeze([]),
				})
			}
			return Object.freeze({
				record: record.id,
				policy: policyDigest,
				reasons: Object.freeze(reasons),
			})
		}
		gradeReasons.push(...barFailures)
	}

	return Object.freeze({
		record: record.id,
		policy: policyDigest,
		reasons: Object.freeze([...reasons, ...gradeReasons]),
	})
}

/** Filters a record list to entries whose computed `FoundryAdmission` assigns a tier. */
export function filterAdmitted(
	records: readonly FoundryRecord[],
	admissions: ReadonlyMap<Digest, FoundryAdmission>,
): readonly FoundryRecord[] {
	const admitted: FoundryRecord[] = []
	for (const rec of records) {
		if (admissions.get(rec.id)?.tier !== undefined) {
			admitted.push(rec)
		}
	}
	return Object.freeze(admitted)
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
	const spentSet = new Set<Digest>(options.spent ?? [])
	const replaySet = new Set<Digest>(options.replay?.records ?? [])
	const replayShare = options.replay?.share ?? 0
	// Draw replay eligibility from the full candidate pool before excluding spent records.
	const replayPool = validCandidates.filter((cand) => replaySet.has(cand.record))
	const freshPool = validCandidates.filter((cand) => !spentSet.has(cand.record))

	const tiers = new Map<FoundryTier, FoundryCandidate[]>()
	for (const tier of FOUNDRY_TIERS) {
		tiers.set(tier, [])
	}
	for (const cand of freshPool) {
		tiers.get(cand.tier)?.push(cand)
	}

	const tierCeilings = new Map<FoundryTier, number>()
	const gradeShares = new Map<FoundryTier, readonly [floor: number, ceiling: number]>()
	for (const grade of policy.grades) {
		gradeShares.set(grade.tier, grade.share)
		tierCeilings.set(grade.tier, Math.floor(grade.share[1] * options.budget))
	}

	const selectedSet = new Set<Digest>()
	const selectedRecords: Digest[] = []
	const selectedReplay: Digest[] = []
	const groupSet = new Set<string>()
	const tokens: Record<FoundryTier, number> = { verified: 0, audited: 0, synthetic: 0 }
	const totalState = { used: 0, replayUsed: 0 }

	if (replaySet.size > 0 && replayShare > 0) {
		const replayCap = Math.floor(options.budget * replayShare)
		const replayCandidates = shuffleDeterministic(replayPool, options.seed ^ 0x9e37)
		for (const cand of replayCandidates) {
			if (selectedSet.has(cand.record)) continue
			const ceil = tierCeilings.get(cand.tier) ?? options.budget
			if (totalState.used + cand.tokens > options.budget) continue
			if (totalState.replayUsed + cand.tokens > replayCap) continue
			if (tokens[cand.tier] + cand.tokens > ceil) continue
			selectedSet.add(cand.record)
			selectedRecords.push(cand.record)
			selectedReplay.push(cand.record)
			spentSet.add(cand.record)
			tokens[cand.tier] += cand.tokens
			totalState.used += cand.tokens
			totalState.replayUsed += cand.tokens
			if (cand.group !== undefined && cand.group.length > 0) groupSet.add(cand.group)
		}
	}

	for (const [offset, tier] of FOUNDRY_TIERS.entries()) {
		const shuffled = shuffleDeterministic(tiers.get(tier) ?? [], options.seed + offset + 1)
		const ceil = tierCeilings.get(tier) ?? options.budget
		for (const cand of shuffled) {
			if (spentSet.has(cand.record) || selectedSet.has(cand.record)) continue
			if (totalState.used + cand.tokens > options.budget) continue
			if (tokens[tier] + cand.tokens > ceil) continue
			selectedSet.add(cand.record)
			selectedRecords.push(cand.record)
			spentSet.add(cand.record)
			tokens[tier] += cand.tokens
			totalState.used += cand.tokens
			if (cand.group !== undefined && cand.group.length > 0) groupSet.add(cand.group)
		}
	}

	if (selectedRecords.length === 0) {
		throw new FoundryError('No eligible candidates satisfy the chunk budget and policy quotas.', {
			code: 'QUOTA',
			context: { budget: options.budget },
		})
	}

	for (const [tier, [floorShare, ceilingShare]] of gradeShares.entries()) {
		const minRequired = Math.floor(floorShare * totalState.used)
		const maxAllowed = Math.ceil(ceilingShare * totalState.used)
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
		tokens: Object.freeze(tokens),
		groups: groupSet.size,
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
	return Object.freeze({
		source: record.source.name,
		licence: record.source.licence.identifier,
		generator: record.transform.generator,
		date: record.transform.date,
		digest: record.source.digest,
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
	const seenSources = new Map<Digest, FoundryRecord['source']>()
	for (const rec of records) {
		if (!seenSources.has(rec.source.digest)) {
			seenSources.set(rec.source.digest, rec.source)
		}
	}
	const table = [...seenSources.values()].map((src) => ({
		source: src.name,
		locator: src.locator,
		licence: src.licence.identifier,
		evidence: src.licence.evidence,
		attribution: src.licence.attribution ?? '',
	}))
	return renderCSV(table)
}

/** Scans text across every deterministic Foundry hygiene dimension and returns sorted findings. */
export function scanHygiene(
	text: string,
	options?: { readonly format?: LakeSourceFormat },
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
	const isCode = options?.format === 'code'
	const findings: FoundryFinding[] = []
	if (text.trim().length === 0) {
		findings.push(Object.freeze({ code: 'empty', span: Object.freeze([0, text.length] as const) }))
		return Object.freeze(findings)
	}
	for (let index = 0; index < text.length; index += 1) {
		const code = text.charCodeAt(index)
		if (
			code === 0x7f ||
			(code >= 0x00 && code <= 0x08) ||
			code === 0x0b ||
			code === 0x0c ||
			(code >= 0x0e && code <= 0x1f)
		) {
			findings.push(
				Object.freeze({ code: 'control', span: Object.freeze([index, index + 1] as const) }),
			)
		}
	}
	for (const rule of FOUNDRY_HYGIENE_RULES) {
		if (isCode && rule.code === 'markup') continue
		const pattern = isCode && rule.code === 'spacing' ? FOUNDRY_CODE_SPACING_PATTERN : rule.pattern
		pattern.lastIndex = 0
		for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
			const start = match.index
			const matched = match[0] ?? ''
			const end = start + Math.max(1, matched.length)
			findings.push(Object.freeze({ code: rule.code, span: Object.freeze([start, end] as const) }))
			if (matched.length === 0) {
				pattern.lastIndex = start + 1
			}
		}
	}
	findings.sort((left, right) => left.span[0] - right.span[0] || left.span[1] - right.span[1])
	return Object.freeze(findings)
}

/** Scans a `FoundryRecord` so an empty completion never hides behind a non-empty prompt. */
export function scanFoundryRecordHygiene(record: FoundryRecord): readonly FoundryFinding[] {
	const hasPrompt = record.prompt !== undefined && record.prompt.length > 0
	const prefixOffset = hasPrompt ? (record.prompt?.length ?? 0) + 1 : 0
	const combinedText = hasPrompt ? `${record.prompt}\n${record.completion}` : record.completion
	const baseFindings = [...scanHygiene(combinedText)]
	if (
		hasPrompt &&
		record.completion.trim().length === 0 &&
		!baseFindings.some((item) => item.code === 'empty')
	) {
		baseFindings.push(
			Object.freeze({
				code: 'empty',
				span: Object.freeze([prefixOffset, combinedText.length] as const),
			}),
		)
		baseFindings.sort((left, right) => left.span[0] - right.span[0] || left.span[1] - right.span[1])
	}
	return Object.freeze(baseFindings)
}

/** Aggregates scanned hygiene findings and basic length statistics for a `FoundryRecord`. */
export function computeHygieneMetrics(
	record: FoundryRecord,
	findings?: readonly FoundryFinding[],
): Readonly<Record<string, number>> {
	const text =
		record.prompt !== undefined && record.prompt.length > 0
			? `${record.prompt}\n${record.completion}`
			: record.completion
	const activeFindings = findings ?? scanFoundryRecordHygiene(record)
	const metrics: Record<string, number> = {}
	for (const code of FOUNDRY_HYGIENE) {
		metrics[`hygiene.${code}`] = 0
	}
	for (const item of activeFindings) {
		const metricKey = `hygiene.${item.code}`
		metrics[metricKey] = (metrics[metricKey] ?? 0) + 1
	}
	metrics['hygiene.total'] = activeFindings.length
	metrics['length.chars'] = text.length
	metrics['length.completion'] = record.completion.length
	return Object.freeze(metrics)
}

/** Formats one {@link FoundryFinding} into a concise diagnostic tag without quoting source text. */
export function describeFinding(finding: FoundryFinding): string {
	return `${finding.code}@[${finding.span[0]},${finding.span[1]})`
}

/** Removes raw LaTeX `<tex-math>` and `\documentclass` preambles before clean scoring. */
export function stripLatexPreamble(text: string): string {
	return text
		.replace(/<tex-math\b[^>]*>[\s\S]*?<\/tex-math>/giu, ' ')
		.replace(/\\documentclass(?:\[[^\]]*\])?\{[^}]*\}[\s\S]*?\\begin\{document\}/gu, ' ')
		.replace(/\\begin\{document\}/gu, ' ')
		.replace(/\\end\{document\}/gu, ' ')
}

/** Normalizes line endings and leading/trailing whitespace deterministically. */
export function normalizeCanonicalText(text: string): string {
	return text.replace(/\r\n/gu, '\n').trim()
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
	const counts = { emails: 0, ssns: 0, phones: 0, ips: 0, secrets: 0 }
	const allowUnlabeled = (options?.tables ?? true) && options?.modality !== 'tabular'

	// Scrub multi-line secrets (such as PEM private keys) across the full text before splitting lines.
	const secretScrubbed = text.replace(FOUNDRY_SECRET_PII_PATTERN, () => {
		counts.secrets += 1
		return '[SECRET]'
	})

	const lines = secretScrubbed.split('\n')
	const scrubbedLines = lines.map((line) => {
		const updated = { value: line }
		updated.value = updated.value.replace(FOUNDRY_EMAIL_PII_PATTERN, () => {
			counts.emails += 1
			return '[EMAIL]'
		})
		updated.value = updated.value.replace(FOUNDRY_SSN_PII_PATTERN, () => {
			counts.ssns += 1
			return '[SSN]'
		})
		updated.value = updated.value.replace(FOUNDRY_LABELED_PHONE_PII_PATTERN, () => {
			counts.phones += 1
			return '[PHONE]'
		})

		const trimmed = updated.value.trimStart()
		const isTableLine = trimmed.startsWith('|')
		if (!allowUnlabeled || isTableLine) {
			return updated.value
		}

		updated.value = updated.value.replace(FOUNDRY_PROSE_PHONE_PII_PATTERN, () => {
			counts.phones += 1
			return '[PHONE]'
		})
		updated.value = updated.value.replace(
			FOUNDRY_PROSE_IP_PII_PATTERN,
			(match, offset: number, whole: string) => {
				const before = whole.slice(Math.max(0, offset - 2), offset)
				if (FOUNDRY_VERSION_PREFIX_PATTERN.test(before)) {
					return match
				}
				counts.ips += 1
				return '[IP]'
			},
		)
		return updated.value
	})

	const replacements = counts.emails + counts.ssns + counts.phones + counts.ips + counts.secrets
	return Object.freeze({
		text: scrubbedLines.join('\n'),
		replacements,
		emails: counts.emails,
		ssns: counts.ssns,
		phones: counts.phones,
		ips: counts.ips,
		secrets: counts.secrets,
	})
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
	if (!isSafeInteger(limit) || limit < 128) {
		throw new FoundryError('Chunk character limit must be an integer >= 128.', {
			code: 'ARGUMENT',
			context: { limit },
		})
	}
	const pieces: string[] = []
	if (text.length <= limit) {
		pieces.push(text)
	} else {
		const cursor = { offset: 0 }
		while (cursor.offset < text.length) {
			const remaining = text.length - cursor.offset
			if (remaining <= limit) {
				pieces.push(text.slice(cursor.offset))
				break
			}
			const end = cursor.offset + limit
			const windowSlice = text.slice(cursor.offset, end)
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
			const splitAt = cursor.offset + rawCut
			const prevCode = text.charCodeAt(splitAt - 1)
			const nextCode = text.charCodeAt(splitAt)
			const isSurrogateBoundary =
				rawCut > 1 &&
				prevCode >= 0xd800 &&
				prevCode <= 0xdbff &&
				nextCode >= 0xdc00 &&
				nextCode <= 0xdfff
			const cutOffset = isSurrogateBoundary ? rawCut - 1 : rawCut
			pieces.push(text.slice(cursor.offset, cursor.offset + cutOffset).trimEnd())
			cursor.offset += cutOffset
		}
	}
	const filtered = pieces.filter((piece) => piece.length > 0)
	const count = filtered.length
	const out = []
	for (let index = 0; index < filtered.length; index += 1) {
		const chunkText = filtered[index] ?? ''
		const digest = await digestBytes(UTF8_ENCODER.encode(chunkText))
		out.push(
			Object.freeze({
				text: chunkText,
				index,
				count,
				digest,
			}),
		)
	}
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
	const state = { hi: 0x811c9dc5, lo: 0x9e3779b1 }
	for (let i = 0; i < input.length; i += 1) {
		const code = input.charCodeAt(i)
		state.hi = Math.imul(state.hi ^ code, 0x01000193) >>> 0
		state.lo = Math.imul(state.lo ^ ((code + i) & 0xff), 0x85ebca6b) >>> 0
	}
	return (state.hi & 0xffff) * 4_294_967_296 + state.lo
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

/** Enforces that `record` satisfies non-hosted provenance and carries a licence permitted by `scope`. */
export function assertFoundryScopeLicence(record: FoundryRecord, scope: FoundryScope): void {
	checkFoundryRowLicence(recordToProvenance(record), allowedLicencesForScope(scope))
}

/** Formats the combined normalized text surface inspected for overlap and MinHash deduplication. */
export function formatFoundryRecordText(record: FoundryRecord): string {
	return record.prompt !== undefined && record.prompt.length > 0
		? `${record.prompt}\n${record.completion}`
		: record.completion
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
	const overlaps: CorpusOverlap[] = []
	const witnesses: FoundryOverlapWitness[] = []
	const state = { totalLeaks: 0 }
	const recordNorms = records.map((record) =>
		extractNormalizedWords(formatFoundryRecordText(record)).join(' '),
	)
	const recordTexts = records.map(formatFoundryRecordText)
	for (const [split, texts] of Object.entries(splits)) {
		const splitSet = new Set(texts.map((text) => extractNormalizedWords(text).join(' ')))
		const exact = recordNorms.filter((norm) => norm.length > 0 && splitSet.has(norm)).length
		state.totalLeaks += exact
		const windowCounts: Record<number, number> = {}
		for (const width of windows) {
			const res = scanSealedOverlap(recordTexts, texts, width)
			const matchedRows = new Set<number>()
			for (const match of res.matches) {
				matchedRows.add(match.candidate)
				witnesses.push(
					Object.freeze({
						split,
						window: width,
						position: match.offset,
						shingle: match.shingle,
					}),
				)
			}
			const count = matchedRows.size
			windowCounts[width] = count
			state.totalLeaks += count
		}
		overlaps.push(Object.freeze({ split, exact, windows: Object.freeze(windowCounts) }))
	}
	return Object.freeze({
		overlaps: Object.freeze(overlaps),
		witnesses: Object.freeze(witnesses),
		clean: state.totalLeaks === 0,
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
	const matched = { count: 0 }
	for (let i = 0; i < len; i += 1) {
		if (left[i] === right[i]) matched.count += 1
	}
	return matched.count / len
}

/** Deduplicates Foundry records deterministically in insertion order using `@orkestrel/train` MinHash. */
export function deduplicateFoundryRecords(
	records: readonly FoundryRecord[],
	options?: FoundryMinHashOptions,
): FoundryDedupResult {
	const bandCount = options?.bands ?? MINHASH_BANDS
	const threshold = options?.threshold ?? MINHASH_THRESHOLD
	const kept: FoundryRecord[] = []
	const keptSignatures: Uint32Array[] = []
	const keptByNorm = new Map<string, FoundryRecord>()
	const buckets = new Map<string, number[]>()
	const dropped: FoundryDedupDrop[] = []

	for (const record of records) {
		const text = formatFoundryRecordText(record)
		const norm = extractNormalizedWords(text).join(' ')
		if (norm.length > 0) {
			const exactAnchor = keptByNorm.get(norm)
			if (exactAnchor !== undefined) {
				dropped.push(Object.freeze({ record: record.id, match: exactAnchor.id, similarity: 1 }))
				continue
			}
		}

		const signature = computeMinHashSignature(text, options)
		const rowsPerBand = Math.max(1, Math.floor(signature.length / bandCount))
		const candidates = new Set<number>()
		const keys: string[] = []
		for (let band = 0; band < bandCount; band += 1) {
			const start = band * rowsPerBand
			const parts: string[] = []
			for (let r = 0; r < rowsPerBand && start + r < signature.length; r += 1) {
				parts.push((signature[start + r] ?? 0).toString(16).padStart(8, '0'))
			}
			const key = `${band}:${parts.join('')}`
			keys.push(key)
			const bucket = buckets.get(key)
			if (bucket !== undefined) {
				for (const idx of bucket) candidates.add(idx)
			}
		}

		const matchState: { index: number; similarity: number } = { index: -1, similarity: 0 }
		for (const idx of candidates) {
			const priorSig = keptSignatures[idx]
			if (priorSig === undefined) continue
			const sim = measureMinHashSimilarity(signature, priorSig)
			if (sim >= threshold && sim > matchState.similarity) {
				matchState.index = idx
				matchState.similarity = sim
			}
		}

		const matchedRecord = matchState.index >= 0 ? kept[matchState.index] : undefined
		if (matchedRecord !== undefined) {
			dropped.push(
				Object.freeze({
					record: record.id,
					match: matchedRecord.id,
					similarity: Math.round(matchState.similarity * 10_000) / 10_000,
				}),
			)
			continue
		}

		const keptIdx = kept.length
		kept.push(record)
		keptSignatures.push(signature)
		if (norm.length > 0) keptByNorm.set(norm, record)
		for (const key of keys) {
			const bucket = buckets.get(key)
			if (bucket !== undefined) {
				bucket.push(keptIdx)
			} else {
				buckets.set(key, [keptIdx])
			}
		}
	}

	return Object.freeze({
		kept: Object.freeze(kept),
		dropped: Object.freeze(dropped),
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
	const totals = new Map<Digest, { lossSum: number; tokenSum: number }>()
	const overall = { lossSum: 0, tokenSum: 0 }
	for (const event of input.events) {
		overall.lossSum += event.loss * event.count
		overall.tokenSum += event.count
		if (event.group === undefined || !FOUNDRY_DIGEST_PATTERN.test(event.group)) continue
		const bucket = totals.get(event.group) ?? { lossSum: 0, tokenSum: 0 }
		bucket.lossSum += event.loss * event.count
		bucket.tokenSum += event.count
		totals.set(event.group, bucket)
	}
	const overallMean = overall.tokenSum > 0 ? overall.lossSum / overall.tokenSum : 0
	const netGain = input.score.after - input.score.before
	return Object.freeze(
		input.chunks.map((chunk) => {
			const bucket = totals.get(chunk.digest)
			if (bucket === undefined || bucket.tokenSum === 0) {
				return Object.freeze({ chunk: chunk.digest, delta: 0, alignment: 0 })
			}
			const chunkMean = bucket.lossSum / bucket.tokenSum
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
