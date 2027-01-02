import type { Digest, TokenizerInterface } from '@orkestrel/infer'
import type { IntakeInterface } from '@orkestrel/intake'
import type { DocumentDeclaration, ReadNumber } from '@orkestrel/interpret'
import type { LayoutDocument, LayoutNode, LayoutTable } from '@orkestrel/markdown'
import type { SQLiteDatabaseInterface, SQLiteRow, SQLiteValue } from '@orkestrel/sqlite'
import type {
	EditAuditorInterface,
	FoundryErrorCode,
	FoundryScore,
	FoundryTier,
	FoundryZone,
	LakeDensityClass,
	LakeDocument,
	LakeFeedRow,
	LakeModality,
	LakeRecleanDiff,
	LakeReleaseManifest,
	LakeShard,
	LakeShardRow,
	LakeSignalMode,
	LakeSource,
	LakeSourceFormat,
	LakeStructure,
	LakeTokenCount,
	ProseArtifactCode,
	ProseEditClass,
	ProseRepairTag,
	ProseRubricScore,
} from '@src/core'
import type { FoundryHygieneProfile, PIIScrubOptions } from '@src/core'
import type {
	CatalogQuarantine,
	CatalogQuery,
	CatalogStoreInterface,
	DriveRemoteEntry,
	FeedSlotPolicy,
	FoundryFeedAuditFailure,
	FoundryFeedAuditInput,
	FoundryFeedAuditResult,
	FoundryGroundInput,
	FoundryGroundResult,
	FoundryNumericAuditInput,
	FoundryNumericAuditResult,
	FoundryNumericDefect,
	FoundryOperandOrigin,
	FoundryPercentScale,
	FoundryReading,
	FreezeBandPolicy,
	LakeCleanPrior,
	LakeParquetFunction,
	LakeRawInput,
	LakeTokenizerFunction,
	LakeZoneSwapPlan,
	ProseCandidateWire,
	RecleanScratchIndexInterface,
	SealEntityMatchOptions,
	SealGuardInterface,
	ShardRowLocation,
	ShardStoreInterface,
	SovereignOutboundCandidate,
	SymlinkResolution,
	TarByteQueueInterface,
	TarEntryHeader,
	ZipCentralEntry,
	ZoneWorkspace,
	ZstdDecodeFunction,
	ZstdFrameOptions,
	ZstdFrameResult,
	ZstdFrameWriterInterface,
} from './types.js'
import {
	attempt,
	canonicalStringify,
	defaultOption,
	instanceOf,
	isArray,
	isBoolean,
	isFiniteNumber,
	isNonNegativeInteger,
	isObject,
	isRecord,
	isSafeInteger,
	isString,
	isSuccess,
	optionFaultToError,
	optionalOption,
	parseJSON,
	resolveOptions,
	seededRandom,
	settle,
} from '@orkestrel/contract'
import { createCSVWriter } from '@orkestrel/csv'
import { parseDocument } from '@orkestrel/html'
import { UTF8_ENCODER } from '@orkestrel/infer'
import { createIntake } from '@orkestrel/intake'
import { scanDeclarations, scanNumbers } from '@orkestrel/interpret'
import { htmlToMarkdown, parseCSVLayout, parseLayout, renderMarkdown } from '@orkestrel/markdown'
import { createMSG, messageToHTML, parseEML } from '@orkestrel/msg'
import { createNDJSONParser } from '@orkestrel/ndjson'
import {
	createPDFDocument,
	createPDFInMemorySource,
	createPDFPageAnalyzer,
	inferPDFPageCategory,
	renderPDFText,
} from '@orkestrel/pdf'
import { checkRowProvenance, extractNormalizedWords, isRowProvenance } from '@orkestrel/train'
import { execute } from '@orkestrel/process/server'
import { createSQLiteDatabase } from '@orkestrel/sqlite'
import { createHash, createHmac, randomUUID } from 'node:crypto'
import {
	closeSync,
	cpSync,
	createReadStream,
	createWriteStream,
	existsSync,
	fstatSync,
	fsyncSync,
	linkSync,
	lstatSync,
	mkdirSync,
	openSync,
	readdirSync,
	readFileSync,
	readSync,
	readlinkSync,
	realpathSync,
	renameSync,
	rmSync,
	statSync,
	unlinkSync,
	writeFileSync,
	writeSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import {
	dirname,
	isAbsolute,
	join,
	parse as parsePath,
	relative,
	resolve,
	sep as pathSep,
} from 'node:path'
import { PassThrough } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
	constants as zlibConstants,
	createZstdDecompress,
	zstdCompress,
	zstdCompressSync,
	zstdDecompressSync,
} from 'node:zlib'
import {
	classifyFoundryLicence,
	classifyTokenBucket,
	computeSampleKey,
	extractNumberMultiset,
	FOUNDRY_ADAPTER_LICENCES,
	FOUNDRY_APPLICATION_IDS,
	FOUNDRY_CHUNK_CHAR_LIMIT,
	FOUNDRY_EVALUATION_LICENCES,
	FOUNDRY_HYGIENE_VERSION,
	FOUNDRY_MD_HEADER_DELIM_PATTERN,
	FOUNDRY_SOVEREIGN_LICENCES,
	FOUNDRY_ZERO_DIGEST,
	FoundryError,
	isFoundryDigestString,
	isFoundryError,
	isFoundryHygieneProfile,
	isLakeReleaseManifest,
	isProseArtifactCode,
	isProseEditClass,
	isSafeRelativeManifestPath,
	normalizeFoundryText,
	parseFoundryValue,
	PROSE_BACKTICK_PATTERN,
	PROSE_H2_LINE_PATTERN,
	PROSE_H3_PLUS_PATTERN,
	PROSE_MODIFICATION_DETERMINISTIC_STRIP,
	PROSE_REWRITE_TAGS,
	scanHygiene,
	scanPromptHygiene,
	scrubFoundryPII,
	splitFoundryTextChunks,
	stripLatexPreamble,
} from '@src/core'
import {
	CFB_MAGIC_PREFIX,
	DEFAULT_CATALOG_BATCH_LIMIT,
	DEFAULT_DIGEST_CHUNK_BYTES,
	DEFAULT_FORBIDDEN_EXPORT_PATTERNS,
	DEFAULT_GROUND_ABSOLUTE_TOLERANCE,
	DEFAULT_GROUND_CONSTANTS,
	DEFAULT_GROUND_RELATIVE_TOLERANCE,
	DEFAULT_GROUND_SCALES,
	DEFAULT_SEAL_BLOOM_BYTES,
	DEFAULT_SEAL_BLOOM_SEED_LABEL,
	DEFAULT_SEAL_MAX_ENTITY_WORDS,
	DEFAULT_ZSTD_FRAME_BYTES,
	DEFAULT_ZSTD_FRAME_CONCURRENCY,
	DEFAULT_ZSTD_LEVEL,
	EMPTY_LAYOUT_DOCUMENT,
	FOUNDRY_EMPTY_BUFFER,
	FOUNDRY_SIGNALS_VERSION,
	FOUNDRY_TEXT_FORMAT_OPTIONS,
	MINIMUM_ZSTD_NODE_VERSION,
	PDF_MAGIC_PREFIX,
	PIPELINE_WORKER_DEFAULT_LIMIT,
	PIPELINE_WORKER_DEFAULTS,
	PROSE_CHUNK_SHARD_PATTERN,
	PROSE_LIST_LINE_PATTERN,
	PROSE_SEALS_PATH_PATTERN,
	SEAL_BOILERPLATE_ABSTAIN_REASON_MAP,
	SEAL_BOILERPLATE_HINT_PATTERN,
	SEAL_IGNORED_METADATA_KEYS,
	SEAL_PRIMARY_TEXT_KEYS,
	TAR_BLOCK_BYTES,
	ZIP_CENTRAL_SIGNATURE,
	ZIP_EOCD_SIGNATURE,
	ZIP64_EOCD_LOCATOR_SIGNATURE,
	ZIP64_EOCD_SIGNATURE,
	ZIP64_EXTRA_ID,
	ZSTD_PROBE_TEXTS,
} from './constants.js'
import {
	parseFoundryOriginValue,
	parseFoundryTierValue,
	parseFoundryVerifierClass,
	parseFoundryZoneValue,
	parseGDriveEntryList,
	parseHygieneStatusValue,
	parseLakeBucketValue,
	parseLakeDensityValue,
	parseLakeLicenceProof,
	parseLakeModalityValue,
	parseLakeSourceFormatValue,
	parseLakeStructureValue,
	parsePAXHeaderRecords,
	parseShardCompressionValue,
	parseShardRowObject,
	parseSpoolLocation,
	parseTarHeaderBlock,
	parseTokenModeValue,
} from './parsers.js'
import { TarByteQueue } from './archives/TarByteQueue.js'
import {
	isSafeArchiveMember,
	isSafeReleaseName,
	isSealGuardInterface,
	isShardLimit,
	isZstdLevel,
} from './validators.js'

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
	const normalizedEvidenceSql =
		"(' ' || replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(lower(evidence), char(9), ' '), char(10), ' '), char(13), ' '), char(160), ' '), '  ', ' '), '  ', ' '), '  ', ' '), '  ', ' '), '  ', ' '), '  ', ' ') || ' ')"
	const unicodeDelimiterGlob =
		'[] \t\n\r!-/:-@[\\^_`{-~\u00a0\u00ab\u00bb\u2000-\u200a\u2010-\u2027\u202f-\u205f\u3000-\u3003\u3008-\u3011\u3014-\u301f\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65]'
	const statuteClause = `(${[
		'17 u.s.c. 105',
		'17 u.s.c.105',
		'17 u.s.c. § 105',
		'17 u.s.c. §105',
		'17 u.s.c.§ 105',
		'17 u.s.c.§105',
		'17 u.s.c. s. 105',
		'17 u.s.c. s.105',
		'17 u.s.c.s. 105',
		'17 u.s.c.s.105',
	]
		.map((form) => `${normalizedEvidenceSql} GLOB '*${unicodeDelimiterGlob}${form}[^0-9]*'`)
		.join(' OR ')})`
	const attributionClause = `licence IN (${waivedAttributionList}) OR (attribution IS NOT NULL AND length(trim(attribution)) > 0)`

	const sourceLicenceCheck =
		zone === 'sovereign'
			? `CHECK (licence IN (${sovereignList}))`
			: zone === 'adapter'
				? `CHECK (licence IN (${adapterAndSovereignList}))`
				: 'CHECK (length(licence) > 0)'

	const sourceZoneCheck =
		zone === 'sovereign'
			? 'verified INTEGER NOT NULL DEFAULT 1 CHECK (verified = 1),'
			: 'verified INTEGER NOT NULL DEFAULT 1 CHECK (verified IN (0, 1)),'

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
			signals_version TEXT NOT NULL,
			signal_mode TEXT NOT NULL CHECK (signal_mode IN ('full', 'fast')),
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
			${sourceZoneCheck}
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
			category TEXT NOT NULL CHECK (length(trim(category)) > 0),
			domain TEXT NOT NULL CHECK (length(trim(domain)) > 0),
			subdomain TEXT NOT NULL,
			language TEXT NOT NULL CHECK (length(trim(language)) > 0),
			modality TEXT NOT NULL CHECK (modality IN ('text', 'code', 'tabular', 'symbolic', 'mixed')),
			structure TEXT NOT NULL CHECK (structure IN ('prose', 'brief', 'list', 'table', 'record', 'dialogue', 'source', 'commit')),
			format TEXT NOT NULL,
			origin TEXT NOT NULL CHECK (origin IN ('human', 'symbolic', 'model')),
			verifier TEXT NOT NULL DEFAULT 'none' CHECK (verifier IN ('none', 'compiler', 'executor', 'validator', 'replay')),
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
		CREATE INDEX IF NOT EXISTS idx_records_order ON records (sample_key, id);
		CREATE INDEX IF NOT EXISTS idx_records_eligible_order ON records (eligible, sample_key, id);
		CREATE INDEX IF NOT EXISTS idx_records_curriculum ON records (category, domain, token_bucket, density, sample_key, id) WHERE eligible = 1 AND revoked = 0;
		CREATE INDEX IF NOT EXISTS idx_records_shard ON records (shard, line_number, byte_offset);
		CREATE INDEX IF NOT EXISTS idx_records_parent ON records (parent_sha256, chunk_index);
		CREATE INDEX IF NOT EXISTS idx_records_seal ON records (seal_verified, seal_digest);
		CREATE INDEX IF NOT EXISTS idx_sources_name_id ON sources (name, id);
		CREATE INDEX IF NOT EXISTS idx_records_provenance ON records (origin, verifier, generator, tier);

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

/** Unwraps a parsed catalog field or throws a `CATALOG` `FoundryError` naming `field`. */
export function requireCatalogField<T>(parsed: T | undefined, field: string, value: unknown): T {
	if (parsed !== undefined) return parsed
	throw new FoundryError(`Invalid ${field} literal "${String(value)}".`, { code: 'CATALOG' })
}

/** Validates a decoded shard row object inside `shardPath` or throws an `ARCHIVE` `FoundryError`. */
export function requireShardRow(value: unknown, shardPath: string): LakeShardRow {
	const parsed = parseShardRowObject(value)
	if (parsed !== undefined) return parsed
	throw new FoundryError(`Invalid LakeShardRow payload in "${shardPath}".`, {
		code: 'ARCHIVE',
		context: { path: shardPath },
	})
}

/** Decodes `gdrive` CLI JSON stdout into remote file entries or throws a `PUBLISH` `FoundryError`. */
export function requireGDriveEntries(stdout: string): readonly DriveRemoteEntry[] {
	const trimmed = isString(stdout) ? stdout.trim() : ''
	if (trimmed.length === 0) {
		throw new FoundryError('Drive CLI returned empty listing output.', { code: 'PUBLISH' })
	}
	const jsonOutcome = parseJSON(trimmed)
	if (
		jsonOutcome === undefined ||
		(jsonOutcome !== null &&
			!isArray(jsonOutcome) &&
			(!isRecord(jsonOutcome) || !isArray(jsonOutcome['files'])))
	) {
		throw new FoundryError('Drive CLI returned malformed listing JSON.', { code: 'PUBLISH' })
	}
	const parsed = parseGDriveEntryList(stdout)
	if (parsed !== undefined) return parsed
	throw new FoundryError('Drive CLI listing entry missing required id, name, or byte size.', {
		code: 'PUBLISH',
	})
}

/** Reads and verifies a 512-byte POSIX, GNU, or PAX tar header block, throwing on checksum or layout errors. */
export function readTarHeaderBlock(header: Buffer): TarEntryHeader {
	if (!Buffer.isBuffer(header) || header.length !== TAR_BLOCK_BYTES) {
		throw new FoundryError('Truncated tar header block.', { code: 'ARCHIVE' })
	}
	const parsed = parseTarHeaderBlock(header)
	if (parsed !== undefined) return parsed
	throw new FoundryError('Tar header checksum or octal field verification failed.', {
		code: 'ARCHIVE',
	})
}

/** Reads POSIX PAX extended header length-prefixed records from raw UTF-8 bytes. */
export function readPAXHeaderRecords(payload: Uint8Array): ReadonlyMap<string, string> {
	const parsed = parsePAXHeaderRecords(payload)
	if (parsed !== undefined) return parsed
	throw new FoundryError('Malformed PAX header record byte length.', { code: 'ARCHIVE' })
}

/** Validates one decoded location spool entry against `sourcePath` or throws an `ARCHIVE` `FoundryError`. */
export function requireSpoolLocation(
	entry: Readonly<Record<string, unknown>>,
	sourcePath?: string,
): ShardRowLocation {
	const parsed = parseSpoolLocation(entry)
	if (parsed !== undefined) return parsed
	const qualifier = sourcePath === undefined ? '' : ` in "${sourcePath}"`
	throw new FoundryError(`Invalid location spool entry "${String(entry['record'])}"${qualifier}.`, {
		code: 'ARCHIVE',
	})
}

/** Converts one `shards` SQLite row into a frozen `LakeShard` descriptor. */
export function rowToLakeShard(row: SQLiteRow): LakeShard {
	const compressedDigest = readSQLiteOptionalString(row, 'sha256_compressed')
	return Object.freeze({
		id: readSQLiteString(row, 'id'),
		release: readSQLiteString(row, 'release'),
		zone: requireCatalogField(parseFoundryZoneValue(row['zone']), 'zone', row['zone']),
		path: readSQLiteString(row, 'path'),
		compression: requireCatalogField(
			parseShardCompressionValue(row['compression']),
			'shard compression',
			row['compression'],
		),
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
	const rawVerifier = row['verifier']
	const verifier =
		rawVerifier === undefined || rawVerifier === null
			? undefined
			: requireCatalogField(parseFoundryVerifierClass(rawVerifier), 'verifier', rawVerifier)
	return Object.freeze({
		id: readSQLiteString(row, 'id'),
		...(parent === undefined ? {} : { parent }),
		source: readSQLiteString(row, 'source'),
		key: readSQLiteString(row, 'key'),
		cluster: readSQLiteString(row, 'cluster'),
		licence: readSQLiteString(row, 'licence'),
		evidence: readSQLiteString(row, 'evidence'),
		proof: requireCatalogField(parseLakeLicenceProof(row['proof']), 'licence proof', row['proof']),
		...(attribution === undefined ? {} : { attribution }),
		zone: requireCatalogField(parseFoundryZoneValue(row['zone']), 'zone', row['zone']),
		eligible: readSQLiteNumber(row, 'eligible') === 1,
		tier: requireCatalogField(parseFoundryTierValue(row['tier']), 'quality tier', row['tier']),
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
			modality: requireCatalogField(
				parseLakeModalityValue(row['modality']),
				'modality',
				row['modality'],
			),
			structure: requireCatalogField(
				parseLakeStructureValue(row['structure']),
				'structure',
				row['structure'],
			),
			format: requireCatalogField(
				parseLakeSourceFormatValue(row['format']),
				'source format',
				row['format'],
			),
			origin: requireCatalogField(parseFoundryOriginValue(row['origin']), 'origin', row['origin']),
			...(verifier === undefined || verifier === 'none' ? {} : { verifier }),
			generator: readSQLiteString(row, 'generator'),
		}),
		hygiene: Object.freeze({
			status: requireCatalogField(
				parseHygieneStatusValue(row['hygiene_status']),
				'hygiene status',
				row['hygiene_status'],
			),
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
			density: requireCatalogField(
				parseLakeDensityValue(row['density']),
				'density class',
				row['density'],
			),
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
			mode: requireCatalogField(
				parseTokenModeValue(row['token_mode']),
				'token mode',
				row['token_mode'],
			),
			...(tokenizer === undefined ? {} : { tokenizer }),
			bucket: requireCatalogField(
				parseLakeBucketValue(row['token_bucket']),
				'token bucket',
				row['token_bucket'],
			),
		}),
		sample: readSQLiteNumber(row, 'sample_key'),
	})
}

/** Builds validated parameterized `WHERE`, `LIMIT`, and `OFFSET` fragments for `CatalogQuery` filters. */
export function buildCatalogWhereClause(
	filter: CatalogQuery,
	options?: {
		readonly label?: string
		readonly zone?: FoundryZone
		readonly revoked?: boolean
	},
): {
	readonly where: string
	readonly limit: string
	readonly offset: string
	readonly params: readonly SQLiteValue[]
} {
	const label = options?.label ?? 'Catalog query'
	if (
		filter.limit !== undefined &&
		(!isSafeInteger(filter.limit) || filter.limit < 1 || filter.limit > DEFAULT_CATALOG_BATCH_LIMIT)
	) {
		throw new FoundryError(`${label} limit must be a positive safe integer.`, {
			code: 'CATALOG',
		})
	}
	if (filter.offset !== undefined && (!isSafeInteger(filter.offset) || filter.offset < 0)) {
		throw new FoundryError(`${label} offset must be a non-negative safe integer.`, {
			code: 'CATALOG',
		})
	}
	if (filter.ceiling !== undefined && (!isSafeInteger(filter.ceiling) || filter.ceiling < 0)) {
		throw new FoundryError(`${label} ceiling must be a non-negative safe integer.`, {
			code: 'CATALOG',
		})
	}
	const filterPairs: ReadonlyArray<readonly [string, SQLiteValue | undefined]> = [
		['domain = ?', filter.domain],
		['category = ?', filter.category],
		['language = ?', filter.language],
		['modality = ?', filter.modality],
		['licence = ?', filter.licence],
		['token_bucket = ?', filter.bucket],
		['density = ?', filter.density],
		['origin = ?', filter.origin],
		['verifier = ?', filter.verifier],
		['generator = ?', filter.generator],
		['tier = ?', filter.tier],
		['sample_key <= ?', filter.ceiling],
	]
	const clauses: readonly string[] = [
		...(options?.zone === 'sovereign' ? ['eligible = 1'] : []),
		...(options?.revoked === true && filter.revoked !== true ? ['revoked = 0'] : []),
		...filterPairs.flatMap(([clause, value]) => (value === undefined ? [] : [clause])),
	]
	const params: readonly SQLiteValue[] = filterPairs.flatMap(([, value]) =>
		value === undefined ? [] : [value],
	)
	const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
	const limit =
		filter.limit !== undefined
			? `LIMIT ${String(filter.limit)}`
			: filter.offset !== undefined
				? 'LIMIT -1'
				: ''
	const offset = filter.offset !== undefined ? `OFFSET ${String(filter.offset)}` : ''
	return Object.freeze({ where, limit, offset, params: Object.freeze(params) })
}

/** Builds a parameterized `SELECT` statement over `records` with strict limit and index alignment. */
export function buildCatalogQuerySQL(
	filter: CatalogQuery,
	zone: FoundryZone = 'sovereign',
): {
	readonly sql: string
	readonly params: readonly SQLiteValue[]
} {
	const parts = buildCatalogWhereClause(filter, { label: 'Catalog query', zone, revoked: true })
	return {
		sql: `SELECT * FROM records ${parts.where} ORDER BY sample_key ASC, id ASC ${parts.limit} ${parts.offset}`.trim(),
		params: parts.params,
	}
}

/** Builds a lean projection query against the `trainable` sovereign view for curriculum export. */
export function buildExportProjectionSQL(filter: CatalogQuery): {
	readonly sql: string
	readonly params: readonly SQLiteValue[]
} {
	const parts = buildCatalogWhereClause(filter, { label: 'Export query', revoked: false })
	return {
		sql: `SELECT id, shard, sample_key, token_count, content_sha256, licence FROM trainable ${parts.where} ORDER BY sample_key ASC, id ASC ${parts.limit} ${parts.offset}`.trim(),
		params: parts.params,
	}
}

/**
 * Asserts that one outbound candidate satisfies every sovereign release condition, failing closed.
 *
 * @remarks
 * Requires the `sovereign` zone, an eligible and unrevoked record, a `human` or `symbolic` origin,
 * zero model-derivation `depth` (absent counts as zero), and a licence that classifies as sovereign.
 * A supplied `path` must also match no forbidden export pattern and pass `seal.guard` when `seal` is given.
 *
 * @param candidate - Provenance, licence, and optional path of the outbound record or artifact
 * @param seal - Optional seal guard applied to `candidate.path`
 * @throws `FoundryError` with code `SEAL` when any condition fails
 *
 * @example
 * ```ts
 * import { assertSovereignOutboundAllowlist } from '@orkestrel/foundry/server'
 *
 * assertSovereignOutboundAllowlist({
 * 	zone: 'sovereign',
 * 	origin: 'human',
 * 	eligible: true,
 * 	revoked: false,
 * 	licence: 'CC0-1.0',
 * 	evidence: 'LICENSE file',
 * }) // returns without throwing
 * ```
 */
export function assertSovereignOutboundAllowlist(
	candidate: SovereignOutboundCandidate,
	seal?: SealGuardInterface,
): void {
	const conditions: ReadonlyArray<readonly [string, boolean]> = [
		['zone', candidate.zone === 'sovereign'],
		['eligible', candidate.eligible === true],
		['revoked', candidate.revoked === false],
		['origin', candidate.origin === 'human' || candidate.origin === 'symbolic'],
		['depth', (candidate.depth ?? 0) === 0],
	]
	const failed = conditions.find(([, satisfied]) => !satisfied)
	if (failed !== undefined) {
		throw new FoundryError(`Refused outbound candidate failing the "${failed[0]}" condition.`, {
			code: 'SEAL',
			context: { condition: failed[0] },
		})
	}
	const classification = classifyFoundryLicence({
		identifier: candidate.licence,
		evidence: candidate.evidence,
		...(candidate.attribution === undefined ? {} : { attribution: candidate.attribution }),
		verified: true,
	})
	if (classification.zone !== 'sovereign') {
		throw new FoundryError(
			`Refused outbound candidate with non-sovereign licence "${candidate.licence}".`,
			{ code: 'SEAL', context: { condition: 'licence', reason: classification.reason } },
		)
	}
	const candidatePath = candidate.path
	if (candidatePath === undefined) return
	const normalizedPath = candidatePath.replaceAll('\\', '/')
	const forbiddenPatterns: readonly RegExp[] = [
		/(?:^|[\\/_.-])adapter(?:[-_./\\]|$)/iu,
		/(?:^|[\\/_.-])rephrase(?:[-_./\\]|$)/iu,
		...DEFAULT_FORBIDDEN_EXPORT_PATTERNS,
	]
	if (
		forbiddenPatterns.some((pattern) => pattern.test(candidatePath) || pattern.test(normalizedPath))
	) {
		throw new FoundryError(`Refused outbound candidate at forbidden path "${candidatePath}".`, {
			code: 'SEAL',
			context: { condition: 'path' },
		})
	}
	seal?.guard(candidatePath)
}

/**
 * Extracts normalized words through `extractNormalizedWords`, reusing the results of the eight latest texts.
 *
 * @remarks
 * Sealing and MinHash hashing read the same chunk text back to back, so an eight-entry memo keyed by the
 * exact text avoids tokenizing it twice. `isAscii` reports whether `text` holds only printable ASCII,
 * tabs, and line breaks.
 *
 * @param text - Source text to tokenize
 * @returns The normalized words in source order and the ASCII flag
 *
 * @example
 * ```ts
 * import { extractCachedNormalizedWords } from '@orkestrel/foundry/server'
 *
 * extractCachedNormalizedWords('Revenue grew 12%') // { words: ['revenue', 'grew', '12'], isAscii: true }
 * ```
 */
export function extractCachedNormalizedWords(text: string): {
	readonly words: readonly string[]
	readonly isAscii: boolean
} {
	const slot = Symbol.for('@orkestrel/foundry:normalizedWords')
	const existing: unknown = Reflect.get(extractCachedNormalizedWords, slot)
	const recent: Map<string, { readonly words: readonly string[]; readonly isAscii: boolean }> =
		existing instanceof Map ? existing : new Map()
	if (!(existing instanceof Map)) {
		Reflect.set(extractCachedNormalizedWords, slot, recent)
	}
	const cached = recent.get(text)
	if (cached !== undefined) return cached
	const entry = Object.freeze({
		words: extractNormalizedWords(text),
		isAscii: !/[^ -~\r\n\t]/u.test(text),
	})
	if (recent.size >= 8) {
		for (const oldest of recent.keys()) {
			recent.delete(oldest)
			break
		}
	}
	recent.set(text, entry)
	return entry
}

/**
 * Computes the default MinHash signature from already normalized words.
 *
 * @remarks
 * Returns the same 64 values as `computeMinHashSignature(text)` with its default shingle width (`5`),
 * permutation count (`64`), and seed (`0`), and derives the permutation salts once per process.
 *
 * @param words - Words returned by `extractCachedNormalizedWords`
 * @param isAscii - If `true`, every word holds only ASCII characters; if `false`, words are hashed as UTF-8
 * @returns The 64-value signature, filled with `0xffffffff` when `words` is empty
 *
 * @example
 * ```ts
 * import {
 * 	computeFastMinHashFromWords,
 * 	extractCachedNormalizedWords,
 * } from '@orkestrel/foundry/server'
 *
 * const { words, isAscii } = extractCachedNormalizedWords('Gross margin rose to twelve percent.')
 * computeFastMinHashFromWords(words, isAscii).length // 64
 * ```
 */
export function computeFastMinHashFromWords(
	words: readonly string[],
	isAscii: boolean,
): Uint32Array {
	const permutations = 64
	const shingle = 5
	const signature = new Uint32Array(permutations)
	if (words.length === 0) return signature.fill(0xffffffff)

	const slot = Symbol.for('@orkestrel/foundry:minHashSalts')
	const existing: unknown = Reflect.get(computeFastMinHashFromWords, slot)
	const salts = existing instanceof Uint32Array ? existing : new Uint32Array(permutations * 4)
	if (!(existing instanceof Uint32Array)) {
		const random = seededRandom(0)
		for (let index = 0; index < salts.length; index += 1) {
			salts[index] = (Math.floor(random() * 4_294_967_296) | 1) >>> 0
		}
		Reflect.set(computeFastMinHashFromWords, slot, salts)
	}

	const joined = words.join(' ')
	const bytes = isAscii ? Buffer.from(joined, 'latin1') : UTF8_ENCODER.encode(joined)
	const starts = new Int32Array(words.length)
	const ends = new Int32Array(words.length)
	let wordIndex = 0
	for (let pos = 0; pos < bytes.length; pos += 1) {
		if (bytes[pos] === 0x20) {
			ends[wordIndex] = pos
			wordIndex += 1
			starts[wordIndex] = pos + 1
		}
	}
	ends[wordIndex] = bytes.length

	// Texts of five words or fewer form one shingle over every word.
	const shingleCount = Math.max(1, words.length - shingle + 1)
	const hashes = new Uint32Array(shingleCount * 2)
	let filled = 0
	for (let start = 0; start < shingleCount; start += 1) {
		const from = starts[start] ?? 0
		const until = ends[Math.min(start + shingle, words.length) - 1] ?? bytes.length
		let first = 0x811c9dc5
		let second = 0x9e3779b1
		for (let pos = from; pos < until; pos += 1) {
			const byte = bytes[pos] ?? 0
			first = Math.imul(first ^ byte, 0x01000193) >>> 0
			second = Math.imul(second ^ byte, 0x85ebca6b) >>> 0
		}
		if (filled === 0 || hashes[filled - 2] !== first || hashes[filled - 1] !== second) {
			hashes[filled] = first
			hashes[filled + 1] = second
			filled += 2
		}
	}

	for (let permutation = 0; permutation < permutations; permutation += 1) {
		const base = permutation * 4
		const firstSalt = salts[base] ?? 1
		const secondSalt = salts[base + 1] ?? 1
		const thirdSalt = salts[base + 2] ?? 1
		const fourthSalt = salts[base + 3] ?? 1
		let minimum = 0xffffffff
		for (let pair = 0; pair < filled; pair += 2) {
			const combined =
				(Math.imul((hashes[pair] ?? 0) ^ firstSalt, secondSalt) +
					Math.imul((hashes[pair + 1] ?? 0) ^ thirdSalt, fourthSalt)) >>>
				0
			const firstMix = Math.imul(combined ^ (combined >>> 16), 0x7feb352d) >>> 0
			const secondMix = Math.imul(firstMix ^ (firstMix >>> 15), 0x846ca68b) >>> 0
			const mixed = (secondMix ^ (secondMix >>> 16)) >>> 0
			if (mixed < minimum) minimum = mixed
		}
		signature[permutation] = minimum
	}
	return signature
}

/** Computes a keyed HMAC-SHA256 hex digest over UTF-8 text using the local workstation seal key. */
export function computeKeyedHMAC(key: Uint8Array, value: string): string {
	return createHmac('sha256', key).update(value, 'utf8').digest('hex')
}

/** Computes a keyed HMAC-SHA256 hex digest over raw binary bytes using the local workstation seal key. */
export function computeKeyedBufferHMAC(key: Uint8Array, data: Uint8Array): string {
	return createHmac('sha256', key).update(data).digest('hex')
}

/** Streams a local file in fixed 1 MiB chunks to compute its SHA-256 digest without 2 GiB caps. */
export function computeFileDigestSync(filePath: string, scratch?: Buffer): string {
	if (!isString(filePath) || filePath.trim().length === 0 || /\p{Cc}/u.test(filePath)) {
		throw new FoundryError(
			'Foundry file digest requires a non-empty file path without control characters.',
			{ code: 'ARGUMENT' },
		)
	}
	const hash = createHash('sha256')
	const fd = openSync(filePath, 'r')
	try {
		const useScratch = scratch !== undefined && scratch.byteLength > 0
		const fileSize = useScratch ? 0 : fstatSync(fd).size
		const chunk = useScratch
			? scratch
			: Buffer.allocUnsafe(fileSize > 0 ? Math.min(DEFAULT_DIGEST_CHUNK_BYTES, fileSize) : 4096)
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

/** Computes one keyed rolling pair accumulator over a word for `hashSealBloomPair`. */
export function mixSealBloomWord(
	h1Init: number,
	h2Init: number,
	word: string,
	seedA: number,
	seedB: number,
	mulA: number,
	mulB: number,
): readonly [number, number] {
	let h1 = h1Init
	let h2 = h2Init
	for (let idx = 0; idx < word.length; idx += 1) {
		const code = word.charCodeAt(idx)
		h1 = Math.imul(h1 ^ (code + seedA), mulA) >>> 0
		h2 = Math.imul(h2 ^ (code + seedB), mulB) >>> 0
	}
	return Object.freeze([h1, h2])
}

/** Computes two keyed 32-bit bit indices for a normalized word pair without crypto allocations. */
export function hashSealBloomPair(
	seeds: readonly [number, number, number, number],
	firstWord: string,
	secondWord: string,
	bitCount: number,
): readonly [number, number] {
	const [midH1, midH2] = mixSealBloomWord(
		seeds[0] ^ 0x9e3779b9,
		seeds[1] ^ 0x85ebca6b,
		firstWord,
		0,
		seeds[2],
		0x01000193,
		0x85ebca6b,
	)
	const [rawH1, rawH2] = mixSealBloomWord(
		Math.imul(midH1 ^ 0xff, 0x01000193) >>> 0,
		Math.imul(midH2 ^ 0x55, 0xc2b2ae35) >>> 0,
		secondWord,
		seeds[3],
		0,
		0x01000193,
		0x27d4eb2f,
	)
	const h1 = (rawH1 ^ (rawH1 >>> 16)) >>> 0
	const h2 = (rawH2 ^ (rawH2 >>> 15)) >>> 0
	return Object.freeze([h1 % bitCount, h2 % bitCount])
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
	let midH1 = seeds[0] ^ 0x9e3779b9
	let midH2 = seeds[1] ^ 0x85ebca6b
	const s2 = seeds[2]
	for (let idx = 0; idx < firstWord.length; idx += 1) {
		const code = firstWord.charCodeAt(idx)
		midH1 = Math.imul(midH1 ^ code, 0x01000193) >>> 0
		midH2 = Math.imul(midH2 ^ (code + s2), 0x85ebca6b) >>> 0
	}
	let rawH1 = Math.imul(midH1 ^ 0xff, 0x01000193) >>> 0
	let rawH2 = Math.imul(midH2 ^ 0x55, 0xc2b2ae35) >>> 0
	const s3 = seeds[3]
	for (let idx = 0; idx < secondWord.length; idx += 1) {
		const code = secondWord.charCodeAt(idx)
		rawH1 = Math.imul(rawH1 ^ (code + s3), 0x01000193) >>> 0
		rawH2 = Math.imul(rawH2 ^ code, 0x27d4eb2f) >>> 0
	}
	const bitCount = bloom.length * 8
	const h1 = ((rawH1 ^ (rawH1 >>> 16)) >>> 0) % bitCount
	if (((bloom[h1 >>> 3] ?? 0) & (1 << (h1 & 7))) === 0) return false
	const h2 = ((rawH2 ^ (rawH2 >>> 15)) >>> 0) % bitCount
	return ((bloom[h2 >>> 3] ?? 0) & (1 << (h2 & 7))) !== 0
}

/** Folds apostrophes, dashes, Unicode compatibility forms, and zero-width marks before seal hashing. */
export function foldSealTypography(text: string): string {
	if (!/[^\u0020-\u007e\r\n\t]/u.test(text)) return text
	return text
		.replace(
			/(?:\u00AD|\u034F|\u180E|\u200B|\u200C|\u200D|\u200E|\u200F|\uFEFF|[\u202A-\u202E]|[\u2060-\u2069])/gu,
			'',
		)
		.normalize('NFKC')
		.replace(/\u0130|[iI]\u0307/gu, 'i')
		.replace(/[\u2018\u2019\u02BC\u2032\uFF07]/gu, "'")
		.replace(/[\u2010\u2011\u2012\u2013\u2014\u2015\u2212\uFE58\uFE63\uFF0D]/gu, '-')
}

/** Normalizes a ticker symbol, dotted share class, company phrase, or numeric SEC CIK into canonical entity tokens. */
export function normalizeSealEntity(rawEntity: string): string {
	const stripped = foldSealTypography(rawEntity).trim().toLowerCase().replace(/^\$+/u, '')
	if (stripped.length === 0) return ''
	const cikMatch = /^cik[-_:\s]*0*(\d{1,10})$/iu.exec(stripped)
	if (cikMatch !== null) {
		const digits = (cikMatch[1] ?? '').replace(/^0+/u, '')
		return `cik:${digits.length === 0 ? '0' : digits}`
	}
	if (/^\d{4,10}$/u.test(stripped)) {
		const digits = stripped.replace(/^0+/u, '')
		return `cik:${digits.length === 0 ? '0' : digits}`
	}
	const words = stripped
		.split(/\s+/u)
		.map((word) => word.replace(/[.,;:!?]+$/u, ''))
		.filter((word) => word.length > 0)
	if (words.length > 1) {
		return words.join(' ')
	}
	const single = words[0] ?? stripped
	return /^[\p{L}\p{N}]+(?:[/._-][\p{L}\p{N}]+)+$/u.test(single)
		? single.replace(/[/._-]+/gu, '.')
		: single
}

/**
 * Matches normalized tickers, possessives, share-class symbols, multi-word phrases, and SEC CIKs in one pass.
 *
 * @remarks Returns `true` as soon as a callback returns `true` for a matching single entity or phrase.
 */
export function matchesSealEntityText(
	normalizedText: string,
	options: SealEntityMatchOptions,
): boolean {
	if (!options.singles && !options.phrases) return false
	const lowerText = normalizedText.toLowerCase()
	const isAscii = !/[^\u0020-\u007e\r\n\t]/u.test(lowerText)
	const hasApostrophe = lowerText.includes("'")
	const hasSplitPunct =
		lowerText.includes('/') ||
		lowerText.includes('.') ||
		lowerText.includes('_') ||
		lowerText.includes('-')
	const hasAmpText = lowerText.includes('&')
	const hasTokenPunct = hasApostrophe || hasSplitPunct || hasAmpText
	const collectMultiTokens = Boolean(
		options.phrases && options.phrase !== undefined && hasTokenPunct,
	)
	const checkSingles = Boolean(options.singles && options.single !== undefined)
	const singleCb = options.single
	const seenSingles = checkSingles ? new Set<string>() : undefined

	const tokenWords: string[] | undefined = collectMultiTokens ? [] : undefined
	const tokenDiffIdx: number[] | undefined = collectMultiTokens ? [] : undefined
	const baseTokenWords: string[] | undefined = collectMultiTokens && hasApostrophe ? [] : undefined
	const baseDiffIdx: number[] | undefined = collectMultiTokens && hasApostrophe ? [] : undefined
	const punctSplitBaseWords: string[] | undefined =
		collectMultiTokens && hasSplitPunct ? [] : undefined
	const splitDiffIdx: number[] | undefined = collectMultiTokens && hasSplitPunct ? [] : undefined

	if (isAscii && (checkSingles || collectMultiTokens)) {
		const len = lowerText.length
		const scan = { i: 0 }
		const tokState = { token: '', hasApos: false, hasSplit: false, hasAmp: false }
		while (scan.i < len) {
			const c0 = lowerText.charCodeAt(scan.i)
			tokState.token = ''
			tokState.hasApos = false
			tokState.hasSplit = false
			tokState.hasAmp = false
			if (c0 === 38) {
				tokState.token = '&'
				tokState.hasAmp = true
				scan.i += 1
			} else if (
				(c0 >= 97 && c0 <= 122) ||
				(c0 >= 48 && c0 <= 57) ||
				(c0 === 36 &&
					scan.i + 1 < len &&
					((lowerText.charCodeAt(scan.i + 1) >= 97 && lowerText.charCodeAt(scan.i + 1) <= 122) ||
						(lowerText.charCodeAt(scan.i + 1) >= 48 && lowerText.charCodeAt(scan.i + 1) <= 57)))
			) {
				const tokenStart = c0 === 36 ? scan.i + 1 : scan.i
				scan.i = tokenStart + 1
				while (scan.i < len) {
					const ci = lowerText.charCodeAt(scan.i)
					if ((ci >= 97 && ci <= 122) || (ci >= 48 && ci <= 57)) {
						scan.i += 1
						continue
					}
					if (
						scan.i + 1 < len &&
						(ci === 38 || ci === 39 || ci === 47 || ci === 46 || ci === 95 || ci === 45)
					) {
						const next = lowerText.charCodeAt(scan.i + 1)
						if ((next >= 97 && next <= 122) || (next >= 48 && next <= 57)) {
							if (ci === 39) tokState.hasApos = true
							else if (ci === 38) tokState.hasAmp = true
							else tokState.hasSplit = true
							scan.i += 2
							continue
						}
					}
					break
				}
				if (scan.i < len && lowerText.charCodeAt(scan.i) === 39) {
					tokState.hasApos = true
					scan.i += 1
				}
				tokState.token = lowerText.slice(tokenStart, scan.i)
			} else {
				scan.i += 1
				continue
			}

			const { token, hasApos, hasSplit, hasAmp } = tokState
			if (token.length === 0) continue
			const hasAnyPunct = hasApos || hasSplit || hasAmp
			const baseToken = !hasApos
				? token
				: token.endsWith("'s") && token.length > 2
					? token.slice(0, -2)
					: token.endsWith("'") && token.length > 1
						? token.slice(0, -1)
						: token

			if (collectMultiTokens && tokenWords !== undefined && tokenDiffIdx !== undefined) {
				const tokIdx = tokenWords.length
				tokenWords.push(token)
				if (hasAnyPunct) tokenDiffIdx.push(tokIdx)
				if (hasApostrophe && baseTokenWords !== undefined && baseDiffIdx !== undefined) {
					const baseIdx = baseTokenWords.length
					baseTokenWords.push(baseToken)
					if (baseToken !== token) baseDiffIdx.push(baseIdx)
				}
				if (hasSplitPunct && punctSplitBaseWords !== undefined && splitDiffIdx !== undefined) {
					if (!hasSplit) {
						if (!hasApos) {
							const splitIdx = punctSplitBaseWords.length
							punctSplitBaseWords.push(token)
							if (hasAmp) splitDiffIdx.push(splitIdx)
						} else {
							const baseSeg =
								baseToken.endsWith("'s") && baseToken.length > 2
									? baseToken.slice(0, -2)
									: baseToken.endsWith("'") && baseToken.length > 1
										? baseToken.slice(0, -1)
										: baseToken
							const splitIdx = punctSplitBaseWords.length
							punctSplitBaseWords.push(baseSeg)
							if (baseSeg !== baseToken || hasAmp || baseSeg.includes("'")) {
								splitDiffIdx.push(splitIdx)
							}
						}
					} else {
						for (const seg of baseToken.split(/[/._-]+/u)) {
							if (seg.length === 0) continue
							const baseSeg =
								seg.endsWith("'s") && seg.length > 2
									? seg.slice(0, -2)
									: seg.endsWith("'") && seg.length > 1
										? seg.slice(0, -1)
										: seg
							const splitIdx = punctSplitBaseWords.length
							punctSplitBaseWords.push(baseSeg)
							if (baseSeg !== seg || baseSeg.includes('&') || baseSeg.includes("'")) {
								splitDiffIdx.push(splitIdx)
							}
						}
					}
				}
			}

			if (checkSingles && singleCb !== undefined && seenSingles !== undefined) {
				if (!hasAnyPunct) {
					if (!seenSingles.has(token)) {
						seenSingles.add(token)
						if (singleCb(token)) return true
					}
					const firstCode = token.charCodeAt(0)
					if (
						token.length >= 4 &&
						token.length <= 10 &&
						firstCode >= 48 &&
						firstCode <= 57 &&
						/^\d{4,10}$/u.test(token)
					) {
						const digits = token.replace(/^0+/u, '')
						const cik = `cik:${digits.length === 0 ? '0' : digits}`
						if (!seenSingles.has(cik)) {
							seenSingles.add(cik)
							if (singleCb(cik)) return true
						}
					}
				} else {
					for (const variant of baseToken === token ? [token] : [token, baseToken]) {
						if (!seenSingles.has(variant)) {
							seenSingles.add(variant)
							if (singleCb(variant)) return true
						}
						if (hasSplit || hasAmp) {
							if (hasSplit) {
								const dotted = variant.replace(/[/._-]+/gu, '.')
								if (dotted !== variant && !seenSingles.has(dotted)) {
									seenSingles.add(dotted)
									if (singleCb(dotted)) return true
								}
								for (const seg of variant.split(/[/._-]+/u)) {
									if (seg.length === 0) continue
									const baseSeg =
										seg.endsWith("'s") && seg.length > 2
											? seg.slice(0, -2)
											: seg.endsWith("'") && seg.length > 1
												? seg.slice(0, -1)
												: seg
									if (!seenSingles.has(seg)) {
										seenSingles.add(seg)
										if (singleCb(seg)) return true
									}
									if (baseSeg !== seg && !seenSingles.has(baseSeg)) {
										seenSingles.add(baseSeg)
										if (singleCb(baseSeg)) return true
									}
									if (!hasAmp) {
										const firstCode = seg.charCodeAt(0)
										if (
											seg.length >= 4 &&
											seg.length <= 10 &&
											firstCode >= 48 &&
											firstCode <= 57 &&
											/^\d{4,10}$/u.test(seg)
										) {
											const digits = seg.replace(/^0+/u, '')
											const cik = `cik:${digits.length === 0 ? '0' : digits}`
											if (!seenSingles.has(cik)) {
												seenSingles.add(cik)
												if (singleCb(cik)) return true
											}
										}
									}
								}
							}
							if (hasAmp) {
								for (const part of variant.split(/[&/._-]+/u)) {
									if (part.length === 0) continue
									const basePart =
										part.endsWith("'s") && part.length > 2
											? part.slice(0, -2)
											: part.endsWith("'") && part.length > 1
												? part.slice(0, -1)
												: part
									if (!seenSingles.has(part)) {
										seenSingles.add(part)
										if (singleCb(part)) return true
									}
									if (basePart !== part && !seenSingles.has(basePart)) {
										seenSingles.add(basePart)
										if (singleCb(basePart)) return true
									}
									const firstCode = part.charCodeAt(0)
									if (
										part.length >= 4 &&
										part.length <= 10 &&
										firstCode >= 48 &&
										firstCode <= 57 &&
										/^\d{4,10}$/u.test(part)
									) {
										const digits = part.replace(/^0+/u, '')
										const cik = `cik:${digits.length === 0 ? '0' : digits}`
										if (!seenSingles.has(cik)) {
											seenSingles.add(cik)
											if (singleCb(cik)) return true
										}
									}
								}
							}
						} else {
							const firstCode = variant.charCodeAt(0)
							if (
								variant.length >= 4 &&
								variant.length <= 10 &&
								firstCode >= 48 &&
								firstCode <= 57 &&
								/^\d{4,10}$/u.test(variant)
							) {
								const digits = variant.replace(/^0+/u, '')
								const cik = `cik:${digits.length === 0 ? '0' : digits}`
								if (!seenSingles.has(cik)) {
									seenSingles.add(cik)
									if (singleCb(cik)) return true
								}
							}
						}
					}
				}
			}
		}
	} else if (checkSingles && singleCb !== undefined && seenSingles !== undefined) {
		const activeTokenPattern = /\$?[\p{L}\p{N}]+(?:[&'/._-][\p{L}\p{N}]+)*'?|&/gu
		for (const match of lowerText.matchAll(activeTokenPattern)) {
			const rawToken = match[0]
			const token = rawToken.charCodeAt(0) === 36 ? rawToken.slice(1) : rawToken
			if (token.length === 0) continue
			const hasApos = hasApostrophe && token.includes("'")
			const baseToken = !hasApos
				? token
				: token.endsWith("'s") && token.length > 2
					? token.slice(0, -2)
					: token.endsWith("'") && token.length > 1
						? token.slice(0, -1)
						: token
			const hasAnyPunct = hasApos || /[&/._-]/u.test(token)
			if (collectMultiTokens && tokenWords !== undefined && tokenDiffIdx !== undefined) {
				const tokIdx = tokenWords.length
				tokenWords.push(token)
				if (hasAnyPunct) tokenDiffIdx.push(tokIdx)
				if (hasApostrophe && baseTokenWords !== undefined && baseDiffIdx !== undefined) {
					const baseIdx = baseTokenWords.length
					baseTokenWords.push(baseToken)
					if (baseToken !== token) baseDiffIdx.push(baseIdx)
				}
				if (hasSplitPunct && punctSplitBaseWords !== undefined && splitDiffIdx !== undefined) {
					for (const seg of baseToken.split(/[/._-]+/u)) {
						if (seg.length === 0) continue
						const baseSeg =
							seg.endsWith("'s") && seg.length > 2
								? seg.slice(0, -2)
								: seg.endsWith("'") && seg.length > 1
									? seg.slice(0, -1)
									: seg
						const splitIdx = punctSplitBaseWords.length
						punctSplitBaseWords.push(baseSeg)
						if (baseSeg !== seg || baseSeg.includes('&') || baseSeg.includes("'")) {
							splitDiffIdx.push(splitIdx)
						}
					}
				}
			}
			for (const variant of baseToken === token ? [token] : [token, baseToken]) {
				if (!seenSingles.has(variant)) {
					seenSingles.add(variant)
					if (singleCb(variant)) return true
				}
				if (/[&/._-]/u.test(variant)) {
					const hasAmp = variant.includes('&')
					if (/[/._-]/u.test(variant)) {
						const dotted = variant.replace(/[/._-]+/gu, '.')
						if (dotted !== variant && !seenSingles.has(dotted)) {
							seenSingles.add(dotted)
							if (singleCb(dotted)) return true
						}
						for (const seg of variant.split(/[/._-]+/u)) {
							if (seg.length === 0) continue
							const baseSeg =
								seg.endsWith("'s") && seg.length > 2
									? seg.slice(0, -2)
									: seg.endsWith("'") && seg.length > 1
										? seg.slice(0, -1)
										: seg
							if (!seenSingles.has(seg)) {
								seenSingles.add(seg)
								if (singleCb(seg)) return true
							}
							if (baseSeg !== seg && !seenSingles.has(baseSeg)) {
								seenSingles.add(baseSeg)
								if (singleCb(baseSeg)) return true
							}
							if (!hasAmp) {
								const firstCode = seg.charCodeAt(0)
								if (
									seg.length >= 4 &&
									seg.length <= 10 &&
									firstCode >= 48 &&
									firstCode <= 57 &&
									/^\d{4,10}$/u.test(seg)
								) {
									const digits = seg.replace(/^0+/u, '')
									const cik = `cik:${digits.length === 0 ? '0' : digits}`
									if (!seenSingles.has(cik)) {
										seenSingles.add(cik)
										if (singleCb(cik)) return true
									}
								}
							}
						}
					}
					if (hasAmp) {
						for (const part of variant.split(/[&/._-]+/u)) {
							if (part.length === 0) continue
							const basePart =
								part.endsWith("'s") && part.length > 2
									? part.slice(0, -2)
									: part.endsWith("'") && part.length > 1
										? part.slice(0, -1)
										: part
							if (!seenSingles.has(part)) {
								seenSingles.add(part)
								if (singleCb(part)) return true
							}
							if (basePart !== part && !seenSingles.has(basePart)) {
								seenSingles.add(basePart)
								if (singleCb(basePart)) return true
							}
							const firstCode = part.charCodeAt(0)
							if (
								part.length >= 4 &&
								part.length <= 10 &&
								firstCode >= 48 &&
								firstCode <= 57 &&
								/^\d{4,10}$/u.test(part)
							) {
								const digits = part.replace(/^0+/u, '')
								const cik = `cik:${digits.length === 0 ? '0' : digits}`
								if (!seenSingles.has(cik)) {
									seenSingles.add(cik)
									if (singleCb(cik)) return true
								}
							}
						}
					}
				} else {
					const firstCode = variant.charCodeAt(0)
					if (
						variant.length >= 4 &&
						variant.length <= 10 &&
						firstCode >= 48 &&
						firstCode <= 57 &&
						/^\d{4,10}$/u.test(variant)
					) {
						const digits = variant.replace(/^0+/u, '')
						const cik = `cik:${digits.length === 0 ? '0' : digits}`
						if (!seenSingles.has(cik)) {
							seenSingles.add(cik)
							if (singleCb(cik)) return true
						}
					}
				}
			}
		}
	}

	if (
		checkSingles &&
		singleCb !== undefined &&
		seenSingles !== undefined &&
		lowerText.length >= 4 &&
		lowerText.includes('cik')
	) {
		const cikPattern = /\bcik[-_:\s]*0*(\d{1,10})\b/gu
		for (const match of lowerText.matchAll(cikPattern)) {
			const digits = (match[1] ?? '').replace(/^0+/u, '')
			const cik = `cik:${digits.length === 0 ? '0' : digits}`
			if (!seenSingles.has(cik)) {
				seenSingles.add(cik)
				if (singleCb(cik)) return true
			}
		}
	}

	if (options.phrases && options.phrase !== undefined) {
		const upperWidth = Math.max(2, options.limit ?? DEFAULT_SEAL_MAX_ENTITY_WORDS)
		const normalizedWords = options.words ?? extractNormalizedWords(normalizedText)
		for (let i = 0; i < normalizedWords.length - 1; i += 1) {
			if (
				options.pair !== undefined &&
				!options.pair(normalizedWords[i] ?? '', normalizedWords[i + 1] ?? '')
			) {
				continue
			}
			const limit = Math.min(upperWidth, normalizedWords.length - i)
			for (let width = 2; width <= limit; width += 1) {
				if (options.phrase(normalizedWords.slice(i, i + width).join(' '))) return true
			}
		}

		if (collectMultiTokens && tokenWords !== undefined && tokenDiffIdx !== undefined) {
			if (!isAscii && !checkSingles) {
				const activeTokenPattern = /\$?[\p{L}\p{N}]+(?:[&'/._-][\p{L}\p{N}]+)*'?|&/gu
				for (const match of lowerText.matchAll(activeTokenPattern)) {
					const rawToken = match[0]
					const token = rawToken.charCodeAt(0) === 36 ? rawToken.slice(1) : rawToken
					if (token.length === 0) continue
					const tokIdx = tokenWords.length
					tokenWords.push(token)
					if (/[&'/._-]/u.test(token)) {
						tokenDiffIdx.push(tokIdx)
					}
					const baseToken = !token.includes("'")
						? token
						: token.endsWith("'s") && token.length > 2
							? token.slice(0, -2)
							: token.endsWith("'") && token.length > 1
								? token.slice(0, -1)
								: token
					if (hasApostrophe && baseTokenWords !== undefined && baseDiffIdx !== undefined) {
						const baseIdx = baseTokenWords.length
						baseTokenWords.push(baseToken)
						if (baseToken !== token) {
							baseDiffIdx.push(baseIdx)
						}
					}
					if (hasSplitPunct && punctSplitBaseWords !== undefined && splitDiffIdx !== undefined) {
						for (const seg of baseToken.split(/[/._-]+/u)) {
							if (seg.length === 0) continue
							const baseSeg =
								seg.endsWith("'s") && seg.length > 2
									? seg.slice(0, -2)
									: seg.endsWith("'") && seg.length > 1
										? seg.slice(0, -1)
										: seg
							const splitIdx = punctSplitBaseWords.length
							punctSplitBaseWords.push(baseSeg)
							if (baseSeg !== seg || baseSeg.includes('&') || baseSeg.includes("'")) {
								splitDiffIdx.push(splitIdx)
							}
						}
					}
				}
			}

			const diffSequences: Array<readonly [readonly string[], readonly number[]]> = [
				[tokenWords, tokenDiffIdx],
			]
			if (hasApostrophe && baseTokenWords !== undefined && baseDiffIdx !== undefined) {
				diffSequences.push([baseTokenWords, baseDiffIdx])
			}
			if (hasSplitPunct && punctSplitBaseWords !== undefined && splitDiffIdx !== undefined) {
				diffSequences.push([punctSplitBaseWords, splitDiffIdx])
			}
			for (const [sequence, diffIdx] of diffSequences) {
				if (diffIdx.length === 0) continue
				for (let p = 0; p < diffIdx.length; p += 1) {
					const diffPos = diffIdx[p] ?? 0
					const prevDiff = p > 0 ? (diffIdx[p - 1] ?? -upperWidth) : -upperWidth
					const start = Math.max(prevDiff + 1, diffPos - upperWidth + 1, 0)
					const end = Math.min(sequence.length - 2, diffPos)
					for (let i = start; i <= end; i += 1) {
						if (
							options.pair !== undefined &&
							!options.pair(sequence[i] ?? '', sequence[i + 1] ?? '')
						) {
							continue
						}
						const limit = Math.min(upperWidth, sequence.length - i)
						for (let width = 2; width <= limit; width += 1) {
							if (options.phrase(sequence.slice(i, i + width).join(' '))) return true
						}
					}
				}
			}
		}
	}

	return false
}

/** Extracts normalized tickers, possessives, share-class symbols, multi-word entity phrases, and SEC CIK tokens from text. */
export function extractSealEntityCandidates(
	text: string,
	maxWords = DEFAULT_SEAL_MAX_ENTITY_WORDS,
): readonly string[] {
	const normalizedText = foldSealTypography(text)
	const lowerText = normalizedText.toLowerCase()
	const hasApostrophe = lowerText.includes("'")
	const hasSplitPunct = /[/._-]/u.test(lowerText)
	const hasTokenPunct = hasApostrophe || hasSplitPunct || lowerText.includes('&')
	const tokenPattern = /\$?[\p{L}\p{N}]+(?:[&'/._-][\p{L}\p{N}]+)*'?|&/gu
	const tokenPairs = [...lowerText.matchAll(tokenPattern)].flatMap((match) => {
		const rawToken = match[0]
		const token = rawToken.charCodeAt(0) === 36 ? rawToken.slice(1) : rawToken
		if (token.length === 0) return []
		const baseToken = !token.includes("'")
			? token
			: token.endsWith("'s") && token.length > 2
				? token.slice(0, -2)
				: token.endsWith("'") && token.length > 1
					? token.slice(0, -1)
					: token
		return [{ token, baseToken }]
	})
	const singleCandidates = tokenPairs.flatMap(({ token, baseToken }) =>
		(baseToken === token ? [token] : [token, baseToken]).flatMap((variant) => {
			if (!/[&/._-]/u.test(variant)) {
				const firstCode = variant.charCodeAt(0)
				if (firstCode >= 48 && firstCode <= 57 && /^\d{4,10}$/u.test(variant)) {
					const digits = variant.replace(/^0+/u, '')
					return [variant, `cik:${digits.length === 0 ? '0' : digits}`]
				}
				return [variant]
			}
			const dottedVariants = /[/._-]/u.test(variant)
				? [
						variant.replace(/[/._-]+/gu, '.'),
						...variant.split(/[/._-]+/u).flatMap((seg) => {
							if (seg.length === 0) return []
							const baseSeg =
								seg.endsWith("'s") && seg.length > 2
									? seg.slice(0, -2)
									: seg.endsWith("'") && seg.length > 1
										? seg.slice(0, -1)
										: seg
							return baseSeg === seg ? [seg] : [seg, baseSeg]
						}),
					]
				: []
			const partVariants = variant.split(/[&/._-]+/u).flatMap((part) => {
				if (part.length === 0) return []
				const basePart =
					part.endsWith("'s") && part.length > 2
						? part.slice(0, -2)
						: part.endsWith("'") && part.length > 1
							? part.slice(0, -1)
							: part
				const firstCode = part.charCodeAt(0)
				const digits =
					firstCode >= 48 && firstCode <= 57 && /^\d{4,10}$/u.test(part)
						? part.replace(/^0+/u, '')
						: undefined
				return [
					part,
					...(basePart === part ? [] : [basePart]),
					...(digits === undefined ? [] : [`cik:${digits.length === 0 ? '0' : digits}`]),
				]
			})
			return [variant, ...dottedVariants, ...partVariants]
		}),
	)
	const cikCandidates = lowerText.includes('cik')
		? [...lowerText.matchAll(/\bcik[-_:\s]*0*(\d{1,10})\b/gu)].map((match) => {
				const digits = (match[1] ?? '').replace(/^0+/u, '')
				return `cik:${digits.length === 0 ? '0' : digits}`
			})
		: []
	const upperWidth = Math.max(2, maxWords)
	const normalizedWords = extractNormalizedWords(normalizedText)
	const tokenWords = tokenPairs.map((pair) => pair.token)
	const baseTokenWords = tokenPairs.map((pair) => pair.baseToken)
	const punctSplitBaseWords = hasSplitPunct
		? baseTokenWords.flatMap((baseToken) =>
				baseToken.split(/[/._-]+/u).flatMap((seg) => {
					if (seg.length === 0) return []
					const baseSeg =
						seg.endsWith("'s") && seg.length > 2
							? seg.slice(0, -2)
							: seg.endsWith("'") && seg.length > 1
								? seg.slice(0, -1)
								: seg
					return [baseSeg]
				}),
			)
		: []
	const sequences: ReadonlyArray<readonly string[]> = [
		normalizedWords,
		...(hasTokenPunct
			? [
					tokenWords,
					...(hasApostrophe ? [baseTokenWords] : []),
					...(hasSplitPunct ? [punctSplitBaseWords] : []),
				]
			: []),
	]
	const phraseCandidates = sequences.flatMap((sequence) =>
		Array.from({ length: Math.max(0, sequence.length - 1) }, (_, start) => {
			const limit = Math.min(upperWidth, sequence.length - start)
			return Array.from({ length: Math.max(0, limit - 1) }, (__, offset) =>
				sequence.slice(start, start + offset + 2).join(' '),
			)
		}).flat(),
	)
	return Object.freeze([...new Set([...singleCandidates, ...cikCandidates, ...phraseCandidates])])
}

/** Walks nested objects and arrays recursively to return immutable sealed record text payloads safely. */
export function extractSealedRecordStrings(
	record: unknown,
	seen: WeakSet<object> = new WeakSet(),
	depth = 0,
): readonly string[] {
	if (depth > 32) {
		throw new FoundryError('Sealed record nesting exceeded maximum depth (32).', {
			code: 'SEAL',
		})
	}
	if (isString(record)) {
		return record.trim().length > 0 ? Object.freeze([record]) : Object.freeze([])
	}
	if (isArray(record)) {
		if (seen.has(record)) return Object.freeze([])
		seen.add(record)
		return Object.freeze(
			record.flatMap((entry) => extractSealedRecordStrings(entry, seen, depth + 1)),
		)
	}
	if (!isRecord(record) || seen.has(record)) return Object.freeze([])
	seen.add(record)
	const primaryParts = SEAL_PRIMARY_TEXT_KEYS.flatMap((key) => {
		const val = record[key]
		return isString(val) && val.trim().length > 0 ? [val] : []
	})
	const singlePrimary = primaryParts.length === 1 ? primaryParts[0] : undefined
	const entryResults = Object.entries(record).map(
		([key, value]): { readonly collected: readonly string[]; readonly leaf?: string } => {
			if (isArray(value) || isRecord(value)) {
				return { collected: extractSealedRecordStrings(value, seen, depth + 1) }
			}
			if (
				isString(value) &&
				value.trim().length >= 3 &&
				!SEAL_IGNORED_METADATA_KEYS.includes(key) &&
				value !== singlePrimary
			) {
				return { collected: [value], leaf: value }
			}
			return { collected: [] }
		},
	)
	const leafParts = entryResults.flatMap((item) => (item.leaf === undefined ? [] : [item.leaf]))
	return Object.freeze([
		...(primaryParts.length > 0 ? [primaryParts.join('\n')] : []),
		...entryResults.flatMap((item) => item.collected),
		...(primaryParts.length === 0 && leafParts.length > 1 ? [leafParts.join('\n')] : []),
	])
}

/** Collects candidate text payloads grouped per record from JSON, nested JSON, NDJSON, or plain-text sealed suites. */
export function collectSealedFileGroups(filePath: string): ReadonlyArray<readonly string[]> {
	if (!isString(filePath) || filePath.trim().length === 0 || /\p{Cc}/u.test(filePath)) {
		throw new FoundryError(
			'Foundry seal collection requires a non-empty file path without control characters.',
			{ code: 'ARGUMENT' },
		)
	}
	const rawBytes = readFileSync(filePath)
	if (rawBytes.includes(0)) {
		throw new FoundryError(`Sealed file "${filePath}" contains NUL bytes and cannot be screened.`, {
			code: 'SEAL',
			context: { path: filePath },
		})
	}
	const decodedText = decodeStrictUTF8(rawBytes)
	if (decodedText === undefined) {
		throw new FoundryError(`Sealed file "${filePath}" is not valid UTF-8 text.`, {
			code: 'SEAL',
			context: { path: filePath },
		})
	}
	const raw = decodedText.trim()
	if (raw.length === 0) return Object.freeze([])
	if (raw.startsWith('[') || raw.startsWith('{')) {
		const docOutcome = attempt(() => parseJSON(raw))
		if (docOutcome.success && (isArray(docOutcome.value) || isRecord(docOutcome.value))) {
			const strictDoc = parseFoundryValue(
				raw,
				(candidate): candidate is unknown => isArray(candidate) || isRecord(candidate),
			)
			if (strictDoc === undefined) {
				throw new FoundryError(`Sealed file "${filePath}" contains duplicate JSON object keys.`, {
					code: 'SEAL',
					context: { path: filePath },
				})
			}
			if (isArray(strictDoc)) {
				const groups = strictDoc
					.map((entry) => extractSealedRecordStrings(entry))
					.filter((group) => group.length > 0)
				if (groups.length > 0) return Object.freeze(groups)
			} else if (isRecord(strictDoc)) {
				const doc = strictDoc
				const hasPrimary = SEAL_PRIMARY_TEXT_KEYS.some(
					(key) => isString(doc[key]) && doc[key].trim().length > 0,
				)
				if (hasPrimary) {
					const extracted = extractSealedRecordStrings(doc)
					if (extracted.length > 0) return Object.freeze([extracted])
				} else {
					const rootEntries = Object.entries(doc).map(
						([key, value]): {
							readonly groups: ReadonlyArray<readonly string[]>
							readonly rootLeaf?: string
						} => {
							if (isArray(value)) {
								return {
									groups: value
										.map((element) => extractSealedRecordStrings(element))
										.filter((extracted) => extracted.length > 0),
								}
							}
							if (isRecord(value)) {
								const extracted = extractSealedRecordStrings(value)
								return { groups: extracted.length > 0 ? [extracted] : [] }
							}
							if (
								isString(value) &&
								value.trim().length >= 3 &&
								!SEAL_IGNORED_METADATA_KEYS.includes(key)
							) {
								return { groups: [], rootLeaf: value }
							}
							return { groups: [] }
						},
					)
					const rootLeafs = rootEntries.flatMap((entry) =>
						entry.rootLeaf === undefined ? [] : [entry.rootLeaf],
					)
					const groups: ReadonlyArray<readonly string[]> = [
						...(rootLeafs.length > 0
							? [
									Object.freeze([
										...rootLeafs,
										...(rootLeafs.length > 1 ? [rootLeafs.join('\n')] : []),
									]),
								]
							: []),
						...rootEntries.flatMap((entry) => entry.groups),
					]
					if (groups.length > 0) return Object.freeze(groups)
				}
			}
		}
	}
	const lineOutcomes = raw
		.split(/\r?\n/u)
		.map((line) => line.trim())
		.filter((trimmed) => trimmed.length > 0)
		.map(
			(trimmed): { readonly groups: ReadonlyArray<readonly string[]>; readonly plain?: string } => {
				if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
					const lineOutcome = attempt(() => parseJSON(trimmed))
					if (lineOutcome.success && (isArray(lineOutcome.value) || isRecord(lineOutcome.value))) {
						const strictLine = parseFoundryValue(
							trimmed,
							(candidate): candidate is unknown => isArray(candidate) || isRecord(candidate),
						)
						if (strictLine === undefined) {
							throw new FoundryError(
								`Sealed file "${filePath}" contains duplicate JSON object keys.`,
								{ code: 'SEAL', context: { path: filePath } },
							)
						}
						const extracted = extractSealedRecordStrings(strictLine)
						return { groups: [extracted.length > 0 ? extracted : Object.freeze([trimmed])] }
					}
					return { groups: [Object.freeze([trimmed])] }
				}
				return { groups: [], plain: trimmed }
			},
		)
	const lineGroups = lineOutcomes.flatMap((item) => item.groups)
	const plainLines = lineOutcomes.flatMap((item) => (item.plain === undefined ? [] : [item.plain]))
	return Object.freeze([
		...lineGroups,
		...(plainLines.length > 0
			? [Object.freeze(plainLines.length > 1 ? [...plainLines, raw] : [...plainLines])]
			: []),
	])
}

/** Collects flattened candidate text payloads from JSON, nested JSON, NDJSON, or plain-text sealed suites. */
export function collectSealedFileTexts(filePath: string): readonly string[] {
	return Object.freeze(collectSealedFileGroups(filePath).flat())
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
			ledger_entries_json TEXT NOT NULL DEFAULT '{}',
			ledgers_hmac TEXT NOT NULL DEFAULT '',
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
	const snapshotCols = new Set(
		db
			.prepare('PRAGMA table_info(seal_snapshot)')
			.all()
			.map((row) => readSQLiteString(row, 'name')),
	)
	if (!snapshotCols.has('ledger_entries_json')) {
		db.execute(
			"ALTER TABLE seal_snapshot ADD COLUMN ledger_entries_json TEXT NOT NULL DEFAULT '{}';",
		)
	}
	if (!snapshotCols.has('ledgers_hmac')) {
		db.execute("ALTER TABLE seal_snapshot ADD COLUMN ledgers_hmac TEXT NOT NULL DEFAULT '';")
	}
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

/** Builds a clean zeroed prefix Bloom filter buffer of size `DEFAULT_SEAL_BLOOM_BYTES`. */
export function buildEmptySealBloom(): Uint8Array {
	return new Uint8Array(DEFAULT_SEAL_BLOOM_BYTES)
}

/** Locates the ZIP End-of-Central-Directory signature inside a trailing file buffer. */
export function findZipEndOffset(tail: Buffer): number {
	for (let offset = tail.length - 22; offset >= 0; offset -= 1) {
		if (tail.readUInt32LE(offset) !== ZIP_EOCD_SIGNATURE) continue
		const commentLen = tail.readUInt16LE(offset + 20)
		if (offset + 22 + commentLen === tail.length) {
			return offset
		}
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
	const needsRaw = raw32 === 0xffff_ffff
	const needsCompressed = compressed32 === 0xffff_ffff
	const needsOffset = offset32 === 0xffff_ffff
	for (let pos = 0; pos + 4 <= extra.length; pos += 4 + extra.readUInt16LE(pos + 2)) {
		const headerId = extra.readUInt16LE(pos)
		const dataLen = extra.readUInt16LE(pos + 2)
		const blockStart = pos + 4
		const blockEnd = blockStart + dataLen
		if (blockEnd > extra.length) break
		if (headerId === ZIP64_EXTRA_ID) {
			const neededBytes = (needsRaw ? 8 : 0) + (needsCompressed ? 8 : 0) + (needsOffset ? 8 : 0)
			if (dataLen < neededBytes) {
				throw new FoundryError('Truncated ZIP64 extra field for 0xFFFFFFFF sentinel.', {
					code: 'ARCHIVE',
				})
			}
			const rawValue = needsRaw ? Number(extra.readBigUInt64LE(blockStart)) : raw32
			const compOffset = blockStart + (needsRaw ? 8 : 0)
			const compressedValue = needsCompressed
				? Number(extra.readBigUInt64LE(compOffset))
				: compressed32
			const offOffset = compOffset + (needsCompressed ? 8 : 0)
			const offsetValue = needsOffset ? Number(extra.readBigUInt64LE(offOffset)) : offset32
			if (
				!Number.isSafeInteger(rawValue) ||
				!Number.isSafeInteger(compressedValue) ||
				!Number.isSafeInteger(offsetValue)
			) {
				throw new FoundryError('ZIP64 size or offset exceeded safe integer bounds.', {
					code: 'ARCHIVE',
				})
			}
			return { raw: rawValue, compressed: compressedValue, offset: offsetValue }
		}
	}
	if (needsRaw || needsCompressed || needsOffset) {
		throw new FoundryError('ZIP entry uses 0xFFFFFFFF sentinel without ZIP64 extra field.', {
			code: 'ARCHIVE',
		})
	}
	return { raw: raw32, compressed: compressed32, offset: offset32 }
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
	const tailRead = attempt(() => readSync(fd, tail, 0, tailLength, fileSize - tailLength))
	if (!tailRead.success) {
		throw new FoundryError(
			`Failed reading ZIP end-of-central-directory: ${tailRead.error instanceof Error ? tailRead.error.message : String(tailRead.error)}`,
			{ code: 'ARCHIVE', cause: tailRead.error },
		)
	}
	if (tailRead.value !== tailLength) {
		throw new FoundryError('Truncated ZIP tail read.', { code: 'ARCHIVE' })
	}
	const eocdOffset = findZipEndOffset(tail)
	if (eocdOffset < 0) {
		throw new FoundryError('Archive missing ZIP end-of-central-directory marker.', {
			code: 'ARCHIVE',
		})
	}

	const entries16 = tail.readUInt16LE(eocdOffset + 10)
	const cdSize32 = tail.readUInt32LE(eocdOffset + 12)
	const cdOffset32 = tail.readUInt32LE(eocdOffset + 16)
	const needsZip64 = entries16 === 0xffff || cdSize32 === 0xffff_ffff || cdOffset32 === 0xffff_ffff
	const zip64Buf = needsZip64 ? Buffer.allocUnsafe(56) : undefined
	if (zip64Buf !== undefined) {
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
		const zip64Read = attempt(() => readSync(fd, zip64Buf, 0, 56, zip64EocdOffset))
		if (!zip64Read.success) {
			throw new FoundryError(
				`Failed reading ZIP64 end-of-central-directory: ${zip64Read.error instanceof Error ? zip64Read.error.message : String(zip64Read.error)}`,
				{ code: 'ARCHIVE', cause: zip64Read.error },
			)
		}
		if (zip64Read.value !== 56) {
			throw new FoundryError('Truncated ZIP64 end-of-central-directory read.', { code: 'ARCHIVE' })
		}
		if (zip64Buf.readUInt32LE(0) !== ZIP64_EOCD_SIGNATURE) {
			throw new FoundryError('Invalid ZIP64 end-of-central-directory signature.', {
				code: 'ARCHIVE',
			})
		}
	}
	const entryCount = zip64Buf !== undefined ? Number(zip64Buf.readBigUInt64LE(32)) : entries16
	const cdSize = zip64Buf !== undefined ? Number(zip64Buf.readBigUInt64LE(40)) : cdSize32
	const cdOffset = zip64Buf !== undefined ? Number(zip64Buf.readBigUInt64LE(48)) : cdOffset32

	if (
		!Number.isSafeInteger(entryCount) ||
		!Number.isSafeInteger(cdSize) ||
		!Number.isSafeInteger(cdOffset) ||
		entryCount < 0 ||
		cdSize < 0 ||
		cdOffset < 0 ||
		entryCount > maxEntries ||
		cdOffset + cdSize > fileSize ||
		cdSize > maxTotalBytes
	) {
		throw new FoundryError('ZIP central directory exceeds entry, memory, or file bounds.', {
			code: 'ARCHIVE',
		})
	}

	const cd = Buffer.allocUnsafe(cdSize)
	const cdRead = attempt(() => readSync(fd, cd, 0, cdSize, cdOffset))
	if (!cdRead.success) {
		throw new FoundryError(
			`Failed reading ZIP central directory: ${cdRead.error instanceof Error ? cdRead.error.message : String(cdRead.error)}`,
			{ code: 'ARCHIVE', cause: cdRead.error },
		)
	}
	if (cdRead.value !== cdSize) {
		throw new FoundryError('Truncated ZIP central directory read.', { code: 'ARCHIVE' })
	}

	const records: Array<{ readonly nextOffset: number; readonly entry?: ZipCentralEntry }> = []
	while (records.length < entryCount) {
		const offset = records.at(-1)?.nextOffset ?? 0
		if (offset + 46 > cd.length || cd.readUInt32LE(offset) !== ZIP_CENTRAL_SIGNATURE) {
			throw new FoundryError('Malformed ZIP central directory header.', { code: 'ARCHIVE' })
		}
		const flags = cd.readUInt16LE(offset + 8)
		const method = cd.readUInt16LE(offset + 10)
		const entryCrc = cd.readUInt32LE(offset + 16)
		const compressed32 = cd.readUInt32LE(offset + 20)
		const raw32 = cd.readUInt32LE(offset + 24)
		const nameLen = cd.readUInt16LE(offset + 28)
		const extraLen = cd.readUInt16LE(offset + 30)
		const commentLen = cd.readUInt16LE(offset + 32)
		const offset32 = cd.readUInt32LE(offset + 42)
		const nextOffset = offset + 46 + nameLen + extraLen + commentLen
		if (nextOffset > cd.length) {
			throw new FoundryError('ZIP central directory entry overruns buffer bounds.', {
				code: 'ARCHIVE',
			})
		}
		const memberPath = cd.toString('utf8', offset + 46, offset + 46 + nameLen)
		const extraBuf = cd.subarray(offset + 46 + nameLen, offset + 46 + nameLen + extraLen)

		if (!isSafeArchiveMember(memberPath)) {
			throw new FoundryError(`Refused unsafe archive path "${memberPath}".`, {
				code: 'ARCHIVE',
				context: { path: memberPath },
			})
		}
		const sizes = readZip64ExtraField(extraBuf, raw32, compressed32, offset32)
		records.push({
			nextOffset,
			...(memberPath.endsWith('/')
				? {}
				: {
						entry: Object.freeze({
							path: memberPath,
							flags,
							method,
							crc32: entryCrc,
							compressed: sizes.compressed,
							raw: sizes.raw,
							offset: sizes.offset,
						}),
					}),
		})
	}
	return Object.freeze(
		records.flatMap((record) => (record.entry === undefined ? [] : [record.entry])),
	)
}

/** Checks whether a binary byte buffer starts with an exact magic byte sequence. */
export function matchesBinaryPrefix(bytes: Uint8Array, prefix: readonly number[]): boolean {
	return bytes.length >= prefix.length && prefix.every((byte, idx) => bytes[idx] === byte)
}

/** Collects every `LayoutTable` recursively from document layout tree nodes without mutating inputs. */
export function collectLayoutTables(nodes: readonly LayoutNode[]): readonly LayoutTable[] {
	return Object.freeze(
		nodes.flatMap((node): readonly LayoutTable[] => {
			if (node.structure === 'table') {
				return [node]
			}
			if ('children' in node && Array.isArray(node.children)) {
				return collectLayoutTables(node.children)
			}
			return []
		}),
	)
}

/** Computes a deterministic structural table signature over normalized declarations. */
export function computeTableSignature(declarations: readonly DocumentDeclaration[]): string {
	const hasTableForm = declarations.some((decl) => decl.form === 'table')
	if (!hasTableForm && declarations.length < 2) return ''
	const keys = declarations.map(
		(decl) =>
			`${decl.form}|${decl.label}|${decl.column?.label ?? ''}|${String(decl.value)}|${decl.unit ?? ''}`,
	)
	return createHash('sha256').update(keys.toSorted().join('\n'), 'utf8').digest('hex')
}

/** Executes an external executable directly without a shell and captures bounded output. */
export async function executeExternalCommand(
	command: string,
	args: readonly string[],
	options?: { readonly timeout?: number; readonly limit?: number },
): Promise<{ readonly stdout: string; readonly stderr: string }> {
	try {
		const result = await execute(
			{ file: command, arguments: args },
			{
				strict: false,
				...(options?.timeout === undefined ? {} : { timeout: options.timeout }),
				...(options?.limit === undefined ? {} : { limit: options.limit }),
			},
		)
		if (result.truncated) {
			throw new FoundryError(`External command "${command}" output exceeded capture limit.`, {
				code: 'PUBLISH',
				context: { command, truncated: true },
			})
		}
		if (result.failed) {
			const reason = result.expired
				? ' (timed out)'
				: result.aborted
					? ' (aborted)'
					: result.code !== null
						? ` with exit code ${String(result.code)}`
						: ''
			const detail = result.stderr.trim()
			throw new FoundryError(
				`External command "${command}" failed${reason}${detail.length > 0 ? `: ${detail}` : '.'}`,
				{
					code: 'PUBLISH',
					context: {
						command,
						code: result.code,
						signal: result.signal,
						expired: result.expired,
						aborted: result.aborted,
					},
				},
			)
		}
		return { stdout: result.stdout, stderr: result.stderr }
	} catch (error) {
		if (isFoundryError(error)) throw error
		throw new FoundryError(
			`External command "${command}" failed to launch: ${error instanceof Error ? error.message : String(error)}`,
			{ code: 'PUBLISH', cause: error },
		)
	}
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
export function scanInterpretText(text: string): {
	readonly numbers: readonly ReadNumber[]
	readonly declarations: readonly DocumentDeclaration[]
} {
	const numbers = scanNumbers(text, { signed: true })
	if (numbers.length === 0) return { numbers, declarations: Object.freeze([]) }
	const declarations = scanDeclarations(text, { signed: true, interrupted: true })
	return { numbers, declarations }
}

/** Decodes strict UTF-8 bytes into text or returns undefined on invalid byte sequences. */
export function decodeStrictUTF8(bytes: Uint8Array): string | undefined {
	const slot = Symbol.for('@orkestrel/foundry:utf8Decoder')
	const existing: unknown = Reflect.get(decodeStrictUTF8, slot)
	const decoder =
		existing instanceof TextDecoder ? existing : new TextDecoder('utf-8', { fatal: true })
	if (!(existing instanceof TextDecoder)) {
		Reflect.set(decodeStrictUTF8, slot, decoder)
	}
	try {
		return decoder.decode(bytes)
	} catch {
		return undefined
	}
}

/** Decodes strict Windows-1252 bytes into text or returns undefined on invalid byte sequences. */
export function decodeWindows1252Text(bytes: Uint8Array): string | undefined {
	const slot = Symbol.for('@orkestrel/foundry:win1252Decoder')
	const existing: unknown = Reflect.get(decodeWindows1252Text, slot)
	const decoder =
		existing instanceof TextDecoder ? existing : new TextDecoder('windows-1252', { fatal: true })
	if (!(existing instanceof TextDecoder)) {
		Reflect.set(decodeWindows1252Text, slot, decoder)
	}
	try {
		return decoder.decode(bytes)
	} catch {
		return undefined
	}
}

/** Detects RFC 5322 email header markers near the beginning of raw payload bytes. */
export function matchesEMLBytes(bytes: Uint8Array): boolean {
	const slot = Symbol.for('@orkestrel/foundry:latin1Decoder')
	const existing: unknown = Reflect.get(matchesEMLBytes, slot)
	const decoder = existing instanceof TextDecoder ? existing : new TextDecoder('latin1')
	if (!(existing instanceof TextDecoder)) {
		Reflect.set(matchesEMLBytes, slot, decoder)
	}
	const head = decoder.decode(bytes.subarray(0, Math.min(bytes.length, 4096)))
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
			{ name: 'eml', match: matchesEMLBytes },
		],
		formats: [
			{
				name: 'html',
				discover: true,
				parse: (text) =>
					/^\s*(?:<!doctype\s+html|<\/?(?:html|head|body|title|meta|div|span|p|table|thead|tbody|tr|td|th|article|section|main|nav|header|footer|aside|h[1-6]|ul|ol|li|dl|dt|dd|pre|code|blockquote|br|hr|a|img|form|input|script|style)\b[^>]*>)/iu.test(
						text,
					)
						? text
						: undefined,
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
	options?: { readonly layout?: boolean },
): Promise<
	| { readonly ok: true; readonly text: string; readonly layout: LayoutDocument }
	| { readonly ok: false; readonly reason: string; readonly detail?: string }
> {
	try {
		const source = createPDFInMemorySource(bytes)
		const pdfDocument = await createPDFDocument(source)
		await pdfDocument.open()
		if (pdfDocument.count === 0) {
			return { ok: false, reason: 'pdf_scanned_or_blank', detail: 'zero pages' }
		}
		const pages: string[] = []
		while (pages.length < pdfDocument.count) {
			const pageIndex = pages.length
			const page = await pdfDocument.page(pageIndex)
			const analyzer = createPDFPageAnalyzer(page)
			const profile = await analyzer.profile()
			if (profile.hidden > 0) {
				return { ok: false, reason: 'pdf_hidden_glyphs', detail: `page=${String(pageIndex)}` }
			}
			if (profile.unmapped > 0) {
				return { ok: false, reason: 'pdf_unmapped_glyphs', detail: `page=${String(pageIndex)}` }
			}
			const category = inferPDFPageCategory(profile)
			if (category !== 'digital' && category !== 'mixed') {
				return { ok: false, reason: 'pdf_scanned_or_blank', detail: `category=${category}` }
			}
			const textPage = await analyzer.text()
			pages.push(renderPDFText(textPage))
		}
		const canonical = normalizeFoundryText(pages.join('\n\n'), { format: 'pdf' })
		if (canonical.length === 0) {
			return { ok: false, reason: 'extract_empty' }
		}
		const layout = options?.layout === false ? EMPTY_LAYOUT_DOCUMENT : parseLayout(canonical)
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
	options?: { readonly layout?: boolean },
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
	const withLayout = options?.layout !== false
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
		const cleaned = normalizeFoundryText(
			targetFmt === 'code' ? rawText : stripLatexPreamble(rawText),
			{ format: targetFmt },
		)
		if (cleaned.length === 0) {
			return { ok: false, stage: 'extract', reason: 'extract_empty', format: targetFmt }
		}
		const layout = withLayout
			? parseLayout(targetFmt === 'code' ? cleaned.slice(0, 8192) : cleaned)
			: EMPTY_LAYOUT_DOCUMENT
		return { ok: true, format: targetFmt, text: cleaned, layout }
	}

	const binaryFmt = fmt === 'pdf' || fmt === 'msg' || fmt === 'eml'
	const detectedBinary: 'pdf' | 'msg' | 'eml' | undefined =
		fmt === undefined && raw.payload instanceof Uint8Array
			? matchesBinaryPrefix(raw.payload, PDF_MAGIC_PREFIX)
				? 'pdf'
				: matchesBinaryPrefix(raw.payload, CFB_MAGIC_PREFIX)
					? 'msg'
					: matchesEMLBytes(raw.payload)
						? 'eml'
						: undefined
			: undefined
	const decodedPayload: string | Uint8Array | undefined =
		typeof raw.payload === 'string' || binaryFmt || detectedBinary !== undefined
			? raw.payload
			: raw.encoding === 'windows-1252'
				? decodeWindows1252Text(raw.payload)
				: decodeStrictUTF8(raw.payload)
	if (decodedPayload === undefined) {
		return {
			ok: false,
			stage: 'decode',
			reason: 'decode_invalid_bytes',
			...(fmt === undefined ? {} : { format: fmt }),
		}
	}

	const admitOpts =
		fmt === undefined
			? detectedBinary === undefined
				? undefined
				: { binary: detectedBinary }
			: fmt === 'pdf' || fmt === 'msg' || fmt === 'eml'
				? { binary: fmt }
				: { format: fmt }
	const admitted = intake.admit(decodedPayload, admitOpts)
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
		if (!(decodedPayload instanceof Uint8Array)) {
			return { ok: false, stage: 'extract', reason: 'pdf_requires_binary', format: 'pdf' }
		}
		const pdfOut = await extractPDFPayload(decodedPayload, { layout: withLayout })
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
		if (!(decodedPayload instanceof Uint8Array)) {
			return { ok: false, stage: 'extract', reason: 'msg_requires_binary', format: 'msg' }
		}
		const msgRes = createMSG(decodedPayload)
		if (!isSuccess(msgRes) || msgRes.value.chain.messages.length === 0) {
			return { ok: false, stage: 'extract', reason: 'msg_parse_error', format: 'msg' }
		}
		const renderedMessages = msgRes.value.chain.messages.map((message) =>
			renderMarkdown(htmlToMarkdown(messageToHTML(message))),
		)
		const mdText = normalizeFoundryText(stripLatexPreamble(renderedMessages.join('\n\n')), {
			format: 'msg',
		})
		if (mdText.length === 0) {
			return { ok: false, stage: 'extract', reason: 'extract_empty', format: 'msg' }
		}
		const layout = withLayout ? parseLayout(mdText) : EMPTY_LAYOUT_DOCUMENT
		return { ok: true, format: 'msg', text: mdText, layout }
	}

	if (targetFmt === 'eml') {
		const email = parseEML(decodedPayload)
		if (email === undefined || email.messages.length === 0) {
			return { ok: false, stage: 'extract', reason: 'eml_parse_error', format: 'eml' }
		}
		const renderedMessages = email.messages.map((message) =>
			renderMarkdown(htmlToMarkdown(messageToHTML(message))),
		)
		const mdText = normalizeFoundryText(stripLatexPreamble(renderedMessages.join('\n\n')), {
			format: 'eml',
		})
		if (mdText.length === 0) {
			return { ok: false, stage: 'extract', reason: 'extract_empty', format: 'eml' }
		}
		const layout = withLayout ? parseLayout(mdText) : EMPTY_LAYOUT_DOCUMENT
		return { ok: true, format: 'eml', text: mdText, layout }
	}

	if (typeof decodedPayload !== 'string') {
		return { ok: false, stage: 'extract', reason: 'decode_expected_text', format: targetFmt }
	}

	if (targetFmt === 'html') {
		const htmlDoc = parseDocument(decodedPayload)
		const mdText = normalizeFoundryText(
			stripLatexPreamble(renderMarkdown(htmlToMarkdown(htmlDoc))),
			{
				format: 'html',
			},
		)
		if (mdText.length === 0) {
			return { ok: false, stage: 'extract', reason: 'extract_empty', format: 'html' }
		}
		const layout = withLayout ? parseLayout(mdText) : EMPTY_LAYOUT_DOCUMENT
		return { ok: true, format: 'html', text: mdText, layout }
	}

	if (targetFmt === 'csv' || targetFmt === 'tsv') {
		const sep = targetFmt === 'tsv' ? '\t' : ','
		const parsed = parseCSVLayout(decodedPayload, { delimiter: sep })
		if (parsed === undefined) {
			return { ok: false, stage: 'extract', reason: 'extract_empty', format: targetFmt }
		}
		if (parsed.quarantined > 0 || parsed.faults > 0) {
			return {
				ok: false,
				stage: 'extract',
				reason: 'csv_malformed_rows',
				detail: `quarantined=${String(parsed.quarantined)}, faults=${String(parsed.faults)}`,
				format: targetFmt,
			}
		}
		const cleanedHeaders = parsed.table.header.map((cell) =>
			normalizeFoundryText(cell.text, FOUNDRY_TEXT_FORMAT_OPTIONS)
				.replace(/\r?\n|\r/gu, ' ')
				.replaceAll('|', '\\|')
				.trim(),
		)
		const headerKeys = cleanedHeaders
			.map((cell) => cell.replace(/\s+/gu, ' ').trim().toLowerCase())
			.filter((cell) => /[\p{L}\p{N}]/u.test(cell))
		if (new Set(headerKeys).size < headerKeys.length) {
			return {
				ok: false,
				stage: 'extract',
				reason: 'csv_duplicate_headers',
				format: targetFmt,
			}
		}
		const headerLine = `| ${cleanedHeaders.join(' | ')} |`
		const delimLine = `| ${cleanedHeaders.map(() => '---').join(' | ')} |`
		const bodyLines = parsed.table.rows.map(
			(row) =>
				`| ${row
					.map((cell) =>
						normalizeFoundryText(cell.text, FOUNDRY_TEXT_FORMAT_OPTIONS)
							.replace(/\r?\n|\r/gu, ' ')
							.replaceAll('|', '\\|')
							.trim(),
					)
					.join(' | ')} |`,
		)
		const rendered = normalizeFoundryText([headerLine, delimLine, ...bodyLines].join('\n'), {
			format: targetFmt,
		})
		if (rendered.length === 0) {
			return { ok: false, stage: 'extract', reason: 'extract_empty', format: targetFmt }
		}
		const layout = withLayout ? parseLayout(rendered) : EMPTY_LAYOUT_DOCUMENT
		return { ok: true, format: targetFmt, text: rendered, layout }
	}

	if (targetFmt === 'code') {
		const cleaned = normalizeFoundryText(decodedPayload, { format: 'code' })
		if (cleaned.length === 0) {
			return { ok: false, stage: 'extract', reason: 'extract_empty', format: 'code' }
		}
		const layout = withLayout ? parseLayout(cleaned.slice(0, 8192)) : EMPTY_LAYOUT_DOCUMENT
		return { ok: true, format: 'code', text: cleaned, layout }
	}

	const cleaned = normalizeFoundryText(stripLatexPreamble(decodedPayload), { format: targetFmt })
	if (cleaned.length === 0) {
		return { ok: false, stage: 'extract', reason: 'extract_empty', format: targetFmt }
	}
	const layout = withLayout ? parseLayout(cleaned) : EMPTY_LAYOUT_DOCUMENT
	return { ok: true, format: targetFmt, text: cleaned, layout }
}

/** Computes the canonical SHA-256 hex digest of any JSON-canonicalizable payload synchronously in Node. */
export function computeCanonicalDigestSync(payload: unknown): Digest {
	const encoded = canonicalStringify(payload)
	if (encoded === undefined) {
		throw new FoundryError('Payload could not be canonically serialized.', {
			code: 'ARGUMENT',
		})
	}
	return createHash('sha256').update(encoded, 'utf8').digest('hex')
}

/** Splits oversized documents along paragraph/line boundaries and hashes each chunk synchronously in Node. */
export function chunkFoundryTextSync(
	text: string,
	limit = FOUNDRY_CHUNK_CHAR_LIMIT,
): ReadonlyArray<{
	readonly text: string
	readonly index: number
	readonly count: number
	readonly digest: Digest
}> {
	const filtered = splitFoundryTextChunks(text, limit)
	const count = filtered.length
	return Object.freeze(
		filtered.map((chunkText, index) =>
			Object.freeze({
				text: chunkText,
				index,
				count,
				digest: createHash('sha256').update(chunkText, 'utf8').digest('hex'),
			}),
		),
	)
}

/**
 * Measures interpret metrics, table density, unreadable counts, and structural signals for a chunk.
 *
 * @remarks
 * Parses the layout only when `layout` is `undefined` and the chunk needs one; code without a `|` in its
 * first 8,192 characters counts as holding no table. In `fast` mode, a chunk that is not a tabular
 * candidate skips the layout, number, and declaration scans and reports zero metrics.
 *
 * @param raw - Raw input supplying origin, structure, and domain hints
 * @param format - Admitted source format of the chunk
 * @param chunkText - Cleaned chunk text
 * @param layout - Parsed layout of the chunk, or `undefined` to parse it on demand
 * @param signalsMode - Signal extraction mode. Default: `full`
 * @returns The modality, structure, metrics, signals, and table signature of the chunk
 */
export function evaluateChunkSignals(
	raw: LakeRawInput,
	format: LakeSourceFormat,
	chunkText: string,
	layout: LayoutDocument | undefined,
	signalsMode: LakeSignalMode = 'full',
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
	const isCode = format === 'code'
	const layoutText = isCode ? chunkText.slice(0, 8192) : chunkText
	const hasWorked =
		raw.origin === 'symbolic' ||
		/\b(?:proof|lemma|therefore|equation|step\s+\d+)\b/iu.test(chunkText)

	if (signalsMode === 'fast') {
		const isTabularCandidate =
			format === 'csv' ||
			format === 'tsv' ||
			/table|finqa|edgar|xbrl|gittable/iu.test(raw.domain ?? raw.source.name) ||
			(layoutText.includes('|') &&
				layoutText
					.split('\n')
					.some(
						(line, index, lines) =>
							index > 0 &&
							line.includes('-') &&
							(lines[index - 1] ?? '').includes('|') &&
							FOUNDRY_MD_HEADER_DELIM_PATTERN.test(line),
					))
		if (!isTabularCandidate) {
			return {
				modality: isCode ? 'code' : raw.origin === 'symbolic' ? 'symbolic' : 'text',
				structure:
					raw.structure ??
					(isCode ? 'source' : format === 'msg' || format === 'eml' ? 'brief' : 'prose'),
				metrics: Object.freeze({
					declarations: 0,
					tables: 0,
					grouped: 0,
					unreadable: 0,
					foreign: 0,
				}),
				signals: Object.freeze({
					numeric: false,
					threshold: false,
					worked: hasWorked,
					density: hasWorked ? 'worked-math' : 'prose-clean',
				}),
				tableSignature: computeTableSignature([]),
			}
		}
	}

	const activeLayout = layout ?? parseLayout(layoutText)
	const tables = collectLayoutTables(activeLayout.children)
	const tableCount = tables.length
	const groupedCount = tables.filter((t) => t.header.length >= 2).length

	const numbers =
		!isCode && chunkText.length <= FOUNDRY_CHUNK_CHAR_LIMIT
			? scanNumbers(chunkText, { signed: true })
			: []
	const declarations: readonly DocumentDeclaration[] =
		!isCode && numbers.length > 0 && chunkText.length <= FOUNDRY_CHUNK_CHAR_LIMIT
			? scanDeclarations(activeLayout, { signed: true, interrupted: true })
			: []
	const declSpans = new Set<number>()
	for (let i = 0; i < declarations.length; i += 1) {
		const declaration = declarations[i]
		if (declaration !== undefined) {
			declSpans.add(declaration.reading.start * 67_108_864 + declaration.reading.end)
		}
	}
	let eligible = 0
	let bound = 0
	let unreadable = 0
	let foreign = 0
	for (let i = 0; i < numbers.length; i += 1) {
		const num = numbers[i]
		if (num === undefined) continue
		if (num.foreign !== undefined) {
			foreign += 1
			continue
		}
		if (num.unreadable !== undefined) {
			unreadable += 1
			continue
		}
		eligible += 1
		if (declSpans.has(num.start * 67_108_864 + num.end)) {
			bound += 1
		}
	}

	const hasNumeric = tableCount > 0 || declarations.some((d) => d.form === 'table')
	const hasThreshold = declarations.some((d) =>
		/\b(?:at least|no more than|maximum|minimum|shall not exceed|greater than|less than|threshold|limit)\b/iu.test(
			d.label,
		),
	)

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

	const coverage = eligible > 0 ? bound / eligible : undefined
	return {
		modality,
		structure,
		metrics: Object.freeze({
			declarations: declarations.length,
			tables: tableCount,
			grouped: groupedCount,
			unreadable,
			foreign,
			...(coverage === undefined ? {} : { coverage }),
		}),
		signals: Object.freeze({
			numeric: hasNumeric,
			threshold: hasThreshold,
			worked: hasWorked,
			density,
		}),
		tableSignature: computeTableSignature(declarations),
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

/** Walks up the directory chain using `lstatSync` until finding an existing entry or symlink at `stopDir`. */
export function findNearestExistingAncestor(targetPath: string, stopDir: string): string {
	if (
		!isString(targetPath) ||
		targetPath.trim().length === 0 ||
		/\p{Cc}/u.test(targetPath) ||
		!isString(stopDir) ||
		stopDir.trim().length === 0 ||
		/\p{Cc}/u.test(stopDir)
	) {
		throw new FoundryError(
			'Foundry ancestor lookup requires non-empty paths without control characters.',
			{ code: 'ARGUMENT' },
		)
	}
	if (isSuccess(attempt(() => lstatSync(targetPath)))) return targetPath
	const parent = dirname(targetPath)
	if (parent === targetPath || targetPath === stopDir) return stopDir
	return findNearestExistingAncestor(parent, stopDir)
}

/** Walks symlink hops recursively from `targetPath` under a fixed hop limit, detecting cycles and dangling targets. */
export function resolveSymlinkChain(
	targetPath: string,
	maxHops = 40,
	visited: readonly string[] = [],
): SymlinkResolution {
	if (!isString(targetPath) || targetPath.trim().length === 0 || /\p{Cc}/u.test(targetPath)) {
		throw new FoundryError(
			'Foundry symlink resolution requires a non-empty path without control characters.',
			{ code: 'ARGUMENT' },
		)
	}
	const current = resolve(targetPath)
	if (visited.includes(current)) {
		throw new FoundryError(`Symlink loop detected resolving "${targetPath}".`, {
			code: 'SEAL',
			context: { path: targetPath, loop: current },
		})
	}
	const nextVisited = Object.freeze([...visited, current])
	const statOutcome = attempt(() => lstatSync(current))
	if (!statOutcome.success) {
		return Object.freeze({
			visited: nextVisited,
			terminal: current,
			dangling: true,
		})
	}
	if (!statOutcome.value.isSymbolicLink()) {
		return Object.freeze({
			visited: nextVisited,
			terminal: current,
			dangling: false,
		})
	}
	if (visited.length >= maxHops) {
		throw new FoundryError(
			`Symlink chain exceeded ${String(maxHops)} hops resolving "${targetPath}".`,
			{ code: 'SEAL', context: { path: targetPath } },
		)
	}
	const next = resolve(dirname(current), readlinkSync(current))
	return resolveSymlinkChain(next, maxHops, nextVisited)
}

/** Resolves a safe relative path strictly within `baseDir` and verifies physical containment against symlinks. */
export function resolveContainedReleasePath(
	baseDir: string,
	relativePath: string,
	checked?: Set<string>,
): string {
	if (!isString(baseDir) || baseDir.trim().length === 0 || /\p{Cc}/u.test(baseDir)) {
		throw new FoundryError(
			'Foundry contained path resolution requires a non-empty base directory without control characters.',
			{ code: 'ARGUMENT' },
		)
	}
	if (!isSafeRelativeManifestPath(relativePath) || /\p{Cc}/u.test(relativePath)) {
		throw new FoundryError(`Refused unsafe relative release path "${relativePath}".`, {
			code: 'PUBLISH',
			context: { path: relativePath },
		})
	}
	const resolvedBase = resolve(baseDir)
	const localChecked = checked ?? new Set<string>()
	assertNoSymlinkPath(resolvedBase, undefined, localChecked)
	const candidate = resolve(resolvedBase, relativePath)
	const lexRel = relative(resolvedBase, candidate)
	if (lexRel.startsWith('..') || isAbsolute(lexRel)) {
		throw new FoundryError(`Path "${relativePath}" escaped release directory "${baseDir}".`, {
			code: 'PUBLISH',
		})
	}
	const segments = relativePath
		.replaceAll('\\', '/')
		.split('/')
		.filter((seg) => seg.length > 0)
	const realBaseOutcome = attempt(() => realpathSync(resolvedBase))
	const realBase = realBaseOutcome.success ? realBaseOutcome.value : undefined
	for (let idx = 0; idx < segments.length; idx += 1) {
		const prefixPath = resolve(resolvedBase, ...segments.slice(0, idx + 1))
		if (localChecked.has(prefixPath)) continue
		const linkStat = attempt(() => lstatSync(prefixPath))
		if (!isSuccess(linkStat)) continue
		if (!linkStat.value.isSymbolicLink()) {
			localChecked.add(prefixPath)
			continue
		}
		const chainOutcome = attempt(() => resolveSymlinkChain(prefixPath))
		if (!chainOutcome.success) {
			const failureMessage =
				chainOutcome.error instanceof Error
					? chainOutcome.error.message
					: String(chainOutcome.error)
			throw new FoundryError(failureMessage, {
				code: 'PUBLISH',
				cause: chainOutcome.error,
				context: { path: relativePath },
			})
		}
		if (chainOutcome.value.dangling) {
			throw new FoundryError(
				`Dangling symlink "${relativePath}" refused inside release directory.`,
				{
					code: 'PUBLISH',
					context: { path: relativePath, target: chainOutcome.value.terminal },
				},
			)
		}
		if (realBase !== undefined) {
			for (const hop of chainOutcome.value.visited) {
				const realHopOutcome = attempt(() => realpathSync(hop))
				if (!realHopOutcome.success) continue
				const hopRel = relative(realBase, realHopOutcome.value)
				if (hopRel.startsWith('..') || isAbsolute(hopRel)) {
					throw new FoundryError(`Symlink "${relativePath}" escaped release root "${baseDir}".`, {
						code: 'PUBLISH',
					})
				}
			}
		}
	}
	if (realBase !== undefined) {
		const realCandidateOutcome = attempt(() => realpathSync(candidate))
		if (realCandidateOutcome.success) {
			const realRel = relative(realBase, realCandidateOutcome.value)
			if (realRel.startsWith('..') || isAbsolute(realRel)) {
				throw new FoundryError(`Symlink "${relativePath}" escaped release root "${baseDir}".`, {
					code: 'PUBLISH',
				})
			}
			return realCandidateOutcome.value
		}
		const ancestor = findNearestExistingAncestor(candidate, resolvedBase)
		const realAncestorOutcome = attempt(() => realpathSync(ancestor))
		if (realAncestorOutcome.success) {
			const ancestorRel = relative(realBase, realAncestorOutcome.value)
			if (ancestorRel.startsWith('..') || isAbsolute(ancestorRel)) {
				throw new FoundryError(
					`Parent symlink for "${relativePath}" escaped release root "${baseDir}".`,
					{ code: 'PUBLISH' },
				)
			}
		}
	}
	return candidate
}

/** Writes every remaining byte of `data` synchronously into `fd`, failing closed on short zero-progress writes. */
export function writeAllSync(fd: number, data: Uint8Array | string, offset = 0): void {
	const bytes = typeof data === 'string' ? UTF8_ENCODER.encode(data) : data
	const state = { offset }
	const maxSteps = Math.max(0, bytes.byteLength - offset)
	for (let step = 0; step < maxSteps && state.offset < bytes.byteLength; step += 1) {
		const written = writeSync(fd, bytes, state.offset, bytes.byteLength - state.offset)
		if (written <= 0) {
			throw new FoundryError(
				`Short file write after ${String(state.offset)} of ${String(bytes.byteLength)} bytes.`,
				{ code: 'ARCHIVE' },
			)
		}
		state.offset += written
	}
}

/**
 * Checks whether a zstd decoder reads every concatenated frame and refuses a truncated frame.
 *
 * @param decode - Default: `zstdDecompressSync` from `node:zlib`
 * @returns True if the decoder passes both checks; false on any other outcome, including a throw
 *
 * @example
 * ```ts
 * import { supportsZstdFrames } from '@orkestrel/foundry/server'
 *
 * supportsZstdFrames() // true on Node 24.22.0 or later
 * ```
 */
export function supportsZstdFrames(decode: ZstdDecodeFunction = zstdDecompressSync): boolean {
	const outcome = attempt(() => {
		const frames = Buffer.concat(ZSTD_PROBE_TEXTS.map((text) => zstdCompressSync(text)))
		if (Buffer.from(decode(frames)).toString('utf8') !== ZSTD_PROBE_TEXTS.join('')) return false
		return !attempt(() => decode(frames.subarray(0, -1))).success
	})
	return outcome.success && outcome.value
}

/**
 * Verifies that the runtime reads concatenated zstd frames before `door` opens a zstd stream.
 *
 * @param door - Name of the operation that needs the frames, reported in the refusal
 * @param decode - Default: `zstdDecompressSync` from `node:zlib`
 * @throws Thrown when `supportsZstdFrames` returns false, as a `FoundryError` with code `ARCHIVE`
 *
 * @example
 * ```ts
 * import { assertZstdFrames } from '@orkestrel/foundry/server'
 *
 * assertZstdFrames('ShardStore.read') // returns without throwing on Node 24.22.0 or later
 * ```
 */
export function assertZstdFrames(door: string, decode?: ZstdDecodeFunction): void {
	if (supportsZstdFrames(decode)) return
	const node = process.versions.node
	throw new FoundryError(
		`${door} refused Node ${node}, because its zstd decoder does not read every concatenated frame or does not refuse a truncated one. Run on Node ${MINIMUM_ZSTD_NODE_VERSION} or later.`,
		{ code: 'ARCHIVE', context: { door, node } },
	)
}

/**
 * Opens a writer that compresses its input into concatenated, independent RFC 8878 zstd frames.
 *
 * @remarks
 * Input is split on exact `options.block` boundaries before compression, so the output bytes depend only
 * on the input bytes, `level`, and `block`, never on write sizes or `concurrency`. Up to
 * `options.concurrency` frames compress at once through single-threaded `zstdCompress` calls and are
 * written in input order. An empty input produces one empty frame. Refuses an existing `targetPath`, and
 * removes the file it created when compression fails or is aborted. Refuses a runtime that fails
 * `assertZstdFrames` before it creates the file.
 *
 * @param targetPath - Path of the zstd file to create
 * @param options - Default: `level` 6, `block` 1 MiB, `concurrency` 4, and no `signal`
 * @returns The open frame writer
 *
 * @example
 * ```ts
 * import { openZstdFrameWriter } from '@orkestrel/foundry/server'
 *
 * const writer = openZstdFrameWriter('/tmp/rows.jsonl.zst', { level: 3 })
 * await writer.write('{"row":1}\n')
 * const { bytes, digest } = await writer.finish()
 * ```
 */
export function openZstdFrameWriter(
	targetPath: string,
	options?: ZstdFrameOptions,
): ZstdFrameWriterInterface {
	if (!isString(targetPath) || targetPath.trim().length === 0 || /\p{Cc}/u.test(targetPath)) {
		throw new FoundryError('Zstd frame writer requires a non-empty target path.', {
			code: 'ARCHIVE',
		})
	}
	const { level, block, concurrency, signal } = resolveOptions(
		options ?? {},
		{
			level: defaultOption(isZstdLevel, DEFAULT_ZSTD_LEVEL),
			block: defaultOption(isShardLimit, DEFAULT_ZSTD_FRAME_BYTES),
			concurrency: defaultOption(
				(value): value is number => isSafeInteger(value) && value >= 1 && value <= 32,
				DEFAULT_ZSTD_FRAME_CONCURRENCY,
			),
			signal: optionalOption(instanceOf(AbortSignal)),
		},
		{
			door: 'openZstdFrameWriter',
			refuse: (fault) =>
				new FoundryError(optionFaultToError(fault).message, {
					code: 'ARCHIVE',
					context: { key: fault.key, reason: fault.reason },
				}),
		},
	)
	assertZstdFrames('openZstdFrameWriter')
	const full = resolve(targetPath)
	const controller = new AbortController()
	const stop =
		signal === undefined ? controller.signal : AbortSignal.any([signal, controller.signal])
	const hash = createHash('sha256')
	const state = { blocks: 0, bytes: 0, created: false }
	const frames: Array<Promise<Buffer>> = []
	const source = new PassThrough({ highWaterMark: block })
	const sink = createWriteStream(full, { flags: 'wx', highWaterMark: 256 * 1024 })
	sink.once('open', () => {
		state.created = true
	})
	const settled = settle(() =>
		pipeline(
			source,
			async function* (chunks: AsyncIterable<Buffer>) {
				const held = new TarByteQueue()
				for await (const chunk of chunks) {
					held.push(chunk)
					while (held.length >= block) {
						state.blocks += 1
						yield held.take(block) ?? FOUNDRY_EMPTY_BUFFER
					}
				}
				if (held.length > 0 || state.blocks === 0) {
					yield held.take(held.length) ?? FOUNDRY_EMPTY_BUFFER
				}
			},
			async function* (blocks: AsyncIterable<Buffer>) {
				for await (const input of blocks) {
					stop.throwIfAborted()
					const frame = new Promise<Buffer>((resolveFrame, rejectFrame) => {
						zstdCompress(
							input,
							{ params: { [zlibConstants.ZSTD_c_compressionLevel]: level } },
							(error, output) => {
								if (error === null) resolveFrame(output)
								else rejectFrame(error)
							},
						)
					})
					// A later frame can reject while an earlier one is still awaited.
					frame.catch(() => undefined)
					frames.push(frame)
					if (frames.length < concurrency) continue
					const oldest = await frames[0]
					frames.shift()
					if (oldest !== undefined) yield oldest
				}
				for (const frame of frames) yield await frame
			},
			async function* (outputs: AsyncIterable<Buffer>) {
				for await (const output of outputs) {
					hash.update(output)
					state.bytes += output.byteLength
					yield output
				}
			},
			sink,
			{ signal: stop },
		),
	).then(async (outcome) => {
		if (outcome.success) {
			return {
				success: true as const,
				value: Object.freeze({ bytes: state.bytes, digest: hash.digest('hex') }),
			}
		}
		controller.abort()
		source.destroy()
		sink.destroy()
		await Promise.allSettled(frames)
		if (!sink.closed) {
			await new Promise<void>((resolveClose) => {
				sink.once('close', () => resolveClose())
			})
		}
		// A refused open leaves the file that already existed at the path in place.
		if (state.created) {
			attempt(() => {
				rmSync(full, { force: true })
			})
		}
		return outcome
	})
	// Ends a pending write when the pipeline drops its callback, and reports the pipeline's own error.
	const failed = settled.then((outcome): never => {
		if (!outcome.success) throw outcome.error
		throw new FoundryError('Zstd frame writer is already finished.', { code: 'ARCHIVE' })
	})
	failed.catch(() => undefined)
	return {
		write: async (chunk) => {
			if (source.writableEnded || source.destroyed) return failed
			// Copies the input, because the caller can reuse its buffer after this call resolves.
			const bytes = isString(chunk) ? Buffer.from(chunk, 'utf8') : Buffer.from(chunk)
			if (bytes.byteLength === 0) return
			await Promise.race([
				new Promise<void>((resolveWrite) => {
					source.write(bytes, (error) => {
						if (error === undefined || error === null) resolveWrite()
					})
				}),
				failed,
			])
		},
		finish: async () => {
			if (!source.writableEnded) source.end()
			const outcome = await settled
			if (!outcome.success) throw outcome.error
			return outcome.value
		},
		abort: async () => {
			controller.abort()
			await settled
			if (state.created) {
				attempt(() => {
					rmSync(full, { force: true })
				})
			}
		},
	}
}

/**
 * Compresses one file into concatenated, independent RFC 8878 zstd frames.
 *
 * @remarks Leaves no target file behind when reading, compressing, or writing fails or is aborted.
 *
 * @param sourcePath - Path of the uncompressed file to read
 * @param targetPath - Path of the zstd file to create
 * @param options - Default: `level` 6, `block` 1 MiB, `concurrency` 4, and no `signal`
 * @returns The compressed byte count and SHA-256 digest of the written file
 *
 * @example
 * ```ts
 * import { compressZstdFrames } from '@orkestrel/foundry/server'
 *
 * const { bytes, digest } = await compressZstdFrames('/tmp/rows.jsonl', '/tmp/rows.jsonl.zst')
 * ```
 */
export async function compressZstdFrames(
	sourcePath: string,
	targetPath: string,
	options?: ZstdFrameOptions,
): Promise<ZstdFrameResult> {
	if (!isString(sourcePath) || sourcePath.trim().length === 0 || /\p{Cc}/u.test(sourcePath)) {
		throw new FoundryError('Zstd frame compression requires a non-empty source path.', {
			code: 'ARCHIVE',
		})
	}
	const writer = openZstdFrameWriter(targetPath, options)
	const reader = createReadStream(resolve(sourcePath), {
		highWaterMark: options?.block ?? DEFAULT_ZSTD_FRAME_BYTES,
	})
	try {
		for await (const chunk of reader) await writer.write(chunk)
		return await writer.finish()
	} catch (error) {
		await writer.abort()
		throw error
	} finally {
		reader.destroy()
		// Windows keeps a removed file listed until its last handle closes.
		if (!reader.closed) {
			await new Promise<void>((resolveClose) => {
				reader.once('close', () => resolveClose())
			})
		}
	}
}

/** Streams `attribution.csv`, `SHA256SUMS`, and `manifest.json` strictly last inside a release root. */
export function writeReleaseArtifacts(
	releaseDir: string,
	manifest: LakeReleaseManifest,
	sources: Iterable<LakeSource>,
): void {
	const attrPath = resolveContainedReleasePath(releaseDir, manifest.attribution)
	const attrFd = openSync(attrPath, 'w')
	const headerLine = 'source,locator,publisher,licence,evidence,attribution,compilation\r\n'
	const writer = createCSVWriter({
		columns: [
			'source',
			'locator',
			'publisher',
			'licence',
			'evidence',
			'attribution',
			'compilation',
		],
	})
	const attrHash = createHash('sha256')
	const state = { bytesWritten: 0 }
	const rowBatch: Array<{
		readonly source: string
		readonly locator: string
		readonly publisher: string
		readonly licence: string
		readonly evidence: string
		readonly attribution: string
		readonly compilation: string
	}> = []
	try {
		for (const src of sources) {
			rowBatch.push({
				source: src.name,
				locator: src.locator,
				publisher: src.publisher,
				licence: src.licence,
				evidence: src.evidence,
				attribution: src.attribution ?? '',
				compilation: src.compilation ?? '',
			})
			if (rowBatch.length >= 256) {
				const chunk = writer.write(rowBatch.splice(0, rowBatch.length))
				if (chunk.length > 0) {
					const chunkBytes = UTF8_ENCODER.encode(chunk)
					attrHash.update(chunkBytes)
					writeAllSync(attrFd, chunkBytes)
					state.bytesWritten += chunkBytes.byteLength
				}
			}
		}
		if (rowBatch.length > 0) {
			const chunk = writer.write(rowBatch.splice(0, rowBatch.length))
			if (chunk.length > 0) {
				const chunkBytes = UTF8_ENCODER.encode(chunk)
				attrHash.update(chunkBytes)
				writeAllSync(attrFd, chunkBytes)
				state.bytesWritten += chunkBytes.byteLength
			}
		}
		if (state.bytesWritten === 0) {
			const headerBytes = UTF8_ENCODER.encode(headerLine)
			attrHash.update(headerBytes)
			writeAllSync(attrFd, headerBytes)
		}
	} finally {
		closeSync(attrFd)
	}

	const attrDigest = attrHash.digest('hex')
	const sumLines = [
		...manifest.shards.map((shard) => {
			resolveContainedReleasePath(releaseDir, shard.path)
			return `${shard.digest.compressed ?? shard.digest.raw}  ${shard.path}`
		}),
		`${manifest.catalog.digest}  ${manifest.catalog.path}`,
		`${attrDigest}  ${manifest.attribution}`,
	]
	resolveContainedReleasePath(releaseDir, manifest.catalog.path)

	const sumsPath = resolveContainedReleasePath(releaseDir, manifest.sums)
	writeFileSync(sumsPath, `${sumLines.join('\n')}\n`, 'utf8')

	const manifestPath = resolveContainedReleasePath(releaseDir, 'manifest.json')
	writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
}

/** Trims incomplete leading or trailing multi-byte UTF-8 sequences at byte window boundaries. */
export function trimValidUTF8Window(
	buf: Buffer,
	length: number,
	trimStart: boolean,
	trimEnd: boolean,
): Buffer {
	const scanStartLimit = trimStart ? length : 0
	let start = 0
	for (let i = 0; i < scanStartLimit; i += 1) {
		if (((buf[i] ?? 0) & 0xc0) !== 0x80) break
		start = i + 1
	}
	const scanEndMin = trimEnd && length > start ? Math.max(start, length - 3) : length
	let end = length
	for (let i = length - 1; i >= scanEndMin; i -= 1) {
		const b = buf[i] ?? 0
		if ((b & 0xc0) === 0x80) continue
		const expectedLen = b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : b >= 0xc2 ? 2 : 1
		if (i + expectedLen > end) {
			end = i
		}
		break
	}
	return buf.subarray(start, end)
}

/** Streams a local metadata/attribution text file in overlapping UTF-8 windows to check `SealGuard` exclusions. */
export function streamSealScanFile(filePath: string, seal: SealGuardInterface): void {
	if (!isString(filePath) || filePath.trim().length === 0 || /\p{Cc}/u.test(filePath)) {
		throw new FoundryError(
			'Foundry seal file scan requires a non-empty file path without control characters.',
			{ code: 'ARGUMENT' },
		)
	}
	const full = resolve(filePath)
	const fd = openSync(full, 'r')
	const windowBytes = 64 * 1024
	const overlapBytes = 16 * 1024
	const stride = windowBytes - overlapBytes
	const buf = Buffer.allocUnsafe(windowBytes)
	try {
		const totalBytes = fstatSync(fd).size
		if (totalBytes === 0) return
		const windowCount = Math.ceil(totalBytes / stride)
		for (let windowIdx = 0; windowIdx < windowCount; windowIdx += 1) {
			const pos = windowIdx * stride
			if (pos >= totalBytes) break
			const bytesRead = readSync(fd, buf, 0, Math.min(windowBytes, totalBytes - pos), pos)
			if (bytesRead === 0) return
			const aligned = trimValidUTF8Window(buf, bytesRead, pos > 0, pos + bytesRead < totalBytes)
			if (aligned.length === 0) continue
			const scan = seal.scan(aligned.toString('utf8'))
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
		params.piiReplacements === 0 && canonicalChunk !== undefined && params.raw.parent !== undefined
			? params.raw.parent
			: params.parentDigest

	const recordId = computeCanonicalDigestSync({
		source: params.sourceRecord.id,
		key: params.raw.key,
		chunkIndex: effectiveChunkIndex,
		...(params.raw.canonical === true && params.raw.chunk !== undefined && params.chunkCount > 1
			? { parentChunk: params.raw.chunk.index }
			: {}),
	})
	const domain = params.raw.domain ?? params.sourceRecord.name
	const category = params.signals.signals.density
	const language = params.raw.language ?? 'en'
	const origin = params.raw.origin
	if (origin === undefined) {
		throw new FoundryError('Missing provenance origin; refusing silent default.', {
			code: 'ARGUMENT',
		})
	}
	const verifier = params.raw.verifier ?? 'none'
	const tier: FoundryTier =
		origin === 'symbolic'
			? 'verified'
			: origin === 'model'
				? verifier !== 'none'
					? 'verified'
					: 'synthetic'
				: 'audited'
	const generator = params.raw.generator ?? 'foundry-pipeline'
	const date = params.raw.source.date ?? params.nowIso.slice(0, 10)
	const proof = requireCatalogField(
		parseLakeLicenceProof(params.raw.licence.proof),
		'licence proof',
		params.raw.licence.proof,
	)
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
		...(verifier === 'none' ? {} : { verifier }),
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
		tier,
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
			...(verifier === 'none' ? {} : { verifier }),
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

/** Verifies every declared sovereign artifact matches containment and on-disk SHA-256 digests, returning the catalog digest. */
export function verifyReleaseManifestChecksums(
	releaseDir: string,
	manifest: LakeReleaseManifest,
	options?: { readonly allowRevokedCatalog?: boolean },
): Digest {
	const digestScratch = Buffer.allocUnsafe(DEFAULT_DIGEST_CHUNK_BYTES)
	const catalogPath = resolveContainedReleasePath(releaseDir, manifest.catalog.path)
	if (!existsSync(catalogPath)) {
		throw new FoundryError(`Missing release catalog at "${catalogPath}".`, { code: 'PUBLISH' })
	}
	const actualCatalogSha = computeFileDigestSync(catalogPath, digestScratch)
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
		const actualDigest = computeFileDigestSync(shardPath, digestScratch)
		if (actualDigest !== expectedDigest) {
			throw new FoundryError(
				`Shard "${shard.path}" SHA-256 mismatch: expected ${expectedDigest}, got ${actualDigest}.`,
				{ code: 'DIGEST' },
			)
		}
	}
	return actualCatalogSha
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
	const rawKey = isString(raw.key) && raw.key.trim().length > 0 ? raw.key : '<invalid-key>'
	const safeKey =
		rawKey === '<invalid-key>' ? rawKey : scrubFoundryPII(rawKey, { modality: 'tabular' }).text
	const rawSource =
		isRecord(raw.source) && isString(raw.source.name) && raw.source.name.trim().length > 0
			? raw.source.name
			: '<invalid-source>'
	const safeSource = rawSource === '<invalid-source>' ? rawSource : scrubFoundryPII(rawSource).text
	const safeDetail =
		detail === undefined ? undefined : scrubFoundryPII(detail, { modality: 'tabular' }).text
	return Object.freeze({
		key: safeKey,
		source: safeSource,
		...(format === undefined ? {} : { format }),
		stage,
		reason,
		...(safeDetail === undefined ? {} : { detail: safeDetail }),
		date,
	})
}

/** Checks whether a shard filename belongs exactly to `<zone>-<release>-NNNNN.jsonl(.zst)`. */
export function matchesZoneReleaseShardName(
	fileName: string,
	zone: 'adapter' | 'stress',
	release: string,
): boolean {
	const lower = fileName.toLowerCase()
	const prefix = `${zone}-${release.toLowerCase()}-`
	if (!lower.startsWith(prefix)) return false
	const digitStart = prefix.length
	const digitEnd = digitStart + 5
	if (lower.length !== digitEnd + 6 && lower.length !== digitEnd + 10) return false
	for (let idx = digitStart; idx < digitEnd; idx += 1) {
		const code = lower.charCodeAt(idx)
		if (code < 48 || code > 57) return false
	}
	return lower.length === digitEnd + 6 ? lower.endsWith('.jsonl') : lower.endsWith('.jsonl.zst')
}

/** Resolves physical zone directories and catalog file paths under `root` for `release`. */
export function resolveZonePaths(root: string, release: string): ZoneWorkspace {
	if (!isString(root) || root.trim().length === 0 || /\p{Cc}/u.test(root)) {
		throw new FoundryError(
			'Foundry zone path resolution requires a non-empty root directory without control characters.',
			{ code: 'ARGUMENT' },
		)
	}
	if (!isSafeReleaseName(release)) {
		throw new FoundryError(`Invalid release identifier "${String(release)}".`, {
			code: 'ARGUMENT',
			context: { release },
		})
	}
	const rootDir = resolve(root)
	const sovereignDir = resolve(rootDir, 'sovereign-lake', release)
	const adapterDir = resolve(rootDir, 'adapter-lake')
	const stressDir = resolve(rootDir, 'stress-lake')
	return Object.freeze({
		sovereign: Object.freeze({
			directory: sovereignDir,
			shards: resolve(sovereignDir, 'shards'),
			catalog: resolve(sovereignDir, 'catalog', 'sovereign-lake.sqlite'),
		}),
		adapter: Object.freeze({
			directory: adapterDir,
			shards: resolve(adapterDir, 'shards'),
			catalog: resolve(adapterDir, 'adapter-lake.sqlite'),
		}),
		stress: Object.freeze({
			directory: stressDir,
			shards: resolve(stressDir, 'shards'),
			catalog: resolve(stressDir, 'stress-lake.sqlite'),
		}),
	})
}

/** Locates the sovereign SQLite catalog path inside a release directory. */
export function resolveSovereignCatalogPath(releaseDir: string): string {
	if (!isString(releaseDir) || releaseDir.trim().length === 0 || /\p{Cc}/u.test(releaseDir)) {
		throw new FoundryError(
			'Foundry sovereign catalog lookup requires a non-empty release directory without control characters.',
			{ code: 'ARGUMENT' },
		)
	}
	const nested = resolve(releaseDir, 'catalog', 'sovereign-lake.sqlite')
	assertNoSymlinkPath(nested, releaseDir)
	if (existsSync(nested)) return nested
	const fallback = resolve(releaseDir, 'sovereign-lake.sqlite')
	assertNoSymlinkPath(fallback, releaseDir)
	return fallback
}

/** Parses and cryptographically reconciles `SHA256SUMS` against `manifest` and `attribution.csv` digests. */
export function verifyReleaseSumsLedger(
	releaseDir: string,
	manifest: LakeReleaseManifest,
): {
	readonly entries: ReadonlyMap<string, string>
	readonly content: string
	readonly attribution: Digest
} {
	const sumsFile = resolveContainedReleasePath(releaseDir, manifest.sums)
	if (!existsSync(sumsFile)) {
		throw new FoundryError(`Missing release checksum ledger "${sumsFile}".`, {
			code: 'PUBLISH',
			context: { gate: 'digest' },
		})
	}
	const attributionFile = resolveContainedReleasePath(releaseDir, manifest.attribution)
	if (!existsSync(attributionFile)) {
		throw new FoundryError(`Missing release attribution file "${attributionFile}".`, {
			code: 'PUBLISH',
			context: { gate: 'digest' },
		})
	}
	const content = readFileSync(sumsFile, 'utf8')
	const parsedPairs = content
		.split(/\r?\n/u)
		.filter((rawLine) => rawLine.trim().length > 0)
		.map((rawLine): readonly [string, string] => {
			const match = /^([0-9a-f]{64})  (.+)$/u.exec(rawLine)
			if (match === null) {
				throw new FoundryError(`Malformed line in SHA256SUMS: "${rawLine}".`, {
					code: 'DIGEST',
					context: { gate: 'digest' },
				})
			}
			const digest = match[1] ?? ''
			const relTarget = match[2] ?? ''
			resolveContainedReleasePath(releaseDir, relTarget)
			return [relTarget, digest]
		})
	const entries = new Map<string, string>(parsedPairs)
	if (entries.size !== parsedPairs.length) {
		const duplicateTarget = parsedPairs.find(
			([relTarget], index) =>
				parsedPairs.findIndex(([candidate]) => candidate === relTarget) !== index,
		)?.[0]
		throw new FoundryError(`Duplicate entry "${duplicateTarget ?? ''}" in SHA256SUMS.`, {
			code: 'DIGEST',
			context: { gate: 'digest' },
		})
	}
	if (entries.get(manifest.catalog.path) !== manifest.catalog.digest) {
		throw new FoundryError('SHA256SUMS catalog digest mismatch against manifest.', {
			code: 'DIGEST',
			context: { gate: 'digest' },
		})
	}
	const attribution = computeFileDigestSync(attributionFile)
	if (entries.get(manifest.attribution) !== attribution) {
		throw new FoundryError('SHA256SUMS attribution.csv digest mismatch.', {
			code: 'DIGEST',
			context: { gate: 'digest' },
		})
	}
	for (const shard of manifest.shards) {
		const expected = shard.digest.compressed ?? shard.digest.raw
		if (entries.get(shard.path) !== expected) {
			throw new FoundryError(`SHA256SUMS shard "${shard.path}" digest mismatch against manifest.`, {
				code: 'DIGEST',
				context: { gate: 'digest' },
			})
		}
	}
	if (entries.size !== manifest.shards.length + 2) {
		throw new FoundryError(
			`SHA256SUMS entry count (${String(entries.size)}) mismatches declared release artifacts (${String(manifest.shards.length + 2)}).`,
			{ code: 'DIGEST', context: { gate: 'digest' } },
		)
	}
	return Object.freeze({ entries, content, attribution })
}

/** Builds a frozen training feed row carrying verified source provenance bound to chunk content SHA-256. */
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
			digest: row.content,
		}),
	})
}

/** Measures exact token count when `tokenizer` is supplied, or worst-case UTF-8 byte tokens. */
export function measureExportTokens(text: string, tokenizer?: LakeTokenizerFunction): number {
	return tokenizer !== undefined ? tokenizer(text).length : Buffer.byteLength(text, 'utf8')
}

/** Splits `text` along safe UTF-16 and word boundaries so every piece measures at most `maxTokens`. */
export function splitTextWithinTokenLimit(
	text: string,
	maxTokens: number,
	tokenizer?: LakeTokenizerFunction,
): readonly string[] {
	if (!isSafeInteger(maxTokens) || maxTokens < 1) {
		throw new FoundryError('Export token ceiling must be a positive safe integer.', {
			code: 'PUBLISH',
		})
	}
	if (text.length === 0) return Object.freeze([])
	const steps: Array<{ readonly piece: string; readonly nextOffset: number }> = []
	while ((steps.at(-1)?.nextOffset ?? 0) < text.length) {
		const offset = steps.at(-1)?.nextOffset ?? 0
		const remainingSlice = text.slice(offset)
		if (measureExportTokens(remainingSlice, tokenizer) <= maxTokens) {
			steps.push({ piece: remainingSlice.trimEnd(), nextOffset: text.length })
			break
		}
		const stepLimit = Math.ceil(Math.log2(Math.max(2, text.length - offset))) + 4
		const searchState = Array.from({ length: stepLimit }).reduce<{
			readonly low: number
			readonly high: number
			readonly best: number
			readonly done: boolean
		}>(
			(state) => {
				if (state.done || state.low > state.high) {
					return state.done ? state : { ...state, done: true }
				}
				const midRaw = Math.floor((state.low + state.high) / 2)
				const prev = text.charCodeAt(midRaw - 1)
				const next = text.charCodeAt(midRaw)
				const isSurrogate =
					midRaw > offset + 1 &&
					prev >= 0xd800 &&
					prev <= 0xdbff &&
					next >= 0xdc00 &&
					next <= 0xdfff
				const mid = isSurrogate ? midRaw - 1 : midRaw
				if (mid < state.low) {
					const forward = Math.min(text.length, midRaw + 1)
					if (measureExportTokens(text.slice(offset, forward), tokenizer) <= maxTokens) {
						return { low: forward + 1, high: state.high, best: forward, done: false }
					}
					return { ...state, done: true }
				}
				if (measureExportTokens(text.slice(offset, mid), tokenizer) <= maxTokens) {
					return { low: mid + 1, high: state.high, best: mid, done: false }
				}
				return { low: state.low, high: mid - 1, best: state.best, done: false }
			},
			{ low: offset + 1, high: text.length, best: offset, done: false },
		)
		const best = searchState.best
		if (best <= offset) {
			throw new FoundryError('Single code point exceeds export context token limit.', {
				code: 'PUBLISH',
			})
		}
		const windowSlice = text.slice(offset, best)
		const paraBreak = windowSlice.lastIndexOf('\n\n')
		const lineBreak = windowSlice.lastIndexOf('\n')
		const spaceBreak = windowSlice.lastIndexOf(' ')
		const minKeep = Math.floor((best - offset) * 0.5)
		const rawCut =
			paraBreak >= minKeep
				? paraBreak + 2
				: lineBreak >= minKeep
					? lineBreak + 1
					: spaceBreak >= minKeep
						? spaceBreak + 1
						: best - offset
		const splitEnd = offset + rawCut
		const candidatePiece = text.slice(offset, splitEnd).trimEnd()
		const fitsCandidate =
			candidatePiece.length > 0 && measureExportTokens(candidatePiece, tokenizer) <= maxTokens
		const fallbackPiece = text.slice(offset, best).trimEnd()
		steps.push({
			piece: fitsCandidate ? candidatePiece : fallbackPiece,
			nextOffset: fitsCandidate ? splitEnd : best,
		})
	}
	return Object.freeze(steps.flatMap((step) => (step.piece.length > 0 ? [step.piece] : [])))
}

/**
 * Splits a `LakeShardRow` synchronously into one or more `LakeFeedRow`s fitting within `context` tokens.
 *
 * @remarks Enforces exact token bounds when `tokenizer` is supplied, or worst-case UTF-8 bytes otherwise.
 */
export function splitLakeFeedRowSync(
	row: LakeShardRow,
	context: number,
	tokenizer?: LakeTokenizerFunction,
): readonly LakeFeedRow[] {
	if (!isSafeInteger(context) || context < 64) {
		throw new FoundryError('Export context token limit must be a safe integer >= 64.', {
			code: 'PUBLISH',
		})
	}
	const maxTokens = context - 2
	const baseFeed = buildLakeFeedRow(row)
	if (measureExportTokens(row.text, tokenizer) <= maxTokens) {
		return Object.freeze([baseFeed])
	}
	const rawPieces = splitTextWithinTokenLimit(row.text, maxTokens, tokenizer)
	const pieces = rawPieces.length === 0 ? [row.text] : rawPieces
	return Object.freeze(
		pieces.map((textPiece, index) =>
			Object.freeze({
				...baseFeed,
				text: textPiece,
				provenance:
					textPiece === row.text
						? baseFeed.provenance
						: Object.freeze({
								...baseFeed.provenance,
								digest: createHash('sha256').update(textPiece, 'utf8').digest('hex'),
							}),
				record:
					pieces.length === 1
						? row.record
						: createHash('sha256')
								.update(`${row.record}#${String(index)}/${String(pieces.length)}`, 'utf8')
								.digest('hex'),
			}),
		),
	)
}

/**
 * Splits a `LakeShardRow` into one or more `LakeFeedRow`s fitting within `context` tokens.
 *
 * @remarks Enforces exact token bounds when `tokenizer` is supplied, or worst-case UTF-8 bytes otherwise.
 */
export async function splitLakeFeedRow(
	row: LakeShardRow,
	context: number,
	tokenizer?: LakeTokenizerFunction,
): Promise<readonly LakeFeedRow[]> {
	return splitLakeFeedRowSync(row, context, tokenizer)
}

/** Scores a catalog sample key and record digest deterministically against `seed`. */
export function scoreExportSample(seed: number, sample: number, record: string): string {
	return createHash('sha256')
		.update(`${String(seed)}:${String(sample)}:${record}`, 'utf8')
		.digest('hex')
}

/** Appends one JSON line atomically into an open temporary spool descriptor. */
export function writeJSONLineSync(fd: number, payload: unknown): void {
	writeAllSync(fd, `${JSON.stringify(payload)}\n`)
}

/** Streams strict `\n`-delimited JSON objects from `spoolPath` in bounded batches. */
export async function* iterateSpoolBatches(
	spoolPath: string,
	batchSize: number,
): AsyncGenerator<ReadonlyArray<Readonly<Record<string, unknown>>>> {
	if (!isString(spoolPath) || spoolPath.trim().length === 0 || /\p{Cc}/u.test(spoolPath)) {
		throw new FoundryError(
			'Foundry spool streaming requires a non-empty path without control characters.',
			{ code: 'ARGUMENT' },
		)
	}
	if (!existsSync(spoolPath)) return
	const limit = Math.max(1, Math.floor(batchSize))
	const stream = createReadStream(spoolPath, { encoding: 'utf8' })
	const parser = createNDJSONParser({ strict: true })
	const buffer: Array<Readonly<Record<string, unknown>>> = []
	try {
		for await (const rawChunk of stream) {
			const textChunk = typeof rawChunk === 'string' ? rawChunk : String(rawChunk)
			for (const parsed of parser.parse(textChunk)) {
				if (!isRecord(parsed)) {
					throw new FoundryError(`Invalid non-object spool entry in "${spoolPath}".`, {
						code: 'ARCHIVE',
					})
				}
				buffer.push(parsed)
				if (buffer.length >= limit) {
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
			if (buffer.length >= limit) {
				yield buffer.splice(0, buffer.length)
			}
		}
		if (buffer.length > 0) {
			yield buffer.splice(0, buffer.length)
		}
	} catch (error) {
		if (isFoundryError(error)) throw error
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
	const checked = new Set<string>()
	const checkedRelPaths = new Set<string>()
	const manifestPath = resolveContainedReleasePath(releaseDir, 'manifest.json', checked)
	checkedRelPaths.add('manifest.json')
	if (!existsSync(manifestPath)) {
		throw new FoundryError(`Missing manifest.json in "${releaseDir}".`, {
			code: 'PUBLISH',
			context: { reason: 'missing' },
		})
	}
	const parsed = parseFoundryValue(readFileSync(manifestPath, 'utf8'), isRecord)
	if (isRecord(parsed)) {
		if (isString(parsed['sums']) && !checkedRelPaths.has(parsed['sums'])) {
			resolveContainedReleasePath(releaseDir, parsed['sums'], checked)
			checkedRelPaths.add(parsed['sums'])
		}
		if (isString(parsed['attribution']) && !checkedRelPaths.has(parsed['attribution'])) {
			resolveContainedReleasePath(releaseDir, parsed['attribution'], checked)
			checkedRelPaths.add(parsed['attribution'])
		}
		if (
			isRecord(parsed['catalog']) &&
			isString(parsed['catalog']['path']) &&
			!checkedRelPaths.has(parsed['catalog']['path'])
		) {
			resolveContainedReleasePath(releaseDir, parsed['catalog']['path'], checked)
			checkedRelPaths.add(parsed['catalog']['path'])
		}
		if (isArray(parsed['shards'])) {
			for (const entry of parsed['shards']) {
				if (isRecord(entry) && isString(entry['path']) && !checkedRelPaths.has(entry['path'])) {
					resolveContainedReleasePath(releaseDir, entry['path'], checked)
					checkedRelPaths.add(entry['path'])
				}
			}
		}
	}
	if (!isLakeReleaseManifest(parsed)) {
		throw new FoundryError(`Invalid manifest.json payload in "${releaseDir}".`, {
			code: 'PUBLISH',
			context: { reason: 'malformed' },
		})
	}
	if (!checkedRelPaths.has(parsed.catalog.path)) {
		resolveContainedReleasePath(releaseDir, parsed.catalog.path, checked)
		checkedRelPaths.add(parsed.catalog.path)
	}
	if (!checkedRelPaths.has(parsed.sums)) {
		resolveContainedReleasePath(releaseDir, parsed.sums, checked)
		checkedRelPaths.add(parsed.sums)
	}
	if (!checkedRelPaths.has(parsed.attribution)) {
		resolveContainedReleasePath(releaseDir, parsed.attribution, checked)
		checkedRelPaths.add(parsed.attribution)
	}
	for (const shard of parsed.shards) {
		if (shard.zone !== 'sovereign') {
			throw new FoundryError(
				`Manifest contains forbidden shard zone "${shard.zone}" on "${shard.id}".`,
				{ code: 'PUBLISH', context: { reason: 'zone', zone: shard.zone } },
			)
		}
		if (!checkedRelPaths.has(shard.path)) {
			resolveContainedReleasePath(releaseDir, shard.path, checked)
			checkedRelPaths.add(shard.path)
		}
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
	const verifierRaw = taxObj['verifier']
	const verifier =
		verifierRaw === undefined
			? undefined
			: requireCatalogField(parseFoundryVerifierClass(verifierRaw), 'verifier', verifierRaw)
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
		proof: requireCatalogField(
			parseLakeLicenceProof(docRaw['proof']),
			'licence proof',
			docRaw['proof'],
		),
		...(attributionRaw === undefined ? {} : { attribution: attributionRaw }),
		zone: requireCatalogField(parseFoundryZoneValue(docRaw['zone']), 'zone', docRaw['zone']),
		eligible: eligibleRaw,
		tier: requireCatalogField(
			parseFoundryTierValue(docRaw['tier']),
			'quality tier',
			docRaw['tier'],
		),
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
			modality: requireCatalogField(
				parseLakeModalityValue(taxObj['modality']),
				'modality',
				taxObj['modality'],
			),
			structure: requireCatalogField(
				parseLakeStructureValue(taxObj['structure']),
				'structure',
				taxObj['structure'],
			),
			format: requireCatalogField(
				parseLakeSourceFormatValue(taxObj['format']),
				'source format',
				taxObj['format'],
			),
			origin: requireCatalogField(
				parseFoundryOriginValue(taxObj['origin']),
				'origin',
				taxObj['origin'],
			),
			...(verifier === undefined ? {} : { verifier }),
			generator,
		}),
		hygiene: Object.freeze({
			status: requireCatalogField(
				parseHygieneStatusValue(hyObj['status']),
				'hygiene status',
				hyObj['status'],
			),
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
			density: requireCatalogField(
				parseLakeDensityValue(sigObj['density']),
				'density class',
				sigObj['density'],
			),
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
			mode: requireCatalogField(parseTokenModeValue(tokObj['mode']), 'token mode', tokObj['mode']),
			...(tokDigestRaw === undefined ? {} : { tokenizer: tokDigestRaw }),
			bucket: requireCatalogField(
				parseLakeBucketValue(tokObj['bucket']),
				'token bucket',
				tokObj['bucket'],
			),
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

/** Streams `ShardRowLocation` batches lazily from a location NDJSON spool file. */
export async function* iterateLocationBatches(
	locPath: string,
	batchSize: number,
): AsyncGenerator<readonly ShardRowLocation[]> {
	if (!isString(locPath) || locPath.trim().length === 0 || /\p{Cc}/u.test(locPath)) {
		throw new FoundryError(
			'Foundry location streaming requires a non-empty path without control characters.',
			{ code: 'ARGUMENT' },
		)
	}
	for await (const rawBatch of iterateSpoolBatches(locPath, batchSize)) {
		yield rawBatch.map((entry) => requireSpoolLocation(entry, locPath))
	}
}

/**
 * Decides which stored parts of a source release a reclean can carry forward.
 *
 * @remarks `digest` is the on-disk digest of the source catalog and `signals` the active mode. A
 * catalog that differs from its manifest offers neither part, a revoked catalog included.
 * @example
 * ```ts
 * resolveRecleanPrior({ manifest, digest: manifest.catalog.digest, signals: 'fast' }).signals // false
 * ```
 */
export function resolveRecleanPrior(params: {
	readonly manifest: LakeReleaseManifest
	readonly digest: Digest
	readonly signals: LakeSignalMode
}): { readonly hygiene: boolean; readonly signals: boolean } {
	const { manifest } = params
	const matched = params.digest === manifest.catalog.digest
	return Object.freeze({
		hygiene: matched && manifest.versions.hygiene === FOUNDRY_HYGIENE_VERSION,
		signals:
			matched &&
			manifest.versions.signals === FOUNDRY_SIGNALS_VERSION &&
			manifest.signals === 'full' &&
			params.signals === 'full',
	})
}

/**
 * Builds the prior of one stored document from the offered parts, or `undefined` when none is offered.
 *
 * @example
 * ```ts
 * buildLakeCleanPrior(document, { hygiene: true, signals: false })?.hygiene // document.hygiene
 * buildLakeCleanPrior(document, { hygiene: false, signals: false }) // undefined
 * ```
 */
export function buildLakeCleanPrior(
	document: LakeDocument,
	parts: { readonly hygiene: boolean; readonly signals: boolean },
): LakeCleanPrior | undefined {
	if (!parts.hygiene && !parts.signals) return undefined
	return Object.freeze({
		content: document.digests.content,
		format: document.taxonomy.format,
		origin: document.taxonomy.origin,
		structure: document.taxonomy.structure,
		...(parts.hygiene ? { hygiene: document.hygiene } : {}),
		...(parts.signals
			? {
					signals: Object.freeze({
						modality: document.taxonomy.modality,
						metrics: document.metrics,
						signals: document.signals,
						signature: document.digests.signature,
					}),
				}
			: {}),
	})
}

/**
 * Streams surviving shard rows as canonical `LakeRawInput` objects while skipping revoked records.
 *
 * @remarks When `prior` offers a part, each input carries the `LakeCleanPrior` of its stored
 * document; otherwise no stored document is read.
 */
export async function* iterateReleaseInputs(params: {
	readonly shards: readonly LakeShard[]
	readonly sourceDir: string
	readonly shardReader: ShardStoreInterface
	readonly catalog: CatalogStoreInterface
	readonly scratch: RecleanScratchIndexInterface
	readonly prior?: { readonly hygiene: boolean; readonly signals: boolean }
}): AsyncGenerator<LakeRawInput> {
	const parts = params.prior
	const offered = parts !== undefined && (parts.hygiene || parts.signals)
	const sourceCache = new Map<string, LakeSource | undefined>()
	for (const shard of params.shards) {
		const shardFile = resolveContainedReleasePath(params.sourceDir, shard.path)
		for await (const row of params.shardReader.read(shardFile)) {
			params.scratch.tally(1, row.tokens)
			const prev = params.scratch.lookup(row.record)
			if (prev === undefined) {
				throw new FoundryError(`Source shard record "${row.record}" missing from source catalog.`, {
					code: 'CATALOG',
				})
			}
			if (prev.revoked) {
				continue
			}
			const hasSource = sourceCache.has(prev.source)
			const sourceMeta = hasSource
				? sourceCache.get(prev.source)
				: params.catalog.source(prev.source)
			if (!hasSource) {
				if (sourceCache.size >= 4_096) {
					sourceCache.clear()
				}
				sourceCache.set(prev.source, sourceMeta)
			}
			const document = offered ? params.catalog.record(row.record) : undefined
			const prior =
				document === undefined || parts === undefined
					? undefined
					: buildLakeCleanPrior(document, parts)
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
				...(row.verifier === undefined ? {} : { verifier: row.verifier }),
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
				...(prior === undefined ? {} : { prior }),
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

/** Acquires an exclusive process write lock file under `root` and returns an idempotent token-checked releaser. */
export function acquireLakeWriteLock(root: string, owner: string): () => void {
	if (
		!isString(root) ||
		root.trim().length === 0 ||
		/\p{Cc}/u.test(root) ||
		!isString(owner) ||
		owner.trim().length === 0 ||
		/\p{Cc}/u.test(owner)
	) {
		throw new FoundryError('Foundry write lock requires non-empty root and owner labels.', {
			code: 'ARGUMENT',
		})
	}
	const rootDir = resolve(root)
	assertNoSymlinkPath(rootDir)
	mkdirSync(rootDir, { recursive: true })
	const lockPath = resolve(rootDir, '.foundry-write.lock')
	const reclaimPath = `${lockPath}.reclaim`
	assertNoSymlinkPath(lockPath, rootDir)
	assertNoSymlinkPath(reclaimPath, rootDir)
	const token = randomUUID()
	const payload = JSON.stringify({
		owner,
		token,
		pid: process.pid,
		started: new Date().toISOString(),
	})

	for (const pass of ['initial', 'reclaimed'] as const) {
		assertNoSymlinkPath(lockPath, rootDir)
		const openOutcome = attempt(() => {
			const fd = openSync(lockPath, 'wx')
			try {
				writeAllSync(fd, payload)
				fsyncSync(fd)
			} finally {
				closeSync(fd)
			}
		})
		if (openOutcome.success) {
			return () => {
				assertNoSymlinkPath(lockPath, rootDir)
				if (!existsSync(lockPath)) return
				const parsed = parseFoundryValue(readFileSync(lockPath, 'utf8'), isRecord)
				if (parsed !== undefined && parsed['token'] === token) {
					rmSync(lockPath, { force: true })
				}
			}
		}
		if (pass === 'reclaimed') {
			throw new FoundryError(
				`Concurrent Foundry write lock is active on "${rootDir}" (owned by another operation).`,
				{ code: 'CATALOG', cause: openOutcome.error, context: { lock: lockPath } },
			)
		}

		// Pre-check lock staleness before creating a mutually exclusive .reclaim guard
		assertNoSymlinkPath(lockPath, rootDir)
		if (existsSync(lockPath)) {
			const preRaw = attempt(() => readFileSync(lockPath, 'utf8'))
			const preParsed = preRaw.success ? parseFoundryValue(preRaw.value, isRecord) : undefined
			const prePid =
				preParsed !== undefined && isSafeInteger(preParsed['pid']) && preParsed['pid'] > 0
					? preParsed['pid']
					: undefined
			if (prePid !== undefined) {
				const ping = attempt(() => process.kill(prePid, 0))
				const pingCode =
					!ping.success && isObject(ping.error) ? Reflect.get(ping.error, 'code') : undefined
				if (ping.success || pingCode !== 'ESRCH') {
					throw new FoundryError(
						`Concurrent Foundry write lock is active on "${rootDir}" (owned by another operation).`,
						{ code: 'CATALOG', cause: openOutcome.error, context: { lock: lockPath } },
					)
				}
			} else {
				const preStat = preRaw.success ? attempt(() => statSync(lockPath)) : undefined
				if (!preStat?.success || Date.now() - preStat.value.mtimeMs <= 5000) {
					throw new FoundryError(
						`Concurrent Foundry write lock is active on "${rootDir}" (owned by another operation).`,
						{ code: 'CATALOG', cause: openOutcome.error, context: { lock: lockPath } },
					)
				}
			}
		}

		assertNoSymlinkPath(reclaimPath, rootDir)
		const reclaimPayload = JSON.stringify({ pid: process.pid, token })
		const guardAcquire = attempt(() => {
			const fd = openSync(reclaimPath, 'wx')
			try {
				writeAllSync(fd, reclaimPayload)
				fsyncSync(fd)
			} finally {
				closeSync(fd)
			}
		})
		if (!guardAcquire.success) {
			assertNoSymlinkPath(reclaimPath, rootDir)
			const recRaw = existsSync(reclaimPath)
				? attempt(() => readFileSync(reclaimPath, 'utf8'))
				: undefined
			const recParsed = recRaw?.success ? parseFoundryValue(recRaw.value, isRecord) : undefined
			const recPid =
				recParsed !== undefined && isSafeInteger(recParsed['pid']) && recParsed['pid'] > 0
					? recParsed['pid']
					: undefined
			if (recPid !== undefined) {
				const ping = attempt(() => process.kill(recPid, 0))
				const pingCode =
					!ping.success && isObject(ping.error) ? Reflect.get(ping.error, 'code') : undefined
				if (ping.success || pingCode !== 'ESRCH') {
					throw new FoundryError(
						`Concurrent Foundry write lock is active on "${rootDir}" (owned by another operation).`,
						{ code: 'CATALOG', cause: openOutcome.error, context: { lock: lockPath } },
					)
				}
			} else {
				const recStat = recRaw?.success ? attempt(() => statSync(reclaimPath)) : undefined
				if (!recStat?.success || Date.now() - recStat.value.mtimeMs <= 5000) {
					throw new FoundryError(
						`Concurrent Foundry write lock is active on "${rootDir}" (owned by another operation).`,
						{ code: 'CATALOG', cause: openOutcome.error, context: { lock: lockPath } },
					)
				}
			}
			const staleReclaimPath = `${reclaimPath}.stale-${token.slice(0, 8)}`
			const renamedReclaim = attempt(() => {
				renameSync(reclaimPath, staleReclaimPath)
			})
			if (!renamedReclaim.success) {
				const renameRecCode = isObject(renamedReclaim.error)
					? Reflect.get(renamedReclaim.error, 'code')
					: undefined
				if (renameRecCode !== 'ENOENT') {
					throw new FoundryError(
						`Concurrent Foundry write lock is active on "${rootDir}" (owned by another operation).`,
						{ code: 'CATALOG', cause: openOutcome.error, context: { lock: lockPath } },
					)
				}
			} else {
				const movedRecRaw = attempt(() => readFileSync(staleReclaimPath, 'utf8'))
				const movedRecParsed = movedRecRaw.success
					? parseFoundryValue(movedRecRaw.value, isRecord)
					: undefined
				const movedRecPid =
					movedRecParsed !== undefined &&
					isSafeInteger(movedRecParsed['pid']) &&
					movedRecParsed['pid'] > 0
						? movedRecParsed['pid']
						: undefined
				const movedRecPing =
					movedRecPid === undefined ? undefined : attempt(() => process.kill(movedRecPid, 0))
				const movedRecStat =
					movedRecPid === undefined && movedRecRaw.success
						? attempt(() => statSync(staleReclaimPath))
						: undefined
				const staleReclaimConfirmed =
					movedRecPing !== undefined
						? !movedRecPing.success &&
							isObject(movedRecPing.error) &&
							Reflect.get(movedRecPing.error, 'code') === 'ESRCH'
						: movedRecStat?.success === true && Date.now() - movedRecStat.value.mtimeMs > 5000
				if (staleReclaimConfirmed) {
					rmSync(staleReclaimPath, { force: true })
				} else {
					const linkedReclaim = attempt(() => {
						linkSync(staleReclaimPath, reclaimPath)
					})
					if (!linkedReclaim.success) {
						const linkRecCode = isObject(linkedReclaim.error)
							? Reflect.get(linkedReclaim.error, 'code')
							: undefined
						if (linkRecCode !== 'EEXIST' && !existsSync(reclaimPath)) {
							const restoredReclaim = attempt(() => {
								renameSync(staleReclaimPath, reclaimPath)
							})
							if (restoredReclaim.success) {
								throw new FoundryError(
									`Concurrent Foundry write lock is active on "${rootDir}" (owned by another operation).`,
									{ code: 'CATALOG', cause: openOutcome.error, context: { lock: lockPath } },
								)
							}
						}
					}
					rmSync(staleReclaimPath, { force: true })
					throw new FoundryError(
						`Concurrent Foundry write lock is active on "${rootDir}" (owned by another operation).`,
						{ code: 'CATALOG', cause: openOutcome.error, context: { lock: lockPath } },
					)
				}
			}
			const retryAcquire = attempt(() => {
				const fd = openSync(reclaimPath, 'wx')
				try {
					writeAllSync(fd, reclaimPayload)
					fsyncSync(fd)
				} finally {
					closeSync(fd)
				}
			})
			if (!retryAcquire.success) {
				throw new FoundryError(
					`Concurrent Foundry write lock is active on "${rootDir}" (owned by another operation).`,
					{ code: 'CATALOG', cause: openOutcome.error, context: { lock: lockPath } },
				)
			}
		}

		try {
			assertNoSymlinkPath(lockPath, rootDir)
			if (!existsSync(lockPath)) continue
			const stalePath = `${lockPath}.stale-${token.slice(0, 8)}`
			const renamed = attempt(() => {
				renameSync(lockPath, stalePath)
			})
			if (!renamed.success) {
				const renameCode = isObject(renamed.error) ? Reflect.get(renamed.error, 'code') : undefined
				if (renameCode === 'ENOENT') continue
				throw new FoundryError(
					`Concurrent Foundry write lock is active on "${rootDir}" (owned by another operation).`,
					{ code: 'CATALOG', cause: openOutcome.error, context: { lock: lockPath } },
				)
			}
			const movedRaw = attempt(() => readFileSync(stalePath, 'utf8'))
			const movedParsed = movedRaw.success ? parseFoundryValue(movedRaw.value, isRecord) : undefined
			const movedPid =
				movedParsed !== undefined && isSafeInteger(movedParsed['pid']) && movedParsed['pid'] > 0
					? movedParsed['pid']
					: undefined
			const movedPing =
				movedPid === undefined ? undefined : attempt(() => process.kill(movedPid, 0))
			const movedStat =
				movedPid === undefined && movedRaw.success ? attempt(() => statSync(stalePath)) : undefined
			const staleConfirmed =
				movedPing !== undefined
					? !movedPing.success &&
						isObject(movedPing.error) &&
						Reflect.get(movedPing.error, 'code') === 'ESRCH'
					: movedStat?.success === true && Date.now() - movedStat.value.mtimeMs > 5000
			if (staleConfirmed) {
				rmSync(stalePath, { force: true })
				continue
			}
			const linked = attempt(() => {
				linkSync(stalePath, lockPath)
			})
			if (!linked.success) {
				const linkCode = isObject(linked.error) ? Reflect.get(linked.error, 'code') : undefined
				if (linkCode !== 'EEXIST' && !existsSync(lockPath)) {
					const restored = attempt(() => {
						renameSync(stalePath, lockPath)
					})
					if (restored.success) {
						throw new FoundryError(
							`Concurrent Foundry write lock is active on "${rootDir}" (owned by another operation).`,
							{ code: 'CATALOG', cause: openOutcome.error, context: { lock: lockPath } },
						)
					}
				}
			}
			rmSync(stalePath, { force: true })
			throw new FoundryError(
				`Concurrent Foundry write lock is active on "${rootDir}" (owned by another operation).`,
				{ code: 'CATALOG', cause: openOutcome.error, context: { lock: lockPath } },
			)
		} finally {
			attempt(() => {
				assertNoSymlinkPath(reclaimPath, rootDir)
				if (!existsSync(reclaimPath)) return
				const parsed = parseFoundryValue(readFileSync(reclaimPath, 'utf8'), isRecord)
				if (parsed !== undefined && parsed['token'] === token) {
					rmSync(reclaimPath, { force: true })
				}
			})
		}
	}
	throw new FoundryError(
		`Concurrent Foundry write lock is active on "${rootDir}" (owned by another operation).`,
		{ code: 'CATALOG', context: { lock: lockPath } },
	)
}

/** Recovers or cleans up an interrupted lake zone swap journal left under `root`. */
export function recoverLakeZoneSwapJournal(root: string): boolean {
	if (!isString(root) || root.trim().length === 0 || /\p{Cc}/u.test(root)) {
		throw new FoundryError(
			'Foundry swap journal recovery requires a non-empty root directory without control characters.',
			{ code: 'ARGUMENT' },
		)
	}
	const rootDir = resolve(root)
	assertNoSymlinkPath(rootDir)
	const journalPath = resolve(rootDir, '.foundry-swap-journal.json')
	assertNoSymlinkPath(journalPath, rootDir)
	if (!existsSync(journalPath)) return false
	try {
		const parsed = parseFoundryValue(readFileSync(journalPath, 'utf8'), isRecord)
		if (
			parsed === undefined ||
			!isString(parsed['staging']) ||
			!isString(parsed['backup']) ||
			!isArray(parsed['shards']) ||
			!isArray(parsed['catalogs'])
		) {
			throw new FoundryError(`Malformed lake zone swap journal at "${journalPath}".`, {
				code: 'CATALOG',
			})
		}
		const stagingRel = parsed['staging'].split(pathSep).join('/')
		const backupRel = parsed['backup'].split(pathSep).join('/')
		if (
			parsed['staging'].trim() !== parsed['staging'] ||
			parsed['backup'].trim() !== parsed['backup'] ||
			isAbsolute(parsed['staging']) ||
			isAbsolute(parsed['backup'])
		) {
			throw new FoundryError(`Swap journal paths must stay relative to "${rootDir}".`, {
				code: 'CATALOG',
			})
		}
		const stagingDir = resolveContainedReleasePath(rootDir, stagingRel)
		resolveContainedReleasePath(rootDir, backupRel)
		const sovereignRaw = parsed['sovereign']
		if (
			isString(sovereignRaw) &&
			sovereignRaw.length > 0 &&
			(isAbsolute(sovereignRaw) || sovereignRaw.trim() !== sovereignRaw)
		) {
			throw new FoundryError(`Swap journal sovereign path must stay relative to "${rootDir}".`, {
				code: 'CATALOG',
			})
		}
		const sovereignDir =
			isString(sovereignRaw) && sovereignRaw.length > 0
				? resolveContainedReleasePath(rootDir, sovereignRaw.split(pathSep).join('/'))
				: undefined
		const shardPaths = parsed['shards'].map((shardItem) => {
			if (!isString(shardItem) || shardItem.trim() !== shardItem || isAbsolute(shardItem)) {
				throw new FoundryError(`Malformed shard entry in "${journalPath}".`, {
					code: 'CATALOG',
				})
			}
			return resolveContainedReleasePath(rootDir, shardItem.split(pathSep).join('/'))
		})
		const catalogEntries = parsed['catalogs'].map((catItem) => {
			if (
				!isRecord(catItem) ||
				!isString(catItem['live']) ||
				!isString(catItem['backup']) ||
				catItem['live'].trim() !== catItem['live'] ||
				catItem['backup'].trim() !== catItem['backup'] ||
				isAbsolute(catItem['live']) ||
				isAbsolute(catItem['backup'])
			) {
				throw new FoundryError(`Malformed catalog journal entry in "${journalPath}".`, {
					code: 'CATALOG',
				})
			}
			return {
				liveBase: resolveContainedReleasePath(rootDir, catItem['live'].split(pathSep).join('/')),
				backupBase: resolveContainedReleasePath(
					rootDir,
					catItem['backup'].split(pathSep).join('/'),
				),
				existed: catItem['existed'] === true,
			}
		})
		for (const shardPath of shardPaths) {
			assertNoSymlinkPath(shardPath, rootDir)
			if (existsSync(shardPath)) {
				unlinkSync(shardPath)
			}
		}
		if (sovereignDir !== undefined) {
			assertNoSymlinkPath(sovereignDir, rootDir)
			if (existsSync(sovereignDir)) {
				rmSync(sovereignDir, { recursive: true, force: true })
			}
		}
		for (const catEntry of catalogEntries) {
			for (const suffix of ['', '-wal', '-shm']) {
				const liveFile = `${catEntry.liveBase}${suffix}`
				const backupFile = `${catEntry.backupBase}${suffix}`
				assertNoSymlinkPath(backupFile, rootDir)
				assertNoSymlinkPath(liveFile, rootDir)
				if (existsSync(backupFile)) {
					mkdirSync(dirname(liveFile), { recursive: true })
					cpSync(backupFile, liveFile, { force: true, dereference: false })
				} else if (!catEntry.existed && existsSync(liveFile)) {
					rmSync(liveFile, { force: true })
				}
			}
		}
		rmSync(journalPath, { force: true })
		assertNoSymlinkPath(stagingDir, rootDir)
		if (existsSync(stagingDir)) {
			rmSync(stagingDir, { recursive: true, force: true })
		}
		return true
	} catch (error) {
		if (isFoundryError(error)) throw error
		throw new FoundryError(
			`Unable to recover interrupted lake zone swap journal "${journalPath}": ${error instanceof Error ? error.message : String(error)}`,
			{ code: 'CATALOG', cause: error },
		)
	}
}

/** Commits staged sovereign, adapter, and stress zone artifacts atomically using a durable recovery journal. */
export function commitLakeZoneSwap(plan: LakeZoneSwapPlan): void {
	const planPaths: unknown[] = [
		plan?.root,
		plan?.staging,
		plan?.backup,
		...(plan?.sovereign === undefined ? [] : [plan.sovereign.stage, plan.sovereign.live]),
		...(plan?.adapter === undefined
			? []
			: [
					plan.adapter.catalog.stage,
					plan.adapter.catalog.live,
					plan.adapter.shards.stage,
					plan.adapter.shards.live,
				]),
		...(plan?.stress === undefined
			? []
			: [
					plan.stress.catalog.stage,
					plan.stress.catalog.live,
					...(plan.stress.shards === undefined
						? []
						: [plan.stress.shards.stage, plan.stress.shards.live]),
				]),
	]
	if (
		!isRecord(plan) ||
		planPaths.some(
			(value) => !isString(value) || value.trim().length === 0 || /\p{Cc}/u.test(value),
		)
	) {
		throw new FoundryError(
			'Foundry zone swap commit requires non-empty paths without control characters.',
			{ code: 'ARGUMENT' },
		)
	}
	const rootDir = resolve(plan.root)
	assertNoSymlinkPath(rootDir)
	mkdirSync(rootDir, { recursive: true })
	const stagingRel = relative(rootDir, resolve(rootDir, plan.staging)).split(pathSep).join('/')
	const backupRel = relative(rootDir, resolve(rootDir, plan.backup)).split(pathSep).join('/')
	const containedStaging = resolveContainedReleasePath(rootDir, stagingRel)
	const containedBackup = resolveContainedReleasePath(rootDir, backupRel)
	const sovereignRel =
		plan.sovereign === undefined
			? undefined
			: {
					stage: relative(rootDir, resolve(rootDir, plan.sovereign.stage)).split(pathSep).join('/'),
					live: relative(rootDir, resolve(rootDir, plan.sovereign.live)).split(pathSep).join('/'),
				}
	const containedSovereign =
		sovereignRel === undefined
			? undefined
			: {
					stage: resolveContainedReleasePath(rootDir, sovereignRel.stage),
					live: resolveContainedReleasePath(rootDir, sovereignRel.live),
					liveRel: sovereignRel.live,
				}
	const journalPath = resolve(rootDir, '.foundry-swap-journal.json')
	const journalTmpPath = `${journalPath}.tmp-${randomUUID().slice(0, 8)}`
	const zoneSpecs = [
		...(plan.adapter === undefined ? [] : [{ prefix: 'adapter-lake.sqlite', ...plan.adapter }]),
		...(plan.stress === undefined ? [] : [{ prefix: 'stress-lake.sqlite', ...plan.stress }]),
	].map((spec) => {
		const catStageRel = relative(rootDir, resolve(rootDir, spec.catalog.stage))
			.split(pathSep)
			.join('/')
		const catLiveRel = relative(rootDir, resolve(rootDir, spec.catalog.live))
			.split(pathSep)
			.join('/')
		const shardsInfo =
			spec.shards === undefined
				? undefined
				: {
						stage: resolveContainedReleasePath(
							rootDir,
							relative(rootDir, resolve(rootDir, spec.shards.stage)).split(pathSep).join('/'),
						),
						live: resolveContainedReleasePath(
							rootDir,
							relative(rootDir, resolve(rootDir, spec.shards.live)).split(pathSep).join('/'),
						),
						liveRel: relative(rootDir, resolve(rootDir, spec.shards.live)).split(pathSep).join('/'),
						names: spec.shards.names,
					}
		return {
			prefix: spec.prefix,
			catalog: {
				stage: resolveContainedReleasePath(rootDir, catStageRel),
				live: resolveContainedReleasePath(rootDir, catLiveRel),
				liveRel: catLiveRel,
			},
			...(shardsInfo === undefined ? {} : { shards: shardsInfo }),
		}
	})
	const plannedShardTargets = zoneSpecs.flatMap((spec) =>
		spec.shards === undefined
			? []
			: spec.shards.names.map((name) => {
					const rel = `${spec.shards?.liveRel ?? ''}/${name}`
					resolveContainedReleasePath(rootDir, rel)
					return rel
				}),
	)
	const plannedCatalogs = zoneSpecs.map((spec) => {
		assertNoSymlinkPath(spec.catalog.live, rootDir)
		return {
			live: spec.catalog.liveRel,
			backup: `${backupRel}/${spec.prefix}`,
			existed: existsSync(spec.catalog.live),
		}
	})
	assertNoSymlinkPath(journalPath, rootDir)
	const journalPayload = JSON.stringify({
		staging: stagingRel,
		backup: backupRel,
		shards: plannedShardTargets,
		catalogs: plannedCatalogs,
		...(containedSovereign === undefined ? {} : { sovereign: containedSovereign.liveRel }),
	})
	const jFd = openSync(journalTmpPath, 'w')
	try {
		writeAllSync(jFd, journalPayload)
		fsyncSync(jFd)
	} finally {
		closeSync(jFd)
	}
	renameSync(journalTmpPath, journalPath)

	const swapSteps: ReadonlyArray<
		| { readonly operation: 'mkdir'; readonly path: string }
		| { readonly operation: 'shard'; readonly src: string; readonly dest: string }
		| { readonly operation: 'backup'; readonly live: string; readonly backup: string }
		| { readonly operation: 'created'; readonly live: string }
		| { readonly operation: 'promote'; readonly stage: string; readonly live: string }
		| { readonly operation: 'sovereign'; readonly stage: string; readonly live: string }
	> = [
		...zoneSpecs.flatMap((spec) => {
			const shardSteps =
				spec.shards !== undefined && spec.shards.names.length > 0
					? [
							{ operation: 'mkdir' as const, path: spec.shards.live },
							...spec.shards.names.map((name) => ({
								operation: 'shard' as const,
								src: resolve(spec.shards?.stage ?? '', name),
								dest: resolve(spec.shards?.live ?? '', name),
							})),
						]
					: []
			const prepSteps = [
				{ operation: 'mkdir' as const, path: dirname(spec.catalog.live) },
				{ operation: 'mkdir' as const, path: containedBackup },
			]
			const suffixStates = ['', '-wal', '-shm'].map((suffix) => {
				const liveFile = `${spec.catalog.live}${suffix}`
				const backupFile = resolve(containedBackup, `${spec.prefix}${suffix}`)
				assertNoSymlinkPath(liveFile, rootDir)
				assertNoSymlinkPath(backupFile, rootDir)
				return {
					liveFile,
					exists: existsSync(liveFile),
					backupFile,
					isMain: suffix === '',
				}
			})
			const existingBackupSteps = suffixStates
				.filter((state) => state.exists)
				.map((state) => ({
					operation: 'backup' as const,
					live: state.liveFile,
					backup: state.backupFile,
				}))
			const createdCatalogSteps = suffixStates
				.filter((state) => !state.exists && state.isMain)
				.map((state) => ({
					operation: 'created' as const,
					live: state.liveFile,
				}))
			return [
				...shardSteps,
				...prepSteps,
				...existingBackupSteps,
				...createdCatalogSteps,
				{
					operation: 'promote' as const,
					stage: spec.catalog.stage,
					live: spec.catalog.live,
				},
			]
		}),
		...(containedSovereign === undefined
			? []
			: [
					{
						operation: 'mkdir' as const,
						path: dirname(containedSovereign.live),
					},
					{
						operation: 'sovereign' as const,
						stage: containedSovereign.stage,
						live: containedSovereign.live,
					},
				]),
	]

	const executedSteps: Array<(typeof swapSteps)[number]> = []
	try {
		for (const step of swapSteps) {
			if (step.operation === 'mkdir') {
				mkdirSync(step.path, { recursive: true })
			} else if (step.operation === 'shard') {
				renameSync(step.src, step.dest)
			} else if (step.operation === 'backup') {
				renameSync(step.live, step.backup)
			} else if (step.operation === 'promote' || step.operation === 'sovereign') {
				renameSync(step.stage, step.live)
			}
			executedSteps.push(step)
		}
		rmSync(journalPath, { force: true })
	} catch (swapError) {
		const failures = [...executedSteps].reverse().flatMap((step) => {
			const outcome = attempt(() => {
				if (step.operation === 'shard') {
					if (existsSync(step.dest)) unlinkSync(step.dest)
				} else if (step.operation === 'backup') {
					if (existsSync(step.backup)) {
						mkdirSync(dirname(step.live), { recursive: true })
						renameSync(step.backup, step.live)
					}
				} else if (step.operation === 'created') {
					if (existsSync(step.live)) unlinkSync(step.live)
				} else if (step.operation === 'sovereign') {
					rmSync(step.live, { recursive: true, force: true })
				}
			})
			return outcome.success
				? []
				: [outcome.error instanceof Error ? outcome.error.message : String(outcome.error)]
		})
		if (failures.length > 0) {
			throw new FoundryError(
				`Zone swap rollback incomplete; backups preserved in "${containedStaging}": ${failures.join('; ')}`,
				{
					code: 'CATALOG',
					cause: swapError,
					context: { preserveTmpDir: true, backupDir: containedStaging },
				},
			)
		}
		rmSync(journalPath, { force: true })
		throw swapError
	}
}

/** Verifies that `targetPath` and its ancestor segments (up to `rootBoundary` or OS temp root) contain no symlinks or junctions. */
export function assertNoSymlinkPath(
	targetPath: string,
	rootBoundary?: string,
	checked?: Set<string>,
): void {
	if (!isString(targetPath) || targetPath.trim().length === 0 || /\p{Cc}/u.test(targetPath)) {
		throw new FoundryError(`Invalid filesystem path "${String(targetPath)}".`, {
			code: 'ARGUMENT',
		})
	}
	if (
		rootBoundary !== undefined &&
		(!isString(rootBoundary) || rootBoundary.trim().length === 0 || /\p{Cc}/u.test(rootBoundary))
	) {
		throw new FoundryError(`Invalid boundary path "${String(rootBoundary)}".`, {
			code: 'ARGUMENT',
		})
	}
	const resolvedTarget = resolve(targetPath)
	if (rootBoundary !== undefined) {
		assertNoSymlinkPath(rootBoundary, undefined, checked)
		const resolvedBase = resolve(rootBoundary)
		const relPath = relative(resolvedBase, resolvedTarget)
		if (relPath.startsWith('..') || isAbsolute(relPath)) {
			throw new FoundryError(`Path "${targetPath}" escapes boundary "${rootBoundary}".`, {
				code: 'PUBLISH',
				context: { path: targetPath, boundary: rootBoundary },
			})
		}
		const segments = relPath
			.replaceAll('\\', '/')
			.split('/')
			.filter((seg) => seg.length > 0 && seg !== '.')
		for (let idx = 0; idx < segments.length; idx += 1) {
			const prefixPath = resolve(resolvedBase, ...segments.slice(0, idx + 1))
			if (checked?.has(prefixPath)) continue
			const segStat = attempt(() => lstatSync(prefixPath))
			if (segStat.success) {
				if (segStat.value.isSymbolicLink()) {
					throw new FoundryError(`Refused symlinked path "${targetPath}".`, {
						code: 'PUBLISH',
						context: { path: targetPath },
					})
				}
				checked?.add(prefixPath)
			}
		}
		return
	}
	if (checked?.has(resolvedTarget)) return
	const tmpResolved = resolve(tmpdir())
	const tmpRealOutcome = attempt(() => realpathSync(tmpResolved))
	const tmpRoots = [tmpResolved, ...(tmpRealOutcome.success ? [tmpRealOutcome.value] : [])]
	const stopRoot =
		tmpRoots.find(
			(root) => resolvedTarget === root || resolvedTarget.startsWith(`${root}${pathSep}`),
		) ?? parsePath(resolvedTarget).root
	if (stopRoot === resolvedTarget) {
		const leafStat = attempt(() => lstatSync(resolvedTarget))
		if (leafStat.success) {
			if (leafStat.value.isSymbolicLink()) {
				throw new FoundryError(`Refused symlinked path "${targetPath}".`, {
					code: 'PUBLISH',
					context: { path: targetPath },
				})
			}
			checked?.add(resolvedTarget)
		}
		return
	}
	const segments = relative(stopRoot, resolvedTarget)
		.replaceAll('\\', '/')
		.split('/')
		.filter((seg) => seg.length > 0 && seg !== '.')
	for (let idx = 0; idx < segments.length; idx += 1) {
		const prefixPath = resolve(stopRoot, ...segments.slice(0, idx + 1))
		if (checked?.has(prefixPath)) continue
		const segStat = attempt(() => lstatSync(prefixPath))
		if (segStat.success) {
			if (segStat.value.isSymbolicLink()) {
				throw new FoundryError(`Refused symlinked path "${targetPath}".`, {
					code: 'PUBLISH',
					context: { path: targetPath },
				})
			}
			checked?.add(prefixPath)
		}
	}
}

/** Verifies that workspace `root` contains no symlinks, swap journals, or active write locks before `operation`. */
export function assertLakeWorkspaceStable(root: string, operation: 'publish' | 'export'): void {
	if (!isString(root) || root.trim().length === 0 || /\p{Cc}/u.test(root)) {
		throw new FoundryError(
			'Foundry workspace stability check requires a non-empty root directory without control characters.',
			{ code: 'ARGUMENT' },
		)
	}
	const rootDir = resolve(root)
	assertNoSymlinkPath(rootDir)
	const actionVerb = operation === 'publish' ? 'publishing' : 'exporting'
	const gateContext = operation === 'publish' ? { gate: 'digest' } : undefined
	const journalPath = resolve(rootDir, '.foundry-swap-journal.json')
	assertNoSymlinkPath(journalPath, rootDir)
	if (existsSync(journalPath)) {
		throw new FoundryError(
			`Interrupted lake zone swap journal present under "${rootDir}"; recover before ${actionVerb}.`,
			{ code: 'CATALOG', ...(gateContext === undefined ? {} : { context: gateContext }) },
		)
	}
	const lockPath = resolve(rootDir, '.foundry-write.lock')
	assertNoSymlinkPath(lockPath, rootDir)
	if (!existsSync(lockPath)) return
	const rawOutcome = attempt(() => readFileSync(lockPath, 'utf8'))
	const parsed = rawOutcome.success ? parseFoundryValue(rawOutcome.value, isRecord) : undefined
	const existingPid =
		parsed !== undefined && isSafeInteger(parsed['pid']) && parsed['pid'] > 0
			? parsed['pid']
			: undefined
	if (existingPid !== undefined) {
		const ping = attempt(() => process.kill(existingPid, 0))
		const errCode =
			!ping.success && isObject(ping.error) ? Reflect.get(ping.error, 'code') : undefined
		if (ping.success || errCode !== 'ESRCH') {
			throw new FoundryError(
				`Concurrent Foundry write lock is active on "${rootDir}"; finish writes before ${actionVerb}.`,
				{ code: 'CATALOG', ...(gateContext === undefined ? {} : { context: gateContext }) },
			)
		}
		return
	}
	const statOutcome = attempt(() => statSync(lockPath))
	if (!statOutcome.success || Date.now() - statOutcome.value.mtimeMs <= 5000) {
		throw new FoundryError(
			`Concurrent Foundry write lock is active on "${rootDir}"; finish writes before ${actionVerb}.`,
			{ code: 'CATALOG', ...(gateContext === undefined ? {} : { context: gateContext }) },
		)
	}
}

/** Pulls up to `limit` values sequentially from an active synchronous `Iterator` without closing it. */
export function takeIteratorBatch<T>(iterator: Iterator<T>, limit: number): readonly T[] {
	const batch: T[] = []
	while (batch.length < limit) {
		const step = iterator.next()
		if (step.done) break
		batch.push(step.value)
	}
	return batch
}

/** Pushes `chunk` into `queue` and drains complete `0x0a`-delimited line buffers, preserving U+2028 and U+2029. */
export function drainByteQueueLines(
	queue: TarByteQueueInterface,
	chunk: Buffer,
): readonly Buffer[] {
	const lines: Buffer[] = []
	queue.push(chunk)
	const state = { from: 0 }
	for (let step = 0; step < chunk.length; step += 1) {
		const newlineIdx = chunk.indexOf(0x0a, state.from)
		if (newlineIdx < 0) break
		const takeLength = queue.length - (chunk.length - newlineIdx)
		lines.push(queue.take(takeLength) ?? FOUNDRY_EMPTY_BUFFER)
		queue.skip(1)
		state.from = newlineIdx + 1
		if (state.from >= chunk.length) break
	}
	return lines
}

/** Verifies every table, view, trigger, index, and `CHECK`/DDL string in `db` matches canonical `buildZoneCatalogDDL(zone)`. */
export function verifyZoneCatalogSchema(
	db: SQLiteDatabaseInterface,
	zone: FoundryZone,
	expectedRows?: ReadonlyArray<{
		readonly type: string
		readonly name: string
		readonly tbl: string
		readonly sql: string
	}>,
): void {
	const refDB = expectedRows === undefined ? createSQLiteDatabase({ path: ':memory:' }) : undefined
	if (refDB !== undefined) {
		refDB.connect()
	}
	try {
		if (refDB !== undefined) {
			refDB.execute(buildZoneCatalogDDL(zone))
		}
		const referenceRows =
			refDB !== undefined
				? refDB
						.prepare(
							"SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type ASC, name ASC",
						)
						.all()
						.map((row) =>
							Object.freeze({
								type: readSQLiteString(row, 'type'),
								name: readSQLiteString(row, 'name'),
								tbl: readSQLiteString(row, 'tbl_name'),
								sql: readSQLiteString(row, 'sql'),
							}),
						)
				: (expectedRows ?? [])
		const actualRows = db
			.prepare(
				"SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type ASC, name ASC",
			)
			.all()
			.map((row) =>
				Object.freeze({
					type: readSQLiteString(row, 'type'),
					name: readSQLiteString(row, 'name'),
					tbl: readSQLiteString(row, 'tbl_name'),
					sql: readSQLiteString(row, 'sql'),
				}),
			)
		if (actualRows.length !== referenceRows.length) {
			throw new FoundryError(
				`Catalog schema object count mismatch for zone "${zone}": expected ${String(referenceRows.length)}, found ${String(actualRows.length)}.`,
				{ code: 'CATALOG', context: { zone, gate: 'provenance', reason: 'schema' } },
			)
		}
		for (let idx = 0; idx < referenceRows.length; idx += 1) {
			const expected = referenceRows[idx]
			const actual = actualRows[idx]
			if (
				expected === undefined ||
				actual === undefined ||
				actual.type !== expected.type ||
				actual.name !== expected.name ||
				actual.tbl !== expected.tbl ||
				actual.sql !== expected.sql
			) {
				throw new FoundryError(
					`Unexpected SQLite schema object or definition mismatch on "${actual?.name ?? expected?.name ?? 'unknown'}" inside "${zone}" catalog.`,
					{
						code: 'CATALOG',
						context: {
							zone,
							gate: 'provenance',
							reason: 'schema',
							object: actual?.name ?? expected?.name,
						},
					},
				)
			}
		}
	} finally {
		refDB?.close()
	}
}

/** Verifies operand grounding strictly against authoritative `source` and `question` versus external `notes` with 4-digit year scale exclusion. */
export function checkFoundryGround(input: FoundryGroundInput): FoundryGroundResult {
	if (
		!isRecord(input) ||
		!isString(input.source) ||
		(input.question !== undefined && !isString(input.question)) ||
		(input.notes !== undefined && (!isArray(input.notes) || !input.notes.every(isString))) ||
		!isArray(input.operands) ||
		!input.operands.every(isFiniteNumber) ||
		(input.scales !== undefined &&
			(!isArray(input.scales) ||
				input.scales.length === 0 ||
				!input.scales.every((scale) => isFiniteNumber(scale) && scale > 0))) ||
		(input.constants !== undefined &&
			(!isArray(input.constants) || !input.constants.every(isFiniteNumber))) ||
		(input.tolerance !== undefined &&
			(!isRecord(input.tolerance) ||
				(input.tolerance.relative !== undefined &&
					(!isFiniteNumber(input.tolerance.relative) || input.tolerance.relative < 0)) ||
				(input.tolerance.absolute !== undefined &&
					(!isFiniteNumber(input.tolerance.absolute) || input.tolerance.absolute < 0))))
	) {
		throw new FoundryError('checkFoundryGround requires valid source text and finite operands.', {
			code: 'ARGUMENT',
		})
	}

	const scales = input.scales ?? DEFAULT_GROUND_SCALES
	const constants = input.constants ?? DEFAULT_GROUND_CONSTANTS
	const relTol = input.tolerance?.relative ?? DEFAULT_GROUND_RELATIVE_TOLERANCE
	const absTol = input.tolerance?.absolute ?? DEFAULT_GROUND_ABSOLUTE_TOLERANCE

	const scannedBuckets: Array<ReadonlyArray<{ readonly value: number; readonly isYear: boolean }>> =
		[]
	for (const rawText of [input.source, input.question ?? '', input.notes?.join('\n') ?? '']) {
		if (rawText.trim().length === 0 && rawText.length <= 65_536) {
			scannedBuckets.push([])
			continue
		}
		const scanOutcome = attempt(() => scanNumbers(rawText, { signed: true }))
		if (!scanOutcome.success) {
			throw new FoundryError('Numeric scan exceeded supported input length.', {
				code: 'ARGUMENT',
				cause: scanOutcome.error,
			})
		}
		const parsedBucket: Array<{ readonly value: number; readonly isYear: boolean }> = []
		for (const entry of scanOutcome.value) {
			if (!isFiniteNumber(entry.value)) continue
			parsedBucket.push(
				Object.freeze({
					value: entry.value,
					isYear:
						entry.money !== true &&
						entry.percent !== true &&
						Number.isInteger(entry.value) &&
						entry.value >= 1900 &&
						entry.value <= 2099 &&
						/^(?:19|20)\d{2}$/u.test(entry.raw.trim()),
				}),
			)
		}
		scannedBuckets.push(parsedBucket)
	}
	const sourceNums = scannedBuckets[0] ?? []
	const questionNums = scannedBuckets[1] ?? []
	const noteNums = scannedBuckets[2] ?? []
	const allPromptNums = [...sourceNums, ...questionNums, ...noteNums]
	const bodyBuckets: ReadonlyArray<{
		readonly name: FoundryOperandOrigin
		readonly nums: ReadonlyArray<{ readonly value: number; readonly isYear: boolean }>
	}> = [
		{ name: 'source', nums: sourceNums },
		{ name: 'question', nums: questionNums },
	]

	const yearState = { flagged: false }
	const origins: readonly FoundryOperandOrigin[] = Object.freeze(
		input.operands.map((operand): FoundryOperandOrigin => {
			const absOperand = Math.abs(operand)
			const originState: { value: FoundryOperandOrigin } = { value: 'none' }
			for (const bucket of bodyBuckets) {
				const hit = bucket.nums.some((src) => {
					if (src.isYear) {
						return Math.abs(absOperand - Math.abs(src.value)) <= absTol
					}
					return scales.some((scale) => {
						const scaled = Math.abs(src.value) * scale
						return (
							Math.abs(absOperand - scaled) <=
							Math.max(absTol, relTol * Math.max(absOperand, scaled))
						)
					})
				})
				if (hit) {
					originState.value = bucket.name
					break
				}
			}
			if (
				originState.value === 'none' &&
				constants.some((constantVal) => {
					const absConst = Math.abs(constantVal)
					return (
						Math.abs(absOperand - absConst) <=
						Math.max(absTol, relTol * Math.max(absOperand, absConst))
					)
				})
			) {
				originState.value = 'constant'
			}
			if (
				originState.value === 'none' &&
				noteNums.some((src) => {
					if (src.isYear) {
						return Math.abs(absOperand - Math.abs(src.value)) <= absTol
					}
					return scales.some((scale) => {
						const scaled = Math.abs(src.value) * scale
						return (
							Math.abs(absOperand - scaled) <=
							Math.max(absTol, relTol * Math.max(absOperand, scaled))
						)
					})
				})
			) {
				originState.value = 'note'
			}
			if (originState.value === 'none' || originState.value === 'note') {
				const yearCandidates =
					originState.value === 'none' ? allPromptNums : [...sourceNums, ...questionNums]
				const matchesAtUnit = yearCandidates.some(
					(src) => src.isYear && Math.abs(absOperand - Math.abs(src.value)) <= absTol,
				)
				if (
					!matchesAtUnit &&
					yearCandidates.some(
						(src) =>
							src.isYear &&
							scales.some((scale) => {
								if (scale === 1) return false
								const scaled = Math.abs(src.value) * scale
								return (
									Math.abs(absOperand - scaled) <=
									Math.max(absTol, relTol * Math.max(absOperand, scaled))
								)
							}),
					)
				) {
					yearState.flagged = true
				}
			}
			return originState.value
		}),
	)

	const hasBodySource = origins.some((origin) => origin === 'source' || origin === 'question')
	const hasAnySource = hasBodySource || origins.some((origin) => origin === 'note')
	const grounded =
		origins.length > 0 &&
		hasBodySource &&
		origins.every((origin) => origin === 'source' || origin === 'question' || origin === 'constant')
	const inclusive =
		origins.length > 0 && hasAnySource && origins.every((origin) => origin !== 'none')
	const absorbed = origins.some((origin) => origin === 'note')

	return Object.freeze({
		grounded,
		inclusive,
		absorbed,
		year: yearState.flagged,
		origins,
	})
}

/** Audits a numeric question/table sample for grounding, duplicate column headers, single-year column mismatches, direction contradictions, and percent scaling. */
export function auditFoundryNumericSample(
	input: FoundryNumericAuditInput,
): FoundryNumericAuditResult {
	if (
		!isRecord(input) ||
		!isString(input.source) ||
		!isString(input.question) ||
		(input.notes !== undefined && (!isArray(input.notes) || !input.notes.every(isString))) ||
		(input.table !== undefined &&
			(!isArray(input.table) ||
				!input.table.every((row) => isArray(row) && row.every(isString)))) ||
		!isString(input.operation) ||
		!isArray(input.operands) ||
		!input.operands.every(isFiniteNumber) ||
		(input.prose !== undefined && !isString(input.prose))
	) {
		throw new FoundryError(
			'auditFoundryNumericSample requires valid source, question, operation, and finite operands.',
			{ code: 'ARGUMENT' },
		)
	}

	const ground = checkFoundryGround({
		source: input.source,
		question: input.question,
		...(input.notes === undefined ? {} : { notes: input.notes }),
		operands: input.operands,
	})

	const sourceLines = input.source.split(/\r?\n/gu)
	const parsedTableRows: Array<readonly string[]> = []
	if (input.table !== undefined) {
		for (const row of input.table) {
			const normalizedRow = row.map((cell) => normalizeFoundryText(cell, { format: 'text' }))
			if (normalizedRow.some((cell) => cell.trim().length > 0)) {
				parsedTableRows.push(normalizedRow)
			}
		}
	} else {
		const blockState = { started: false }
		for (const line of sourceLines) {
			if (!/(?<!\\)\|/u.test(line)) {
				if (blockState.started) break
				continue
			}
			blockState.started = true
			const trimmed = line.trim()
			if (/^\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)+\|?$/u.test(trimmed)) continue
			const stripped = trimmed.replace(/^\|/u, '').replace(/(?<!\\)\|$/u, '')
			const cells = stripped
				.split(/(?<!\\)\|/u)
				.map((cell) => normalizeFoundryText(cell.replaceAll('\\|', '|'), { format: 'text' }))
			if (cells.some((cell) => cell.length > 0)) {
				parsedTableRows.push(cells)
			}
		}
	}

	const rawHeaderCols = (parsedTableRows[0] ?? [])
		.map((cell) => cell.replace(/\s+/gu, ' ').trim().toLowerCase())
		.filter((cell) => /[\p{L}\p{N}]/u.test(cell))
	const header = new Set(rawHeaderCols).size < rawHeaderCols.length

	const opLower = input.operation.toLowerCase().trim()
	const isMinusOp = (opLower === 'minus' || opLower === 'subtract') && input.operands.length === 2
	const qYears = [...new Set(input.question.match(/(?<!\d)(?:19|20)\d{2}(?!\d)/gu) ?? [])]
	const headerYears =
		parsedTableRows.length > 0
			? [
					...new Set(
						(parsedTableRows[0] ?? []).join(' ').match(/(?<!\d)(?:19|20)\d{2}(?!\d)/gu) ?? [],
					),
				]
			: []
	const colValuesByYear = new Map<
		string,
		ReadonlyArray<{ readonly value: number; readonly isYear: boolean }>
	>()
	const colRowValuesByYear = new Map<
		string,
		ReadonlyArray<ReadonlyArray<{ readonly value: number; readonly isYear: boolean }>>
	>()
	const headerRow = parsedTableRows[0]
	if (headerRow !== undefined) {
		const yrSlot = Symbol.for('@orkestrel/foundry:yearPatternCache')
		const existingYrCache: unknown = Reflect.get(auditFoundryNumericSample, yrSlot)
		const yrCache = existingYrCache instanceof Map ? existingYrCache : new Map<string, RegExp>()
		if (!(existingYrCache instanceof Map)) {
			Reflect.set(auditFoundryNumericSample, yrSlot, yrCache)
		}
		for (const yr of [...new Set([...headerYears, ...qYears])]) {
			const cachedYr: unknown = yrCache.get(yr)
			const yrPattern =
				cachedYr instanceof RegExp ? cachedYr : new RegExp(`(?<!\\d)${yr}(?!\\d)`, 'u')
			if (!(cachedYr instanceof RegExp)) {
				if (yrCache.size >= 512) yrCache.clear()
				yrCache.set(yr, yrPattern)
			}
			const matchingColIndices: number[] = []
			for (let colIdx = 0; colIdx < headerRow.length; colIdx += 1) {
				const headerCell = headerRow[colIdx]
				if (headerCell !== undefined && yrPattern.test(headerCell)) {
					matchingColIndices.push(colIdx)
				}
			}
			if (matchingColIndices.length === 0) {
				colValuesByYear.set(yr, [])
				colRowValuesByYear.set(yr, [])
				continue
			}
			const vals: Array<{ readonly value: number; readonly isYear: boolean }> = []
			const rowsForCol: Array<ReadonlyArray<{ readonly value: number; readonly isYear: boolean }>> =
				[]
			for (const row of parsedTableRows.slice(1)) {
				const rowParsed: Array<{ readonly value: number; readonly isYear: boolean }> = []
				for (const colIdx of matchingColIndices) {
					const cell = row[colIdx]
					if (cell === undefined || (cell.trim().length === 0 && cell.length <= 65_536)) {
						continue
					}
					const cellOutcome = attempt(() => scanNumbers(cell, { signed: true }))
					if (!cellOutcome.success) {
						throw new FoundryError('Numeric scan exceeded supported input length.', {
							code: 'ARGUMENT',
							cause: cellOutcome.error,
						})
					}
					for (const entry of cellOutcome.value) {
						if (!isFiniteNumber(entry.value)) continue
						const parsedEntry = Object.freeze({
							value: entry.value,
							isYear:
								entry.money !== true &&
								entry.percent !== true &&
								Number.isInteger(entry.value) &&
								entry.value >= 1900 &&
								entry.value <= 2099 &&
								/^(?:19|20)\d{2}$/u.test(entry.raw.trim()),
						})
						rowParsed.push(parsedEntry)
						vals.push(parsedEntry)
					}
				}
				rowsForCol.push(rowParsed)
			}
			colValuesByYear.set(yr, vals)
			colRowValuesByYear.set(yr, rowsForCol)
		}
	}

	const proseText =
		input.prose !== undefined
			? input.prose
			: sourceLines.filter((line) => !/(?<!\\)\|/u.test(line)).join('\n')
	const proseNums: Array<{ readonly value: number; readonly isYear: boolean }> = []
	if (proseText.trim().length > 0 || proseText.length > 65_536) {
		const proseOutcome = attempt(() => scanNumbers(proseText, { signed: true }))
		if (!proseOutcome.success) {
			throw new FoundryError('Numeric scan exceeded supported input length.', {
				code: 'ARGUMENT',
				cause: proseOutcome.error,
			})
		}
		for (const entry of proseOutcome.value) {
			if (!isFiniteNumber(entry.value)) continue
			proseNums.push(
				Object.freeze({
					value: entry.value,
					isYear:
						entry.money !== true &&
						entry.percent !== true &&
						Number.isInteger(entry.value) &&
						entry.value >= 1900 &&
						entry.value <= 2099 &&
						/^(?:19|20)\d{2}$/u.test(entry.raw.trim()),
				}),
			)
		}
	}

	const auditState: { yearDefect: boolean; direction: boolean; percent: FoundryPercentScale } = {
		yearDefect: false,
		direction: false,
		percent: 'none',
	}

	const op0 = input.operands[0]
	const op1 = input.operands[1]
	if (isMinusOp && headerYears.length >= 2 && op0 !== undefined && op1 !== undefined) {
		if (qYears.length === 1) {
			const onlyYear = qYears[0]
			if (onlyYear !== undefined) {
				const op0InProse = proseNums.some((src) => {
					if (src.isYear) {
						return (
							Math.abs(Math.abs(op0) - Math.abs(src.value)) <= DEFAULT_GROUND_ABSOLUTE_TOLERANCE
						)
					}
					return DEFAULT_GROUND_SCALES.some((scale) => {
						const scaled = Math.abs(src.value) * scale
						return (
							Math.abs(Math.abs(op0) - scaled) <=
							Math.max(
								DEFAULT_GROUND_ABSOLUTE_TOLERANCE,
								DEFAULT_GROUND_RELATIVE_TOLERANCE * Math.max(Math.abs(op0), scaled),
							)
						)
					})
				})
				const op1InProse = proseNums.some((src) => {
					if (src.isYear) {
						return (
							Math.abs(Math.abs(op1) - Math.abs(src.value)) <= DEFAULT_GROUND_ABSOLUTE_TOLERANCE
						)
					}
					return DEFAULT_GROUND_SCALES.some((scale) => {
						const scaled = Math.abs(src.value) * scale
						return (
							Math.abs(Math.abs(op1) - scaled) <=
							Math.max(
								DEFAULT_GROUND_ABSOLUTE_TOLERANCE,
								DEFAULT_GROUND_RELATIVE_TOLERANCE * Math.max(Math.abs(op1), scaled),
							)
						)
					})
				})
				const askedVals = colValuesByYear.get(onlyYear) ?? []
				const op0InAsked = askedVals.some((src) => {
					if (src.isYear) {
						return (
							Math.abs(Math.abs(op0) - Math.abs(src.value)) <= DEFAULT_GROUND_ABSOLUTE_TOLERANCE
						)
					}
					return DEFAULT_GROUND_SCALES.some((scale) => {
						const scaled = Math.abs(src.value) * scale
						return (
							Math.abs(Math.abs(op0) - scaled) <=
							Math.max(
								DEFAULT_GROUND_ABSOLUTE_TOLERANCE,
								DEFAULT_GROUND_RELATIVE_TOLERANCE * Math.max(Math.abs(op0), scaled),
							)
						)
					})
				})
				const op1InAsked = askedVals.some((src) => {
					if (src.isYear) {
						return (
							Math.abs(Math.abs(op1) - Math.abs(src.value)) <= DEFAULT_GROUND_ABSOLUTE_TOLERANCE
						)
					}
					return DEFAULT_GROUND_SCALES.some((scale) => {
						const scaled = Math.abs(src.value) * scale
						return (
							Math.abs(Math.abs(op1) - scaled) <=
							Math.max(
								DEFAULT_GROUND_ABSOLUTE_TOLERANCE,
								DEFAULT_GROUND_RELATIVE_TOLERANCE * Math.max(Math.abs(op1), scaled),
							)
						)
					})
				})
				const asksChangeVerb =
					/\b(?:increase|increased|decrease|decreased|change|changed|growth|grow|grew|decline|declined|drop|dropped|gain|gained|rise|rose|risen|fall|fell|fallen|difference|delta|higher|lower|reduction|yoy|year[- ]over[- ]year)\b/iu.test(
						input.question,
					)
				const askedRows = colRowValuesByYear.get(onlyYear) ?? []
				const isValidSameRowYoY =
					asksChangeVerb &&
					headerYears
						.filter((yr) => Number(yr) < Number(onlyYear))
						.some((earlierYr) => {
							const earlierRows = colRowValuesByYear.get(earlierYr) ?? []
							return askedRows.some((askedCells, rowIdx) => {
								const earlierCells = earlierRows[rowIdx] ?? []
								const op0AtAsked = askedCells.some((src) =>
									src.isYear
										? Math.abs(Math.abs(op0) - Math.abs(src.value)) <=
											DEFAULT_GROUND_ABSOLUTE_TOLERANCE
										: DEFAULT_GROUND_SCALES.some((scale) => {
												const scaled = Math.abs(src.value) * scale
												return (
													Math.abs(Math.abs(op0) - scaled) <=
													Math.max(
														DEFAULT_GROUND_ABSOLUTE_TOLERANCE,
														DEFAULT_GROUND_RELATIVE_TOLERANCE * Math.max(Math.abs(op0), scaled),
													)
												)
											}),
								)
								const op1AtEarlier = earlierCells.some((src) =>
									src.isYear
										? Math.abs(Math.abs(op1) - Math.abs(src.value)) <=
											DEFAULT_GROUND_ABSOLUTE_TOLERANCE
										: DEFAULT_GROUND_SCALES.some((scale) => {
												const scaled = Math.abs(src.value) * scale
												return (
													Math.abs(Math.abs(op1) - scaled) <=
													Math.max(
														DEFAULT_GROUND_ABSOLUTE_TOLERANCE,
														DEFAULT_GROUND_RELATIVE_TOLERANCE * Math.max(Math.abs(op1), scaled),
													)
												)
											}),
								)
								if (op0AtAsked && op1AtEarlier) return true
								const op1AtAsked = askedCells.some((src) =>
									src.isYear
										? Math.abs(Math.abs(op1) - Math.abs(src.value)) <=
											DEFAULT_GROUND_ABSOLUTE_TOLERANCE
										: DEFAULT_GROUND_SCALES.some((scale) => {
												const scaled = Math.abs(src.value) * scale
												return (
													Math.abs(Math.abs(op1) - scaled) <=
													Math.max(
														DEFAULT_GROUND_ABSOLUTE_TOLERANCE,
														DEFAULT_GROUND_RELATIVE_TOLERANCE * Math.max(Math.abs(op1), scaled),
													)
												)
											}),
								)
								const op0AtEarlier = earlierCells.some((src) =>
									src.isYear
										? Math.abs(Math.abs(op0) - Math.abs(src.value)) <=
											DEFAULT_GROUND_ABSOLUTE_TOLERANCE
										: DEFAULT_GROUND_SCALES.some((scale) => {
												const scaled = Math.abs(src.value) * scale
												return (
													Math.abs(Math.abs(op0) - scaled) <=
													Math.max(
														DEFAULT_GROUND_ABSOLUTE_TOLERANCE,
														DEFAULT_GROUND_RELATIVE_TOLERANCE * Math.max(Math.abs(op0), scaled),
													)
												)
											}),
								)
								return op1AtAsked && op0AtEarlier
							})
						})
				const otherYears = [...new Set([...headerYears, ...qYears])].filter((yr) => yr !== onlyYear)
				const op0WrongYear =
					!op0InAsked &&
					!op0InProse &&
					otherYears.some((yr) => {
						const otherVals = colValuesByYear.get(yr) ?? []
						return otherVals.some((src) => {
							if (src.isYear) {
								return (
									Math.abs(Math.abs(op0) - Math.abs(src.value)) <= DEFAULT_GROUND_ABSOLUTE_TOLERANCE
								)
							}
							return DEFAULT_GROUND_SCALES.some((scale) => {
								const scaled = Math.abs(src.value) * scale
								return (
									Math.abs(Math.abs(op0) - scaled) <=
									Math.max(
										DEFAULT_GROUND_ABSOLUTE_TOLERANCE,
										DEFAULT_GROUND_RELATIVE_TOLERANCE * Math.max(Math.abs(op0), scaled),
									)
								)
							})
						})
					})
				const op1WrongYear =
					!op1InAsked &&
					!op1InProse &&
					otherYears.some((yr) => {
						const otherVals = colValuesByYear.get(yr) ?? []
						return otherVals.some((src) => {
							if (src.isYear) {
								return (
									Math.abs(Math.abs(op1) - Math.abs(src.value)) <= DEFAULT_GROUND_ABSOLUTE_TOLERANCE
								)
							}
							return DEFAULT_GROUND_SCALES.some((scale) => {
								const scaled = Math.abs(src.value) * scale
								return (
									Math.abs(Math.abs(op1) - scaled) <=
									Math.max(
										DEFAULT_GROUND_ABSOLUTE_TOLERANCE,
										DEFAULT_GROUND_RELATIVE_TOLERANCE * Math.max(Math.abs(op1), scaled),
									)
								)
							})
						})
					})
				auditState.yearDefect = !isValidSameRowYoY && (op0WrongYear || op1WrongYear)
			}
		}

		const y0Years = headerYears.filter((yr) => {
			const yrVals = colValuesByYear.get(yr) ?? []
			return yrVals.some((src) => {
				if (src.isYear) {
					return Math.abs(Math.abs(op0) - Math.abs(src.value)) <= DEFAULT_GROUND_ABSOLUTE_TOLERANCE
				}
				return DEFAULT_GROUND_SCALES.some((scale) => {
					const scaled = Math.abs(src.value) * scale
					return (
						Math.abs(Math.abs(op0) - scaled) <=
						Math.max(
							DEFAULT_GROUND_ABSOLUTE_TOLERANCE,
							DEFAULT_GROUND_RELATIVE_TOLERANCE * Math.max(Math.abs(op0), scaled),
						)
					)
				})
			})
		})
		const y1Years = headerYears.filter((yr) => {
			const yrVals = colValuesByYear.get(yr) ?? []
			return yrVals.some((src) => {
				if (src.isYear) {
					return Math.abs(Math.abs(op1) - Math.abs(src.value)) <= DEFAULT_GROUND_ABSOLUTE_TOLERANCE
				}
				return DEFAULT_GROUND_SCALES.some((scale) => {
					const scaled = Math.abs(src.value) * scale
					return (
						Math.abs(Math.abs(op1) - scaled) <=
						Math.max(
							DEFAULT_GROUND_ABSOLUTE_TOLERANCE,
							DEFAULT_GROUND_RELATIVE_TOLERANCE * Math.max(Math.abs(op1), scaled),
						)
					)
				})
			})
		})
		if (y0Years.length === 1 && y1Years.length === 1 && y0Years[0] !== y1Years[0]) {
			const vEarlier = Number(y0Years[0]) < Number(y1Years[0]) ? op0 : op1
			const vLater = Number(y0Years[0]) > Number(y1Years[0]) ? op0 : op1
			const qLower = input.question.toLowerCase()
			const asksInc = /\b(?:increase|increased|growth|grew|gain|rise|higher)\b/u.test(qLower)
			const asksDec =
				/\b(?:decrease|decreased|decline|declined|drop|dropped|lower|reduction)\b/u.test(qLower)
			auditState.direction = (asksInc && vLater < vEarlier) || (asksDec && vLater > vEarlier)
		}
	}

	const bodyText = `${input.source}\n${input.question}`
	if (bodyText.includes('%')) {
		const bodyOutcome = attempt(() => scanNumbers(bodyText, { signed: true }))
		if (!bodyOutcome.success) {
			throw new FoundryError('Numeric scan exceeded supported input length.', {
				code: 'ARGUMENT',
				cause: bodyOutcome.error,
			})
		}
		const bodyNums =
			bodyText.trim().length === 0
				? []
				: bodyOutcome.value.map((entry) => entry.value).filter(isFiniteNumber)
		const percentNums = [...bodyText.matchAll(/(?:^|[^0-9.,])([-+]?\d[\d,]*(?:\.\d+)?)\s*%/gu)]
			.map((match) => Number((match[1] ?? '').replace(/,/gu, '')))
			.filter(isFiniteNumber)
		const hasDecimal = input.operands.some((val) => {
			const absVal = Math.abs(val)
			if (absVal <= 0 || absVal >= 1.5) return false
			const directMatch = bodyNums.some((src) => {
				const absSrc = Math.abs(src)
				return (
					Math.abs(absVal - absSrc) <=
					Math.max(
						DEFAULT_GROUND_ABSOLUTE_TOLERANCE,
						DEFAULT_GROUND_RELATIVE_TOLERANCE * Math.max(absVal, absSrc),
					)
				)
			})
			if (directMatch) return false
			return percentNums.some((pct) => {
				const absPct = Math.abs(pct)
				const scaledVal = absVal * 100
				return (
					Math.abs(scaledVal - absPct) <=
					Math.max(
						DEFAULT_GROUND_ABSOLUTE_TOLERANCE,
						DEFAULT_GROUND_RELATIVE_TOLERANCE * Math.max(scaledVal, absPct),
					)
				)
			})
		})
		const hasRaw =
			input.operands.length > 0 &&
			input.operands.some((val) => {
				const absVal = Math.abs(val)
				return percentNums.some((pct) => {
					const absPct = Math.abs(pct)
					return (
						Math.abs(absVal - absPct) <=
						Math.max(
							DEFAULT_GROUND_ABSOLUTE_TOLERANCE,
							DEFAULT_GROUND_RELATIVE_TOLERANCE * Math.max(absVal, absPct),
						)
					)
				})
			})
		if (hasDecimal && hasRaw) {
			auditState.percent = 'mixed'
		} else if (hasDecimal) {
			auditState.percent = 'decimal'
		} else if (hasRaw) {
			auditState.percent = 'raw'
		}
	}

	const defects: FoundryNumericDefect[] = []
	if (!ground.grounded) defects.push('ungrounded')
	if (ground.absorbed) defects.push('absorbed')
	if (header) defects.push('header')
	if (auditState.yearDefect) defects.push('year')
	if (auditState.direction) defects.push('direction')
	const frozenDefects: readonly FoundryNumericDefect[] = Object.freeze(defects)

	return Object.freeze({
		clean: frozenDefects.length === 0,
		defects: frozenDefects,
		ground,
		percent: auditState.percent,
	})
}

/**
 * Reads the user plus system processor milliseconds the calling thread has consumed since it started.
 *
 * @example
 * ```ts
 * const before = readProcessorTime()
 * readProcessorTime() - before // the milliseconds consumed between the two reads
 * ```
 */
export function readProcessorTime(): number {
	const usage = process.threadCpuUsage()
	return (usage.user + usage.system) / 1000
}

/**
 * Measures one raw input payload in bytes, counting the UTF-8 bytes of a string.
 *
 * @example
 * ```ts
 * measurePayloadBytes('café') // 5
 * measurePayloadBytes(undefined) // 0
 * ```
 */
export function measurePayloadBytes(payload: unknown): number {
	if (isString(payload)) return Buffer.byteLength(payload, 'utf8')
	return payload instanceof Uint8Array ? payload.byteLength : 0
}

/**
 * Computes cache hits and misses from a log of lookups, where `true` marks an answered lookup.
 *
 * @example
 * ```ts
 * computeCacheCounts([true, false, true]) // { hits: 2, misses: 1 }
 * ```
 */
export function computeCacheCounts(
	lookups: readonly boolean[],
): NonNullable<FoundryReading['cache']> {
	const hits = lookups.filter(Boolean).length
	return Object.freeze({ hits, misses: lookups.length - hits })
}

/**
 * Computes the default worker-thread count for a host with the given processor count.
 *
 * @remarks
 * Returns the entry of `PIPELINE_WORKER_DEFAULTS` for 1 through 4 processors and
 * `PIPELINE_WORKER_DEFAULT_LIMIT` for every larger count. A value that is not a safe integer of at
 * least 1 counts as 1 processor.
 *
 * @param parallelism - Processor count available to the process, as `availableParallelism()` from `node:os` reports it
 * @returns The default worker count, which `isPipelineWorkerCount` accepts
 *
 * @example
 * ```ts
 * computePipelineWorkers(64) // 8
 * ```
 */
export function computePipelineWorkers(parallelism: number): number {
	const index = isSafeInteger(parallelism) && parallelism >= 1 ? parallelism - 1 : 0
	return PIPELINE_WORKER_DEFAULTS[index] ?? PIPELINE_WORKER_DEFAULT_LIMIT
}

/** Resolves the worker server entrypoint module file URL from built dist artifacts or live bundle. */
export function resolveWorkerServerModuleURL(callerMetaURL: string): string {
	const currentFile = fileURLToPath(callerMetaURL)
	if (currentFile.endsWith('.js')) {
		return pathToFileURL(currentFile).href
	}
	if (currentFile.endsWith('.cjs')) {
		const esmSibling = `${currentFile.slice(0, -4)}.js`
		return pathToFileURL(existsSync(esmSibling) ? esmSibling : currentFile).href
	}
	const builtServer = resolve(dirname(currentFile), '../../../dist/src/server/index.js')
	if (!existsSync(builtServer)) {
		throw new FoundryError(
			`LakeWorkerPool requires built server bundle at "${builtServer}"; run build before multi-worker ingestion.`,
			{ code: 'ARCHIVE' },
		)
	}
	return pathToFileURL(builtServer).href
}

/** Strips leading `<|bos|>` and trailing `<|eos|>` / `<|im_end|>` control wrappers when auditing raw SFT rows. */
export function stripAuditControlTags(text: string): string {
	const withoutBos = text.startsWith('<|bos|>') ? text.slice(7) : text
	if (withoutBos.endsWith('<|eos|>')) return withoutBos.slice(0, -7)
	if (withoutBos.endsWith('<|im_end|>')) return withoutBos.slice(0, -10)
	return withoutBos
}

/** Matches bounded closed-domain protocol boilerplate lines that carry zero proprietary corpus text. */
export function matchesSealBoilerplateLine(line: string): boolean {
	const trimmed = line.trim()
	if (trimmed.length === 0) return false
	if (
		/^(?:(?:Output|Compute|Extract|Solve|Return|Answer)\s+)?JSON:\s*$/iu.test(trimmed) ||
		/^Record:\s*$/iu.test(trimmed) ||
		/^Verdict:\s+(?:met|unmet|abstain)$/iu.test(trimmed)
	) {
		return true
	}
	if (
		/^Check:\s+(?:none|[a-zA-Z0-9_.-]{1,40}\s+\S{1,32}\s+\S{1,32}\s+(?:same|differ))$/u.test(
			trimmed,
		)
	) {
		return true
	}
	if (/^Schema:\s*\{.+\}\s*$/u.test(trimmed)) {
		const openIdx = trimmed.indexOf('{')
		const closeIdx = trimmed.lastIndexOf('}')
		if (openIdx >= 0 && closeIdx > openIdx) {
			const entries = trimmed.slice(openIdx + 1, closeIdx).split(',')
			const entryPattern =
				/^"[a-zA-Z0-9_-]{1,32}"\s*:\s*(?:boolean|number|string|null|"[a-zA-Z0-9_-]{1,24}")(?:\s*\|\s*(?:boolean|number|string|null|"[a-zA-Z0-9_-]{1,24}"))*$/u
			if (
				entries.length >= 1 &&
				entries.length <= 24 &&
				entries.every((entry) => entryPattern.test(entry.trim()))
			) {
				return true
			}
		}
	}
	if (/^Fields:\s+/iu.test(trimmed) && trimmed.endsWith(')')) {
		const body = trimmed.replace(/^Fields:\s+/iu, '')
		const rawParts = body.split(/\)\s*,\s*/u)
		if (rawParts.length >= 1 && rawParts.length <= 16) {
			const fieldPattern =
				/^[a-z][a-z0-9_]{0,24}=[A-Za-z0-9/-]{1,20}(?: [A-Za-z0-9/-]{1,20}){0,3} \((?:[A-Za-z0-9%$./_-]{1,24}(?: [A-Za-z0-9%$./_-]{1,24}){0,2}|[a-z0-9_-]{1,20}(?:\|[a-z0-9_-]{1,20}){1,7}|true if present\/confirmed,\s*false if absent\/negated)\)$/u
			const allMatch = rawParts.every((part, idx) => {
				const normalized = idx < rawParts.length - 1 ? `${part.trim()})` : part.trim()
				return fieldPattern.test(normalized)
			})
			if (allMatch) return true
		}
	}
	if (trimmed.startsWith('{') && trimmed.endsWith('}') && trimmed.length <= 512) {
		const parsed = parseFoundryValue(trimmed, isRecord)
		if (parsed !== undefined && parsed['abstain'] === true) {
			const entries = Object.entries(parsed)
			if (
				entries.length >= 1 &&
				entries.length <= 24 &&
				entries.every(([key, value]) => {
					if (key === 'abstain') return true
					if (!/^[a-z][a-z0-9_-]{0,31}$/u.test(key)) return false
					if (value === null) return true
					return (
						key === 'reason' &&
						isString(value) &&
						Object.hasOwn(SEAL_BOILERPLATE_ABSTAIN_REASON_MAP, value.toLowerCase())
					)
				})
			) {
				return true
			}
		}
	}
	return false
}

/** Strips control tags, bounded closed-domain protocol boilerplate lines, and constant abstain properties before seal scanning. */
export function stripSealBoilerplate(text: string): string {
	if (
		!SEAL_BOILERPLATE_HINT_PATTERN.test(text) &&
		!text.includes('\r') &&
		!/(?:^|\n)[^\S\r\n]*(?:\n|$)/u.test(text)
	) {
		return text
	}
	const kept: string[] = []
	for (const rawLine of text.split(/\r?\n/u)) {
		const line = stripAuditControlTags(rawLine)
		const trimmed = line.trim()
		if (trimmed.length === 0) continue
		if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
			const parsed = parseFoundryValue(trimmed, isRecord)
			if (parsed !== undefined && parsed['abstain'] === true) {
				const entries = Object.entries(parsed)
				if (
					trimmed.length <= 512 &&
					entries.length >= 1 &&
					entries.length <= 24 &&
					entries.every(([key, value]) => {
						if (key === 'abstain') return true
						if (!/^[a-z][a-z0-9_-]{0,31}$/u.test(key)) return false
						if (value === null) return true
						return (
							key === 'reason' &&
							isString(value) &&
							Object.hasOwn(SEAL_BOILERPLATE_ABSTAIN_REASON_MAP, value.toLowerCase())
						)
					})
				) {
					continue
				}
				if (
					isString(parsed['reason']) &&
					Object.hasOwn(SEAL_BOILERPLATE_ABSTAIN_REASON_MAP, parsed['reason'].toLowerCase())
				) {
					const remaining = entries.filter(([key]) => key !== 'abstain' && key !== 'reason')
					if (remaining.length > 0) {
						kept.push(JSON.stringify(Object.fromEntries(remaining)))
					}
					continue
				}
			}
			kept.push(line)
			continue
		}
		if (matchesSealBoilerplateLine(trimmed)) continue
		kept.push(line)
	}
	return kept.join('\n')
}

/**
 * Audits a JSONL or NDJSON training feed against active local seals, content-bound provenance,
 * mandatory row seals, hygiene profiles, and context-safe PII rules without reading sealed plaintext.
 */
export async function auditFoundryFeed(
	input: FoundryFeedAuditInput,
): Promise<FoundryFeedAuditResult> {
	if (
		!isRecord(input) ||
		!isString(input.feed) ||
		input.feed.trim().length === 0 ||
		/\p{Cc}/u.test(input.feed)
	) {
		throw new FoundryError('Foundry feed audit requires a non-empty feed file path.', {
			code: 'ARGUMENT',
		})
	}
	if (!isSealGuardInterface(input.seal)) {
		throw new FoundryError('Foundry feed audit requires a valid SealGuardInterface.', {
			code: 'SEAL',
		})
	}
	if (input.profile !== undefined && !isFoundryHygieneProfile(input.profile)) {
		throw new FoundryError(`Invalid feed audit hygiene profile "${String(input.profile)}".`, {
			code: 'ARGUMENT',
		})
	}
	if (input.limit !== undefined && (!isSafeInteger(input.limit) || input.limit < 1)) {
		throw new FoundryError('Foundry feed audit limit must be a positive safe integer.', {
			code: 'ARGUMENT',
		})
	}

	const feedPath = resolve(input.feed)
	assertNoSymlinkPath(feedPath)
	input.seal.guard(feedPath)
	if (!existsSync(feedPath) || !lstatSync(feedPath).isFile()) {
		throw new FoundryError(`Missing Foundry feed file "${feedPath}".`, {
			code: 'ARGUMENT',
		})
	}

	const beforeLedgers = input.seal.ledgers(input.ledgers)
	const snap = input.seal.snapshot()
	const profile: FoundryHygieneProfile = input.profile ?? 'default'
	const stripped = input.stripped === true
	const partial = input.limit !== undefined

	const sealReasons: Record<string, number> = {}
	const hygieneCodes: Record<string, number> = {}
	const rawHygieneCodes: Record<string, number> = {}
	const samples: FoundryFeedAuditFailure[] = []
	const rows = { total: 0, malformed: 0, missing: 0 }
	const provenance = { valid: 0, missing: 0, invalid: 0, unbound: 0 }
	const sealStats = {
		present: 0,
		missing: 0,
		mismatch: 0,
		hits: 0,
		prompt: 0,
		completion: 0,
		combined: 0,
	}
	const hygieneStats = { hits: 0, foreign: 0, rawHits: 0, rawForeign: 0 }
	const piiStats = { rows: 0, replacements: 0 }
	const cursor = { lineNumber: 0 }
	const piiOptions: PIIScrubOptions =
		profile === 'tabular' ? { tables: true, modality: 'tabular' } : { tables: true }

	const stream = createReadStream(feedPath)
	const iterator = stream[Symbol.asyncIterator]()
	const decoder = new TextDecoder('utf-8', { fatal: true })
	const pendingBytes = new TarByteQueue()
	const streamState = { stop: false, eof: false }
	try {
		while (!streamState.eof && !streamState.stop) {
			const step = await iterator.next()
			const lineBuffers: readonly Buffer[] = step.done
				? pendingBytes.length > 0
					? [pendingBytes.take(pendingBytes.length) ?? FOUNDRY_EMPTY_BUFFER]
					: []
				: drainByteQueueLines(
						pendingBytes,
						Buffer.isBuffer(step.value)
							? step.value
							: Buffer.from(step.value instanceof Uint8Array ? step.value : String(step.value)),
					)
			if (step.done) {
				streamState.eof = true
			}
			for (const lineBuf of lineBuffers) {
				cursor.lineNumber += 1
				const decodedOutcome = attempt(() => decoder.decode(lineBuf))
				if (!decodedOutcome.success) {
					if (input.limit !== undefined && rows.total >= input.limit) {
						streamState.stop = true
						break
					}
					rows.total += 1
					rows.malformed += 1
					if (samples.length < 20) {
						samples.push(Object.freeze({ line: cursor.lineNumber, reason: 'malformed_json' }))
					}
					continue
				}
				const rawLine = decodedOutcome.value.endsWith('\r')
					? decodedOutcome.value.slice(0, -1)
					: decodedOutcome.value
				const trimmed = rawLine.trim()
				if (trimmed.length === 0) continue
				if (input.limit !== undefined && rows.total >= input.limit) {
					streamState.stop = true
					break
				}
				rows.total += 1
				const parsed = parseFoundryValue(trimmed, isRecord)
				if (parsed === undefined) {
					rows.malformed += 1
					if (samples.length < 20) {
						samples.push(Object.freeze({ line: cursor.lineNumber, reason: 'malformed_json' }))
					}
					continue
				}
				const rawText = isString(parsed['text']) ? parsed['text'] : undefined
				const rawPrompt = isString(parsed['prompt']) ? parsed['prompt'] : undefined
				const rawCompletion = isString(parsed['completion']) ? parsed['completion'] : undefined
				const rawNotes = isArray(parsed['notes']) ? parsed['notes'].filter(isString) : []

				if (rawText === undefined && rawPrompt === undefined && rawCompletion === undefined) {
					rows.missing += 1
					if (samples.length < 20) {
						samples.push(Object.freeze({ line: cursor.lineNumber, reason: 'missing_body' }))
					}
					continue
				}

				const hasDistinctRawText =
					rawText !== undefined && rawText !== rawPrompt && rawText !== rawCompletion
				const combinedParts: string[] = []
				if (hasDistinctRawText) combinedParts.push(rawText)
				if (rawPrompt !== undefined) combinedParts.push(rawPrompt)
				for (const note of rawNotes) combinedParts.push(note)
				if (rawCompletion !== undefined) combinedParts.push(rawCompletion)
				const combinedText = combinedParts.length > 0 ? combinedParts.join('\n') : (rawText ?? '')

				const rawProv = parsed['provenance']
				if (rawProv === undefined) {
					provenance.missing += 1
					if (samples.length < 20) {
						samples.push(Object.freeze({ line: cursor.lineNumber, reason: 'provenance_missing' }))
					}
				} else if (
					!isRowProvenance(rawProv) ||
					!attempt(() => checkRowProvenance(rawProv)).success
				) {
					provenance.invalid += 1
					if (samples.length < 20) {
						samples.push(Object.freeze({ line: cursor.lineNumber, reason: 'provenance_invalid' }))
					}
				} else {
					provenance.valid += 1
					const provState = { bound: false }
					if (hasDistinctRawText && (rawPrompt !== undefined || rawCompletion !== undefined)) {
						provState.bound =
							createHash('sha256').update(combinedText, 'utf8').digest('hex') === rawProv.digest
					} else if (rawPrompt !== undefined || rawCompletion !== undefined) {
						if (rawPrompt !== undefined) {
							const joinedNotes = [
								...rawNotes,
								...(rawCompletion === undefined ? [] : [rawCompletion]),
							]
							const primaryDigest = createHash('sha256')
								.update([rawPrompt, ...joinedNotes].join('\n'), 'utf8')
								.digest('hex')
							if (primaryDigest === rawProv.digest) {
								provState.bound = true
							} else if (rawCompletion !== undefined && rawNotes.length > 0) {
								provState.bound =
									createHash('sha256')
										.update(`${rawPrompt}\n${rawCompletion}`, 'utf8')
										.digest('hex') === rawProv.digest
							}
						} else if (rawCompletion !== undefined) {
							provState.bound =
								createHash('sha256').update(rawCompletion, 'utf8').digest('hex') === rawProv.digest
						}
					} else if (rawText !== undefined) {
						provState.bound =
							createHash('sha256').update(rawText, 'utf8').digest('hex') === rawProv.digest
					}
					if (!provState.bound) {
						provenance.unbound += 1
						if (samples.length < 20) {
							samples.push(Object.freeze({ line: cursor.lineNumber, reason: 'provenance_unbound' }))
						}
					}
				}

				const rawSeal = parsed['seal']
				if (!isString(rawSeal) || rawSeal.length === 0) {
					sealStats.missing += 1
					if (samples.length < 20) {
						samples.push(Object.freeze({ line: cursor.lineNumber, reason: 'row_seal_missing' }))
					}
				} else {
					sealStats.present += 1
					if (rawSeal === FOUNDRY_ZERO_DIGEST || rawSeal !== snap.digest) {
						sealStats.mismatch += 1
						if (samples.length < 20) {
							samples.push(Object.freeze({ line: cursor.lineNumber, reason: 'row_seal_mismatch' }))
						}
					}
				}

				const fieldTargets: Array<{
					readonly field: 'text' | 'prompt' | 'completion' | 'combined'
					readonly value: string
				}> = []
				if (rawPrompt !== undefined) fieldTargets.push({ field: 'prompt', value: rawPrompt })
				if (rawCompletion !== undefined) {
					fieldTargets.push({ field: 'completion', value: rawCompletion })
				}
				if (hasDistinctRawText) {
					fieldTargets.push({ field: 'text', value: rawText })
				}
				if (
					hasDistinctRawText ||
					(rawPrompt !== undefined && (rawCompletion !== undefined || rawNotes.length > 0))
				) {
					if (!(fieldTargets.length === 1 && fieldTargets[0]?.value === combinedText)) {
						fieldTargets.push({ field: 'combined', value: combinedText })
					}
				}

				const hitTracker = { anyRowHit: false }
				for (const target of fieldTargets) {
					if (target.field === 'combined' && hitTracker.anyRowHit) continue
					const matchedScan = target.value.length > 0 ? input.seal.scan(target.value) : undefined
					if (matchedScan !== undefined && !matchedScan.clean) {
						hitTracker.anyRowHit = true
						if (target.field === 'prompt') sealStats.prompt += 1
						if (target.field === 'completion') sealStats.completion += 1
						if (target.field === 'combined') sealStats.combined += 1
						const matchReason = matchedScan.match ?? 'unknown'
						sealReasons[matchReason] = (sealReasons[matchReason] ?? 0) + 1
						if (samples.length < 20) {
							samples.push(
								Object.freeze({
									line: cursor.lineNumber,
									reason: `seal:${matchReason}`,
									field: target.field,
								}),
							)
						}
					}
				}
				if (hitTracker.anyRowHit) {
					sealStats.hits += 1
				}

				const effectiveCombined = stripped
					? combinedParts.length > 0
						? [
								...(hasDistinctRawText ? [stripAuditControlTags(rawText)] : []),
								...(rawPrompt === undefined ? [] : [stripAuditControlTags(rawPrompt)]),
								...rawNotes.map(stripAuditControlTags),
								...(rawCompletion === undefined ? [] : [stripAuditControlTags(rawCompletion)]),
							].join('\n')
						: stripAuditControlTags(combinedText)
					: combinedText

				const rawFindings = scanHygiene(combinedText, { profile })
				if (rawFindings.length > 0) {
					const rawFlags = { hasHit: false, hasForeign: false }
					for (const finding of rawFindings) {
						rawHygieneCodes[finding.code] = (rawHygieneCodes[finding.code] ?? 0) + 1
						if (finding.code === 'foreign') {
							rawFlags.hasForeign = true
						} else {
							rawFlags.hasHit = true
						}
					}
					if (rawFlags.hasForeign) hygieneStats.rawForeign += 1
					if (rawFlags.hasHit) hygieneStats.rawHits += 1
				}
				const effFindings =
					stripped && effectiveCombined !== combinedText
						? scanHygiene(effectiveCombined, { profile })
						: rawFindings
				if (effFindings.length > 0) {
					const effFlags = { hasHit: false, hasForeign: false, firstCode: '' }
					for (const finding of effFindings) {
						hygieneCodes[finding.code] = (hygieneCodes[finding.code] ?? 0) + 1
						if (finding.code === 'foreign') {
							effFlags.hasForeign = true
						} else {
							if (!effFlags.hasHit) {
								effFlags.firstCode = finding.code
							}
							effFlags.hasHit = true
						}
					}
					if (effFlags.hasForeign) hygieneStats.foreign += 1
					if (effFlags.hasHit) {
						hygieneStats.hits += 1
						if (samples.length < 20) {
							samples.push(
								Object.freeze({
									line: cursor.lineNumber,
									reason: `hygiene:${effFlags.firstCode}`,
								}),
							)
						}
					}
				}

				const piiRes = scrubFoundryPII(effectiveCombined, piiOptions)
				if (piiRes.replacements > 0) {
					piiStats.rows += 1
					piiStats.replacements += piiRes.replacements
					if (samples.length < 20) {
						samples.push(Object.freeze({ line: cursor.lineNumber, reason: 'pii_replacements' }))
					}
				}
			}
		}
	} finally {
		stream.destroy()
	}

	const afterLedgers = input.seal.ledgers(input.ledgers, beforeLedgers)
	const afterDigest = input.seal.digest
	if (afterDigest !== snap.digest) {
		throw new FoundryError(
			`Seal vault snapshot changed during feed audit: expected ${snap.digest}, found ${afterDigest}.`,
			{ code: 'SEAL' },
		)
	}
	const unchanged = canonicalStringify(beforeLedgers) === canonicalStringify(afterLedgers)
	const failures: string[] = []
	if (partial) failures.push('partialSample')
	if (rows.total === 0) failures.push('emptyFeed')
	if (rows.malformed > 0) failures.push(`malformedJsonRows(${String(rows.malformed)})`)
	if (rows.missing > 0) failures.push(`missingBodyRows(${String(rows.missing)})`)
	if (provenance.missing > 0) failures.push(`provenanceMissing(${String(provenance.missing)})`)
	if (provenance.invalid > 0) failures.push(`provenanceInvalid(${String(provenance.invalid)})`)
	if (provenance.unbound > 0) failures.push(`provenanceUnbound(${String(provenance.unbound)})`)
	if (sealStats.missing > 0) failures.push(`rowSealMissing(${String(sealStats.missing)})`)
	if (sealStats.mismatch > 0) failures.push(`rowSealMismatch(${String(sealStats.mismatch)})`)
	if (sealStats.hits > 0) failures.push(`sealHits(${String(sealStats.hits)})`)
	if (hygieneStats.hits > 0) failures.push(`hygieneHits(${String(hygieneStats.hits)})`)
	if (piiStats.replacements > 0) failures.push(`piiReplacements(${String(piiStats.replacements)})`)
	if (!unchanged) failures.push('ledgersChanged')

	return Object.freeze({
		path: feedPath,
		vault: snap.digest,
		passed: failures.length === 0,
		partial,
		unchanged,
		profile,
		stripped,
		...(input.limit === undefined ? {} : { limit: input.limit }),
		failures: Object.freeze(failures),
		samples: Object.freeze(samples),
		rows: Object.freeze({ ...rows }),
		provenance: Object.freeze({ ...provenance }),
		seal: Object.freeze({
			present: sealStats.present,
			missing: sealStats.missing,
			mismatch: sealStats.mismatch,
			hits: sealStats.hits,
			prompt: sealStats.prompt,
			completion: sealStats.completion,
			combined: sealStats.combined,
			reasons: Object.freeze({ ...sealReasons }),
		}),
		hygiene: Object.freeze({
			hits: hygieneStats.hits,
			foreign: hygieneStats.foreign,
			codes: Object.freeze({ ...hygieneCodes }),
			raw: Object.freeze({
				hits: hygieneStats.rawHits,
				foreign: hygieneStats.rawForeign,
				codes: Object.freeze({ ...rawHygieneCodes }),
			}),
		}),
		pii: Object.freeze({ ...piiStats }),
	})
}

/** Checks whether a Google Drive CLI failure represents a transient rate-limit, server, or transport error safe to retry. */
export function isTransientGDriveError(error: unknown): boolean {
	if (
		isFoundryError(error) &&
		(error.context?.['truncated'] === true || error.context?.['aborted'] === true)
	) {
		return false
	}
	const message = error instanceof Error ? error.message : String(error)
	const causeMessage =
		error instanceof Error && error.cause instanceof Error ? error.cause.message : ''
	const combined = causeMessage.length > 0 ? `${message} ${causeMessage}` : message
	return /rateLimitExceeded|userRateLimitExceeded|sharingRateLimitExceeded|RATE_LIMIT_EXCEEDED|quotaExceeded|\b429\b|too many requests|TOO_MANY_REQUESTS|\b50[0234]\b|backend error|internal error|service unavailable|bad gateway|gateway timeout|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|EPIPE|socket hang up|\(timed out\)/iu.test(
		combined,
	)
}

/** Normalizes any thrown value into a `FoundryError` tagged with the enforcing publish `gate`. */
export function wrapPublishGateError(
	gate: 'argument' | 'seal' | 'digest' | 'provenance' | 'publish',
	fallbackCode: FoundryErrorCode,
	error: unknown,
): FoundryError {
	if (isFoundryError(error)) {
		if (error.context?.['gate'] !== undefined) return error
		return new FoundryError(error.message, {
			code: error.code,
			context: { ...error.context, gate },
			cause: error,
		})
	}
	const message = error instanceof Error ? error.message : String(error)
	return new FoundryError(message, {
		code: fallbackCode,
		context: { gate },
		cause: error,
	})
}

/** Streams a `.jsonl` or `.jsonl.zst` publish shard while accumulating raw byte count and SHA-256 digest. */
export async function* streamPublishShardWithRawDigest(
	shardPath: string,
	rawState: { readonly hash: ReturnType<typeof createHash>; bytes: number },
): AsyncGenerator<LakeShardRow> {
	if (!isString(shardPath) || shardPath.trim().length === 0 || /\p{Cc}/u.test(shardPath)) {
		throw new FoundryError('DrivePublisher requires a non-empty shard path.', {
			code: 'ARCHIVE',
		})
	}
	const full = resolve(shardPath)
	const symOutcome = attempt(() => {
		assertNoSymlinkPath(full)
		if (!statSync(full).isFile()) {
			throw new FoundryError(`Shard path "${full}" is not a regular file.`, { code: 'ARCHIVE' })
		}
	})
	if (!symOutcome.success) {
		throw new FoundryError(
			symOutcome.error instanceof Error ? symOutcome.error.message : String(symOutcome.error),
			{ code: 'ARCHIVE', cause: symOutcome.error },
		)
	}
	const isCompressed = full.toLowerCase().endsWith('.zst')
	if (isCompressed) assertZstdFrames('streamPublishShardWithRawDigest')
	const rawStream = createReadStream(full)
	const decompress = isCompressed ? createZstdDecompress() : undefined
	const pass = isCompressed ? new PassThrough() : undefined
	const abort = isCompressed ? new AbortController() : undefined
	const pipeResultPromise =
		decompress !== undefined && pass !== undefined && abort !== undefined
			? settle(() => pipeline(rawStream, decompress, pass, { signal: abort.signal }))
			: undefined
	const source = pass ?? rawStream
	const decoder = new TextDecoder('utf-8', { fatal: true })
	const pendingBytes = new TarByteQueue()
	try {
		for await (const chunk of source) {
			const bytes = Buffer.isBuffer(chunk)
				? chunk
				: chunk instanceof Uint8Array
					? Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
					: Buffer.from(String(chunk))
			rawState.hash.update(bytes)
			rawState.bytes += bytes.byteLength
			for (const lineBuf of drainByteQueueLines(pendingBytes, bytes)) {
				const trimmed = decoder.decode(lineBuf).trim()
				if (trimmed.length === 0) {
					continue
				}
				const entry = parseFoundryValue(trimmed, isRecord)
				if (entry === undefined) {
					throw new FoundryError(`Malformed shard row in "${full}".`, { code: 'ARCHIVE' })
				}
				yield requireShardRow(entry, full)
			}
		}
		if (pendingBytes.length > 0) {
			const trimmed = decoder
				.decode(pendingBytes.take(pendingBytes.length) ?? FOUNDRY_EMPTY_BUFFER)
				.trim()
			if (trimmed.length > 0) {
				const entry = parseFoundryValue(trimmed, isRecord)
				if (entry === undefined) {
					throw new FoundryError(`Malformed trailing shard row in "${full}".`, {
						code: 'ARCHIVE',
					})
				}
				yield requireShardRow(entry, full)
			}
		}
		if (pipeResultPromise !== undefined) {
			const pipeOutcome = await pipeResultPromise
			if (!pipeOutcome.success) {
				throw pipeOutcome.error
			}
		}
	} catch (error) {
		if (isFoundryError(error)) throw error
		throw new FoundryError(
			`Failed streaming shard "${full}": ${error instanceof Error ? error.message : String(error)}`,
			{ code: 'ARCHIVE', cause: error },
		)
	} finally {
		abort?.abort()
		rawStream.destroy()
		decompress?.destroy()
		pass?.destroy()
		if (pipeResultPromise !== undefined) {
			await pipeResultPromise
		}
	}
}

/** Verifies one sovereign publish shard end-to-end against catalog parity, provenance, seals, PII, and raw digests. */
export async function verifyPublishShard(input: {
	readonly shard: LakeShard
	readonly shardPath: string
	readonly seal: SealGuardInterface
	readonly sealDigest: Digest
	readonly catalog: CatalogStoreInterface
	readonly sovereignSet: ReadonlySet<string>
	readonly sourceNameCache: Map<string, string | undefined>
	readonly cleanMetaSeal: Set<string>
	readonly cleanPlainPii: Set<string>
	readonly cleanTabularPii: Set<string>
	readonly onRow?: (record: string, tokens: number) => boolean
	readonly collectRows?: boolean
}): Promise<{
	readonly rows: number
	readonly tokens: number
	readonly bytes: number
	readonly recordBytes?: Uint8Array
	readonly rowTokens?: Float64Array
}> {
	const {
		shard,
		shardPath,
		seal,
		sealDigest,
		catalog,
		sovereignSet,
		sourceNameCache,
		cleanMetaSeal,
		cleanPlainPii,
		cleanTabularPii,
		onRow,
		collectRows = false,
	} = input
	const canonicalShardHash = createHash('sha256')
	const frameState = { line: 0, offset: 0, bytes: 0, rows: 0, tokens: 0 }
	const rawState = { hash: createHash('sha256'), bytes: 0 }
	const collectedIds: string[] | undefined = collectRows ? [] : undefined
	const collectedTokens: number[] | undefined = collectRows ? [] : undefined
	const outcome = await settle(async () => {
		const summaryIter = catalog.scan(shard.id)
		try {
			for await (const row of streamPublishShardWithRawDigest(shardPath, rawState)) {
				const rowLine = frameState.line + 1
				const rowOffset = frameState.offset
				if (onRow !== undefined && !onRow(row.record, row.tokens)) {
					throw new FoundryError(
						`Duplicate shard record "${row.record}" encountered across shards.`,
						{ code: 'PUBLISH', context: { gate: 'digest' } },
					)
				}
				if (row.seal !== sealDigest) {
					throw new FoundryError(
						`Shard row "${row.record}" carries stale seal digest "${row.seal}".`,
						{ code: 'SEAL', context: { gate: 'seal' } },
					)
				}
				const rowLicenceClass = classifyFoundryLicence({
					identifier: row.licence,
					evidence: row.evidence,
					...(row.attribution === undefined ? {} : { attribution: row.attribution }),
					verified: true,
				})
				if (!sovereignSet.has(row.licence) || rowLicenceClass.zone !== 'sovereign') {
					throw new FoundryError(
						`Non-sovereign licence "${row.licence}" in shard row "${row.record}".`,
						{ code: 'SEAL', context: { gate: 'provenance' } },
					)
				}
				const actualContent = createHash('sha256').update(row.text, 'utf8').digest('hex')
				if (actualContent !== row.content) {
					throw new FoundryError(`Shard text content digest mismatch on record "${row.record}".`, {
						code: 'DIGEST',
						context: { gate: 'digest' },
					})
				}
				const nextStep = summaryIter.next()
				if (nextStep.done) {
					throw new FoundryError(
						`Shard record "${row.record}" failed 1:1 catalog reconciliation.`,
						{ code: 'PUBLISH', context: { gate: 'digest' } },
					)
				}
				const summary = nextStep.value
				const cachedSource = sourceNameCache.has(summary.source)
				const sourceName = cachedSource
					? sourceNameCache.get(summary.source)
					: catalog.source(summary.source)?.name
				if (!cachedSource) {
					if (sourceNameCache.size >= 4_096) sourceNameCache.clear()
					sourceNameCache.set(summary.source, sourceName)
				}
				if (
					summary.id !== row.record ||
					!summary.eligible ||
					summary.revoked ||
					summary.zone !== 'sovereign' ||
					summary.seal !== sealDigest ||
					summary.content !== row.content ||
					summary.parent !== row.parent ||
					summary.chunk.index !== row.chunk.index ||
					summary.chunk.count !== row.chunk.count ||
					summary.licence !== row.licence ||
					summary.tokens !== row.tokens ||
					summary.key !== row.key ||
					summary.category !== row.category ||
					summary.domain !== row.domain ||
					summary.language !== row.language ||
					summary.modality !== row.modality ||
					summary.structure !== row.structure ||
					summary.format !== row.format ||
					summary.origin !== row.origin ||
					summary.generator !== row.generator ||
					summary.shard !== shard.id ||
					summary.characters !== row.characters ||
					row.characters !== row.text.length ||
					summary.evidence !== row.evidence ||
					summary.attribution !== row.attribution ||
					sourceName !== row.source
				) {
					throw new FoundryError(
						`Shard record "${row.record}" failed 1:1 catalog reconciliation.`,
						{ code: 'PUBLISH', context: { gate: 'digest' } },
					)
				}
				const provOutcome = attempt(() => {
					checkRowProvenance({
						source: row.source,
						licence: row.licence,
						generator: row.generator,
						date: row.date,
						digest: row.content,
					})
				})
				if (!provOutcome.success) {
					throw wrapPublishGateError('provenance', 'SEAL', provOutcome.error)
				}
				for (const candidateText of [
					row.text,
					row.key,
					summary.cluster,
					...(summary.signature.length === 0 ? [] : [summary.signature]),
				]) {
					const scanOutcome = attempt(() => seal.scan(candidateText))
					if (!scanOutcome.success) {
						throw wrapPublishGateError('seal', 'SEAL', scanOutcome.error)
					}
					if (!scanOutcome.value.clean) {
						throw new FoundryError(
							`Sealed exclusion matched inside shard "${shard.path}" record "${row.record}".`,
							{ code: 'SEAL', context: { gate: 'provenance', match: scanOutcome.value.match } },
						)
					}
				}
				for (const metaText of [
					row.source,
					row.generator,
					row.domain,
					row.language,
					row.evidence,
					summary.category,
					...(row.attribution === undefined ? [] : [row.attribution]),
					...(summary.subdomain.length === 0 ? [] : [summary.subdomain]),
					...(summary.tokenizer === undefined ? [] : [summary.tokenizer]),
				]) {
					const cacheable = metaText.length <= 256
					if (cacheable && cleanMetaSeal.has(metaText)) continue
					const scanOutcome = attempt(() => seal.scan(metaText))
					if (!scanOutcome.success) {
						throw wrapPublishGateError('seal', 'SEAL', scanOutcome.error)
					}
					if (!scanOutcome.value.clean) {
						throw new FoundryError(
							`Sealed exclusion matched inside shard "${shard.path}" record "${row.record}".`,
							{ code: 'SEAL', context: { gate: 'provenance', match: scanOutcome.value.match } },
						)
					}
					if (cacheable) {
						if (cleanMetaSeal.size >= 8_192) cleanMetaSeal.clear()
						cleanMetaSeal.add(metaText)
					}
				}
				const isTabularRow = row.format === 'csv' || row.format === 'tsv'
				const piiHit = { found: false }
				const directPiiChecks: ReadonlyArray<readonly [string, boolean]> = [
					[row.text, isTabularRow],
					[row.key, true],
					[summary.cluster, true],
					...(summary.signature.length > 0 ? ([[summary.signature, true]] as const) : []),
				]
				for (const [val, tabular] of directPiiChecks) {
					const piiOutcome = attempt(() =>
						scrubFoundryPII(val, tabular ? { modality: 'tabular' } : undefined),
					)
					if (!piiOutcome.success) {
						throw wrapPublishGateError('provenance', 'SEAL', piiOutcome.error)
					}
					if (piiOutcome.value.replacements > 0) {
						piiHit.found = true
						break
					}
				}
				if (!piiHit.found) {
					const metaPiiChecks: ReadonlyArray<readonly [string, boolean]> = [
						[row.source, false],
						[row.generator, false],
						[row.domain, false],
						[row.language, false],
						[row.evidence, true],
						...(row.attribution !== undefined ? ([[row.attribution, false]] as const) : []),
						...(summary.subdomain.length > 0 ? ([[summary.subdomain, false]] as const) : []),
						...(summary.tokenizer !== undefined ? ([[summary.tokenizer, true]] as const) : []),
					]
					for (const [val, tabular] of metaPiiChecks) {
						const cache = tabular ? cleanTabularPii : cleanPlainPii
						const cacheable = val.length <= 256
						if (cacheable && cache.has(val)) continue
						const piiOutcome = attempt(() =>
							scrubFoundryPII(val, tabular ? { modality: 'tabular' } : undefined),
						)
						if (!piiOutcome.success) {
							throw wrapPublishGateError('provenance', 'SEAL', piiOutcome.error)
						}
						if (piiOutcome.value.replacements > 0) {
							piiHit.found = true
							break
						}
						if (cacheable) {
							if (cache.size >= 8_192) cache.clear()
							cache.add(val)
						}
					}
				}
				if (piiHit.found) {
					throw new FoundryError(
						`Unscrubbed PII detected in shard "${shard.path}" record "${row.record}".`,
						{ code: 'SEAL', context: { gate: 'provenance' } },
					)
				}
				const canonicalLineBytes = UTF8_ENCODER.encode(`${JSON.stringify(row)}\n`)
				if (
					summary.line !== rowLine ||
					summary.offset !== rowOffset ||
					summary.length !== canonicalLineBytes.byteLength
				) {
					throw new FoundryError(
						`Shard record "${row.record}" location metadata failed 1:1 catalog reconciliation.`,
						{ code: 'PUBLISH', context: { gate: 'digest' } },
					)
				}
				if (collectedIds !== undefined && collectedTokens !== undefined) {
					if (row.record.length !== 64) {
						throw new FoundryError(
							`Shard record identifier "${row.record}" failed 64-hex length check.`,
							{ code: 'PUBLISH', context: { gate: 'digest' } },
						)
					}
					collectedIds.push(row.record)
					collectedTokens.push(row.tokens)
				}
				canonicalShardHash.update(canonicalLineBytes)
				frameState.line = rowLine
				frameState.offset = rowOffset + canonicalLineBytes.byteLength
				frameState.bytes += canonicalLineBytes.byteLength
				frameState.rows += 1
				frameState.tokens += row.tokens
			}
			if (!summaryIter.next().done) {
				throw new FoundryError(
					`Shard "${shard.id}" catalog reconciliation found extra unreferenced catalog rows.`,
					{ code: 'PUBLISH', context: { gate: 'digest' } },
				)
			}
		} finally {
			summaryIter.return?.()
		}
		if (
			frameState.bytes !== shard.bytes.raw ||
			canonicalShardHash.digest('hex') !== shard.digest.raw ||
			rawState.bytes !== shard.bytes.raw ||
			rawState.hash.digest('hex') !== shard.digest.raw
		) {
			throw new FoundryError(
				`Shard "${shard.path}" raw canonical byte stream mismatches manifest digest/size.`,
				{ code: 'DIGEST', context: { gate: 'digest' } },
			)
		}
	})
	if (!outcome.success) {
		throw wrapPublishGateError('digest', 'ARCHIVE', outcome.error)
	}
	if (frameState.rows !== shard.rows) {
		throw new FoundryError(
			`Shard "${shard.id}" row count (${String(frameState.rows)}) mismatches manifest declaration (${String(shard.rows)}).`,
			{ code: 'PUBLISH', context: { gate: 'digest' } },
		)
	}
	if (collectedIds !== undefined && collectedTokens !== undefined) {
		const recordBytes = new Uint8Array(collectedIds.length * 64)
		const rowTokens = new Float64Array(collectedIds.length)
		for (let idx = 0; idx < collectedIds.length; idx += 1) {
			const id = collectedIds[idx] ?? ''
			const base = idx * 64
			for (let charIdx = 0; charIdx < 64; charIdx += 1) {
				recordBytes[base + charIdx] = id.charCodeAt(charIdx)
			}
			rowTokens[idx] = collectedTokens[idx] ?? 0
		}
		return {
			rows: frameState.rows,
			tokens: frameState.tokens,
			bytes: frameState.bytes,
			recordBytes,
			rowTokens,
		}
	}
	return {
		rows: frameState.rows,
		tokens: frameState.tokens,
		bytes: frameState.bytes,
	}
}

/** Refuses access to sealed evaluation or sidecar paths. */
export function assertUnsealedPath(target: string): void {
	if (PROSE_SEALS_PATH_PATTERN.test(target)) {
		throw new FoundryError(`Refused sealed path: ${target}`, { code: 'ARGUMENT' })
	}
}

/** Reads a string field safely from a plain record, returning `''` when absent or non-string. */
export function readTextField(record: Readonly<Record<string, unknown>>, key: string): string {
	const value = record[key]
	return isString(value) ? value : ''
}

/** Reads a finite numeric field safely from a plain record, returning `0` when absent or non-finite. */
export function readNumberField(record: Readonly<Record<string, unknown>>, key: string): number {
	const value = record[key]
	return isFiniteNumber(value) ? value : 0
}

/** Reads a string array safely from a plain record, dropping non-string elements. */
export function readTextArrayField(
	record: Readonly<Record<string, unknown>>,
	key: string,
): readonly string[] {
	const value = record[key]
	if (!isArray(value)) return []
	return value.filter(isString)
}

/** Reads newline-delimited JSON objects from disk using `@orkestrel/ndjson` split strictly on `\n`. */
export function readJsonlRecords(
	filePath: string,
): ReadonlyArray<Readonly<Record<string, unknown>>> {
	assertUnsealedPath(filePath)
	const parser = createNDJSONParser({ strict: true })
	const content = readFileSync(filePath, 'utf8')
	const parsed = [...parser.parse(content), ...parser.flush()]
	return parsed.filter(isRecord)
}

/** Loads shard files matching `prefix*.jsonl`, preferring consolidated `<stem>.jsonl` over `<stem>-chunk-<digits>.jsonl` after verifying equal row counts and sorting chunk-only stems numerically. */
export function readShardPrefix(
	directory: string,
	prefix: string,
): ReadonlyArray<Readonly<Record<string, unknown>>> {
	assertUnsealedPath(directory)
	const names = readdirSync(directory).filter(
		(name) => name.startsWith(prefix) && name.endsWith('.jsonl'),
	)
	const consolidatedNames = new Map<string, string>()
	const chunkGroups = new Map<string, Array<{ readonly index: number; readonly name: string }>>()
	for (const name of names) {
		const hit = PROSE_CHUNK_SHARD_PATTERN.exec(name)
		if (hit !== null) {
			const stem = hit[1] ?? ''
			const index = Number(hit[2] ?? '0')
			const group = chunkGroups.get(stem) ?? []
			group.push({ index, name })
			chunkGroups.set(stem, group)
		} else {
			const stem = name.slice(0, -'.jsonl'.length)
			consolidatedNames.set(stem, name)
		}
	}
	const allStems = [...new Set([...consolidatedNames.keys(), ...chunkGroups.keys()])].sort()
	const output: Array<Readonly<Record<string, unknown>>> = []
	for (const stem of allStems) {
		const consolidatedFile = consolidatedNames.get(stem)
		const chunks = chunkGroups.get(stem)
		const sortedChunks =
			chunks !== undefined
				? [...chunks].sort(
						(left, right) => left.index - right.index || left.name.localeCompare(right.name),
					)
				: undefined
		if (consolidatedFile !== undefined && sortedChunks !== undefined) {
			const consolidatedRows = readJsonlRecords(join(directory, consolidatedFile))
			const chunkRows = sortedChunks.flatMap((entry) =>
				readJsonlRecords(join(directory, entry.name)),
			)
			if (consolidatedRows.length !== chunkRows.length) {
				throw new FoundryError(
					`Shard row count mismatch for ${stem}: consolidated=${String(consolidatedRows.length)} chunks=${String(chunkRows.length)}`,
					{ code: 'ARGUMENT' },
				)
			}
			output.push(...consolidatedRows)
		} else if (consolidatedFile !== undefined) {
			output.push(...readJsonlRecords(join(directory, consolidatedFile)))
		} else if (sortedChunks !== undefined) {
			for (const entry of sortedChunks) {
				output.push(...readJsonlRecords(join(directory, entry.name)))
			}
		}
	}
	return output
}

/** Collects `duplicate_row:<rid>` error labels for non-empty `row_id` values repeated within one shard family. */
export function collectDuplicateShardRows(
	rows: ReadonlyArray<Readonly<Record<string, unknown>>>,
): readonly string[] {
	const seen = new Set<string>()
	const duplicates: string[] = []
	for (const row of rows) {
		const rid = readTextField(row, 'row_id')
		if (rid.length === 0) continue
		if (seen.has(rid)) {
			duplicates.push(`duplicate_row:${rid}`)
		} else {
			seen.add(rid)
		}
	}
	return Object.freeze(duplicates)
}

/** Loads a normalized six-gram overlap index and its file SHA-256 digest. */
export function readSixGramIndex(filePath: string): {
	readonly grams: ReadonlySet<string>
	readonly digest: string
} {
	assertUnsealedPath(filePath)
	const parsed = parseJSON(readFileSync(filePath, 'utf8'))
	if (!isRecord(parsed) || !isArray(parsed['sixGrams'])) {
		throw new FoundryError(`Invalid six-gram index: ${filePath}`, { code: 'ARGUMENT' })
	}
	const grams = new Set<string>()
	for (const entry of parsed['sixGrams']) {
		if (isString(entry)) grams.add(entry)
	}
	return { grams, digest: computeFileDigestSync(filePath) }
}

/** Loads content and parent hashes from a read-only SQLite stress lake using `@orkestrel/sqlite`. */
export function readStressHashes(dbPath: string): {
	readonly content: ReadonlySet<string>
	readonly parent: ReadonlySet<string>
} {
	assertUnsealedPath(dbPath)
	const db = createSQLiteDatabase({ path: dbPath, readonly: true, timeout: 5000 })
	const content = new Set<string>()
	const parent = new Set<string>()
	db.connect()
	try {
		const statement = db.prepare('SELECT content_sha256, parent_sha256 FROM records')
		for (const row of statement.iterate()) {
			const contentHash = readTextField(row, 'content_sha256')
			const parentHash = readTextField(row, 'parent_sha256')
			if (contentHash.length > 0) content.add(contentHash)
			if (parentHash.length > 0) parent.add(parentHash)
		}
	} finally {
		db.close()
	}
	return { content, parent }
}

/** Writes UTF-8 content atomically using a temporary sibling file and rename. */
export function writeAtomicText(filePath: string, content: string): void {
	assertUnsealedPath(filePath)
	const tempPath = `${filePath}.${String(process.pid)}.tmp`
	writeFileSync(tempPath, content, 'utf8')
	renameSync(tempPath, filePath)
}

/** Increments a tally entry inside a mutable counter object. */
export function bumpCounter(counts: Record<string, number>, key: string): void {
	counts[key] = (counts[key] ?? 0) + 1
}

/** Counts tokens for text while stripping one prepended BOS token reported by GGUF metadata. */
export function countGGUFTokens(
	tokenizer: TokenizerInterface,
	text: string,
	bos?: { readonly id?: number; readonly prepend?: boolean },
): number {
	const encoded = tokenizer.encode(text)
	if (bos?.prepend === true && bos.id !== undefined && encoded[0] === bos.id) {
		return Math.max(0, encoded.length - 1)
	}
	return encoded.length
}

/** Validates one external candidate row strictly against `ProseCandidateWire`, throwing `FoundryError('ARGUMENT')` on absent or wrong-typed fields. */
export function validateProseCandidateWire(
	record: Readonly<Record<string, unknown>>,
): ProseCandidateWire {
	const stringKeys: readonly string[] = [
		'row_id',
		'band',
		'source_key',
		'record_id',
		'content_sha256',
		'parent_sha256',
		'licence',
		'evidence',
		'author',
		'publisher',
		'outlet',
		'source_group',
		'modification',
		'context',
		'text',
	]
	for (const key of stringKeys) {
		if (!isString(record[key])) {
			throw new FoundryError(`Missing or invalid candidate field: ${key}`, { code: 'ARGUMENT' })
		}
	}
	const hasNativeH2 = record['hasNativeH2']
	if (!isBoolean(hasNativeH2)) {
		throw new FoundryError('Missing or invalid candidate field: hasNativeH2', {
			code: 'ARGUMENT',
		})
	}
	const rawStrips = record['strips']
	if (!isArray(rawStrips)) {
		throw new FoundryError('Missing or invalid candidate field: strips', { code: 'ARGUMENT' })
	}
	const strips: ProseArtifactCode[] = []
	for (const entry of rawStrips) {
		if (!isProseArtifactCode(entry)) {
			throw new FoundryError('Missing or invalid candidate field: strips', { code: 'ARGUMENT' })
		}
		strips.push(entry)
	}
	const paraCount = record['paraCount']
	if (!isNonNegativeInteger(paraCount)) {
		throw new FoundryError('Missing or invalid candidate field: paraCount', { code: 'ARGUMENT' })
	}
	const tokens = record['tokens']
	if (!isNonNegativeInteger(tokens)) {
		throw new FoundryError('Missing or invalid candidate field: tokens', { code: 'ARGUMENT' })
	}
	const ctxBucket = record['ctx_bucket']
	if (ctxBucket !== undefined && !isString(ctxBucket)) {
		throw new FoundryError('Missing or invalid candidate field: ctx_bucket', { code: 'ARGUMENT' })
	}
	const isSeedV1 = record['isSeedV1']
	if (isSeedV1 !== undefined && !isBoolean(isSeedV1)) {
		throw new FoundryError('Missing or invalid candidate field: isSeedV1', { code: 'ARGUMENT' })
	}
	const seedV1Origin = record['seedV1Origin']
	if (seedV1Origin !== undefined && !isString(seedV1Origin)) {
		throw new FoundryError('Missing or invalid candidate field: seedV1Origin', {
			code: 'ARGUMENT',
		})
	}
	return {
		row_id: readTextField(record, 'row_id'),
		band: readTextField(record, 'band'),
		source_key: readTextField(record, 'source_key'),
		record_id: readTextField(record, 'record_id'),
		content_sha256: readTextField(record, 'content_sha256'),
		parent_sha256: readTextField(record, 'parent_sha256'),
		licence: readTextField(record, 'licence'),
		evidence: readTextField(record, 'evidence'),
		author: readTextField(record, 'author'),
		publisher: readTextField(record, 'publisher'),
		outlet: readTextField(record, 'outlet'),
		source_group: readTextField(record, 'source_group'),
		hasNativeH2,
		strips,
		modification: readTextField(record, 'modification'),
		paraCount,
		context: readTextField(record, 'context'),
		text: readTextField(record, 'text'),
		tokens,
		...(ctxBucket !== undefined ? { ctx_bucket: ctxBucket } : {}),
		...(isSeedV1 !== undefined ? { isSeedV1 } : {}),
		...(seedV1Origin !== undefined ? { seedV1Origin } : {}),
	}
}

/** Classifies a copyedit repair as `'rewrite'` when any rewrite tag is present, otherwise `'trim'`. */
export function classifyCopyEdit(tags: readonly ProseRepairTag[]): ProseEditClass {
	return tags.some((tag) => PROSE_REWRITE_TAGS.includes(tag)) ? 'rewrite' : 'trim'
}

/** Finds the matching token-length bucket label inside a freeze band policy. */
export function findLongBucket(band: FreezeBandPolicy, tokens: number): string | undefined {
	if (band.buckets === undefined) return undefined
	return band.buckets.find((bucket) => tokens >= bucket.floor && tokens < bucket.ceiling)?.label
}

/** Checks that shard rows share one allowlisted teacher model and one revision. */
export function checkModelUniformity(
	rows: ReadonlyArray<Readonly<Record<string, unknown>>>,
	teachers: readonly string[],
	errors: string[],
): { readonly model: string; readonly revision: string } {
	const allowedTeachers = new Set(teachers)
	const models = new Set<string>()
	const revisions = new Set<string>()
	for (const row of rows) {
		const model = readTextField(row, 'model_id')
		const revision = readTextField(row, 'revision')
		if (model.length > 0) models.add(model)
		if (revision.length > 0) revisions.add(revision)
		if (model.length > 0 && !allowedTeachers.has(model)) {
			errors.push(`unauthorized_teacher:${model}`)
		}
	}
	if (models.size !== 1) errors.push(`mixed_or_absent_model:${[...models].sort().join(',')}`)
	if (revisions.size !== 1) {
		errors.push(`mixed_or_absent_revision:${[...revisions].sort().join(',')}`)
	}
	return { model: [...models][0] ?? '', revision: [...revisions][0] ?? '' }
}

/** Checks that text carries no markdown headings, backticks, or list markers. */
export function matchesPlainText(text: string): boolean {
	if (PROSE_H3_PLUS_PATTERN.test(text) || PROSE_BACKTICK_PATTERN.test(text)) return false
	if (PROSE_LIST_LINE_PATTERN.test(text)) return false
	return !text.split('\n').some((line) => PROSE_H2_LINE_PATTERN.test(line))
}

/** Checks that every normalized numeric token in `completion` appears inside `context` above `minChars`. */
export function hasGroundedNumbers(completion: string, context: string, minChars: number): boolean {
	if (context.trim().length < minChars) return false
	const allowed = extractNumberMultiset(context)
	for (const key of extractNumberMultiset(completion).keys()) {
		if (!allowed.has(key)) return false
	}
	return true
}

/** Reads and validates a `ProseEditClass` strictly, throwing `FoundryError('ARGUMENT')` on unknown values. */
export function readProseEditClass(row: Readonly<Record<string, unknown>>): ProseEditClass {
	const value = row['edit']
	if (!isProseEditClass(value)) {
		throw new FoundryError(`Unknown prose edit class: ${String(value)}`, { code: 'ARGUMENT' })
	}
	return value
}

/** Maps a source key to a configured bucket label, defaulting to `sourceKey || 'other'`. */
export function resolveSourceBucket(
	sourceKey: string,
	map: Readonly<Record<string, string>> | undefined,
): string {
	if (map !== undefined) {
		for (const [needle, label] of Object.entries(map)) {
			if (sourceKey.includes(needle)) return label
		}
	}
	return sourceKey || 'other'
}

/** Returns true when a frozen prose row is excluded by flag or slot exclusion pattern. */
export function matchesSlotExclusion(
	row: Readonly<Record<string, unknown>>,
	slot: FeedSlotPolicy,
): boolean {
	if (row['excluded'] === true) return true
	if (slot.exclude === undefined) return false
	return (
		slot.exclude.test(readTextField(row, 'publisher')) ||
		slot.exclude.test(readTextField(row, 'author'))
	)
}

/** Resolves one candidate row's target band, text, edit class, modification, and tags during corpus freeze. */
export function resolveFreezeCandidate(input: {
	readonly candidate: ProseCandidateWire
	readonly policy: FreezeBandPolicy
	readonly score: ProseRubricScore | undefined
	readonly verdict: 'KEEP_AS_IS' | 'REPAIR_LIGHT' | 'DROP' | undefined
	readonly contextOk: boolean
	readonly humanUsed: number
	readonly humanCeiling: number | undefined
	readonly counts: Readonly<Record<string, number>>
	readonly bucketCounts: Readonly<Record<string, number>>
	readonly tokenizer: TokenizerInterface
	readonly bos: { readonly id?: number; readonly prepend?: boolean }
	readonly headingReply: Readonly<Record<string, unknown>> | undefined
	readonly repairReply: Readonly<Record<string, unknown>> | undefined
	readonly headingAuditor: EditAuditorInterface
	readonly copyAuditor: EditAuditorInterface
	readonly mixedAuditor: EditAuditorInterface
	readonly model: string
	readonly revision: string
}):
	| {
			readonly targetKey: string
			readonly finalText: string
			readonly finalPrompt: string
			readonly edit: ProseEditClass
			readonly modification: string
			readonly tags: readonly ProseRepairTag[]
			readonly isHuman: boolean
			readonly bucket?: string
	  }
	| undefined {
	const { candidate, policy, score, verdict } = input
	const stripped = candidate.strips.length > 0
	const baseEdit: ProseEditClass = stripped ? 'strip' : 'verbatim'
	const baseMod =
		candidate.modification.length > 0
			? candidate.modification
			: stripped
				? PROSE_MODIFICATION_DETERMINISTIC_STRIP
				: 'verbatim'
	const basePrompt = score?.prompt.trim() ?? ''
	const emptyTags: readonly ProseRepairTag[] = []

	if (policy.synthesis === true) {
		if (verdict !== 'KEEP_AS_IS' && !input.contextOk) return undefined
		if (!policy.edits.includes(baseEdit)) return undefined
		if (input.humanCeiling !== undefined && input.humanUsed >= input.humanCeiling) {
			return undefined
		}
		if ((input.counts[policy.plain] ?? 0) >= policy.quota) return undefined
		const tokCount =
			candidate.tokens > 0
				? candidate.tokens
				: countGGUFTokens(input.tokenizer, candidate.text, input.bos)
		const bucket = findLongBucket(policy, tokCount)
		if (bucket !== undefined) {
			const spec = policy.buckets?.find((entry) => entry.label === bucket)
			if (spec !== undefined && (input.bucketCounts[bucket] ?? 0) >= spec.quota) return undefined
		}
		return {
			targetKey: policy.plain,
			finalText: candidate.text,
			finalPrompt: basePrompt,
			edit: baseEdit,
			modification: baseMod,
			tags: emptyTags,
			isHuman: true,
			...(bucket !== undefined ? { bucket } : {}),
		}
	}
	if (score === undefined || verdict === undefined || verdict === 'DROP') return undefined
	if (verdict === 'KEEP_AS_IS') {
		if (scanPromptHygiene(basePrompt, candidate.text).length > 0) return undefined
		if (candidate.hasNativeH2 && policy.headed !== undefined) {
			if (!policy.edits.includes(baseEdit)) return undefined
			return {
				targetKey: policy.headed.label,
				finalText: candidate.text,
				finalPrompt: basePrompt,
				edit: baseEdit,
				modification: baseMod,
				tags: emptyTags,
				isHuman: false,
			}
		}
		const headingStatus =
			input.headingReply !== undefined ? readTextField(input.headingReply, 'status') : ''
		if (
			policy.edits.includes('heading') &&
			policy.headed !== undefined &&
			input.headingReply !== undefined &&
			(headingStatus === 'headed' || headingStatus === 'repaired') &&
			(input.counts[policy.headed.label] ?? 0) < policy.headed.quota
		) {
			const repaired =
				readTextField(input.headingReply, 'spliced_text') ||
				readTextField(input.headingReply, 'repaired_text')
			if (repaired.length > 0) {
				const audit = input.headingAuditor.audit({
					source: candidate.text,
					candidate: repaired,
					tags: ['insert_headings'],
					prompt: basePrompt,
				})
				if (audit.clean) {
					return {
						targetKey: policy.headed.label,
						finalText: repaired,
						finalPrompt: basePrompt,
						edit: 'heading',
						modification:
							audit.metrics.breaks > 0
								? `heading-insert+para-split:${input.model}@${input.revision}`
								: `heading-insert:${input.model}@${input.revision}`,
						tags: ['insert_headings'],
						isHuman: false,
					}
				}
			}
		}
		if (!policy.edits.includes(baseEdit)) return undefined
		return {
			targetKey: policy.plain,
			finalText: candidate.text,
			finalPrompt: basePrompt,
			edit: baseEdit,
			modification: baseMod,
			tags: emptyTags,
			isHuman: false,
		}
	}
	if (
		input.repairReply === undefined ||
		readTextField(input.repairReply, 'status') !== 'repaired'
	) {
		return undefined
	}
	const repaired = readTextField(input.repairReply, 'repaired_text')
	if (repaired.trim().length === 0 || repaired.trim() === candidate.text.trim()) {
		return undefined
	}
	const isMixed = score.tags.includes('insert_headings') && score.tags.length > 1
	const editKind: ProseEditClass = isMixed ? 'mixed' : classifyCopyEdit(score.tags)
	if (!policy.edits.includes(editKind)) return undefined
	const audit = isMixed
		? input.mixedAuditor.audit({
				source: candidate.text,
				candidate: repaired,
				tags: score.tags,
				prompt: basePrompt,
			})
		: input.copyAuditor.audit({
				source: candidate.text,
				candidate: repaired,
				tags: score.tags,
				prompt: basePrompt,
			})
	if (!audit.clean) return undefined
	return {
		targetKey: policy.plain,
		finalText: repaired,
		finalPrompt: basePrompt,
		edit: editKind,
		modification: `copyedit:${input.model}@${input.revision}`,
		tags: score.tags,
		isHuman: false,
	}
}

/** Selects the prompt, completion, and sub-mode label for one candidate row in `FeedAssembler`. */
export function selectFeedRow(input: {
	readonly slot: FeedSlotPolicy
	readonly slotSubmix: Readonly<Record<string, number>>
	readonly isHeaded: boolean
	readonly isNative: boolean
	readonly text: string
	readonly context: string
	readonly basePrompt: string
}): { readonly chosen: string; readonly prompt: string; readonly completion: string } | undefined {
	const { slot, slotSubmix, text, context, basePrompt } = input
	const defaultChosen = input.isHeaded
		? input.isNative
			? 'headed_native'
			: 'headed_insert'
		: 'plain'
	if (slot.submix === undefined) {
		return { chosen: defaultChosen, prompt: basePrompt, completion: text }
	}
	const nums = [...extractNumberMultiset(text).values()].reduce((sum, count) => sum + count, 0)
	if ((slotSubmix['direct'] ?? 0) < slot.submix.direct && nums <= (slot.numbers?.ceiling ?? 2)) {
		return { chosen: 'direct', prompt: basePrompt, completion: text }
	}
	const minChars = slot.context?.floor ?? 100
	if (
		(slotSubmix['grounded'] ?? 0) < slot.submix.grounded &&
		hasGroundedNumbers(text, context, minChars)
	) {
		return {
			chosen: 'grounded',
			prompt: basePrompt.includes(context)
				? basePrompt
				: `${context}\n\n${basePrompt || 'Summarize the facts above clearly in plain prose.'}`,
			completion: text,
		}
	}
	if ((slotSubmix['continuation'] ?? 0) < slot.submix.continuation) {
		const parts = text.split(/(?<=[.!?])\s+/u)
		if (parts.length >= 2) {
			return {
				chosen: 'continuation',
				prompt: `Continue the following text naturally in plain prose:\n\n${parts[0] ?? ''}`,
				completion: parts.slice(1).join(' ').trim(),
			}
		}
		return { chosen: 'continuation', prompt: basePrompt, completion: text }
	}
	if (slot.relax === true) {
		return { chosen: 'direct', prompt: basePrompt, completion: text }
	}
	return undefined
}
