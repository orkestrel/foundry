import type {
	ContextRubricScore,
	FoundryManifest,
	FoundryObservation,
	FoundryPolicy,
	FoundryReceipt,
	FoundryRecord,
	FoundryTombstone,
	LakeFeedRow,
	LakeReleaseManifest,
	LakeShard,
	ProseBlockerCode,
	ProseRepairTag,
	ProseRubricScore,
	StructuredHeadingPlacement,
} from './types.js'
import { isArray, isRecord, isSafeInteger, isString, parseJSON } from '@orkestrel/contract'
import { BLOCKER_CODE_MAP, REPAIR_TAG_MAP } from './constants.js'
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

/** Parses one rubric axis integer (`0..3`) from a validated record object. */
export function parseProseAxisValue(
	record: Readonly<Record<string, unknown>>,
	key: string,
): number | undefined {
	const value = record[key]
	if (!isSafeInteger(value) || value < 0 || value > 3) {
		return undefined
	}
	return value
}

/** Parses an external teacher prose rubric JSON payload (`ProseRubricWire`) into a validated domain score. */
export function parseProseRubricScore(raw: unknown): ProseRubricScore | undefined {
	if (!isRecord(raw)) return undefined
	const rawVerdict = raw['verdict']
	if (rawVerdict !== 'KEEP_AS_IS' && rawVerdict !== 'REPAIR_LIGHT' && rawVerdict !== 'DROP') {
		return undefined
	}
	const scores = raw['scores']
	if (!isRecord(scores)) return undefined
	const clarity = parseProseAxisValue(scores, 'clarity')
	const self = parseProseAxisValue(scores, 'self_contained')
	const neutrality = parseProseAxisValue(scores, 'neutrality')
	const hygiene = parseProseAxisValue(scores, 'factual_hygiene')
	const structure = parseProseAxisValue(scores, 'structure')
	const fit = parseProseAxisValue(scores, 'prompt_fit')
	if (
		clarity === undefined ||
		self === undefined ||
		neutrality === undefined ||
		hygiene === undefined ||
		structure === undefined ||
		fit === undefined
	) {
		return undefined
	}
	const rawTags = raw['repair_tags']
	if (!isArray(rawTags)) return undefined
	const tags: ProseRepairTag[] = []
	for (const entry of rawTags) {
		if (!isString(entry)) return undefined
		const mapped = REPAIR_TAG_MAP.get(entry)
		if (mapped === undefined) return undefined
		tags.push(mapped)
	}
	const blockers: ProseBlockerCode[] = []
	const rawBlockers = raw['blockers']
	if (rawBlockers !== undefined) {
		if (!isArray(rawBlockers)) return undefined
		for (const entry of rawBlockers) {
			if (!isString(entry)) return undefined
			const mapped = BLOCKER_CODE_MAP.get(entry)
			if (mapped === undefined) return undefined
			blockers.push(mapped)
		}
	}
	const prompt = isString(raw['draft_prompt']) ? raw['draft_prompt'] : ''
	const reason = isString(raw['drop_reason']) ? raw['drop_reason'] : ''
	return {
		verdict: rawVerdict,
		axes: { clarity, self, neutrality, hygiene, structure, fit },
		tags,
		blockers,
		prompt,
		reason,
	}
}

/** Parses an external long-context teacher rubric JSON payload (`ContextRubricWire`) into a validated domain score. */
export function parseContextRubricScore(raw: unknown): ContextRubricScore | undefined {
	if (!isRecord(raw)) return undefined
	const rawVerdict = raw['context_verdict']
	if (rawVerdict !== 'CONTEXT_OK' && rawVerdict !== 'DROP') return undefined
	const scores = raw['scores']
	if (!isRecord(scores)) return undefined
	const coherent = parseProseAxisValue(scores, 'coherent')
	const complete = parseProseAxisValue(scores, 'complete')
	const answerable = parseProseAxisValue(scores, 'answerable')
	const english = parseProseAxisValue(scores, 'english_clean')
	if (
		coherent === undefined ||
		complete === undefined ||
		answerable === undefined ||
		english === undefined
	) {
		return undefined
	}
	return {
		verdict: rawVerdict,
		axes: { coherent, complete, answerable, english },
		question: isString(raw['question']) ? raw['question'] : '',
		absent: isString(raw['absent_detail']) ? raw['absent_detail'] : '',
		reason: isString(raw['drop_reason']) ? raw['drop_reason'] : '',
	}
}

/** Parses an external structured heading wire payload (`StructuredHeadingWire`) into a domain placement. */
export function parseStructuredHeadingPlacement(
	raw: unknown,
): StructuredHeadingPlacement | undefined {
	if (!isRecord(raw)) return undefined
	const sentence = raw['before_sentence']
	const title = raw['title']
	if (!isSafeInteger(sentence) || sentence < 0 || !isString(title)) {
		return undefined
	}
	return { sentence, title }
}
