import type { DriveRemoteEntry, ShardRowLocation, TarEntryHeader } from './types.js'
import type {
	FoundryOrigin,
	FoundryRevocation,
	FoundryTier,
	FoundryVerifierClass,
	FoundryZone,
	LakeDensityClass,
	LakeLicenceProof,
	LakeModality,
	LakeShardRow,
	LakeSourceFormat,
	LakeStructure,
	LakeTokenBucket,
} from '@src/core'
import { isArray, isNonEmptyString, isRecord, isSafeInteger, isString } from '@orkestrel/contract'
import {
	isFoundryDateString,
	isFoundryDigestString,
	isFoundryOrigin,
	isFoundryRevocation,
	isFoundryTier,
	isFoundryVerifierClass,
	isFoundryZone,
	isLakeDensityClass,
	isLakeModality,
	isLakeSourceFormat,
	isLakeStructure,
	isLakeTokenBucket,
	parseFoundryValue,
} from '@src/core'
import { FOUNDRY_SHARD_ROW_KEY_MAP, TAR_BLOCK_BYTES } from './constants.js'
import { isLakeLicenceProof } from './validators.js'

/** Parses a stored value into a validated trust zone literal, or returns `undefined`. */
export function parseFoundryZoneValue(value: unknown): FoundryZone | undefined {
	return isFoundryZone(value) ? value : undefined
}

/** Parses a stored value into a validated proof basis literal, or returns `undefined`. */
export function parseLakeLicenceProof(value: unknown): LakeLicenceProof | undefined {
	return isLakeLicenceProof(value) ? value : undefined
}

/** Parses a stored value into a validated admission tier literal, or returns `undefined`. */
export function parseFoundryTierValue(value: unknown): FoundryTier | undefined {
	return isFoundryTier(value) ? value : undefined
}

/** Parses a stored value into a validated tombstone revocation literal, or returns `undefined`. */
export function parseFoundryRevocationValue(value: unknown): FoundryRevocation | undefined {
	return isFoundryRevocation(value) ? value : undefined
}

/** Parses a stored value into a validated data origin literal, or returns `undefined`. */
export function parseFoundryOriginValue(value: unknown): FoundryOrigin | undefined {
	return isFoundryOrigin(value) ? value : undefined
}

/** Parses a stored value into a validated verifier class literal, or returns `undefined`. */
export function parseFoundryVerifierClass(value: unknown): FoundryVerifierClass | undefined {
	return isFoundryVerifierClass(value) ? value : undefined
}

/** Parses a stored value into a validated modality literal, or returns `undefined`. */
export function parseLakeModalityValue(value: unknown): LakeModality | undefined {
	return isLakeModality(value) ? value : undefined
}

/** Parses a stored value into a validated layout structure literal, or returns `undefined`. */
export function parseLakeStructureValue(value: unknown): LakeStructure | undefined {
	return isLakeStructure(value) ? value : undefined
}

/** Parses a stored value into a validated source format literal, or returns `undefined`. */
export function parseLakeSourceFormatValue(value: unknown): LakeSourceFormat | undefined {
	return isLakeSourceFormat(value) ? value : undefined
}

/** Parses a stored value into a validated density class literal, or returns `undefined`. */
export function parseLakeDensityValue(value: unknown): LakeDensityClass | undefined {
	return isLakeDensityClass(value) ? value : undefined
}

/** Parses a stored value into a validated token bucket literal, or returns `undefined`. */
export function parseLakeBucketValue(value: unknown): LakeTokenBucket | undefined {
	return isLakeTokenBucket(value) ? value : undefined
}

/** Parses a stored value into a shard compression mode, or returns `undefined`. */
export function parseShardCompressionValue(value: unknown): 'zstd' | 'none' | undefined {
	return value === 'zstd' || value === 'none' ? value : undefined
}

/** Parses a stored value into a hygiene status literal, or returns `undefined`. */
export function parseHygieneStatusValue(
	value: unknown,
): 'clean' | 'flagged' | 'quarantined' | undefined {
	return value === 'clean' || value === 'flagged' || value === 'quarantined' ? value : undefined
}

/** Parses a stored value into a token measurement mode literal, or returns `undefined`. */
export function parseTokenModeValue(value: unknown): 'exact' | 'estimated' | undefined {
	return value === 'exact' || value === 'estimated' ? value : undefined
}

/** Parses one unknown JSON shard value into a frozen `LakeShardRow`, or returns `undefined`. */
export function parseShardRowObject(value: unknown): LakeShardRow | undefined {
	if (!isRecord(value)) return undefined
	for (const prop in value) {
		if (Object.hasOwn(value, prop) && !Object.hasOwn(FOUNDRY_SHARD_ROW_KEY_MAP, prop)) {
			return undefined
		}
	}
	const record = value['record']
	const text = value['text']
	const source = value['source']
	const key = value['key']
	const domain = value['domain']
	const category = value['category']
	const language = value['language']
	const generator = value['generator']
	const date = value['date']
	const licence = value['licence']
	const evidence = value['evidence']
	const attribution = value['attribution']
	const digest = value['digest']
	const content = value['content']
	const parent = value['parent']
	const seal = value['seal']
	const chunkRaw = value['chunk']
	const characters = value['characters']
	const tokens = value['tokens']
	const modality = parseLakeModalityValue(value['modality'])
	const structure = parseLakeStructureValue(value['structure'])
	const format = parseLakeSourceFormatValue(value['format'])
	const origin = parseFoundryOriginValue(value['origin'])
	const verifierRaw = value['verifier']
	const verifier = verifierRaw === undefined ? undefined : parseFoundryVerifierClass(verifierRaw)
	if (verifierRaw !== undefined && verifier === undefined) return undefined
	if (
		!isFoundryDigestString(record) ||
		!isString(text) ||
		text.length === 0 ||
		!isNonEmptyString(source) ||
		!isNonEmptyString(key) ||
		!isNonEmptyString(domain) ||
		!isNonEmptyString(category) ||
		!isNonEmptyString(language) ||
		modality === undefined ||
		structure === undefined ||
		format === undefined ||
		origin === undefined ||
		!isNonEmptyString(generator) ||
		!isFoundryDateString(date) ||
		!isNonEmptyString(licence) ||
		!isNonEmptyString(evidence) ||
		(attribution !== undefined && !isString(attribution)) ||
		!isFoundryDigestString(digest) ||
		!isFoundryDigestString(content) ||
		!isFoundryDigestString(parent) ||
		!isFoundryDigestString(seal) ||
		!isRecord(chunkRaw) ||
		!isSafeInteger(chunkRaw['index']) ||
		chunkRaw['index'] < 0 ||
		!isSafeInteger(chunkRaw['count']) ||
		chunkRaw['count'] < 1 ||
		chunkRaw['index'] >= chunkRaw['count'] ||
		!isSafeInteger(characters) ||
		characters <= 0 ||
		!isSafeInteger(tokens) ||
		tokens <= 0
	) {
		return undefined
	}
	for (const prop in chunkRaw) {
		if (Object.hasOwn(chunkRaw, prop) && prop !== 'index' && prop !== 'count') {
			return undefined
		}
	}
	return Object.freeze({
		record,
		text,
		source,
		key,
		domain,
		category,
		language,
		modality,
		structure,
		format,
		origin,
		...(verifier === undefined ? {} : { verifier }),
		generator,
		date,
		licence,
		evidence,
		...(attribution === undefined ? {} : { attribution }),
		digest,
		content,
		parent,
		chunk: Object.freeze({ index: chunkRaw['index'], count: chunkRaw['count'] }),
		seal,
		characters,
		tokens,
	})
}

/** Parses `gdrive` CLI JSON listing stdout into remote file entries, or returns `undefined`. */
export function parseGDriveEntryList(stdout: string): readonly DriveRemoteEntry[] | undefined {
	if (!isString(stdout)) return undefined
	const trimmed = stdout.trim()
	if (trimmed.length === 0) return undefined
	const parsed =
		trimmed === 'null'
			? null
			: parseFoundryValue(
					trimmed,
					(candidate): candidate is unknown => isArray(candidate) || isRecord(candidate),
				)
	const rawList =
		parsed === null
			? []
			: isArray(parsed)
				? parsed
				: isRecord(parsed) && isArray(parsed['files'])
					? parsed['files']
					: undefined
	if (rawList === undefined) return undefined
	const parsedEntries = rawList.map((entry): DriveRemoteEntry | 'skip' | 'invalid' => {
		if (!isRecord(entry)) return 'invalid'
		const mimeType = entry['mimeType']
		if (mimeType === 'application/vnd.google-apps.shortcut' || entry['type'] === 'shortcut') {
			return 'invalid'
		}
		if (
			mimeType === 'application/vnd.google-apps.folder' ||
			entry['type'] === 'folder' ||
			entry['dir'] === true
		) {
			return 'skip'
		}
		if (isString(mimeType) && mimeType.startsWith('application/vnd.google-apps.')) {
			return 'invalid'
		}
		const id = entry['id']
		const name = entry['name']
		const rawSize = entry['bytes'] ?? entry['size']
		if (rawSize === undefined || rawSize === null) return 'invalid'
		const parsedBytes =
			isString(rawSize) && /^\d+$/u.test(rawSize) ? Number.parseInt(rawSize, 10) : rawSize
		if (
			!isNonEmptyString(id) ||
			id.trim() !== id ||
			id.startsWith('-') ||
			id === '.' ||
			id === '..' ||
			id.includes('..') ||
			/[\s/\\:]/u.test(id) ||
			/\p{Cc}/u.test(id) ||
			!isNonEmptyString(name) ||
			name.trim() !== name ||
			name.startsWith('-') ||
			name.includes('/') ||
			name.includes('\\') ||
			name.includes(':') ||
			/\p{Cc}/u.test(name) ||
			name === '.' ||
			name === '..' ||
			!isSafeInteger(parsedBytes) ||
			parsedBytes < 0
		) {
			return 'invalid'
		}
		return Object.freeze({ id, name, bytes: parsedBytes })
	})
	if (parsedEntries.some((entry) => entry === 'invalid')) return undefined
	const files = parsedEntries.flatMap((entry) =>
		entry === 'skip' || entry === 'invalid' ? [] : [entry],
	)
	if (
		new Set(files.map((file) => file.name)).size !== files.length ||
		new Set(files.map((file) => file.id)).size !== files.length
	) {
		return undefined
	}
	return Object.freeze(files)
}

/** Parses a NUL-terminated UTF-8 string slice from a fixed-size tar header block, or returns `undefined` out of bounds. */
export function parseTarStringField(
	header: Buffer,
	start: number,
	length: number,
): string | undefined {
	if (
		!Buffer.isBuffer(header) ||
		!isSafeInteger(start) ||
		!isSafeInteger(length) ||
		start < 0 ||
		length < 0 ||
		start + length > header.length
	) {
		return undefined
	}
	const slice = header.subarray(start, start + length)
	const zeroIdx = slice.indexOf(0)
	return (zeroIdx >= 0 ? slice.subarray(0, zeroIdx) : slice).toString('utf8')
}

/** Parses an octal or GNU base-256 integer field from a tar header block, or returns `undefined`. */
export function parseTarOctalField(
	header: Buffer,
	start: number,
	length: number,
): number | undefined {
	if (
		!Buffer.isBuffer(header) ||
		!isSafeInteger(start) ||
		!isSafeInteger(length) ||
		start < 0 ||
		length <= 0 ||
		start + length > header.length
	) {
		return undefined
	}
	const firstByte = header[start] ?? 0
	if ((firstByte & 0x80) !== 0) {
		let total = 0
		for (let index = 1; index < length; index += 1) {
			total = total * 256 + (header[start + index] ?? 0)
		}
		return Number.isSafeInteger(total) && total >= 0 ? total : undefined
	}
	const raw = parseTarStringField(header, start, length)?.trim()
	if (raw === undefined) return undefined
	if (raw.length === 0) return 0
	if (!/^[0-7]+$/u.test(raw)) return undefined
	const parsed = Number.parseInt(raw, 8)
	return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined
}

/** Parses and validates the checksum and metadata fields of a 512-byte tar header block, or returns `undefined`. */
export function parseTarHeaderBlock(header: Buffer): TarEntryHeader | undefined {
	if (!Buffer.isBuffer(header) || header.length !== TAR_BLOCK_BYTES) return undefined
	const expectedChecksum = parseTarOctalField(header, 148, 8)
	if (expectedChecksum === undefined) return undefined
	let unsigned = 0
	let signed = 0
	for (let index = 0; index < TAR_BLOCK_BYTES; index += 1) {
		const rawByte = index >= 148 && index < 156 ? 0x20 : (header[index] ?? 0)
		unsigned += rawByte
		signed += rawByte > 127 ? rawByte - 256 : rawByte
	}
	if (expectedChecksum !== unsigned && expectedChecksum !== signed) return undefined
	const name = parseTarStringField(header, 0, 100)
	const prefix = parseTarStringField(header, 345, 155)
	const size = parseTarOctalField(header, 124, 12)
	const categoryRaw = parseTarStringField(header, 156, 1)
	const link = parseTarStringField(header, 157, 100)
	if (
		name === undefined ||
		prefix === undefined ||
		size === undefined ||
		categoryRaw === undefined ||
		link === undefined
	) {
		return undefined
	}
	const category = categoryRaw.length === 0 ? '0' : categoryRaw
	const combined = prefix.length > 0 ? `${prefix}/${name}` : name
	return Object.freeze({ name: combined, size, category, link })
}

/** Parses POSIX PAX extended header key-value payload records from UTF-8 bytes, or returns `undefined`. */
export function parsePAXHeaderRecords(
	payload: Uint8Array,
): ReadonlyMap<string, string> | undefined {
	if (!(payload instanceof Uint8Array)) return undefined
	const buf = Buffer.from(payload)
	const records = new Map<string, string>()
	for (
		let offset = 0;
		offset < buf.length;
		offset += Number.parseInt(buf.toString('utf8', offset, buf.indexOf(0x20, offset)), 10)
	) {
		const spaceIdx = buf.indexOf(0x20, offset)
		if (spaceIdx <= offset) return undefined
		const lenStr = buf.toString('utf8', offset, spaceIdx)
		if (!/^\d+$/u.test(lenStr)) return undefined
		const recordLen = Number.parseInt(lenStr, 10)
		const endIdx = offset + recordLen
		if (recordLen < spaceIdx - offset + 2 || endIdx > buf.length || buf[endIdx - 1] !== 0x0a) {
			return undefined
		}
		const kv = buf.toString('utf8', spaceIdx + 1, endIdx - 1)
		const eqIdx = kv.indexOf('=')
		if (eqIdx > 0) {
			records.set(kv.slice(0, eqIdx), kv.slice(eqIdx + 1))
		}
	}
	return records
}

/** Validates one decoded location spool entry into an immutable `ShardRowLocation`, or returns `undefined`. */
export function parseSpoolLocation(entry: unknown): ShardRowLocation | undefined {
	if (!isRecord(entry)) return undefined
	const record = entry['record']
	const shard = entry['shard']
	const line = entry['line']
	const offset = entry['offset']
	const length = entry['length']
	if (
		!isFoundryDigestString(record) ||
		!isString(shard) ||
		shard.length === 0 ||
		!isSafeInteger(line) ||
		line < 1 ||
		!isSafeInteger(offset) ||
		offset < 0 ||
		!isSafeInteger(length) ||
		length <= 0
	) {
		return undefined
	}
	return Object.freeze({ record, shard, line, offset, length })
}
