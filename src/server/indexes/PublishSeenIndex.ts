import type { Digest } from '@orkestrel/infer'
import type { SQLiteDatabaseInterface, SQLiteStatementInterface } from '@orkestrel/sqlite'
import type { PublishSeenIndexInterface } from '../types.js'
import { isString } from '@orkestrel/contract'
import { createSQLiteDatabase } from '@orkestrel/sqlite'
import { FoundryError } from '@src/core'
import { readSQLiteNumber } from '../helpers.js'

/**
 * Tracks distinct shard record digests and token sums during Gate 3 release publishing in scratch SQLite.
 *
 * @example
 * ```ts
 * import { PublishSeenIndex } from './PublishSeenIndex.js'
 *
 * const index = new PublishSeenIndex('/tmp/publish-seen.sqlite')
 * index.close()
 * ```
 */
export class PublishSeenIndex implements PublishSeenIndexInterface {
	readonly #db: SQLiteDatabaseInterface
	readonly #stmtClaim: SQLiteStatementInterface
	readonly #stmtBumpTotals: SQLiteStatementInterface
	readonly #stmtReadTotals: SQLiteStatementInterface

	/** Opens or creates the scratch SQLite tables tracking unique scanned release rows. */
	constructor(scratchDBPath: string) {
		if (
			!isString(scratchDBPath) ||
			scratchDBPath.trim().length === 0 ||
			/\p{Cc}/u.test(scratchDBPath)
		) {
			throw new FoundryError('Publish seen index requires a non-empty SQLite path.', {
				code: 'CATALOG',
			})
		}
		this.#db = createSQLiteDatabase({ path: scratchDBPath })
		this.#db.connect()
		this.#db.execute(`
			PRAGMA journal_mode = WAL;
			PRAGMA synchronous = OFF;
			PRAGMA temp_store = MEMORY;
			CREATE TABLE IF NOT EXISTS seen_records (
				id TEXT PRIMARY KEY
			) WITHOUT ROWID, STRICT;
			CREATE TABLE IF NOT EXISTS seen_totals (
				id INTEGER PRIMARY KEY CHECK (id = 1),
				rows INTEGER NOT NULL,
				tokens INTEGER NOT NULL
			) WITHOUT ROWID, STRICT;
			INSERT OR IGNORE INTO seen_totals (id, rows, tokens) VALUES (1, 0, 0);
		`)
		this.#stmtClaim = this.#db.prepare('INSERT OR IGNORE INTO seen_records (id) VALUES (?)')
		this.#stmtBumpTotals = this.#db.prepare(
			'UPDATE seen_totals SET rows = rows + 1, tokens = tokens + ? WHERE id = 1',
		)
		this.#stmtReadTotals = this.#db.prepare('SELECT rows, tokens FROM seen_totals WHERE id = 1')
	}

	/** Returns the count of distinct shard record digests scanned so far. */
	get rows(): number {
		return readSQLiteNumber(this.#stmtReadTotals.get(), 'rows')
	}

	/** Returns the sum of tokens across distinct shard records scanned so far. */
	get tokens(): number {
		return readSQLiteNumber(this.#stmtReadTotals.get(), 'tokens')
	}

	/** Records a scanned shard record digest and token count, returning whether it is unique. */
	claim(id: Digest, tokens = 0): boolean {
		return this.#db.transact(() => {
			const res = this.#stmtClaim.execute([id])
			if (Number(res.changes) > 0) {
				this.#stmtBumpTotals.execute([tokens])
				return true
			}
			return false
		})
	}

	/** Releases the temporary publish seen SQLite database. */
	close(): void {
		this.#db.close()
	}
}
