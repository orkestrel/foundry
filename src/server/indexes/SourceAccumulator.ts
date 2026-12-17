import type { Digest } from '@orkestrel/infer'
import type { SQLiteDatabaseInterface, SQLiteStatementInterface } from '@orkestrel/sqlite'
import type { LakeSource } from '@src/core'
import type { SourceAccumulatorInterface } from '../types.js'
import { isString } from '@orkestrel/contract'
import { createSQLiteDatabase } from '@orkestrel/sqlite'
import { createHash } from 'node:crypto'
import { FoundryError } from '@src/core'
import { readSQLiteNumber, readSQLiteString, rowToLakeSource } from '../helpers.js'

/**
 * Tracks per-source rolling SHA-256 digests and provenance metadata out-of-core in scratch SQLite.
 *
 * @example
 * ```ts
 * import { SourceAccumulator } from './SourceAccumulator.js'
 *
 * const acc = new SourceAccumulator('/tmp/source-acc.sqlite')
 * acc.close()
 * ```
 */
export class SourceAccumulator implements SourceAccumulatorInterface {
	readonly #db: SQLiteDatabaseInterface
	readonly #stmtGet: SQLiteStatementInterface
	readonly #stmtInsert: SQLiteStatementInterface
	readonly #stmtUpdate: SQLiteStatementInterface
	readonly #stmtIter: SQLiteStatementInterface
	readonly #stmtCount: SQLiteStatementInterface

	/** Opens or creates the scratch SQLite table tracking accumulated source digests. */
	constructor(scratchDBPath: string) {
		if (
			!isString(scratchDBPath) ||
			scratchDBPath.trim().length === 0 ||
			/\p{Cc}/u.test(scratchDBPath)
		) {
			throw new FoundryError('Source accumulator requires a non-empty SQLite path.', {
				code: 'CATALOG',
			})
		}
		this.#db = createSQLiteDatabase({ path: scratchDBPath })
		this.#db.connect()
		this.#db.execute(`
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
		this.#stmtGet = this.#db.prepare('SELECT digest FROM source_acc WHERE id = ?')
		this.#stmtInsert = this.#db.prepare(
			'INSERT INTO source_acc (id, name, locator, publisher, date, licence, evidence, attribution, compilation, verified, digest) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
		)
		this.#stmtUpdate = this.#db.prepare('UPDATE source_acc SET digest = ? WHERE id = ?')
		this.#stmtIter = this.#db.prepare(
			'SELECT id, name, locator, publisher, date, licence, evidence, attribution, compilation, verified, digest FROM source_acc ORDER BY name ASC, id ASC',
		)
		this.#stmtCount = this.#db.prepare('SELECT COUNT(*) AS cnt FROM source_acc')
	}

	/** Returns the number of distinct sources accumulated in the scratch table. */
	get count(): number {
		return readSQLiteNumber(this.#stmtCount.get(), 'cnt')
	}

	/** Accumulates one document digest into its parent source rolling hash. */
	record(source: LakeSource, key: string, chunkDigest: Digest): void {
		const existing = this.#stmtGet.get([source.id])
		const prevDigest = existing === undefined ? '' : readSQLiteString(existing, 'digest')
		const nextDigest = createHash('sha256')
			.update(`${prevDigest}\0${key}\0${chunkDigest}\n`, 'utf8')
			.digest('hex')
		if (existing === undefined) {
			this.#stmtInsert.execute([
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
		} else {
			this.#stmtUpdate.execute([nextDigest, source.id])
		}
	}

	/** Streams finalized unique source rows with aggregated digests. */
	*iterate(): IterableIterator<LakeSource> {
		for (const row of this.#stmtIter.iterate()) {
			yield rowToLakeSource(row)
		}
	}

	/** Releases the temporary source accumulator SQLite database. */
	close(): void {
		this.#db.close()
	}
}
