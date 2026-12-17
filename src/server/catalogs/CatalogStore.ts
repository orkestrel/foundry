import type { Digest } from '@orkestrel/infer'
import type { SQLiteDatabaseInterface, SQLiteStatementInterface } from '@orkestrel/sqlite'
import type { FoundryRevocation, FoundryZone, LakeDocument, LakeShard, LakeSource } from '@src/core'
import type {
	CatalogInsertBatch,
	CatalogInsertResult,
	CatalogLicenceStat,
	CatalogMeta,
	CatalogMetaUpdate,
	CatalogQuarantine,
	CatalogQuery,
	CatalogStats,
	CatalogStoreInterface,
	CatalogStoreOptions,
	CatalogTombstone,
} from '../types.js'
import {
	defaultOption,
	isBoolean,
	isSafeInteger,
	isString,
	optionFaultToError,
	requiredOption,
	resolveOptions,
} from '@orkestrel/contract'
import { createSQLiteDatabase } from '@orkestrel/sqlite'
import { existsSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import {
	FOUNDRY_APPLICATION_IDS,
	FOUNDRY_HYGIENE_VERSION,
	FOUNDRY_PII_VERSION,
	FOUNDRY_ZERO_DIGEST,
	FoundryError,
	isFoundryZone,
	normalizeUSGovEvidence,
} from '@src/core'
import {
	DEFAULT_CATALOG_BATCH_LIMIT,
	DEFAULT_CATALOG_SCHEMA_VERSION,
	DEFAULT_CATALOG_TIMEOUT,
} from '../constants.js'
import {
	buildCatalogQuerySQL,
	buildZoneCatalogDDL,
	readSQLiteNumber,
	readSQLiteOptionalString,
	readSQLiteString,
	requireCatalogField,
	rowToLakeDocument,
	rowToLakeShard,
	rowToLakeSource,
} from '../helpers.js'
import {
	parseFoundryRevocationValue,
	parseFoundryZoneValue,
	parseLakeSourceFormatValue,
} from '../parsers.js'
import { isCatalogTimeout } from '../validators.js'

/**
 * Provides strictly isolated, zero-raw-SQL persistence over one physical zone SQLite catalog.
 *
 * @example
 * ```ts
 * import { CatalogStore } from './CatalogStore.js'
 *
 * const store = new CatalogStore({ zone: 'sovereign', path: ':memory:' })
 * store.open()
 * store.close()
 * ```
 */
export class CatalogStore implements CatalogStoreInterface {
	readonly zone: FoundryZone
	readonly path: string
	readonly #readonly: boolean
	readonly #timeout: number
	#session:
		| {
				readonly db: SQLiteDatabaseInterface
				readonly stmtMeta: SQLiteStatementInterface
				readonly stmtSource: SQLiteStatementInterface
				readonly stmtShard: SQLiteStatementInterface
				readonly stmtRecord: SQLiteStatementInterface
				readonly stmtHas: SQLiteStatementInterface
				readonly stmtInsertTombstone: SQLiteStatementInterface
		  }
		| undefined = undefined

	/** Creates a zone-isolated SQLite catalog connection enforcing schema and trust isolation. */
	constructor(options: CatalogStoreOptions) {
		const resolved = resolveOptions(
			options,
			{
				zone: requiredOption(isFoundryZone),
				path: requiredOption(isString),
				readonly: defaultOption(isBoolean, false),
				timeout: defaultOption(isCatalogTimeout, DEFAULT_CATALOG_TIMEOUT),
			},
			{
				door: 'CatalogStore',
				refuse: (fault) =>
					new FoundryError(optionFaultToError(fault).message, {
						code: 'CATALOG',
						context: { key: fault.key, reason: fault.reason },
					}),
			},
		)
		const resolvedPath = resolved.path === ':memory:' ? ':memory:' : resolve(resolved.path)
		this.zone = resolved.zone
		this.path = resolvedPath
		this.#readonly = resolved.readonly
		this.#timeout = resolved.timeout
	}

	/** Opens the SQLite database, enforces strict zone/schema/application identity, and prepares cached queries. */
	open(): void {
		if (this.#session !== undefined) return
		if (!this.#readonly && this.path !== ':memory:') {
			const parent = dirname(this.path)
			if (!existsSync(parent)) mkdirSync(parent, { recursive: true })
		}
		const db = createSQLiteDatabase({
			path: this.path,
			readonly: this.#readonly,
			timeout: this.#timeout,
			foreignKeys: true,
		})
		db.connect()
		try {
			const databases = db.prepare('PRAGMA database_list').all()
			if (databases.length !== 1) {
				throw new FoundryError(
					`Catalog isolation refused ${databases.length} attached databases on "${this.path}".`,
					{ code: 'CATALOG', context: { zone: this.zone, databases: databases.length } },
				)
			}
			const expectedAppId = FOUNDRY_APPLICATION_IDS[this.zone]
			const appRow = db.prepare('PRAGMA application_id').get()
			const currentAppId = readSQLiteNumber(appRow, 'application_id')
			if (this.#readonly) {
				if (currentAppId !== expectedAppId) {
					throw new FoundryError(
						`Readonly catalog "${this.path}" application_id ${currentAppId} does not match zone "${this.zone}" (${expectedAppId}).`,
						{ code: 'CATALOG', context: { zone: this.zone, expectedAppId, currentAppId } },
					)
				}
				const objects = db
					.prepare("SELECT name FROM sqlite_master WHERE type IN ('table', 'view')")
					.all()
					.map((entry) => readSQLiteString(entry, 'name'))
				for (const requiredObj of [
					'catalog_meta',
					'sources',
					'shards',
					'records',
					'record_token_counts',
					'tombstones',
					'quarantine_events',
					'trainable',
				]) {
					if (!objects.includes(requiredObj)) {
						throw new FoundryError(
							`Readonly catalog "${this.path}" missing schema object "${requiredObj}".`,
							{ code: 'CATALOG', context: { zone: this.zone, missing: requiredObj } },
						)
					}
				}
				const metaRow = db
					.prepare('SELECT schema_version, zone FROM catalog_meta WHERE id = 1')
					.get()
				if (metaRow === undefined) {
					throw new FoundryError(`Readonly catalog "${this.path}" missing catalog_meta row.`, {
						code: 'CATALOG',
					})
				}
				const schemaVersion = readSQLiteNumber(metaRow, 'schema_version', -1)
				if (schemaVersion !== DEFAULT_CATALOG_SCHEMA_VERSION) {
					throw new FoundryError(
						`Readonly catalog "${this.path}" schema_version ${schemaVersion} does not match ${DEFAULT_CATALOG_SCHEMA_VERSION}.`,
						{ code: 'CATALOG' },
					)
				}
				const storedZone = parseFoundryZoneValue(metaRow['zone'])
				if (storedZone !== this.zone) {
					throw new FoundryError(
						`Readonly catalog "${this.path}" zone "${storedZone}" does not match configured "${this.zone}".`,
						{ code: 'CATALOG', context: { storedZone, expectedZone: this.zone } },
					)
				}
			} else {
				if (currentAppId !== 0 && currentAppId !== expectedAppId) {
					throw new FoundryError(
						`Catalog "${this.path}" application_id ${currentAppId} does not match zone "${this.zone}" (${expectedAppId}).`,
						{ code: 'CATALOG', context: { zone: this.zone, expectedAppId, currentAppId } },
					)
				}
				if (currentAppId === 0) {
					db.execute(`PRAGMA application_id = ${String(expectedAppId)};`)
				}
				db.pragma('journal_mode', 'WAL')
				db.pragma('synchronous', 'NORMAL')
				db.execute(buildZoneCatalogDDL(this.zone))
				const existingMeta = db
					.prepare('SELECT schema_version, zone, seal_index_digest FROM catalog_meta WHERE id = 1')
					.get()
				if (existingMeta === undefined) {
					db.prepare(
						'INSERT INTO catalog_meta (id, schema_version, zone, seal_index_digest, pii_version, hygiene_version, updated_at) VALUES (1, ?, ?, ?, ?, ?, ?)',
					).execute([
						DEFAULT_CATALOG_SCHEMA_VERSION,
						this.zone,
						FOUNDRY_ZERO_DIGEST,
						FOUNDRY_PII_VERSION,
						FOUNDRY_HYGIENE_VERSION,
						new Date().toISOString(),
					])
				} else {
					const existingVersion = readSQLiteNumber(existingMeta, 'schema_version', -1)
					const existingZone = parseFoundryZoneValue(existingMeta['zone'])
					if (existingVersion !== DEFAULT_CATALOG_SCHEMA_VERSION || existingZone !== this.zone) {
						throw new FoundryError(
							`Catalog "${this.path}" metadata mismatch (zone=${existingZone}, version=${existingVersion}).`,
							{ code: 'CATALOG' },
						)
					}
				}
			}
			this.#session = Object.freeze({
				db,
				stmtMeta: db.prepare('SELECT * FROM catalog_meta WHERE id = 1'),
				stmtSource: db.prepare('SELECT * FROM sources WHERE id = ?'),
				stmtShard: db.prepare('SELECT * FROM shards WHERE id = ?'),
				stmtRecord: db.prepare('SELECT * FROM records WHERE id = ?'),
				stmtHas: db.prepare(
					'SELECT 1 AS present FROM records WHERE id = ? OR content_sha256 = ? LIMIT 1',
				),
				stmtInsertTombstone: db.prepare(
					'INSERT INTO tombstones (record, revocation, evidence, date) VALUES (?, ?, ?, ?)',
				),
			})
		} catch (error) {
			db.close()
			throw error
		}
	}

	/** Closes the underlying SQLite database connection safely. */
	close(): void {
		if (this.#session === undefined) return
		this.#session.db.close()
		this.#session = undefined
	}

	/** Truncates WAL frames, refreshes query statistics, and vacuums the SQLite catalog into a clean snapshot. */
	compact(): void {
		const session = this.#ensureWritable()
		session.db.execute('PRAGMA wal_checkpoint(TRUNCATE);')
		session.db.execute('PRAGMA journal_mode = DELETE;')
		session.db.execute('ANALYZE;')
		session.db.execute('VACUUM;')
	}

	/** Returns stored `catalog_meta` metadata validated against the schema version and zone. */
	meta(): CatalogMeta | undefined {
		const session = this.#ensureOpen()
		const row = session.stmtMeta.get()
		if (row === undefined) return undefined
		const schema = readSQLiteNumber(row, 'schema_version', -1)
		if (schema !== DEFAULT_CATALOG_SCHEMA_VERSION) {
			throw new FoundryError(
				`Catalog "${this.path}" schema_version ${schema} does not match ${DEFAULT_CATALOG_SCHEMA_VERSION}.`,
				{ code: 'CATALOG' },
			)
		}
		return Object.freeze({
			schema,
			zone: requireCatalogField(parseFoundryZoneValue(row['zone']), 'zone', row['zone']),
			seal: readSQLiteString(row, 'seal_index_digest'),
			versions: Object.freeze({
				pii: readSQLiteString(row, 'pii_version'),
				hygiene: readSQLiteString(row, 'hygiene_version'),
			}),
			updated: readSQLiteString(row, 'updated_at'),
		})
	}

	/** Updates the catalog seal snapshot digest and active cleaner versions in `catalog_meta`. */
	stamp(update: CatalogMetaUpdate): void {
		const session = this.#ensureWritable()
		const current = this.meta()
		session.db
			.prepare(
				'UPDATE catalog_meta SET seal_index_digest = ?, pii_version = ?, hygiene_version = ?, updated_at = ? WHERE id = 1',
			)
			.execute([
				update.seal,
				update.versions?.pii ?? current?.versions.pii ?? FOUNDRY_PII_VERSION,
				update.versions?.hygiene ?? current?.versions.hygiene ?? FOUNDRY_HYGIENE_VERSION,
				new Date().toISOString(),
			])
	}

	/** Retrieves one registered `LakeSource` by digest, if stored. */
	source(id: Digest): LakeSource | undefined {
		const session = this.#ensureOpen()
		const row = session.stmtSource.get([id])
		return row === undefined ? undefined : rowToLakeSource(row)
	}

	/** Returns every registered `LakeSource` ordered deterministically by name and id. */
	sources(): readonly LakeSource[] {
		const session = this.#ensureOpen()
		const rows = session.db.prepare('SELECT * FROM sources ORDER BY name ASC, id ASC').all()
		return Object.freeze(rows.map(rowToLakeSource))
	}

	/** Retrieves one registered `LakeShard` by shard id, if stored. */
	shard(id: string): LakeShard | undefined {
		const session = this.#ensureOpen()
		const row = session.stmtShard.get([id])
		return row === undefined ? undefined : rowToLakeShard(row)
	}

	/** Returns every registered `LakeShard` sorted by relative shard path and id. */
	shards(): readonly LakeShard[] {
		const session = this.#ensureOpen()
		const rows = session.db.prepare('SELECT * FROM shards ORDER BY path ASC, id ASC').all()
		return Object.freeze(rows.map(rowToLakeShard))
	}

	/** Retrieves one cataloged `LakeDocument` by record digest, if stored. */
	record(id: Digest): LakeDocument | undefined {
		const session = this.#ensureOpen()
		const row = session.stmtRecord.get([id])
		return row === undefined ? undefined : rowToLakeDocument(row)
	}

	/** Checks whether a record with matching digest or content digest already exists in the catalog. */
	has(id: Digest, content: Digest): boolean {
		const session = this.#ensureOpen()
		const row = session.stmtHas.get([id, content])
		return row !== undefined
	}

	/** Queries cataloged documents matching typed axis filters within the open zone. */
	query(filter: CatalogQuery): readonly LakeDocument[] {
		const session = this.#ensureOpen()
		const built = buildCatalogQuerySQL(filter, this.zone)
		const rows = session.db.prepare(built.sql).all(built.params)
		return Object.freeze(rows.map(rowToLakeDocument))
	}

	/** Lazily streams matching cataloged documents without materializing all rows in heap memory. */
	*iterate(filter: CatalogQuery): IterableIterator<LakeDocument> {
		const session = this.#ensureOpen()
		const built = buildCatalogQuerySQL(filter, this.zone)
		for (const row of session.db.prepare(built.sql).iterate(built.params)) {
			yield rowToLakeDocument(row)
		}
	}

	/**
	 * Inserts sources, shards, documents, and filtered token counts inside one atomic transaction.
	 *
	 * @remarks
	 * Skips documents whose `id` or `content_sha256` already exists and restricts `record_token_counts`
	 * writes strictly to records inserted in this transaction.
	 */
	insert(batch: CatalogInsertBatch): CatalogInsertResult {
		const session = this.#ensureWritable()
		const insertedIds = new Set<string>()
		const findSource = session.db.prepare('SELECT 1 AS hit FROM sources WHERE id = ?')
		const insertSource = session.db.prepare(
			'INSERT INTO sources (id, name, locator, digest, date, publisher, licence, evidence, attribution, compilation, verified) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
		)
		const upsertShard = session.db.prepare(
			'INSERT INTO shards (id, release, zone, path, compression, rows, bytes_raw, bytes_compressed, sha256_raw, sha256_compressed, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET release = excluded.release, zone = excluded.zone, path = excluded.path, compression = excluded.compression, rows = excluded.rows, bytes_raw = excluded.bytes_raw, bytes_compressed = excluded.bytes_compressed, sha256_raw = excluded.sha256_raw, sha256_compressed = excluded.sha256_compressed, created = excluded.created',
		)
		const findRecord = session.db.prepare(
			'SELECT 1 AS hit FROM records WHERE id = ? OR content_sha256 = ?',
		)
		const insertDoc = session.db.prepare(
			'INSERT INTO records (id, parent, source, key, cluster, licence, evidence, proof, attribution, zone, eligible, tier, revoked, seal_verified, seal_digest, seal_date, category, domain, subdomain, language, modality, structure, format, origin, generator, hygiene_status, hygiene_total, quality_score, pii_scrubbed, pii_replacements, decl_count, table_count, grouped_count, unreadable_count, foreign_count, interpret_coverage, signal_numeric, signal_threshold, signal_worked, density, content_sha256, parent_sha256, table_signature, shard, line_number, byte_offset, byte_length, char_count, chunk_index, chunk_count, token_count, token_mode, tokenizer, token_bucket, sample_key) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
		)
		const insertTokenCount = session.db.prepare(
			'INSERT OR REPLACE INTO record_token_counts (record, tokenizer, tokens, date) VALUES (?, ?, ?, ?)',
		)

		const summary = session.db.transact(() => {
			for (const src of batch.sources) {
				if (findSource.get([src.id]) !== undefined) continue
				insertSource.execute([
					src.id,
					src.name,
					src.locator,
					src.digest,
					src.date,
					src.publisher,
					src.licence,
					normalizeUSGovEvidence(src.licence, src.evidence),
					src.attribution ?? null,
					src.compilation ?? null,
					src.verified ? 1 : 0,
				])
			}
			for (const shard of batch.shards) {
				if (shard.zone !== this.zone) {
					throw new FoundryError(
						`Refused cross-zone shard "${shard.id}" (${shard.zone}) into "${this.zone}" catalog.`,
						{ code: 'CATALOG', context: { zone: this.zone, shardZone: shard.zone } },
					)
				}
				upsertShard.execute([
					shard.id,
					shard.release,
					shard.zone,
					shard.path,
					shard.compression,
					shard.rows,
					shard.bytes.raw,
					shard.bytes.compressed,
					shard.digest.raw,
					shard.digest.compressed ?? null,
					shard.created,
				])
			}
			let inserted = 0
			let skipped = 0
			for (let idx = 0; idx < batch.documents.length; idx += 1) {
				const doc = batch.documents[idx]
				if (doc === undefined) continue
				if (doc.zone !== this.zone) {
					throw new FoundryError(
						`Refused cross-zone document "${doc.id}" (${doc.zone}) into "${this.zone}" catalog.`,
						{ code: 'CATALOG', context: { zone: this.zone, docZone: doc.zone } },
					)
				}
				if (findRecord.get([doc.id, doc.digests.content]) !== undefined) {
					skipped += 1
					continue
				}
				insertDoc.execute([
					doc.id,
					doc.parent ?? null,
					doc.source,
					doc.key,
					doc.cluster,
					doc.licence,
					normalizeUSGovEvidence(doc.licence, doc.evidence),
					doc.proof,
					doc.attribution ?? null,
					doc.zone,
					doc.eligible ? 1 : 0,
					doc.tier,
					doc.revoked ? 1 : 0,
					doc.seal.verified ? 1 : 0,
					doc.seal.digest,
					doc.seal.date,
					doc.taxonomy.category,
					doc.taxonomy.domain,
					doc.taxonomy.subdomain,
					doc.taxonomy.language,
					doc.taxonomy.modality,
					doc.taxonomy.structure,
					doc.taxonomy.format,
					doc.taxonomy.origin,
					doc.taxonomy.generator,
					doc.hygiene.status,
					doc.hygiene.total,
					doc.hygiene.score,
					doc.pii.scrubbed ? 1 : 0,
					doc.pii.replacements,
					doc.metrics.declarations,
					doc.metrics.tables,
					doc.metrics.grouped,
					doc.metrics.unreadable,
					doc.metrics.foreign,
					doc.metrics.coverage ?? null,
					doc.signals.numeric ? 1 : 0,
					doc.signals.threshold ? 1 : 0,
					doc.signals.worked ? 1 : 0,
					doc.signals.density,
					doc.digests.content,
					doc.digests.parent,
					doc.digests.signature,
					doc.location.shard,
					doc.location.line,
					doc.location.offset,
					doc.location.length,
					doc.location.characters,
					doc.chunk.index,
					doc.chunk.count,
					doc.tokens.count,
					doc.tokens.mode,
					doc.tokens.tokenizer ?? null,
					doc.tokens.bucket,
					doc.sample,
				])
				insertedIds.add(doc.id)
				inserted += 1
			}
			for (const entry of batch.counts ?? []) {
				if (!insertedIds.has(entry.record)) continue
				insertTokenCount.execute([entry.record, entry.tokenizer, entry.tokens, entry.date])
			}
			return Object.freeze({ inserted, skipped })
		})

		return summary
	}

	/** Reads recorded quarantine failure events from the catalog up to `limit`. */
	quarantines(limit = 1000): readonly CatalogQuarantine[] {
		const session = this.#ensureOpen()
		if (!isSafeInteger(limit) || limit < 1 || limit > DEFAULT_CATALOG_BATCH_LIMIT) {
			throw new FoundryError('CatalogStore.quarantines() limit must be a positive safe integer.', {
				code: 'CATALOG',
			})
		}
		const rows = session.db
			.prepare('SELECT * FROM quarantine_events ORDER BY event_id DESC LIMIT ?')
			.all([limit])
		return Object.freeze(
			rows.map((row) => {
				const formatRaw = readSQLiteOptionalString(row, 'format')
				const format =
					formatRaw === undefined
						? undefined
						: requireCatalogField(parseLakeSourceFormatValue(formatRaw), 'source format', formatRaw)
				const detail = readSQLiteOptionalString(row, 'detail')
				return Object.freeze({
					key: readSQLiteString(row, 'item_key'),
					source: readSQLiteString(row, 'source'),
					...(format === undefined ? {} : { format }),
					stage: readSQLiteString(row, 'stage'),
					reason: readSQLiteString(row, 'reason'),
					...(detail === undefined ? {} : { detail }),
					date: readSQLiteString(row, 'date'),
				})
			}),
		)
	}

	/** Appends quarantine failure diagnostics inside an atomic transaction restricted to the `stress` zone. */
	quarantine(events: readonly CatalogQuarantine[]): number {
		const session = this.#ensureWritable()
		if (this.zone !== 'stress') {
			throw new FoundryError(
				`Refused writing quarantine events into non-stress "${this.zone}" catalog.`,
				{ code: 'CATALOG', context: { zone: this.zone } },
			)
		}
		if (events.length === 0) return 0
		const stmt = session.db.prepare(
			'INSERT INTO quarantine_events (item_key, source, format, stage, reason, detail, date) VALUES (?, ?, ?, ?, ?, ?, ?)',
		)
		session.db.transact(() => {
			for (const event of events) {
				stmt.execute([
					event.key,
					event.source,
					event.format ?? null,
					event.stage,
					event.reason,
					event.detail ?? null,
					event.date,
				])
			}
		})
		return events.length
	}

	/** Records an append-only revocation tombstone and marks the target record revoked. */
	revoke(tombstone: CatalogTombstone): boolean {
		const session = this.#ensureWritable()
		if (session.stmtRecord.get([tombstone.record]) === undefined) {
			throw new FoundryError(`Cannot revoke missing catalog record "${tombstone.record}".`, {
				code: 'CATALOG',
				context: { record: tombstone.record },
			})
		}
		const validCause: FoundryRevocation = requireCatalogField(
			parseFoundryRevocationValue(tombstone.revocation),
			'revocation',
			tombstone.revocation,
		)
		const res = session.stmtInsertTombstone.execute([
			tombstone.record,
			validCause,
			tombstone.evidence,
			tombstone.date,
		])
		return res.changes > 0
	}

	/** Summarizes active, revoked, token, table, shard, and licence statistics using stored zone metadata. */
	stats(): CatalogStats {
		const session = this.#ensureOpen()
		const currentMeta = this.meta()
		if (currentMeta === undefined) {
			throw new FoundryError(`Catalog "${this.path}" is missing catalog_meta metadata.`, {
				code: 'CATALOG',
			})
		}
		const summary = session.db
			.prepare(
				'SELECT COUNT(*) AS rows, COALESCE(SUM(CASE WHEN revoked = 1 THEN 1 ELSE 0 END), 0) AS revoked, COALESCE(SUM(CASE WHEN revoked = 0 THEN token_count ELSE 0 END), 0) AS tokens, COALESCE(SUM(CASE WHEN revoked = 0 THEN table_count ELSE 0 END), 0) AS tables FROM records',
			)
			.get()
		const shardRow = session.db.prepare('SELECT COUNT(*) AS shards FROM shards').get()
		const licenceRows = session.db
			.prepare(
				'SELECT licence, COUNT(*) AS rows, COALESCE(SUM(token_count), 0) AS tokens, COALESCE(SUM(table_count), 0) AS tables FROM records WHERE revoked = 0 GROUP BY licence ORDER BY tokens DESC',
			)
			.all()
		const licences: CatalogLicenceStat[] = licenceRows.map((entry) =>
			Object.freeze({
				licence: readSQLiteString(entry, 'licence'),
				rows: readSQLiteNumber(entry, 'rows'),
				tokens: readSQLiteNumber(entry, 'tokens'),
				tables: readSQLiteNumber(entry, 'tables'),
			}),
		)
		return Object.freeze({
			zone: currentMeta.zone,
			seal: currentMeta.seal,
			rows: readSQLiteNumber(summary, 'rows'),
			revoked: readSQLiteNumber(summary, 'revoked'),
			tokens: readSQLiteNumber(summary, 'tokens'),
			tables: readSQLiteNumber(summary, 'tables'),
			shards: readSQLiteNumber(shardRow, 'shards'),
			licences: Object.freeze(licences),
		})
	}

	#ensureOpen(): {
		readonly db: SQLiteDatabaseInterface
		readonly stmtMeta: SQLiteStatementInterface
		readonly stmtSource: SQLiteStatementInterface
		readonly stmtShard: SQLiteStatementInterface
		readonly stmtRecord: SQLiteStatementInterface
		readonly stmtHas: SQLiteStatementInterface
		readonly stmtInsertTombstone: SQLiteStatementInterface
	} {
		if (this.#session === undefined) {
			this.open()
		}
		if (this.#session === undefined) {
			throw new FoundryError(`Catalog "${this.path}" failed to initialize open session.`, {
				code: 'CATALOG',
			})
		}
		return this.#session
	}

	#ensureWritable(): {
		readonly db: SQLiteDatabaseInterface
		readonly stmtMeta: SQLiteStatementInterface
		readonly stmtSource: SQLiteStatementInterface
		readonly stmtShard: SQLiteStatementInterface
		readonly stmtRecord: SQLiteStatementInterface
		readonly stmtHas: SQLiteStatementInterface
		readonly stmtInsertTombstone: SQLiteStatementInterface
	} {
		if (this.#readonly) {
			throw new FoundryError(`Catalog "${this.path}" is opened readonly.`, {
				code: 'CATALOG',
				context: { zone: this.zone, path: this.path },
			})
		}
		return this.#ensureOpen()
	}
}
