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
	isObject,
	isRecord,
	isSafeInteger,
	isString,
	literalOf,
} from '@orkestrel/contract'
import { isRowProvenance } from '@orkestrel/train'
import {
	FOUNDRY_CAUSES,
	FOUNDRY_DATE_PATTERN,
	FOUNDRY_DENSITY_CLASSES,
	FOUNDRY_DIAGNOSTIC_BUCKETS,
	FOUNDRY_DIGEST_PATTERN,
	FOUNDRY_ERROR_CODES,
	FOUNDRY_FORMATS,
	FOUNDRY_HYGIENE,
	FOUNDRY_OPERATIONS,
	FOUNDRY_ORIGINS,
	FOUNDRY_REVOCATIONS,
	FOUNDRY_SCOPES,
	FOUNDRY_SOURCE_FORMATS,
	FOUNDRY_TIERS,
	FOUNDRY_TOKEN_BUCKETS,
	FOUNDRY_TRACKS,
	FOUNDRY_ZONES,
	LAKE_MODALITIES,
	LAKE_STRUCTURES,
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

/** Checks whether a value is a `YYYY-MM-DD` Foundry calendar date string. */
export function isFoundryDateString(value: unknown): value is string {
	return isString(value) && FOUNDRY_DATE_PATTERN.test(value)
}

/** Checks whether a value is a non-empty string. */
export function isFoundryNonEmptyText(value: unknown): value is string {
	return isString(value) && value.length > 0
}

/** Checks whether a value is a valid `FoundryReason` entry. */
export function isFoundryReasonEntry(value: unknown): value is FoundryReason {
	if (!isRecord(value) || !isFoundryCause(value['cause'])) {
		return false
	}
	const scorer = value['scorer']
	const metric = value['metric']
	const val = value['value']
	if (scorer !== undefined && (!isString(scorer) || scorer.length === 0)) return false
	if (metric !== undefined && (!isString(metric) || metric.length === 0)) return false
	return val === undefined || isFiniteNumber(val)
}

/** Checks whether a value implements the subset of `TokenizerInterface` needed by `TokenScorer`. */
export function isFoundryTokenizer(value: unknown): value is TokenizerInterface {
	return holds(
		() =>
			isObject(value) &&
			isFiniteNumber(Reflect.get(value, 'span')) &&
			isArray(Reflect.get(value, 'ends')) &&
			isObject(Reflect.get(value, 'specials')) &&
			isFunction(Reflect.get(value, 'encode')) &&
			isFunction(Reflect.get(value, 'decode')) &&
			isFunction(Reflect.get(value, 'bytes')),
	)
}

/** Checks whether a value implements `FoundryScorerInterface`. */
export function isFoundryScorer(value: unknown): value is FoundryScorerInterface {
	return holds(
		() =>
			isObject(value) &&
			isFoundryNonEmptyText(Reflect.get(value, 'name')) &&
			isFoundryNonEmptyText(Reflect.get(value, 'version')) &&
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

/** Checks whether a value is a declared `FoundryOperation` literal. */
export const isFoundryOperation = literalOf(FOUNDRY_OPERATIONS)

/** Checks whether a value is a declared `FoundryFormat` literal. */
export const isFoundryFormat = literalOf(FOUNDRY_FORMATS)

/** Checks whether a value is a declared `FoundryTier` literal. */
export const isFoundryTier = literalOf(FOUNDRY_TIERS)

/** Checks whether a value is a declared `FoundryHygiene` literal. */
export const isFoundryHygiene = literalOf(FOUNDRY_HYGIENE)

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
	return FOUNDRY_CONTRACTS.shard.is(value)
}

/** Checks whether a value conforms strictly to `LakeSource`. */
export function isLakeSource(value: unknown): value is LakeSource {
	return FOUNDRY_CONTRACTS.source.is(value)
}

/** Checks whether a value conforms strictly to `LakeReleaseManifest`. */
export function isLakeReleaseManifest(value: unknown): value is LakeReleaseManifest {
	return FOUNDRY_CONTRACTS.release.is(value)
}

/** Checks whether a value conforms strictly to `LakeFeedRow`. */
export function isLakeFeedRow(value: unknown): value is LakeFeedRow {
	return holds(
		() =>
			isRecord(value) &&
			isFoundryNonEmptyText(value['text']) &&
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
		for (let i = 0; i < reasons.length; i += 1) {
			if (!isFoundryReasonEntry(reasons[i])) return false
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
		if (!isSafeInteger(value['seed']) || value['seed'] < 0) return false
		const chunks = value['chunks']
		const overlaps = value['overlaps']
		if (!isArray(chunks) || !isArray(overlaps)) return false
		for (let i = 0; i < chunks.length; i += 1) {
			if (!isFoundryChunk(chunks[i])) return false
		}
		for (let i = 0; i < overlaps.length; i += 1) {
			if (!isRecord(overlaps[i])) return false
		}
		return true
	})
}
