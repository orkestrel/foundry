import type { Digest } from '@orkestrel/infer'
import type { SQLiteDatabaseInterface, SQLiteStatementInterface } from '@orkestrel/sqlite'
import type { PublishSeenIndexInterface } from '../types.js'
import { attempt, isString, isSuccess } from '@orkestrel/contract'
import { createSQLiteDatabase } from '@orkestrel/sqlite'
import { FOUNDRY_DIGEST_PATTERN, FoundryError } from '@src/core'
import { FOUNDRY_SCRATCH_CACHE_KB } from '../constants.js'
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
	#rows = 0
	#tokens = 0
	#pendingRows = 0
	#pendingTokens = 0
	#batchOps = 0
	#closed = false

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
			PRAGMA cache_size = ${String(FOUNDRY_SCRATCH_CACHE_KB)};
			PRAGMA mmap_size = 0;
			PRAGMA locking_mode = EXCLUSIVE;
			CREATE TABLE IF NOT EXISTS seen_records (
				id BLOB PRIMARY KEY
			) WITHOUT ROWID, STRICT;
		`)
		this.#rows = readSQLiteNumber(
			this.#db.prepare('SELECT COUNT(*) AS cnt FROM seen_records').get(),
			'cnt',
		)
		this.#stmtClaim = this.#db.prepare('INSERT OR IGNORE INTO seen_records (id) VALUES (?)')
	}

	/** Returns the count of distinct shard record digests scanned so far. */
	get rows(): number {
		this.#assertOpen()
		return this.#rows + this.#pendingRows
	}

	/** Returns the sum of tokens across distinct shard records scanned so far. */
	get tokens(): number {
		this.#assertOpen()
		return this.#tokens + this.#pendingTokens
	}

	/** Records a scanned shard record digest and token count, returning whether it is unique. */
	claim(id: Digest, tokens = 0): boolean {
		this.#assertOpen()
		const idBlob = this.#encodeDigest(id)
		const outcome = attempt(() => {
			if (!this.#db.transacting) {
				this.#db.begin()
			}
			const res = this.#stmtClaim.execute([idBlob])
			this.#batchOps += 1
			const inserted = Number(res.changes) > 0
			if (inserted) {
				this.#pendingRows += 1
				this.#pendingTokens += tokens
			}
			if (this.#batchOps >= 2_048) {
				this.#db.commit()
				this.#rows += this.#pendingRows
				this.#tokens += this.#pendingTokens
				this.#pendingRows = 0
				this.#pendingTokens = 0
				this.#batchOps = 0
			}
			return inserted
		})
		if (!isSuccess(outcome)) {
			if (this.#db.transacting) {
				attempt(() => this.#db.rollback())
			}
			this.#pendingRows = 0
			this.#pendingTokens = 0
			this.#batchOps = 0
			throw outcome.error
		}
		return outcome.value
	}

	/** Releases the temporary publish seen SQLite database. */
	close(): void {
		if (this.#closed) return
		if (this.#db.transacting) {
			const outcome = attempt(() => this.#db.commit())
			if (isSuccess(outcome)) {
				this.#rows += this.#pendingRows
				this.#tokens += this.#pendingTokens
			}
		}
		this.#pendingRows = 0
		this.#pendingTokens = 0
		this.#batchOps = 0
		this.#closed = true
		this.#db.close()
	}

	#assertOpen(): void {
		if (this.#closed) {
			throw new FoundryError('PublishSeenIndex is closed.', { code: 'CATALOG' })
		}
	}

	#encodeDigest(hex: string): Buffer {
		return FOUNDRY_DIGEST_PATTERN.test(hex) ? Buffer.from(hex, 'hex') : Buffer.from(hex, 'utf8')
	}
}
