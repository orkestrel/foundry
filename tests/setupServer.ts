import type { GGUFValue } from '@orkestrel/infer'
import type { TLACase } from '@orkestrel/test'
import type {
	FoundryZone,
	LakeDocument,
	LakeLicenceProof,
	LakeShard,
	LakeShardRow,
	LakeSource,
} from '@src/core'
import type { SQLiteValue } from '@orkestrel/sqlite'
import { isArray, isRecord } from '@orkestrel/contract'
import type {
	DriveClientInterface,
	DriveRemoteEntry,
	ExternalCommandFunction,
	FoundryMetricHandler,
	FoundryMetricName,
	FoundryReading,
	LakeCleanPrior,
	LakeRawInput,
	SealGuardInterface,
} from '@src/server'
import { buildGGUF } from '@orkestrel/infer'
import { createSQLiteDatabase } from '@orkestrel/sqlite'
import { computeCanonicalDigest, FoundryError } from '@src/core'
import { computeFileDigestSync, readProcessorTime } from '@src/server'
import { createHash } from 'node:crypto'
import { readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { crc32, deflateRawSync, gzipSync } from 'node:zlib'

/** Queries SQLite `EXPLAIN QUERY PLAN` lines for index coverage verification. */
export function explainSQLiteQueryPlan(
	dbPath: string,
	sql: string,
	params: readonly SQLiteValue[] = [],
): readonly string[] {
	const db = createSQLiteDatabase({ path: dbPath, readonly: true })
	db.connect()
	try {
		return db
			.prepare(`EXPLAIN QUERY PLAN ${sql}`)
			.all(params)
			.map((row) => String(row['detail'] ?? ''))
	} finally {
		db.close()
	}
}

/** Builds a valid sovereign `LakeSource` fixture supplying attribution when required. */
export async function buildLakeSourceFixture(
	licence = 'MIT',
	evidence = 'Repository root LICENSE file',
	overrides?: {
		readonly attribution?: string | undefined
		readonly verified?: boolean
		readonly digest?: string
		readonly locator?: string
		readonly name?: string
	},
): Promise<LakeSource> {
	const digest = overrides?.digest ?? 'a'.repeat(64)
	const name = overrides?.name ?? `source-${licence}`
	const locator = overrides?.locator ?? 'local://test'
	const id = await computeCanonicalDigest({
		name,
		locator,
		digest,
	})
	const needsAttribution =
		licence !== 'CC0-1.0' && licence !== 'Unlicense' && licence !== 'LicenseRef-US-Gov-PD'
	const hasAttrOverride = overrides !== undefined && 'attribution' in overrides
	const attribution = hasAttrOverride
		? overrides.attribution
		: needsAttribution
			? 'Orkestrel Corpus Contributors'
			: undefined
	return Object.freeze({
		id,
		name,
		locator,
		digest,
		date: '2026-12-16',
		publisher: 'Orkestrel',
		licence,
		evidence,
		...(attribution === undefined ? {} : { attribution }),
		verified: overrides?.verified ?? true,
	})
}

/** Builds a valid `LakeShard` fixture for isolated zone catalog tests. */
export function buildLakeShardFixture(zone: FoundryZone = 'sovereign'): LakeShard {
	return Object.freeze({
		id: `${zone}-00000`,
		release: 'v1',
		zone,
		path: `shards/${zone}-00000.jsonl.zst`,
		compression: 'zstd',
		rows: 1,
		bytes: Object.freeze({ raw: 120, compressed: 64 }),
		digest: Object.freeze({ raw: 'b'.repeat(64), compressed: 'c'.repeat(64) }),
		created: '2026-12-16T00:00:00.000Z',
	})
}

/** Builds a valid `LakeDocument` fixture supplying non-empty attribution defaults cleanly. */
export async function buildLakeDocumentFixture(
	sourceId: string,
	shardId: string,
	overrides?: {
		readonly key?: string
		readonly licence?: string
		readonly evidence?: string
		readonly proof?: LakeLicenceProof
		readonly attribution?: string
		readonly zone?: FoundryZone
		readonly eligible?: boolean
		readonly hygieneTotal?: number
		readonly hygieneStatus?: 'clean' | 'flagged' | 'quarantined'
		readonly sealVerified?: boolean
		readonly sealDigest?: string
		readonly content?: string
		readonly tokens?: number
		readonly tables?: number
	},
): Promise<LakeDocument> {
	const zone = overrides?.zone ?? 'sovereign'
	const licence = overrides?.licence ?? 'MIT'
	const key = overrides?.key ?? 'row-1'
	const eligible = overrides?.eligible ?? zone === 'sovereign'
	const content = overrides?.content ?? 'd'.repeat(64)
	const needsAttribution =
		licence !== 'CC0-1.0' && licence !== 'Unlicense' && licence !== 'LicenseRef-US-Gov-PD'
	const attribution =
		overrides?.attribution ?? (needsAttribution ? 'Orkestrel Corpus Contributors' : undefined)
	const id = await computeCanonicalDigest({ sourceId, key, licence, zone, eligible })
	return Object.freeze({
		id,
		source: sourceId,
		key,
		cluster: id.slice(0, 16),
		licence,
		evidence: overrides?.evidence ?? 'Repository LICENSE',
		proof: overrides?.proof ?? 'repository_file',
		...(attribution === undefined ? {} : { attribution }),
		zone,
		eligible,
		tier: 'verified',
		revoked: false,
		seal: Object.freeze({
			verified: overrides?.sealVerified ?? true,
			digest: overrides?.sealDigest ?? 'e'.repeat(64),
			date: '2026-12-16T00:00:00.000Z',
		}),
		taxonomy: Object.freeze({
			category: 'code',
			domain: 'typescript',
			subdomain: 'core',
			language: 'typescript',
			modality: 'code',
			structure: 'source',
			format: 'code',
			origin: 'human',
			generator: 'foundry-pipeline',
		}),
		hygiene: Object.freeze({
			status: overrides?.hygieneStatus ?? 'clean',
			total: overrides?.hygieneTotal ?? 0,
			score: 1,
		}),
		pii: Object.freeze({ scrubbed: true, replacements: 0 }),
		metrics: Object.freeze({
			declarations: 2,
			tables: overrides?.tables ?? 0,
			grouped: 0,
			unreadable: 0,
			foreign: 0,
		}),
		signals: Object.freeze({
			numeric: false,
			threshold: false,
			worked: false,
			density: 'prose-clean',
		}),
		digests: Object.freeze({
			content,
			parent: content,
			signature: '',
		}),
		location: Object.freeze({
			shard: shardId,
			line: 1,
			offset: 0,
			length: 120,
			characters: 96,
		}),
		chunk: Object.freeze({ index: 0, count: 1 }),
		tokens: Object.freeze({ count: overrides?.tokens ?? 24, mode: 'estimated', bucket: 'xs' }),
		sample: 123456,
	})
}

/** Builds a valid `LakeShardRow` fixture for streaming shard round-trip tests. */
export function buildLakeShardRowFixture(
	recordId: string,
	text: string,
	overrides?: {
		readonly licence?: string
		readonly digest?: string
		readonly content?: string
		readonly seal?: string
		readonly tokens?: number
		readonly attribution?: string
	},
): LakeShardRow {
	const licence = overrides?.licence ?? 'CC0-1.0'
	return Object.freeze({
		record: recordId,
		text,
		source: 'test-source',
		key: 'row-1',
		domain: 'finance',
		category: 'table',
		language: 'en',
		modality: 'tabular',
		structure: 'table',
		format: 'csv',
		origin: 'human',
		generator: 'foundry',
		date: '2026-12-16',
		licence,
		evidence: 'Public domain release',
		...(overrides?.attribution === undefined ? {} : { attribution: overrides.attribution }),
		digest: overrides?.digest ?? 'a'.repeat(64),
		content: overrides?.content ?? 'b'.repeat(64),
		parent: 'b'.repeat(64),
		chunk: Object.freeze({ index: 0, count: 1 }),
		seal: overrides?.seal ?? 'e'.repeat(64),
		characters: text.length,
		tokens: overrides?.tokens ?? Math.max(1, Math.ceil(text.length / 4)),
	})
}

/** Builds a clean sovereign `LakeRawInput` fixture with valid proof, verification, and attribution. */
export function buildRawLakeInputFixture(overrides?: {
	readonly key?: string
	readonly sourceName?: string
	readonly locator?: string
	readonly payload?: string | Uint8Array
	readonly format?: LakeRawInput['format']
	readonly encoding?: LakeRawInput['encoding']
	readonly canonical?: boolean
	readonly identifier?: string
	readonly evidence?: string
	readonly proof?: LakeLicenceProof | undefined
	readonly attribution?: string | undefined
	readonly verified?: boolean
}): LakeRawInput {
	const identifier = overrides?.identifier ?? 'MIT'
	const needsAttr =
		identifier !== 'CC0-1.0' && identifier !== 'Unlicense' && identifier !== 'LicenseRef-US-Gov-PD'
	const hasAttrOverride = overrides !== undefined && 'attribution' in overrides
	const attribution = hasAttrOverride
		? overrides.attribution
		: needsAttr
			? 'Orkestrel Corpus Contributors'
			: undefined
	const hasProofOverride = overrides !== undefined && 'proof' in overrides
	const proof = hasProofOverride ? overrides.proof : 'repository_file'
	return Object.freeze({
		key: overrides?.key ?? 'doc-1',
		source: Object.freeze({
			name: overrides?.sourceName ?? 'unit-source',
			locator: overrides?.locator ?? 'https://example.org/corpus',
			publisher: 'Orkestrel',
			date: '2026-12-16',
		}),
		...(overrides?.format === undefined ? {} : { format: overrides.format }),
		...(overrides?.encoding === undefined ? {} : { encoding: overrides.encoding }),
		...(overrides?.canonical === undefined ? {} : { canonical: overrides.canonical }),
		domain: 'finance',
		language: 'en',
		origin: 'human',
		generator: 'foundry-pipeline',
		payload:
			overrides?.payload ??
			'Revenue rose 12 percent in quarter four under audited reporting rules.',
		licence: Object.freeze({
			identifier,
			evidence: overrides?.evidence ?? 'Repository root LICENSE',
			...(proof === undefined ? {} : { proof }),
			...(attribution === undefined ? {} : { attribution }),
			verified: overrides?.verified ?? true,
		}),
	})
}

/** Builds a well-formed `LakeCleanPrior` for one human `text` input with the `prose` hint, whose hygiene score and every signal differ from any value the evaluators compute, so a carried value shows. */
export function buildLakeCleanPriorFixture(text: string): Required<LakeCleanPrior> {
	return Object.freeze({
		content: createHash('sha256').update(text, 'utf8').digest('hex'),
		format: 'text',
		origin: 'human',
		structure: 'prose',
		hygiene: Object.freeze({ status: 'clean', total: 0, score: 0.123 }),
		signals: Object.freeze({
			modality: 'symbolic',
			metrics: Object.freeze({
				declarations: 900_001,
				tables: 900_002,
				grouped: 900_003,
				unreadable: 900_004,
				foreign: 900_005,
				coverage: 0.123,
			}),
			signals: Object.freeze({
				numeric: true,
				threshold: true,
				worked: true,
				density: 'worked-math',
			}),
			signature: 'f'.repeat(64),
		}),
	})
}

/** Builds a deterministic 64-word `Uint32Array` MinHash signature for parity and scaling tests. */
export function makeDeterministicSignature(index: number): Uint32Array {
	const sig = new Uint32Array(64)
	let state = Math.imul(index + 1, 0x9e3779b1) >>> 0
	for (let slot = 0; slot < 64; slot += 1) {
		state ^= state << 13
		state ^= state >>> 17
		state ^= state << 5
		sig[slot] = state >>> 0
	}
	return sig
}

/** Writes a standards-compliant ZIP archive with IEEE CRC-32 and optional ZIP64 extended headers. */
export function writeSyntheticZip(
	filePath: string,
	entries: ReadonlyArray<readonly [string, string]>,
	options?: {
		readonly method?: 0 | 8
		readonly corruptCrc?: boolean
		readonly zip64?: boolean
		readonly encrypted?: boolean
		readonly commentWithFakeEocd?: boolean
		readonly headerOverride?: {
			readonly rawBytes?: number
			readonly compressedBytes?: number
		}
	},
): void {
	const method = options?.method ?? 8
	const flags = options?.encrypted === true ? 0x0001 : 0x0000
	const locals: Buffer[] = []
	const centrals: Buffer[] = []
	let offset = 0

	for (let idx = 0; idx < entries.length; idx += 1) {
		const item = entries[idx]
		if (item === undefined) continue
		const [name, content] = item
		const nameBuf = Buffer.from(name, 'utf8')
		const rawBuf = Buffer.from(content, 'utf8')
		const compBuf = method === 0 ? rawBuf : deflateRawSync(rawBuf)
		const realCrc = crc32(rawBuf) >>> 0
		const crcVal = options?.corruptCrc === true ? (realCrc ^ 0xdeadbeef) >>> 0 : realCrc
		const declaredRaw = options?.headerOverride?.rawBytes ?? rawBuf.length
		const declaredComp = options?.headerOverride?.compressedBytes ?? compBuf.length

		const localHdr = Buffer.alloc(30 + nameBuf.length)
		localHdr.writeUInt32LE(0x04034b50, 0)
		localHdr.writeUInt16LE(options?.zip64 === true ? 45 : 20, 4)
		localHdr.writeUInt16LE(flags, 6)
		localHdr.writeUInt16LE(method, 8)
		localHdr.writeUInt32LE(crcVal, 14)
		localHdr.writeUInt32LE(options?.zip64 === true ? 0xffff_ffff : declaredComp, 18)
		localHdr.writeUInt32LE(options?.zip64 === true ? 0xffff_ffff : declaredRaw, 22)
		localHdr.writeUInt16LE(nameBuf.length, 26)
		nameBuf.copy(localHdr, 30)

		const zip64Extra = Buffer.alloc(28)
		if (options?.zip64 === true) {
			zip64Extra.writeUInt16LE(0x0001, 0)
			zip64Extra.writeUInt16LE(24, 2)
			zip64Extra.writeBigUInt64LE(BigInt(declaredRaw), 4)
			zip64Extra.writeBigUInt64LE(BigInt(declaredComp), 12)
			zip64Extra.writeBigUInt64LE(BigInt(offset), 20)
		}

		const extraLen = options?.zip64 === true ? zip64Extra.length : 0
		const central = Buffer.alloc(46 + nameBuf.length + extraLen)
		central.writeUInt32LE(0x02014b50, 0)
		central.writeUInt16LE(options?.zip64 === true ? 45 : 20, 4)
		central.writeUInt16LE(options?.zip64 === true ? 45 : 20, 6)
		central.writeUInt16LE(flags, 8)
		central.writeUInt16LE(method, 10)
		central.writeUInt32LE(crcVal, 16)
		central.writeUInt32LE(options?.zip64 === true ? 0xffff_ffff : declaredComp, 20)
		central.writeUInt32LE(options?.zip64 === true ? 0xffff_ffff : declaredRaw, 24)
		central.writeUInt16LE(nameBuf.length, 28)
		central.writeUInt16LE(extraLen, 30)
		central.writeUInt32LE(options?.zip64 === true ? 0xffff_ffff : offset, 42)
		nameBuf.copy(central, 46)
		if (options?.zip64 === true) {
			zip64Extra.copy(central, 46 + nameBuf.length)
		}

		locals.push(localHdr, compBuf)
		centrals.push(central)
		offset += localHdr.length + compBuf.length
	}

	const cdBuf = Buffer.concat(centrals)
	if (options?.zip64 === true) {
		const zip64EocdOffset = offset + cdBuf.length
		const zip64Eocd = Buffer.alloc(56)
		zip64Eocd.writeUInt32LE(0x06064b50, 0)
		zip64Eocd.writeBigUInt64LE(44n, 4)
		zip64Eocd.writeUInt16LE(45, 12)
		zip64Eocd.writeUInt16LE(45, 14)
		zip64Eocd.writeBigUInt64LE(BigInt(entries.length), 24)
		zip64Eocd.writeBigUInt64LE(BigInt(entries.length), 32)
		zip64Eocd.writeBigUInt64LE(BigInt(cdBuf.length), 40)
		zip64Eocd.writeBigUInt64LE(BigInt(offset), 48)

		const zip64Loc = Buffer.alloc(20)
		zip64Loc.writeUInt32LE(0x07064b50, 0)
		zip64Loc.writeBigUInt64LE(BigInt(zip64EocdOffset), 8)
		zip64Loc.writeUInt32LE(1, 16)

		const eocd = Buffer.alloc(22)
		eocd.writeUInt32LE(0x06054b50, 0)
		eocd.writeUInt16LE(0xffff, 8)
		eocd.writeUInt16LE(0xffff, 10)
		eocd.writeUInt32LE(0xffff_ffff, 12)
		eocd.writeUInt32LE(0xffff_ffff, 16)
		writeFileSync(filePath, Buffer.concat([...locals, cdBuf, zip64Eocd, zip64Loc, eocd]))
		return
	}

	const fakeComment = Buffer.alloc(30, 0)
	fakeComment.writeUInt32LE(0x06054b50, 4)
	const commentBuf = options?.commentWithFakeEocd === true ? fakeComment : Buffer.alloc(0)
	const eocd = Buffer.alloc(22 + commentBuf.length)
	eocd.writeUInt32LE(0x06054b50, 0)
	eocd.writeUInt16LE(entries.length, 8)
	eocd.writeUInt16LE(entries.length, 10)
	eocd.writeUInt32LE(cdBuf.length, 12)
	eocd.writeUInt32LE(offset, 16)
	eocd.writeUInt16LE(commentBuf.length, 20)
	if (commentBuf.length > 0) {
		commentBuf.copy(eocd, 22)
	}
	writeFileSync(filePath, Buffer.concat([...locals, cdBuf, eocd]))
}

/** Writes a checksum-verified gzipped POSIX/USTAR tar archive with optional PAX or GNU longname support. */
export function writeSyntheticTarGz(
	filePath: string,
	entries: ReadonlyArray<readonly [string, string]>,
	options?: {
		readonly mode?: 'ustar' | 'pax' | 'gnu-longname'
		readonly corruptChecksum?: boolean
	},
): void {
	const mode = options?.mode ?? 'ustar'
	const parts: Buffer[] = []
	for (const [name, content] of entries) {
		const payload = Buffer.from(content, 'utf8')
		if (mode === 'pax') {
			const paxRecordCore = `path=${name}\n`
			const approxLen = Buffer.byteLength(paxRecordCore, 'utf8') + 3
			const digitsLen = String(approxLen).length
			const fullLen = Buffer.byteLength(`${String(approxLen)} ${paxRecordCore}`, 'utf8')
			const lineLen =
				String(fullLen).length === digitsLen
					? fullLen
					: Buffer.byteLength(`${String(fullLen)} ${paxRecordCore}`, 'utf8')
			const paxBuf = Buffer.from(`${String(lineLen)} ${paxRecordCore}`, 'utf8')
			parts.push(buildTarFrame('./PaxHeaders/entry', paxBuf, 'x', false))
			const paxPad = Math.ceil(paxBuf.length / 512) * 512
			const paxPayloadBlock = Buffer.alloc(paxPad, 0)
			paxBuf.copy(paxPayloadBlock, 0)
			parts.push(paxPayloadBlock)
		} else if (mode === 'gnu-longname') {
			const longBuf = Buffer.from(`${name}\0`, 'utf8')
			parts.push(buildTarFrame('././@LongLink', longBuf, 'L', false))
			const longPad = Math.ceil(longBuf.length / 512) * 512
			const longBlock = Buffer.alloc(longPad, 0)
			longBuf.copy(longBlock, 0)
			parts.push(longBlock)
		}

		const headerName = mode === 'ustar' ? name : 'short-fallback.txt'
		parts.push(buildTarFrame(headerName, payload, '0', options?.corruptChecksum === true))
		const padLen = Math.ceil(payload.length / 512) * 512
		if (padLen > 0) {
			const block = Buffer.alloc(padLen, 0)
			payload.copy(block, 0)
			parts.push(block)
		}
	}
	parts.push(Buffer.alloc(1024, 0))
	writeFileSync(filePath, gzipSync(Buffer.concat(parts)))
}

/** Builds one 512-byte POSIX/USTAR tar header block with computed or corrupted checksum. */
export function buildTarFrame(
	name: string,
	payload: Buffer,
	typeFlag: string,
	corruptChecksum: boolean,
): Buffer {
	const header = Buffer.alloc(512, 0)
	Buffer.from(name.slice(0, 100), 'utf8').copy(header, 0)
	Buffer.from('0000644\0', 'utf8').copy(header, 100)
	Buffer.from('0000000\0', 'utf8').copy(header, 108)
	Buffer.from('0000000\0', 'utf8').copy(header, 116)
	Buffer.from(`${payload.length.toString(8).padStart(11, '0')}\0`, 'utf8').copy(header, 124)
	Buffer.from('00000000000\0', 'utf8').copy(header, 136)
	header.fill(0x20, 148, 156)
	header[156] = typeFlag.charCodeAt(0)
	Buffer.from('ustar\0', 'utf8').copy(header, 257)
	Buffer.from('00', 'utf8').copy(header, 263)

	let checksumTotal = 0
	for (let idx = 0; idx < 512; idx += 1) {
		checksumTotal += header[idx] ?? 0
	}
	const checksum = corruptChecksum ? checksumTotal ^ 0x55 : checksumTotal
	Buffer.from(`${checksum.toString(8).padStart(6, '0')}\0 `, 'utf8').copy(header, 148)
	return header
}

/** Creates an isolated, mock-free in-memory `DriveClientInterface` recording uploads and folder states. */
export function createStubDriveClient(options?: {
	readonly preseeded?: Readonly<Record<string, readonly DriveRemoteEntry[]>>
	readonly preseededContent?: Readonly<Record<string, string>>
	readonly preseededBytes?: Readonly<Record<string, Uint8Array>>
	readonly corruptDigestName?: string
}): DriveClientInterface & {
	readonly folders: ReadonlyMap<string, string>
	readonly uploads: ReadonlyArray<{
		readonly folderId: string
		readonly name: string
		readonly localPath: string
		readonly bytes: number
	}>
	readonly reads: ReadonlyArray<{ readonly id: string; readonly bytes?: number }>
	readonly digests: ReadonlyArray<{ readonly id: string; readonly bytes?: number }>
} {
	const folderIds = new Map<string, string>()
	const filesByFolder = new Map<string, DriveRemoteEntry[]>()
	const fileNames = new Map<string, string>()
	const rawBytesByFileId = new Map<string, Buffer>(
		Object.entries(options?.preseededContent ?? {}).map(([id, text]) => [
			id,
			Buffer.from(text, 'utf8'),
		]),
	)
	if (options?.preseededBytes !== undefined) {
		for (const [id, rawBytes] of Object.entries(options.preseededBytes)) {
			rawBytesByFileId.set(id, Buffer.from(rawBytes))
		}
	}
	const uploadLog: Array<{
		readonly folderId: string
		readonly name: string
		readonly localPath: string
		readonly bytes: number
	}> = []
	const readLog: Array<{ readonly id: string; readonly bytes?: number }> = []
	const digestLog: Array<{ readonly id: string; readonly bytes?: number }> = []

	if (options?.preseeded !== undefined) {
		for (const [folderPath, entries] of Object.entries(options.preseeded)) {
			const normalized = folderPath.replace(/^\/+|\/+$/gu, '')
			const fId = `folder-${String(folderIds.size + 1)}`
			folderIds.set(normalized, fId)
			filesByFolder.set(fId, [...entries])
		}
	}

	return {
		get folders(): ReadonlyMap<string, string> {
			return folderIds
		},
		get uploads() {
			return uploadLog
		},
		get reads() {
			return readLog
		},
		get digests() {
			return digestLog
		},
		async mkdir(path: string): Promise<string> {
			const normalized = path.replace(/^\/+|\/+$/gu, '')
			const existing = folderIds.get(normalized)
			if (existing !== undefined) return existing
			const createdId = `folder-${String(folderIds.size + 1)}`
			folderIds.set(normalized, createdId)
			filesByFolder.set(createdId, [])
			return createdId
		},
		async upload(localPath: string, folderId: string, name: string): Promise<DriveRemoteEntry> {
			const raw = readFileSync(localPath)
			const bytes = raw.length
			const fileId = `file-${String(fileNames.size + 1)}`
			const entry: DriveRemoteEntry = Object.freeze({ id: fileId, name, bytes })
			rawBytesByFileId.set(fileId, raw)
			fileNames.set(fileId, name)
			const list = filesByFolder.get(folderId) ?? []
			list.push(entry)
			filesByFolder.set(folderId, list)
			uploadLog.push(Object.freeze({ folderId, name, localPath, bytes }))
			return entry
		},
		async list(folderId: string): Promise<readonly DriveRemoteEntry[]> {
			return Object.freeze([...(filesByFolder.get(folderId) ?? [])])
		},
		async read(fileId: string, bytes?: number): Promise<string> {
			readLog.push(
				bytes === undefined ? Object.freeze({ id: fileId }) : Object.freeze({ id: fileId, bytes }),
			)
			const raw = rawBytesByFileId.get(fileId)
			if (raw === undefined) {
				throw new Error(`Missing stub Drive file content for "${fileId}".`)
			}
			return raw.toString('utf8')
		},
		async digest(fileId: string, bytes?: number): Promise<string> {
			digestLog.push(
				bytes === undefined ? Object.freeze({ id: fileId }) : Object.freeze({ id: fileId, bytes }),
			)
			const raw = rawBytesByFileId.get(fileId)
			if (raw === undefined) {
				throw new Error(`Missing stub Drive file content for "${fileId}".`)
			}
			if (
				options?.corruptDigestName !== undefined &&
				fileNames.get(fileId) === options.corruptDigestName
			) {
				return '0'.repeat(64)
			}
			return createHash('sha256').update(raw).digest('hex')
		},
	}
}

/** Creates an isolated, mock-free external CLI runner tracking `gdrive` command invocations. */
export function createStubGDriveRunner(options?: {
	readonly malformedList?: boolean
	readonly omitUploadSize?: boolean
}): {
	readonly runner: ExternalCommandFunction
	readonly invocations: ReadonlyArray<{
		readonly command: string
		readonly args: readonly string[]
	}>
} {
	const invocations: Array<{ readonly command: string; readonly args: readonly string[] }> = []
	const foldersByParent = new Map<string, Array<{ readonly id: string; readonly name: string }>>()
	const filesByFolder = new Map<
		string,
		Array<{ readonly id: string; readonly name: string; readonly size: number }>
	>()
	const fileContentById = new Map<string, Buffer>()

	return {
		invocations,
		async runner(command, args) {
			invocations.push(Object.freeze({ command, args }))
			const area = args[0]
			const op = args[1]

			if (area === 'readonly' && op === 'ls') {
				if (options?.malformedList === true) {
					return { stdout: '{not valid json', stderr: '' }
				}
				const candidate = args[2]
				const targetId = candidate !== undefined && !candidate.startsWith('--') ? candidate : 'root'
				const subFolders = (foldersByParent.get(targetId) ?? []).map((f) => ({
					id: f.id,
					name: f.name,
					mimeType: 'application/vnd.google-apps.folder',
				}))
				const subFiles = (filesByFolder.get(targetId) ?? []).map((f) => ({
					id: f.id,
					name: f.name,
					size: String(f.size),
				}))
				return { stdout: JSON.stringify([...subFolders, ...subFiles]), stderr: '' }
			}

			if (area === 'readonly' && op === 'download') {
				const fileId = args[2] ?? ''
				const outFlagIdx = args.indexOf('--out')
				const outPath = outFlagIdx >= 0 ? (args[outFlagIdx + 1] ?? '') : ''
				const content = fileContentById.get(fileId)
				if (content === undefined || outPath.length === 0) {
					throw new Error(`Unknown file id "${fileId}" in gdrive download.`)
				}
				writeFileSync(outPath, content)
				return { stdout: JSON.stringify({ id: fileId, out: outPath }), stderr: '' }
			}

			if (area === 'mutate' && op === 'mkdir') {
				const name = args[2] ?? 'folder'
				const parentFlagIdx = args.indexOf('--parent')
				const parentId = parentFlagIdx >= 0 ? (args[parentFlagIdx + 1] ?? 'root') : 'root'
				const folderTotal = [...foldersByParent.values()].reduce(
					(sum, entries) => sum + entries.length,
					0,
				)
				const id = `dir-${String(folderTotal + 1)}`
				const existing = foldersByParent.get(parentId) ?? []
				existing.push({ id, name })
				foldersByParent.set(parentId, existing)
				return { stdout: JSON.stringify({ id }), stderr: '' }
			}

			if (area === 'mutate' && op === 'upload') {
				if (args.includes('--name')) {
					throw new Error('unknown flag: --name')
				}
				const localPath = args[2] ?? ''
				const parentFlagIdx = args.indexOf('--parent')
				const parentId = parentFlagIdx >= 0 ? (args[parentFlagIdx + 1] ?? 'root') : 'root'
				const uploadedName = basename(localPath)
				const raw = readFileSync(localPath)
				const size = raw.length
				const id = `file-${String(fileContentById.size + 1)}`
				fileContentById.set(id, raw)
				const list = filesByFolder.get(parentId) ?? []
				list.push({ id, name: uploadedName, size })
				filesByFolder.set(parentId, list)
				return {
					stdout: JSON.stringify(
						options?.omitUploadSize === true
							? { id, name: uploadedName }
							: { id, name: uploadedName, size: String(size) },
					),
					stderr: '',
				}
			}

			if (area === 'mutate' && op === 'rename') {
				const fileId = args[2] ?? ''
				const nextName = args[3] ?? ''
				for (const list of filesByFolder.values()) {
					const idx = list.findIndex((item) => item.id === fileId)
					if (idx >= 0) {
						const existing = list[idx]
						if (existing !== undefined) {
							list[idx] = { ...existing, name: nextName }
						}
						return { stdout: JSON.stringify({ id: fileId, name: nextName }), stderr: '' }
					}
				}
				throw new Error(`Unknown file id "${fileId}" in gdrive rename.`)
			}

			return { stdout: '[]', stderr: '' }
		},
	}
}

/** Verifies symlink containment when OS permissions permit symlink creation in scratch workspaces. */
export function verifySymlinkContainmentIfSupported(
	baseDir: string,
	outsideTarget: string,
	checkContained: (base: string, rel: string) => string,
): 'unsupported' | 'blocked' | 'escaped' {
	const linkPath = join(baseDir, 'escape-symlink.txt')
	try {
		symlinkSync(outsideTarget, linkPath)
	} catch {
		return 'unsupported'
	}
	try {
		checkContained(baseDir, 'escape-symlink.txt')
		return 'escaped'
	} catch {
		return 'blocked'
	}
}

/** Recomputes `manifest.json` and `SHA256SUMS` after deliberate on-disk fixture modifications. */
export function resignReleaseFixtures(releaseDir: string): void {
	const manifestPath = join(releaseDir, 'manifest.json')
	const parsedManifest: unknown = JSON.parse(readFileSync(manifestPath, 'utf8'))
	if (
		!isRecord(parsedManifest) ||
		!isRecord(parsedManifest['catalog']) ||
		!isRecord(parsedManifest['totals']) ||
		!isArray(parsedManifest['shards'])
	) {
		throw new Error('Invalid manifest fixture in resignReleaseFixtures.')
	}
	const catalogRel = String(parsedManifest['catalog']['path'])
	const catalogDigest = computeFileDigestSync(join(releaseDir, catalogRel))
	const attrRel = String(parsedManifest['attribution'])
	const attrDigest = computeFileDigestSync(join(releaseDir, attrRel))
	const updatedShards = parsedManifest['shards'].map((shard) => {
		if (!isRecord(shard)) {
			throw new Error('Invalid shard fixture in resignReleaseFixtures.')
		}
		const rel = String(shard['path'])
		const full = join(releaseDir, rel)
		const digest = computeFileDigestSync(full)
		const size = statSync(full).size
		const compressed = shard['compression'] === 'zstd'
		return {
			...shard,
			path: rel,
			bytes: { raw: size, compressed: size },
			digest: compressed ? { raw: digest, compressed: digest } : { raw: digest },
		}
	})
	const totalBytes = updatedShards.reduce((sum, shard) => sum + shard.bytes.raw, 0)
	const nextManifest = {
		...parsedManifest,
		totals: { ...parsedManifest['totals'], raw: totalBytes, compressed: totalBytes },
		catalog: { path: catalogRel, digest: catalogDigest },
		shards: updatedShards,
	}
	writeFileSync(manifestPath, JSON.stringify(nextManifest, undefined, '\t'), 'utf8')
	const lines = [
		`${catalogDigest}  ${catalogRel}`,
		`${attrDigest}  ${attrRel}`,
		...updatedShards.map((shard) => {
			const rel = shard.path
			const d = shard.digest.compressed ?? shard.digest.raw
			return `${d}  ${rel}`
		}),
	]
	writeFileSync(join(releaseDir, 'SHA256SUMS'), `${lines.join('\n')}\n`, 'utf8')
}

/** Executes a controlled SQL statement directly on a fixture SQLite database to simulate tampering or edge state. */
export function executeRawSQLite(dbPath: string, sql: string): void {
	const db = createSQLiteDatabase({ path: dbPath })
	db.connect()
	try {
		db.execute(sql)
	} finally {
		db.close()
	}
}

/** Streams sovereign and adapter rows while writing a drift marker into `ledgerPath` mid-stream. */
export async function* generateLedgerDriftStream(ledgerPath: string): AsyncGenerator<LakeRawInput> {
	yield buildRawLakeInputFixture({
		key: 'd-sov',
		payload: 'Sovereign entry generated before simulated ledger drift occurs.',
	})
	yield buildRawLakeInputFixture({
		key: 'd-adap',
		identifier: 'GPL-3.0-only',
		evidence: 'COPYING',
		payload: 'Adapter entry generated before simulated ledger drift occurs.',
	})
	writeFileSync(ledgerPath, JSON.stringify([{ suite: 'drift' }]), 'utf8')
}

/** Wraps a `SealGuardInterface` to trigger a post-ingest ledger drift error inside reclean rollback tests. */
export function createCommitDriftSealGuard(
	inner: SealGuardInterface,
	orphanShardPath?: string,
): SealGuardInterface {
	return {
		get database() {
			return inner.database
		},
		get key() {
			return inner.key
		},
		get digest() {
			return inner.digest
		},
		build: (input) => inner.build(input),
		snapshot: () => inner.snapshot(),
		guard: (targetPath) => inner.guard(targetPath),
		scan: (candidate) => inner.scan(candidate),
		ledgers(paths, before) {
			if (before !== undefined) {
				if (orphanShardPath !== undefined) {
					writeFileSync(orphanShardPath, '{"orphan":true}\n', 'utf8')
				}
				throw new FoundryError('Simulated post-ingest ledger drift.', { code: 'SEAL' })
			}
			return inner.ledgers(paths, before)
		},
		close: () => inner.close(),
	}
}

/** Declares all tracked Foundry TLA-ts specifications, invariants, state caps, and negative controls. */
export const TLA_CASES: readonly TLACase[] = Object.freeze([
	{
		name: 'asyncRowChannel',
		subjects: ['src/server/pipelines/AsyncRowChannel.ts'],
		deadlock: true,
		invariants: [
			'noLostWakeupOnTerminal',
			'boundedBackpressure',
			'terminalErrorSticky',
			'queueBound',
		],
		states: 36,
		controls: [
			{
				target: 'noLostWakeupOnTerminal',
				from: 'if (state.done || state.consumerWaiters !== 0) return\n\tstate.done = true\n\tstate.drainWaiters = 0',
				to: 'if (state.done || state.consumerWaiters !== 0) return\n\tstate.done = true',
			},
			{
				target: 'boundedBackpressure',
				from: '\t\tif (state.queue < 2) {\n\t\t\tstate.drainWaiters = 0\n\t\t}\n',
				to: '',
			},
			{
				target: 'terminalErrorSticky',
				from: 'export function failChannel(): void {\n\tif (state.errorSet) return\n\tstate.errorSet = true\n\tstate.done = true',
				to: 'export function failChannel(): void {\n\tif (state.errorSet) return\n\tstate.errorSet = true',
			},
			{
				target: 'queueBound',
				from: 'if (state.done || state.errorSet || state.enqueued >= 2) return',
				to: 'if (state.done || state.errorSet) return',
			},
			{
				target: 'deadlock',
				from: '\tstate.queue = 0\n\tstate.consumerWaiters = 0\n\tstate.drainWaiters = 0\n\tstate.done = false\n\tstate.errorSet = false\n\tstate.yielded = 0\n\tstate.enqueued = 0\n',
				to: '',
			},
		],
	},
	{
		name: 'shardWriterLifecycle',
		subjects: ['src/server/archives/ShardWriter.ts'],
		deadlock: true,
		invariants: ['noDanglingLocations', 'noOrphanShardOnDisk', 'cleanAfterAbortOrFinish'],
		states: 12,
		controls: [
			{
				target: 'noDanglingLocations',
				from: 'state.locations -= state.activeRows\n\tstate.activeRows = 0\n\tstate.tmpZstExists = false',
				to: 'state.activeRows = 0\n\tstate.tmpZstExists = false',
			},
			{
				target: 'noOrphanShardOnDisk',
				from: '\tstate.shards += state.activeRows\n',
				to: '',
			},
			{
				target: 'cleanAfterAbortOrFinish',
				from: 'state.stagingExists = false\n\tstate.tmpZstExists = false\n\tstate.failed = true',
				to: 'state.tmpZstExists = false\n\tstate.failed = true',
			},
			{
				target: 'deadlock',
				from: '\tstate.activeRows = 0\n\tstate.stagingExists = false\n\tstate.tmpZstExists = false\n\tstate.zstExists = false\n\tstate.shards = 0\n\tstate.locations = 0\n\tstate.failed = false\n\tstate.finished = false\n',
				to: '',
			},
		],
	},
	{
		name: 'lakeWorkerPool',
		subjects: ['src/server/pipelines/LakeWorkerPool.ts'],
		deadlock: true,
		invariants: ['noDeadWorkerIdleOrActive', 'closedPoolHasNoPending', 'noLiveWorkersRejectsAll'],
		states: 32,
		controls: [
			{
				target: 'noDeadWorkerIdleOrActive',
				from: "state.w0 = 'dead'\n\t\tstate.active0 = false",
				to: "state.w0 = 'dead'",
			},
			{
				target: 'closedPoolHasNoPending',
				from: 'state.closed = true\n\tstate.readyWaiters = 0',
				to: 'state.closed = true',
			},
			{
				target: 'noLiveWorkersRejectsAll',
				from: "\t\tif (state.w1 === 'dead') {\n\t\t\tstate.fatal = true\n\t\t}\n",
				to: '',
			},
			{
				target: 'deadlock',
				from: "\tstate.w0 = 'starting'\n\tstate.w1 = 'starting'\n\tstate.active0 = false\n\tstate.active1 = false\n\tstate.readyWaiters = 2\n\tstate.queued = 0\n\tstate.closed = false\n\tstate.fatal = false\n",
				to: '',
			},
		],
	},
	{
		name: 'lakeWriteLock',
		subjects: ['src/server/helpers.ts'],
		deadlock: true,
		invariants: ['lockMutualExclusion', 'reclaimMutualExclusion', 'noLiveOwnerOverwritten'],
		states: 29,
		controls: [
			{
				target: 'lockMutualExclusion',
				from: "\tif (state.lockOwner !== 'none') return\n",
				to: '',
			},
			{
				target: 'reclaimMutualExclusion',
				from: "if (state.lockOwner !== 'dead' || state.reclaimOwner !== 'none') return",
				to: "if (state.lockOwner !== 'dead') return",
			},
			{
				target: 'noLiveOwnerOverwritten',
				from: "\tif (state.lockOwner !== 'none') return\n",
				to: '',
			},
			{
				target: 'deadlock',
				from: "\t\tstate.lockOwner = 'none'\n\t\tstate.p0 = 'idle'\n\t\treturn\n",
				to: '',
			},
		],
	},
	{
		name: 'lakeZoneSwapCommit',
		subjects: ['src/server/helpers.ts', 'src/server/pipelines/LakePipeline.ts'],
		deadlock: true,
		invariants: [
			'noSplitBrainAfterRecovery',
			'sealDriftNeverMutatesLive',
			'journalGuardsPartialSwap',
		],
		states: 17,
		controls: [
			{
				target: 'noSplitBrainAfterRecovery',
				from: "state.adapter = 'old'\n\tstate.stress = 'old'\n\tstate.sovereign = 'absent'\n\tstate.journalExists = false\n\tstate.phase = 'recovered'",
				to: "state.stress = 'old'\n\tstate.sovereign = 'absent'\n\tstate.journalExists = false\n\tstate.phase = 'recovered'",
			},
			{
				target: 'sealDriftNeverMutatesLive',
				from: "\tif (state.sealDrifted) {\n\t\tstate.phase = 'aborted'\n\t\treturn\n\t}\n",
				to: '',
			},
			{
				target: 'journalGuardsPartialSwap',
				from: "state.journalExists = true\n\tstate.phase = 'journaled'",
				to: "state.phase = 'journaled'",
			},
			{
				target: 'deadlock',
				from: "\tstate.phase = 'staged'\n\tstate.journalExists = false\n\tstate.adapter = 'old'\n\tstate.stress = 'old'\n\tstate.sovereign = 'absent'\n\tstate.sealDrifted = false\n",
				to: '',
			},
		],
	},
	{
		name: 'drivePublishResume',
		subjects: ['src/server/publishers/DrivePublisher.ts'],
		deadlock: true,
		invariants: [
			'manifestUploadedStrictlyLast',
			'existingManifestAlwaysRefused',
			'resumeRefusesDigestMismatch',
			'sealOrWorkspaceDriftBlocksManifest',
		],
		states: 138,
		controls: [
			{
				target: 'manifestUploadedStrictlyLast',
				from: "\tif (state.step !== 'rechecked') return\n",
				to: '',
			},
			{
				target: 'existingManifestAlwaysRefused',
				from: 'if ((state.remotePartial || state.remoteManifest) && (!state.resume || state.remoteManifest)) {',
				to: 'if (state.remotePartial && !state.resume) {',
			},
			{
				target: 'resumeRefusesDigestMismatch',
				from: "\tif (state.remotePartial && state.remoteMismatch) {\n\t\tstate.step = 'refused'\n\t\treturn\n\t}\n",
				to: '',
			},
			{
				target: 'sealOrWorkspaceDriftBlocksManifest',
				from: 'if (state.sealDrifted || state.workspaceDirty) {',
				to: 'if (state.workspaceDirty) {',
			},
			{
				target: 'deadlock',
				from: "\tstate.step = 'config'\n\tstate.resume = false\n\tstate.remotePartial = false\n\tstate.remoteArtifacts = false\n\tstate.remoteManifest = false\n\tstate.remoteMismatch = false\n\tstate.sealDrifted = false\n\tstate.workspaceDirty = false\n",
				to: '',
			},
		],
	},
	{
		name: 'sealGuardCache',
		subjects: ['src/server/seals/SealGuard.ts'],
		deadlock: true,
		invariants: [
			'closedClearsSensitiveState',
			'rebuildAlwaysClosesCache',
			'unthrottledReadNeverServesStale',
		],
		states: 51,
		controls: [
			{
				target: 'closedClearsSensitiveState',
				from: "state.dbOpen = false\n\tstate.keyLoaded = false\n\tstate.cacheValid = false\n\tstate.withinRecheck = false\n\tstate.servedStale = false\n\tstate.zeroDigest = true\n\tstate.lastAction = 'other'\n\tstate.phase = 'closed'",
				to: "state.dbOpen = false\n\tstate.cacheValid = false\n\tstate.withinRecheck = false\n\tstate.servedStale = false\n\tstate.zeroDigest = true\n\tstate.lastAction = 'other'\n\tstate.phase = 'closed'",
			},
			{
				target: 'rebuildAlwaysClosesCache',
				from: "\tstate.lastAction = 'build'\n\tstate.phase = 'closed'\n",
				to: "\tstate.lastAction = 'build'\n",
			},
			{
				target: 'unthrottledReadNeverServesStale',
				from: "\tif (state.vaultStale) {\n\t\tstate.dbOpen = false\n\t\tstate.keyLoaded = false\n\t\tstate.cacheValid = false\n\t\tstate.withinRecheck = false\n\t\tstate.servedStale = false\n\t\tstate.zeroDigest = true\n\t\tstate.phase = 'closed'\n\t\treturn\n\t}\n",
				to: '',
			},
			{
				target: 'deadlock',
				from: "\tstate.servedStale = false\n\tstate.phase = 'ready'\n",
				to: '',
			},
		],
	},
])

/** Collects one thread's stage readings in arrival order, where an absent `worker` selects the calling thread. Throws when a stage arrived twice. */
export function collectMetricReadings(
	calls: ReadonlyArray<Parameters<FoundryMetricHandler>>,
	worker?: number,
): ReadonlyMap<FoundryMetricName, FoundryReading & { readonly value: number }> {
	const own = calls.filter(([, , reading]) => reading.worker === worker)
	const readings = new Map(
		own.map(([name, value, reading]) => [name, { value, ...reading }] as const),
	)
	if (readings.size !== own.length) {
		throw new Error(`A stage arrived twice: ${own.map(([name]) => name).join(', ')}`)
	}
	return readings
}

/** Bounds in milliseconds one wait on real cleaning workers. One start takes about 750 ms on an idle host and several times that beside a full suite. A case that starts workers takes a 120-second timeout, so this wait fails first and names its condition. */
export const LAKE_WORKER_WAIT = 30_000

/** Spins until the thread's processor clock advances by `advance` milliseconds and returns the advance. Throws after `limit` elapsed milliseconds, because that clock moves in host-sized steps. */
export function burnProcessorTime(advance: number, limit = 10_000): number {
	const before = readProcessorTime()
	const deadline = performance.now() + limit
	while (readProcessorTime() - before < advance) {
		if (performance.now() > deadline) {
			throw new Error(
				`The processor clock advanced less than ${String(advance)} ms in ${String(limit)} ms.`,
			)
		}
	}
	return readProcessorTime() - before
}

/** Wraps a `SealGuardInterface` so `scan()` rejects text containing `blockedToken`. */
export function wrapSealWithBlockedToken(
	baseSeal: SealGuardInterface,
	blockedToken: string,
): SealGuardInterface {
	return {
		get database() {
			return baseSeal.database
		},
		get key() {
			return baseSeal.key
		},
		get digest() {
			return baseSeal.digest
		},
		build: (input) => baseSeal.build(input),
		snapshot: () => baseSeal.snapshot(),
		guard: (target) => baseSeal.guard(target),
		scan: (candidate) =>
			candidate.includes(blockedToken)
				? Object.freeze({
						clean: false,
						match: 'entity_hmac' as const,
						detail: 'custom wrapper hit',
					})
				: baseSeal.scan(candidate),
		ledgers: (paths, expected) => baseSeal.ledgers(paths, expected),
		close: () => baseSeal.close(),
	}
}

/** Writes a minimal valid byte-level GPT-2 GGUF tokenizer file with configurable BOS metadata. */
export function buildSyntheticTokenizerGGUF(filePath: string): void {
	const direct = new Set<number>()
	for (let b = 0x21; b <= 0x7e; b += 1) direct.add(b)
	for (let b = 0xa1; b <= 0xac; b += 1) direct.add(b)
	for (let b = 0xae; b <= 0xff; b += 1) direct.add(b)
	const byteTokens = Array.from({ length: 256 }, (_unused, index) => index).reduce<{
		readonly tokens: readonly string[]
		readonly extra: number
	}>(
		(acc, byte) => {
			if (direct.has(byte)) {
				return { tokens: [...acc.tokens, String.fromCharCode(byte)], extra: acc.extra }
			}
			return {
				tokens: [...acc.tokens, String.fromCharCode(256 + acc.extra)],
				extra: acc.extra + 1,
			}
		},
		{ tokens: [], extra: 0 },
	)
	const tokens: readonly string[] = [...byteTokens.tokens, '<bos>', '<eos>']
	const types: readonly number[] = [...Array.from({ length: 256 }, () => 1), 3, 3]
	const emptyMerges: readonly string[] = []
	const metadata = new Map<string, GGUFValue>([
		['general.architecture', { encoding: 'string', value: 'llama' }],
		['tokenizer.ggml.model', { encoding: 'string', value: 'gpt2' }],
		['tokenizer.ggml.pre', { encoding: 'string', value: 'gpt-2' }],
		['tokenizer.ggml.tokens', { encoding: 'array', element: 'string', value: tokens }],
		['tokenizer.ggml.merges', { encoding: 'array', element: 'string', value: emptyMerges }],
		['tokenizer.ggml.token_type', { encoding: 'array', element: 'int32', value: types }],
		['tokenizer.ggml.bos_token_id', { encoding: 'uint32', value: 256 }],
		['tokenizer.ggml.eos_token_id', { encoding: 'uint32', value: 257 }],
		['tokenizer.ggml.add_bos_token', { encoding: 'bool', value: true }],
	])
	writeFileSync(filePath, buildGGUF(metadata, [], new Uint8Array()))
}

/** Creates an empty SQLite stress-hash database matching `readStressHashes`'s schema. */
export function buildStressDatabase(filePath: string): void {
	const db = createSQLiteDatabase({ path: filePath })
	db.connect()
	try {
		db.execute('CREATE TABLE records (content_sha256 TEXT NOT NULL, parent_sha256 TEXT NOT NULL)')
	} finally {
		db.close()
	}
}

/** Builds a valid `ProseCandidateWire` fixture row with caller overrides. */
export function buildProseCandidateRow(
	baseText: string,
	overrides: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
	return {
		row_id: 'cand-1',
		band: 'b_100_240',
		source_key: 'pmcoa',
		record_id: 'r1',
		content_sha256: '1'.repeat(64),
		parent_sha256: '2'.repeat(64),
		licence: 'CC-BY-4.0',
		evidence: 'oa',
		author: 'Alice',
		publisher: 'ncbi-pmcoa',
		outlet: 'ncbi-pmcoa',
		source_group: 'pmcoa',
		hasNativeH2: false,
		strips: [],
		modification: 'verbatim',
		paraCount: 1,
		context: '',
		text: baseText,
		tokens: 120,
		...overrides,
	}
}
