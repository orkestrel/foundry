import type { Digest } from '@orkestrel/infer'
import type {
	SQLiteDatabaseInterface,
	SQLiteRow,
	SQLiteStatementInterface,
} from '@orkestrel/sqlite'
import type { LakeLicenceProof } from '@src/core'
import type {
	CatalogQuarantine,
	RecleanDocumentInput,
	RecleanScratchIndexInterface,
	RecleanScratchSummary,
} from '../types.js'
import { isString } from '@orkestrel/contract'
import { createSQLiteDatabase } from '@orkestrel/sqlite'
import { FoundryError } from '@src/core'
import { readSQLiteNumber, readSQLiteString, requireCatalogField } from '../helpers.js'
import { parseLakeLicenceProof, parseLakeSourceFormatValue } from '../parsers.js'

/**
 * Tracks prior-release document lineage, comparison diffs, and carried revocations in scratch SQLite.
 *
 * @example
 * ```ts
 * import { RecleanScratchIndex } from './RecleanScratchIndex.js'
 *
 * const index = new RecleanScratchIndex('/tmp/reclean-scratch.sqlite')
 * index.close()
 * ```
 */
export class RecleanScratchIndex implements RecleanScratchIndexInterface {
	readonly #db: SQLiteDatabaseInterface
	readonly #stmtInsert: SQLiteStatementInterface
	readonly #stmtLookup: SQLiteStatementInterface
	readonly #stmtMark: SQLiteStatementInterface
	readonly #stmtTally: SQLiteStatementInterface
	readonly #stmtCompareUpdate: SQLiteStatementInterface
	readonly #stmtReadStats: SQLiteStatementInterface
	readonly #stmtInsertQuarantine: SQLiteStatementInterface
	readonly #stmtCountQuarantine: SQLiteStatementInterface
	readonly #stmtIterQuarantine: SQLiteStatementInterface

	/** Opens or creates the scratch SQLite tables backing immutable release recleaning. */
	constructor(scratchDBPath: string) {
		if (
			!isString(scratchDBPath) ||
			scratchDBPath.trim().length === 0 ||
			scratchDBPath.includes('\0')
		) {
			throw new FoundryError('Reclean scratch index requires a non-empty SQLite path.', {
				code: 'CATALOG',
			})
		}
		this.#db = createSQLiteDatabase({ path: scratchDBPath })
		this.#db.connect()
		this.#db.execute(`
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
			CREATE TABLE IF NOT EXISTS carried_revocations (
				seq INTEGER PRIMARY KEY AUTOINCREMENT,
				record_key TEXT NOT NULL,
				source_name TEXT NOT NULL,
				format TEXT,
				stage TEXT NOT NULL,
				reason TEXT NOT NULL,
				detail TEXT,
				occurred_at TEXT NOT NULL
			) STRICT;
			CREATE TABLE IF NOT EXISTS reclean_stats (
				id INTEGER PRIMARY KEY CHECK (id = 1),
				scanned INTEGER NOT NULL,
				tokens INTEGER NOT NULL,
				retained INTEGER NOT NULL,
				updated INTEGER NOT NULL,
				promoted INTEGER NOT NULL,
				table_changes INTEGER NOT NULL,
				pii_changes INTEGER NOT NULL
			) WITHOUT ROWID, STRICT;
			INSERT OR IGNORE INTO reclean_stats (id, scanned, tokens, retained, updated, promoted, table_changes, pii_changes) VALUES (1, 0, 0, 0, 0, 0, 0, 0);
		`)
		this.#stmtInsert = this.#db.prepare(
			'INSERT OR IGNORE INTO prev_records (id, source_id, proof, subdomain, content_sha256, table_count, revoked) VALUES (?, ?, ?, ?, ?, ?, ?)',
		)
		this.#stmtLookup = this.#db.prepare(
			'SELECT source_id, proof, subdomain, content_sha256, table_count, revoked FROM prev_records WHERE id = ?',
		)
		this.#stmtMark = this.#db.prepare('UPDATE prev_records SET seen_new = 1 WHERE id = ?')
		this.#stmtTally = this.#db.prepare(
			'UPDATE reclean_stats SET scanned = scanned + ?, tokens = tokens + ? WHERE id = 1',
		)
		this.#stmtCompareUpdate = this.#db.prepare(
			'UPDATE reclean_stats SET retained = retained + ?, updated = updated + ?, promoted = promoted + ?, table_changes = table_changes + ?, pii_changes = pii_changes + ? WHERE id = 1',
		)
		this.#stmtReadStats = this.#db.prepare(
			'SELECT scanned, tokens, retained, updated, promoted, table_changes, pii_changes FROM reclean_stats WHERE id = 1',
		)
		this.#stmtInsertQuarantine = this.#db.prepare(
			'INSERT INTO carried_revocations (record_key, source_name, format, stage, reason, detail, occurred_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
		)
		this.#stmtCountQuarantine = this.#db.prepare('SELECT COUNT(*) AS cnt FROM carried_revocations')
		this.#stmtIterQuarantine = this.#db.prepare(
			'SELECT record_key, source_name, format, stage, reason, detail, occurred_at FROM carried_revocations ORDER BY seq ASC',
		)
	}

	/** Returns the number of carried revocation events accumulated in scratch storage. */
	get revoked(): number {
		return readSQLiteNumber(this.#stmtCountQuarantine.get(), 'cnt')
	}

	/** Returns the cumulative scanned document count across source shards. */
	get scanned(): number {
		return readSQLiteNumber(this.#stmtReadStats.get(), 'scanned')
	}

	/** Returns the cumulative scanned token count across source shards. */
	get tokens(): number {
		return readSQLiteNumber(this.#stmtReadStats.get(), 'tokens')
	}

	/** Inserts prior-release document metadata rows into scratch storage. */
	add(
		rows: ReadonlyArray<{
			readonly id: Digest
			readonly source: Digest
			readonly proof: LakeLicenceProof
			readonly subdomain: string
			readonly content: Digest
			readonly tables: number
			readonly revoked: boolean
		}>,
	): void {
		this.#db.transact(() => {
			for (const row of rows) {
				this.#stmtInsert.execute([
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
	}

	/** Retrieves stored prior-release metadata for one document digest. */
	lookup(id: Digest):
		| {
				readonly source: Digest
				readonly proof: LakeLicenceProof
				readonly subdomain: string
				readonly content: Digest
				readonly tables: number
				readonly revoked: boolean
		  }
		| undefined {
		const row = this.#stmtLookup.get([id])
		if (row === undefined) return undefined
		return Object.freeze({
			source: readSQLiteString(row, 'source_id'),
			proof: requireCatalogField(
				parseLakeLicenceProof(row['proof']),
				'licence proof',
				row['proof'],
			),
			subdomain: readSQLiteString(row, 'subdomain'),
			content: readSQLiteString(row, 'content_sha256'),
			tables: readSQLiteNumber(row, 'table_count'),
			revoked: readSQLiteNumber(row, 'revoked') === 1,
		})
	}

	/** Marks one prior document digest as visited during reclean comparison. */
	mark(id: Digest): void {
		this.#stmtMark.execute([id])
	}

	/** Accumulates scanned row and token tallies in scratch storage. */
	tally(scannedCount: number, tokensCount: number): void {
		this.#stmtTally.execute([scannedCount, tokensCount])
	}

	/** Records one target-release comparison outcome in scratch storage. */
	compare(record: RecleanDocumentInput): void {
		this.#db.transact(() => {
			const prev = this.#stmtLookup.get([record.id])
			const piiAdd = record.pii > 0 ? record.pii : 0
			if (prev === undefined || readSQLiteNumber(prev, 'revoked') === 1) {
				this.#stmtCompareUpdate.execute([0, 0, 1, 0, piiAdd])
				return
			}
			this.#stmtMark.execute([record.id])
			const sameContent = readSQLiteString(prev, 'content_sha256') === record.content
			const tablesChanged = readSQLiteNumber(prev, 'table_count') !== record.tables ? 1 : 0
			this.#stmtCompareUpdate.execute([
				sameContent ? 1 : 0,
				sameContent ? 0 : 1,
				0,
				tablesChanged,
				piiAdd,
			])
		})
	}

	/** Summarizes comparison outcomes and carried PII replacements across the target release. */
	summary(): RecleanScratchSummary {
		const row = this.#stmtReadStats.get()
		return Object.freeze({
			retained: readSQLiteNumber(row, 'retained'),
			updated: readSQLiteNumber(row, 'updated'),
			promoted: readSQLiteNumber(row, 'promoted'),
			changes: Object.freeze({
				tables: readSQLiteNumber(row, 'table_changes'),
				pii: readSQLiteNumber(row, 'pii_changes'),
			}),
		})
	}

	/** Stores carried revocation events out-of-core in scratch SQLite. */
	quarantine(events: readonly CatalogQuarantine[]): void {
		if (events.length === 0) return
		this.#db.transact(() => {
			for (const event of events) {
				this.#stmtInsertQuarantine.execute([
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
	}

	/** Streams stored carried revocation events in bounded batches. */
	*quarantines(batchSize: number): IterableIterator<readonly CatalogQuarantine[]> {
		const size = Math.max(1, Math.floor(batchSize))
		const iter = this.#stmtIterQuarantine.iterate()[Symbol.iterator]()
		while (true) {
			const rows = this.#takeNextQuarantineRows(iter, size)
			if (rows.length === 0) break
			yield rows.map((row) => {
				const rawFormat = row['format']
				const rawDetail = row['detail']
				const format =
					typeof rawFormat === 'string' && rawFormat.length > 0
						? requireCatalogField(parseLakeSourceFormatValue(rawFormat), 'source format', rawFormat)
						: undefined
				return Object.freeze({
					key: readSQLiteString(row, 'record_key'),
					source: readSQLiteString(row, 'source_name'),
					...(format === undefined ? {} : { format }),
					stage: readSQLiteString(row, 'stage'),
					reason: readSQLiteString(row, 'reason'),
					...(typeof rawDetail === 'string' ? { detail: rawDetail } : {}),
					date: readSQLiteString(row, 'occurred_at'),
				})
			})
		}
	}

	/** Releases the temporary reclean scratch SQLite database. */
	close(): void {
		this.#db.close()
	}

	#takeNextQuarantineRows(iterator: Iterator<SQLiteRow>, limit: number): readonly SQLiteRow[] {
		const batch: SQLiteRow[] = []
		while (batch.length < limit) {
			const step = iterator.next()
			if (step.done) break
			batch.push(step.value)
		}
		return batch
	}
}
