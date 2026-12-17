import type { IntakeInterface } from '@orkestrel/intake'
import type { DocumentDeclaration, ReadNumber } from '@orkestrel/interpret'
import type { LayoutDocument, LayoutNode, LayoutTable } from '@orkestrel/markdown'
import type { Digest } from '@orkestrel/infer'
import type { SQLiteDatabaseInterface, SQLiteRow, SQLiteValue } from '@orkestrel/sqlite'
import type {
	FoundryScore,
	FoundryZone,
	LakeDensityClass,
	LakeDocument,
	LakeFeedRow,
	LakeModality,
	LakeRecleanDiff,
	LakeReleaseManifest,
	LakeShard,
	LakeShardRow,
	LakeSource,
	LakeSourceFormat,
	LakeStructure,
	LakeTokenCount,
} from '@src/core'
import type {
	AsyncRowChannel,
	CatalogQuarantine,
	CatalogQuery,
	ExportScratchIndex,
	LakeParquetFunction,
	LakeRawInput,
	PublishSeenIndex,
	RecleanScratchIndex,
	SealGuardInterface,
	ShardRowLocation,
	ShardStoreInterface,
	SourceAccumulatorInterface,
	StreamingDedupIndex,
	TarArchiveItem,
	ZipCentralEntry,
	ZoneWorkspacePaths,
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
import { createNDJSONParser } from '@orkestrel/ndjson'
import {
	createPDFDocument,
	createPDFInMemorySource,
	createPDFPageAnalyzer,
	inferPDFPageCategory,
	renderPDFText,
} from '@orkestrel/pdf'
import { createSQLiteDatabase } from '@orkestrel/sqlite'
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
	realpathSync,
	statSync,
	writeFileSync,
	writeSync,
} from 'node:fs'
import { isAbsolute, relative, resolve } from 'node:path'
import { PassThrough } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { crc32, createGunzip } from 'node:zlib'
import {
	classifyTokenBucket,
	computeCanonicalDigest,
	computeSampleKey,
	FOUNDRY_ADAPTER_LICENCES,
	FOUNDRY_APPLICATION_IDS,
	FOUNDRY_CHUNK_CHAR_LIMIT,
	FOUNDRY_EVALUATION_LICENCES,
	FOUNDRY_SOVEREIGN_LICENCES,
	FoundryError,
	isFoundryDigestString,
	isLakeReleaseManifest,
	isSafeRelativeManifestPath,
	measureMinHashSimilarity,
	normalizeCanonicalText,
	scanHygiene,
	stripLatexPreamble,
} from '@src/core'
import {
	CFB_MAGIC_PREFIX,
	DEFAULT_CATALOG_BATCH_LIMIT,
	DEFAULT_CHANNEL_HIGH_WATER,
	DEFAULT_DIGEST_CHUNK_BYTES,
	DEFAULT_MINHASH_BAND_WIDTH,
	DEFAULT_MINHASH_THRESHOLD,
	DEFAULT_SEAL_BLOOM_BYTES,
	DEFAULT_SEAL_BLOOM_SEED_LABEL,
	PDF_MAGIC_PREFIX,
	SEAL_IGNORED_METADATA_KEYS,
	TAR_BLOCK_BYTES,
	ZIP_CENTRAL_SIGNATURE,
	ZIP_EOCD_SIGNATURE,
	ZIP64_EOCD_LOCATOR_SIGNATURE,
	ZIP64_EOCD_SIGNATURE,
	ZIP64_EXTRA_ID,
} from './constants.js'
import {
	parseFoundryOriginValue,
	parseFoundryTierValue,
	parseFoundryZoneValue,
	parseHygieneStatusValue,
	parseLakeBucketValue,
	parseLakeDensityValue,
	parseLakeLicenceProof,
	parseLakeModalityValue,
	parseLakeSourceFormatValue,
	parseLakeStructureValue,
	parsePAXHeaderRecords,
	parseShardCompressionValue,
	parseTarHeaderBlock,
	parseTokenModeValue,
} from './parsers.js'
import { isSafeArchiveMember } from './validators.js'

/** Formats string literals into an SQLite `IN (...)` clause list. */
export function buildSQLStringList(values: readonly string[]): string {
	return values.map((entry) => `'${entry}'`).join(', ')
}

/** Constructs zone-isolated SQLite DDL with strict provenance, licence, and attribution checks. */
export function buildZoneCatalogDDL(zone: FoundryZone): string {
	const sovereignList = buildSQLStringList(FOUNDRY_SOVEREIGN_LICENCES)
	const adapterAndSovereignList = buildSQLStringList([
		...FOUNDRY_SOVEREIGN_LICENCES,
		...FOUNDRY_ADAPTER_LICENCES,
	])
	const waivedAttributionList = buildSQLStringList(
		zone === 'stress'
			? ['CC0-1.0', 'Unlicense', 'LicenseRef-US-Gov-PD', ...FOUNDRY_EVALUATION_LICENCES]
			: ['CC0-1.0', 'Unlicense', 'LicenseRef-US-Gov-PD'],
	)
	const statuteClause =
		"(lower(evidence) LIKE '%17 u.s.c. 105%' OR lower(evidence) LIKE '%17 u.s.c. § 105%' OR lower(evidence) LIKE '%17 u.s.c. §105%' OR lower(evidence) LIKE '%17 u.s.c. s. 105%' OR lower(evidence) LIKE '%17 u.s.c. s.105%' OR lower(evidence) LIKE '%17 u.s.c.105%')"
	const attributionClause = `licence IN (${waivedAttributionList}) OR (attribution IS NOT NULL AND length(trim(attribution)) > 0)`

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
			CHECK (licence != 'LicenseRef-US-Gov-PD' OR ${statuteClause}),
			CHECK (${attributionClause})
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
			CHECK (licence != 'US-Gov-PD'),
			CHECK (licence != 'LicenseRef-US-Gov-PD' OR ${statuteClause}),
			CHECK (${attributionClause}),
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
		CREATE INDEX IF NOT EXISTS idx_records_sample ON records (sample_key, id) WHERE eligible = 1 AND revoked = 0;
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

/** Reads a required string column value from an SQLite row map. */
export function readSQLiteString(row: SQLiteRow | undefined, key: string, fallback = ''): string {
	const raw = row?.[key]
	return typeof raw === 'string' ? raw : fallback
}

/** Reads an optional string column value from an SQLite row map. */
export function readSQLiteOptionalString(
	row: SQLiteRow | undefined,
	key: string,
): string | undefined {
	const raw = row?.[key]
	return typeof raw === 'string' ? raw : undefined
}

/** Reads a finite numeric column value from an SQLite row map. */
export function readSQLiteNumber(row: SQLiteRow | undefined, key: string, fallback = 0): number {
	const raw = row?.[key]
	return typeof raw === 'number' && Number.isFinite(raw) ? raw : fallback
}

/** Reads an optional numeric column value from an SQLite row map. */
export function readSQLiteOptionalNumber(
	row: SQLiteRow | undefined,
	key: string,
): number | undefined {
	const raw = row?.[key]
	return typeof raw === 'number' && Number.isFinite(raw) ? raw : undefined
}

/** Converts one `sources` SQLite row into a frozen `LakeSource` object. */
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

/** Converts one `shards` SQLite row into a frozen `LakeShard` descriptor. */
export function rowToLakeShard(row: SQLiteRow): LakeShard {
	const compressedDigest = readSQLiteOptionalString(row, 'sha256_compressed')
	return Object.freeze({
		id: readSQLiteString(row, 'id'),
		release: readSQLiteString(row, 'release'),
		zone: parseFoundryZoneValue(row['zone']),
		path: readSQLiteString(row, 'path'),
		compression: parseShardCompressionValue(row['compression']),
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

/** Converts one `records` SQLite row into a frozen `LakeDocument` model. */
export function rowToLakeDocument(row: SQLiteRow): LakeDocument {
	const parent = readSQLiteOptionalString(row, 'parent')
	const attribution = readSQLiteOptionalString(row, 'attribution')
	const coverage = readSQLiteOptionalNumber(row, 'interpret_coverage')
	const tokenizer = readSQLiteOptionalString(row, 'tokenizer')
	return Object.freeze({
		id: readSQLiteString(row, 'id'),
		...(parent === undefined ? {} : { parent }),
		source: readSQLiteString(row, 'source'),
		key: readSQLiteString(row, 'key'),
		cluster: readSQLiteString(row, 'cluster'),
		licence: readSQLiteString(row, 'licence'),
		evidence: readSQLiteString(row, 'evidence'),
		proof: parseLakeLicenceProof(row['proof']),
		...(attribution === undefined ? {} : { attribution }),
		zone: parseFoundryZoneValue(row['zone']),
		eligible: readSQLiteNumber(row, 'eligible') === 1,
		tier: parseFoundryTierValue(row['tier']),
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
			modality: parseLakeModalityValue(row['modality']),
			structure: parseLakeStructureValue(row['structure']),
			format: parseLakeSourceFormatValue(row['format']),
			origin: parseFoundryOriginValue(row['origin']),
			generator: readSQLiteString(row, 'generator'),
		}),
		hygiene: Object.freeze({
			status: parseHygieneStatusValue(row['hygiene_status']),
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
			density: parseLakeDensityValue(row['density']),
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
			mode: parseTokenModeValue(row['token_mode']),
			...(tokenizer === undefined ? {} : { tokenizer }),
			bucket: parseLakeBucketValue(row['token_bucket']),
		}),
		sample: readSQLiteNumber(row, 'sample_key'),
	})
}

/** Builds a parameterized `SELECT` statement over `records` with strict limit and index alignment. */
export function buildCatalogQuerySQL(
	filter: CatalogQuery,
	zone: FoundryZone = 'sovereign',
): {
	readonly sql: string
	readonly params: readonly SQLiteValue[]
} {
	if (
		filter.limit !== undefined &&
		(!isSafeInteger(filter.limit) || filter.limit < 1 || filter.limit > DEFAULT_CATALOG_BATCH_LIMIT)
	) {
		throw new FoundryError('Catalog query limit must be a positive safe integer.', {
			code: 'CATALOG',
		})
	}
	if (filter.offset !== undefined && (!isSafeInteger(filter.offset) || filter.offset < 0)) {
		throw new FoundryError('Catalog query offset must be a non-negative safe integer.', {
			code: 'CATALOG',
		})
	}
	if (filter.ceiling !== undefined && (!isSafeInteger(filter.ceiling) || filter.ceiling < 0)) {
		throw new FoundryError('Catalog query ceiling must be a non-negative safe integer.', {
			code: 'CATALOG',
		})
	}
	const clauses: string[] = []
	const params: SQLiteValue[] = []
	if (zone === 'sovereign') {
		clauses.push('eligible = 1')
	}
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
		filter.limit !== undefined
			? `LIMIT ${String(filter.limit)}`
			: filter.offset !== undefined
				? 'LIMIT -1'
				: ''
	const offsetSql = filter.offset !== undefined ? `OFFSET ${String(filter.offset)}` : ''
	return {
		sql: `SELECT * FROM records ${whereSql} ORDER BY sample_key ASC, id ASC ${limitSql} ${offsetSql}`.trim(),
		params,
	}
}

/** Builds a lean projection query against the `trainable` sovereign view for curriculum export. */
export function buildExportProjectionSQL(filter: CatalogQuery): {
	readonly sql: string
	readonly params: readonly SQLiteValue[]
} {
	if (
		filter.limit !== undefined &&
		(!isSafeInteger(filter.limit) || filter.limit < 1 || filter.limit > DEFAULT_CATALOG_BATCH_LIMIT)
	) {
		throw new FoundryError('Export query limit must be a positive safe integer.', {
			code: 'CATALOG',
		})
	}
	if (filter.offset !== undefined && (!isSafeInteger(filter.offset) || filter.offset < 0)) {
		throw new FoundryError('Export query offset must be a non-negative safe integer.', {
			code: 'CATALOG',
		})
	}
	if (filter.ceiling !== undefined && (!isSafeInteger(filter.ceiling) || filter.ceiling < 0)) {
		throw new FoundryError('Export query ceiling must be a non-negative safe integer.', {
			code: 'CATALOG',
		})
	}
	const clauses: string[] = []
	const params: SQLiteValue[] = []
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
		filter.limit !== undefined
			? `LIMIT ${String(filter.limit)}`
			: filter.offset !== undefined
				? 'LIMIT -1'
				: ''
	const offsetSql = filter.offset !== undefined ? `OFFSET ${String(filter.offset)}` : ''
	return {
		sql: `SELECT id, shard, sample_key, token_count, content_sha256 FROM trainable ${whereSql} ORDER BY sample_key ASC, id ASC ${limitSql} ${offsetSql}`.trim(),
		params,
	}
}

/** Computes a keyed HMAC-SHA256 hex digest over UTF-8 text using the local workstation seal key. */
export function computeKeyedHmac(key: Uint8Array, value: string): string {
	return createHmac('sha256', key).update(value, 'utf8').digest('hex')
}

/** Computes a keyed HMAC-SHA256 hex digest over raw binary bytes using the local workstation seal key. */
export function computeKeyedBufferHmac(key: Uint8Array, data: Uint8Array): string {
	return createHmac('sha256', key).update(data).digest('hex')
}

/** Streams a local file in fixed 1 MiB chunks to compute its SHA-256 digest without 2 GiB caps. */
export function computeFileDigestSync(filePath: string): string {
	const hash = createHash('sha256')
	const chunk = Buffer.allocUnsafe(DEFAULT_DIGEST_CHUNK_BYTES)
	const fd = openSync(filePath, 'r')
	try {
		while (true) {
			const bytesRead = readSync(fd, chunk, 0, chunk.length, null)
			if (bytesRead === 0) break
			hash.update(chunk.subarray(0, bytesRead))
		}
		return hash.digest('hex')
	} finally {
		closeSync(fd)
	}
}

/** Derives four 32-bit keyed Bloom hash seeds once per vault key using HMAC-SHA256. */
export function deriveSealBloomSeeds(key: Uint8Array): readonly [number, number, number, number] {
	const derived = createHmac('sha256', key).update(DEFAULT_SEAL_BLOOM_SEED_LABEL, 'utf8').digest()
	return Object.freeze([
		derived.readUInt32LE(0),
		derived.readUInt32LE(4),
		derived.readUInt32LE(8),
		derived.readUInt32LE(12),
	])
}

/** Computes two keyed 32-bit bit indices for a normalized word pair without crypto allocations. */
export function hashSealBloomPair(
	seeds: readonly [number, number, number, number],
	firstWord: string,
	secondWord: string,
	bitCount: number,
): readonly [number, number] {
	const state = { h1: seeds[0] ^ 0x9e3779b9, h2: seeds[1] ^ 0x85ebca6b }
	const c1 = { idx: 0 }
	while (c1.idx < firstWord.length) {
		const code = firstWord.charCodeAt(c1.idx)
		state.h1 = Math.imul(state.h1 ^ code, 0x01000193) >>> 0
		state.h2 = Math.imul(state.h2 ^ (code + seeds[2]), 0x85ebca6b) >>> 0
		c1.idx += 1
	}
	state.h1 = Math.imul(state.h1 ^ 0xff, 0x01000193) >>> 0
	state.h2 = Math.imul(state.h2 ^ 0x55, 0xc2b2ae35) >>> 0
	const c2 = { idx: 0 }
	while (c2.idx < secondWord.length) {
		const code = secondWord.charCodeAt(c2.idx)
		state.h1 = Math.imul(state.h1 ^ (code + seeds[3]), 0x01000193) >>> 0
		state.h2 = Math.imul(state.h2 ^ code, 0x27d4eb2f) >>> 0
		c2.idx += 1
	}
	state.h1 ^= state.h1 >>> 16
	state.h2 ^= state.h2 >>> 15
	return Object.freeze([(state.h1 >>> 0) % bitCount, (state.h2 >>> 0) % bitCount])
}

/** Marks a normalized 2-word shingle prefix in the keyed Bloom filter. */
export function setSealBloomBit(
	bloom: Uint8Array,
	keyOrSeeds: Uint8Array | readonly [number, number, number, number],
	firstWord: string,
	secondWord: string,
): void {
	const seeds = keyOrSeeds instanceof Uint8Array ? deriveSealBloomSeeds(keyOrSeeds) : keyOrSeeds
	const [h1, h2] = hashSealBloomPair(seeds, firstWord, secondWord, bloom.length * 8)
	bloom[h1 >>> 3] = (bloom[h1 >>> 3] ?? 0) | (1 << (h1 & 7))
	bloom[h2 >>> 3] = (bloom[h2 >>> 3] ?? 0) | (1 << (h2 & 7))
}

/** Checks whether a normalized 2-word prefix matches the keyed Bloom filter bits. */
export function matchesSealBloomBit(
	bloom: Uint8Array,
	keyOrSeeds: Uint8Array | readonly [number, number, number, number],
	firstWord: string,
	secondWord: string,
): boolean {
	const seeds = keyOrSeeds instanceof Uint8Array ? deriveSealBloomSeeds(keyOrSeeds) : keyOrSeeds
	const [h1, h2] = hashSealBloomPair(seeds, firstWord, secondWord, bloom.length * 8)
	return (
		((bloom[h1 >>> 3] ?? 0) & (1 << (h1 & 7))) !== 0 &&
		((bloom[h2 >>> 3] ?? 0) & (1 << (h2 & 7))) !== 0
	)
}

/** Normalizes a ticker symbol, dotted share class, or numeric SEC CIK into canonical entity tokens. */
export function normalizeSealEntity(rawEntity: string): string {
	const trimmed = rawEntity.trim().toLowerCase()
	if (trimmed.length === 0) return ''
	const cikMatch = /^cik[-_:\s]*0*(\d{1,10})$/iu.exec(trimmed)
	if (cikMatch !== null) {
		const digits = (cikMatch[1] ?? '').replace(/^0+/u, '')
		return `cik:${digits.length === 0 ? '0' : digits}`
	}
	if (/^\d{4,10}$/u.test(trimmed)) {
		const digits = trimmed.replace(/^0+/u, '')
		return `cik:${digits.length === 0 ? '0' : digits}`
	}
	return trimmed
}

/** Extracts normalized alphanumeric tickers, dotted share classes, and SEC CIK tokens from text. */
export function extractSealEntityCandidates(text: string): readonly string[] {
	const out = new Set<string>()
	const tokenPattern = /[A-Za-z0-9]+(?:[._-][A-Za-z0-9]+)*/gu
	for (const match of text.matchAll(tokenPattern)) {
		const token = match[0].toLowerCase()
		out.add(token)
		if (/^\d{4,10}$/u.test(token)) {
			const digits = token.replace(/^0+/u, '')
			out.add(`cik:${digits.length === 0 ? '0' : digits}`)
		}
	}
	const cikPattern = /\bcik[-_:\s]*0*(\d{1,10})\b/giu
	for (const match of text.matchAll(cikPattern)) {
		const digits = (match[1] ?? '').replace(/^0+/u, '')
		out.add(`cik:${digits.length === 0 ? '0' : digits}`)
	}
	return [...out]
}

/** Walks nested objects and arrays recursively to extract sealed record text payloads safely. */
export function extractSealedRecordStrings(
	record: unknown,
	out: string[],
	seen: WeakSet<object> = new WeakSet(),
	depth = 0,
): void {
	if (depth > 32) return
	if (isString(record)) {
		if (record.trim().length > 0) out.push(record)
		return
	}
	if (isArray(record)) {
		if (seen.has(record)) return
		seen.add(record)
		for (const item of record) {
			extractSealedRecordStrings(item, out, seen, depth + 1)
		}
		return
	}
	if (!isRecord(record) || seen.has(record)) return
	seen.add(record)
	const primaryKeys = [
		'text',
		'prompt',
		'completion',
		'context',
		'question',
		'answer',
		'raw',
		'body',
		'content',
		'passage',
		'response',
		'input',
		'output',
		'instruction',
	]
	const primaryParts: string[] = []
	for (const key of primaryKeys) {
		const val = record[key]
		if (isString(val) && val.trim().length > 0) {
			primaryParts.push(val)
		}
	}
	if (primaryParts.length > 0) {
		out.push(primaryParts.join('\n'))
	}
	const singlePrimary = primaryParts.length === 1 ? primaryParts[0] : undefined
	for (const [key, value] of Object.entries(record)) {
		if (isArray(value) || isRecord(value)) {
			extractSealedRecordStrings(value, out, seen, depth + 1)
			continue
		}
		if (
			isString(value) &&
			value.trim().length >= 3 &&
			!SEAL_IGNORED_METADATA_KEYS.has(key) &&
			value !== singlePrimary
		) {
			out.push(value)
		}
	}
}

/** Collects candidate text payloads from JSON, nested JSON, NDJSON, or plain-text sealed suites. */
export function collectSealedFileTexts(filePath: string): readonly string[] {
	const raw = readFileSync(filePath, 'utf8').trim()
	if (raw.length === 0) return []
	const texts: string[] = []
	if (raw.startsWith('[') || raw.startsWith('{')) {
		try {
			const parsed = parseJSON(raw)
			if (isArray(parsed) || isRecord(parsed)) {
				extractSealedRecordStrings(parsed, texts)
				if (texts.length > 0) return texts
			}
		} catch {
			// Multi-line NDJSON objects start with `{` yet parse line-by-line rather than as one document.
		}
	}
	const parser = createNDJSONParser({ strict: false })
	for (const line of raw.split(/\r?\n/u)) {
		const trimmed = line.trim()
		if (trimmed.length === 0) continue
		if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
			try {
				const parsed = parseJSON(trimmed)
				const prevLen = texts.length
				extractSealedRecordStrings(parsed, texts)
				if (texts.length === prevLen) texts.push(trimmed)
			} catch {
				const parsedLines = parser.parse(`${trimmed}\n`)
				for (const item of parsedLines) {
					extractSealedRecordStrings(item, texts)
				}
			}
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
			windows_json TEXT NOT NULL,
			bloom_bytes INTEGER NOT NULL,
			normalizer_version INTEGER NOT NULL,
			key_check_hmac TEXT NOT NULL,
			bloom_hmac TEXT NOT NULL,
			bloom BLOB NOT NULL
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

/** Verifies isolated read-only vault identity and tables without issuing DDL or PRAGMA writes. */
export function verifySealVaultSchema(db: SQLiteDatabaseInterface): void {
	const databases = db.prepare('PRAGMA database_list').all()
	if (databases.length !== 1) {
		throw new FoundryError(`Seal vault refused ${databases.length} attached databases.`, {
			code: 'SEAL',
		})
	}
	const appRow = db.prepare('PRAGMA application_id').get()
	const current = readSQLiteNumber(appRow, 'application_id')
	if (current !== FOUNDRY_APPLICATION_IDS.seal) {
		throw new FoundryError(
			`Seal vault read-only check failed: expected application_id ${FOUNDRY_APPLICATION_IDS.seal}, got ${current}.`,
			{ code: 'SEAL' },
		)
	}
	const tables = db
		.prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
		.all()
		.map((row) => readSQLiteString(row, 'name'))
	const requiredTables = [
		'seal_snapshot',
		'sealed_file_digests',
		'sealed_record_hmacs',
		'sealed_shingle_hmacs',
		'sealed_entity_hmacs',
	]
	for (const table of requiredTables) {
		if (!tables.includes(table)) {
			throw new FoundryError(`Seal vault missing required table "${table}".`, { code: 'SEAL' })
		}
	}
}

/** Allocates a clean zeroed prefix Bloom filter buffer of size `DEFAULT_SEAL_BLOOM_BYTES`. */
export function createEmptySealBloom(): Uint8Array {
	return new Uint8Array(DEFAULT_SEAL_BLOOM_BYTES)
}

/** Computes unsigned IEEE CRC-32 checksum over raw archive entry bytes. */
export function computeArchiveCRC32(bytes: Uint8Array): number {
	return crc32(bytes) >>> 0
}

/** Locates the ZIP End-of-Central-Directory signature inside a trailing file buffer. */
export function findZipEndOffset(tail: Buffer): number {
	const cursor = { offset: tail.length - 22 }
	while (cursor.offset >= 0) {
		if (tail.readUInt32LE(cursor.offset) === ZIP_EOCD_SIGNATURE) {
			return cursor.offset
		}
		cursor.offset -= 1
	}
	return -1
}

/** Reads ZIP64 64-bit size and offset overrides from an extended information extra field. */
export function readZip64ExtraField(
	extra: Buffer,
	raw32: number,
	compressed32: number,
	offset32: number,
): { readonly raw: number; readonly compressed: number; readonly offset: number } {
	const state = { raw: raw32, compressed: compressed32, offset: offset32 }
	const cursor = { pos: 0 }
	while (cursor.pos + 4 <= extra.length) {
		const headerId = extra.readUInt16LE(cursor.pos)
		const dataLen = extra.readUInt16LE(cursor.pos + 2)
		cursor.pos += 4
		if (cursor.pos + dataLen > extra.length) break
		if (headerId === ZIP64_EXTRA_ID) {
			const fieldCursor = { offset: cursor.pos }
			if (raw32 === 0xffff_ffff && fieldCursor.offset + 8 <= cursor.pos + dataLen) {
				state.raw = Number(extra.readBigUInt64LE(fieldCursor.offset))
				fieldCursor.offset += 8
			}
			if (compressed32 === 0xffff_ffff && fieldCursor.offset + 8 <= cursor.pos + dataLen) {
				state.compressed = Number(extra.readBigUInt64LE(fieldCursor.offset))
				fieldCursor.offset += 8
			}
			if (offset32 === 0xffff_ffff && fieldCursor.offset + 8 <= cursor.pos + dataLen) {
				state.offset = Number(extra.readBigUInt64LE(fieldCursor.offset))
			}
			if (
				!Number.isSafeInteger(state.raw) ||
				!Number.isSafeInteger(state.compressed) ||
				!Number.isSafeInteger(state.offset)
			) {
				throw new FoundryError('ZIP64 size or offset exceeded safe integer bounds.', {
					code: 'ARCHIVE',
				})
			}
			return state
		}
		cursor.pos += dataLen
	}
	if (raw32 === 0xffff_ffff || compressed32 === 0xffff_ffff || offset32 === 0xffff_ffff) {
		throw new FoundryError('ZIP entry uses 0xFFFFFFFF sentinel without ZIP64 extra field.', {
			code: 'ARCHIVE',
		})
	}
	return state
}

/** Reads ZIP and ZIP64 central directory headers strictly bounded before allocation. */
export function readZipCentralDirectory(
	fd: number,
	fileSize: number,
	maxEntries: number,
	maxTotalBytes: number,
): readonly ZipCentralEntry[] {
	const tailLength = Math.min(fileSize, 65_557)
	if (tailLength < 22) {
		throw new FoundryError('Archive smaller than minimum ZIP end-of-central-directory size.', {
			code: 'ARCHIVE',
		})
	}
	const tail = Buffer.allocUnsafe(tailLength)
	const tailRead = readSync(fd, tail, 0, tailLength, fileSize - tailLength)
	if (tailRead !== tailLength) {
		throw new FoundryError('Truncated ZIP tail read.', { code: 'ARCHIVE' })
	}
	const eocdOffset = findZipEndOffset(tail)
	if (eocdOffset < 0) {
		throw new FoundryError('Archive missing ZIP end-of-central-directory marker.', {
			code: 'ARCHIVE',
		})
	}

	const rawMeta = {
		entries: tail.readUInt16LE(eocdOffset + 10),
		cdSize: tail.readUInt32LE(eocdOffset + 12),
		cdOffset: tail.readUInt32LE(eocdOffset + 16),
	}

	if (
		rawMeta.entries === 0xffff ||
		rawMeta.cdSize === 0xffff_ffff ||
		rawMeta.cdOffset === 0xffff_ffff
	) {
		if (eocdOffset < 20 || tail.readUInt32LE(eocdOffset - 20) !== ZIP64_EOCD_LOCATOR_SIGNATURE) {
			throw new FoundryError('Archive uses ZIP64 sentinels without ZIP64 EOCD locator.', {
				code: 'ARCHIVE',
			})
		}
		const zip64EocdOffset = Number(tail.readBigUInt64LE(eocdOffset - 12))
		if (
			!Number.isSafeInteger(zip64EocdOffset) ||
			zip64EocdOffset < 0 ||
			zip64EocdOffset + 56 > fileSize
		) {
			throw new FoundryError('Malformed ZIP64 end-of-central-directory offset.', {
				code: 'ARCHIVE',
			})
		}
		const zip64Buf = Buffer.allocUnsafe(56)
		if (readSync(fd, zip64Buf, 0, 56, zip64EocdOffset) !== 56) {
			throw new FoundryError('Truncated ZIP64 end-of-central-directory read.', { code: 'ARCHIVE' })
		}
		if (zip64Buf.readUInt32LE(0) !== ZIP64_EOCD_SIGNATURE) {
			throw new FoundryError('Invalid ZIP64 end-of-central-directory signature.', {
				code: 'ARCHIVE',
			})
		}
		rawMeta.entries = Number(zip64Buf.readBigUInt64LE(32))
		rawMeta.cdSize = Number(zip64Buf.readBigUInt64LE(40))
		rawMeta.cdOffset = Number(zip64Buf.readBigUInt64LE(48))
	}

	if (
		!Number.isSafeInteger(rawMeta.entries) ||
		!Number.isSafeInteger(rawMeta.cdSize) ||
		!Number.isSafeInteger(rawMeta.cdOffset) ||
		rawMeta.entries < 0 ||
		rawMeta.cdSize < 0 ||
		rawMeta.cdOffset < 0 ||
		rawMeta.entries > maxEntries ||
		rawMeta.cdOffset + rawMeta.cdSize > fileSize ||
		rawMeta.cdSize > maxTotalBytes
	) {
		throw new FoundryError('ZIP central directory exceeds entry, memory, or file bounds.', {
			code: 'ARCHIVE',
		})
	}

	const cd = Buffer.allocUnsafe(rawMeta.cdSize)
	const cdRead = readSync(fd, cd, 0, rawMeta.cdSize, rawMeta.cdOffset)
	if (cdRead !== rawMeta.cdSize) {
		throw new FoundryError('Truncated ZIP central directory read.', { code: 'ARCHIVE' })
	}

	const out: ZipCentralEntry[] = []
	const cursor = { index: 0, offset: 0 }
	while (cursor.index < rawMeta.entries) {
		if (
			cursor.offset + 46 > cd.length ||
			cd.readUInt32LE(cursor.offset) !== ZIP_CENTRAL_SIGNATURE
		) {
			throw new FoundryError('Malformed ZIP central directory header.', { code: 'ARCHIVE' })
		}
		const method = cd.readUInt16LE(cursor.offset + 10)
		const entryCrc = cd.readUInt32LE(cursor.offset + 16)
		const compressed32 = cd.readUInt32LE(cursor.offset + 20)
		const raw32 = cd.readUInt32LE(cursor.offset + 24)
		const nameLen = cd.readUInt16LE(cursor.offset + 28)
		const extraLen = cd.readUInt16LE(cursor.offset + 30)
		const commentLen = cd.readUInt16LE(cursor.offset + 32)
		const offset32 = cd.readUInt32LE(cursor.offset + 42)
		const nextOffset = cursor.offset + 46 + nameLen + extraLen + commentLen
		if (nextOffset > cd.length) {
			throw new FoundryError('ZIP central directory entry overruns buffer bounds.', {
				code: 'ARCHIVE',
			})
		}
		const memberPath = cd.toString('utf8', cursor.offset + 46, cursor.offset + 46 + nameLen)
		const extraBuf = cd.subarray(
			cursor.offset + 46 + nameLen,
			cursor.offset + 46 + nameLen + extraLen,
		)
		cursor.offset = nextOffset
		cursor.index += 1

		if (!isSafeArchiveMember(memberPath)) {
			throw new FoundryError(`Refused unsafe archive path "${memberPath}".`, {
				code: 'ARCHIVE',
				context: { path: memberPath },
			})
		}
		const sizes = readZip64ExtraField(extraBuf, raw32, compressed32, offset32)
		if (memberPath.endsWith('/')) continue
		out.push(
			Object.freeze({
				path: memberPath,
				method,
				crc32: entryCrc,
				compressed: sizes.compressed,
				raw: sizes.raw,
				offset: sizes.offset,
			}),
		)
	}
	return out
}

/** Accumulates decompressed chunks in O(N) total copy time for streaming tar parsing. */
export function createTarByteQueue(): {
	readonly length: number
	push(chunk: Buffer): void
	take(count: number): Buffer | undefined
	skip(count: number): boolean
} {
	const chunks: Buffer[] = []
	const state = { offset: 0, total: 0 }
	return {
		get length(): number {
			return state.total
		},
		push(chunk: Buffer): void {
			if (chunk.length === 0) return
			chunks.push(chunk)
			state.total += chunk.length
		},
		take(count: number): Buffer | undefined {
			if (state.total < count) return undefined
			if (count === 0) return Buffer.alloc(0)
			const head = chunks[0]
			if (head !== undefined && head.length - state.offset >= count) {
				const slice = head.subarray(state.offset, state.offset + count)
				state.offset += count
				state.total -= count
				if (state.offset >= head.length) {
					chunks.shift()
					state.offset = 0
				}
				return slice
			}
			const out = Buffer.allocUnsafe(count)
			const cursor = { written: 0 }
			while (cursor.written < count) {
				const current = chunks[0]
				if (current === undefined) break
				const avail = current.length - state.offset
				const needed = count - cursor.written
				const takeNow = Math.min(avail, needed)
				current.copy(out, cursor.written, state.offset, state.offset + takeNow)
				cursor.written += takeNow
				state.offset += takeNow
				state.total -= takeNow
				if (state.offset >= current.length) {
					chunks.shift()
					state.offset = 0
				}
			}
			return out
		},
		skip(count: number): boolean {
			if (state.total < count) return false
			const remState = { rem: count }
			while (remState.rem > 0) {
				const current = chunks[0]
				if (current === undefined) break
				const avail = current.length - state.offset
				const step = Math.min(avail, remState.rem)
				state.offset += step
				state.total -= step
				remState.rem -= step
				if (state.offset >= current.length) {
					chunks.shift()
					state.offset = 0
				}
			}
			return true
		},
	}
}

/** Streams a `.tar.gz` archive block-by-block with checksum validation, PAX, GNU longname, and zip-bomb caps. */
export async function* iterateTarArchiveEntries(
	archivePath: string,
	limits: {
		readonly entries: number
		readonly entry: number
		readonly total: number
		readonly ratio: number
	},
): AsyncGenerator<TarArchiveItem> {
	const compressedSize = statSync(archivePath).size
	const readStream = createReadStream(archivePath)
	const gunzip = createGunzip()
	const pass = new PassThrough()
	const streamState = { aborted: false }
	const pipePromise = pipeline(readStream, gunzip, pass).catch((error: unknown) => {
		if (!streamState.aborted) {
			throw error
		}
	})

	const queue = createTarByteQueue()
	const parserState: {
		mode: 'header' | 'payload' | 'padding'
		zeroBlocks: number
		totalDecompressed: number
		entriesSeen: number
		padBytes: number
		currentHeader: ReturnType<typeof parseTarHeaderBlock> | undefined
		nextLongName: string | undefined
		nextLongLink: string | undefined
		nextPax: ReadonlyMap<string, string> | undefined
		globalPax: ReadonlyMap<string, string> | undefined
	} = {
		mode: 'header',
		zeroBlocks: 0,
		totalDecompressed: 0,
		entriesSeen: 0,
		padBytes: 0,
		currentHeader: undefined,
		nextLongName: undefined,
		nextLongLink: undefined,
		nextPax: undefined,
		globalPax: undefined,
	}

	try {
		for await (const rawChunk of pass) {
			const chunkBuf = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk)
			parserState.totalDecompressed += chunkBuf.length
			if (
				parserState.totalDecompressed > limits.total ||
				parserState.totalDecompressed > Math.max(1024 * 1024, compressedSize * limits.ratio)
			) {
				streamState.aborted = true
				throw new FoundryError(
					`Decompressed tar.gz exceeded safe limit (${String(limits.total)} bytes / ${String(limits.ratio)}x ratio).`,
					{ code: 'ARCHIVE' },
				)
			}
			queue.push(chunkBuf)

			while (true) {
				if (parserState.mode === 'header') {
					const headerBlock = queue.take(TAR_BLOCK_BYTES)
					if (headerBlock === undefined) break
					if (headerBlock.every((byte) => byte === 0)) {
						parserState.zeroBlocks += 1
						if (parserState.zeroBlocks >= 2) {
							streamState.aborted = true
							return
						}
						continue
					}
					parserState.zeroBlocks = 0
					const parsed = parseTarHeaderBlock(headerBlock)
					const paxSizeRaw = parserState.nextPax?.get('size') ?? parserState.globalPax?.get('size')
					const resolvedSize =
						paxSizeRaw !== undefined && /^\d+$/u.test(paxSizeRaw)
							? Number.parseInt(paxSizeRaw, 10)
							: parsed.size
					if (
						!Number.isSafeInteger(resolvedSize) ||
						resolvedSize < 0 ||
						resolvedSize > limits.entry
					) {
						streamState.aborted = true
						throw new FoundryError(
							`Archive tar entry "${parsed.name}" exceeds size cap ${String(limits.entry)}.`,
							{ code: 'ARCHIVE' },
						)
					}
					parserState.currentHeader = Object.freeze({
						name: parsed.name,
						size: resolvedSize,
						typeFlag: parsed.typeFlag,
						linkName: parsed.linkName,
					})
					parserState.padBytes =
						(TAR_BLOCK_BYTES - (resolvedSize % TAR_BLOCK_BYTES)) % TAR_BLOCK_BYTES
					parserState.mode = 'payload'
				}

				if (parserState.mode === 'payload') {
					const hdr = parserState.currentHeader
					if (hdr === undefined) break
					const payloadBuf = queue.take(hdr.size)
					if (payloadBuf === undefined) break
					const payload = new Uint8Array(payloadBuf)
					parserState.mode = parserState.padBytes > 0 ? 'padding' : 'header'

					if (hdr.typeFlag === 'x') {
						parserState.nextPax = parsePAXHeaderRecords(payload)
					} else if (hdr.typeFlag === 'g') {
						parserState.globalPax = parsePAXHeaderRecords(payload)
					} else if (hdr.typeFlag === 'L') {
						const endZero = payload.indexOf(0)
						const nameSlice = endZero >= 0 ? payload.subarray(0, endZero) : payload
						parserState.nextLongName = Buffer.from(nameSlice).toString('utf8')
					} else if (hdr.typeFlag === 'K') {
						const endZero = payload.indexOf(0)
						const linkSlice = endZero >= 0 ? payload.subarray(0, endZero) : payload
						parserState.nextLongLink = Buffer.from(linkSlice).toString('utf8')
					} else {
						const finalPath =
							parserState.nextPax?.get('path') ??
							parserState.nextLongName ??
							parserState.globalPax?.get('path') ??
							hdr.name
						const finalLink =
							parserState.nextPax?.get('linkpath') ?? parserState.nextLongLink ?? hdr.linkName
						parserState.nextPax = undefined
						parserState.nextLongName = undefined
						parserState.nextLongLink = undefined

						if (!isSafeArchiveMember(finalPath)) {
							streamState.aborted = true
							throw new FoundryError(`Refused unsafe tar path "${finalPath}".`, {
								code: 'ARCHIVE',
								context: { path: finalPath },
							})
						}
						if (
							(hdr.typeFlag === '1' || hdr.typeFlag === '2') &&
							finalLink.length > 0 &&
							!isSafeArchiveMember(finalLink)
						) {
							streamState.aborted = true
							throw new FoundryError(`Refused unsafe tar link target "${finalLink}".`, {
								code: 'ARCHIVE',
							})
						}
						if (
							hdr.typeFlag !== '5' &&
							!finalPath.endsWith('/') &&
							(hdr.typeFlag === '0' || hdr.typeFlag === '\0')
						) {
							parserState.entriesSeen += 1
							if (parserState.entriesSeen > limits.entries) {
								streamState.aborted = true
								throw new FoundryError('Archive exceeded maximum entry limit.', {
									code: 'ARCHIVE',
								})
							}
							yield {
								entry: Object.freeze({
									path: finalPath,
									bytes: Object.freeze({ compressed: hdr.size, raw: hdr.size }),
								}),
								bytes: payload,
							}
						}
					}
					parserState.currentHeader = undefined
				}

				if (parserState.mode === 'padding') {
					if (!queue.skip(parserState.padBytes)) break
					parserState.padBytes = 0
					parserState.mode = 'header'
				}
			}
		}

		if (parserState.mode === 'payload') {
			throw new FoundryError('Truncated tar archive entry payload.', { code: 'ARCHIVE' })
		}
		await pipePromise
	} catch (error) {
		streamState.aborted = true
		throw error
	} finally {
		streamState.aborted = true
		readStream.destroy()
		gunzip.destroy()
		pass.destroy()
		await pipePromise
	}
}

/** Collects every `LayoutTable` recursively from document layout tree nodes. */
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

/** Computes a deterministic structural table signature over normalized declarations. */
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

/** Checks whether a binary byte buffer starts with an exact magic byte sequence. */
export function matchesBinaryPrefix(bytes: Uint8Array, prefix: readonly number[]): boolean {
	if (bytes.length < prefix.length) return false
	const cursor = { index: 0 }
	while (cursor.index < prefix.length) {
		if (bytes[cursor.index] !== prefix[cursor.index]) return false
		cursor.index += 1
	}
	return true
}

/** Executes an external executable directly without a shell and captures bounded output. */
export function runExternalCommand(
	command: string,
	args: readonly string[],
	options?: { readonly timeout?: number; readonly limit?: number },
): Promise<{ readonly stdout: string; readonly stderr: string }> {
	return new Promise((resolvePromise, rejectPromise) => {
		execFile(
			command,
			args,
			{
				encoding: 'utf8',
				...(options?.timeout === undefined ? {} : { timeout: options.timeout }),
				...(options?.limit === undefined ? {} : { maxBuffer: options.limit }),
			},
			(error, stdout, stderr) => {
				if (error !== null) {
					rejectPromise(error)
					return
				}
				resolvePromise({ stdout, stderr })
			},
		)
	})
}

/** Returns a fail-closed score payload when input length caps or scans fail. */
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

/** Scans numeric tokens and contextual declarations with signed and interrupted modes. */
export function runInterpretScans(text: string): {
	readonly numbers: readonly ReadNumber[]
	readonly declarations: readonly DocumentDeclaration[]
} {
	const numbers = scanNumbers(text, { signed: true })
	const declarations = scanDeclarations(text, { signed: true, interrupted: true })
	return { numbers, declarations }
}

/** Decodes strict UTF-8 bytes into text or returns undefined on invalid byte sequences. */
export function decodeStrictUTF8(bytes: Uint8Array): string | undefined {
	try {
		return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
	} catch {
		return undefined
	}
}

/** Decodes strict Windows-1252 bytes into text or returns undefined on invalid byte sequences. */
export function decodeWindows1252Text(bytes: Uint8Array): string | undefined {
	try {
		return new TextDecoder('windows-1252', { fatal: true }).decode(bytes)
	} catch {
		return undefined
	}
}

/** Detects RFC 5322 email header markers near the beginning of raw payload bytes. */
export function matchesEmlBytes(bytes: Uint8Array): boolean {
	const head = decodeStrictUTF8(bytes.slice(0, Math.min(bytes.length, 4096)))
	if (head === undefined) return false
	return (
		/(?:^|\r?\n)(?:From|Subject|MIME-Version|Content-Type):/iu.test(head) &&
		/\r?\n\r?\n/u.test(head)
	)
}

/** Creates a shared intake format classifier across ingestion and re-cleaning. */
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
			{
				name: 'text',
				discover: true,
				parse: (text) => (text.trim().length > 0 ? text : undefined),
			},
		],
	})
}

/** Extracts text and structural layout from a digital PDF buffer or returns a quarantine reason. */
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
		const cursor = { index: 0 }
		while (cursor.index < doc.count) {
			const page = await doc.page(cursor.index)
			const analyzer = createPDFPageAnalyzer(page)
			const profile = await analyzer.profile()
			if (profile.hidden > 0) {
				return { ok: false, reason: 'pdf_hidden_glyphs', detail: `page=${String(cursor.index)}` }
			}
			if (profile.unmapped > 0) {
				return { ok: false, reason: 'pdf_unmapped_glyphs', detail: `page=${String(cursor.index)}` }
			}
			const category = inferPDFPageCategory(profile)
			if (category !== 'digital' && category !== 'mixed') {
				return { ok: false, reason: 'pdf_scanned_or_blank', detail: `category=${category}` }
			}
			const textPage = await analyzer.text()
			pages.push(renderPDFText(textPage))
			cursor.index += 1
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

/** Decodes raw or canonical payloads into normalized text while preserving original format metadata. */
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
	if (raw.canonical === true) {
		const rawText = typeof raw.payload === 'string' ? raw.payload : decodeStrictUTF8(raw.payload)
		const targetFmt: LakeSourceFormat = fmt ?? 'text'
		if (rawText === undefined) {
			return {
				ok: false,
				stage: 'decode',
				reason: 'decode_invalid_bytes',
				format: targetFmt,
			}
		}
		const cleaned = normalizeCanonicalText(
			targetFmt === 'code' ? rawText : stripLatexPreamble(rawText),
		)
		if (cleaned.length === 0) {
			return { ok: false, stage: 'extract', reason: 'extract_empty', format: targetFmt }
		}
		const [layout] = parseLayoutProvenance(targetFmt === 'code' ? cleaned.slice(0, 8192) : cleaned)
		return { ok: true, format: targetFmt, text: cleaned, layout }
	}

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

	if (!isCode && chunkText.length <= FOUNDRY_CHUNK_CHAR_LIMIT) {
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

/** Evaluates hygiene findings conditioned on format and computes status plus normalized score. */
export function evaluateChunkHygiene(
	text: string,
	format?: LakeSourceFormat,
): {
	readonly status: 'clean' | 'flagged' | 'quarantined'
	readonly total: number
	readonly score: number
} {
	const findings = scanHygiene(text, format === undefined ? undefined : { format })
	const nonForeignFindings = findings.filter((item) => item.code !== 'foreign')
	const total = nonForeignFindings.length
	const status = total === 0 ? 'clean' : total <= 3 ? 'flagged' : 'quarantined'
	const score = Math.max(0, Math.round((1 / (1 + total)) * 10_000) / 10_000)
	return { status, total, score }
}

/** Resolves a safe relative path strictly within `baseDir` and verifies physical containment against symlinks. */
export function resolveContainedReleasePath(baseDir: string, relativePath: string): string {
	if (!isSafeRelativeManifestPath(relativePath)) {
		throw new FoundryError(`Refused unsafe relative release path "${relativePath}".`, {
			code: 'PUBLISH',
			context: { path: relativePath },
		})
	}
	const resolvedBase = resolve(baseDir)
	const candidate = resolve(resolvedBase, relativePath)
	const lexRel = relative(resolvedBase, candidate)
	if (lexRel.startsWith('..') || isAbsolute(lexRel)) {
		throw new FoundryError(`Path "${relativePath}" escaped release directory "${baseDir}".`, {
			code: 'PUBLISH',
		})
	}
	if (existsSync(resolvedBase) && existsSync(candidate)) {
		const realBase = realpathSync(resolvedBase)
		const realCandidate = realpathSync(candidate)
		const realRel = relative(realBase, realCandidate)
		if (realRel.startsWith('..') || isAbsolute(realRel)) {
			throw new FoundryError(`Symlink "${relativePath}" escaped release root "${baseDir}".`, {
				code: 'PUBLISH',
			})
		}
		return realCandidate
	}
	return candidate
}

/** Streams `attribution.csv`, `SHA256SUMS`, and `manifest.json` strictly last inside a release root. */
export function writeReleaseArtifacts(
	releaseDir: string,
	manifest: LakeReleaseManifest,
	sources: Iterable<LakeSource>,
): void {
	const attrPath = resolveContainedReleasePath(releaseDir, manifest.attribution)
	const attrFd = openSync(attrPath, 'w')
	const headerLine = 'source,locator,publisher,licence,evidence,attribution,compilation\n'
	const attrState = { wroteHeader: false }
	const csvBatch: Array<Readonly<Record<string, string>>> = []
	try {
		for (const src of sources) {
			csvBatch.push({
				source: src.name,
				locator: src.locator,
				publisher: src.publisher,
				licence: src.licence,
				evidence: src.evidence,
				attribution: src.attribution ?? '',
				compilation: src.compilation ?? '',
			})
			if (csvBatch.length >= 500) {
				const rendered = renderCSV(csvBatch.splice(0, csvBatch.length))
				if (!attrState.wroteHeader) {
					writeSync(attrFd, rendered, undefined, 'utf8')
					attrState.wroteHeader = true
				} else {
					const nlIdx = rendered.indexOf('\n')
					writeSync(attrFd, nlIdx >= 0 ? rendered.slice(nlIdx + 1) : rendered, undefined, 'utf8')
				}
			}
		}
		if (csvBatch.length > 0) {
			const rendered = renderCSV(csvBatch.splice(0, csvBatch.length))
			if (!attrState.wroteHeader) {
				writeSync(attrFd, rendered, undefined, 'utf8')
				attrState.wroteHeader = true
			} else {
				const nlIdx = rendered.indexOf('\n')
				writeSync(attrFd, nlIdx >= 0 ? rendered.slice(nlIdx + 1) : rendered, undefined, 'utf8')
			}
		} else if (!attrState.wroteHeader) {
			writeSync(attrFd, headerLine, undefined, 'utf8')
		}
	} finally {
		closeSync(attrFd)
	}

	const attrDigest = computeFileDigestSync(attrPath)
	const sumLines: string[] = []
	for (const shard of manifest.shards) {
		resolveContainedReleasePath(releaseDir, shard.path)
		const digest = shard.digest.compressed ?? shard.digest.raw
		sumLines.push(`${digest}  ${shard.path}`)
	}
	resolveContainedReleasePath(releaseDir, manifest.catalog.path)
	sumLines.push(`${manifest.catalog.digest}  ${manifest.catalog.path}`)
	sumLines.push(`${attrDigest}  ${manifest.attribution}`)

	const sumsPath = resolveContainedReleasePath(releaseDir, manifest.sums)
	writeFileSync(sumsPath, `${sumLines.join('\n')}\n`, 'utf8')

	const manifestPath = resolveContainedReleasePath(releaseDir, 'manifest.json')
	writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
}

/** Streams a local metadata/attribution text file in bounded windows to check `SealGuard` exclusions. */
export function streamSealScanFile(filePath: string, seal: SealGuardInterface): void {
	const full = resolve(filePath)
	const fd = openSync(full, 'r')
	const buf = Buffer.allocUnsafe(64 * 1024)
	const state = { carry: '' }
	try {
		while (true) {
			const bytesRead = readSync(fd, buf, 0, buf.length, null)
			if (bytesRead === 0) break
			const chunk = state.carry + buf.subarray(0, bytesRead).toString('utf8')
			const lastNl = chunk.lastIndexOf('\n')
			if (lastNl >= 0) {
				const block = chunk.slice(0, lastNl + 1)
				state.carry = chunk.slice(lastNl + 1)
				const scan = seal.scan(block)
				if (!scan.clean) {
					throw new FoundryError(`Sealed exclusion matched inside file "${filePath}".`, {
						code: 'SEAL',
						context: { gate: 'provenance', match: scan.match },
					})
				}
			} else {
				state.carry = chunk
				if (state.carry.length > 256 * 1024) {
					const scan = seal.scan(state.carry)
					if (!scan.clean) {
						throw new FoundryError(`Sealed exclusion matched inside file "${filePath}".`, {
							code: 'SEAL',
							context: { gate: 'provenance', match: scan.match },
						})
					}
					state.carry = state.carry.slice(-512)
				}
			}
		}
		if (state.carry.length > 0) {
			const scan = seal.scan(state.carry)
			if (!scan.clean) {
				throw new FoundryError(`Sealed exclusion matched inside file "${filePath}".`, {
					code: 'SEAL',
					context: { gate: 'provenance', match: scan.match },
				})
			}
		}
	} finally {
		closeSync(fd)
	}
}

/** Builds a deterministically keyed `LakeDocument` (excluding location) paired with a `LakeShardRow`. */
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
	const canonicalChunk =
		params.raw.canonical === true && params.chunkCount === 1 ? params.raw.chunk : undefined
	const effectiveChunkIndex =
		canonicalChunk !== undefined ? canonicalChunk.index : params.chunkIndex
	const effectiveChunkCount =
		canonicalChunk !== undefined ? canonicalChunk.count : params.chunkCount
	const effectiveParentDigest =
		canonicalChunk !== undefined && params.raw.parent !== undefined
			? params.raw.parent
			: params.parentDigest

	const recordId = await computeCanonicalDigest({
		source: params.sourceRecord.id,
		key: params.raw.key,
		chunkIndex: effectiveChunkIndex,
	})
	const domain = params.raw.domain ?? params.sourceRecord.name
	const category = params.signals.signals.density
	const language = params.raw.language ?? 'en'
	const origin = params.raw.origin ?? 'human'
	const generator = params.raw.generator ?? 'foundry-pipeline'
	const date = params.raw.source.date ?? params.nowIso.slice(0, 10)
	const proof = parseLakeLicenceProof(params.raw.licence.proof)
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
		parent: effectiveParentDigest,
		chunk: Object.freeze({ index: effectiveChunkIndex, count: effectiveChunkCount }),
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
			parent: effectiveParentDigest,
			signature: params.signals.tableSignature,
		}),
		chunk: Object.freeze({ index: effectiveChunkIndex, count: effectiveChunkCount }),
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

/** Verifies every declared sovereign artifact matches containment and on-disk SHA-256 digests. */
export function verifyReleaseManifestChecksums(
	releaseDir: string,
	manifest: LakeReleaseManifest,
	options?: { readonly allowRevokedCatalog?: boolean },
): void {
	const catalogPath = resolveContainedReleasePath(releaseDir, manifest.catalog.path)
	if (!existsSync(catalogPath)) {
		throw new FoundryError(`Missing release catalog at "${catalogPath}".`, { code: 'PUBLISH' })
	}
	const actualCatalogSha = computeFileDigestSync(catalogPath)
	if (actualCatalogSha !== manifest.catalog.digest && options?.allowRevokedCatalog !== true) {
		throw new FoundryError(
			`Catalog SHA-256 mismatch: expected ${manifest.catalog.digest}, got ${actualCatalogSha}.`,
			{ code: 'DIGEST' },
		)
	}
	for (const shard of manifest.shards) {
		if (shard.zone !== 'sovereign') {
			throw new FoundryError(
				`Refused non-sovereign shard "${shard.id}" (${shard.zone}) in sovereign manifest.`,
				{ code: 'PUBLISH' },
			)
		}
		const shardPath = resolveContainedReleasePath(releaseDir, shard.path)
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

/** Constructs an immutable quarantine event descriptor timestamped with `date`. */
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

/** Resolves physical zone directories and catalog file paths under `root` for `release`. */
export function resolveZonePaths(root: string, release: string): ZoneWorkspacePaths {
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

/** Locates the sovereign SQLite catalog path inside a release directory. */
export function resolveSovereignCatalogPath(releaseDir: string): string {
	const nested = resolve(releaseDir, 'catalog', 'sovereign-lake.sqlite')
	if (existsSync(nested)) return nested
	return resolve(releaseDir, 'sovereign-lake.sqlite')
}

/** Builds a frozen training feed row carrying verified source provenance. */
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

/** Scores a catalog sample key and record digest deterministically against `seed`. */
export function scoreExportSample(seed: number, sample: number, record: string): string {
	return createHash('sha256')
		.update(`${String(seed)}:${String(sample)}:${record}`, 'utf8')
		.digest('hex')
}

/** Creates a bounded producer-consumer async channel applying backpressure at `highWater` items. */
export function createAsyncRowChannel<T>(
	highWater = DEFAULT_CHANNEL_HIGH_WATER,
): AsyncRowChannel<T> {
	const queue: T[] = []
	const consumerWaiters: Array<{
		readonly resolve: (step: IteratorResult<T>) => void
		readonly reject: (reason: unknown) => void
	}> = []
	const drainWaiters: Array<{
		readonly resolve: () => void
		readonly reject: (reason: unknown) => void
	}> = []
	const state: { done: boolean; error: unknown } = { done: false, error: undefined }

	return {
		async push(value: T): Promise<void> {
			if (state.error !== undefined) {
				throw state.error
			}
			if (state.done) {
				throw new FoundryError('Cannot push into closed streaming row channel.', {
					code: 'ARCHIVE',
				})
			}
			const consumer = consumerWaiters.shift()
			if (consumer !== undefined) {
				consumer.resolve({ value, done: false })
				return
			}
			queue.push(value)
			if (queue.length >= highWater) {
				await new Promise<void>((resolveDrain, rejectDrain) => {
					drainWaiters.push({ resolve: resolveDrain, reject: rejectDrain })
				})
			}
		},
		close(): void {
			state.done = true
			while (consumerWaiters.length > 0) {
				const waiter = consumerWaiters.shift()
				waiter?.resolve({ value: undefined, done: true })
			}
			while (drainWaiters.length > 0) {
				const waiter = drainWaiters.shift()
				waiter?.resolve()
			}
		},
		fail(error: unknown): void {
			if (state.error !== undefined) return
			state.error = error
			state.done = true
			while (consumerWaiters.length > 0) {
				const waiter = consumerWaiters.shift()
				waiter?.reject(error)
			}
			while (drainWaiters.length > 0) {
				const waiter = drainWaiters.shift()
				waiter?.reject(error)
			}
		},
		async *iterate(): AsyncGenerator<T> {
			try {
				while (true) {
					if (queue.length > 0) {
						const nextItem = queue.shift()
						while (queue.length < highWater && drainWaiters.length > 0) {
							const waiter = drainWaiters.shift()
							waiter?.resolve()
						}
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
						consumerWaiters.push({ resolve: resolveNext, reject: rejectNext })
					})
					if (step.done) return
					yield step.value
				}
			} finally {
				if (!state.done && state.error === undefined) {
					state.done = true
				}
				while (drainWaiters.length > 0) {
					const waiter = drainWaiters.shift()
					waiter?.resolve()
				}
			}
		},
	}
}

/** Appends one JSON line atomically into an open temporary spool descriptor. */
export function writeJsonLineSync(fd: number, payload: unknown): void {
	writeSync(fd, `${JSON.stringify(payload)}\n`, undefined, 'utf8')
}

/** Streams strict `\n`-delimited JSON objects from `spoolPath` in bounded batches. */
export async function* iterateSpoolBatches(
	spoolPath: string,
	batchSize: number,
): AsyncGenerator<ReadonlyArray<Readonly<Record<string, unknown>>>> {
	if (!existsSync(spoolPath)) return
	const stream = createReadStream(spoolPath, { encoding: 'utf8' })
	const parser = createNDJSONParser({ strict: true })
	const buffer: Array<Readonly<Record<string, unknown>>> = []
	try {
		for await (const rawChunk of stream) {
			const textChunk = typeof rawChunk === 'string' ? rawChunk : String(rawChunk)
			const records = parser.parse(textChunk)
			for (const parsed of records) {
				if (!isRecord(parsed)) {
					throw new FoundryError(`Invalid non-object spool entry in "${spoolPath}".`, {
						code: 'ARCHIVE',
					})
				}
				buffer.push(parsed)
				if (buffer.length >= batchSize) {
					yield buffer.splice(0, buffer.length)
				}
			}
		}
		for (const trailing of parser.flush()) {
			if (!isRecord(trailing)) {
				throw new FoundryError(`Invalid trailing spool entry in "${spoolPath}".`, {
					code: 'ARCHIVE',
				})
			}
			buffer.push(trailing)
			if (buffer.length >= batchSize) {
				yield buffer.splice(0, buffer.length)
			}
		}
		if (buffer.length > 0) {
			yield buffer.splice(0, buffer.length)
		}
	} catch (error) {
		if (error instanceof FoundryError) throw error
		throw new FoundryError(
			`Failed parsing pipeline spool "${spoolPath}": ${error instanceof Error ? error.message : String(error)}`,
			{ code: 'ARCHIVE', cause: error },
		)
	} finally {
		stream.destroy()
	}
}

/** Reads, parses, and validates containment for `manifest.json` inside `releaseDir`. */
export function readReleaseManifestFile(releaseDir: string): LakeReleaseManifest {
	const manifestPath = resolveContainedReleasePath(releaseDir, 'manifest.json')
	if (!existsSync(manifestPath)) {
		throw new FoundryError(`Missing manifest.json in "${releaseDir}".`, { code: 'PUBLISH' })
	}
	const parsed = parseJSON(readFileSync(manifestPath, 'utf8'))
	if (!isLakeReleaseManifest(parsed)) {
		throw new FoundryError(`Invalid manifest.json payload in "${releaseDir}".`, {
			code: 'PUBLISH',
		})
	}
	resolveContainedReleasePath(releaseDir, parsed.catalog.path)
	resolveContainedReleasePath(releaseDir, parsed.sums)
	resolveContainedReleasePath(releaseDir, parsed.attribution)
	for (const shard of parsed.shards) {
		if (shard.zone !== 'sovereign') {
			throw new FoundryError(
				`Manifest contains forbidden shard zone "${shard.zone}" on "${shard.id}".`,
				{ code: 'PUBLISH' },
			)
		}
		resolveContainedReleasePath(releaseDir, shard.path)
	}
	return parsed
}

/** Parses one spooled document record strictly and attaches its finalized `ShardRowLocation`. */
export function attachSpoolEntryLocation(
	entry: Readonly<Record<string, unknown>>,
	location: ShardRowLocation,
): { readonly document: LakeDocument; readonly count?: LakeTokenCount } {
	const docRaw = entry['document']
	if (!isRecord(docRaw)) {
		throw new FoundryError('Spool entry missing document object.', { code: 'ARCHIVE' })
	}
	const characters = entry['characters']
	const id = docRaw['id']
	const source = docRaw['source']
	const key = docRaw['key']
	const cluster = docRaw['cluster']
	const licence = docRaw['licence']
	const evidence = docRaw['evidence']
	const attributionRaw = docRaw['attribution']
	const eligibleRaw = docRaw['eligible']
	const revokedRaw = docRaw['revoked']
	const sampleRaw = docRaw['sample']
	const sealObj = docRaw['seal']
	const taxObj = docRaw['taxonomy']
	const hyObj = docRaw['hygiene']
	const piiObj = docRaw['pii']
	const metObj = docRaw['metrics']
	const sigObj = docRaw['signals']
	const digObj = docRaw['digests']
	const chkObj = docRaw['chunk']
	const tokObj = docRaw['tokens']

	if (
		!isSafeInteger(characters) ||
		characters <= 0 ||
		!isFoundryDigestString(id) ||
		!isFoundryDigestString(source) ||
		!isString(key) ||
		key.length === 0 ||
		!isString(cluster) ||
		cluster.length === 0 ||
		!isString(licence) ||
		licence.length === 0 ||
		!isString(evidence) ||
		evidence.trim().length === 0 ||
		(attributionRaw !== undefined && !isString(attributionRaw)) ||
		typeof eligibleRaw !== 'boolean' ||
		typeof revokedRaw !== 'boolean' ||
		!isSafeInteger(sampleRaw) ||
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
		throw new FoundryError(`Invalid spooled document record "${String(docRaw['id'])}".`, {
			code: 'ARCHIVE',
		})
	}
	if (id !== location.record) {
		throw new FoundryError(
			`Spool record id "${id}" does not match shard location record "${location.record}".`,
			{ code: 'ARCHIVE' },
		)
	}

	const tokCount = tokObj['count']
	const tokDigestRaw = tokObj['tokenizer']
	const hyTotal = hyObj['total']
	const hyScore = hyObj['score']
	const piiReps = piiObj['replacements']
	const chkIndex = chkObj['index']
	const chkCount = chkObj['count']
	const coverageRaw = metObj['coverage']
	if (
		!isSafeInteger(tokCount) ||
		tokCount <= 0 ||
		(tokDigestRaw !== undefined && !isString(tokDigestRaw)) ||
		!isSafeInteger(hyTotal) ||
		typeof hyScore !== 'number' ||
		!Number.isFinite(hyScore) ||
		!isSafeInteger(piiReps) ||
		!isSafeInteger(chkIndex) ||
		!isSafeInteger(chkCount)
	) {
		throw new FoundryError(`Invalid numeric telemetry in spool record "${id}".`, {
			code: 'ARCHIVE',
		})
	}

	const sealVerified = sealObj['verified']
	const sealDigest = sealObj['digest']
	const sealDate = sealObj['date']
	const piiScrubbed = piiObj['scrubbed']
	const contentSha = digObj['content']
	const parentSha = digObj['parent']
	const sigSha = digObj['signature']
	if (
		typeof sealVerified !== 'boolean' ||
		!isFoundryDigestString(sealDigest) ||
		!isString(sealDate) ||
		typeof piiScrubbed !== 'boolean' ||
		!isFoundryDigestString(contentSha) ||
		!isFoundryDigestString(parentSha) ||
		!isString(sigSha)
	) {
		throw new FoundryError(`Invalid seal or digest block in spool record "${id}".`, {
			code: 'ARCHIVE',
		})
	}

	const decls = metObj['declarations']
	const tables = metObj['tables']
	const grouped = metObj['grouped']
	const unreadable = metObj['unreadable']
	const foreign = metObj['foreign']
	const sigNum = sigObj['numeric']
	const sigThresh = sigObj['threshold']
	const sigWorked = sigObj['worked']
	if (
		!isSafeInteger(decls) ||
		!isSafeInteger(tables) ||
		!isSafeInteger(grouped) ||
		!isSafeInteger(unreadable) ||
		!isSafeInteger(foreign) ||
		typeof sigNum !== 'boolean' ||
		typeof sigThresh !== 'boolean' ||
		typeof sigWorked !== 'boolean'
	) {
		throw new FoundryError(`Invalid signal or metric fields in spool record "${id}".`, {
			code: 'ARCHIVE',
		})
	}

	const category = taxObj['category']
	const domain = taxObj['domain']
	const subdomain = taxObj['subdomain']
	const language = taxObj['language']
	const generator = taxObj['generator']
	if (
		!isString(category) ||
		!isString(domain) ||
		!isString(subdomain) ||
		!isString(language) ||
		!isString(generator)
	) {
		throw new FoundryError(`Invalid taxonomy fields in spool record "${id}".`, {
			code: 'ARCHIVE',
		})
	}

	const document: LakeDocument = Object.freeze({
		id,
		source,
		key,
		cluster,
		licence,
		evidence,
		proof: parseLakeLicenceProof(docRaw['proof']),
		...(attributionRaw === undefined ? {} : { attribution: attributionRaw }),
		zone: parseFoundryZoneValue(docRaw['zone']),
		eligible: eligibleRaw,
		tier: parseFoundryTierValue(docRaw['tier']),
		revoked: revokedRaw,
		seal: Object.freeze({
			verified: sealVerified,
			digest: sealDigest,
			date: sealDate,
		}),
		taxonomy: Object.freeze({
			category,
			domain,
			subdomain,
			language,
			modality: parseLakeModalityValue(taxObj['modality']),
			structure: parseLakeStructureValue(taxObj['structure']),
			format: parseLakeSourceFormatValue(taxObj['format']),
			origin: parseFoundryOriginValue(taxObj['origin']),
			generator,
		}),
		hygiene: Object.freeze({
			status: parseHygieneStatusValue(hyObj['status']),
			total: hyTotal,
			score: hyScore,
		}),
		pii: Object.freeze({
			scrubbed: piiScrubbed,
			replacements: piiReps,
		}),
		metrics: Object.freeze({
			declarations: decls,
			tables,
			grouped,
			unreadable,
			foreign,
			...(typeof coverageRaw === 'number' && Number.isFinite(coverageRaw)
				? { coverage: coverageRaw }
				: {}),
		}),
		signals: Object.freeze({
			numeric: sigNum,
			threshold: sigThresh,
			worked: sigWorked,
			density: parseLakeDensityValue(sigObj['density']),
		}),
		digests: Object.freeze({
			content: contentSha,
			parent: parentSha,
			signature: sigSha,
		}),
		location: Object.freeze({
			shard: location.shard,
			line: location.line,
			offset: location.offset,
			length: location.length,
			characters,
		}),
		chunk: Object.freeze({
			index: chkIndex,
			count: chkCount,
		}),
		tokens: Object.freeze({
			count: tokCount,
			mode: parseTokenModeValue(tokObj['mode']),
			...(tokDigestRaw === undefined ? {} : { tokenizer: tokDigestRaw }),
			bucket: parseLakeBucketValue(tokObj['bucket']),
		}),
		sample: sampleRaw,
	})

	const countRaw = entry['tokenCount']
	const count =
		isRecord(countRaw) &&
		isString(countRaw['tokenizer']) &&
		isSafeInteger(countRaw['tokens']) &&
		isString(countRaw['date'])
			? Object.freeze({
					record: id,
					tokenizer: countRaw['tokenizer'],
					tokens: countRaw['tokens'],
					date: countRaw['date'],
				})
			: undefined
	return count === undefined ? { document } : { document, count }
}

/** Opens an out-of-core SQLite scratch index for unbounded exact, LSH near-duplicate, and record-ID tracking. */
export function createStreamingDedupIndex(scratchDbPath: string): StreamingDedupIndex {
	const db = createSQLiteDatabase({ path: scratchDbPath })
	db.connect()
	db.execute(`
		PRAGMA journal_mode = WAL;
		PRAGMA synchronous = OFF;
		PRAGMA temp_store = MEMORY;
		CREATE TABLE IF NOT EXISTS seen_record_ids (
			id TEXT PRIMARY KEY
		) WITHOUT ROWID, STRICT;
		CREATE TABLE IF NOT EXISTS exact_digests (
			digest TEXT PRIMARY KEY
		) WITHOUT ROWID, STRICT;
		CREATE TABLE IF NOT EXISTS lsh_sigs (
			row_id INTEGER PRIMARY KEY AUTOINCREMENT,
			sig BLOB NOT NULL
		) STRICT;
		CREATE TABLE IF NOT EXISTS lsh_bands (
			band_key TEXT NOT NULL,
			row_id INTEGER NOT NULL,
			PRIMARY KEY (band_key, row_id)
		) WITHOUT ROWID, STRICT;
	`)

	const stmtClaimId = db.prepare('INSERT OR IGNORE INTO seen_record_ids (id) VALUES (?)')
	const stmtHasExact = db.prepare('SELECT 1 AS hit FROM exact_digests WHERE digest = ?')
	const stmtInsertExact = db.prepare('INSERT OR IGNORE INTO exact_digests (digest) VALUES (?)')
	const stmtInsertSig = db.prepare('INSERT INTO lsh_sigs (sig) VALUES (?)')
	const stmtFindBand = db.prepare(
		'SELECT row_id FROM lsh_bands WHERE band_key = ? ORDER BY row_id DESC LIMIT 32',
	)
	const stmtInsertBand = db.prepare(
		'INSERT OR IGNORE INTO lsh_bands (band_key, row_id) VALUES (?, ?)',
	)
	const stmtReadSig = db.prepare('SELECT sig FROM lsh_sigs WHERE row_id = ?')
	const counters = { exact: 0, lsh: 0 }

	return {
		get exactCount(): number {
			return counters.exact
		},
		get lshCount(): number {
			return counters.lsh
		},
		classify(
			contentDigestHex: string,
			text: string,
		): {
			readonly duplicate: boolean
			readonly cause?: 'exact' | 'near'
			readonly detail?: string
		} {
			const hit = stmtHasExact.get([contentDigestHex])
			if (hit !== undefined) {
				return { duplicate: true, cause: 'exact', detail: contentDigestHex }
			}
			const sig = computeMinHashSignature(text)
			const bandKeys: string[] = []
			const candidateIds = new Set<number>()
			const cursor = { offset: 0 }
			while (cursor.offset + DEFAULT_MINHASH_BAND_WIDTH <= sig.length) {
				const bandKey = `${String(cursor.offset)}:${String(sig[cursor.offset])},${String(sig[cursor.offset + 1])},${String(sig[cursor.offset + 2])},${String(sig[cursor.offset + 3])}`
				bandKeys.push(bandKey)
				for (const row of stmtFindBand.all([bandKey])) {
					const candidateId = readSQLiteNumber(row, 'row_id', -1)
					if (candidateId > 0) candidateIds.add(candidateId)
				}
				cursor.offset += DEFAULT_MINHASH_BAND_WIDTH
			}
			for (const candidateId of candidateIds) {
				const sigRow = stmtReadSig.get([candidateId])
				const blob = sigRow?.['sig']
				if (blob instanceof Uint8Array && blob.byteLength === sig.byteLength) {
					const prevWords = new Uint32Array(
						blob.buffer,
						blob.byteOffset,
						Math.floor(blob.byteLength / 4),
					)
					if (measureMinHashSimilarity(sig, prevWords) >= DEFAULT_MINHASH_THRESHOLD) {
						return { duplicate: true, cause: 'near', detail: `row=${String(candidateId)}` }
					}
				}
			}
			stmtInsertExact.execute([contentDigestHex])
			counters.exact += 1
			const sigBytes = new Uint8Array(sig.buffer, sig.byteOffset, sig.byteLength)
			const insertedRow = stmtInsertSig.execute([sigBytes])
			const rowId = insertedRow.rowid
			if (rowId > 0) {
				counters.lsh += 1
				for (const key of bandKeys) {
					stmtInsertBand.execute([key, rowId])
				}
			}
			return { duplicate: false }
		},
		claim(id: Digest): boolean {
			const res = stmtClaimId.execute([id])
			return Number(res.changes) > 0
		},
		close(): void {
			db.close()
		},
	}
}

/** Expands heterogeneous inputs lazily, streaming Parquet files row-by-row without buffering chunks. */
export async function* iterateExpandedRawInputs(
	inputs: AsyncIterable<LakeRawInput> | Iterable<LakeRawInput>,
	parquet?: LakeParquetFunction,
): AsyncGenerator<LakeRawInput> {
	for await (const rawItem of inputs) {
		if (
			rawItem.format === 'parquet' &&
			typeof rawItem.payload === 'string' &&
			parquet !== undefined
		) {
			for await (const parquetRow of parquet(rawItem.payload)) {
				yield parquetRow
			}
		} else {
			yield rawItem
		}
	}
}

/** Opens an out-of-core SQLite accumulator tracking per-source metadata and rolling SHA-256 digests. */
export function createSourceAccumulator(scratchDbPath: string): SourceAccumulatorInterface {
	const db = createSQLiteDatabase({ path: scratchDbPath })
	db.connect()
	db.execute(`
		PRAGMA journal_mode = WAL;
		PRAGMA synchronous = OFF;
		PRAGMA temp_store = MEMORY;
		CREATE TABLE IF NOT EXISTS source_acc (
			id TEXT PRIMARY KEY,
			name TEXT NOT NULL,
			locator TEXT NOT NULL,
			publisher TEXT NOT NULL,
			date TEXT NOT NULL,
			licence TEXT NOT NULL,
			evidence TEXT NOT NULL,
			attribution TEXT,
			compilation TEXT,
			verified INTEGER NOT NULL,
			digest TEXT NOT NULL
		) WITHOUT ROWID, STRICT;
	`)
	const stmtGet = db.prepare('SELECT digest FROM source_acc WHERE id = ?')
	const stmtInsert = db.prepare(
		'INSERT INTO source_acc (id, name, locator, publisher, date, licence, evidence, attribution, compilation, verified, digest) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
	)
	const stmtUpdate = db.prepare('UPDATE source_acc SET digest = ? WHERE id = ?')
	const stmtIter = db.prepare(
		'SELECT id, name, locator, publisher, date, licence, evidence, attribution, compilation, verified, digest FROM source_acc ORDER BY name ASC, id ASC',
	)
	const state = { total: 0 }
	return {
		record(source: LakeSource, key: string, chunkDigest: Digest): void {
			const existing = stmtGet.get([source.id])
			const prevDigest = existing === undefined ? '' : readSQLiteString(existing, 'digest')
			const nextDigest = createHash('sha256')
				.update(`${prevDigest}\0${key}\0${chunkDigest}\n`, 'utf8')
				.digest('hex')
			if (existing === undefined) {
				stmtInsert.execute([
					source.id,
					source.name,
					source.locator,
					source.publisher,
					source.date,
					source.licence,
					source.evidence,
					source.attribution ?? null,
					source.compilation ?? null,
					source.verified ? 1 : 0,
					nextDigest,
				])
				state.total += 1
			} else {
				stmtUpdate.execute([nextDigest, source.id])
			}
		},
		*iterate(): IterableIterator<LakeSource> {
			for (const row of stmtIter.iterate()) {
				yield rowToLakeSource(row)
			}
		},
		get count(): number {
			return state.total
		},
		close(): void {
			db.close()
		},
	}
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

/** Streams `ShardRowLocation` batches lazily from a location NDJSON spool file. */
export async function* iterateLocationBatches(
	locPath: string,
	batchSize: number,
): AsyncGenerator<readonly ShardRowLocation[]> {
	for await (const rawBatch of iterateSpoolBatches(locPath, batchSize)) {
		yield rawBatch.map(parseSpoolLocation)
	}
}

/** Opens an out-of-core SQLite scratch index tracking prior release records, proofs, and revocations. */
export function createRecleanScratchIndex(scratchDbPath: string): RecleanScratchIndex {
	const db = createSQLiteDatabase({ path: scratchDbPath })
	db.connect()
	db.execute(`
		PRAGMA journal_mode = WAL;
		PRAGMA synchronous = OFF;
		PRAGMA temp_store = MEMORY;
		CREATE TABLE IF NOT EXISTS prev_records (
			id TEXT PRIMARY KEY,
			source_id TEXT NOT NULL,
			proof TEXT NOT NULL,
			subdomain TEXT NOT NULL,
			content_sha256 TEXT NOT NULL,
			table_count INTEGER NOT NULL,
			revoked INTEGER NOT NULL,
			seen_new INTEGER NOT NULL DEFAULT 0
		) WITHOUT ROWID, STRICT;
	`)
	const stmtInsert = db.prepare(
		'INSERT OR IGNORE INTO prev_records (id, source_id, proof, subdomain, content_sha256, table_count, revoked) VALUES (?, ?, ?, ?, ?, ?, ?)',
	)
	const stmtLookup = db.prepare(
		'SELECT source_id, proof, subdomain, content_sha256, table_count, revoked FROM prev_records WHERE id = ?',
	)
	const stmtMark = db.prepare('UPDATE prev_records SET seen_new = 1 WHERE id = ?')
	return {
		add(rows): void {
			db.transact(() => {
				for (const row of rows) {
					stmtInsert.execute([
						row.id,
						row.source,
						row.proof,
						row.subdomain,
						row.content,
						row.tables,
						row.revoked ? 1 : 0,
					])
				}
			})
		},
		lookup(id: Digest) {
			const row = stmtLookup.get([id])
			if (row === undefined) return undefined
			return Object.freeze({
				source: readSQLiteString(row, 'source_id'),
				proof: parseLakeLicenceProof(row['proof']),
				subdomain: readSQLiteString(row, 'subdomain'),
				content: readSQLiteString(row, 'content_sha256'),
				tables: readSQLiteNumber(row, 'table_count'),
				revoked: readSQLiteNumber(row, 'revoked') === 1,
			})
		},
		mark(id: Digest): void {
			stmtMark.execute([id])
		},
		close(): void {
			db.close()
		},
	}
}

/** Opens an out-of-core SQLite scratch sorter and budget selector for curriculum exports. */
export function createExportScratchIndex(scratchDbPath: string): ExportScratchIndex {
	const db = createSQLiteDatabase({ path: scratchDbPath })
	db.connect()
	db.execute(`
		PRAGMA journal_mode = WAL;
		PRAGMA synchronous = OFF;
		PRAGMA temp_store = MEMORY;
		CREATE TABLE IF NOT EXISTS candidates (
			rank TEXT NOT NULL,
			id TEXT NOT NULL,
			shard TEXT NOT NULL,
			tokens INTEGER NOT NULL,
			content_sha256 TEXT NOT NULL
		) STRICT;
		CREATE INDEX IF NOT EXISTS idx_candidates_rank ON candidates (rank, id);
		CREATE TABLE IF NOT EXISTS selected_docs (
			id TEXT PRIMARY KEY,
			shard TEXT NOT NULL,
			tokens INTEGER NOT NULL,
			content_sha256 TEXT NOT NULL
		) WITHOUT ROWID, STRICT;
	`)
	const stmtInsertCandidate = db.prepare(
		'INSERT INTO candidates (rank, id, shard, tokens, content_sha256) VALUES (?, ?, ?, ?, ?)',
	)
	const stmtIterOrdered = db.prepare(
		'SELECT id, shard, tokens, content_sha256 FROM candidates ORDER BY rank ASC, id ASC',
	)
	const stmtInsertSelected = db.prepare(
		'INSERT OR IGNORE INTO selected_docs (id, shard, tokens, content_sha256) VALUES (?, ?, ?, ?)',
	)
	const stmtListShards = db.prepare('SELECT DISTINCT shard FROM selected_docs ORDER BY shard ASC')
	const stmtLookupSelected = db.prepare('SELECT content_sha256 FROM selected_docs WHERE id = ?')
	return {
		add(rows): void {
			db.transact(() => {
				for (const row of rows) {
					stmtInsertCandidate.execute([row.rank, row.id, row.shard, row.tokens, row.content])
				}
			})
		},
		select(budget: number): {
			readonly rows: number
			readonly tokens: number
		} {
			const tally = { rows: 0, tokens: 0 }
			db.transact(() => {
				for (const row of stmtIterOrdered.iterate()) {
					const id = readSQLiteString(row, 'id')
					const shard = readSQLiteString(row, 'shard')
					const tokens = readSQLiteNumber(row, 'tokens')
					const content = readSQLiteString(row, 'content_sha256')
					if (tally.tokens + tokens > budget) {
						if (tally.rows > 0) continue
					}
					stmtInsertSelected.execute([id, shard, tokens, content])
					tally.rows += 1
					tally.tokens += tokens
					if (tally.tokens >= budget) break
				}
			})
			return Object.freeze(tally)
		},
		shards(): readonly string[] {
			return stmtListShards.all().map((row) => readSQLiteString(row, 'shard'))
		},
		get(id: Digest): { readonly content: Digest } | undefined {
			const row = stmtLookupSelected.get([id])
			if (row === undefined) return undefined
			return Object.freeze({ content: readSQLiteString(row, 'content_sha256') })
		},
		close(): void {
			db.close()
		},
	}
}

/** Opens an out-of-core SQLite set tracking shard records during Gate 4 release publishing. */
export function createPublishSeenIndex(scratchDbPath: string): PublishSeenIndex {
	const db = createSQLiteDatabase({ path: scratchDbPath })
	db.connect()
	db.execute(`
		PRAGMA journal_mode = WAL;
		PRAGMA synchronous = OFF;
		PRAGMA temp_store = MEMORY;
		CREATE TABLE IF NOT EXISTS seen_records (
			id TEXT PRIMARY KEY
		) WITHOUT ROWID, STRICT;
	`)
	const stmtClaim = db.prepare('INSERT OR IGNORE INTO seen_records (id) VALUES (?)')
	const tally = { seen: 0 }
	return {
		claim(id: Digest): boolean {
			const res = stmtClaim.execute([id])
			if (Number(res.changes) > 0) {
				tally.seen += 1
				return true
			}
			return false
		},
		get count(): number {
			return tally.seen
		},
		close(): void {
			db.close()
		},
	}
}

/** Streams surviving shard rows as canonical `LakeRawInput` objects while skipping revoked records. */
export async function* iterateReleaseInputs(params: {
	readonly shards: readonly LakeShard[]
	readonly sourceDir: string
	readonly shardReader: ShardStoreInterface
	readonly sourceById: ReadonlyMap<Digest, LakeSource>
	readonly scratch: RecleanScratchIndex
	readonly tallies: { scanned: number; tokensBefore: number }
}): AsyncGenerator<LakeRawInput> {
	for (const shard of params.shards) {
		const shardFile = resolveContainedReleasePath(params.sourceDir, shard.path)
		for await (const row of params.shardReader.read(shardFile)) {
			params.tallies.scanned += 1
			params.tallies.tokensBefore += row.tokens
			const prev = params.scratch.lookup(row.record)
			if (prev === undefined) {
				throw new FoundryError(`Source shard record "${row.record}" missing from source catalog.`, {
					code: 'CATALOG',
				})
			}
			if (prev.revoked) {
				continue
			}
			const sourceMeta = params.sourceById.get(prev.source)
			const rawInput: LakeRawInput = Object.freeze({
				key: row.key,
				source: Object.freeze({
					name: row.source,
					locator: sourceMeta?.locator ?? `foundry://reclean/${row.source}`,
					publisher: sourceMeta?.publisher ?? row.source,
					date: row.date,
				}),
				format: row.format,
				domain: row.domain,
				...(prev.subdomain.length === 0 ? {} : { subdomain: prev.subdomain }),
				language: row.language,
				structure: row.structure,
				origin: row.origin,
				generator: row.generator,
				canonical: true,
				parent: row.parent,
				chunk: row.chunk,
				payload: row.text,
				licence: Object.freeze({
					identifier: row.licence,
					evidence: row.evidence,
					proof: prev.proof,
					...(row.attribution === undefined ? {} : { attribution: row.attribution }),
					...(sourceMeta?.compilation === undefined ? {} : { compilation: sourceMeta.compilation }),
					verified: sourceMeta?.verified ?? false,
				}),
			})
			yield rawInput
		}
	}
}

/** Builds a clean `LakeRecleanDiff` summary object from before/after counts. */
export function buildLakeRecleanDiff(params: {
	readonly scanned: number
	readonly retained: number
	readonly promoted: number
	readonly updated: number
	readonly quarantined: number
	readonly sealDropped: number
	readonly duplicateDropped: number
	readonly revokedDropped: number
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
			revoked: params.revokedDropped,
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
