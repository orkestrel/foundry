import type {
	FoundryManifest,
	FoundryObservation,
	FoundryPolicy,
	FoundryReceipt,
	FoundryRecord,
	FoundryTombstone,
	LakeFeedRow,
	LakeReleaseManifest,
	LakeShard,
} from './types.js'
import { isArray, isRecord, isString, parseJSON } from '@orkestrel/contract'
import {
	isFoundryManifest,
	isFoundryObservation,
	isFoundryPolicy,
	isFoundryReceipt,
	isFoundryRecord,
	isFoundryTombstone,
	isLakeFeedRow,
	isLakeReleaseManifest,
	isLakeShard,
} from './validators.js'

/** Decodes an optional JSON string input and narrows it through a strict Foundry guard. */
export function parseFoundryValue<T>(
	value: unknown,
	guard: (candidate: unknown) => candidate is T,
): T | undefined {
	if (!isString(value)) {
		return guard(value) ? value : undefined
	}
	const decoded = parseJSON(value)
	if (decoded === undefined) {
		return undefined
	}
	if (value.includes('{') && (isRecord(decoded) || isArray(decoded))) {
		const stack: Array<Set<string> | undefined> = []
		let escaped = false
		let stringStart = -1
		let expectKey = false
		for (let index = 0; index < value.length; index += 1) {
			const ch = value.charAt(index)
			if (stringStart >= 0) {
				if (escaped) {
					escaped = false
					continue
				}
				if (ch === '\\') {
					escaped = true
					continue
				}
				if (ch === '"') {
					const rawLiteral = value.slice(stringStart, index + 1)
					stringStart = -1
					if (expectKey) {
						expectKey = false
						const topKeys = stack[stack.length - 1]
						const keyText = parseJSON(rawLiteral)
						if (topKeys === undefined || !isString(keyText) || topKeys.has(keyText)) {
							return undefined
						}
						topKeys.add(keyText)
					}
				}
				continue
			}
			if (ch === '"') {
				stringStart = index
				continue
			}
			if (ch === '{') {
				stack.push(new Set())
				expectKey = true
				continue
			}
			if (ch === '[') {
				stack.push(undefined)
				expectKey = false
				continue
			}
			if (ch === '}' || ch === ']') {
				stack.pop()
				expectKey = false
				continue
			}
			if (ch === ',') {
				expectKey = stack[stack.length - 1] !== undefined
			}
		}
	}
	return guard(decoded) ? decoded : undefined
}

/** Parses an unknown record or JSON string as a strict {@link FoundryRecord}. */
export function parseFoundryRecord(value: unknown): FoundryRecord | undefined {
	return parseFoundryValue(value, isFoundryRecord)
}

/** Parses an unknown value or JSON string as a strict {@link FoundryObservation}. */
export function parseFoundryObservation(value: unknown): FoundryObservation | undefined {
	return parseFoundryValue(value, isFoundryObservation)
}

/** Parses an unknown value or JSON string as a strict {@link FoundryTombstone}. */
export function parseFoundryTombstone(value: unknown): FoundryTombstone | undefined {
	return parseFoundryValue(value, isFoundryTombstone)
}

/** Parses an unknown value or JSON string as a strict {@link FoundryPolicy}. */
export function parseFoundryPolicy(value: unknown): FoundryPolicy | undefined {
	return parseFoundryValue(value, isFoundryPolicy)
}

/** Parses an unknown value or JSON string as a strict {@link FoundryManifest}. */
export function parseFoundryManifest(value: unknown): FoundryManifest | undefined {
	return parseFoundryValue(value, isFoundryManifest)
}

/** Parses an unknown value or JSON string as a strict {@link FoundryReceipt}. */
export function parseFoundryReceipt(value: unknown): FoundryReceipt | undefined {
	return parseFoundryValue(value, isFoundryReceipt)
}

/** Parses an unknown value or JSON string as a strict {@link LakeShard}. */
export function parseLakeShard(value: unknown): LakeShard | undefined {
	return parseFoundryValue(value, isLakeShard)
}

/** Parses an unknown value or JSON string as a strict {@link LakeReleaseManifest}. */
export function parseLakeReleaseManifest(value: unknown): LakeReleaseManifest | undefined {
	return parseFoundryValue(value, isLakeReleaseManifest)
}

/** Parses an unknown value or JSON string as a strict {@link LakeFeedRow}. */
export function parseLakeFeedRow(value: unknown): LakeFeedRow | undefined {
	return parseFoundryValue(value, isLakeFeedRow)
}
