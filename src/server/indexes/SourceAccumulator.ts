import type { Digest } from '@orkestrel/infer'
import type { SQLiteDatabaseInterface, SQLiteStatementInterface } from '@orkestrel/sqlite'
import type { LakeSource } from '@src/core'
import type { SourceAccumulatorInterface } from '../types.js'
import { isString } from '@orkestrel/contract'
import { createSQLiteDatabase } from '@orkestrel/sqlite'
import { createHash } from 'node:crypto'
import { FOUNDRY_DIGEST_PATTERN, FoundryError } from '@src/core'
import { FOUNDRY_SCRATCH_CACHE_KB } from '../constants.js'
import { readSQLiteNumber, readSQLiteOptionalString, readSQLiteString } from '../helpers.js'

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
	readonly #stmtUpsert: SQLiteStatementInterface
	readonly #stmtIter: SQLiteStatementInterface
	readonly #stmtCount: SQLiteStatementInterface
	readonly #cacheLimit = 4_096
	readonly #cache = new Map<
		string,
		{ readonly source: LakeSource; digest: string; dirty: boolean }
	>()
	#closed = false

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
			PRAGMA cache_size = ${String(FOUNDRY_SCRATCH_CACHE_KB)};
			PRAGMA mmap_size = 0;
			PRAGMA locking_mode = EXCLUSIVE;
			CREATE TABLE IF NOT EXISTS source_acc (
				id BLOB PRIMARY KEY,
				name TEXT NOT NULL,
				locator TEXT NOT NULL,
				publisher TEXT NOT NULL,
				date TEXT NOT NULL,
				licence TEXT NOT NULL,
				evidence TEXT NOT NULL,
				attribution TEXT,
				compilation TEXT,
				verified INTEGER NOT NULL,
				digest BLOB NOT NULL
			) WITHOUT ROWID, STRICT;
		`)
		this.#stmtGet = this.#db.prepare('SELECT digest FROM source_acc WHERE id = ?')
		this.#stmtUpsert = this.#db.prepare(
			'INSERT INTO source_acc (id, name, locator, publisher, date, licence, evidence, attribution, compilation, verified, digest) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET digest = excluded.digest',
		)
		this.#stmtIter = this.#db.prepare(
			'SELECT id, name, locator, publisher, date, licence, evidence, attribution, compilation, verified, digest FROM source_acc ORDER BY name ASC, id ASC',
		)
		this.#stmtCount = this.#db.prepare('SELECT COUNT(*) AS cnt FROM source_acc')
	}

	/** Returns the number of distinct sources accumulated in the scratch table. */
	get count(): number {
		this.#assertOpen()
		this.#flushCache()
		return readSQLiteNumber(this.#stmtCount.get(), 'cnt')
	}

	/** Accumulates one document digest into its parent source rolling hash. */
	record(source: LakeSource, key: string, chunkDigest: Digest): void {
		this.#assertOpen()
		const cached = this.#cache.get(source.id)
		if (cached !== undefined) {
			cached.digest = createHash('sha256')
				.update(`${cached.digest}\0${key}\0${chunkDigest}\n`, 'utf8')
				.digest('hex')
			cached.dirty = true
			return
		}
		if (this.#cache.size >= this.#cacheLimit) {
			this.#flushCache()
		}
		const existing = this.#stmtGet.get([this.#encodeDigest(source.id)])
		const prevDigest = existing === undefined ? '' : this.#decodeDigest(existing['digest'])
		const nextDigest = createHash('sha256')
			.update(`${prevDigest}\0${key}\0${chunkDigest}\n`, 'utf8')
			.digest('hex')
		this.#cache.set(source.id, {
			source,
			digest: nextDigest,
			dirty: true,
		})
	}

	/** Streams finalized unique source rows with aggregated digests. */
	*iterate(): IterableIterator<LakeSource> {
		this.#assertOpen()
		this.#flushCache()
		for (const row of this.#stmtIter.iterate()) {
			const attribution = readSQLiteOptionalString(row, 'attribution')
			const compilation = readSQLiteOptionalString(row, 'compilation')
			yield Object.freeze({
				id: this.#decodeDigest(row['id']),
				name: readSQLiteString(row, 'name'),
				locator: readSQLiteString(row, 'locator'),
				digest: this.#decodeDigest(row['digest']),
				date: readSQLiteString(row, 'date'),
				publisher: readSQLiteString(row, 'publisher'),
				licence: readSQLiteString(row, 'licence'),
				evidence: readSQLiteString(row, 'evidence'),
				...(attribution === undefined ? {} : { attribution }),
				...(compilation === undefined ? {} : { compilation }),
				verified: readSQLiteNumber(row, 'verified') === 1,
			})
		}
	}

	/** Releases the temporary source accumulator SQLite database. */
	close(): void {
		if (this.#closed) return
		try {
			this.#flushCache()
		} finally {
			this.#closed = true
			this.#db.close()
		}
	}

	#assertOpen(): void {
		if (this.#closed) {
			throw new FoundryError('SourceAccumulator is closed.', { code: 'CATALOG' })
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

	#flushCache(): void {
		if (this.#cache.size === 0) return
		this.#db.transact(() => {
			for (const entry of this.#cache.values()) {
				if (!entry.dirty) continue
				const { source } = entry
				this.#stmtUpsert.execute([
					this.#encodeDigest(source.id),
					source.name,
					source.locator,
					source.publisher,
					source.date,
					source.licence,
					source.evidence,
					source.attribution ?? null,
					source.compilation ?? null,
					source.verified ? 1 : 0,
					this.#encodeDigest(entry.digest),
				])
			}
		})
		this.#cache.clear()
	}
}
