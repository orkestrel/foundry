import type { Digest } from '@orkestrel/infer'
import type { SQLiteDatabaseInterface, SQLiteStatementInterface } from '@orkestrel/sqlite'
import type { ExportScratchIndexInterface } from '../types.js'
import { isString } from '@orkestrel/contract'
import { createSQLiteDatabase } from '@orkestrel/sqlite'
import { FoundryError } from '@src/core'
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
	readonly #stmtResetBudget: SQLiteStatementInterface
	readonly #stmtUpdateBudget: SQLiteStatementInterface
	readonly #stmtReadBudget: SQLiteStatementInterface
	readonly #stmtListShards: SQLiteStatementInterface
	readonly #stmtLookupSelected: SQLiteStatementInterface
	#writtenRows = 0
	#writtenTokens = 0
	#matched = 0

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
			CREATE TABLE IF NOT EXISTS candidates (
				rank TEXT NOT NULL,
				id TEXT NOT NULL,
				shard TEXT NOT NULL,
				tokens INTEGER NOT NULL,
				content_sha256 TEXT NOT NULL,
				licence TEXT NOT NULL
			) STRICT;
			CREATE INDEX IF NOT EXISTS idx_candidates_rank ON candidates (rank, id);
			CREATE TABLE IF NOT EXISTS selected_docs (
				id TEXT PRIMARY KEY,
				shard TEXT NOT NULL,
				tokens INTEGER NOT NULL,
				content_sha256 TEXT NOT NULL,
				licence TEXT NOT NULL
			) WITHOUT ROWID, STRICT;
			CREATE INDEX IF NOT EXISTS idx_selected_docs_shard ON selected_docs (shard);
			CREATE TABLE IF NOT EXISTS budget_state (
				id INTEGER PRIMARY KEY CHECK (id = 1),
				rows INTEGER NOT NULL,
				tokens INTEGER NOT NULL
			) WITHOUT ROWID, STRICT;
		`)
		this.#stmtInsertCandidate = this.#db.prepare(
			'INSERT INTO candidates (rank, id, shard, tokens, content_sha256, licence) VALUES (?, ?, ?, ?, ?, ?)',
		)
		this.#stmtIterOrdered = this.#db.prepare(
			'SELECT id, shard, tokens, content_sha256, licence FROM candidates ORDER BY rank ASC, id ASC',
		)
		this.#stmtInsertSelected = this.#db.prepare(
			'INSERT OR IGNORE INTO selected_docs (id, shard, tokens, content_sha256, licence) VALUES (?, ?, ?, ?, ?)',
		)
		this.#stmtClearSelected = this.#db.prepare('DELETE FROM selected_docs')
		this.#stmtResetBudget = this.#db.prepare(
			'INSERT OR REPLACE INTO budget_state (id, rows, tokens) VALUES (1, 0, 0)',
		)
		this.#stmtUpdateBudget = this.#db.prepare(
			'UPDATE budget_state SET rows = ?, tokens = ? WHERE id = 1',
		)
		this.#stmtReadBudget = this.#db.prepare('SELECT rows, tokens FROM budget_state WHERE id = 1')
		this.#stmtListShards = this.#db.prepare(
			'SELECT DISTINCT shard FROM selected_docs ORDER BY shard ASC',
		)
		this.#stmtLookupSelected = this.#db.prepare(
			'SELECT content_sha256, tokens, licence FROM selected_docs WHERE id = ?',
		)
	}

	/** Returns cumulative row and token tallies written to the export output stream. */
	get written(): { readonly rows: number; readonly tokens: number } {
		return Object.freeze({
			rows: this.#writtenRows,
			tokens: this.#writtenTokens,
		})
	}

	/** Returns the count of distinct catalog-selected rows matched during export streaming. */
	get matched(): number {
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
		this.#db.transact(() => {
			for (const row of rows) {
				this.#stmtInsertCandidate.execute([
					row.rank,
					row.id,
					row.shard,
					row.tokens,
					row.content,
					row.licence,
				])
			}
		})
	}

	/** Marks top ranked rows whose token sum fits within the budget. */
	select(budget: number): { readonly rows: number; readonly tokens: number } {
		this.#db.transact(() => {
			this.#stmtClearSelected.execute()
			this.#stmtResetBudget.execute()
			for (const row of this.#stmtIterOrdered.iterate()) {
				const stateRow = this.#stmtReadBudget.get()
				const curRows = readSQLiteNumber(stateRow, 'rows')
				const curTokens = readSQLiteNumber(stateRow, 'tokens')
				const id = readSQLiteString(row, 'id')
				const shard = readSQLiteString(row, 'shard')
				const tokens = readSQLiteNumber(row, 'tokens')
				const content = readSQLiteString(row, 'content_sha256')
				const licence = readSQLiteString(row, 'licence')
				if (curTokens + tokens > budget) continue
				const inserted = this.#stmtInsertSelected.execute([id, shard, tokens, content, licence])
				const nextTokens = Number(inserted.changes) > 0 ? curTokens + tokens : curTokens
				if (Number(inserted.changes) > 0) {
					this.#stmtUpdateBudget.execute([curRows + 1, nextTokens])
				}
				if (nextTokens >= budget) break
			}
		})
		const finalRow = this.#stmtReadBudget.get()
		return Object.freeze({
			rows: readSQLiteNumber(finalRow, 'rows'),
			tokens: readSQLiteNumber(finalRow, 'tokens'),
		})
	}

	/** Lists distinct shard paths touched by the selected export rows. */
	shards(): readonly string[] {
		return Object.freeze(this.#stmtListShards.all().map((row) => readSQLiteString(row, 'shard')))
	}

	/** Retrieves expected digest, token, and licence metadata for one selected document digest. */
	get(
		id: Digest,
	): { readonly content: Digest; readonly tokens: number; readonly licence: string } | undefined {
		const row = this.#stmtLookupSelected.get([id])
		if (row === undefined) return undefined
		return Object.freeze({
			content: readSQLiteString(row, 'content_sha256'),
			tokens: readSQLiteNumber(row, 'tokens'),
			licence: readSQLiteString(row, 'licence'),
		})
	}

	/** Accumulates exported row and token counters across streamed shard writes. */
	tally(tokens: number, rows = 1): void {
		this.#writtenRows += rows
		this.#writtenTokens += tokens
		this.#matched += 1
	}

	/** Releases the temporary export scratch SQLite database. */
	close(): void {
		this.#db.close()
	}
}
