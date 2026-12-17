import type { DriveRemoteEntry, ShardRowLocation, TarEntryHeader } from './types.js'
import type {
	FoundryRevocation,
	FoundryTier,
	FoundryZone,
	LakeDensityClass,
	LakeLicenceProof,
	LakeModality,
	LakeShardRow,
	LakeSourceFormat,
	LakeStructure,
	LakeTokenBucket,
} from '@src/core'
import { isArray, isRecord, isSafeInteger, isString, parseJSON } from '@orkestrel/contract'
import {
	FoundryError,
	isFoundryDateString,
	isFoundryDigestString,
	isFoundryNonEmptyText,
	isFoundryRevocation,
	isFoundryTier,
	isFoundryZone,
	isLakeDensityClass,
	isLakeModality,
	isLakeSourceFormat,
	isLakeStructure,
	isLakeTokenBucket,
} from '@src/core'

import { TAR_BLOCK_BYTES } from './constants.js'
import { isLakeLicenceProof } from './validators.js'

/** Parses a stored value into a validated trust zone literal, throwing on unknown values. */
export function parseFoundryZoneValue(value: unknown): FoundryZone {
	if (isFoundryZone(value)) return value
	throw new FoundryError(`Invalid zone literal "${String(value)}".`, { code: 'CATALOG' })
}

/** Parses a stored value into a validated proof basis literal, throwing on unknown values. */
export function parseLakeLicenceProof(value: unknown): LakeLicenceProof {
	if (isLakeLicenceProof(value)) return value
	throw new FoundryError(`Invalid licence proof literal "${String(value)}".`, { code: 'CATALOG' })
}

/** Parses a stored value into a validated admission tier literal, throwing on unknown values. */
export function parseFoundryTierValue(value: unknown): FoundryTier {
	if (isFoundryTier(value)) return value
	throw new FoundryError(`Invalid quality tier literal "${String(value)}".`, { code: 'CATALOG' })
}

/** Parses a stored value into a validated tombstone revocation literal, throwing on unknown values. */
export function parseFoundryRevocationValue(value: unknown): FoundryRevocation {
	if (isFoundryRevocation(value)) return value
	throw new FoundryError(`Invalid revocation literal "${String(value)}".`, { code: 'CATALOG' })
}

/** Parses a stored value into a validated data origin literal, throwing on unknown values. */
export function parseFoundryOriginValue(value: unknown): 'human' | 'symbolic' {
	if (value === 'human' || value === 'symbolic') return value
	throw new FoundryError(`Invalid origin literal "${String(value)}".`, { code: 'CATALOG' })
}

/** Parses a stored value into a validated modality literal, throwing on unknown values. */
export function parseLakeModalityValue(value: unknown): LakeModality {
	if (isLakeModality(value)) return value
	throw new FoundryError(`Invalid modality literal "${String(value)}".`, { code: 'CATALOG' })
}

/** Parses a stored value into a validated layout structure literal, throwing on unknown values. */
export function parseLakeStructureValue(value: unknown): LakeStructure {
	if (isLakeStructure(value)) return value
	throw new FoundryError(`Invalid structure literal "${String(value)}".`, { code: 'CATALOG' })
}

/** Parses a stored value into a validated source format literal, throwing on unknown values. */
export function parseLakeSourceFormatValue(value: unknown): LakeSourceFormat {
	if (isLakeSourceFormat(value)) return value
	throw new FoundryError(`Invalid source format literal "${String(value)}".`, { code: 'CATALOG' })
}

/** Parses a stored value into a validated density class literal, throwing on unknown values. */
export function parseLakeDensityValue(value: unknown): LakeDensityClass {
	if (isLakeDensityClass(value)) return value
	throw new FoundryError(`Invalid density class literal "${String(value)}".`, { code: 'CATALOG' })
}

/** Parses a stored value into a validated token bucket literal, throwing on unknown values. */
export function parseLakeBucketValue(value: unknown): LakeTokenBucket {
	if (isLakeTokenBucket(value)) return value
	throw new FoundryError(`Invalid token bucket literal "${String(value)}".`, { code: 'CATALOG' })
}

/** Parses a stored value into a shard compression mode, throwing on unknown values. */
export function parseShardCompressionValue(value: unknown): 'zstd' | 'none' {
	if (value === 'zstd' || value === 'none') return value
	throw new FoundryError(`Invalid shard compression literal "${String(value)}".`, {
		code: 'CATALOG',
	})
}

/** Parses a stored value into a hygiene status literal, throwing on unknown values. */
export function parseHygieneStatusValue(value: unknown): 'clean' | 'flagged' | 'quarantined' {
	if (value === 'clean' || value === 'flagged' || value === 'quarantined') return value
	throw new FoundryError(`Invalid hygiene status literal "${String(value)}".`, { code: 'CATALOG' })
}

/** Parses a stored value into a token measurement mode literal, throwing on unknown values. */
export function parseTokenModeValue(value: unknown): 'exact' | 'estimated' {
	if (value === 'exact' || value === 'estimated') return value
	throw new FoundryError(`Invalid token mode literal "${String(value)}".`, { code: 'CATALOG' })
}

/** Parses and strictly validates one decoded JSON shard object into a frozen `LakeShardRow`. */
export function parseShardRowObject(value: object, shardPath: string): LakeShardRow {
	if (!isRecord(value)) {
		throw new FoundryError(`Malformed LakeShardRow object in "${shardPath}".`, {
			code: 'ARCHIVE',
			context: { path: shardPath },
		})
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
	if (
		!isFoundryDigestString(record) ||
		!isString(text) ||
		text.length === 0 ||
		!isFoundryNonEmptyText(source) ||
		!isFoundryNonEmptyText(key) ||
		!isFoundryNonEmptyText(domain) ||
		!isFoundryNonEmptyText(category) ||
		!isFoundryNonEmptyText(language) ||
		!isFoundryNonEmptyText(generator) ||
		!isFoundryDateString(date) ||
		!isFoundryNonEmptyText(licence) ||
		!isFoundryNonEmptyText(evidence) ||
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
		throw new FoundryError(`Invalid LakeShardRow payload in "${shardPath}".`, {
			code: 'ARCHIVE',
			context: { path: shardPath },
		})
	}
	return Object.freeze({
		record,
		text,
		source,
		key,
		domain,
		category,
		language,
		modality: parseLakeModalityValue(value['modality']),
		structure: parseLakeStructureValue(value['structure']),
		format: parseLakeSourceFormatValue(value['format']),
		origin: parseFoundryOriginValue(value['origin']),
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

/** Parses `gdrive` CLI JSON listing stdout into remote file entries, throwing on malformed payloads. */
export function parseGdriveEntryList(stdout: string): readonly DriveRemoteEntry[] {
	const trimmed = stdout.trim()
	if (trimmed.length === 0) {
		throw new FoundryError('Drive CLI returned empty listing output.', { code: 'PUBLISH' })
	}
	const parsed = parseJSON(trimmed)
	const rawList =
		parsed === null
			? []
			: isArray(parsed)
				? parsed
				: isRecord(parsed) && isArray(parsed['files'])
					? parsed['files']
					: undefined
	if (rawList === undefined) {
		throw new FoundryError('Drive CLI returned malformed listing JSON.', { code: 'PUBLISH' })
	}
	const out: DriveRemoteEntry[] = []
	for (const entry of rawList) {
		if (!isRecord(entry)) {
			throw new FoundryError('Drive CLI returned non-object listing item.', { code: 'PUBLISH' })
		}
		if (
			entry['mimeType'] === 'application/vnd.google-apps.folder' ||
			entry['type'] === 'folder' ||
			entry['dir'] === true
		) {
			continue
		}
		const id = entry['id']
		const name = entry['name']
		const rawSize = entry['bytes'] ?? entry['size']
		if (rawSize === undefined || rawSize === null) {
			throw new FoundryError('Drive CLI listing item missing required byte size.', {
				code: 'PUBLISH',
			})
		}
		const parsedBytes =
			isString(rawSize) && /^\d+$/u.test(rawSize) ? Number.parseInt(rawSize, 10) : rawSize
		if (
			!isFoundryNonEmptyText(id) ||
			!isFoundryNonEmptyText(name) ||
			!isSafeInteger(parsedBytes) ||
			parsedBytes < 0
		) {
			throw new FoundryError('Drive CLI listing item missing id, name, or size.', {
				code: 'PUBLISH',
			})
		}
		out.push(Object.freeze({ id, name, bytes: parsedBytes }))
	}
	return out
}

/** Parses a NUL-terminated UTF-8 string slice from a fixed-size tar header block. */
export function parseTarStringField(header: Buffer, start: number, length: number): string {
	const slice = header.subarray(start, start + length)
	const zeroIdx = slice.indexOf(0)
	return (zeroIdx >= 0 ? slice.subarray(0, zeroIdx) : slice).toString('utf8')
}

/** Parses an octal or GNU base-256 integer field from a 512-byte tar header block. */
export function parseTarOctalField(header: Buffer, start: number, length: number): number {
	const firstByte = header[start] ?? 0
	if ((firstByte & 0x80) !== 0) {
		let total = 0
		for (let index = 1; index < length; index += 1) {
			total = total * 256 + (header[start + index] ?? 0)
		}
		if (!Number.isSafeInteger(total) || total < 0) {
			throw new FoundryError('Invalid base-256 tar header size.', { code: 'ARCHIVE' })
		}
		return total
	}
	const raw = parseTarStringField(header, start, length).trim()
	if (raw.length === 0) return 0
	if (!/^[0-7]+$/u.test(raw)) {
		throw new FoundryError(`Invalid octal tar header field "${raw}".`, { code: 'ARCHIVE' })
	}
	const parsed = Number.parseInt(raw, 8)
	if (!Number.isSafeInteger(parsed) || parsed < 0) {
		throw new FoundryError('Tar octal value exceeded safe integer range.', { code: 'ARCHIVE' })
	}
	return parsed
}

/** Parses and validates the checksum and metadata fields of a 512-byte tar header block. */
export function parseTarHeaderBlock(header: Buffer): TarEntryHeader {
	if (header.length !== TAR_BLOCK_BYTES) {
		throw new FoundryError('Truncated tar header block.', { code: 'ARCHIVE' })
	}
	const expectedChecksum = parseTarOctalField(header, 148, 8)
	let unsigned = 0
	let signed = 0
	for (let index = 0; index < TAR_BLOCK_BYTES; index += 1) {
		const rawByte = index >= 148 && index < 156 ? 0x20 : (header[index] ?? 0)
		unsigned += rawByte
		signed += rawByte > 127 ? rawByte - 256 : rawByte
	}
	if (expectedChecksum !== unsigned && expectedChecksum !== signed) {
		throw new FoundryError('Tar header checksum verification failed.', { code: 'ARCHIVE' })
	}
	const name = parseTarStringField(header, 0, 100)
	const prefix = parseTarStringField(header, 345, 155)
	const size = parseTarOctalField(header, 124, 12)
	const typeFlagRaw = parseTarStringField(header, 156, 1)
	const typeFlag = typeFlagRaw.length === 0 ? '0' : typeFlagRaw
	const linkName = parseTarStringField(header, 157, 100)
	const combined = prefix.length > 0 ? `${prefix}/${name}` : name
	return Object.freeze({ name: combined, size, typeFlag, linkName })
}

/** Parses POSIX PAX extended header key-value payload records from UTF-8 bytes. */
export function parsePAXHeaderRecords(payload: Uint8Array): ReadonlyMap<string, string> {
	const buf = Buffer.from(payload)
	const records = new Map<string, string>()
	for (
		let offset = 0;
		offset < buf.length;
		offset += Number.parseInt(buf.toString('utf8', offset, buf.indexOf(0x20, offset)), 10)
	) {
		const spaceIdx = buf.indexOf(0x20, offset)
		if (spaceIdx <= offset) {
			throw new FoundryError('Malformed PAX header record length separator.', { code: 'ARCHIVE' })
		}
		const lenStr = buf.toString('utf8', offset, spaceIdx)
		if (!/^\d+$/u.test(lenStr)) {
			throw new FoundryError(`Invalid PAX record length "${lenStr}".`, { code: 'ARCHIVE' })
		}
		const recordLen = Number.parseInt(lenStr, 10)
		const endIdx = offset + recordLen
		if (recordLen < spaceIdx - offset + 2 || endIdx > buf.length || buf[endIdx - 1] !== 0x0a) {
			throw new FoundryError('Malformed PAX header record byte length.', { code: 'ARCHIVE' })
		}
		const kv = buf.toString('utf8', spaceIdx + 1, endIdx - 1)
		const eqIdx = kv.indexOf('=')
		if (eqIdx > 0) {
			records.set(kv.slice(0, eqIdx), kv.slice(eqIdx + 1))
		}
	}
	return records
}

/** Validates one decoded location spool object into an immutable `ShardRowLocation`. */
export function parseSpoolLocation(entry: Readonly<Record<string, unknown>>): ShardRowLocation {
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
		throw new FoundryError(`Invalid location spool entry "${String(record)}".`, { code: 'ARCHIVE' })
	}
	return Object.freeze({ record, shard, line, offset, length })
}
