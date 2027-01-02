import type { TokenizerInterface } from '@orkestrel/infer'
import type {
	FoundryAdmission,
	FoundryChunk,
	FoundryManifest,
	FoundryObservation,
	FoundryPolicy,
	FoundryReason,
	FoundryReceipt,
	FoundryRecord,
	FoundryScorerInterface,
	FoundryTombstone,
	LakeFeedRow,
	LakeReleaseManifest,
	LakeShard,
	LakeSource,
} from './types.js'
import {
	holds,
	isArray,
	isFiniteNumber,
	isFunction,
	isNonEmptyString,
	isObject,
	isRecord,
	isSafeInteger,
	isSet,
	isString,
	literalOf,
	matchesCalendarDate,
	setOf,
} from '@orkestrel/contract'
import { isRowProvenance } from '@orkestrel/train'
import {
	FOUNDRY_CAUSES,
	FOUNDRY_DENSITY_CLASSES,
	FOUNDRY_DIAGNOSTIC_BUCKETS,
	FOUNDRY_DIGEST_PATTERN,
	FOUNDRY_ERROR_CODES,
	FOUNDRY_FORMATS,
	FOUNDRY_HYGIENE,
	FOUNDRY_HYGIENE_PROFILES,
	FOUNDRY_OPERATIONS,
	FOUNDRY_ORIGINS,
	FOUNDRY_REVOCATIONS,
	FOUNDRY_SCOPES,
	FOUNDRY_SIGNAL_MODES,
	FOUNDRY_SOURCE_FORMATS,
	FOUNDRY_TIERS,
	FOUNDRY_TOKEN_BUCKETS,
	FOUNDRY_TRACKS,
	FOUNDRY_VERIFIER_CLASSES,
	FOUNDRY_ZONES,
	LAKE_MODALITIES,
	LAKE_STRUCTURES,
	PROSE_ARTIFACT_CODES,
	PROSE_EDIT_CLASSES,
} from './constants.js'
import { FOUNDRY_CONTRACTS } from './contracts.js'

/** Checks whether a value is a declared `FoundryErrorCode` literal. */
export const isFoundryErrorCode = literalOf(FOUNDRY_ERROR_CODES)

/** Checks whether a value is a declared `FoundryCause` literal. */
export const isFoundryCause = literalOf(FOUNDRY_CAUSES)

/** Checks whether a value is a 64-hex SHA-256 Foundry digest string. */
export function isFoundryDigestString(value: unknown): value is string {
	return isString(value) && FOUNDRY_DIGEST_PATTERN.test(value)
}

/** Checks whether a value is a calendar-valid `YYYY-MM-DD` Foundry date string. */
export function isFoundryDateString(value: unknown): value is string {
	return isString(value) && matchesCalendarDate(value)
}

/** Checks whether a value is a safe relative manifest path without traversal segments, leading slashes, backslashes, or drive letters. */
export function isSafeRelativeManifestPath(value: unknown): value is string {
	if (!isString(value) || value.length === 0 || /\p{Cc}/u.test(value)) {
		return false
	}
	if (value.startsWith('/') || value.includes('\\') || value.includes(':')) return false
	return value
		.split('/')
		.every((segment) => segment.length > 0 && segment !== '.' && segment !== '..')
}

/** Checks whether a value is a valid `FoundryReason` entry. */
export function isFoundryReasonEntry(value: unknown): value is FoundryReason {
	return holds(() => {
		if (!isRecord(value) || !isFoundryCause(value['cause'])) {
			return false
		}
		const scorer = value['scorer']
		const metric = value['metric']
		const val = value['value']
		if (scorer !== undefined && (!isString(scorer) || scorer.length === 0)) return false
		if (metric !== undefined && (!isString(metric) || metric.length === 0)) return false
		return val === undefined || isFiniteNumber(val)
	})
}

/** Checks whether a value implements the subset of `TokenizerInterface` needed by `TokenScorer`. */
export function isFoundryTokenizer(value: unknown): value is TokenizerInterface {
	return holds(() => {
		if (!isObject(value)) return false
		const span = Reflect.get(value, 'span')
		const ends = Reflect.get(value, 'ends')
		const specials = Reflect.get(value, 'specials')
		return (
			isFiniteNumber(span) &&
			isArray(ends) &&
			ends.every(isFiniteNumber) &&
			isSet(specials) &&
			isFunction(Reflect.get(value, 'encode')) &&
			isFunction(Reflect.get(value, 'decode')) &&
			isFunction(Reflect.get(value, 'bytes'))
		)
	})
}

/** Checks whether a value implements `FoundryScorerInterface`. */
export function isFoundryScorer(value: unknown): value is FoundryScorerInterface {
	return holds(
		() =>
			isObject(value) &&
			isNonEmptyString(Reflect.get(value, 'name')) &&
			isNonEmptyString(Reflect.get(value, 'version')) &&
			isFoundryDigestString(Reflect.get(value, 'config')) &&
			isFunction(Reflect.get(value, 'score')),
	)
}

/** Checks whether a value is a declared `FoundryTrack` literal. */
export const isFoundryTrack = literalOf(FOUNDRY_TRACKS)

/** Checks whether a value is a declared `FoundryScope` literal. */
export const isFoundryScope = literalOf(FOUNDRY_SCOPES)

/** Checks whether a value is a declared `FoundryZone` literal. */
export const isFoundryZone = literalOf(FOUNDRY_ZONES)

/** Checks whether a value is a declared `FoundryOrigin` literal. */
export const isFoundryOrigin = literalOf(FOUNDRY_ORIGINS)

/** Checks whether a value is a declared `FoundryVerifierClass` literal. */
export const isFoundryVerifierClass = literalOf(FOUNDRY_VERIFIER_CLASSES)

/** Checks whether a value is a declared `LakeSignalMode` literal. */
export const isLakeSignalMode = literalOf(FOUNDRY_SIGNAL_MODES)

/** Checks whether a value is a declared `FoundryOperation` literal. */
export const isFoundryOperation = literalOf(FOUNDRY_OPERATIONS)

/** Checks whether a value is a declared `FoundryFormat` literal. */
export const isFoundryFormat = literalOf(FOUNDRY_FORMATS)

/** Checks whether a value is a declared `FoundryTier` literal. */
export const isFoundryTier = literalOf(FOUNDRY_TIERS)

/** Checks whether a value is a declared `FoundryHygiene` literal. */
export const isFoundryHygiene = literalOf(FOUNDRY_HYGIENE)

/** Checks whether a value is a declared `FoundryHygieneProfile` literal. */
export const isFoundryHygieneProfile = literalOf(FOUNDRY_HYGIENE_PROFILES)

/** Checks whether a value is a declared `FoundryDiagnosticBucket` literal. */
export const isFoundryDiagnosticBucket = literalOf(FOUNDRY_DIAGNOSTIC_BUCKETS)

/** Checks whether a value is a declared `FoundryRevocation` literal. */
export const isFoundryRevocation = literalOf(FOUNDRY_REVOCATIONS)

/** Checks whether a value is a declared `LakeModality` literal. */
export const isLakeModality = literalOf(LAKE_MODALITIES)

/** Checks whether a value is a declared `LakeStructure` literal. */
export const isLakeStructure = literalOf(LAKE_STRUCTURES)

/** Checks whether a value is a declared `LakeSourceFormat` literal. */
export const isLakeSourceFormat = literalOf(FOUNDRY_SOURCE_FORMATS)

/** Checks whether a value is a declared `LakeDensityClass` literal. */
export const isLakeDensityClass = literalOf(FOUNDRY_DENSITY_CLASSES)

/** Checks whether a value is a declared `LakeTokenBucket` literal. */
export const isLakeTokenBucket = literalOf(FOUNDRY_TOKEN_BUCKETS)

/** Checks whether a value conforms strictly to `FoundryRecord`. */
export function isFoundryRecord(value: unknown): value is FoundryRecord {
	return FOUNDRY_CONTRACTS.record.is(value)
}

/** Checks whether a value conforms strictly to `FoundryObservation`. */
export function isFoundryObservation(value: unknown): value is FoundryObservation {
	return FOUNDRY_CONTRACTS.observation.is(value)
}

/** Checks whether a value conforms strictly to `FoundryTombstone`. */
export function isFoundryTombstone(value: unknown): value is FoundryTombstone {
	return FOUNDRY_CONTRACTS.tombstone.is(value)
}

/** Checks whether a value conforms strictly to `FoundryPolicy`. */
export function isFoundryPolicy(value: unknown): value is FoundryPolicy {
	return FOUNDRY_CONTRACTS.policy.is(value)
}

/** Checks whether a value conforms strictly to `FoundryChunk`. */
export function isFoundryChunk(value: unknown): value is FoundryChunk {
	return FOUNDRY_CONTRACTS.chunk.is(value)
}

/** Checks whether a value conforms strictly to `FoundryReceipt`. */
export function isFoundryReceipt(value: unknown): value is FoundryReceipt {
	return FOUNDRY_CONTRACTS.receipt.is(value)
}

/** Checks whether a value conforms strictly to `LakeShard`. */
export function isLakeShard(value: unknown): value is LakeShard {
	return holds(() => FOUNDRY_CONTRACTS.shard.is(value) && isSafeRelativeManifestPath(value.path))
}

/** Checks whether a value conforms strictly to `LakeSource`. */
export function isLakeSource(value: unknown): value is LakeSource {
	return FOUNDRY_CONTRACTS.source.is(value)
}

/** Checks whether a value conforms strictly to `LakeReleaseManifest`. */
export function isLakeReleaseManifest(value: unknown): value is LakeReleaseManifest {
	return holds(() => {
		if (!FOUNDRY_CONTRACTS.release.is(value)) return false
		if (
			!isSafeRelativeManifestPath(value.catalog.path) ||
			!isSafeRelativeManifestPath(value.sums) ||
			!isSafeRelativeManifestPath(value.attribution)
		) {
			return false
		}
		for (const shard of value.shards) {
			if (!isSafeRelativeManifestPath(shard.path) || shard.zone !== value.zone) {
				return false
			}
		}
		return true
	})
}

/** Checks whether a value conforms strictly to `LakeFeedRow`. */
export function isLakeFeedRow(value: unknown): value is LakeFeedRow {
	return holds(
		() =>
			isRecord(value) &&
			isNonEmptyString(value['text']) &&
			isString(value['group']) &&
			isFoundryDigestString(value['record']) &&
			isFoundryDigestString(value['seal']) &&
			isRowProvenance(value['provenance']),
	)
}

/** Checks whether a value conforms strictly to `FoundryAdmission`. */
export function isFoundryAdmission(value: unknown): value is FoundryAdmission {
	return holds(() => {
		if (!isRecord(value)) return false
		if (!isFoundryDigestString(value['record']) || !isFoundryDigestString(value['policy'])) {
			return false
		}
		const tier = value['tier']
		if (tier !== undefined && !isFoundryTier(tier)) return false
		const reasons = value['reasons']
		if (!isArray(reasons)) return false
		for (const reason of reasons) {
			if (!isFoundryReasonEntry(reason)) return false
		}
		return true
	})
}

/** Checks whether a value conforms strictly to `FoundryManifest`. */
export function isFoundryManifest(value: unknown): value is FoundryManifest {
	return holds(() => {
		if (!isRecord(value)) return false
		if (
			!isFoundryDigestString(value['digest']) ||
			!isFoundryDigestString(value['policy']) ||
			!isFoundryDigestString(value['tokenizer'])
		) {
			return false
		}
		const seed = value['seed']
		if (!isSafeInteger(seed) || seed < 0) return false
		const chunks = value['chunks']
		const overlaps = value['overlaps']
		if (!isArray(chunks) || !isArray(overlaps)) return false
		for (const chunk of chunks) {
			if (!isFoundryChunk(chunk)) return false
		}
		for (const overlap of overlaps) {
			if (!isRecord(overlap)) return false
			if (!isNonEmptyString(overlap['split'])) return false
			const exact = overlap['exact']
			if (!isSafeInteger(exact) || exact < 0) return false
			const windows = overlap['windows']
			if (!isRecord(windows)) return false
			for (const [windowKey, matchCount] of Object.entries(windows)) {
				const width = Number(windowKey)
				if (
					!isSafeInteger(width) ||
					width < 1 ||
					String(width) !== windowKey ||
					!isSafeInteger(matchCount) ||
					matchCount < 0
				) {
					return false
				}
			}
		}
		return true
	})
}

/** Checks whether a value is a finite number in the closed unit interval `[0, 1]`. */
export function isUnitNumber(value: unknown): value is number {
	return isFiniteNumber(value) && value >= 0 && value <= 1
}

/** Checks whether a value is a declared `ProseArtifactCode` literal. */
export const isProseArtifactCode = literalOf(PROSE_ARTIFACT_CODES)

/** Checks whether a value is a declared `ProseEditClass` literal. */
export const isProseEditClass = literalOf(PROSE_EDIT_CLASSES)

/** Checks whether a value is a `ReadonlySet` containing only strings. */
export const isStringSet = setOf(isString)
