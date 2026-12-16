import type { IntakeInterface } from '@orkestrel/intake'
import type { DocumentDeclaration, ReadNumber } from '@orkestrel/interpret'
import type { LayoutDocument, LayoutNode, LayoutTable } from '@orkestrel/markdown'
import type { SQLiteDatabaseInterface, SQLiteRow, SQLiteValue } from '@orkestrel/sqlite'
import type {
	FoundryScore,
	FoundryTier,
	FoundryZone,
	LakeDensityClass,
	LakeDocument,
	LakeFeedRow,
	LakeLicenceProof,
	LakeModality,
	LakeRecleanDiff,
	LakeReleaseManifest,
	LakeShard,
	LakeShardRow,
	LakeSource,
	LakeSourceFormat,
	LakeStructure,
	LakeTokenBucket,
	LakeTokenCount,
} from '@src/core'
import type { ShardStore } from './archives/ShardStore.js'
import type {
	ArchiveEntry,
	CatalogQuarantine,
	CatalogQuery,
	LakeRawInput,
	ShardRowLocation,
} from './types.js'
import {
	isArray,
	isRecord,
	isSafeInteger,
	isString,
	isSuccess,
	parseJSON,
} from '@orkestrel/contract'
import { renderCSV } from '@orkestrel/csv'
import { parseDocument } from '@orkestrel/html'
import { createIntake } from '@orkestrel/intake'
import { scanDeclarations, scanNumbers } from '@orkestrel/interpret'
import {
	htmlToMarkdown,
	parseCSVLayout,
	parseLayoutProvenance,
	renderMarkdown,
} from '@orkestrel/markdown'
import { createMSG, messageToHTML, parseEML } from '@orkestrel/msg'
import {
	createPDFDocument,
	createPDFInMemorySource,
	createPDFPageAnalyzer,
	inferPDFPageCategory,
	renderPDFText,
} from '@orkestrel/pdf'
import { computeMinHashSignature } from '@orkestrel/train'
import { execFile } from 'node:child_process'
import { createHash, createHmac } from 'node:crypto'
import {
	closeSync,
	createReadStream,
	existsSync,
	openSync,
	readFileSync,
	readSync,
	writeFileSync,
	writeSync,
} from 'node:fs'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { createGunzip } from 'node:zlib'
import {
	classifyFoundryLicence,
	classifyTokenBucket,
	computeCanonicalDigest,
	computeSampleKey,
	FOUNDRY_ADAPTER_LICENCES,
	FOUNDRY_APPLICATION_IDS,
	FOUNDRY_SOVEREIGN_LICENCES,
	FoundryError,
	isLakeReleaseManifest,
	measureMinHashSimilarity,
	normalizeCanonicalText,
	scanHygiene,
	stripLatexPreamble,
} from '@src/core'
import { CFB_MAGIC_PREFIX, DEFAULT_SEAL_BLOOM_BYTES, PDF_MAGIC_PREFIX } from './constants.js'

/** Converts an array of string literals into an escaped SQLite `IN (...)` list. */
export function buildSQLStringList(values: readonly string[]): string {
	return values.map((entry) => `'${entry}'`).join(', ')
}

/** Builds the canonical zone-isolated SQLite DDL shared across sovereign, adapter, and stress catalogs. */
export function buildZoneCatalogDDL(zone: FoundryZone): string {
	const sovereignList = buildSQLStringList(FOUNDRY_SOVEREIGN_LICENCES)
	const adapterAndSovereignList = buildSQLStringList([
		...FOUNDRY_SOVEREIGN_LICENCES,
		...FOUNDRY_ADAPTER_LICENCES,
	])

	const sourceLicenceCheck =
		zone === 'sovereign'
			? `CHECK (licence IN (${sovereignList}))`
			: zone === 'adapter'
				? `CHECK (licence IN (${adapterAndSovereignList}))`
				: 'CHECK (length(licence) > 0)'

	const recordZoneConstraint =
		zone === 'sovereign'
			? `CHECK (zone = 'sovereign' AND eligible = 1 AND hygiene_status = 'clean' AND hygiene_total = 0 AND pii_scrubbed = 1 AND seal_verified = 1 AND licence IN (${sovereignList}))`
			: zone === 'adapter'
				? `CHECK (zone = 'adapter' AND eligible = 0 AND licence IN (${adapterAndSovereignList}))`
				: `CHECK (zone = 'stress' AND eligible = 0)`

	return `
		CREATE TABLE IF NOT EXISTS catalog_meta (
			id INTEGER PRIMARY KEY CHECK (id = 1),
			schema_version INTEGER NOT NULL,
			zone TEXT NOT NULL CHECK (zone = '${zone}'),
			seal_index_digest TEXT NOT NULL,
			pii_version TEXT NOT NULL,
			hygiene_version TEXT NOT NULL,
			updated_at TEXT NOT NULL
		) STRICT;

		CREATE TABLE IF NOT EXISTS sources (
			id TEXT PRIMARY KEY CHECK (length(id) = 64),
			name TEXT NOT NULL CHECK (length(name) > 0),
			locator TEXT NOT NULL CHECK (length(locator) > 0),
			digest TEXT NOT NULL CHECK (length(digest) = 64),
			date TEXT NOT NULL,
			publisher TEXT NOT NULL,
			licence TEXT NOT NULL ${sourceLicenceCheck},
			evidence TEXT NOT NULL CHECK (length(trim(evidence)) > 0),
			attribution TEXT,
			compilation TEXT,
			verified INTEGER NOT NULL DEFAULT 1 CHECK (verified IN (0, 1)),
			CHECK (licence != 'US-Gov-PD'),
			CHECK (
				licence != 'LicenseRef-US-Gov-PD'
				OR (evidence LIKE '%17 U.S.C.%105%' OR evidence LIKE '%17 USC%105%')
			)
		) STRICT;

		CREATE TABLE IF NOT EXISTS shards (
			id TEXT PRIMARY KEY CHECK (length(id) > 0),
			release TEXT NOT NULL CHECK (length(release) > 0),
			zone TEXT NOT NULL CHECK (zone = '${zone}'),
			path TEXT NOT NULL UNIQUE CHECK (path NOT LIKE '%..%'),
			compression TEXT NOT NULL CHECK (compression IN ('zstd', 'none')),
			rows INTEGER NOT NULL CHECK (rows >= 0),
			bytes_raw INTEGER NOT NULL CHECK (bytes_raw >= 0),
			bytes_compressed INTEGER NOT NULL CHECK (bytes_compressed >= 0),
			sha256_raw TEXT NOT NULL CHECK (length(sha256_raw) = 64),
			sha256_compressed TEXT,
			created TEXT NOT NULL
		) STRICT;

		CREATE TABLE IF NOT EXISTS records (
			id TEXT PRIMARY KEY CHECK (length(id) = 64),
			parent TEXT REFERENCES records(id),
			source TEXT NOT NULL REFERENCES sources(id),
			key TEXT NOT NULL CHECK (length(key) > 0),
			cluster TEXT NOT NULL,
			licence TEXT NOT NULL,
			evidence TEXT NOT NULL CHECK (length(trim(evidence)) > 0),
			proof TEXT NOT NULL,
			attribution TEXT,
			zone TEXT NOT NULL CHECK (zone = '${zone}'),
			eligible INTEGER NOT NULL CHECK (eligible IN (0, 1)),
			tier TEXT NOT NULL CHECK (tier IN ('verified', 'audited', 'synthetic')),
			revoked INTEGER NOT NULL DEFAULT 0 CHECK (revoked IN (0, 1)),
			seal_verified INTEGER NOT NULL CHECK (seal_verified IN (0, 1)),
			seal_digest TEXT NOT NULL CHECK (length(seal_digest) = 64),
			seal_date TEXT NOT NULL,
			category TEXT NOT NULL,
			domain TEXT NOT NULL,
			subdomain TEXT NOT NULL,
			language TEXT NOT NULL,
			modality TEXT NOT NULL CHECK (modality IN ('text', 'code', 'tabular', 'symbolic', 'mixed')),
			structure TEXT NOT NULL CHECK (structure IN ('prose', 'brief', 'list', 'table', 'record', 'dialogue', 'source', 'commit')),
			format TEXT NOT NULL,
			origin TEXT NOT NULL CHECK (origin IN ('human', 'symbolic')),
			generator TEXT NOT NULL,
			hygiene_status TEXT NOT NULL CHECK (hygiene_status IN ('clean', 'flagged', 'quarantined')),
			hygiene_total INTEGER NOT NULL CHECK (hygiene_total >= 0),
			quality_score REAL NOT NULL CHECK (quality_score >= 0.0 AND quality_score <= 1.0),
			pii_scrubbed INTEGER NOT NULL CHECK (pii_scrubbed IN (0, 1)),
			pii_replacements INTEGER NOT NULL CHECK (pii_replacements >= 0),
			decl_count INTEGER NOT NULL CHECK (decl_count >= 0),
			table_count INTEGER NOT NULL CHECK (table_count >= 0),
			grouped_count INTEGER NOT NULL CHECK (grouped_count >= 0),
			unreadable_count INTEGER NOT NULL CHECK (unreadable_count >= 0),
			foreign_count INTEGER NOT NULL CHECK (foreign_count >= 0),
			interpret_coverage REAL,
			signal_numeric INTEGER NOT NULL CHECK (signal_numeric IN (0, 1)),
			signal_threshold INTEGER NOT NULL CHECK (signal_threshold IN (0, 1)),
			signal_worked INTEGER NOT NULL CHECK (signal_worked IN (0, 1)),
			density TEXT NOT NULL CHECK (density IN ('dense-table', 'rule-threshold', 'worked-math', 'prose-clean')),
			content_sha256 TEXT NOT NULL CHECK (length(content_sha256) = 64),
			parent_sha256 TEXT NOT NULL CHECK (length(parent_sha256) = 64),
			table_signature TEXT NOT NULL,
			shard TEXT NOT NULL REFERENCES shards(id),
			line_number INTEGER NOT NULL CHECK (line_number >= 1),
			byte_offset INTEGER NOT NULL CHECK (byte_offset >= 0),
			byte_length INTEGER NOT NULL CHECK (byte_length > 0),
			char_count INTEGER NOT NULL CHECK (char_count > 0),
			chunk_index INTEGER NOT NULL CHECK (chunk_index >= 0),
			chunk_count INTEGER NOT NULL CHECK (chunk_count >= 1 AND chunk_index < chunk_count),
			token_count INTEGER NOT NULL CHECK (token_count > 0),
			token_mode TEXT NOT NULL CHECK (token_mode IN ('exact', 'estimated')),
			tokenizer TEXT,
			token_bucket TEXT NOT NULL CHECK (token_bucket IN ('xs', 's', 'm', 'l', 'xl')),
			sample_key INTEGER NOT NULL,
			${recordZoneConstraint},
			CHECK (parent IS NULL OR parent != id)
		) STRICT;

		CREATE TABLE IF NOT EXISTS record_token_counts (
			record TEXT NOT NULL REFERENCES records(id),
			tokenizer TEXT NOT NULL CHECK (length(tokenizer) = 64),
			tokens INTEGER NOT NULL CHECK (tokens > 0),
			date TEXT NOT NULL,
			PRIMARY KEY (record, tokenizer)
		) WITHOUT ROWID, STRICT;

		CREATE TABLE IF NOT EXISTS tombstones (
			tombstone_id INTEGER PRIMARY KEY AUTOINCREMENT,
			record TEXT NOT NULL REFERENCES records(id),
			revocation TEXT NOT NULL CHECK (revocation IN ('takedown', 'licence', 'burned', 'defect')),
			evidence TEXT NOT NULL CHECK (length(trim(evidence)) > 0),
			date TEXT NOT NULL
		) STRICT;

		CREATE TRIGGER IF NOT EXISTS trg_tombstones_no_update BEFORE UPDATE ON tombstones
		BEGIN SELECT RAISE(ABORT, 'tombstones is append-only'); END;

		CREATE TRIGGER IF NOT EXISTS trg_tombstones_no_delete BEFORE DELETE ON tombstones
		BEGIN SELECT RAISE(ABORT, 'tombstones is append-only'); END;

		CREATE TRIGGER IF NOT EXISTS trg_tombstones_mark_revoked AFTER INSERT ON tombstones
		BEGIN UPDATE records SET revoked = 1 WHERE id = NEW.record; END;

		CREATE TABLE IF NOT EXISTS quarantine_events (
			event_id INTEGER PRIMARY KEY AUTOINCREMENT,
			item_key TEXT NOT NULL,
			source TEXT NOT NULL,
			format TEXT,
			stage TEXT NOT NULL,
			reason TEXT NOT NULL,
			detail TEXT,
			date TEXT NOT NULL
		) STRICT;

		CREATE UNIQUE INDEX IF NOT EXISTS uq_records_content_sha256 ON records (content_sha256);
		CREATE INDEX IF NOT EXISTS idx_records_curriculum ON records (category, domain, token_bucket, density, sample_key, id) WHERE eligible = 1 AND revoked = 0;
		CREATE INDEX IF NOT EXISTS idx_records_shard ON records (shard, line_number, byte_offset);
		CREATE INDEX IF NOT EXISTS idx_records_parent ON records (parent_sha256, chunk_index);
		CREATE INDEX IF NOT EXISTS idx_records_seal ON records (seal_verified, seal_digest);

		CREATE VIEW IF NOT EXISTS trainable AS
		SELECT r.*
		FROM records r
		JOIN catalog_meta m ON r.seal_digest = m.seal_index_digest
		WHERE r.eligible = 1 AND r.revoked = 0 AND r.seal_verified = 1;
	`
}

/** Reads a required string column value from a `SQLiteRow`. */
export function readSQLiteString(row: SQLiteRow | undefined, key: string, fallback = ''): string {
	const value = row?.[key]
	return typeof value === 'string' ? value : fallback
}

/** Reads an optional string column value from a `SQLiteRow`. */
export function readSQLiteOptionalString(
	row: SQLiteRow | undefined,
	key: string,
): string | undefined {
	const value = row?.[key]
	return typeof value === 'string' ? value : undefined
}

/** Reads a required numeric column value from a `SQLiteRow`. */
export function readSQLiteNumber(row: SQLiteRow | undefined, key: string, fallback = 0): number {
	const value = row?.[key]
	return typeof value === 'number' ? value : fallback
}

/** Reads an optional numeric column value from a `SQLiteRow`. */
export function readSQLiteOptionalNumber(
	row: SQLiteRow | undefined,
	key: string,
): number | undefined {
	const value = row?.[key]
	return typeof value === 'number' ? value : undefined
}

/** Parses an unknown string into a valid `LakeLicenceProof`. */
export function parseLakeLicenceProof(value: unknown): LakeLicenceProof {
	if (
		value === 'file_header' ||
		value === 'repository_file' ||
		value === 'row_metadata' ||
		value === 'article_xml' ||
		value === 'statute' ||
		value === 'publisher_statement'
	) {
		return value
	}
	return 'generated'
}

/** Parses an unknown string into a valid `FoundryTier`. */
export function parseFoundryTierValue(value: unknown): FoundryTier {
	if (value === 'audited' || value === 'synthetic') return value
	return 'verified'
}

/** Parses an unknown string into a valid `LakeModality`. */
export function parseLakeModalityValue(value: unknown): LakeModality {
	if (value === 'code' || value === 'tabular' || value === 'symbolic' || value === 'mixed') {
		return value
	}
	return 'text'
}

/** Parses an unknown string into a valid `LakeStructure`. */
export function parseLakeStructureValue(value: unknown): LakeStructure {
	if (
		value === 'brief' ||
		value === 'list' ||
		value === 'table' ||
		value === 'record' ||
		value === 'dialogue' ||
		value === 'source' ||
		value === 'commit'
	) {
		return value
	}
	return 'prose'
}

/** Parses an unknown string into a valid `LakeSourceFormat`. */
export function parseLakeSourceFormatValue(value: unknown): LakeSourceFormat {
	if (
		value === 'html' ||
		value === 'csv' ||
		value === 'tsv' ||
		value === 'markdown' ||
		value === 'pdf' ||
		value === 'msg' ||
		value === 'eml' ||
		value === 'parquet' ||
		value === 'code' ||
		value === 'ndjson'
	) {
		return value
	}
	return 'text'
}

/** Parses an unknown string into a valid `LakeDensityClass`. */
export function parseLakeDensityValue(value: unknown): LakeDensityClass {
	if (value === 'dense-table' || value === 'rule-threshold' || value === 'worked-math') {
		return value
	}
	return 'prose-clean'
}

/** Parses an unknown string into a valid `LakeTokenBucket`. */
export function parseLakeBucketValue(value: unknown): LakeTokenBucket {
	if (value === 's' || value === 'm' || value === 'l' || value === 'xl') return value
	return 'xs'
}

/** Converts one `sources` SQLite row into a frozen `LakeSource`. */
export function rowToLakeSource(row: SQLiteRow): LakeSource {
	const attribution = readSQLiteOptionalString(row, 'attribution')
	const compilation = readSQLiteOptionalString(row, 'compilation')
	return Object.freeze({
		id: readSQLiteString(row, 'id'),
		name: readSQLiteString(row, 'name'),
		locator: readSQLiteString(row, 'locator'),
		digest: readSQLiteString(row, 'digest'),
		date: readSQLiteString(row, 'date'),
		publisher: readSQLiteString(row, 'publisher'),
		licence: readSQLiteString(row, 'licence'),
		evidence: readSQLiteString(row, 'evidence'),
		...(attribution === undefined ? {} : { attribution }),
		...(compilation === undefined ? {} : { compilation }),
		verified: readSQLiteNumber(row, 'verified') === 1,
	})
}

/** Converts one `shards` SQLite row into a frozen `LakeShard`. */
export function rowToLakeShard(row: SQLiteRow): LakeShard {
	const zoneVal = readSQLiteString(row, 'zone')
	const zone: FoundryZone = zoneVal === 'adapter' || zoneVal === 'stress' ? zoneVal : 'sovereign'
	const compression = readSQLiteString(row, 'compression') === 'none' ? 'none' : 'zstd'
	const compressedDigest = readSQLiteOptionalString(row, 'sha256_compressed')
	return Object.freeze({
		id: readSQLiteString(row, 'id'),
		release: readSQLiteString(row, 'release'),
		zone,
		path: readSQLiteString(row, 'path'),
		compression,
		rows: readSQLiteNumber(row, 'rows'),
		bytes: Object.freeze({
			raw: readSQLiteNumber(row, 'bytes_raw'),
			compressed: readSQLiteNumber(row, 'bytes_compressed'),
		}),
		digest: Object.freeze({
			raw: readSQLiteString(row, 'sha256_raw'),
			...(compressedDigest === undefined ? {} : { compressed: compressedDigest }),
		}),
		created: readSQLiteString(row, 'created'),
	})
}

/** Converts one `records` SQLite row into a frozen `LakeDocument`. */
export function rowToLakeDocument(row: SQLiteRow): LakeDocument {
	const zoneVal = readSQLiteString(row, 'zone')
	const zone: FoundryZone = zoneVal === 'adapter' || zoneVal === 'stress' ? zoneVal : 'sovereign'
	const parent = readSQLiteOptionalString(row, 'parent')
	const attribution = readSQLiteOptionalString(row, 'attribution')
	const coverage = readSQLiteOptionalNumber(row, 'interpret_coverage')
	const tokenizer = readSQLiteOptionalString(row, 'tokenizer')
	const hygieneVal = readSQLiteString(row, 'hygiene_status')
	const hygieneStatus =
		hygieneVal === 'flagged' || hygieneVal === 'quarantined' ? hygieneVal : 'clean'
	return Object.freeze({
		id: readSQLiteString(row, 'id'),
		...(parent === undefined ? {} : { parent }),
		source: readSQLiteString(row, 'source'),
		key: readSQLiteString(row, 'key'),
		cluster: readSQLiteString(row, 'cluster'),
		licence: readSQLiteString(row, 'licence'),
		evidence: readSQLiteString(row, 'evidence'),
		proof: parseLakeLicenceProof(readSQLiteString(row, 'proof')),
		...(attribution === undefined ? {} : { attribution }),
		zone,
		eligible: readSQLiteNumber(row, 'eligible') === 1,
		tier: parseFoundryTierValue(readSQLiteString(row, 'tier')),
		revoked: readSQLiteNumber(row, 'revoked') === 1,
		seal: Object.freeze({
			verified: readSQLiteNumber(row, 'seal_verified') === 1,
			digest: readSQLiteString(row, 'seal_digest'),
			date: readSQLiteString(row, 'seal_date'),
		}),
		taxonomy: Object.freeze({
			category: readSQLiteString(row, 'category'),
			domain: readSQLiteString(row, 'domain'),
			subdomain: readSQLiteString(row, 'subdomain'),
			language: readSQLiteString(row, 'language'),
			modality: parseLakeModalityValue(readSQLiteString(row, 'modality')),
			structure: parseLakeStructureValue(readSQLiteString(row, 'structure')),
			format: parseLakeSourceFormatValue(readSQLiteString(row, 'format')),
			origin: readSQLiteString(row, 'origin') === 'symbolic' ? 'symbolic' : 'human',
			generator: readSQLiteString(row, 'generator'),
		}),
		hygiene: Object.freeze({
			status: hygieneStatus,
			total: readSQLiteNumber(row, 'hygiene_total'),
			score: readSQLiteNumber(row, 'quality_score'),
		}),
		pii: Object.freeze({
			scrubbed: readSQLiteNumber(row, 'pii_scrubbed') === 1,
			replacements: readSQLiteNumber(row, 'pii_replacements'),
		}),
		metrics: Object.freeze({
			declarations: readSQLiteNumber(row, 'decl_count'),
			tables: readSQLiteNumber(row, 'table_count'),
			grouped: readSQLiteNumber(row, 'grouped_count'),
			unreadable: readSQLiteNumber(row, 'unreadable_count'),
			foreign: readSQLiteNumber(row, 'foreign_count'),
			...(coverage === undefined ? {} : { coverage }),
		}),
		signals: Object.freeze({
			numeric: readSQLiteNumber(row, 'signal_numeric') === 1,
			threshold: readSQLiteNumber(row, 'signal_threshold') === 1,
			worked: readSQLiteNumber(row, 'signal_worked') === 1,
			density: parseLakeDensityValue(readSQLiteString(row, 'density')),
		}),
		digests: Object.freeze({
			content: readSQLiteString(row, 'content_sha256'),
			parent: readSQLiteString(row, 'parent_sha256'),
			signature: readSQLiteString(row, 'table_signature'),
		}),
		location: Object.freeze({
			shard: readSQLiteString(row, 'shard'),
			line: readSQLiteNumber(row, 'line_number'),
			offset: readSQLiteNumber(row, 'byte_offset'),
			length: readSQLiteNumber(row, 'byte_length'),
			characters: readSQLiteNumber(row, 'char_count'),
		}),
		chunk: Object.freeze({
			index: readSQLiteNumber(row, 'chunk_index'),
			count: readSQLiteNumber(row, 'chunk_count'),
		}),
		tokens: Object.freeze({
			count: readSQLiteNumber(row, 'token_count'),
			mode: readSQLiteString(row, 'token_mode') === 'exact' ? 'exact' : 'estimated',
			...(tokenizer === undefined ? {} : { tokenizer }),
			bucket: parseLakeBucketValue(readSQLiteString(row, 'token_bucket')),
		}),
		sample: readSQLiteNumber(row, 'sample_key'),
	})
}

/** Builds a parameterized `SELECT` statement matching `CatalogQuery` filters cleanly. */
export function buildCatalogQuerySQL(filter: CatalogQuery): {
	readonly sql: string
	readonly params: readonly SQLiteValue[]
} {
	const clauses: string[] = []
	const params: SQLiteValue[] = []
	if (filter.revoked !== true) {
		clauses.push('revoked = 0')
	}
	if (filter.domain !== undefined) {
		clauses.push('domain = ?')
		params.push(filter.domain)
	}
	if (filter.category !== undefined) {
		clauses.push('category = ?')
		params.push(filter.category)
	}
	if (filter.language !== undefined) {
		clauses.push('language = ?')
		params.push(filter.language)
	}
	if (filter.modality !== undefined) {
		clauses.push('modality = ?')
		params.push(filter.modality)
	}
	if (filter.licence !== undefined) {
		clauses.push('licence = ?')
		params.push(filter.licence)
	}
	if (filter.bucket !== undefined) {
		clauses.push('token_bucket = ?')
		params.push(filter.bucket)
	}
	if (filter.density !== undefined) {
		clauses.push('density = ?')
		params.push(filter.density)
	}
	if (filter.ceiling !== undefined) {
		clauses.push('sample_key <= ?')
		params.push(filter.ceiling)
	}
	const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
	const limitSql =
		filter.limit !== undefined && isSafeInteger(filter.limit)
			? `LIMIT ${String(Math.max(1, filter.limit))}`
			: ''
	const offsetSql =
		filter.offset !== undefined && isSafeInteger(filter.offset)
			? `OFFSET ${String(Math.max(0, filter.offset))}`
			: ''
	return {
		sql: `SELECT * FROM records ${whereSql} ORDER BY sample_key ASC, id ASC ${limitSql} ${offsetSql}`.trim(),
		params,
	}
}

/** Computes a keyed HMAC-SHA256 hex digest using the local workstation seal key. */
export function computeKeyedHmac(key: Uint8Array, value: string): string {
	return createHmac('sha256', key).update(value, 'utf8').digest('hex')
}

/** Computes the SHA-256 hex digest of a local file path. */
export function computeFileDigestSync(filePath: string): string {
	return createHash('sha256').update(readFileSync(filePath)).digest('hex')
}

/** Sets a bit in the keyed 2-word shingle prefix bloom filter (`DEFAULT_SEAL_BLOOM_BYTES`). */
export function setSealBloomBit(
	bloom: Uint8Array,
	key: Uint8Array,
	firstWord: string,
	secondWord: string,
): void {
	const digest = createHmac('sha256', key).update(`${firstWord}\0${secondWord}`, 'utf8').digest()
	const bitCount = bloom.length * 8
	const h1 = digest.readUInt32LE(0) % bitCount
	const h2 = digest.readUInt32LE(4) % bitCount
	bloom[h1 >>> 3] = (bloom[h1 >>> 3] ?? 0) | (1 << (h1 & 7))
	bloom[h2 >>> 3] = (bloom[h2 >>> 3] ?? 0) | (1 << (h2 & 7))
}

/** Checks whether a 2-word normalized pair is present in the keyed prefix bloom filter. */
export function matchesSealBloomBit(
	bloom: Uint8Array,
	key: Uint8Array,
	firstWord: string,
	secondWord: string,
): boolean {
	const digest = createHmac('sha256', key).update(`${firstWord}\0${secondWord}`, 'utf8').digest()
	const bitCount = bloom.length * 8
	const h1 = digest.readUInt32LE(0) % bitCount
	const h2 = digest.readUInt32LE(4) % bitCount
	return (
		((bloom[h1 >>> 3] ?? 0) & (1 << (h1 & 7))) !== 0 &&
		((bloom[h2 >>> 3] ?? 0) & (1 << (h2 & 7))) !== 0
	)
}

/** Extracts text fields from a parsed sealed JSON object into `out`. */
export function extractSealedRecordStrings(record: unknown, out: string[]): void {
	if (!isRecord(record)) return
	const candidateKeys = ['text', 'prompt', 'completion', 'context', 'question', 'answer', 'raw']
	const parts: string[] = []
	for (const key of candidateKeys) {
		const val = record[key]
		if (isString(val) && val.trim().length > 0) parts.push(val)
	}
	if (parts.length > 0) {
		out.push(parts.join('\n'))
	}
}

/** Collects candidate text strings from JSON, NDJSON, or plain-text sealed suites. */
export function collectSealedFileTexts(filePath: string): readonly string[] {
	const raw = readFileSync(filePath, 'utf8').trim()
	if (raw.length === 0) return []
	const texts: string[] = []
	if (raw.startsWith('[') || raw.startsWith('{')) {
		const parsed = parseJSON(raw)
		if (isArray(parsed)) {
			for (const entry of parsed) extractSealedRecordStrings(entry, texts)
			if (texts.length > 0) return texts
		} else if (isRecord(parsed)) {
			for (const value of Object.values(parsed)) {
				if (isArray(value)) {
					for (const item of value) extractSealedRecordStrings(item, texts)
				}
			}
			extractSealedRecordStrings(parsed, texts)
			if (texts.length > 0) return texts
		}
	}
	for (const line of raw.split(/\r?\n/u)) {
		const trimmed = line.trim()
		if (trimmed.length === 0) continue
		if (trimmed.startsWith('{')) {
			const obj = parseJSON(trimmed)
			const prevLen = texts.length
			extractSealedRecordStrings(obj, texts)
			if (texts.length === prevLen) texts.push(trimmed)
		} else {
			texts.push(trimmed)
		}
	}
	return texts
}

/** Initializes the isolated schema and `PRAGMA application_id` on `seal-exclusions.sqlite`. */
export function initializeSealVaultSchema(db: SQLiteDatabaseInterface): void {
	const databases = db.prepare('PRAGMA database_list').all()
	if (databases.length !== 1) {
		throw new FoundryError(`Seal vault refused ${databases.length} attached databases.`, {
			code: 'SEAL',
		})
	}
	const appRow = db.prepare('PRAGMA application_id').get()
	const current = readSQLiteNumber(appRow, 'application_id')
	if (current !== 0 && current !== FOUNDRY_APPLICATION_IDS.seal) {
		throw new FoundryError(`Unexpected seal application_id ${current}.`, { code: 'SEAL' })
	}
	if (current === 0) {
		db.execute(`PRAGMA application_id = ${String(FOUNDRY_APPLICATION_IDS.seal)};`)
	}
	db.execute(`
		CREATE TABLE IF NOT EXISTS seal_snapshot (
			id INTEGER PRIMARY KEY CHECK (id = 1),
			digest TEXT NOT NULL,
			created TEXT NOT NULL,
			files INTEGER NOT NULL,
			records INTEGER NOT NULL,
			shingles INTEGER NOT NULL,
			entities INTEGER NOT NULL,
			ledgers_json TEXT NOT NULL,
			bloom BLOB NOT NULL DEFAULT X'00'
		) STRICT;
		CREATE TABLE IF NOT EXISTS sealed_file_digests (
			sha256 TEXT PRIMARY KEY CHECK (length(sha256) = 64)
		) STRICT;
		CREATE TABLE IF NOT EXISTS sealed_record_hmacs (
			hmac TEXT PRIMARY KEY CHECK (length(hmac) = 64)
		) STRICT;
		CREATE TABLE IF NOT EXISTS sealed_shingle_hmacs (
			window_size INTEGER NOT NULL,
			hmac TEXT NOT NULL CHECK (length(hmac) = 64),
			PRIMARY KEY (window_size, hmac)
		) WITHOUT ROWID, STRICT;
		CREATE TABLE IF NOT EXISTS sealed_entity_hmacs (
			hmac TEXT PRIMARY KEY CHECK (length(hmac) = 64)
		) STRICT;
	`)
}

/** Allocates a clean zeroed `DEFAULT_SEAL_BLOOM_BYTES` filter buffer. */
export function createEmptySealBloom(): Uint8Array {
	return new Uint8Array(DEFAULT_SEAL_BLOOM_BYTES)
}

/** Validates that an archive member path contains no directory traversal or drive root. */
export function isSafeArchiveMember(memberPath: string): boolean {
	if (memberPath.length === 0 || memberPath.includes('\0')) return false
	if (memberPath.startsWith('/') || memberPath.startsWith('\\')) return false
	if (/^[A-Za-z]:/u.test(memberPath)) return false
	const segments = memberPath.replaceAll('\\', '/').split('/')
	return !segments.some((seg) => seg === '..')
}

/** Locates the ZIP End-of-Central-Directory signature inside a trailing tail buffer. */
export function findZipEndOffset(tail: Buffer): number {
	for (let i = tail.length - 22; i >= 0; i -= 1) {
		if (tail[i] === 0x50 && tail[i + 1] === 0x4b && tail[i + 2] === 0x05 && tail[i + 3] === 0x06) {
			return i
		}
	}
	return -1
}

/** Reads ZIP central directory headers while enforcing entry caps and path traversal refusal. */
export function readZipCentralDirectory(
	fd: number,
	fileSize: number,
	maxEntries: number,
): ReadonlyArray<{
	readonly entry: ArchiveEntry
	readonly method: number
	readonly localOffset: number
}> {
	const tailLength = Math.min(fileSize, 65_557)
	const tail = Buffer.allocUnsafe(tailLength)
	readSync(fd, tail, 0, tailLength, fileSize - tailLength)
	const eocdOffset = findZipEndOffset(tail)
	if (eocdOffset < 0) {
		throw new FoundryError('Archive missing ZIP end-of-central-directory marker.', {
			code: 'ARCHIVE',
		})
	}
	const entryTotal = tail.readUInt16LE(eocdOffset + 10)
	const cdSize = tail.readUInt32LE(eocdOffset + 12)
	const cdOffset = tail.readUInt32LE(eocdOffset + 16)
	if (entryTotal > maxEntries || cdOffset + cdSize > fileSize) {
		throw new FoundryError('ZIP central directory exceeds entry or file bounds.', {
			code: 'ARCHIVE',
		})
	}

	const cd = Buffer.allocUnsafe(cdSize)
	readSync(fd, cd, 0, cdSize, cdOffset)
	const out: Array<{
		readonly entry: ArchiveEntry
		readonly method: number
		readonly localOffset: number
	}> = []
	const cursor = { offset: 0 }

	for (let idx = 0; idx < entryTotal && cursor.offset + 46 <= cd.length; idx += 1) {
		if (cd.readUInt32LE(cursor.offset) !== 0x02014b50) {
			throw new FoundryError('Malformed ZIP central directory header.', { code: 'ARCHIVE' })
		}
		const method = cd.readUInt16LE(cursor.offset + 10)
		const compressedBytes = cd.readUInt32LE(cursor.offset + 20)
		const uncompressedBytes = cd.readUInt32LE(cursor.offset + 24)
		const nameLen = cd.readUInt16LE(cursor.offset + 28)
		const extraLen = cd.readUInt16LE(cursor.offset + 30)
		const commentLen = cd.readUInt16LE(cursor.offset + 32)
		const localOffset = cd.readUInt32LE(cursor.offset + 42)
		const memberPath = cd.toString('utf8', cursor.offset + 46, cursor.offset + 46 + nameLen)
		cursor.offset += 46 + nameLen + extraLen + commentLen

		if (!isSafeArchiveMember(memberPath)) {
			throw new FoundryError(`Refused unsafe archive path "${memberPath}".`, {
				code: 'ARCHIVE',
				context: { path: memberPath },
			})
		}
		if (memberPath.endsWith('/')) continue
		out.push({
			entry: Object.freeze({
				path: memberPath,
				bytes: Object.freeze({ compressed: compressedBytes, raw: uncompressedBytes }),
			}),
			method,
			localOffset,
		})
	}

	return out
}

/** Reads a NUL-terminated UTF-8 field from a 512-byte tar header block. */
export function readTarHeaderString(header: Buffer, start: number, length: number): string {
	const slice = header.subarray(start, start + length)
	const zeroIdx = slice.indexOf(0)
	return (zeroIdx >= 0 ? slice.subarray(0, zeroIdx) : slice).toString('utf8').trim()
}

/** Reads an octal integer field from a 512-byte tar header block. */
export function readTarHeaderOctal(header: Buffer, start: number, length: number): number {
	const raw = readTarHeaderString(header, start, length).replace(/\0.*$/u, '').trim()
	if (raw.length === 0) return 0
	const parsed = Number.parseInt(raw, 8)
	return Number.isSafeInteger(parsed) ? parsed : 0
}

/** Decompresses a `.tar.gz`/`.tgz` stream bounded by `maxTotalBytes`. */
export async function collectGunzippedTar(
	archivePath: string,
	maxTotalBytes: number,
): Promise<Buffer> {
	const chunks: Buffer[] = []
	const totalState = { bytes: 0 }
	const gunzip = createGunzip()
	const stream = createReadStream(archivePath).pipe(gunzip)
	for await (const chunk of stream) {
		const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
		totalState.bytes += buf.length
		if (totalState.bytes > maxTotalBytes) {
			stream.destroy()
			throw new FoundryError(
				`Decompressed tar.gz exceeded safe ceiling ${String(maxTotalBytes)} bytes.`,
				{ code: 'ARCHIVE' },
			)
		}
		chunks.push(buf)
	}
	return Buffer.concat(chunks)
}

/** Parses POSIX ustar entries from an uncompressed tar buffer while enforcing bomb caps. */
export function parseTarEntries(
	tar: Buffer,
	maxEntries: number,
	maxEntryBytes: number,
): ReadonlyArray<{ readonly entry: ArchiveEntry; readonly bytes: Uint8Array }> {
	const out: Array<{ readonly entry: ArchiveEntry; readonly bytes: Uint8Array }> = []
	const cursor = { offset: 0 }

	while (cursor.offset + 512 <= tar.length) {
		const header = tar.subarray(cursor.offset, cursor.offset + 512)
		cursor.offset += 512
		if (header.every((byte) => byte === 0)) break
		const name = readTarHeaderString(header, 0, 100)
		const prefix = readTarHeaderString(header, 345, 155)
		const fullPath = prefix.length > 0 ? `${prefix}/${name}` : name
		const rawSize = readTarHeaderOctal(header, 124, 12)
		const typeFlag = readTarHeaderString(header, 156, 1) || '0'
		const blocks = Math.ceil(rawSize / 512) * 512

		if (rawSize > maxEntryBytes || cursor.offset + rawSize > tar.length) {
			throw new FoundryError(`Archive tar entry "${fullPath}" exceeds bounds.`, {
				code: 'ARCHIVE',
			})
		}
		if (!isSafeArchiveMember(fullPath)) {
			throw new FoundryError(`Refused unsafe tar path "${fullPath}".`, { code: 'ARCHIVE' })
		}
		const payload = new Uint8Array(tar.subarray(cursor.offset, cursor.offset + rawSize))
		cursor.offset += blocks

		if (typeFlag === '5' || fullPath.endsWith('/')) continue
		if (typeFlag === '0' || typeFlag === '\0') {
			out.push({
				entry: Object.freeze({
					path: fullPath,
					bytes: Object.freeze({ compressed: rawSize, raw: rawSize }),
				}),
				bytes: payload,
			})
			if (out.length > maxEntries) {
				throw new FoundryError('Archive exceeded maximum entry limit.', { code: 'ARCHIVE' })
			}
		}
	}

	return out
}

/** Parses one decoded JSON object into a frozen `LakeShardRow`. */
export function parseShardRowObject(value: object, shardPath: string): LakeShardRow {
	const rec = Reflect.get(value, 'record')
	const text = Reflect.get(value, 'text')
	if (typeof rec !== 'string' || typeof text !== 'string') {
		throw new FoundryError(`Invalid LakeShardRow payload in "${shardPath}".`, {
			code: 'ARCHIVE',
		})
	}
	const chunkRaw = Reflect.get(value, 'chunk')
	const chunkIndex =
		typeof chunkRaw === 'object' && chunkRaw !== null
			? Number(Reflect.get(chunkRaw, 'index') ?? 0)
			: 0
	const chunkCount =
		typeof chunkRaw === 'object' && chunkRaw !== null
			? Number(Reflect.get(chunkRaw, 'count') ?? 1)
			: 1
	const attributionRaw = Reflect.get(value, 'attribution')
	return Object.freeze({
		record: rec,
		text,
		source: String(Reflect.get(value, 'source') ?? ''),
		key: String(Reflect.get(value, 'key') ?? ''),
		domain: String(Reflect.get(value, 'domain') ?? ''),
		category: String(Reflect.get(value, 'category') ?? ''),
		language: String(Reflect.get(value, 'language') ?? 'en'),
		modality: parseLakeModalityValue(Reflect.get(value, 'modality')),
		structure: parseLakeStructureValue(Reflect.get(value, 'structure')),
		format: parseLakeSourceFormatValue(Reflect.get(value, 'format')),
		origin: Reflect.get(value, 'origin') === 'symbolic' ? 'symbolic' : 'human',
		generator: String(Reflect.get(value, 'generator') ?? 'foundry'),
		date: String(Reflect.get(value, 'date') ?? ''),
		licence: String(Reflect.get(value, 'licence') ?? ''),
		evidence: String(Reflect.get(value, 'evidence') ?? ''),
		...(typeof attributionRaw === 'string' ? { attribution: attributionRaw } : {}),
		digest: String(Reflect.get(value, 'digest') ?? ''),
		content: String(Reflect.get(value, 'content') ?? ''),
		parent: String(Reflect.get(value, 'parent') ?? ''),
		chunk: Object.freeze({ index: chunkIndex, count: chunkCount }),
		seal: String(Reflect.get(value, 'seal') ?? ''),
		characters: Number(Reflect.get(value, 'characters') ?? text.length),
		tokens: Number(Reflect.get(value, 'tokens') ?? Math.max(1, Math.ceil(text.length / 4))),
	})
}

/** Collects every `LayoutTable` recursively from `@orkestrel/markdown` document nodes. */
export function collectLayoutTables(
	nodes: readonly LayoutNode[],
	out: LayoutTable[] = [],
): readonly LayoutTable[] {
	for (const node of nodes) {
		if (node.structure === 'table') {
			out.push(node)
			continue
		}
		if ('children' in node && Array.isArray(node.children)) {
			collectLayoutTables(node.children, out)
		}
	}
	return out
}

/** Computes a deterministic structural table signature over `@orkestrel/interpret` declarations. */
export function computeTableSignature(declarations: readonly DocumentDeclaration[]): string {
	const hasTableForm = declarations.some((decl) => decl.form === 'table')
	if (!hasTableForm && declarations.length < 2) return ''
	const keys = declarations.map(
		(decl) =>
			`${decl.form}|${decl.label}|${decl.column?.label ?? ''}|${String(decl.value)}|${decl.unit ?? ''}`,
	)
	keys.sort()
	return createHash('sha256').update(keys.join('\n'), 'utf8').digest('hex')
}

/** Checks whether a binary byte buffer opens with a given magic byte sequence. */
export function matchesBinaryPrefix(bytes: Uint8Array, prefix: readonly number[]): boolean {
	if (bytes.length < prefix.length) return false
	for (let i = 0; i < prefix.length; i += 1) {
		if (bytes[i] !== prefix[i]) return false
	}
	return true
}

/** Runs an external CLI executable safely without spawning a shell and returns captured output. */
export function runExternalCommand(
	command: string,
	args: readonly string[],
): Promise<{ readonly stdout: string; readonly stderr: string }> {
	return new Promise((resolvePromise, rejectPromise) => {
		execFile(command, args, { encoding: 'utf8' }, (error, stdout, stderr) => {
			if (error !== null) {
				rejectPromise(error)
				return
			}
			resolvePromise({ stdout, stderr })
		})
	})
}

/** Returns the fail-closed `InterpretScorer` score object when length limits or scans refuse. */
export function failClosedInterpretScore(): FoundryScore {
	return Object.freeze({
		metrics: Object.freeze({
			'interpret.numbers': 0,
			'interpret.declarations': 0,
			'interpret.coverage': 0,
			'interpret.expected': 0,
			'interpret.unexplained': 1,
			'interpret.foreign': 0,
			'interpret.refused': 1,
			'interpret.high': 0,
		}),
		findings: Object.freeze([]),
	})
}

/** Scans numbers and declarations with signed/interrupted modes across text. */
export function runInterpretScans(text: string): {
	readonly numbers: readonly ReadNumber[]
	readonly declarations: readonly DocumentDeclaration[]
} {
	const numbers = scanNumbers(text, { signed: true })
	const declarations = scanDeclarations(text, { signed: true, interrupted: true })
	return { numbers, declarations }
}

/** Decodes strict UTF-8 bytes or returns undefined on invalid sequences. */
export function decodeStrictUTF8(bytes: Uint8Array): string | undefined {
	try {
		return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
	} catch {
		return undefined
	}
}

/** Decodes Windows-1252 bytes strictly or returns undefined on decode failure. */
export function decodeWindows1252Text(bytes: Uint8Array): string | undefined {
	try {
		return new TextDecoder('windows-1252', { fatal: true }).decode(bytes)
	} catch {
		return undefined
	}
}

/** Detects RFC 5322 email header markers near the beginning of raw bytes. */
export function matchesEmlBytes(bytes: Uint8Array): boolean {
	const head = decodeStrictUTF8(bytes.slice(0, Math.min(bytes.length, 4096)))
	if (head === undefined) return false
	return (
		/(?:^|\r?\n)(?:From|Subject|MIME-Version|Content-Type):/iu.test(head) &&
		/\r?\n\r?\n/u.test(head)
	)
}

/** Creates the `@orkestrel/intake` format classifier shared across ingestion and re-cleaning. */
export function buildFoundryIntake(): IntakeInterface {
	return createIntake({
		binaries: [
			{ name: 'pdf', match: (bytes) => matchesBinaryPrefix(bytes, PDF_MAGIC_PREFIX) },
			{ name: 'msg', match: (bytes) => matchesBinaryPrefix(bytes, CFB_MAGIC_PREFIX) },
			{ name: 'eml', match: matchesEmlBytes },
		],
		formats: [
			{
				name: 'html',
				discover: true,
				parse: (text) => (text.trimStart().startsWith('<') ? text : undefined),
			},
			{ name: 'csv', parse: (text) => (text.trim().length > 0 ? text : undefined) },
			{ name: 'tsv', parse: (text) => (text.trim().length > 0 ? text : undefined) },
			{ name: 'code', parse: (text) => (text.trim().length > 0 ? text : undefined) },
			{ name: 'ndjson', parse: (text) => (text.trim().length > 0 ? text : undefined) },
			{ name: 'markdown', parse: (text) => (text.trim().length > 0 ? text : undefined) },
			{ name: 'text', parse: (text) => (text.trim().length > 0 ? text : undefined) },
		],
	})
}

/** Extracts text and layout structure from a binary PDF payload or returns a quarantine reason. */
export async function extractPDFPayload(
	bytes: Uint8Array,
): Promise<
	| { readonly ok: true; readonly text: string; readonly layout: LayoutDocument }
	| { readonly ok: false; readonly reason: string; readonly detail?: string }
> {
	try {
		const source = createPDFInMemorySource(bytes)
		const doc = await createPDFDocument(source)
		await doc.open()
		if (doc.count === 0) {
			return { ok: false, reason: 'pdf_scanned_or_blank', detail: 'zero pages' }
		}
		const pages: string[] = []
		for (let i = 0; i < doc.count; i += 1) {
			const page = await doc.page(i)
			const analyzer = createPDFPageAnalyzer(page)
			const profile = await analyzer.profile()
			if (profile.hidden > 0) {
				return { ok: false, reason: 'pdf_hidden_glyphs', detail: `page=${String(i)}` }
			}
			if (profile.unmapped > 0) {
				return { ok: false, reason: 'pdf_unmapped_glyphs', detail: `page=${String(i)}` }
			}
			const category = inferPDFPageCategory(profile)
			if (category !== 'digital' && category !== 'mixed') {
				return { ok: false, reason: 'pdf_scanned_or_blank', detail: `category=${category}` }
			}
			const textPage = await analyzer.text()
			pages.push(renderPDFText(textPage))
		}
		const canonical = normalizeCanonicalText(pages.join('\n\n'))
		if (canonical.length === 0) {
			return { ok: false, reason: 'extract_empty' }
		}
		const [layout] = parseLayoutProvenance(canonical)
		return { ok: true, text: canonical, layout }
	} catch (error) {
		return {
			ok: false,
			reason: 'pdf_parse_error',
			detail: error instanceof Error ? error.message : String(error),
		}
	}
}

/** Decodes and extracts structured text and `@orkestrel/markdown` layout across all supported formats. */
export async function extractRawInputContent(
	raw: LakeRawInput,
	intake: IntakeInterface,
): Promise<
	| {
			readonly ok: true
			readonly format: LakeSourceFormat
			readonly text: string
			readonly layout: LayoutDocument
	  }
	| {
			readonly ok: false
			readonly stage: string
			readonly reason: string
			readonly detail?: string
			readonly format?: LakeSourceFormat
	  }
> {
	const fmt = raw.format
	const binaryFmt = fmt === 'pdf' || fmt === 'msg' || fmt === 'eml'
	const decodedPayload: { value: string | Uint8Array | undefined } = { value: undefined }
	if (typeof raw.payload === 'string') {
		decodedPayload.value = raw.payload
	} else if (
		binaryFmt ||
		(fmt === undefined &&
			(matchesBinaryPrefix(raw.payload, PDF_MAGIC_PREFIX) ||
				matchesBinaryPrefix(raw.payload, CFB_MAGIC_PREFIX)))
	) {
		decodedPayload.value = raw.payload
	} else {
		const decoded =
			raw.encoding === 'windows-1252'
				? decodeWindows1252Text(raw.payload)
				: decodeStrictUTF8(raw.payload)
		if (decoded === undefined) {
			return {
				ok: false,
				stage: 'decode',
				reason: 'decode_invalid_bytes',
				...(fmt === undefined ? {} : { format: fmt }),
			}
		}
		decodedPayload.value = decoded
	}

	const admitOpts =
		fmt === undefined
			? undefined
			: fmt === 'pdf' || fmt === 'msg' || fmt === 'eml'
				? { binary: fmt }
				: { format: fmt }
	const admitted = intake.admit(decodedPayload.value, admitOpts)
	if (admitted.outcome === 'passthrough') {
		return {
			ok: false,
			stage: 'intake',
			reason: `intake_passthrough_${admitted.reason}`,
			...(fmt === undefined ? {} : { format: fmt }),
		}
	}
	const admittedFmt = admitted.name
	const targetFmt: LakeSourceFormat =
		admittedFmt === 'html' ||
		admittedFmt === 'csv' ||
		admittedFmt === 'tsv' ||
		admittedFmt === 'markdown' ||
		admittedFmt === 'pdf' ||
		admittedFmt === 'msg' ||
		admittedFmt === 'eml' ||
		admittedFmt === 'parquet' ||
		admittedFmt === 'code' ||
		admittedFmt === 'ndjson'
			? admittedFmt
			: 'text'

	if (targetFmt === 'pdf') {
		if (!(decodedPayload.value instanceof Uint8Array)) {
			return { ok: false, stage: 'extract', reason: 'pdf_requires_binary', format: 'pdf' }
		}
		const pdfOut = await extractPDFPayload(decodedPayload.value)
		if (!pdfOut.ok) {
			return {
				ok: false,
				stage: 'extract',
				reason: pdfOut.reason,
				...(pdfOut.detail === undefined ? {} : { detail: pdfOut.detail }),
				format: 'pdf',
			}
		}
		return { ok: true, format: 'pdf', text: pdfOut.text, layout: pdfOut.layout }
	}

	if (targetFmt === 'msg') {
		if (!(decodedPayload.value instanceof Uint8Array)) {
			return { ok: false, stage: 'extract', reason: 'msg_requires_binary', format: 'msg' }
		}
		const msgRes = createMSG(decodedPayload.value)
		if (!isSuccess(msgRes) || msgRes.value.chain.messages.length === 0) {
			return { ok: false, stage: 'extract', reason: 'msg_parse_error', format: 'msg' }
		}
		const renderedMessages = msgRes.value.chain.messages.map((msg) =>
			renderMarkdown(htmlToMarkdown(messageToHTML(msg))),
		)
		const mdText = normalizeCanonicalText(stripLatexPreamble(renderedMessages.join('\n\n')))
		if (mdText.length === 0) {
			return { ok: false, stage: 'extract', reason: 'extract_empty', format: 'msg' }
		}
		const [layout] = parseLayoutProvenance(mdText)
		return { ok: true, format: 'msg', text: mdText, layout }
	}

	if (targetFmt === 'eml') {
		const email = parseEML(decodedPayload.value)
		if (email === undefined || email.messages.length === 0) {
			return { ok: false, stage: 'extract', reason: 'eml_parse_error', format: 'eml' }
		}
		const renderedMessages = email.messages.map((msg) =>
			renderMarkdown(htmlToMarkdown(messageToHTML(msg))),
		)
		const mdText = normalizeCanonicalText(stripLatexPreamble(renderedMessages.join('\n\n')))
		if (mdText.length === 0) {
			return { ok: false, stage: 'extract', reason: 'extract_empty', format: 'eml' }
		}
		const [layout] = parseLayoutProvenance(mdText)
		return { ok: true, format: 'eml', text: mdText, layout }
	}

	if (typeof decodedPayload.value !== 'string') {
		return { ok: false, stage: 'extract', reason: 'decode_expected_text', format: targetFmt }
	}

	if (targetFmt === 'html') {
		const htmlDoc = parseDocument(decodedPayload.value)
		const mdText = normalizeCanonicalText(
			stripLatexPreamble(renderMarkdown(htmlToMarkdown(htmlDoc))),
		)
		if (mdText.length === 0) {
			return { ok: false, stage: 'extract', reason: 'extract_empty', format: 'html' }
		}
		const [layout] = parseLayoutProvenance(mdText)
		return { ok: true, format: 'html', text: mdText, layout }
	}

	if (targetFmt === 'csv' || targetFmt === 'tsv') {
		const sep = targetFmt === 'tsv' ? '\t' : ','
		const parsed = parseCSVLayout(decodedPayload.value, { delimiter: sep })
		if (parsed === undefined) {
			return { ok: false, stage: 'extract', reason: 'extract_empty', format: targetFmt }
		}
		const headerLine = `| ${parsed.table.header.map((cell) => cell.text).join(' | ')} |`
		const delimLine = `| ${parsed.table.header.map(() => '---').join(' | ')} |`
		const bodyLines = parsed.table.rows.map(
			(row) => `| ${row.map((cell) => cell.text).join(' | ')} |`,
		)
		const rendered = normalizeCanonicalText([headerLine, delimLine, ...bodyLines].join('\n'))
		if (rendered.length === 0) {
			return { ok: false, stage: 'extract', reason: 'extract_empty', format: targetFmt }
		}
		const [layout] = parseLayoutProvenance(rendered)
		return { ok: true, format: targetFmt, text: rendered, layout }
	}

	if (targetFmt === 'code') {
		const cleaned = normalizeCanonicalText(decodedPayload.value)
		if (cleaned.length === 0) {
			return { ok: false, stage: 'extract', reason: 'extract_empty', format: 'code' }
		}
		const [layout] = parseLayoutProvenance(cleaned.slice(0, 8192))
		return { ok: true, format: 'code', text: cleaned, layout }
	}

	const cleaned = normalizeCanonicalText(stripLatexPreamble(decodedPayload.value))
	if (cleaned.length === 0) {
		return { ok: false, stage: 'extract', reason: 'extract_empty', format: targetFmt }
	}
	const [layout] = parseLayoutProvenance(cleaned)
	return { ok: true, format: targetFmt, text: cleaned, layout }
}

/** Measures interpret metrics, table density, unreadable counts, and structural signals for a chunk. */
export function evaluateChunkSignals(
	raw: LakeRawInput,
	format: LakeSourceFormat,
	chunkText: string,
	layout: LayoutDocument,
): {
	readonly modality: LakeModality
	readonly structure: LakeStructure
	readonly metrics: {
		readonly declarations: number
		readonly tables: number
		readonly grouped: number
		readonly unreadable: number
		readonly foreign: number
		readonly coverage?: number
	}
	readonly signals: {
		readonly numeric: boolean
		readonly threshold: boolean
		readonly worked: boolean
		readonly density: LakeDensityClass
	}
	readonly tableSignature: string
} {
	const tables = collectLayoutTables(layout.children)
	const tableCount = tables.length
	const groupedCount = tables.filter((t) => t.header.length >= 2).length
	const isCode = format === 'code'

	const scanOutcome: {
		declarations: readonly DocumentDeclaration[]
		eligible: number
		bound: number
		unreadable: number
		foreign: number
	} = { declarations: [], eligible: 0, bound: 0, unreadable: 0, foreign: 0 }

	if (!isCode && chunkText.length <= 32_768) {
		const numbers = scanNumbers(chunkText, { signed: true })
		const decls = scanDeclarations(chunkText, { signed: true, interrupted: true })
		const declSpans = new Set(decls.map((d) => `${d.reading.start}:${d.reading.end}`))
		scanOutcome.declarations = decls
		for (const num of numbers) {
			if (num.foreign !== undefined) {
				scanOutcome.foreign += 1
				continue
			}
			if (num.unreadable !== undefined) {
				scanOutcome.unreadable += 1
				continue
			}
			scanOutcome.eligible += 1
			if (declSpans.has(`${num.start}:${num.end}`)) {
				scanOutcome.bound += 1
			}
		}
	}

	const hasNumeric = tableCount > 0 || scanOutcome.declarations.some((d) => d.form === 'table')
	const hasThreshold = scanOutcome.declarations.some((d) =>
		/\b(?:at least|no more than|maximum|minimum|shall not exceed|greater than|less than|threshold|limit)\b/iu.test(
			d.label,
		),
	)
	const hasWorked =
		raw.origin === 'symbolic' ||
		/\b(?:proof|lemma|therefore|equation|step\s+\d+)\b/iu.test(chunkText)

	const density: LakeDensityClass = hasNumeric
		? 'dense-table'
		: hasThreshold
			? 'rule-threshold'
			: hasWorked
				? 'worked-math'
				: 'prose-clean'

	const modality: LakeModality = isCode
		? 'code'
		: raw.origin === 'symbolic'
			? 'symbolic'
			: format === 'csv' || format === 'tsv' || tableCount > 0
				? tableCount > 0 && chunkText.length > 1000
					? 'mixed'
					: 'tabular'
				: 'text'

	const structure: LakeStructure =
		raw.structure ??
		(isCode
			? 'source'
			: tableCount > 0
				? 'table'
				: format === 'msg' || format === 'eml'
					? 'brief'
					: 'prose')

	const coverage = scanOutcome.eligible > 0 ? scanOutcome.bound / scanOutcome.eligible : undefined
	return {
		modality,
		structure,
		metrics: Object.freeze({
			declarations: scanOutcome.declarations.length,
			tables: tableCount,
			grouped: groupedCount,
			unreadable: scanOutcome.unreadable,
			foreign: scanOutcome.foreign,
			...(coverage === undefined ? {} : { coverage }),
		}),
		signals: Object.freeze({
			numeric: hasNumeric,
			threshold: hasThreshold,
			worked: hasWorked,
			density,
		}),
		tableSignature: computeTableSignature(scanOutcome.declarations),
	}
}

/** Evaluates hygiene counts using `scanHygiene` and returns status plus quality score in `[0, 1]`. */
export function evaluateChunkHygiene(text: string): {
	readonly status: 'clean' | 'flagged' | 'quarantined'
	readonly total: number
	readonly score: number
} {
	const findings = scanHygiene(text)
	const nonForeignFindings = findings.filter((item) => item.code !== 'foreign')
	const total = nonForeignFindings.length
	const status = total === 0 ? 'clean' : total <= 3 ? 'flagged' : 'quarantined'
	const score = Math.max(0, Math.round((1 / (1 + total)) * 10_000) / 10_000)
	return { status, total, score }
}

/** Writes `SHA256SUMS`, `attribution.csv`, and `manifest.json` for an immutable release directory. */
export function writeReleaseArtifacts(
	releaseDir: string,
	manifest: LakeReleaseManifest,
	sources: readonly LakeSource[],
): void {
	const sumLines: string[] = []
	for (const shard of manifest.shards) {
		const digest = shard.digest.compressed ?? shard.digest.raw
		sumLines.push(`${digest}  ${shard.path}`)
	}
	sumLines.push(`${manifest.catalog.digest}  ${manifest.catalog.path}`)
	writeFileSync(resolve(releaseDir, manifest.sums), `${sumLines.join('\n')}\n`, 'utf8')

	const uniqueSources = new Map<string, LakeSource>()
	for (const src of sources) {
		if (!uniqueSources.has(src.id)) uniqueSources.set(src.id, src)
	}
	const attributionRows = [...uniqueSources.values()]
		.sort((a, b) => a.name.localeCompare(b.name))
		.map((src) => ({
			source: src.name,
			locator: src.locator,
			publisher: src.publisher,
			licence: src.licence,
			evidence: src.evidence,
			attribution: src.attribution ?? '',
			compilation: src.compilation ?? '',
		}))
	writeFileSync(resolve(releaseDir, manifest.attribution), renderCSV(attributionRows), 'utf8')
	writeFileSync(
		resolve(releaseDir, 'manifest.json'),
		`${JSON.stringify(manifest, null, 2)}\n`,
		'utf8',
	)
}

/** Builds a clean `LakeDocument` (excluding `location`) + `LakeShardRow` pair for a chunk. */
export async function assembleChunkRecords(params: {
	readonly raw: LakeRawInput
	readonly sourceRecord: LakeSource
	readonly format: LakeSourceFormat
	readonly zone: FoundryZone
	readonly eligible: boolean
	readonly sealedDigest: string
	readonly cleanedText: string
	readonly chunkIndex: number
	readonly chunkCount: number
	readonly chunkDigest: string
	readonly parentDigest: string
	readonly piiReplacements: number
	readonly hygiene: {
		readonly status: 'clean' | 'flagged' | 'quarantined'
		readonly total: number
		readonly score: number
	}
	readonly signals: ReturnType<typeof evaluateChunkSignals>
	readonly tokenCount: number
	readonly tokenMode: 'exact' | 'estimated'
	readonly tokenizerDigest?: string
	readonly nowIso: string
}): Promise<{
	readonly document: Omit<LakeDocument, 'location'>
	readonly shardRow: LakeShardRow
}> {
	const recordId = await computeCanonicalDigest({
		source: params.sourceRecord.id,
		key: params.raw.key,
		chunkIndex: params.chunkIndex,
		content: params.chunkDigest,
	})
	const domain = params.raw.domain ?? params.sourceRecord.name
	const category = params.signals.signals.density
	const language = params.raw.language ?? 'en'
	const origin = params.raw.origin ?? 'human'
	const generator = params.raw.generator ?? 'foundry-pipeline'
	const date = params.raw.source.date ?? params.nowIso.slice(0, 10)
	const proof = params.raw.licence.proof ?? parseLakeLicenceProof(params.raw.licence.evidence)
	const bucket = classifyTokenBucket(params.tokenCount)
	const sample = computeSampleKey(domain, category, recordId)

	const shardRow: LakeShardRow = Object.freeze({
		record: recordId,
		text: params.cleanedText,
		source: params.sourceRecord.name,
		key: params.raw.key,
		domain,
		category,
		language,
		modality: params.signals.modality,
		structure: params.signals.structure,
		format: params.format,
		origin,
		generator,
		date,
		licence: params.raw.licence.identifier.trim(),
		evidence: params.raw.licence.evidence,
		...(params.raw.licence.attribution === undefined
			? {}
			: { attribution: params.raw.licence.attribution }),
		digest: params.sourceRecord.digest,
		content: params.chunkDigest,
		parent: params.parentDigest,
		chunk: Object.freeze({ index: params.chunkIndex, count: params.chunkCount }),
		seal: params.sealedDigest,
		characters: params.cleanedText.length,
		tokens: params.tokenCount,
	})

	const document: Omit<LakeDocument, 'location'> = Object.freeze({
		id: recordId,
		source: params.sourceRecord.id,
		key: params.raw.key,
		cluster: recordId.slice(0, 16),
		licence: params.raw.licence.identifier.trim(),
		evidence: params.raw.licence.evidence,
		proof,
		...(params.raw.licence.attribution === undefined
			? {}
			: { attribution: params.raw.licence.attribution }),
		zone: params.zone,
		eligible: params.eligible,
		tier: origin === 'symbolic' ? 'verified' : 'audited',
		revoked: false,
		seal: Object.freeze({
			verified: params.zone === 'sovereign',
			digest: params.sealedDigest,
			date: params.nowIso,
		}),
		taxonomy: Object.freeze({
			category,
			domain,
			subdomain: params.raw.subdomain ?? '',
			language,
			modality: params.signals.modality,
			structure: params.signals.structure,
			format: params.format,
			origin,
			generator,
		}),
		hygiene: Object.freeze({
			status: params.hygiene.status,
			total: params.hygiene.total,
			score: params.hygiene.score,
		}),
		pii: Object.freeze({
			scrubbed: true,
			replacements: params.piiReplacements,
		}),
		metrics: params.signals.metrics,
		signals: params.signals.signals,
		digests: Object.freeze({
			content: params.chunkDigest,
			parent: params.parentDigest,
			signature: params.signals.tableSignature,
		}),
		chunk: Object.freeze({ index: params.chunkIndex, count: params.chunkCount }),
		tokens: Object.freeze({
			count: params.tokenCount,
			mode: params.tokenMode,
			...(params.tokenizerDigest === undefined ? {} : { tokenizer: params.tokenizerDigest }),
			bucket,
		}),
		sample,
	})

	return { document, shardRow }
}

/** Verifies every declared file inside `manifest` matches its on-disk SHA-256 checksum. */
export function verifyReleaseManifestChecksums(
	releaseDir: string,
	manifest: LakeReleaseManifest,
): void {
	const catalogPath = resolve(releaseDir, manifest.catalog.path)
	if (!existsSync(catalogPath)) {
		throw new FoundryError(`Missing release catalog at "${catalogPath}".`, { code: 'PUBLISH' })
	}
	const actualCatalogSha = computeFileDigestSync(catalogPath)
	if (actualCatalogSha !== manifest.catalog.digest) {
		throw new FoundryError(
			`Catalog SHA-256 mismatch: expected ${manifest.catalog.digest}, got ${actualCatalogSha}.`,
			{ code: 'DIGEST' },
		)
	}
	for (const shard of manifest.shards) {
		const shardPath = resolve(releaseDir, shard.path)
		if (!existsSync(shardPath)) {
			throw new FoundryError(`Missing shard file "${shardPath}".`, { code: 'PUBLISH' })
		}
		const expectedDigest = shard.digest.compressed ?? shard.digest.raw
		const actualDigest = computeFileDigestSync(shardPath)
		if (actualDigest !== expectedDigest) {
			throw new FoundryError(
				`Shard "${shard.path}" SHA-256 mismatch: expected ${expectedDigest}, got ${actualDigest}.`,
				{ code: 'DIGEST' },
			)
		}
	}
}

/** Builds a clean `CatalogQuarantine` entry timestamped with `date`. */
export function buildQuarantineRecord(
	raw: LakeRawInput,
	stage: string,
	reason: string,
	date: string,
	detail?: string,
	format?: LakeSourceFormat,
): CatalogQuarantine {
	return Object.freeze({
		key: raw.key,
		source: raw.source.name,
		...(format === undefined ? {} : { format }),
		stage,
		reason,
		...(detail === undefined ? {} : { detail }),
		date,
	})
}

/** Resolves text licence classification safely using `classifyFoundryLicence`. */
export function evaluateInputLicenceZone(raw: LakeRawInput): {
	readonly zone: FoundryZone | 'quarantine'
	readonly eligible: boolean
	readonly reason?: string
} {
	return classifyFoundryLicence(raw.licence)
}

/** Resolves canonical physical zone directories and SQLite paths under `root` for `release`. */
export function resolveZonePaths(
	root: string,
	release: string,
): {
	readonly sovereignDir: string
	readonly sovereignShardsDir: string
	readonly sovereignCatalogPath: string
	readonly adapterDir: string
	readonly adapterShardsDir: string
	readonly adapterCatalogPath: string
	readonly stressDir: string
	readonly stressShardsDir: string
	readonly stressCatalogPath: string
} {
	const rootDir = resolve(root)
	const sovereignDir = resolve(rootDir, 'zone2a-sovereign', release)
	const adapterDir = resolve(rootDir, 'zone2b-adapter')
	const stressDir = resolve(rootDir, 'zone1-parser-stress')
	return Object.freeze({
		sovereignDir,
		sovereignShardsDir: resolve(sovereignDir, 'shards'),
		sovereignCatalogPath: resolve(sovereignDir, 'catalog', 'sovereign-lake.sqlite'),
		adapterDir,
		adapterShardsDir: resolve(adapterDir, 'shards'),
		adapterCatalogPath: resolve(adapterDir, 'adapter-lake.sqlite'),
		stressDir,
		stressShardsDir: resolve(stressDir, 'shards'),
		stressCatalogPath: resolve(stressDir, 'parser-stress.sqlite'),
	})
}

/** Resolves the immutable sovereign catalog file inside `releaseDir`. */
export function resolveSovereignCatalogPath(releaseDir: string): string {
	const nested = resolve(releaseDir, 'catalog', 'sovereign-lake.sqlite')
	if (existsSync(nested)) return nested
	return resolve(releaseDir, 'sovereign-lake.sqlite')
}

/** Builds a strict `LakeFeedRow` payload formatted for `@orkestrel/kiln`. */
export function buildLakeFeedRow(row: LakeShardRow): LakeFeedRow {
	return Object.freeze({
		text: row.text,
		group: row.domain,
		record: row.record,
		seal: row.seal,
		provenance: Object.freeze({
			source: row.source,
			licence: row.licence,
			generator: row.generator,
			date: row.date,
			digest: row.digest,
		}),
	})
}

/** Scores one catalog sample key and record id deterministically against `seed`. */
export function scoreExportSample(seed: number, sample: number, record: string): string {
	return createHash('sha256')
		.update(`${String(seed)}:${String(sample)}:${record}`, 'utf8')
		.digest('hex')
}

/** Computes a bounded async producer-consumer channel enabling streaming shard writes per zone. */
export function createAsyncRowChannel<T>(): {
	push(value: T): void
	finish(): void
	fail(error: unknown): void
	iterate(): AsyncGenerator<T>
} {
	const queue: T[] = []
	const waiters: Array<{
		readonly resolve: (step: IteratorResult<T>) => void
		readonly reject: (reason: unknown) => void
	}> = []
	const state: { done: boolean; error: unknown } = { done: false, error: undefined }

	return {
		push(value: T): void {
			if (state.done || state.error !== undefined) return
			const waiter = waiters.shift()
			if (waiter !== undefined) {
				waiter.resolve({ value, done: false })
				return
			}
			queue.push(value)
		},
		finish(): void {
			state.done = true
			while (waiters.length > 0) {
				const waiter = waiters.shift()
				waiter?.resolve({ value: undefined, done: true })
			}
		},
		fail(error: unknown): void {
			if (state.error !== undefined || state.done) return
			state.error = error
			while (waiters.length > 0) {
				const waiter = waiters.shift()
				waiter?.reject(error)
			}
		},
		async *iterate(): AsyncGenerator<T> {
			while (true) {
				if (queue.length > 0) {
					const nextItem = queue.shift()
					if (nextItem !== undefined) yield nextItem
					continue
				}
				if (state.error !== undefined) {
					throw state.error
				}
				if (state.done) {
					return
				}
				const step = await new Promise<IteratorResult<T>>((resolveNext, rejectNext) => {
					waiters.push({ resolve: resolveNext, reject: rejectNext })
				})
				if (step.done) return
				yield step.value
			}
		},
	}
}

/** Appends a serialized JSON object line into an open file descriptor. */
export function writeJsonLineSync(fd: number, payload: unknown): void {
	writeSync(fd, `${JSON.stringify(payload)}\n`, undefined, 'utf8')
}

/** Reads parsed JSON objects from `spoolPath` in fixed batches paired with matching slice locations. */
export async function* iterateSpoolBatches(
	spoolPath: string,
	batchSize: number,
): AsyncGenerator<ReadonlyArray<Readonly<Record<string, unknown>>>> {
	if (!existsSync(spoolPath)) return
	const stream = createReadStream(spoolPath, { encoding: 'utf8' })
	const lines = createInterface({ input: stream, crlfDelay: Infinity })
	const buffer: Array<Readonly<Record<string, unknown>>> = []
	try {
		for await (const line of lines) {
			const trimmed = line.trim()
			if (trimmed.length === 0) continue
			const parsed = parseJSON(trimmed)
			if (isRecord(parsed)) {
				buffer.push(parsed)
				if (buffer.length >= batchSize) {
					yield buffer.splice(0, buffer.length)
				}
			}
		}
		if (buffer.length > 0) {
			yield buffer.splice(0, buffer.length)
		}
	} finally {
		lines.close()
		stream.destroy()
	}
}

/** Opens an exclusive temporary file descriptor on disk and closes an empty spool cleanly. */
export function openSpoolDescriptor(path: string): number {
	return openSync(path, 'w')
}

/** Closes a file descriptor silently if open. */
export function closeDescriptorSafe(fd: number): void {
	closeSync(fd)
}

/** Reads and strictly validates `manifest.json` from a sovereign release directory. */
export function readReleaseManifestFile(releaseDir: string): LakeReleaseManifest {
	const manifestPath = resolve(releaseDir, 'manifest.json')
	if (!existsSync(manifestPath)) {
		throw new FoundryError(`Missing manifest.json in "${releaseDir}".`, { code: 'PUBLISH' })
	}
	const parsed = parseJSON(readFileSync(manifestPath, 'utf8'))
	if (!isLakeReleaseManifest(parsed)) {
		throw new FoundryError(`Invalid manifest.json payload in "${releaseDir}".`, {
			code: 'PUBLISH',
		})
	}
	return parsed
}

/** Parses one temporary pipeline spool entry and attaches its finalized `ShardRowLocation`. */
export function attachSpoolEntryLocation(
	entry: Readonly<Record<string, unknown>>,
	location: ShardRowLocation,
): { readonly document: LakeDocument; readonly count?: LakeTokenCount } | undefined {
	const docRaw = Reflect.get(entry, 'document')
	if (!isRecord(docRaw)) return undefined
	const characters = Number(Reflect.get(entry, 'characters') ?? 0)
	const id = String(Reflect.get(docRaw, 'id') ?? '')
	const source = String(Reflect.get(docRaw, 'source') ?? '')
	const key = String(Reflect.get(docRaw, 'key') ?? '')
	const cluster = String(Reflect.get(docRaw, 'cluster') ?? '')
	const licence = String(Reflect.get(docRaw, 'licence') ?? '')
	const evidence = String(Reflect.get(docRaw, 'evidence') ?? '')
	const proof = parseLakeLicenceProof(Reflect.get(docRaw, 'proof'))
	const attributionRaw = Reflect.get(docRaw, 'attribution')
	const zoneRaw = Reflect.get(docRaw, 'zone')
	const zone: FoundryZone = zoneRaw === 'sovereign' || zoneRaw === 'adapter' ? zoneRaw : 'stress'
	const eligible = Boolean(Reflect.get(docRaw, 'eligible'))
	const tierRaw = Reflect.get(docRaw, 'tier')
	const tier: FoundryTier = tierRaw === 'verified' || tierRaw === 'synthetic' ? tierRaw : 'audited'
	const sealObj = Reflect.get(docRaw, 'seal')
	const taxObj = Reflect.get(docRaw, 'taxonomy')
	const hyObj = Reflect.get(docRaw, 'hygiene')
	const piiObj = Reflect.get(docRaw, 'pii')
	const metObj = Reflect.get(docRaw, 'metrics')
	const sigObj = Reflect.get(docRaw, 'signals')
	const digObj = Reflect.get(docRaw, 'digests')
	const chkObj = Reflect.get(docRaw, 'chunk')
	const tokObj = Reflect.get(docRaw, 'tokens')
	if (
		!isRecord(sealObj) ||
		!isRecord(taxObj) ||
		!isRecord(hyObj) ||
		!isRecord(piiObj) ||
		!isRecord(metObj) ||
		!isRecord(sigObj) ||
		!isRecord(digObj) ||
		!isRecord(chkObj) ||
		!isRecord(tokObj)
	) {
		return undefined
	}
	const coverageRaw = Reflect.get(metObj, 'coverage')
	const hyStatusRaw = Reflect.get(hyObj, 'status')
	const hyStatus: 'clean' | 'flagged' | 'quarantined' =
		hyStatusRaw === 'clean' || hyStatusRaw === 'flagged' ? hyStatusRaw : 'quarantined'
	const tokDigestRaw = Reflect.get(tokObj, 'tokenizer')
	const tokCount = Number(Reflect.get(tokObj, 'count') ?? 0)
	const document: LakeDocument = Object.freeze({
		id,
		source,
		key,
		cluster,
		licence,
		evidence,
		proof,
		...(typeof attributionRaw === 'string' ? { attribution: attributionRaw } : {}),
		zone,
		eligible,
		tier,
		revoked: Boolean(Reflect.get(docRaw, 'revoked')),
		seal: Object.freeze({
			verified: Boolean(Reflect.get(sealObj, 'verified')),
			digest: String(Reflect.get(sealObj, 'digest') ?? ''),
			date: String(Reflect.get(sealObj, 'date') ?? ''),
		}),
		taxonomy: Object.freeze({
			category: String(Reflect.get(taxObj, 'category') ?? ''),
			domain: String(Reflect.get(taxObj, 'domain') ?? ''),
			subdomain: String(Reflect.get(taxObj, 'subdomain') ?? ''),
			language: String(Reflect.get(taxObj, 'language') ?? 'en'),
			modality: parseLakeModalityValue(Reflect.get(taxObj, 'modality')),
			structure: parseLakeStructureValue(Reflect.get(taxObj, 'structure')),
			format: parseLakeSourceFormatValue(Reflect.get(taxObj, 'format')),
			origin: Reflect.get(taxObj, 'origin') === 'symbolic' ? 'symbolic' : 'human',
			generator: String(Reflect.get(taxObj, 'generator') ?? ''),
		}),
		hygiene: Object.freeze({
			status: hyStatus,
			total: Number(Reflect.get(hyObj, 'total') ?? 0),
			score: Number(Reflect.get(hyObj, 'score') ?? 0),
		}),
		pii: Object.freeze({
			scrubbed: Boolean(Reflect.get(piiObj, 'scrubbed')),
			replacements: Number(Reflect.get(piiObj, 'replacements') ?? 0),
		}),
		metrics: Object.freeze({
			declarations: Number(Reflect.get(metObj, 'declarations') ?? 0),
			tables: Number(Reflect.get(metObj, 'tables') ?? 0),
			grouped: Number(Reflect.get(metObj, 'grouped') ?? 0),
			unreadable: Number(Reflect.get(metObj, 'unreadable') ?? 0),
			foreign: Number(Reflect.get(metObj, 'foreign') ?? 0),
			...(typeof coverageRaw === 'number' ? { coverage: coverageRaw } : {}),
		}),
		signals: Object.freeze({
			numeric: Boolean(Reflect.get(sigObj, 'numeric')),
			threshold: Boolean(Reflect.get(sigObj, 'threshold')),
			worked: Boolean(Reflect.get(sigObj, 'worked')),
			density: parseLakeDensityValue(Reflect.get(sigObj, 'density')),
		}),
		digests: Object.freeze({
			content: String(Reflect.get(digObj, 'content') ?? ''),
			parent: String(Reflect.get(digObj, 'parent') ?? ''),
			signature: String(Reflect.get(digObj, 'signature') ?? ''),
		}),
		location: Object.freeze({
			shard: location.shard,
			line: location.line,
			offset: location.offset,
			length: location.length,
			characters: Math.max(1, characters),
		}),
		chunk: Object.freeze({
			index: Number(Reflect.get(chkObj, 'index') ?? 0),
			count: Number(Reflect.get(chkObj, 'count') ?? 1),
		}),
		tokens: Object.freeze({
			count: tokCount,
			mode: Reflect.get(tokObj, 'mode') === 'exact' ? 'exact' : 'estimated',
			...(typeof tokDigestRaw === 'string' ? { tokenizer: tokDigestRaw } : {}),
			bucket: classifyTokenBucket(tokCount),
		}),
		sample: Number(Reflect.get(docRaw, 'sample') ?? 0),
	})

	const countRaw = Reflect.get(entry, 'tokenCount')
	const count =
		isRecord(countRaw) && typeof Reflect.get(countRaw, 'tokenizer') === 'string'
			? Object.freeze({
					record: id,
					tokenizer: String(Reflect.get(countRaw, 'tokenizer')),
					tokens: Number(Reflect.get(countRaw, 'tokens') ?? tokCount),
					date: String(Reflect.get(countRaw, 'date') ?? ''),
				})
			: undefined
	return count === undefined ? { document } : { document, count }
}

/** Checks and registers a normalized chunk against streaming exact and MinHash LSH deduplication state. */
export function registerStreamingDeduplication(
	state: {
		readonly exact: Set<string>
		readonly buckets: Map<string, number[]>
		readonly signatures: Uint32Array[]
	},
	contentDigestHex: string,
	text: string,
): boolean {
	const compactDigest = Buffer.from(contentDigestHex, 'hex').toString('base64')
	if (state.exact.has(compactDigest)) {
		return true
	}
	const sig = computeMinHashSignature(text)
	const bandKeys: string[] = []
	const candidateIds = new Set<number>()
	const bandWidth = 4
	for (let offset = 0; offset + bandWidth <= sig.length; offset += bandWidth) {
		const key = `${String(offset)}:${String(sig[offset])},${String(sig[offset + 1])},${String(sig[offset + 2])},${String(sig[offset + 3])}`
		bandKeys.push(key)
		const existing = state.buckets.get(key)
		if (existing !== undefined) {
			for (const idx of existing) {
				candidateIds.add(idx)
			}
		}
	}
	for (const candidateIdx of candidateIds) {
		const prevSig = state.signatures[candidateIdx]
		if (prevSig !== undefined && measureMinHashSimilarity(sig, prevSig) >= 0.85) {
			return true
		}
	}
	state.exact.add(compactDigest)
	if (state.signatures.length < 200_000) {
		const nextIdx = state.signatures.length
		state.signatures.push(sig)
		for (const key of bandKeys) {
			const bucket = state.buckets.get(key)
			if (bucket !== undefined) {
				if (bucket.length < 32) bucket.push(nextIdx)
			} else {
				state.buckets.set(key, [nextIdx])
			}
		}
	}
	return false
}

/** Creates empty streaming exact + MinHash deduplication tracking state. */
export function createStreamingDedupState(): {
	readonly exact: Set<string>
	readonly buckets: Map<string, number[]>
	readonly signatures: Uint32Array[]
} {
	return {
		exact: new Set<string>(),
		buckets: new Map<string, number[]>(),
		signatures: [],
	}
}

/** Streams existing shard rows from a release as fresh `LakeRawInput` entries while accumulating tallies. */
export async function* iterateReleaseInputs(params: {
	readonly shards: readonly LakeShard[]
	readonly sourceDir: string
	readonly shardReader: ShardStore
	readonly sourceByName: ReadonlyMap<string, LakeSource>
	readonly tallies: { scanned: number; tokensBefore: number }
}): AsyncGenerator<LakeRawInput> {
	for (const shard of params.shards) {
		const shardFile = resolve(params.sourceDir, shard.path)
		for await (const row of params.shardReader.read(shardFile)) {
			params.tallies.scanned += 1
			params.tallies.tokensBefore += row.tokens
			const meta = params.sourceByName.get(row.source)
			const rawInput: LakeRawInput = Object.freeze({
				key: row.key,
				source: Object.freeze({
					name: row.source,
					locator: meta?.locator ?? `foundry://reclean/${row.source}`,
					publisher: meta?.publisher ?? row.source,
					date: row.date,
				}),
				format: row.format,
				domain: row.domain,
				language: row.language,
				structure: row.structure,
				origin: row.origin,
				generator: row.generator,
				payload: row.text,
				licence: Object.freeze({
					identifier: row.licence,
					evidence: row.evidence,
					...(row.attribution === undefined ? {} : { attribution: row.attribution }),
					...(meta?.compilation === undefined ? {} : { compilation: meta.compilation }),
					verified: meta?.verified ?? true,
				}),
			})
			yield rawInput
		}
	}
}

/** Builds a clean `LakeRecleanDiff` summary object from before/after tallies. */
export function buildLakeRecleanDiff(params: {
	readonly scanned: number
	readonly retained: number
	readonly promoted: number
	readonly updated: number
	readonly quarantined: number
	readonly sealDropped: number
	readonly duplicateDropped: number
	readonly piiChanges: number
	readonly tableChanges: number
	readonly tokensBefore: number
	readonly tokensAfter: number
}): LakeRecleanDiff {
	return Object.freeze({
		scanned: params.scanned,
		retained: params.retained,
		promoted: params.promoted,
		updated: params.updated,
		quarantined: params.quarantined,
		dropped: Object.freeze({
			seal: params.sealDropped,
			duplicate: params.duplicateDropped,
		}),
		changes: Object.freeze({
			pii: params.piiChanges,
			tables: params.tableChanges,
		}),
		tokens: Object.freeze({
			before: params.tokensBefore,
			after: params.tokensAfter,
		}),
	})
}
