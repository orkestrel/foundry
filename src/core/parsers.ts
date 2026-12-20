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
		const cursor = { index: 0, expectKey: false, backslash: value.indexOf('\\') }
		for (let step = 0; step < value.length && cursor.index < value.length; step += 1) {
			const code = value.charCodeAt(cursor.index)
			if (code === 0x22) {
				const stringStart = cursor.index
				const scan = { pos: stringStart + 1, hasEscape: false, quote: -1, closed: false }
				for (let jump = 0; jump < value.length && scan.pos <= value.length; jump += 1) {
					if (scan.quote < scan.pos) {
						scan.quote = value.indexOf('"', scan.pos)
					}
					if (scan.quote === -1) {
						return undefined
					}
					if (cursor.backslash !== -1 && cursor.backslash < scan.pos) {
						cursor.backslash = value.indexOf('\\', scan.pos)
					}
					if (cursor.backslash !== -1 && cursor.backslash < scan.quote) {
						scan.hasEscape = true
						scan.pos = cursor.backslash + 2
						continue
					}
					scan.closed = true
					break
				}
				if (!scan.closed) {
					return undefined
				}
				if (cursor.expectKey) {
					cursor.expectKey = false
					const topKeys = stack[stack.length - 1]
					const keyText = scan.hasEscape
						? parseJSON(value.slice(stringStart, scan.quote + 1))
						: value.slice(stringStart + 1, scan.quote)
					if (topKeys === undefined || !isString(keyText) || topKeys.has(keyText)) {
						return undefined
					}
					topKeys.add(keyText)
				}
				cursor.index = scan.quote + 1
				continue
			}
			if (code === 0x7b) {
				stack.push(new Set())
				cursor.expectKey = true
			} else if (code === 0x5b) {
				stack.push(undefined)
				cursor.expectKey = false
			} else if (code === 0x7d || code === 0x5d) {
				stack.pop()
				cursor.expectKey = false
			} else if (code === 0x2c) {
				cursor.expectKey = stack[stack.length - 1] !== undefined
			}
			cursor.index += 1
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
