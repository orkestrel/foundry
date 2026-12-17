import type { Digest } from '@orkestrel/infer'
import type { SQLiteDatabaseInterface, SQLiteStatementInterface } from '@orkestrel/sqlite'
import type { StreamingDedupIndexInterface } from '../types.js'
import { isString } from '@orkestrel/contract'
import { createSQLiteDatabase } from '@orkestrel/sqlite'
import { computeMinHashSignature } from '@orkestrel/train'
import { FoundryError, measureMinHashSimilarity } from '@src/core'
import { DEFAULT_MINHASH_BAND_WIDTH, DEFAULT_MINHASH_THRESHOLD } from '../constants.js'
import { readSQLiteNumber } from '../helpers.js'

/**
 * Classifies exact and LSH near-duplicate documents against an out-of-core SQLite scratch database.
 *
 * @example
 * ```ts
 * import { StreamingDedupIndex } from './StreamingDedupIndex.js'
 *
 * const index = new StreamingDedupIndex('/tmp/dedup.sqlite')
 * const first = index.classify('abc', 'Sample document body text')
 * index.close()
 * ```
 */
export class StreamingDedupIndex implements StreamingDedupIndexInterface {
	readonly #db: SQLiteDatabaseInterface
	readonly #stmtClaimId: SQLiteStatementInterface
	readonly #stmtHasExact: SQLiteStatementInterface
	readonly #stmtInsertExact: SQLiteStatementInterface
	readonly #stmtInsertSig: SQLiteStatementInterface
	readonly #stmtFindBand: SQLiteStatementInterface
	readonly #stmtInsertBand: SQLiteStatementInterface
	readonly #stmtReadSig: SQLiteStatementInterface
	readonly #stmtCountExact: SQLiteStatementInterface
	readonly #stmtCountLSH: SQLiteStatementInterface

	/** Opens or creates the scratch SQLite tables backing streaming exact and MinHash deduplication. */
	constructor(scratchDBPath: string) {
		if (
			!isString(scratchDBPath) ||
			scratchDBPath.trim().length === 0 ||
			scratchDBPath.includes('\0')
		) {
			throw new FoundryError('Streaming dedup index requires a non-empty SQLite path.', {
				code: 'CATALOG',
			})
		}
		this.#db = createSQLiteDatabase({ path: scratchDBPath })
		this.#db.connect()
		this.#db.execute(`
			PRAGMA journal_mode = WAL;
			PRAGMA synchronous = OFF;
			PRAGMA temp_store = MEMORY;
			CREATE TABLE IF NOT EXISTS seen_record_ids (
				id TEXT PRIMARY KEY
			) WITHOUT ROWID, STRICT;
			CREATE TABLE IF NOT EXISTS exact_digests (
				digest TEXT PRIMARY KEY
			) WITHOUT ROWID, STRICT;
			CREATE TABLE IF NOT EXISTS lsh_sigs (
				row_id INTEGER PRIMARY KEY AUTOINCREMENT,
				sig BLOB NOT NULL
			) STRICT;
			CREATE TABLE IF NOT EXISTS lsh_bands (
				band_key TEXT NOT NULL,
				row_id INTEGER NOT NULL,
				PRIMARY KEY (band_key, row_id)
			) WITHOUT ROWID, STRICT;
		`)
		this.#stmtClaimId = this.#db.prepare('INSERT OR IGNORE INTO seen_record_ids (id) VALUES (?)')
		this.#stmtHasExact = this.#db.prepare('SELECT 1 AS hit FROM exact_digests WHERE digest = ?')
		this.#stmtInsertExact = this.#db.prepare(
			'INSERT OR IGNORE INTO exact_digests (digest) VALUES (?)',
		)
		this.#stmtInsertSig = this.#db.prepare('INSERT INTO lsh_sigs (sig) VALUES (?)')
		this.#stmtFindBand = this.#db.prepare(
			'SELECT row_id FROM lsh_bands WHERE band_key = ? ORDER BY row_id DESC LIMIT 32',
		)
		this.#stmtInsertBand = this.#db.prepare(
			'INSERT OR IGNORE INTO lsh_bands (band_key, row_id) VALUES (?, ?)',
		)
		this.#stmtReadSig = this.#db.prepare('SELECT sig FROM lsh_sigs WHERE row_id = ?')
		this.#stmtCountExact = this.#db.prepare('SELECT COUNT(*) AS cnt FROM exact_digests')
		this.#stmtCountLSH = this.#db.prepare('SELECT COUNT(*) AS cnt FROM lsh_sigs')
	}

	/** Returns the count of exact content digests recorded in the scratch table. */

	/** Returns the count of distinct exact content digests recorded in the scratch index. */
	get exact(): number {
		return readSQLiteNumber(this.#stmtCountExact.get(), 'cnt')
	}

	/** Returns the count of MinHash LSH signatures indexed for near-duplicate screening. */
	get near(): number {
		return readSQLiteNumber(this.#stmtCountLSH.get(), 'cnt')
	}

	/** Checks content digest and text shingles against the out-of-core dedup index. */
	classify(
		contentDigestHex: string,
		text: string,
	): {
		readonly duplicate: boolean
		readonly cause?: 'exact' | 'near'
		readonly detail?: string
	} {
		const hit = this.#stmtHasExact.get([contentDigestHex])
		if (hit !== undefined) {
			return { duplicate: true, cause: 'exact', detail: contentDigestHex }
		}
		const sig = computeMinHashSignature(text)
		const bandCount = Math.floor(sig.length / DEFAULT_MINHASH_BAND_WIDTH)
		const bandKeys = Array.from({ length: bandCount }, (_, bandIndex) => {
			const offset = bandIndex * DEFAULT_MINHASH_BAND_WIDTH
			return `${String(offset)}:${String(sig[offset])},${String(sig[offset + 1])},${String(sig[offset + 2])},${String(sig[offset + 3])}`
		})
		const candidateIds = new Set<number>(
			bandKeys.flatMap((bandKey) =>
				this.#stmtFindBand
					.all([bandKey])
					.map((row) => readSQLiteNumber(row, 'row_id', -1))
					.filter((candidateId) => candidateId > 0),
			),
		)
		for (const candidateId of candidateIds) {
			const sigRow = this.#stmtReadSig.get([candidateId])
			const blob = sigRow?.['sig']
			if (blob instanceof Uint8Array && blob.byteLength === sig.byteLength) {
				const aligned = blob.byteOffset % 4 === 0 ? blob : Uint8Array.from(blob)
				const prevWords = new Uint32Array(
					aligned.buffer,
					aligned.byteOffset,
					Math.floor(aligned.byteLength / 4),
				)
				if (measureMinHashSimilarity(sig, prevWords) >= DEFAULT_MINHASH_THRESHOLD) {
					return { duplicate: true, cause: 'near', detail: `row=${String(candidateId)}` }
				}
			}
		}
		this.#db.transact(() => {
			this.#stmtInsertExact.execute([contentDigestHex])
			const sigBytes = new Uint8Array(sig.buffer, sig.byteOffset, sig.byteLength)
			const insertedRow = this.#stmtInsertSig.execute([sigBytes])
			const rowId = insertedRow.rowid
			if (rowId > 0) {
				for (const key of bandKeys) {
					this.#stmtInsertBand.execute([key, rowId])
				}
			}
		})
		return { duplicate: false }
	}

	/** Records a document digest if unseen and returns whether it was newly stored. */
	claim(id: Digest): boolean {
		const res = this.#stmtClaimId.execute([id])
		return Number(res.changes) > 0
	}

	/** Releases the temporary deduplication SQLite database. */
	close(): void {
		this.#db.close()
	}
}
