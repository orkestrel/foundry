import type { Digest } from '@orkestrel/infer'
import type { SQLiteDatabaseInterface, SQLiteStatementInterface } from '@orkestrel/sqlite'
import type { StreamingDedupIndexInterface } from '../types.js'
import { isFiniteNumber, isString } from '@orkestrel/contract'
import { createSQLiteDatabase } from '@orkestrel/sqlite'
import { computeMinHashSignature } from '@orkestrel/train'
import { FOUNDRY_DIGEST_PATTERN, FoundryError, measureMinHashSimilarity } from '@src/core'
import {
	DEFAULT_MINHASH_BAND_WIDTH,
	DEFAULT_MINHASH_THRESHOLD,
	FOUNDRY_SCRATCH_CACHE_KB,
} from '../constants.js'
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
	readonly #bandBufs: Buffer[] = []
	#exactCount = 0
	#nearCount = 0
	#closed = false

	/** Opens or creates the scratch SQLite tables backing streaming exact and MinHash deduplication. */
	constructor(scratchDBPath: string) {
		if (
			!isString(scratchDBPath) ||
			scratchDBPath.trim().length === 0 ||
			/\p{Cc}/u.test(scratchDBPath)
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
			PRAGMA cache_size = ${String(FOUNDRY_SCRATCH_CACHE_KB)};
			PRAGMA mmap_size = 0;
			PRAGMA locking_mode = EXCLUSIVE;
			CREATE TABLE IF NOT EXISTS seen_record_ids (
				id BLOB PRIMARY KEY
			) WITHOUT ROWID, STRICT;
			CREATE TABLE IF NOT EXISTS exact_digests (
				digest BLOB PRIMARY KEY
			) WITHOUT ROWID, STRICT;
			CREATE TABLE IF NOT EXISTS lsh_sigs (
				row_id INTEGER PRIMARY KEY,
				sig BLOB NOT NULL
			) STRICT;
			CREATE TABLE IF NOT EXISTS lsh_bands (
				band_key BLOB NOT NULL,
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
		this.#exactCount = readSQLiteNumber(
			this.#db.prepare('SELECT COUNT(*) AS cnt FROM exact_digests').get(),
			'cnt',
		)
		this.#nearCount = readSQLiteNumber(
			this.#db.prepare('SELECT COUNT(*) AS cnt FROM lsh_sigs').get(),
			'cnt',
		)
	}

	/** Returns the count of distinct exact content digests recorded in the scratch index. */
	get exact(): number {
		this.#assertOpen()
		return this.#exactCount
	}

	/** Returns the count of MinHash LSH signatures indexed for near-duplicate screening. */
	get near(): number {
		this.#assertOpen()
		return this.#nearCount
	}

	/** Checks content digest and text shingles against the out-of-core dedup index. */
	classify(
		contentDigestHex: string,
		text: string,
		signature?: Uint32Array,
		threshold?: number,
	): {
		readonly duplicate: boolean
		readonly cause?: 'exact' | 'near'
		readonly detail?: string
	} {
		this.#assertOpen()
		if (threshold !== undefined && (!isFiniteNumber(threshold) || threshold < 0 || threshold > 1)) {
			throw new FoundryError('MinHash threshold must be a finite number in [0, 1].', {
				code: 'ARGUMENT',
			})
		}
		const effectiveThreshold = threshold ?? DEFAULT_MINHASH_THRESHOLD
		const digestBlob = this.#encodeDigest(contentDigestHex)
		const hit = this.#stmtHasExact.get([digestBlob])
		if (hit !== undefined) {
			return { duplicate: true, cause: 'exact', detail: contentDigestHex }
		}
		const sig = signature ?? computeMinHashSignature(text)
		const bandCount = Math.floor(sig.length / DEFAULT_MINHASH_BAND_WIDTH)
		let candidateIds: Set<number> | null = null
		for (let bandIndex = 0; bandIndex < bandCount; bandIndex += 1) {
			const offset = bandIndex * DEFAULT_MINHASH_BAND_WIDTH
			const bandBuf = this.#writeBandBuffer(bandIndex, sig, offset)
			const rows = this.#stmtFindBand.all([bandBuf])
			if (rows.length > 0) {
				if (candidateIds === null) {
					candidateIds = new Set<number>()
				}
				for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
					const candidateId = readSQLiteNumber(rows[rowIndex], 'row_id', -1)
					if (candidateId > 0) {
						candidateIds.add(candidateId)
					}
				}
			}
		}
		if (candidateIds !== null) {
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
					if (measureMinHashSimilarity(sig, prevWords) >= effectiveThreshold) {
						return { duplicate: true, cause: 'near', detail: `row=${String(candidateId)}` }
					}
				}
			}
		}
		if (this.#db.transacting) {
			this.#insertDocument(digestBlob, sig, bandCount)
		} else {
			this.#db.transact(() => {
				this.#insertDocument(digestBlob, sig, bandCount)
			})
		}
		return { duplicate: false }
	}

	/** Records a document digest if unseen and returns whether it was newly stored. */
	claim(id: Digest): boolean {
		this.#assertOpen()
		const res = this.#stmtClaimId.execute([this.#encodeDigest(id)])
		return Number(res.changes) > 0
	}

	/** Runs a synchronous callback inside one SQLite write transaction. */
	transact<T>(fn: () => T): T {
		this.#assertOpen()
		return this.#db.transact(fn)
	}

	/** Releases the temporary deduplication SQLite database. */
	close(): void {
		if (this.#closed) return
		this.#closed = true
		this.#db.close()
	}

	#assertOpen(): void {
		if (this.#closed) {
			throw new FoundryError('StreamingDedupIndex is closed.', { code: 'CATALOG' })
		}
	}

	#encodeDigest(hex: string): Buffer {
		return FOUNDRY_DIGEST_PATTERN.test(hex) ? Buffer.from(hex, 'hex') : Buffer.from(hex, 'utf8')
	}

	#writeBandBuffer(bandIndex: number, sig: Uint32Array, offset: number): Buffer {
		const existing = this.#bandBufs[bandIndex]
		const bandBuf = existing ?? Buffer.allocUnsafe(2 + DEFAULT_MINHASH_BAND_WIDTH * 4)
		if (existing === undefined) {
			this.#bandBufs[bandIndex] = bandBuf
		}
		bandBuf.writeUInt16LE(bandIndex, 0)
		for (let j = 0; j < DEFAULT_MINHASH_BAND_WIDTH; j += 1) {
			bandBuf.writeUInt32LE(sig[offset + j] ?? 0, 2 + j * 4)
		}
		return bandBuf
	}

	#insertDocument(digestBlob: Buffer, sig: Uint32Array, bandCount: number): void {
		const exactRes = this.#stmtInsertExact.execute([digestBlob])
		const exactAdded = Number(exactRes.changes) > 0 ? 1 : 0
		const sigBytes = new Uint8Array(sig.buffer, sig.byteOffset, sig.byteLength)
		const insertedRow = this.#stmtInsertSig.execute([sigBytes])
		const rowId = insertedRow.rowid
		if (rowId > 0) {
			for (let bandIndex = 0; bandIndex < bandCount; bandIndex += 1) {
				const bandBuf = this.#bandBufs[bandIndex]
				if (bandBuf !== undefined) {
					this.#stmtInsertBand.execute([bandBuf, rowId])
				}
			}
			this.#nearCount += 1
		}
		this.#exactCount += exactAdded
	}
}
