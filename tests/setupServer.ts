import type { LakeDocument, LakeShard, LakeShardRow, LakeSource } from '@src/core'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateRawSync, gzipSync } from 'node:zlib'
import { computeCanonicalDigest } from '@src/core'

/** Creates an isolated temporary workspace root and returns its path plus cleanup handle. */
export function createServerScratchDir(prefix = 'foundry-server-'): {
	readonly path: string
	dispose(): void
} {
	const dir = mkdtempSync(join(tmpdir(), prefix))
	return {
		path: dir,
		dispose() {
			rmSync(dir, { recursive: true, force: true })
		},
	}
}

/** Builds a valid sovereign `LakeSource` fixture for storage tests. */
export async function buildLakeSourceFixture(
	licence = 'MIT',
	evidence = 'Repository root LICENSE file',
): Promise<LakeSource> {
	const digest = 'a'.repeat(64)
	const id = await computeCanonicalDigest({
		name: `source-${licence}`,
		locator: 'local://test',
		digest,
	})
	return Object.freeze({
		id,
		name: `source-${licence}`,
		locator: 'local://test',
		digest,
		date: '2026-12-16',
		publisher: 'Orkestrel',
		licence,
		evidence,
		verified: true,
	})
}

/** Builds a valid sovereign `LakeShard` fixture for storage tests. */
export function buildLakeShardFixture(
	zone: 'sovereign' | 'adapter' | 'stress' = 'sovereign',
): LakeShard {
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

/** Builds a valid `LakeDocument` fixture for isolated catalog tests. */
export async function buildLakeDocumentFixture(
	sourceId: string,
	shardId: string,
	overrides?: {
		readonly licence?: string
		readonly zone?: 'sovereign' | 'adapter' | 'stress'
		readonly eligible?: boolean
		readonly hygieneTotal?: number
		readonly hygieneStatus?: 'clean' | 'flagged' | 'quarantined'
		readonly sealVerified?: boolean
		readonly sealDigest?: string
	},
): Promise<LakeDocument> {
	const zone = overrides?.zone ?? 'sovereign'
	const licence = overrides?.licence ?? 'MIT'
	const eligible = overrides?.eligible ?? zone === 'sovereign'
	const content = 'd'.repeat(64)
	const id = await computeCanonicalDigest({ sourceId, key: 'row-1', licence, zone, eligible })
	return Object.freeze({
		id,
		source: sourceId,
		key: 'row-1',
		cluster: id.slice(0, 16),
		licence,
		evidence: 'Repository LICENSE',
		proof: 'repository_file',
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
			tables: 0,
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
		tokens: Object.freeze({ count: 24, mode: 'estimated', bucket: 'xs' }),
		sample: 123456,
	})
}

/** Builds a valid `LakeShardRow` fixture for streaming shard round-trip tests. */
export function buildLakeShardRowFixture(recordId: string, text: string): LakeShardRow {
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
		licence: 'CC0-1.0',
		evidence: 'Public domain release',
		digest: 'a'.repeat(64),
		content: 'b'.repeat(64),
		parent: 'b'.repeat(64),
		chunk: Object.freeze({ index: 0, count: 1 }),
		seal: 'e'.repeat(64),
		characters: text.length,
		tokens: Math.max(1, Math.ceil(text.length / 4)),
	})
}

/** Writes a minimal valid ZIP file from `[name, content]` pairs for archive tests. */
export function writeSyntheticZip(
	filePath: string,
	entries: ReadonlyArray<readonly [string, string]>,
): void {
	const locals: Buffer[] = []
	const centrals: Buffer[] = []
	const offsetState = { offset: 0 }

	for (const [name, content] of entries) {
		const nameBuf = Buffer.from(name, 'utf8')
		const rawBuf = Buffer.from(content, 'utf8')
		const compBuf = deflateRawSync(rawBuf)
		const localHdr = Buffer.alloc(30 + nameBuf.length)
		localHdr.writeUInt32LE(0x04034b50, 0)
		localHdr.writeUInt16LE(20, 4)
		localHdr.writeUInt16LE(8, 8)
		localHdr.writeUInt32LE(compBuf.length, 18)
		localHdr.writeUInt32LE(rawBuf.length, 22)
		localHdr.writeUInt16LE(nameBuf.length, 26)
		nameBuf.copy(localHdr, 30)

		const central = Buffer.alloc(46 + nameBuf.length)
		central.writeUInt32LE(0x02014b50, 0)
		central.writeUInt16LE(20, 4)
		central.writeUInt16LE(20, 6)
		central.writeUInt16LE(8, 10)
		central.writeUInt32LE(compBuf.length, 20)
		central.writeUInt32LE(rawBuf.length, 24)
		central.writeUInt16LE(nameBuf.length, 28)
		central.writeUInt32LE(offsetState.offset, 42)
		nameBuf.copy(central, 46)

		locals.push(localHdr, compBuf)
		centrals.push(central)
		offsetState.offset += localHdr.length + compBuf.length
	}

	const cdBuf = Buffer.concat(centrals)
	const eocd = Buffer.alloc(22)
	eocd.writeUInt32LE(0x06054b50, 0)
	eocd.writeUInt16LE(entries.length, 8)
	eocd.writeUInt16LE(entries.length, 10)
	eocd.writeUInt32LE(cdBuf.length, 12)
	eocd.writeUInt32LE(offsetState.offset, 16)
	writeFileSync(filePath, Buffer.concat([...locals, cdBuf, eocd]))
}

/** Writes a minimal valid gzipped POSIX ustar archive from `[name, content]` pairs. */
export function writeSyntheticTarGz(
	filePath: string,
	entries: ReadonlyArray<readonly [string, string]>,
): void {
	const parts: Buffer[] = []
	for (const [name, content] of entries) {
		const header = Buffer.alloc(512, 0)
		const payload = Buffer.from(content, 'utf8')
		Buffer.from(name, 'utf8').copy(header, 0)
		Buffer.from('0000644\0', 'utf8').copy(header, 100)
		Buffer.from(`${payload.length.toString(8).padStart(11, '0')}\0`, 'utf8').copy(header, 124)
		header[156] = '0'.charCodeAt(0)
		parts.push(header)
		const padLen = Math.ceil(payload.length / 512) * 512
		const block = Buffer.alloc(padLen, 0)
		payload.copy(block, 0)
		parts.push(block)
	}
	parts.push(Buffer.alloc(1024, 0))
	writeFileSync(filePath, gzipSync(Buffer.concat(parts)))
}
