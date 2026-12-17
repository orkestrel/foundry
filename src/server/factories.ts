import type { Digest } from '@orkestrel/infer'
import type { FoundryScorerInterface, LakeSource } from '@src/core'
import type {
	ArchiveReaderInterface,
	ArchiveReaderOptions,
	AsyncRowChannelInterface,
	AsyncRowChannelOptions,
	CatalogQuarantine,
	CatalogStoreInterface,
	CatalogStoreOptions,
	DriveClientInterface,
	DrivePublisherInterface,
	DrivePublisherOptions,
	ExportScratchIndex,
	FoundryInterpretScorerOptions,
	GdriveClientOptions,
	LakeExporterInterface,
	LakeExporterOptions,
	LakePipelineInterface,
	LakePipelineOptions,
	LakeRecleanerInterface,
	LakeRecleanerOptions,
	PublishSeenIndex,
	RecleanDocumentInput,
	RecleanScratchIndex,
	RecleanScratchSummary,
	SealGuardInterface,
	SealGuardOptions,
	ShardStoreInterface,
	ShardStoreOptions,
	ShardWriterInterface,
	ShardWriterOptions,
	SourceAccumulatorInterface,
	StreamingDedupIndex,
	TarByteQueueInterface,
} from './types.js'
import { createSQLiteDatabase } from '@orkestrel/sqlite'
import { computeMinHashSignature } from '@orkestrel/train'
import { createHash } from 'node:crypto'
import { measureMinHashSimilarity } from '@src/core'
import { ArchiveReader } from './archives/ArchiveReader.js'
import { ShardStore } from './archives/ShardStore.js'
import { ShardWriter } from './archives/ShardWriter.js'
import { TarByteQueue } from './archives/TarByteQueue.js'
import { CatalogStore } from './catalogs/CatalogStore.js'
import { DEFAULT_MINHASH_BAND_WIDTH, DEFAULT_MINHASH_THRESHOLD } from './constants.js'
import { readSQLiteNumber, readSQLiteString, rowToLakeSource } from './helpers.js'
import { parseLakeLicenceProof, parseLakeSourceFormatValue } from './parsers.js'
import { AsyncRowChannel } from './pipelines/AsyncRowChannel.js'
import { LakeExporter } from './pipelines/LakeExporter.js'
import { LakePipeline } from './pipelines/LakePipeline.js'
import { LakeRecleaner } from './pipelines/LakeRecleaner.js'
import { DrivePublisher } from './publishers/DrivePublisher.js'
import { GdriveClient } from './publishers/GdriveClient.js'
import { InterpretScorer } from './scorers/InterpretScorer.js'
import { SealGuard } from './seals/SealGuard.js'

/** Creates a structural `@orkestrel/interpret` scorer implementing `FoundryScorerInterface`. */
export function createInterpretScorer(
	options?: FoundryInterpretScorerOptions,
): FoundryScorerInterface {
	return new InterpretScorer(options)
}

/** Creates an isolated SQLite catalog connection bound to a single trust zone. */
export function createCatalogStore(options: CatalogStoreOptions): CatalogStoreInterface {
	return new CatalogStore(options)
}

/** Creates a cryptographic local `SealGuard` bound to `seal-exclusions.sqlite` and HMAC key. */
export function createSealGuard(options: SealGuardOptions): SealGuardInterface {
	return new SealGuard(options)
}

/** Creates a bounded streaming archive reader guarding ZIP/tar.gz traversal and ratio bombs. */
export function createArchiveReader(options?: ArchiveReaderOptions): ArchiveReaderInterface {
	return new ArchiveReader(options)
}

/** Creates a streaming `.jsonl` / `.jsonl.zst` shard store backed by Node native zstd. */
export function createShardStore(options?: ShardStoreOptions): ShardStoreInterface {
	return new ShardStore(options)
}

/** Creates a streaming ingestion pipeline routing raw inputs into zone-isolated catalogs and shards. */
export function createLakePipeline(options?: LakePipelineOptions): LakePipelineInterface {
	return new LakePipeline(options)
}

/** Creates an immutable versioned lake re-cleaner emitting upgraded `v(N+1)` releases. */
export function createLakeRecleaner(options?: LakeRecleanerOptions): LakeRecleanerInterface {
	return new LakeRecleaner(options)
}

/** Creates a deterministic sovereign curriculum exporter producing `kiln`-ready feeds. */
export function createLakeExporter(options?: LakeExporterOptions): LakeExporterInterface {
	return new LakeExporter(options)
}

/** Creates an external `gdrive` CLI client implementing `DriveClientInterface`. */
export function createGdriveClient(options?: GdriveClientOptions): DriveClientInterface {
	return new GdriveClient(options)
}

/** Creates a 4-gate zero-leak Drive publisher for immutable sovereign releases. */
export function createDrivePublisher(options?: DrivePublisherOptions): DrivePublisherInterface {
	return new DrivePublisher(options)
}

/** Creates a chunked byte buffer supporting O(N) streaming tar extraction. */
export function createTarByteQueue(): TarByteQueueInterface {
	return new TarByteQueue()
}

/** Creates a bounded producer-consumer async channel applying backpressure at `options.limit` items. */
export function createAsyncRowChannel<T>(
	options?: AsyncRowChannelOptions,
): AsyncRowChannelInterface<T> {
	return new AsyncRowChannel<T>(options)
}

/** Creates an out-of-core SQLite scratch index for exact, LSH near-duplicate, and record-ID tracking. */
export function createStreamingDedupIndex(scratchDbPath: string): StreamingDedupIndex {
	const db = createSQLiteDatabase({ path: scratchDbPath })
	db.connect()
	db.execute(`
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

	const stmtClaimId = db.prepare('INSERT OR IGNORE INTO seen_record_ids (id) VALUES (?)')
	const stmtHasExact = db.prepare('SELECT 1 AS hit FROM exact_digests WHERE digest = ?')
	const stmtInsertExact = db.prepare('INSERT OR IGNORE INTO exact_digests (digest) VALUES (?)')
	const stmtInsertSig = db.prepare('INSERT INTO lsh_sigs (sig) VALUES (?)')
	const stmtFindBand = db.prepare(
		'SELECT row_id FROM lsh_bands WHERE band_key = ? ORDER BY row_id DESC LIMIT 32',
	)
	const stmtInsertBand = db.prepare(
		'INSERT OR IGNORE INTO lsh_bands (band_key, row_id) VALUES (?, ?)',
	)
	const stmtReadSig = db.prepare('SELECT sig FROM lsh_sigs WHERE row_id = ?')
	const stmtCountExact = db.prepare('SELECT COUNT(*) AS cnt FROM exact_digests')
	const stmtCountLsh = db.prepare('SELECT COUNT(*) AS cnt FROM lsh_sigs')

	return {
		get exactCount(): number {
			return readSQLiteNumber(stmtCountExact.get(), 'cnt')
		},
		get lshCount(): number {
			return readSQLiteNumber(stmtCountLsh.get(), 'cnt')
		},
		classify(
			contentDigestHex: string,
			text: string,
		): {
			readonly duplicate: boolean
			readonly cause?: 'exact' | 'near'
			readonly detail?: string
		} {
			const hit = stmtHasExact.get([contentDigestHex])
			if (hit !== undefined) {
				return { duplicate: true, cause: 'exact', detail: contentDigestHex }
			}
			const sig = computeMinHashSignature(text)
			const bandKeys: string[] = []
			const candidateIds = new Set<number>()
			for (
				let offset = 0;
				offset + DEFAULT_MINHASH_BAND_WIDTH <= sig.length;
				offset += DEFAULT_MINHASH_BAND_WIDTH
			) {
				const bandKey = `${String(offset)}:${String(sig[offset])},${String(sig[offset + 1])},${String(sig[offset + 2])},${String(sig[offset + 3])}`
				bandKeys.push(bandKey)
				for (const row of stmtFindBand.all([bandKey])) {
					const candidateId = readSQLiteNumber(row, 'row_id', -1)
					if (candidateId > 0) candidateIds.add(candidateId)
				}
			}
			for (const candidateId of candidateIds) {
				const sigRow = stmtReadSig.get([candidateId])
				const blob = sigRow?.['sig']
				if (blob instanceof Uint8Array && blob.byteLength === sig.byteLength) {
					const prevWords = new Uint32Array(
						blob.buffer,
						blob.byteOffset,
						Math.floor(blob.byteLength / 4),
					)
					if (measureMinHashSimilarity(sig, prevWords) >= DEFAULT_MINHASH_THRESHOLD) {
						return { duplicate: true, cause: 'near', detail: `row=${String(candidateId)}` }
					}
				}
			}
			db.transact(() => {
				stmtInsertExact.execute([contentDigestHex])
				const sigBytes = new Uint8Array(sig.buffer, sig.byteOffset, sig.byteLength)
				const insertedRow = stmtInsertSig.execute([sigBytes])
				const rowId = insertedRow.rowid
				if (rowId > 0) {
					for (const key of bandKeys) {
						stmtInsertBand.execute([key, rowId])
					}
				}
			})
			return { duplicate: false }
		},
		claim(id: Digest): boolean {
			const res = stmtClaimId.execute([id])
			return Number(res.changes) > 0
		},
		close(): void {
			db.close()
		},
	}
}

/** Creates an out-of-core SQLite accumulator tracking per-source metadata and rolling SHA-256 digests. */
export function createSourceAccumulator(scratchDbPath: string): SourceAccumulatorInterface {
	const db = createSQLiteDatabase({ path: scratchDbPath })
	db.connect()
	db.execute(`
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
	const stmtGet = db.prepare('SELECT digest FROM source_acc WHERE id = ?')
	const stmtInsert = db.prepare(
		'INSERT INTO source_acc (id, name, locator, publisher, date, licence, evidence, attribution, compilation, verified, digest) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
	)
	const stmtUpdate = db.prepare('UPDATE source_acc SET digest = ? WHERE id = ?')
	const stmtIter = db.prepare(
		'SELECT id, name, locator, publisher, date, licence, evidence, attribution, compilation, verified, digest FROM source_acc ORDER BY name ASC, id ASC',
	)
	const stmtCount = db.prepare('SELECT COUNT(*) AS cnt FROM source_acc')
	return {
		record(source: LakeSource, key: string, chunkDigest: Digest): void {
			const existing = stmtGet.get([source.id])
			const prevDigest = existing === undefined ? '' : readSQLiteString(existing, 'digest')
			const nextDigest = createHash('sha256')
				.update(`${prevDigest}\0${key}\0${chunkDigest}\n`, 'utf8')
				.digest('hex')
			if (existing === undefined) {
				stmtInsert.execute([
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
				stmtUpdate.execute([nextDigest, source.id])
			}
		},
		*iterate(): IterableIterator<LakeSource> {
			for (const row of stmtIter.iterate()) {
				yield rowToLakeSource(row)
			}
		},
		get count(): number {
			return readSQLiteNumber(stmtCount.get(), 'cnt')
		},
		close(): void {
			db.close()
		},
	}
}

/** Creates an out-of-core SQLite scratch index tracking prior release records, proofs, and revocations. */
export function createRecleanScratchIndex(scratchDbPath: string): RecleanScratchIndex {
	const db = createSQLiteDatabase({ path: scratchDbPath })
	db.connect()
	db.execute(`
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
	const stmtInsert = db.prepare(
		'INSERT OR IGNORE INTO prev_records (id, source_id, proof, subdomain, content_sha256, table_count, revoked) VALUES (?, ?, ?, ?, ?, ?, ?)',
	)
	const stmtLookup = db.prepare(
		'SELECT source_id, proof, subdomain, content_sha256, table_count, revoked FROM prev_records WHERE id = ?',
	)
	const stmtMark = db.prepare('UPDATE prev_records SET seen_new = 1 WHERE id = ?')
	const stmtTally = db.prepare(
		'UPDATE reclean_stats SET scanned = scanned + ?, tokens = tokens + ? WHERE id = 1',
	)
	const stmtCompareUpdate = db.prepare(
		'UPDATE reclean_stats SET retained = retained + ?, updated = updated + ?, promoted = promoted + ?, table_changes = table_changes + ?, pii_changes = pii_changes + ? WHERE id = 1',
	)
	const stmtReadStats = db.prepare(
		'SELECT scanned, tokens, retained, updated, promoted, table_changes, pii_changes FROM reclean_stats WHERE id = 1',
	)
	const stmtInsertQuarantine = db.prepare(
		'INSERT INTO carried_revocations (record_key, source_name, format, stage, reason, detail, occurred_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
	)
	const stmtCountQuarantine = db.prepare('SELECT COUNT(*) AS cnt FROM carried_revocations')
	const stmtIterQuarantine = db.prepare(
		'SELECT record_key, source_name, format, stage, reason, detail, occurred_at FROM carried_revocations ORDER BY seq ASC',
	)
	return {
		add(rows): void {
			db.transact(() => {
				for (const row of rows) {
					stmtInsert.execute([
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
		},
		lookup(id: Digest) {
			const row = stmtLookup.get([id])
			if (row === undefined) return undefined
			return Object.freeze({
				source: readSQLiteString(row, 'source_id'),
				proof: parseLakeLicenceProof(row['proof']),
				subdomain: readSQLiteString(row, 'subdomain'),
				content: readSQLiteString(row, 'content_sha256'),
				tables: readSQLiteNumber(row, 'table_count'),
				revoked: readSQLiteNumber(row, 'revoked') === 1,
			})
		},
		mark(id: Digest): void {
			stmtMark.execute([id])
		},
		tally(scannedCount: number, tokensCount: number): void {
			stmtTally.execute([scannedCount, tokensCount])
		},
		get scanned(): number {
			return readSQLiteNumber(stmtReadStats.get(), 'scanned')
		},
		get tokens(): number {
			return readSQLiteNumber(stmtReadStats.get(), 'tokens')
		},
		compare(record: RecleanDocumentInput): void {
			db.transact(() => {
				const prev = stmtLookup.get([record.id])
				const piiAdd = record.pii > 0 ? record.pii : 0
				if (prev === undefined || readSQLiteNumber(prev, 'revoked') === 1) {
					stmtCompareUpdate.execute([0, 0, 1, 0, piiAdd])
					return
				}
				stmtMark.execute([record.id])
				const sameContent = readSQLiteString(prev, 'content_sha256') === record.content
				const tablesChanged = readSQLiteNumber(prev, 'table_count') !== record.tables ? 1 : 0
				stmtCompareUpdate.execute([
					sameContent ? 1 : 0,
					sameContent ? 0 : 1,
					0,
					tablesChanged,
					piiAdd,
				])
			})
		},
		summary(): RecleanScratchSummary {
			const row = stmtReadStats.get()
			return Object.freeze({
				retained: readSQLiteNumber(row, 'retained'),
				updated: readSQLiteNumber(row, 'updated'),
				promoted: readSQLiteNumber(row, 'promoted'),
				changes: Object.freeze({
					tables: readSQLiteNumber(row, 'table_changes'),
					pii: readSQLiteNumber(row, 'pii_changes'),
				}),
			})
		},
		get revoked(): number {
			return readSQLiteNumber(stmtCountQuarantine.get(), 'cnt')
		},
		quarantine(events: readonly CatalogQuarantine[]): void {
			if (events.length === 0) return
			db.transact(() => {
				for (const event of events) {
					stmtInsertQuarantine.execute([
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
		},
		*quarantines(batchSize: number): IterableIterator<readonly CatalogQuarantine[]> {
			const size = Math.max(1, Math.floor(batchSize))
			const buffer: CatalogQuarantine[] = []
			for (const row of stmtIterQuarantine.iterate()) {
				const rawFormat = row['format']
				const rawDetail = row['detail']
				buffer.push(
					Object.freeze({
						key: readSQLiteString(row, 'record_key'),
						source: readSQLiteString(row, 'source_name'),
						...(typeof rawFormat === 'string' && rawFormat.length > 0
							? { format: parseLakeSourceFormatValue(rawFormat) }
							: {}),
						stage: readSQLiteString(row, 'stage'),
						reason: readSQLiteString(row, 'reason'),
						...(typeof rawDetail === 'string' ? { detail: rawDetail } : {}),
						date: readSQLiteString(row, 'occurred_at'),
					}),
				)
				if (buffer.length >= size) {
					yield buffer.splice(0, buffer.length)
				}
			}
			if (buffer.length > 0) {
				yield buffer.splice(0, buffer.length)
			}
		},
		close(): void {
			db.close()
		},
	}
}

/** Creates an out-of-core SQLite scratch sorter and budget selector for curriculum exports. */
export function createExportScratchIndex(scratchDbPath: string): ExportScratchIndex {
	const db = createSQLiteDatabase({ path: scratchDbPath })
	db.connect()
	db.execute(`
		PRAGMA journal_mode = WAL;
		PRAGMA synchronous = OFF;
		PRAGMA temp_store = MEMORY;
		CREATE TABLE IF NOT EXISTS candidates (
			rank TEXT NOT NULL,
			id TEXT NOT NULL,
			shard TEXT NOT NULL,
			tokens INTEGER NOT NULL,
			content_sha256 TEXT NOT NULL
		) STRICT;
		CREATE INDEX IF NOT EXISTS idx_candidates_rank ON candidates (rank, id);
		CREATE TABLE IF NOT EXISTS selected_docs (
			id TEXT PRIMARY KEY,
			shard TEXT NOT NULL,
			tokens INTEGER NOT NULL,
			content_sha256 TEXT NOT NULL
		) WITHOUT ROWID, STRICT;
		CREATE TABLE IF NOT EXISTS budget_state (
			id INTEGER PRIMARY KEY CHECK (id = 1),
			rows INTEGER NOT NULL,
			tokens INTEGER NOT NULL
		) WITHOUT ROWID, STRICT;
	`)
	const stmtInsertCandidate = db.prepare(
		'INSERT INTO candidates (rank, id, shard, tokens, content_sha256) VALUES (?, ?, ?, ?, ?)',
	)
	const stmtIterOrdered = db.prepare(
		'SELECT id, shard, tokens, content_sha256 FROM candidates ORDER BY rank ASC, id ASC',
	)
	const stmtInsertSelected = db.prepare(
		'INSERT OR IGNORE INTO selected_docs (id, shard, tokens, content_sha256) VALUES (?, ?, ?, ?)',
	)
	const stmtClearSelected = db.prepare('DELETE FROM selected_docs')
	const stmtResetBudget = db.prepare(
		'INSERT OR REPLACE INTO budget_state (id, rows, tokens) VALUES (1, 0, 0)',
	)
	const stmtReadBudget = db.prepare('SELECT rows, tokens FROM budget_state WHERE id = 1')
	const stmtUpdateBudget = db.prepare('UPDATE budget_state SET rows = ?, tokens = ? WHERE id = 1')
	const stmtListShards = db.prepare('SELECT DISTINCT shard FROM selected_docs ORDER BY shard ASC')
	const stmtLookupSelected = db.prepare(
		'SELECT content_sha256, tokens FROM selected_docs WHERE id = ?',
	)
	return {
		add(rows): void {
			db.transact(() => {
				for (const row of rows) {
					stmtInsertCandidate.execute([row.rank, row.id, row.shard, row.tokens, row.content])
				}
			})
		},
		select(budget: number): {
			readonly rows: number
			readonly tokens: number
		} {
			db.transact(() => {
				stmtClearSelected.execute()
				stmtResetBudget.execute()
				for (const row of stmtIterOrdered.iterate()) {
					const stateRow = stmtReadBudget.get()
					const curRows = readSQLiteNumber(stateRow, 'rows')
					const curTokens = readSQLiteNumber(stateRow, 'tokens')
					const id = readSQLiteString(row, 'id')
					const shard = readSQLiteString(row, 'shard')
					const tokens = readSQLiteNumber(row, 'tokens')
					const content = readSQLiteString(row, 'content_sha256')
					if (curTokens + tokens > budget) continue
					stmtInsertSelected.execute([id, shard, tokens, content])
					const nextTokens = curTokens + tokens
					stmtUpdateBudget.execute([curRows + 1, nextTokens])
					if (nextTokens >= budget) break
				}
			})
			const finalRow = stmtReadBudget.get()
			return Object.freeze({
				rows: readSQLiteNumber(finalRow, 'rows'),
				tokens: readSQLiteNumber(finalRow, 'tokens'),
			})
		},
		shards(): readonly string[] {
			return Object.freeze(stmtListShards.all().map((row) => readSQLiteString(row, 'shard')))
		},
		get(id: Digest): { readonly content: Digest; readonly tokens: number } | undefined {
			const row = stmtLookupSelected.get([id])
			if (row === undefined) return undefined
			return Object.freeze({
				content: readSQLiteString(row, 'content_sha256'),
				tokens: readSQLiteNumber(row, 'tokens'),
			})
		},
		close(): void {
			db.close()
		},
	}
}

/** Creates an out-of-core SQLite set tracking shard records during Gate 4 release publishing. */
export function createPublishSeenIndex(scratchDbPath: string): PublishSeenIndex {
	const db = createSQLiteDatabase({ path: scratchDbPath })
	db.connect()
	db.execute(`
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
	const stmtClaim = db.prepare('INSERT OR IGNORE INTO seen_records (id) VALUES (?)')
	const stmtBumpTotals = db.prepare(
		'UPDATE seen_totals SET rows = rows + 1, tokens = tokens + ? WHERE id = 1',
	)
	const stmtReadTotals = db.prepare('SELECT rows, tokens FROM seen_totals WHERE id = 1')
	return {
		claim(id: Digest, tokens = 0): boolean {
			const added = db.transact(() => {
				const res = stmtClaim.execute([id])
				if (Number(res.changes) > 0) {
					stmtBumpTotals.execute([tokens])
					return true
				}
				return false
			})
			return added
		},
		get rows(): number {
			return readSQLiteNumber(stmtReadTotals.get(), 'rows')
		},
		get tokens(): number {
			return readSQLiteNumber(stmtReadTotals.get(), 'tokens')
		},
		close(): void {
			db.close()
		},
	}
}

/** Creates a streaming `ShardWriterInterface` bound to validated shard options. */
export function createShardWriter(options: ShardWriterOptions): ShardWriterInterface {
	return new ShardWriter(options)
}
