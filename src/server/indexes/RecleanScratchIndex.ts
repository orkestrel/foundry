import type { Digest } from '@orkestrel/infer'
import type { SQLiteDatabaseInterface, SQLiteStatementInterface } from '@orkestrel/sqlite'
import type { LakeLicenceProof } from '@src/core'
import type {
	CatalogQuarantine,
	RecleanDocumentInput,
	RecleanScratchIndexInterface,
	RecleanScratchSummary,
} from '../types.js'
import { isString } from '@orkestrel/contract'
import { createSQLiteDatabase } from '@orkestrel/sqlite'
import { FOUNDRY_DIGEST_PATTERN, FoundryError } from '@src/core'
import { FOUNDRY_SCRATCH_CACHE_KB } from '../constants.js'
import {
	readSQLiteNumber,
	readSQLiteString,
	requireCatalogField,
	takeIteratorBatch,
} from '../helpers.js'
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
	readonly #stmtInsertQuarantine: SQLiteStatementInterface
	readonly #stmtIterQuarantine: SQLiteStatementInterface
	#scanned = 0
	#tokens = 0
	#retained = 0
	#updated = 0
	#promoted = 0
	#tableChanges = 0
	#piiChanges = 0
	#revokedCount = 0
	#closed = false

	/** Opens or creates the scratch SQLite tables backing immutable release recleaning. */
	constructor(scratchDBPath: string) {
		if (
			!isString(scratchDBPath) ||
			scratchDBPath.trim().length === 0 ||
			/\p{Cc}/u.test(scratchDBPath)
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
			PRAGMA cache_size = ${String(FOUNDRY_SCRATCH_CACHE_KB)};
			PRAGMA mmap_size = 0;
			PRAGMA locking_mode = EXCLUSIVE;
			CREATE TABLE IF NOT EXISTS prev_records (
				id BLOB PRIMARY KEY,
				source_id BLOB NOT NULL,
				proof TEXT NOT NULL,
				subdomain TEXT NOT NULL,
				content_sha256 BLOB NOT NULL,
				table_count INTEGER NOT NULL,
				revoked INTEGER NOT NULL
			) WITHOUT ROWID, STRICT;
			CREATE TABLE IF NOT EXISTS carried_revocations (
				seq INTEGER PRIMARY KEY,
				record_key TEXT NOT NULL,
				source_name TEXT NOT NULL,
				format TEXT,
				stage TEXT NOT NULL,
				reason TEXT NOT NULL,
				detail TEXT,
				occurred_at TEXT NOT NULL
			) STRICT;
		`)
		this.#stmtInsert = this.#db.prepare(
			'INSERT OR IGNORE INTO prev_records (id, source_id, proof, subdomain, content_sha256, table_count, revoked) VALUES (?, ?, ?, ?, ?, ?, ?)',
		)
		this.#stmtLookup = this.#db.prepare(
			'SELECT source_id, proof, subdomain, content_sha256, table_count, revoked FROM prev_records WHERE id = ?',
		)
		this.#stmtInsertQuarantine = this.#db.prepare(
			'INSERT INTO carried_revocations (record_key, source_name, format, stage, reason, detail, occurred_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
		)
		this.#stmtIterQuarantine = this.#db.prepare(
			'SELECT record_key, source_name, format, stage, reason, detail, occurred_at FROM carried_revocations ORDER BY seq ASC',
		)
		this.#revokedCount = readSQLiteNumber(
			this.#db.prepare('SELECT COUNT(*) AS cnt FROM carried_revocations').get(),
			'cnt',
		)
	}

	/** Returns the number of carried revocation events accumulated in scratch storage. */
	get revoked(): number {
		this.#assertOpen()
		return this.#revokedCount
	}

	/** Returns the cumulative scanned document count across source shards. */
	get scanned(): number {
		this.#assertOpen()
		return this.#scanned
	}

	/** Returns the cumulative scanned token count across source shards. */
	get tokens(): number {
		this.#assertOpen()
		return this.#tokens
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
		this.#assertOpen()
		this.#db.transact(() => {
			for (const row of rows) {
				this.#stmtInsert.execute([
					this.#encodeDigest(row.id),
					this.#encodeDigest(row.source),
					row.proof,
					row.subdomain,
					this.#encodeDigest(row.content),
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
		this.#assertOpen()
		const row = this.#stmtLookup.get([this.#encodeDigest(id)])
		if (row === undefined) return undefined
		return Object.freeze({
			source: this.#decodeDigest(row['source_id']),
			proof: requireCatalogField(
				parseLakeLicenceProof(row['proof']),
				'licence proof',
				row['proof'],
			),
			subdomain: readSQLiteString(row, 'subdomain'),
			content: this.#decodeDigest(row['content_sha256']),
			tables: readSQLiteNumber(row, 'table_count'),
			revoked: readSQLiteNumber(row, 'revoked') === 1,
		})
	}

	/** Accepts prior document visit notifications as a no-op because visited flags are unqueried. */
	mark(_id: Digest): void {
		this.#assertOpen()
	}

	/** Accumulates scanned row and token tallies in scratch storage. */
	tally(scannedCount: number, tokensCount: number): void {
		this.#assertOpen()
		this.#scanned += scannedCount
		this.#tokens += tokensCount
	}

	/** Records one target-release comparison outcome in scratch storage. */
	compare(record: RecleanDocumentInput): void {
		this.#assertOpen()
		const prev = this.#stmtLookup.get([this.#encodeDigest(record.id)])
		const piiAdd = record.pii > 0 ? record.pii : 0
		if (prev === undefined || readSQLiteNumber(prev, 'revoked') === 1) {
			this.#promoted += 1
			this.#piiChanges += piiAdd
			return
		}
		const sameContent = this.#decodeDigest(prev['content_sha256']) === record.content
		if (sameContent) {
			this.#retained += 1
		} else {
			this.#updated += 1
		}
		if (readSQLiteNumber(prev, 'table_count') !== record.tables) {
			this.#tableChanges += 1
		}
		this.#piiChanges += piiAdd
	}

	/** Summarizes comparison outcomes and carried PII replacements across the target release. */
	summary(): RecleanScratchSummary {
		this.#assertOpen()
		return Object.freeze({
			retained: this.#retained,
			updated: this.#updated,
			promoted: this.#promoted,
			changes: Object.freeze({
				tables: this.#tableChanges,
				pii: this.#piiChanges,
			}),
		})
	}

	/** Stores carried revocation events out-of-core in scratch SQLite. */
	quarantine(events: readonly CatalogQuarantine[]): void {
		this.#assertOpen()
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
		this.#revokedCount += events.length
	}

	/** Streams stored carried revocation events in bounded batches. */
	*quarantines(batchSize: number): IterableIterator<readonly CatalogQuarantine[]> {
		this.#assertOpen()
		const size = Math.max(1, Math.floor(batchSize))
		const iter = this.#stmtIterQuarantine.iterate()[Symbol.iterator]()
		while (true) {
			const rows = takeIteratorBatch(iter, size)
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
		if (this.#closed) return
		this.#closed = true
		this.#db.close()
	}

	#assertOpen(): void {
		if (this.#closed) {
			throw new FoundryError('RecleanScratchIndex is closed.', { code: 'CATALOG' })
		}
	}

	#encodeDigest(hex: string): Buffer {
		return FOUNDRY_DIGEST_PATTERN.test(hex) ? Buffer.from(hex, 'hex') : Buffer.from(hex, 'utf8')
	}

	#decodeDigest(val: unknown): string {
		if (val instanceof Uint8Array) {
			return val.byteLength === 32
				? Buffer.from(val.buffer, val.byteOffset, val.byteLength).toString('hex')
				: Buffer.from(val.buffer, val.byteOffset, val.byteLength).toString('utf8')
		}
		return isString(val) ? val : ''
	}
}
