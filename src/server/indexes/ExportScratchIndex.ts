import type { Digest } from '@orkestrel/infer'
import type { SQLiteDatabaseInterface, SQLiteStatementInterface } from '@orkestrel/sqlite'
import type { ExportScratchIndexInterface } from '../types.js'
import { isString } from '@orkestrel/contract'
import { createSQLiteDatabase } from '@orkestrel/sqlite'
import { FOUNDRY_DIGEST_PATTERN, FoundryError } from '@src/core'
import { FOUNDRY_SCRATCH_CACHE_KB } from '../constants.js'
import { readSQLiteNumber, readSQLiteString } from '../helpers.js'

/**
 * Ranks sovereign curriculum export candidates out-of-core in scratch SQLite and tracks budget selection.
 *
 * @example
 * ```ts
 * import { ExportScratchIndex } from './ExportScratchIndex.js'
 *
 * const index = new ExportScratchIndex('/tmp/export-scratch.sqlite')
 * index.close()
 * ```
 */
export class ExportScratchIndex implements ExportScratchIndexInterface {
	readonly #db: SQLiteDatabaseInterface
	readonly #stmtInsertCandidate: SQLiteStatementInterface
	readonly #stmtIterOrdered: SQLiteStatementInterface
	readonly #stmtInsertSelected: SQLiteStatementInterface
	readonly #stmtClearSelected: SQLiteStatementInterface
	readonly #stmtListShards: SQLiteStatementInterface
	readonly #stmtLookupSelected: SQLiteStatementInterface
	#writtenRows = 0
	#writtenTokens = 0
	#matched = 0
	#closed = false

	/** Opens or creates the scratch SQLite tables backing ranked export selection. */
	constructor(scratchDBPath: string) {
		if (
			!isString(scratchDBPath) ||
			scratchDBPath.trim().length === 0 ||
			/\p{Cc}/u.test(scratchDBPath)
		) {
			throw new FoundryError('Export scratch index requires a non-empty SQLite path.', {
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
			CREATE TABLE IF NOT EXISTS candidates (
				rank TEXT NOT NULL,
				id BLOB NOT NULL,
				shard TEXT NOT NULL,
				tokens INTEGER NOT NULL,
				content_sha256 BLOB NOT NULL,
				licence TEXT NOT NULL,
				PRIMARY KEY (rank, id)
			) WITHOUT ROWID, STRICT;
			CREATE TABLE IF NOT EXISTS selected_docs (
				id BLOB PRIMARY KEY,
				shard TEXT NOT NULL,
				tokens INTEGER NOT NULL,
				content_sha256 BLOB NOT NULL,
				licence TEXT NOT NULL
			) WITHOUT ROWID, STRICT;
			CREATE INDEX IF NOT EXISTS idx_selected_docs_shard ON selected_docs (shard);
		`)
		this.#stmtInsertCandidate = this.#db.prepare(
			'INSERT OR IGNORE INTO candidates (rank, id, shard, tokens, content_sha256, licence) VALUES (?, ?, ?, ?, ?, ?)',
		)
		this.#stmtIterOrdered = this.#db.prepare(
			'SELECT id, shard, tokens, content_sha256, licence FROM candidates ORDER BY rank ASC, id ASC',
		)
		this.#stmtInsertSelected = this.#db.prepare(
			'INSERT OR IGNORE INTO selected_docs (id, shard, tokens, content_sha256, licence) VALUES (?, ?, ?, ?, ?)',
		)
		this.#stmtClearSelected = this.#db.prepare('DELETE FROM selected_docs')
		this.#stmtListShards = this.#db.prepare(
			'SELECT DISTINCT shard FROM selected_docs ORDER BY shard ASC',
		)
		this.#stmtLookupSelected = this.#db.prepare(
			'SELECT content_sha256, tokens, licence FROM selected_docs WHERE id = ?',
		)
	}

	/** Returns cumulative row and token tallies written to the export output stream. */
	get written(): { readonly rows: number; readonly tokens: number } {
		this.#assertOpen()
		return Object.freeze({
			rows: this.#writtenRows,
			tokens: this.#writtenTokens,
		})
	}

	/** Returns the count of distinct catalog-selected rows matched during export streaming. */
	get matched(): number {
		this.#assertOpen()
		return this.#matched
	}

	/** Inserts deterministic ranked candidate export rows into scratch storage. */
	add(
		rows: ReadonlyArray<{
			readonly rank: string
			readonly id: Digest
			readonly shard: string
			readonly tokens: number
			readonly content: Digest
			readonly licence: string
		}>,
	): void {
		this.#assertOpen()
		this.#db.transact(() => {
			for (const row of rows) {
				this.#stmtInsertCandidate.execute([
					row.rank,
					this.#encodeDigest(row.id),
					row.shard,
					row.tokens,
					this.#encodeDigest(row.content),
					row.licence,
				])
			}
		})
	}

	/** Marks top ranked rows whose token sum fits within the budget. */
	select(budget: number): { readonly rows: number; readonly tokens: number } {
		this.#assertOpen()
		const state = { rows: 0, tokens: 0 }
		this.#db.transact(() => {
			this.#stmtClearSelected.execute()
			for (const row of this.#stmtIterOrdered.iterate()) {
				const id = row['id']
				const shard = readSQLiteString(row, 'shard')
				const tokens = readSQLiteNumber(row, 'tokens')
				const content = row['content_sha256']
				const licence = readSQLiteString(row, 'licence')
				if (id === undefined || content === undefined) continue
				if (state.tokens + tokens > budget) continue
				const inserted = this.#stmtInsertSelected.execute([id, shard, tokens, content, licence])
				if (Number(inserted.changes) > 0) {
					state.rows += 1
					state.tokens += tokens
				}
				if (state.tokens >= budget) break
			}
		})
		return Object.freeze({
			rows: state.rows,
			tokens: state.tokens,
		})
	}

	/** Lists distinct shard paths touched by the selected export rows. */
	shards(): readonly string[] {
		this.#assertOpen()
		return Object.freeze(this.#stmtListShards.all().map((row) => readSQLiteString(row, 'shard')))
	}

	/** Retrieves expected digest, token, and licence metadata for one selected document digest. */
	get(
		id: Digest,
	): { readonly content: Digest; readonly tokens: number; readonly licence: string } | undefined {
		this.#assertOpen()
		const row = this.#stmtLookupSelected.get([this.#encodeDigest(id)])
		if (row === undefined) return undefined
		return Object.freeze({
			content: this.#decodeDigest(row['content_sha256']),
			tokens: readSQLiteNumber(row, 'tokens'),
			licence: readSQLiteString(row, 'licence'),
		})
	}

	/** Accumulates exported row and token counters across streamed shard writes. */
	tally(tokens: number, rows = 1): void {
		this.#assertOpen()
		this.#writtenRows += rows
		this.#writtenTokens += tokens
		this.#matched += 1
	}

	/** Releases the temporary export scratch SQLite database. */
	close(): void {
		if (this.#closed) return
		this.#closed = true
		this.#db.close()
	}

	#assertOpen(): void {
		if (this.#closed) {
			throw new FoundryError('ExportScratchIndex is closed.', { code: 'CATALOG' })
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
