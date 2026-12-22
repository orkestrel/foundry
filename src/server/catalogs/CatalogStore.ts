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
	CatalogRecordSummary,
	CatalogStats,
	CatalogStoreInterface,
	CatalogStoreOptions,
	CatalogStoreSession,
	CatalogTombstone,
} from '../types.js'
import {
	attempt,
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
	isLakeSignalMode,
} from '@src/core'
import {
	DEFAULT_CATALOG_BATCH_LIMIT,
	DEFAULT_CATALOG_SCHEMA_VERSION,
	DEFAULT_CATALOG_TIMEOUT,
	FOUNDRY_CATALOG_CACHE_KB,
	FOUNDRY_SIGNALS_VERSION,
} from '../constants.js'
import {
	assertNoSymlinkPath,
	buildCatalogQuerySQL,
	buildZoneCatalogDDL,
	readSQLiteNumber,
	readSQLiteOptionalNumber,
	readSQLiteOptionalString,
	readSQLiteString,
	requireCatalogField,
	rowToLakeDocument,
	rowToLakeShard,
	rowToLakeSource,
	verifyZoneCatalogSchema,
} from '../helpers.js'
import {
	parseFoundryOriginValue,
	parseFoundryRevocationValue,
	parseFoundryVerifierClass,
	parseFoundryZoneValue,
	parseLakeModalityValue,
	parseLakeSourceFormatValue,
	parseLakeStructureValue,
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
	static readonly #SCHEMA_CACHE = new Map<
		FoundryZone,
		ReadonlyArray<{
			readonly type: string
			readonly name: string
			readonly tbl: string
			readonly sql: string
		}>
	>()

	readonly zone: FoundryZone
	readonly path: string
	readonly #readonly: boolean
	readonly #timeout: number
	#session: CatalogStoreSession | undefined = undefined
	#extra:
		| {
				readonly hasId: SQLiteStatementInterface
				readonly scanAll: SQLiteStatementInterface
				readonly scanShard: SQLiteStatementInterface
				readonly sourcesAll: SQLiteStatementInterface
				readonly shardsAll: SQLiteStatementInterface
				readonly shardCount: SQLiteStatementInterface
				readonly statsGrouped: SQLiteStatementInterface
				readonly quarantinesList: SQLiteStatementInterface
				readonly writable?: {
					readonly stampUpdate: SQLiteStatementInterface
					readonly findSource: SQLiteStatementInterface
					readonly insertSource: SQLiteStatementInterface
					readonly upsertShard: SQLiteStatementInterface
					readonly insertRecord: SQLiteStatementInterface
					readonly insertTokenCount: SQLiteStatementInterface
					readonly insertQuarantine: SQLiteStatementInterface
				}
		  }
		| undefined = undefined

	/** Creates a zone-isolated SQLite catalog connection enforcing schema and trust isolation. */
	constructor(options: CatalogStoreOptions) {
		const resolved = resolveOptions(
			options,
			{
				zone: requiredOption(isFoundryZone),
				path: requiredOption(
					(value): value is string =>
						isString(value) && value.trim().length > 0 && !/\p{Cc}/u.test(value),
				),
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
		if (this.path !== ':memory:') {
			for (const suffix of ['', '-wal', '-shm']) {
				const filePath = `${this.path}${suffix}`
				const symOutcome = attempt(() => assertNoSymlinkPath(filePath))
				if (!symOutcome.success) {
					throw new FoundryError(`Refused symlinked catalog path "${filePath}".`, {
						code: 'CATALOG',
						cause: symOutcome.error,
					})
				}
			}
		}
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
			db.execute(`PRAGMA cache_size = ${String(FOUNDRY_CATALOG_CACHE_KB)};`)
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
			const metaTable = db
				.prepare(
					"SELECT 1 AS hit FROM sqlite_master WHERE type = 'table' AND name = 'catalog_meta'",
				)
				.get()
			const versionRow =
				metaTable === undefined ? undefined : db.prepare('SELECT * FROM catalog_meta LIMIT 1').get()
			// A row with no numeric version falls through to the table definition comparison.
			const storedVersion = readSQLiteOptionalNumber(versionRow, 'schema_version')
			if (storedVersion !== undefined && storedVersion !== DEFAULT_CATALOG_SCHEMA_VERSION) {
				throw new FoundryError(
					`${this.#readonly ? 'Readonly catalog' : 'Catalog'} "${this.path}" schema_version ${storedVersion} does not match ${DEFAULT_CATALOG_SCHEMA_VERSION}.`,
					{ code: 'CATALOG' },
				)
			}
			if (this.#readonly) {
				if (currentAppId !== expectedAppId) {
					throw new FoundryError(
						`Readonly catalog "${this.path}" application_id ${currentAppId} does not match zone "${this.zone}" (${expectedAppId}).`,
						{ code: 'CATALOG', context: { zone: this.zone, expectedAppId, currentAppId } },
					)
				}
				verifyZoneCatalogSchema(db, this.zone, this.#expectedSchemaRows())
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
				verifyZoneCatalogSchema(db, this.zone, this.#expectedSchemaRows())
				const existingMeta = db
					.prepare('SELECT schema_version, zone, seal_index_digest FROM catalog_meta WHERE id = 1')
					.get()
				if (existingMeta === undefined) {
					db.prepare(
						'INSERT INTO catalog_meta (id, schema_version, zone, seal_index_digest, pii_version, hygiene_version, signals_version, signal_mode, updated_at) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?)',
					).execute([
						DEFAULT_CATALOG_SCHEMA_VERSION,
						this.zone,
						FOUNDRY_ZERO_DIGEST,
						FOUNDRY_PII_VERSION,
						FOUNDRY_HYGIENE_VERSION,
						FOUNDRY_SIGNALS_VERSION,
						'full',
						new Date().toISOString(),
					])
				} else {
					const existingVersion = readSQLiteNumber(existingMeta, 'schema_version', -1)
					const existingZone = parseFoundryZoneValue(existingMeta['zone'])
					if (existingVersion !== DEFAULT_CATALOG_SCHEMA_VERSION || existingZone !== this.zone) {
						throw new FoundryError(
							`Catalog "${this.path}" metadata mismatch (zone=${existingZone}, version=${existingVersion}; expected zone=${this.zone}, version=${DEFAULT_CATALOG_SCHEMA_VERSION}).`,
							{ code: 'CATALOG' },
						)
					}
				}
			}
			this.#prepareStatements(db)
		} catch (error) {
			db.close()
			throw error
		}
	}

	/** Closes the underlying SQLite database connection safely. */
	close(): void {
		if (this.#session === undefined) return
		this.#session.database.close()
		this.#session = undefined
		this.#extra = undefined
	}

	/** Truncates WAL frames, vacuums, refreshes query statistics, and re-prepares cached statements. */
	compact(): void {
		const session = this.#ensureWritable()
		const checkpointRow = session.database.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()
		if (readSQLiteNumber(checkpointRow, 'busy', 1) !== 0) {
			throw new FoundryError(`Catalog "${this.path}" WAL checkpoint could not complete (busy).`, {
				code: 'CATALOG',
				context: { zone: this.zone, path: this.path },
			})
		}
		const journalRow = session.database.prepare('PRAGMA journal_mode = DELETE').get()
		if (
			this.path !== ':memory:' &&
			readSQLiteString(journalRow, 'journal_mode').toLowerCase() !== 'delete'
		) {
			throw new FoundryError(`Catalog "${this.path}" failed to switch journal_mode to DELETE.`, {
				code: 'CATALOG',
				context: { zone: this.zone, path: this.path },
			})
		}
		const freelist = readSQLiteNumber(
			session.database.prepare('PRAGMA freelist_count').get(),
			'freelist_count',
			1,
		)
		if (freelist > 0) {
			session.database.execute('VACUUM;')
		}
		session.database.execute('ANALYZE;')
		this.#prepareStatements(session.database)
	}

	/** Returns stored `catalog_meta` metadata validated against the schema version and zone. */
	meta(): CatalogMeta | undefined {
		const session = this.#ensureOpen()
		const row = session.statements.metadata.get()
		if (row === undefined) return undefined
		const schema = readSQLiteNumber(row, 'schema_version', -1)
		if (schema !== DEFAULT_CATALOG_SCHEMA_VERSION) {
			throw new FoundryError(
				`Catalog "${this.path}" schema_version ${schema} does not match ${DEFAULT_CATALOG_SCHEMA_VERSION}.`,
				{ code: 'CATALOG' },
			)
		}
		const mode = row['signal_mode']
		return Object.freeze({
			schema,
			zone: requireCatalogField(parseFoundryZoneValue(row['zone']), 'zone', row['zone']),
			seal: readSQLiteString(row, 'seal_index_digest'),
			versions: Object.freeze({
				pii: readSQLiteString(row, 'pii_version'),
				hygiene: readSQLiteString(row, 'hygiene_version'),
				signals: readSQLiteString(row, 'signals_version'),
			}),
			signals: requireCatalogField(isLakeSignalMode(mode) ? mode : undefined, 'signal mode', mode),
			updated: readSQLiteString(row, 'updated_at'),
		})
	}

	/** Updates the catalog seal snapshot digest, cleaner versions, and signal mode. */
	stamp(update: CatalogMetaUpdate): void {
		const { writable } = this.#ensureWritableStatements()
		const current = this.meta()
		writable.stampUpdate.execute([
			update.seal,
			update.versions?.pii ?? current?.versions.pii ?? FOUNDRY_PII_VERSION,
			update.versions?.hygiene ?? current?.versions.hygiene ?? FOUNDRY_HYGIENE_VERSION,
			update.versions?.signals ?? current?.versions.signals ?? FOUNDRY_SIGNALS_VERSION,
			update.signals ?? current?.signals ?? 'full',
			new Date().toISOString(),
		])
	}

	/** Retrieves one registered `LakeSource` by digest, if stored. */
	source(id: Digest): LakeSource | undefined {
		const session = this.#ensureOpen()
		const row = session.statements.source.get([id])
		return row === undefined ? undefined : rowToLakeSource(row)
	}

	/** Returns every registered `LakeSource` ordered deterministically by name and id. */
	sources(): readonly LakeSource[] {
		const extra = this.#ensureExtra()
		const rows = extra.sourcesAll.all()
		return Object.freeze(rows.map(rowToLakeSource))
	}

	/** Retrieves one registered `LakeShard` by shard id, if stored. */
	shard(id: string): LakeShard | undefined {
		const session = this.#ensureOpen()
		const row = session.statements.shard.get([id])
		return row === undefined ? undefined : rowToLakeShard(row)
	}

	/** Returns every registered `LakeShard` sorted by relative shard path and id. */
	shards(): readonly LakeShard[] {
		const extra = this.#ensureExtra()
		const rows = extra.shardsAll.all()
		return Object.freeze(rows.map(rowToLakeShard))
	}

	/** Retrieves one cataloged `LakeDocument` by record digest, if stored. */
	record(id: Digest): LakeDocument | undefined {
		const session = this.#ensureOpen()
		const row = session.statements.record.get([id])
		return row === undefined ? undefined : rowToLakeDocument(row)
	}

	/** Checks whether a record matches the given digest or, when supplied, content digest. */
	has(id: Digest, content?: Digest): boolean {
		const session = this.#ensureOpen()
		const extra = this.#ensureExtra()
		if (content === undefined) {
			return extra.hasId.get([id]) !== undefined
		}
		return session.statements.has.get([id, content]) !== undefined
	}

	/** Streams flat scalar record summaries across the catalog or a single shard ordered by `shard, line_number, byte_offset`. */
	*scan(shard?: string): IterableIterator<CatalogRecordSummary> {
		const extra = this.#ensureExtra()
		const rows = shard === undefined ? extra.scanAll.iterate() : extra.scanShard.iterate([shard])
		for (const row of rows) {
			const attribution = readSQLiteOptionalString(row, 'attribution')
			const tokenizer = readSQLiteOptionalString(row, 'tokenizer')
			const rawVerifier = row['verifier']
			const verifier =
				rawVerifier === undefined || rawVerifier === null
					? undefined
					: requireCatalogField(parseFoundryVerifierClass(rawVerifier), 'verifier', rawVerifier)
			yield Object.freeze({
				id: readSQLiteString(row, 'id'),
				source: readSQLiteString(row, 'source'),
				key: readSQLiteString(row, 'key'),
				cluster: readSQLiteString(row, 'cluster'),
				licence: readSQLiteString(row, 'licence'),
				evidence: readSQLiteString(row, 'evidence'),
				...(attribution === undefined ? {} : { attribution }),
				zone: requireCatalogField(parseFoundryZoneValue(row['zone']), 'zone', row['zone']),
				eligible: readSQLiteNumber(row, 'eligible') === 1,
				revoked: readSQLiteNumber(row, 'revoked') === 1,
				seal: readSQLiteString(row, 'seal_digest'),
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
				origin: requireCatalogField(
					parseFoundryOriginValue(row['origin']),
					'origin',
					row['origin'],
				),
				...(verifier === undefined || verifier === 'none' ? {} : { verifier }),
				generator: readSQLiteString(row, 'generator'),
				content: readSQLiteString(row, 'content_sha256'),
				parent: readSQLiteString(row, 'parent_sha256'),
				signature: readSQLiteString(row, 'table_signature'),
				shard: readSQLiteString(row, 'shard'),
				line: readSQLiteNumber(row, 'line_number'),
				offset: readSQLiteNumber(row, 'byte_offset'),
				length: readSQLiteNumber(row, 'byte_length'),
				characters: readSQLiteNumber(row, 'char_count'),
				chunk: Object.freeze({
					index: readSQLiteNumber(row, 'chunk_index'),
					count: readSQLiteNumber(row, 'chunk_count'),
				}),
				tokens: readSQLiteNumber(row, 'token_count'),
				...(tokenizer === undefined ? {} : { tokenizer }),
				tables: readSQLiteNumber(row, 'table_count'),
				pii: readSQLiteNumber(row, 'pii_replacements'),
			})
		}
	}

	/** Queries cataloged documents matching typed axis filters within the open zone. */
	query(filter: CatalogQuery): readonly LakeDocument[] {
		const session = this.#ensureOpen()
		const built = buildCatalogQuerySQL(filter, this.zone)
		const rows = session.database.prepare(built.sql).all(built.params)
		return Object.freeze(rows.map(rowToLakeDocument))
	}

	/** Lazily streams matching cataloged documents without materializing all rows in heap memory. */
	*iterate(filter: CatalogQuery): IterableIterator<LakeDocument> {
		const session = this.#ensureOpen()
		const built = buildCatalogQuerySQL(filter, this.zone)
		for (const row of session.database.prepare(built.sql).iterate(built.params)) {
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
		const { session, writable } = this.#ensureWritableStatements()
		const insertedIds = new Set<string>()

		const summary = session.database.transact(() => {
			for (const src of batch.sources) {
				if (writable.findSource.get([src.id]) !== undefined) continue
				writable.insertSource.execute([
					src.id,
					src.name,
					src.locator,
					src.digest,
					src.date,
					src.publisher,
					src.licence,
					src.evidence,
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
				writable.upsertShard.execute([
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
				const document = batch.documents[idx]
				if (document === undefined) continue
				if (document.zone !== this.zone) {
					throw new FoundryError(
						`Refused cross-zone document "${document.id}" (${document.zone}) into "${this.zone}" catalog.`,
						{ code: 'CATALOG', context: { zone: this.zone, documentZone: document.zone } },
					)
				}
				const res = writable.insertRecord.execute([
					document.id,
					document.parent ?? null,
					document.source,
					document.key,
					document.cluster,
					document.licence,
					document.evidence,
					document.proof,
					document.attribution ?? null,
					document.zone,
					document.eligible ? 1 : 0,
					document.tier,
					document.revoked ? 1 : 0,
					document.seal.verified ? 1 : 0,
					document.seal.digest,
					document.seal.date,
					document.taxonomy.category,
					document.taxonomy.domain,
					document.taxonomy.subdomain,
					document.taxonomy.language,
					document.taxonomy.modality,
					document.taxonomy.structure,
					document.taxonomy.format,
					document.taxonomy.origin,
					document.taxonomy.verifier ?? 'none',
					document.taxonomy.generator,
					document.hygiene.status,
					document.hygiene.total,
					document.hygiene.score,
					document.pii.scrubbed ? 1 : 0,
					document.pii.replacements,
					document.metrics.declarations,
					document.metrics.tables,
					document.metrics.grouped,
					document.metrics.unreadable,
					document.metrics.foreign,
					document.metrics.coverage ?? null,
					document.signals.numeric ? 1 : 0,
					document.signals.threshold ? 1 : 0,
					document.signals.worked ? 1 : 0,
					document.signals.density,
					document.digests.content,
					document.digests.parent,
					document.digests.signature,
					document.location.shard,
					document.location.line,
					document.location.offset,
					document.location.length,
					document.location.characters,
					document.chunk.index,
					document.chunk.count,
					document.tokens.count,
					document.tokens.mode,
					document.tokens.tokenizer ?? null,
					document.tokens.bucket,
					document.sample,
				])
				const added = res.changes > 0
				if (added) insertedIds.add(document.id)
				inserted += added ? 1 : 0
				skipped += added ? 0 : 1
			}
			for (const entry of batch.counts ?? []) {
				if (!insertedIds.has(entry.record)) continue
				writable.insertTokenCount.execute([entry.record, entry.tokenizer, entry.tokens, entry.date])
			}
			return Object.freeze({ inserted, skipped })
		})

		return summary
	}

	/** Reads recorded quarantine failure events from the catalog up to `limit`. */
	quarantines(limit = 1000): readonly CatalogQuarantine[] {
		const extra = this.#ensureExtra()
		if (!isSafeInteger(limit) || limit < 1 || limit > DEFAULT_CATALOG_BATCH_LIMIT) {
			throw new FoundryError('CatalogStore.quarantines() limit must be a positive safe integer.', {
				code: 'CATALOG',
			})
		}
		const rows = extra.quarantinesList.all([limit])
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
		const { session, writable } = this.#ensureWritableStatements()
		if (this.zone !== 'stress') {
			throw new FoundryError(
				`Refused writing quarantine events into non-stress "${this.zone}" catalog.`,
				{ code: 'CATALOG', context: { zone: this.zone } },
			)
		}
		if (events.length === 0) return 0
		session.database.transact(() => {
			for (const event of events) {
				writable.insertQuarantine.execute([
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
		if (session.statements.record.get([tombstone.record]) === undefined) {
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
		const res = session.statements.tombstone.execute([
			tombstone.record,
			validCause,
			tombstone.evidence,
			tombstone.date,
		])
		return res.changes > 0
	}

	/** Summarizes active, revoked, token, table, shard, and licence statistics using stored zone metadata. */
	stats(): CatalogStats {
		const extra = this.#ensureExtra()
		const currentMeta = this.meta()
		if (currentMeta === undefined) {
			throw new FoundryError(`Catalog "${this.path}" is missing catalog_meta metadata.`, {
				code: 'CATALOG',
			})
		}
		const shardRow = extra.shardCount.get()
		const groupedRows = extra.statsGrouped.all()
		const totals = { rows: 0, revoked: 0, tokens: 0, tables: 0 }
		const licences: CatalogLicenceStat[] = []
		for (const entry of groupedRows) {
			totals.rows += readSQLiteNumber(entry, 'total_rows')
			totals.revoked += readSQLiteNumber(entry, 'revoked_rows')
			const activeRows = readSQLiteNumber(entry, 'active_rows')
			const activeTokens = readSQLiteNumber(entry, 'active_tokens')
			const activeTables = readSQLiteNumber(entry, 'active_tables')
			totals.tokens += activeTokens
			totals.tables += activeTables
			if (activeRows > 0) {
				licences.push(
					Object.freeze({
						licence: readSQLiteString(entry, 'licence'),
						rows: activeRows,
						tokens: activeTokens,
						tables: activeTables,
					}),
				)
			}
		}
		return Object.freeze({
			zone: currentMeta.zone,
			seal: currentMeta.seal,
			rows: totals.rows,
			revoked: totals.revoked,
			tokens: totals.tokens,
			tables: totals.tables,
			shards: readSQLiteNumber(shardRow, 'shards'),
			licences: Object.freeze(licences),
		})
	}

	#expectedSchemaRows(): ReadonlyArray<{
		readonly type: string
		readonly name: string
		readonly tbl: string
		readonly sql: string
	}> {
		const cached = CatalogStore.#SCHEMA_CACHE.get(this.zone)
		if (cached !== undefined) return cached
		const refDB = createSQLiteDatabase({ path: ':memory:' })
		refDB.connect()
		try {
			refDB.execute(buildZoneCatalogDDL(this.zone))
			const rows = Object.freeze(
				refDB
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
					),
			)
			CatalogStore.#SCHEMA_CACHE.set(this.zone, rows)
			return rows
		} finally {
			refDB.close()
		}
	}

	#prepareStatements(db: SQLiteDatabaseInterface): void {
		const session: CatalogStoreSession = Object.freeze({
			database: db,
			statements: Object.freeze({
				metadata: db.prepare('SELECT * FROM catalog_meta WHERE id = 1'),
				source: db.prepare('SELECT * FROM sources WHERE id = ?'),
				shard: db.prepare('SELECT * FROM shards WHERE id = ?'),
				record: db.prepare('SELECT * FROM records WHERE id = ?'),
				has: db.prepare(
					'SELECT 1 AS present FROM records WHERE id = ? OR content_sha256 = ? LIMIT 1',
				),
				tombstone: db.prepare(
					'INSERT INTO tombstones (record, revocation, evidence, date) VALUES (?, ?, ?, ?)',
				),
			}),
		})
		const scanColumns =
			'id, source, key, cluster, licence, evidence, attribution, zone, eligible, revoked, seal_digest, category, domain, subdomain, language, modality, structure, format, origin, verifier, generator, content_sha256, parent_sha256, table_signature, shard, line_number, byte_offset, byte_length, char_count, chunk_index, chunk_count, token_count, tokenizer, table_count, pii_replacements'
		const writable = this.#readonly
			? undefined
			: Object.freeze({
					stampUpdate: db.prepare(
						'UPDATE catalog_meta SET seal_index_digest = ?, pii_version = ?, hygiene_version = ?, signals_version = ?, signal_mode = ?, updated_at = ? WHERE id = 1',
					),
					findSource: db.prepare('SELECT 1 AS hit FROM sources WHERE id = ?'),
					insertSource: db.prepare(
						'INSERT INTO sources (id, name, locator, digest, date, publisher, licence, evidence, attribution, compilation, verified) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
					),
					upsertShard: db.prepare(
						'INSERT INTO shards (id, release, zone, path, compression, rows, bytes_raw, bytes_compressed, sha256_raw, sha256_compressed, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET release = excluded.release, zone = excluded.zone, path = excluded.path, compression = excluded.compression, rows = excluded.rows, bytes_raw = excluded.bytes_raw, bytes_compressed = excluded.bytes_compressed, sha256_raw = excluded.sha256_raw, sha256_compressed = excluded.sha256_compressed, created = excluded.created',
					),
					insertRecord: db.prepare(
						'INSERT INTO records (id, parent, source, key, cluster, licence, evidence, proof, attribution, zone, eligible, tier, revoked, seal_verified, seal_digest, seal_date, category, domain, subdomain, language, modality, structure, format, origin, verifier, generator, hygiene_status, hygiene_total, quality_score, pii_scrubbed, pii_replacements, decl_count, table_count, grouped_count, unreadable_count, foreign_count, interpret_coverage, signal_numeric, signal_threshold, signal_worked, density, content_sha256, parent_sha256, table_signature, shard, line_number, byte_offset, byte_length, char_count, chunk_index, chunk_count, token_count, token_mode, tokenizer, token_bucket, sample_key) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING',
					),
					insertTokenCount: db.prepare(
						'INSERT OR REPLACE INTO record_token_counts (record, tokenizer, tokens, date) VALUES (?, ?, ?, ?)',
					),
					insertQuarantine: db.prepare(
						'INSERT INTO quarantine_events (item_key, source, format, stage, reason, detail, date) VALUES (?, ?, ?, ?, ?, ?, ?)',
					),
				})
		const extra = Object.freeze({
			hasId: db.prepare('SELECT 1 AS present FROM records WHERE id = ? LIMIT 1'),
			scanAll: db.prepare(
				`SELECT ${scanColumns} FROM records ORDER BY shard ASC, line_number ASC, byte_offset ASC`,
			),
			scanShard: db.prepare(
				`SELECT ${scanColumns} FROM records WHERE shard = ? ORDER BY line_number ASC, byte_offset ASC`,
			),
			sourcesAll: db.prepare('SELECT * FROM sources ORDER BY name ASC, id ASC'),
			shardsAll: db.prepare('SELECT * FROM shards ORDER BY path ASC, id ASC'),
			shardCount: db.prepare('SELECT COUNT(*) AS shards FROM shards'),
			statsGrouped: db.prepare(
				'SELECT licence, COUNT(*) AS total_rows, SUM(CASE WHEN revoked = 1 THEN 1 ELSE 0 END) AS revoked_rows, SUM(CASE WHEN revoked = 0 THEN 1 ELSE 0 END) AS active_rows, COALESCE(SUM(CASE WHEN revoked = 0 THEN token_count ELSE 0 END), 0) AS active_tokens, COALESCE(SUM(CASE WHEN revoked = 0 THEN table_count ELSE 0 END), 0) AS active_tables FROM records GROUP BY licence ORDER BY active_tokens DESC',
			),
			quarantinesList: db.prepare('SELECT * FROM quarantine_events ORDER BY event_id DESC LIMIT ?'),
			...(writable === undefined ? {} : { writable }),
		})
		this.#session = session
		this.#extra = extra
	}

	#ensureExtra(): {
		readonly hasId: SQLiteStatementInterface
		readonly scanAll: SQLiteStatementInterface
		readonly scanShard: SQLiteStatementInterface
		readonly sourcesAll: SQLiteStatementInterface
		readonly shardsAll: SQLiteStatementInterface
		readonly shardCount: SQLiteStatementInterface
		readonly statsGrouped: SQLiteStatementInterface
		readonly quarantinesList: SQLiteStatementInterface
		readonly writable?: {
			readonly stampUpdate: SQLiteStatementInterface
			readonly findSource: SQLiteStatementInterface
			readonly insertSource: SQLiteStatementInterface
			readonly upsertShard: SQLiteStatementInterface
			readonly insertRecord: SQLiteStatementInterface
			readonly insertTokenCount: SQLiteStatementInterface
			readonly insertQuarantine: SQLiteStatementInterface
		}
	} {
		this.#ensureOpen()
		if (this.#extra === undefined) {
			throw new FoundryError(`Catalog "${this.path}" failed to initialize prepared statements.`, {
				code: 'CATALOG',
			})
		}
		return this.#extra
	}

	#ensureWritableStatements(): {
		readonly session: CatalogStoreSession
		readonly writable: {
			readonly stampUpdate: SQLiteStatementInterface
			readonly findSource: SQLiteStatementInterface
			readonly insertSource: SQLiteStatementInterface
			readonly upsertShard: SQLiteStatementInterface
			readonly insertRecord: SQLiteStatementInterface
			readonly insertTokenCount: SQLiteStatementInterface
			readonly insertQuarantine: SQLiteStatementInterface
		}
	} {
		const session = this.#ensureWritable()
		const extra = this.#ensureExtra()
		if (extra.writable === undefined) {
			throw new FoundryError(`Catalog "${this.path}" failed to prepare writable statements.`, {
				code: 'CATALOG',
			})
		}
		return { session, writable: extra.writable }
	}

	#ensureOpen(): CatalogStoreSession {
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

	#ensureWritable(): CatalogStoreSession {
		if (this.#readonly) {
			throw new FoundryError(`Catalog "${this.path}" is opened readonly.`, {
				code: 'CATALOG',
				context: { zone: this.zone, path: this.path },
			})
		}
		return this.#ensureOpen()
	}
}
