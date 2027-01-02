import type { IntakeInterface } from '@orkestrel/intake'
import type { Digest, TokenizerInterface } from '@orkestrel/infer'
import type { SQLiteDatabaseInterface, SQLiteStatementInterface } from '@orkestrel/sqlite'
import type {
	ContextVerdictProfile,
	FoundryHygieneProfile,
	FoundryLicence,
	FoundryOrigin,
	FoundryRevocation,
	FoundryScorerOptions,
	FoundryTier,
	FoundryVerifierClass,
	FoundryZone,
	LakeDensityClass,
	LakeDocument,
	LakeLicenceProof,
	LakeModality,
	LakeRecleanDiff,
	LakeReleaseManifest,
	LakeShard,
	LakeShardRow,
	LakeSignalMode,
	LakeSource,
	LakeSourceFormat,
	LakeStructure,
	LakeTokenBucket,
	LakeTokenCount,
	ProseArtifactCode,
	ProseEditClass,
	ProseRepairTag,
	ProseVerdictProfile,
} from '@src/core'
import type { FOUNDRY_DEDUP_MODES, FOUNDRY_METRICS } from './constants.js'

/** Names the deduplication index backend selected for an ingestion run. */
export type LakeDedupMode = (typeof FOUNDRY_DEDUP_MODES)[number]

/** Names one measured lake stage, one of the `FOUNDRY_METRICS` members.
 * @remarks A lake stage is a timed part of a lake call, never a scorer figure such as the one
 * `FoundryBar.metric` names. */
export type FoundryMetricName = (typeof FOUNDRY_METRICS)[number]

/** Carries the work, cache, processor, memory, and queue figures of one measured stage.
 * @remarks `FOUNDRY_METRICS` states which members each stage carries and what each counts there.
 * An absent member was not measured; it never means zero. `worker` is the zero-based index of the
 * reporting worker thread, absent on the calling thread. `rows` and `bytes` count work the stage
 * completed. `cpu` is the user plus system milliseconds the reporting thread consumed over the
 * same spans as the stage's wall time, so `cpu` divided by that wall time is the thread's busy
 * share in the stage. A span left open across an `await` counts everything the reporting thread
 * runs until the span closes, whichever stage owns that work, and counts no other thread. `cpu`
 * is absent on a stage that was tallied and never started. `cache.hits` counts the lookups a cache
 * answered and `cache.misses` the lookups it did not. `queue.peak` is the largest queued count
 * observed, in the unit the stage names, and `queue.wait` is the milliseconds a producer stood
 * parked on a full queue.
 *
 * `memory` is the signed byte change over a window: `resident` for the whole process and `heap`
 * for the reporting thread. Only these readings carry it: a whole-call stage (`seal`, `ingest`,
 * `reclean`, `export`) on the calling thread, where the window is the stage's one span; a
 * worker's `spawn`; and a worker's `clean`. `resident` is process-wide, so a worker's window also
 * holds what every other thread allocated: read `resident` from the whole-call stage. A stopwatch
 * reads memory only for a stage that carries it, when the stage's first span opens and each time
 * its last open span closes, so reads fall at the ends of a call or of a worker batch and never
 * per row. */
export interface FoundryReading {
	readonly worker?: number
	readonly rows?: number
	readonly bytes?: number
	readonly cpu?: number
	readonly cache?: { readonly hits: number; readonly misses: number }
	readonly memory?: { readonly resident: number; readonly heap: number }
	readonly queue?: { readonly peak: number; readonly wait: number }
}

/** Receives one stage's name, wall milliseconds, and reading.
 * @remarks `value` is the elapsed milliseconds covered by the union of the stage's spans on the
 * reporting thread: overlapping spans of one stage count one time, and a span left open across an
 * `await` includes the time parked. `value` is 0 for a stage that was tallied and never started.
 *
 * Per metered call, a stage arrives at most one time from the calling thread and at most one time
 * from each worker thread. Readings of one stopwatch arrive in `FOUNDRY_METRICS` order. A
 * worker's readings arrive when that worker posts them, and those of a nested ingestion arrive
 * before `reclean`. A call that throws still reports the stages it measured.
 *
 * To combine readings that share a name across threads, sum `value`, `rows`, `bytes`, `cpu`,
 * `cache.hits`, `cache.misses`, and `queue.wait`; take the larger `queue.peak`; never sum
 * `memory`. A summed `value` is thread time and can exceed the call's elapsed time.
 *
 * A throw from the handler is contained and the thrown error is discarded: it stops neither the
 * call nor the remaining reports. With no `metric` passed, telemetry reads no clock, no processor
 * time, and no memory figure. The handler is synchronous: a promise it returns is not awaited, and
 * its rejection is not contained. */
export type FoundryMetricHandler = (
	name: FoundryMetricName,
	value: number,
	reading: FoundryReading,
) => void

/** Configures a `FoundryStopwatch` for one metered call on one thread.
 * @remarks `metric` receives each stage reading. `worker` is the zero-based index of the worker
 * thread the stopwatch runs on, copied to every reading it reports; omit it on the calling
 * thread. */
export interface FoundryStopwatchOptions {
	readonly metric: FoundryMetricHandler
	readonly worker?: number
}

/** Accumulates stage spans for one metered call on one thread and reports each measured stage one time.
 * @remarks The stopwatch observes and never throws: each method states through its return value
 * whether the call took effect. Spans of one stage nest by count: `start` on a stage with an open
 * span opens one more, `stop(name)` closes one, and wall and processor time accumulate while at
 * least one span of the stage is open. A stage is measured after its first `start` or `tally`.
 * From the call of the final `stop()`, including inside the handler, `start` and `tally` have no
 * effect and return `false`, `stop(name)` returns `false`, and a repeated `stop()` reports nothing.
 * Every component that runs on the same thread inside the call shares one stopwatch, and only its
 * creator calls `stop()`. An ingestion inside a reclean is its own metered call with its own
 * stopwatch. */
export interface FoundryStopwatchInterface {
	/** Opens one more span of the named stage.
	 * @returns True if the span opened; false otherwise. */
	start(name: FoundryMetricName): boolean
	/** Ends the stopwatch with `stop()`, or closes one span of the named stage with `stop(name)`; only `stop()` is final.
	 * @remarks `stop()` closes every open span and reports each measured stage in `FOUNDRY_METRICS`
	 * order. `stop(name)` leaves the stopwatch live, so a later `start` of that stage opens a span.
	 * @returns True if `stop(name)` closed a span; false otherwise. */
	stop(): void
	// Closes one span of the named stage and leaves the stopwatch live. True if a span closed; false otherwise.
	stop(name: FoundryMetricName): boolean
	/** Tallies completed work into the named stage's reading and marks the stage measured: sums rows, bytes, hits, misses, and wait, and keeps the larger peak.
	 * @returns True if the work was tallied; false otherwise. */
	tally(
		name: FoundryMetricName,
		work: Pick<FoundryReading, 'rows' | 'bytes' | 'cache' | 'queue'>,
	): boolean
}

/** Accumulates the spans and tallies of one stage on one thread for a `FoundryStopwatch`.
 * @remarks `measured` is true after the first `start` or `tally`. `value` is the wall milliseconds
 * covered by the union of the closed spans, and `reading` carries the figures measured so far. */
export interface FoundryStageInterface {
	readonly measured: boolean
	readonly value: number
	readonly reading: Omit<FoundryReading, 'worker'>
	/** Opens one more span and marks the stage measured. */
	start(): void
	/** Closes one span.
	 * @returns True if a span closed; false otherwise. */
	stop(): boolean
	/** Closes every open span. */
	close(): void
	/** Tallies completed work and marks the stage measured: sums rows, bytes, hits, misses, and wait, and keeps the larger peak. */
	tally(work: Pick<FoundryReading, 'rows' | 'bytes' | 'cache' | 'queue'>): void
}

/** Locates a serialized tokenizer by path and digest so each worker thread can load its own copy. */
export interface LakeTokenizerDescriptor {
	readonly path: string
	readonly digest: Digest
}

/** Configures the resumable clean-result cache bound to one source digest. */
export interface LakeCleanCacheOptions {
	readonly directory: string
	readonly key: string
	readonly sourceDigest: Digest
}

/** Configures capacity, similarity, and LSH banding limits for `MemoryDedupIndex`. */
export interface MemoryDedupIndexOptions {
	readonly capacity?: number
	readonly threshold?: number
	readonly bandWidth?: number
	readonly maxBucketEntries?: number
}

/** Describes one record or artifact screened before it leaves the workstation in a sovereign release. */
export interface SovereignOutboundCandidate {
	readonly zone: FoundryZone
	readonly origin: FoundryOrigin
	readonly eligible: boolean
	readonly revoked: boolean
	readonly depth?: number
	readonly licence: string
	readonly evidence: string
	readonly attribution?: string
	readonly path?: string
}

/** Configures optional version, digest, coverage, and length limit metadata for `InterpretScorer`. */
export interface FoundryInterpretScorerOptions extends FoundryScorerOptions {
	readonly coverage?: number
	readonly length?: number
}

/** Configures an isolated SQLite catalog connection bound to a single trust zone. */
export interface CatalogStoreOptions {
	readonly zone: FoundryZone
	readonly path: string
	readonly readonly?: boolean
	readonly timeout?: number
}

/** Summarizes catalog metadata stored in `catalog_meta`.
 * @remarks `versions.signals` holds the `FOUNDRY_SIGNALS_VERSION` and `signals` the signal mode of
 * the ingestion that stamped the catalog last. */
export interface CatalogMeta {
	readonly schema: number
	readonly zone: FoundryZone
	readonly seal: Digest
	readonly versions: {
		readonly pii: string
		readonly hygiene: string
		readonly signals: string
	}
	readonly signals: LakeSignalMode
	readonly updated: string
}

/** Carries updated stamp fields recorded on `catalog_meta`.
 * @remarks An omitted member keeps the stored value. */
export interface CatalogMetaUpdate {
	readonly seal: Digest
	readonly versions?: {
		readonly pii?: string
		readonly hygiene?: string
		readonly signals?: string
	}
	readonly signals?: LakeSignalMode
}

/** Filters cataloged records deterministically without exposing raw SQL. */
export interface CatalogQuery {
	readonly domain?: string
	readonly category?: string
	readonly language?: string
	readonly modality?: LakeModality
	readonly licence?: string
	readonly bucket?: LakeTokenBucket
	readonly density?: LakeDensityClass
	readonly origin?: FoundryOrigin
	readonly verifier?: FoundryVerifierClass
	readonly generator?: string
	readonly tier?: FoundryTier
	readonly ceiling?: number
	readonly revoked?: boolean
	readonly limit?: number
	readonly offset?: number
}

/** Carries one atomic batch written into a zone catalog. */
export interface CatalogInsertBatch {
	readonly sources: readonly LakeSource[]
	readonly shards: readonly LakeShard[]
	readonly documents: readonly LakeDocument[]
	readonly counts?: readonly LakeTokenCount[]
}

/** Summarizes an atomic catalog write batch result. */
export interface CatalogInsertResult {
	readonly inserted: number
	readonly skipped: number
}

/** Records one append-only quarantine failure stored inside `stress-lake.sqlite`. */
export interface CatalogQuarantine {
	readonly key: string
	readonly source: string
	readonly format?: LakeSourceFormat
	readonly stage: string
	readonly reason: string
	readonly detail?: string
	readonly date: string
}

/** Records an append-only revocation against a cataloged record digest. */
export interface CatalogTombstone {
	readonly record: Digest
	readonly revocation: FoundryRevocation
	readonly evidence: string
	readonly date: string
}

/** Reports per-licence aggregate counts inside a zone catalog. */
export interface CatalogLicenceStat {
	readonly licence: string
	readonly rows: number
	readonly tokens: number
	readonly tables: number
}

/** Summarizes aggregate counts for one isolated SQLite catalog. */
export interface CatalogStats {
	readonly zone: FoundryZone
	readonly seal: Digest
	readonly rows: number
	readonly revoked: number
	readonly tokens: number
	readonly tables: number
	readonly shards: number
	readonly licences: readonly CatalogLicenceStat[]
}

/** Carries a flat scalar projection of one cataloged record for fast shard reconciliation and export (`chunk` mirrors `records.chunk_index`/`records.chunk_count`; `tokenizer` mirrors `records.tokenizer`). */
export interface CatalogRecordSummary {
	readonly id: Digest
	readonly source: Digest
	readonly key: string
	readonly cluster: string
	readonly licence: string
	readonly evidence: string
	readonly attribution?: string
	readonly zone: FoundryZone
	readonly eligible: boolean
	readonly revoked: boolean
	readonly seal: Digest
	readonly category: string
	readonly domain: string
	readonly subdomain: string
	readonly language: string
	readonly modality: LakeModality
	readonly structure: LakeStructure
	readonly format: LakeSourceFormat
	readonly origin: FoundryOrigin
	readonly verifier?: FoundryVerifierClass
	readonly generator: string
	readonly content: Digest
	readonly parent: Digest
	readonly signature: string
	readonly shard: string
	readonly line: number
	readonly offset: number
	readonly length: number
	readonly characters: number
	readonly chunk: {
		readonly index: number
		readonly count: number
	}
	readonly tokens: number
	readonly tokenizer?: string
	readonly tables: number
	readonly pii: number
}

/** Exposes strict typed access over one isolated SQLite zone catalog (`PRAGMA database_list` === 1). */
export interface CatalogStoreInterface {
	readonly zone: FoundryZone
	readonly path: string
	/** Connects to the SQLite catalog database and enforces zone isolation. */
	open(): void
	/** Closes the underlying SQLite connection safely. */
	close(): void
	/** Reclaims deleted SQLite space and refreshes query statistics. */
	compact(): void
	/** Reads the current catalog metadata row, or returns undefined before initialization. */
	meta(): CatalogMeta | undefined
	/** Updates the catalog seal snapshot digest, cleaner versions, and signal mode. */
	stamp(update: CatalogMetaUpdate): void
	/** Retrieves one stored source entry by digest, if present. */
	source(id: Digest): LakeSource | undefined
	/** Lists every stored source entry ordered by name and digest. */
	sources(): readonly LakeSource[]
	/** Retrieves one stored shard entry by identifier, if present. */
	shard(id: string): LakeShard | undefined
	/** Lists every stored shard entry sorted by path and identifier. */
	shards(): readonly LakeShard[]
	/** Retrieves one stored document entry by digest, if present. */
	record(id: Digest): LakeDocument | undefined
	/** Checks whether a record matches the given digest or, when supplied, content digest. */
	has(id: Digest, content?: Digest): boolean
	/** Streams flat scalar record summaries across the catalog or a single shard ordered by `shard, line_number, byte_offset`. */
	scan(shard?: string): IterableIterator<CatalogRecordSummary>
	/** Returns all documents matching the supplied axis filters. */
	query(filter: CatalogQuery): readonly LakeDocument[]
	/** Streams documents matching the supplied axis filters incrementally. */
	iterate(filter: CatalogQuery): IterableIterator<LakeDocument>
	/** Writes sources, shards, documents, and token counts atomically. */
	insert(batch: CatalogInsertBatch): CatalogInsertResult
	/** Lists recorded quarantine events up to the requested limit. */
	quarantines(limit?: number): readonly CatalogQuarantine[]
	/** Appends one batch of quarantine event records atomically. */
	quarantine(events: readonly CatalogQuarantine[]): number
	/** Marks one stored document as revoked with audit provenance. */
	revoke(tombstone: CatalogTombstone): boolean
	/** Computes row, token, licence, and revocation totals across the catalog. */
	stats(): CatalogStats
}

/** Configures building or querying the local cryptographic `seal-exclusions.sqlite` vault. */
export interface SealGuardOptions {
	readonly database: string
	readonly key?: string
	readonly patterns?: readonly RegExp[]
	readonly windows?: readonly number[]
	readonly recheck?: number
}

/** Specifies local sealed suite files, ledger files, and FinQA tickers hashed into `seal-exclusions.sqlite`.
 * @remarks Pass `metric` to receive the `seal` stage reading. */
export interface SealBuildInput {
	readonly sealed: readonly string[]
	readonly ledgers?: readonly string[]
	readonly tickers?: readonly string[]
	readonly metric?: FoundryMetricHandler
}

/** Summarizes the local sealed exclusion index without exposing sealed plaintext or raw hashes. */
export interface SealSnapshot {
	readonly digest: Digest
	readonly created: string
	readonly files: number
	readonly records: number
	readonly shingles: number
	readonly entities: number
	readonly ledgers: Readonly<Record<string, string | undefined>>
}

/** Reports the result of screening candidate text or file paths against `SealGuard`. */
export interface SealCheckResult {
	readonly clean: boolean
	readonly match?: 'path' | 'file_digest' | 'exact_hmac' | 'shingle_hmac' | 'entity_hmac'
	readonly detail?: string
}

/** Summarizes iterative symlink traversal across physical hops and dangling-link detection. */
export interface SymlinkResolution {
	readonly visited: readonly string[]
	readonly terminal: string
	readonly dangling: boolean
}

/** Guards against accidental sealed evaluation contamination in cleaned shards and cloud exports. */
export interface SealGuardInterface {
	readonly database: string
	readonly key: string
	readonly digest: Digest
	/** Hashes sealed files, ledgers, and tickers into the local seal vault. */
	build(input: SealBuildInput): SealSnapshot
	/** Reads and verifies the stored seal index metadata and Bloom filter. */
	snapshot(): SealSnapshot
	/** Refuses any forbidden path pattern or SHA-256 sealed-file digest match. */
	guard(targetPath: string): void
	/** Screens candidate text against exact, windowed shingle, and entity HMAC sets. */
	scan(candidate: string): SealCheckResult
	/** Verifies sealed look ledgers against look limits, append-only baselines, and mid-run invariance. */
	ledgers(
		paths?: readonly string[],
		before?: Readonly<Record<string, string | undefined>>,
	): Readonly<Record<string, string | undefined>>
	/** Closes the underlying seal vault database connection. */
	close(): void
}

/** Describes one entry header inside a ZIP/tar.gz archive. */
export interface ArchiveEntry {
	readonly path: string
	readonly bytes: {
		readonly compressed: number
		readonly raw: number
	}
}

/** Delivers an extracted safe entry buffer alongside header metadata. */
export interface ArchivePayload {
	readonly path: string
	readonly bytes: Uint8Array
}

/** Delivers one bounded byte chunk streamed from an archive member entry. */
export interface ArchiveStreamChunk {
	readonly path: string
	readonly bytes: Uint8Array
	readonly done: boolean
}

/** Configures bounded chunk size for incremental archive streaming. */
export interface ArchiveStreamOptions {
	readonly chunk?: number
}

/** Configures archive streaming limits guarding against zip bombs and path traversal. */
export interface ArchiveReaderOptions {
	readonly limits?: {
		readonly entries?: number
		readonly entry?: number
		readonly total?: number
		readonly ratio?: number
	}
}

/** Lists, streams, and inspects entries safely from ZIP/ZIP64 and tar.gz archives. */
export interface ArchiveReaderInterface {
	/** Reads and validates archive headers without buffering regular-file payloads to RAM. */
	list(archivePath: string): Promise<readonly ArchiveEntry[]>
	/** Materializes validated archive member payloads one entry at a time under `limits.entry`. */
	extract(archivePath: string): AsyncGenerator<ArchivePayload>
	/** Streams verified archive member payloads in bounded chunks (`O(1)` memory). */
	stream(archivePath: string, options?: ArchiveStreamOptions): AsyncGenerator<ArchiveStreamChunk>
}

/** Configures sharded JSONL/JSONL.ZST defaults on a `ShardStore`. */
export interface ShardStoreOptions {
	readonly limit?: number
	readonly compress?: boolean
	readonly level?: number
}

/** Configures per-write sharded JSONL/JSONL.ZST output sizing and determinism.
 * @remarks Pass `locate` to stream per-row offsets incrementally without retaining a full heap array.
 * Pass `stopwatch` to meter this write as the `shard` stage of your metered call: the write opens
 * and closes `shard` spans and tallies rows and bytes on it, and never ends it. End the stopwatch
 * with `stop()` after the write settles. */
export interface ShardWriteOptions {
	readonly release: string
	readonly zone: FoundryZone
	readonly prefix?: string
	readonly limit?: number
	readonly compress?: boolean
	readonly level?: number
	readonly locate?: (location: ShardRowLocation) => void
	readonly stopwatch?: FoundryStopwatchInterface
}

/** Configures construction options for a single-use `ShardWriter` instance.
 * @remarks Pass `stopwatch` to meter `write` and `finish` as the `shard` stage of your metered
 * call. The writer opens and closes `shard` spans and tallies rows and bytes on it, and never
 * ends it. */
export interface ShardWriterOptions {
	readonly directory: string
	readonly release: string
	readonly zone: FoundryZone
	readonly prefix?: string
	readonly limit?: number
	readonly compress?: boolean
	readonly level?: number
	readonly locate?: (location: ShardRowLocation) => void
	readonly stopwatch?: FoundryStopwatchInterface
}

/** Maps a written row digest to its shard id, line number, byte offset, and byte length. */
export interface ShardRowLocation {
	readonly record: Digest
	readonly shard: string
	readonly line: number
	readonly offset: number
	readonly length: number
}

/** Records written shards paired with per-row byte offsets inside the uncompressed JSONL frame. */
export interface ShardWriteResult {
	readonly shards: readonly LakeShard[]
	readonly locations: readonly ShardRowLocation[]
}

/** Streams deterministic shard files with native Node `zstd` compression and SHA-256 tallies. */
export interface ShardStoreInterface {
	/** Writes rotated JSONL or Zstandard shard files and computes SHA-256 tallies. */
	write(
		directory: string,
		rows: AsyncIterable<LakeShardRow> | Iterable<LakeShardRow>,
		options: ShardWriteOptions,
	): Promise<ShardWriteResult>
	/** Streams and validates rows from one shard file lazily. */
	read(shardPath: string): AsyncGenerator<LakeShardRow>
}

/** Configures staging path, file naming, and segment index for one `ShardSegment`. */
export interface ShardSegmentOptions {
	readonly directory: string
	readonly prefix: string
	readonly index: number
}

/** Manages the open file descriptor and incremental hash of one active JSONL shard segment. */
export interface ShardSegmentInterface {
	readonly id: string
	readonly filename: string
	readonly staging: string
	readonly rows: number
	readonly bytes: number
	readonly closed: boolean
	/** Appends encoded UTF-8 bytes to the active segment and returns its 1-based line and byte offset. */
	append(bytes: Uint8Array): { readonly line: number; readonly offset: number }
	/** Closes the underlying file descriptor idempotently. */
	close(): void
	/** Finalizes and returns the lowercase SHA-256 hex digest of written raw bytes. */
	digest(): string
}

/** Manages per-call streaming shard rotation, Zstandard compression, and location spool state. */
export interface ShardWriterInterface {
	/** Writes one canonical shard row, rotating to a new shard file when raw size exceeds limit. */
	write(row: LakeShardRow): Promise<void>
	/** Finalizes the active shard handle and returns all written shard descriptors and locations. */
	finish(): Promise<ShardWriteResult>
	/** Closes, cancels in-flight compression, and cleans up unfinished shard files on failure or abort. */
	abort(): Promise<void>
}

/** Decodes one buffer of concatenated zstd frames into its raw bytes, throwing on malformed input. */
export type ZstdDecodeFunction = (data: Uint8Array) => Uint8Array

/** Configures level, frame size, parallelism, and cancellation for independent-frame zstd output. */
export interface ZstdFrameOptions {
	readonly level?: number
	readonly block?: number
	readonly concurrency?: number
	readonly signal?: AbortSignal
}

/** Reports the compressed byte count and SHA-256 digest of a finished zstd frame file. */
export interface ZstdFrameResult {
	readonly bytes: number
	readonly digest: Digest
}

/** Compresses a byte stream into one file of concatenated, independently decodable zstd frames. */
export interface ZstdFrameWriterInterface {
	/** Accepts the next bytes or UTF-8 text, resolving when the writer can take more. */
	write(chunk: Uint8Array | string): Promise<void>
	/** Flushes every remaining frame, closes the file, and returns its byte count and digest. */
	finish(): Promise<ZstdFrameResult>
	/** Stops compression, waits for in-flight frames to settle, and removes the output file. */
	abort(): Promise<void>
}

/** Carries the hygiene and signals a stored release recorded for one cleaned chunk, with the inputs that decided them.
 * @remarks `content` is the SHA-256 of the stored chunk text, and `format`, `origin`, and
 * `structure` are the stored taxonomy values. A cleaner created with `reuse` carries `hygiene`
 * forward when the chunk it cleaned in this pass has an equal `content` digest, equal text, and an
 * equal `format`. It carries `signals` forward when, in addition, `origin` equals the input's
 * `origin`, `structure` equals the input's `structure` hint, and the cleaner runs in `full` signal
 * mode. An absent `hygiene` or `signals` member was not offered and is computed. The creator of a
 * prior answers for the release-level inputs: the stored hygiene version, signals version, and
 * signal mode. A seal verdict and a token count are never carried. */
export interface LakeCleanPrior {
	readonly content: Digest
	readonly format: LakeSourceFormat
	readonly origin: FoundryOrigin
	readonly structure: LakeStructure
	readonly hygiene?: LakeDocument['hygiene']
	readonly signals?: {
		readonly modality: LakeModality
		readonly metrics: LakeDocument['metrics']
		readonly signals: LakeDocument['signals']
		readonly signature: string
	}
}

/** Describes one raw record submitted to `LakePipeline.ingest`.
 * @remarks `prior` carries what a stored release recorded for this record's text. A cleaner reads
 * it only when created with `reuse`; every other cleaner ignores it. */
export interface LakeRawInput {
	readonly key: string
	readonly source: {
		readonly name: string
		readonly locator: string
		readonly publisher?: string
		readonly date?: string
	}
	readonly format?: LakeSourceFormat
	readonly encoding?: 'utf8' | 'windows-1252'
	readonly domain?: string
	readonly subdomain?: string
	readonly language?: string
	readonly structure?: LakeStructure
	readonly origin?: FoundryOrigin
	readonly verifier?: FoundryVerifierClass
	readonly generator?: string
	readonly canonical?: boolean
	readonly parent?: Digest
	readonly chunk?: {
		readonly index: number
		readonly count: number
	}
	readonly payload: string | Uint8Array
	readonly licence: {
		readonly identifier: string
		readonly evidence: string
		readonly proof?: LakeLicenceProof
		readonly attribution?: string
		readonly compilation?: string
		readonly verified?: boolean
	}
	readonly prior?: LakeCleanPrior
}

/** Streams parsed records from an external isolated Parquet conversion command. */
export type LakeParquetFunction = (path: string) => AsyncIterable<LakeRawInput>

/** Configures `LakePipeline` defaults and optional external Parquet stream adapter.
 * @remarks If `reuse` is `true`, cleaners carry each input's `prior` forward where its key
 * matches; if `false`, they ignore `prior`. Pass `true` only when every `prior` comes from a
 * release you verified. Default: `false`. */
export interface LakePipelineOptions {
	readonly batch?: number
	readonly workers?: number
	readonly shards?: ShardStoreOptions
	readonly parquet?: LakeParquetFunction
	readonly dedup?: LakeDedupMode
	readonly signals?: LakeSignalMode
	readonly reuse?: boolean
}

/** Configures an end-to-end streaming ingestion run writing isolated zone SQLite DBs and shards.
 * @remarks Pass `metric` to receive the `ingest` stage reading and those of the stages inside it. */
export interface LakeIngestInput {
	readonly release: string
	readonly root: string
	readonly inputs: AsyncIterable<LakeRawInput> | Iterable<LakeRawInput>
	readonly seal: SealGuardInterface
	readonly version?: number
	readonly tokenizer?:
		| {
				readonly instance: TokenizerInterface
				readonly digest: Digest
				readonly path?: string
		  }
		| LakeTokenizerDescriptor
	readonly cache?: LakeCleanCacheOptions
	readonly compress?: boolean
	readonly ledgers?: readonly string[]
	readonly metric?: FoundryMetricHandler
}

/** Summarizes completed zone outputs emitted by `LakePipeline.ingest`. */
export interface LakeIngestResult {
	readonly release: string
	readonly sovereign?: LakeReleaseManifest
	readonly counts: {
		readonly sovereign: number
		readonly adapter: number
		readonly stress: number
		readonly quarantined: number
		readonly duplicate: number
		readonly seal: number
		readonly pii: number
	}
}

/** Routes raw heterogeneous corpus records into clean zone-isolated shards and SQLite catalogs. */
export interface LakePipelineInterface {
	/** Cleans, screens, and persists raw corpus entries into isolated zone catalogs and shards. */
	ingest(input: LakeIngestInput): Promise<LakeIngestResult>
}

/** Configures `LakeRecleaner` batching, shard defaults, and cleaner worker parallelism.
 * @remarks If `reuse` is `true`, a reclean carries the stored hygiene and signals of a row forward
 * when the source catalog matches its manifest digest, the stored versions equal the active ones,
 * and the row's text is unchanged by this pass; if `false`, it computes every value. Both produce
 * the same release bytes. Default: `true`. */
export interface LakeRecleanerOptions {
	readonly batch?: number
	readonly shards?: ShardStoreOptions
	readonly workers?: number
	readonly dedup?: LakeDedupMode
	readonly signals?: LakeSignalMode
	readonly reuse?: boolean
}

/** Configures an immutable versioned re-clean pass from an existing release/catalog into `v(N+1)`.
 * @remarks Pass `metric` to receive the `reclean` stage reading and those of the ingestion inside it. */
export interface LakeRecleanInput {
	readonly source: string
	readonly release: string
	readonly root: string
	readonly seal: SealGuardInterface
	readonly tokenizer?:
		| {
				readonly instance: TokenizerInterface
				readonly digest: Digest
				readonly path?: string
		  }
		| LakeTokenizerDescriptor
	readonly compress?: boolean
	readonly ledgers?: readonly string[]
	readonly metric?: FoundryMetricHandler
}

/** Summarizes diff and output manifests produced by `LakeRecleaner.reclean`. */
export interface LakeRecleanResult {
	readonly release: string
	readonly manifest: LakeReleaseManifest
	readonly diff: LakeRecleanDiff
}

/** Re-cleans an existing release under upgraded cleaners, parser versions, and seal digest into `v(N+1)`. */
export interface LakeRecleanerInterface {
	/** Upgrades a sovereign release into an immutable next version under active seals. */
	reclean(input: LakeRecleanInput): Promise<LakeRecleanResult>
}

/** Configures `LakeExporter` defaults. */
export interface LakeExporterOptions {
	readonly batch?: number
}

/** Encodes UTF-8 text into model token ids for exact export chunking. */
export type LakeTokenizerFunction = (text: string) => readonly number[]

/** Configures deterministic curriculum sampling from `sovereign-lake.sqlite` to a `kiln`-ready feed.
 * @remarks Pass `metric` to receive the `export` stage reading. */
export interface LakeExportInput {
	readonly root: string
	readonly release: string
	readonly out: string
	readonly seal: SealGuardInterface
	readonly budget: number
	readonly seed?: number
	readonly context?: number
	readonly tokenizer?: LakeTokenizerFunction
	readonly query?: CatalogQuery
	readonly ledgers?: readonly string[]
	readonly metric?: FoundryMetricHandler
}

/** Summarizes an exported `kiln`-compatible sovereign scratch feed. */
export interface LakeExportResult {
	readonly out: string
	readonly release: string
	readonly rows: number
	readonly tokens: number
	readonly digest: Digest
	readonly seal: Digest
}

/** Materializes deterministic curriculum slices from `sovereign-lake.sqlite` into `kiln` JSONL feeds. */
export interface LakeExporterInterface {
	/** Writes a deterministic seeded JSONL slice bounded by the requested token budget. */
	export(input: LakeExportInput): Promise<LakeExportResult>
}

/** Describes one remote file entry returned by `DriveClientInterface.list`. */
export interface DriveRemoteEntry {
	readonly id: string
	readonly name: string
	readonly bytes: number
}

/** Abstracts subprocess execution for CLI-backed Drive transports. */
export type ExternalCommandFunction = (
	command: string,
	args: readonly string[],
	options?: { readonly timeout?: number; readonly limit?: number },
) => Promise<{ readonly stdout: string; readonly stderr: string }>

/** Configures `GDriveClient` subprocess timeout, buffer `limit`, optional GCP quota `project`, `runner` seam, and transient retry controls. */
export interface GDriveClientOptions {
	readonly timeout?: number
	readonly limit?: number
	readonly project?: string
	readonly runner?: ExternalCommandFunction
	readonly retries?: number
	readonly delay?: number
}

/** Abstracts Google Drive folder creation, file upload, and verification without mocking globals. */
export interface DriveClientInterface {
	/** Creates or resolves a remote Google Drive folder hierarchy and returns its identifier. */
	mkdir(path: string): Promise<string>
	/** Transfers one local artifact into the target folder under an explicit name. */
	upload(localPath: string, folderId: string, name: string): Promise<DriveRemoteEntry>
	/** Lists files stored directly inside one remote folder with byte sizes. */
	list(folderId: string): Promise<readonly DriveRemoteEntry[]>
	/** Reads UTF-8 text content of one remote file by identifier for checksum verification. */
	read(fileId: string, bytes?: number): Promise<string>
	/** Computes the SHA-256 hex digest of one remote file without loading full content into memory. */
	digest(fileId: string, bytes?: number): Promise<Digest>
}

/** Configures `DrivePublisher` with an optional injected `DriveClientInterface` transport and Gate 3/4 worker parallelism. */
export interface DrivePublisherOptions {
	readonly client?: DriveClientInterface
	readonly workers?: number
}

/** Configures publishing or dry-run validation of an immutable sovereign release to Google Drive. */
export interface DrivePublishInput {
	readonly root: string
	readonly release: string
	readonly seal: SealGuardInterface
	readonly prefix?: string
	readonly dry?: boolean
	readonly resume?: boolean
	readonly ledgers?: readonly string[]
}

/** Summarizes verified local and remote file transfers for one sovereign release upload. */
export interface DrivePublishResult {
	readonly release: string
	readonly dry: boolean
	readonly folder?: string
	readonly files: number
	readonly bytes: number
	readonly seal: Digest
	readonly matched?: boolean
}

/** Enforces the 4-gate zero-leak chokepoint before uploading immutable sovereign releases to Drive. */
export interface DrivePublisherInterface {
	/** Validates all four release gates and uploads or dry-checks the release. */
	publish(input: DrivePublishInput): Promise<DrivePublishResult>
}

/** Represents a parsed POSIX, GNU, or PAX tar entry header block. */
export interface TarEntryHeader {
	readonly name: string
	readonly size: number
	readonly category: string
	readonly link: string
}

/** Represents one streamed tar archive entry paired with regular-file payload bytes when present. */
export interface TarArchiveItem {
	readonly entry: ArchiveEntry
	readonly bytes?: Uint8Array
}

/** Represents one decoded ZIP or ZIP64 central directory entry location, flags, and checksum. */
export interface ZipCentralEntry {
	readonly path: string
	readonly flags: number
	readonly method: number
	readonly crc32: number
	readonly compressed: number
	readonly raw: number
	readonly offset: number
}

/** Buffers decompressed tar stream chunks in linear copy time with bounded reads and skips. */
export interface TarByteQueueInterface {
	readonly length: number
	/** Appends a decompressed byte chunk to the queue. */
	push(chunk: Buffer): void
	/** Consumes and returns exactly `count` bytes when buffered, or returns undefined. */
	take(count: number): Buffer | undefined
	/** Discards `count` trailing padding bytes when buffered, returning false when incomplete. */
	skip(count: number): boolean
}

/** Configures byte queueing and decompression safety bounds for one `TarArchiveStream`. */
export interface TarArchiveStreamOptions {
	readonly limits?: ArchiveReaderOptions['limits']
	readonly queue?: TarByteQueueInterface
}

/** Streams verified TAR archive entries incrementally out of compressed byte chunks. */
export interface TarArchiveStreamInterface {
	/** Iterates decoded TAR archive entries with full regular-file payloads bounded by `limits.entry`. */
	iterate(): AsyncGenerator<TarArchiveItem>
	/** Lists TAR archive entries while skipping regular-file payloads in `O(1)` memory. */
	entries(): AsyncGenerator<ArchiveEntry>
	/** Streams regular-file payloads in bounded chunks (`O(1)` memory). */
	stream(options?: ArchiveStreamOptions): AsyncGenerator<ArchiveStreamChunk>
}

/** Configures bounded backpressure capacity on an `AsyncRowChannel`.
 * @remarks If `metered` is `true`, the channel records `queue`; if `false`, it reads no clock and
 * `queue` is `undefined`. Default: `false`. */
export interface AsyncRowChannelOptions {
	readonly limit?: number
	readonly metered?: boolean
}

/** Coordinates bounded producer-consumer row streaming with error propagation.
 * @remarks `queue` holds the backpressure figures so far: `peak` is the largest number of items
 * queued at one time, and `wait` is the milliseconds `push` calls stood parked at the limit,
 * counted when each park ends, whichever way it ends. `queue` is `undefined` on a channel created
 * without `metered`. */
export interface AsyncRowChannelInterface<T> {
	readonly queue: { readonly peak: number; readonly wait: number } | undefined
	/** Enqueues one item onto the bounded channel, waiting for consumer capacity. */
	push(value: T): Promise<void>
	/** Signals end-of-stream cleanly after all queued items flush. */
	close(): void
	/** Aborts the channel immediately and propagates the supplied failure. */
	fail(error: unknown): void
	/** Consumes queued items asynchronously until closed or aborted. */
	iterate(): AsyncGenerator<T>
}

/** Resolves the directory, shard directory, and catalog SQLite file path for one trust zone. */
export interface ZoneDirectory {
	readonly directory: string
	readonly shards: string
	readonly catalog: string
}

/** Resolves all directory and SQLite catalog paths under one release root. */
export interface ZoneWorkspace {
	readonly sovereign: ZoneDirectory
	readonly adapter: ZoneDirectory
	readonly stress: ZoneDirectory
}

/** Holds verified in-memory HMAC sets and Bloom prefilter state for one active `SealGuard`. */
export interface SealGuardCache {
	readonly key: Uint8Array
	readonly bloom: {
		readonly bytes: Uint8Array
		readonly seeds: readonly [number, number, number, number]
	}
	readonly minimum: number
	readonly records: ReadonlySet<string>
	readonly shingles: ReadonlyMap<number, ReadonlySet<string>>
	readonly entities: ReadonlySet<string>
	readonly files: ReadonlySet<string>
	readonly snapshot: SealSnapshot
}

/** Holds an active `CatalogStore` SQLite connection and prepared statement handles. */
export interface CatalogStoreSession {
	readonly database: SQLiteDatabaseInterface
	readonly statements: {
		readonly metadata: SQLiteStatementInterface
		readonly source: SQLiteStatementInterface
		readonly shard: SQLiteStatementInterface
		readonly record: SQLiteStatementInterface
		readonly has: SQLiteStatementInterface
		readonly tombstone: SQLiteStatementInterface
	}
}

/** Classifies exact and near duplicates using an out-of-core SQLite scratch index. */
export interface StreamingDedupIndexInterface {
	readonly exact: number
	readonly near: number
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
	}
	/** Records a document digest if unseen and returns whether it was newly stored. */
	claim(id: Digest): boolean
	/** Runs a synchronous callback inside one SQLite write transaction. */
	transact<T>(fn: () => T): T
	/** Releases the temporary deduplication SQLite database. */
	close(): void
}

/** Tracks per-source rolling SHA-256 digests and attribution metadata out-of-core in scratch SQLite. */
export interface SourceAccumulatorInterface {
	/** Accumulates one document digest into its parent source rolling hash. */
	record(source: LakeSource, key: string, chunkDigest: Digest): void
	/** Streams finalized unique source rows with aggregated digests. */
	iterate(): IterableIterator<LakeSource>
	readonly count: number
	/** Releases the temporary source accumulator SQLite database. */
	close(): void
}

/** Describes one target-release document comparison input for `RecleanScratchIndexInterface`. */
export interface RecleanDocumentInput {
	readonly id: Digest
	readonly content: Digest
	readonly tables: number
	readonly pii: number
}

/** Summarizes comparison outcomes and carried PII counts for a recleaned target release. */
export interface RecleanScratchSummary {
	readonly retained: number
	readonly updated: number
	readonly promoted: number
	readonly changes: {
		readonly tables: number
		readonly pii: number
	}
}

/** Provides an out-of-core SQLite scratch index tracking prior release lineage, diffs, and revocations. */
export interface RecleanScratchIndexInterface {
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
	): void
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
		| undefined
	/** Marks one prior document digest as visited during reclean comparison. */
	mark(id: Digest): void
	readonly revoked: number
	/** Accumulates scanned row and token tallies in scratch storage. */
	tally(scanned: number, tokens: number): void
	readonly scanned: number
	readonly tokens: number
	/** Records one target-release comparison outcome in scratch storage. */
	compare(record: RecleanDocumentInput): void
	/** Summarizes comparison outcomes and carried PII replacements across the target release. */
	summary(): RecleanScratchSummary
	/** Stores carried revocation events out-of-core in scratch SQLite. */
	quarantine(events: readonly CatalogQuarantine[]): void
	/** Streams stored carried revocation events in bounded batches. */
	quarantines(batchSize: number): IterableIterator<readonly CatalogQuarantine[]>
	/** Releases the temporary reclean scratch SQLite database. */
	close(): void
}

/** Provides an out-of-core SQLite scratch sorter and selector for curriculum export projection. */
export interface ExportScratchIndexInterface {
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
	): void
	/** Marks top ranked rows whose token sum fits within the budget. */
	select(budget: number): { readonly rows: number; readonly tokens: number }
	/** Lists distinct shard paths touched by the selected export rows. */
	shards(): readonly string[]
	/** Retrieves expected digest, token, and licence metadata for one selected document digest. */
	get(
		id: Digest,
	): { readonly content: Digest; readonly tokens: number; readonly licence: string } | undefined
	/** Accumulates exported row and token counters across streamed shard writes. */
	tally(tokens: number, rows?: number): void
	readonly written: { readonly rows: number; readonly tokens: number }
	readonly matched: number
	/** Releases the temporary export scratch SQLite database. */
	close(): void
}

/** Provides an out-of-core SQLite deduplication tracker reconciling shard records against catalog totals. */
export interface PublishSeenIndexInterface {
	/** Records a scanned shard record digest and token count, returning whether it is unique. */
	claim(id: Digest, tokens?: number): boolean
	readonly rows: number
	readonly tokens: number
	/** Releases the temporary publish seen SQLite database. */
	close(): void
}

/** Configures streaming safety limits for a single-use `ZipArchiveStream` instance. */
export interface ZipArchiveStreamOptions {
	readonly limits?: ArchiveReaderOptions['limits']
}

/** Streams verified ZIP and ZIP64 archive members and payloads in bounded memory. */
export interface ZipArchiveStreamInterface {
	/** Lists validated non-directory member entries without extracting payloads. */
	entries(): AsyncGenerator<ArchiveEntry>
	/** Materializes validated archive member payloads one entry at a time under `limits.entry`. */
	iterate(): AsyncGenerator<ArchivePayload>
	/** Streams regular-file payloads in bounded chunks (`O(1)` memory). */
	stream(options?: ArchiveStreamOptions): AsyncGenerator<ArchiveStreamChunk>
}

/** Describes staged zone artifacts and backup paths for one journaled atomic lake zone swap. */
export interface LakeZoneSwapPlan {
	readonly root: string
	readonly staging: string
	readonly backup: string
	readonly sovereign?: {
		readonly stage: string
		readonly live: string
	}
	readonly adapter?: {
		readonly catalog: {
			readonly stage: string
			readonly live: string
		}
		readonly shards: {
			readonly stage: string
			readonly live: string
			readonly names: readonly string[]
		}
	}
	readonly stress?: {
		readonly catalog: {
			readonly stage: string
			readonly live: string
		}
		readonly shards?: {
			readonly stage: string
			readonly live: string
			readonly names: readonly string[]
		}
	}
}

/**
 * Configures single-pass seal entity matching callbacks and word-window bounds.
 *
 * @remarks `singles` toggles single-token/CIK matching; `phrases` toggles multi-word matching;
 * `limit` bounds maximum multi-word entity length; `words` supplies precomputed normalized words;
 * `single`, `pair`, and `phrase` receive candidate tokens, bigrams, and phrases respectively.
 */
export interface SealEntityMatchOptions {
	readonly singles: boolean
	readonly phrases: boolean
	readonly limit?: number
	readonly words?: readonly string[]
	readonly single?: (candidate: string) => boolean
	readonly pair?: (first: string, second: string) => boolean
	readonly phrase?: (phrase: string) => boolean
}

/** Identifies where an operand in a numeric sample was grounded. */
export type FoundryOperandOrigin = 'source' | 'question' | 'note' | 'constant' | 'none'

/** Classifies whether numeric percentage operands use decimal ratios, raw percentages, both, or neither. */
export type FoundryPercentScale = 'decimal' | 'raw' | 'mixed' | 'none'

/** Lists deterministic QA defects detected across numeric tables, questions, and external notes. */
export type FoundryNumericDefect = 'ungrounded' | 'absorbed' | 'header' | 'year' | 'direction'

/** Configures source-only vs external-note operand grounding verification. */
export interface FoundryGroundInput {
	readonly source: string
	readonly question?: string
	readonly notes?: readonly string[]
	readonly operands: readonly number[]
	readonly scales?: readonly number[]
	readonly constants?: readonly number[]
	readonly tolerance?: {
		readonly relative?: number
		readonly absolute?: number
	}
}

/**
 * Summarizes source-only grounding, note absorption, and 4-digit year scale exclusions for operands.
 *
 * @remarks `year` is `true` when at least one operand would have matched a 4-digit calendar year
 * (`1900..2099`) under a non-unit scale factor without matching at unit scale `1`.
 */
export interface FoundryGroundResult {
	readonly grounded: boolean
	readonly inclusive: boolean
	readonly absorbed: boolean
	readonly year: boolean
	readonly origins: readonly FoundryOperandOrigin[]
}

/** Supplies extracted source text, question, table cells, and candidate operation/operands for QA auditing. */
export interface FoundryNumericAuditInput {
	readonly source: string
	readonly question: string
	readonly notes?: readonly string[]
	readonly table?: ReadonlyArray<readonly string[]>
	readonly operation: string
	readonly operands: readonly number[]
	readonly prose?: string
}

/** Summarizes detected table/question/grounding defects and percentage convention for a numeric sample. */
export interface FoundryNumericAuditResult {
	readonly clean: boolean
	readonly defects: readonly FoundryNumericDefect[]
	readonly ground: FoundryGroundResult
	readonly percent: FoundryPercentScale
}

/** Carries one cleaned, chunked lake item ready for sequential deduplication and catalog assembly. */
export interface LakeCleanChunk {
	readonly zone: FoundryZone
	readonly canonical: boolean
	readonly deferred: boolean
	readonly group?: string
	readonly source: LakeSource
	readonly key: string
	readonly origin: number
	readonly subchunk: number
	readonly digest: Digest
	readonly signature: Uint32Array
	readonly tokens: number
	readonly row: LakeShardRow
	readonly document: Omit<LakeDocument, 'location'>
	readonly characters: number
}

/** Summarizes cleaned chunks, quarantine records, seal hits, and PII redactions for one raw input. */
export interface LakeCleanResult {
	readonly chunks: readonly LakeCleanChunk[]
	readonly quarantines: readonly CatalogQuarantine[]
	readonly seal: number
	readonly pii: number
}

/** Configures a stateful `LakeCleaner` instance for worker-thread or single-process record cleaning.
 * @remarks If `reuse` is `true`, the cleaner carries a raw input's `prior` forward where the key
 * `LakeCleanPrior` states matches, and throws an `ARGUMENT` `FoundryError` for a malformed `prior`;
 * if `false`, it ignores `prior`. Default: `false`. */
export interface LakeCleanerOptions {
	readonly seal: SealGuardInterface
	readonly digest: Digest
	readonly now: string
	readonly intake?: IntakeInterface
	readonly tokenizer?: { readonly instance: TokenizerInterface; readonly digest: Digest }
	readonly signals?: LakeSignalMode
	readonly reuse?: boolean
}

/** Cleans, scrubs, chunks, and hashes individual raw lake inputs against an active `SealGuard`. */
export interface LakeCleanerInterface {
	/** Processes one raw input item through licence, seal, extraction, PII, hygiene, and signature gates. */
	clean(raw: LakeRawInput): Promise<LakeCleanResult>
}

/** Configures a fixed-size worker thread pool running parallel `LakeCleaner` instances.
 * @remarks Pass `metric` to receive each worker thread's readings, with `worker` set to the
 * thread's zero-based index: at most one `spawn` and at most one `clean` reading per worker
 * thread. A worker reports `spawn` when it becomes ready and `clean` when `close` shuts it down.
 * A worker that received no batch reports no `clean`, and a worker terminated before shutdown
 * (busy at `close`, or after a worker failure) reports no `clean`. A worker that never becomes
 * ready reports nothing. `reuse` is forwarded to every worker's `LakeCleaner`. Default: `false`. */
export interface LakeWorkerPoolOptions {
	readonly workers: number
	readonly database: string
	readonly key?: string
	readonly digest: Digest
	readonly now: string
	readonly recheck?: number
	readonly tokenizer?: LakeTokenizerDescriptor
	readonly signals?: LakeSignalMode
	readonly reuse?: boolean
	readonly metric?: FoundryMetricHandler
}

/** Carries what a metered pool hands each worker thread so the thread can measure its own start.
 * @remarks `worker` is the zero-based index of the thread. `spawned` is the `process.hrtime.bigint()`
 * stamp and `resident` the resident bytes of the process, both read before the thread was created. */
export interface LakeWorkerTelemetry {
	readonly worker: number
	readonly spawned: bigint
	readonly resident: number
}

/** Executes batches of raw lake inputs across worker threads in deterministic input order. */
export interface LakeWorkerPoolInterface {
	/** Cleans a batch of raw inputs across worker threads and returns ordered per-item results. */
	clean(batch: readonly LakeRawInput[]): Promise<readonly LakeCleanResult[]>
	/** Terminates every worker thread cleanly and rejects pending work if still active. */
	close(): Promise<void>
}

/** Captures one sample defect line, failure reason, and offending field during feed auditing. */
export interface FoundryFeedAuditFailure {
	readonly line: number
	readonly reason: string
	readonly field?: 'text' | 'prompt' | 'completion' | 'combined'
}

/** Configures zero-leak, provenance, row-seal, hygiene, and PII auditing over a JSONL/NDJSON feed file. */
export interface FoundryFeedAuditInput {
	readonly feed: string
	readonly seal: SealGuardInterface
	readonly ledgers?: readonly string[]
	readonly profile?: FoundryHygieneProfile
	readonly stripped?: boolean
	readonly limit?: number
}

/** Summarizes deterministic seal, provenance, hygiene, PII, and sampling checks for one feed file. */
export interface FoundryFeedAuditResult {
	readonly path: string
	readonly vault: Digest
	readonly passed: boolean
	readonly partial: boolean
	readonly unchanged: boolean
	readonly profile: FoundryHygieneProfile
	readonly stripped: boolean
	readonly limit?: number
	readonly failures: readonly string[]
	readonly samples: readonly FoundryFeedAuditFailure[]
	readonly rows: {
		readonly total: number
		readonly malformed: number
		readonly missing: number
	}
	readonly provenance: {
		readonly valid: number
		readonly missing: number
		readonly invalid: number
		readonly unbound: number
	}
	readonly seal: {
		readonly present: number
		readonly missing: number
		readonly mismatch: number
		readonly hits: number
		readonly prompt: number
		readonly completion: number
		readonly combined: number
		readonly reasons: Readonly<Record<string, number>>
	}
	readonly hygiene: {
		readonly hits: number
		readonly foreign: number
		readonly codes: Readonly<Record<string, number>>
		readonly raw: {
			readonly hits: number
			readonly foreign: number
			readonly codes: Readonly<Record<string, number>>
		}
	}
	readonly pii: {
		readonly rows: number
		readonly replacements: number
	}
}

/** Mirrors one external candidate JSONL row consumed as input by `CorpusFreezer`. */
export interface ProseCandidateWire {
	readonly row_id: string
	readonly band: string
	readonly source_key: string
	readonly record_id: string
	readonly content_sha256: string
	readonly parent_sha256: string
	readonly licence: string
	readonly evidence: string
	readonly author: string
	readonly publisher: string
	readonly outlet: string
	readonly source_group: string
	readonly hasNativeH2: boolean
	readonly strips: readonly ProseArtifactCode[]
	readonly modification: string
	readonly paraCount: number
	readonly context: string
	readonly text: string
	readonly tokens: number
	readonly ctx_bucket?: string
	readonly isSeedV1?: boolean
	readonly seedV1Origin?: string
}

/** Mirrors one Phase 2 frozen corpus JSONL row emitted as output by `CorpusFreezer`. */
export interface FrozenProseWire {
	readonly row_id: string
	readonly band: string
	readonly source_key: string
	readonly record_id: string
	readonly content_sha256: string
	readonly parent_sha256: string
	readonly licence: string
	readonly evidence: string
	readonly author: string
	readonly publisher: string
	/** Reserved boolean flag held `false` across current corpus candidates. */
	readonly excluded: boolean
	readonly native: boolean
	readonly stripped: boolean
	readonly strips: readonly ProseArtifactCode[]
	readonly edit: ProseEditClass
	readonly modification: string
	readonly tags: readonly ProseRepairTag[]
	readonly prompt: string
	readonly text: string
	readonly context?: string
	readonly source_row_ids?: readonly string[]
	readonly synth_kind?: string
	readonly tokens: number
}

/** Records one domain frozen corpus entry projected from `FrozenProseWire`. */
export interface FrozenProseEntry {
	readonly row: string
	readonly band: string
	readonly source: string
	readonly record: string
	readonly content: Digest
	readonly parent: Digest
	readonly licence: string
	readonly evidence: string
	readonly author: string
	readonly publisher: string
	/** Reserved boolean flag mirroring `FrozenProseWire.excluded`. */
	readonly excluded: boolean
	readonly native: boolean
	readonly stripped: boolean
	readonly strips: readonly ProseArtifactCode[]
	readonly edit: ProseEditClass
	readonly modification: string
	readonly tags: readonly ProseRepairTag[]
	readonly prompt: string
	readonly text: string
	readonly context?: string
	/** Lists referenced context row IDs for synthesized entries, distinct from `source`. */
	readonly references?: readonly string[]
	/** Records the synthesis form projected from `FrozenProseWire.synth_kind`. */
	readonly form?: string
	readonly tokens: number
}

/** Declares one declarative source-band routing rule inside `CorpusFreezePolicy`. */
export interface FreezeBandPolicy {
	readonly source: string
	readonly plain: string
	readonly quota: number
	readonly headed?: {
		readonly label: string
		readonly quota: number
	}
	readonly edits: readonly ProseEditClass[]
	readonly synthesis?: boolean
	readonly buckets?: ReadonlyArray<{
		readonly label: string
		readonly floor: number
		readonly ceiling: number
		readonly quota: number
	}>
}

/** Declares duplicate-control thresholds evaluated offline during corpus freeze. */
export interface FreezeDuplicatePolicy {
	readonly floor: number
	readonly agreement: number
	readonly severe: number
}

/** Declares shard-prefix bindings and policy constraints for `CorpusFreezer`. */
export interface CorpusFreezePolicy {
	readonly rubric: string
	readonly verdict: ProseVerdictProfile
	readonly context?: ContextVerdictProfile
	readonly bands: readonly FreezeBandPolicy[]
	readonly prefixes: {
		readonly negatives: string
		readonly duplicates: string
		readonly graded: readonly string[]
		readonly headings: string
		readonly repairs: string
		readonly synthesis?: string
	}
	readonly parse: {
		readonly floor: number
	}
	readonly negative: {
		readonly floor: number
	}
	readonly duplicate: FreezeDuplicatePolicy
	readonly teachers: readonly string[]
	readonly licence: FoundryLicence
	readonly verify?: boolean
	readonly shortfall?: boolean
	readonly synthesis?: {
		readonly ceiling: number
	}
	readonly human?: {
		readonly ceiling: number
	}
}

/** Configures `CorpusFreezer` with policy and optional auditor version bounds. */
export interface CorpusFreezerOptions {
	readonly policy: CorpusFreezePolicy
	readonly version?: string
	readonly overlap?: number
	readonly exact?: number
	readonly sentences?: number
}

/** Supplies host filesystem paths for one `CorpusFreezer.execute` run. */
export interface CorpusFreezeInput {
	readonly shards: string
	readonly output: string
	readonly candidates: string
	readonly controls: string
	readonly grams: string
	readonly stress: string
	readonly tokenizer: string
}

/** Summarizes the outputs and diagnostics of one `CorpusFreezer.execute` run. */
export interface CorpusFreezeResult {
	readonly clean: boolean
	readonly errors: readonly string[]
	readonly model: string
	readonly revision: string
	readonly total: number
	readonly counts: Readonly<Record<string, number>>
	readonly dataset: string
	readonly attribution: string
	readonly manifest: string
}

/** Exposes `execute` orchestration for `CorpusFreezer`. */
export interface CorpusFreezerInterface {
	readonly policy: CorpusFreezePolicy
	/** Runs offline corpus freeze orchestration against shard and candidate paths. */
	execute(input: CorpusFreezeInput): Promise<CorpusFreezeResult>
}

/** Declares one declarative slot assembly specification inside `FeedAssemblyPolicy`. */
export interface FeedSlotPolicy {
	readonly pool: string
	readonly prefix: string
	readonly family: number
	readonly level: number
	readonly eos: number
	readonly framed: boolean
	readonly quota: number
	readonly bands: readonly string[]
	readonly edits: readonly ProseEditClass[]
	readonly plain: boolean
	readonly native?: boolean
	readonly headed?: {
		readonly ceiling: number
	}
	readonly split?: {
		readonly ceiling: number
	}
	readonly outlet?: {
		readonly ceiling: number
	}
	readonly sources?: {
		readonly ceilings?: Readonly<Record<string, number>>
		readonly buckets?: Readonly<Record<string, string>>
	}
	readonly trim?: {
		readonly share: number
	}
	readonly exclude?: RegExp
	readonly context?: {
		readonly floor: number
	}
	readonly numbers?: {
		readonly ceiling: number
	}
	readonly submix?: {
		readonly direct: number
		readonly grounded: number
		readonly continuation: number
	}
	readonly relax?: boolean
}

/** Declares policy rules governing `FeedAssembler.execute`. */
export interface FeedAssemblyPolicy {
	readonly total: number
	readonly framed: number
	readonly raw: number
	readonly abstain: number
	readonly slots: readonly FeedSlotPolicy[]
	readonly fallback?: boolean
}

/** Configures `FeedAssembler` with a declarative `FeedAssemblyPolicy`. */
export interface FeedAssemblerOptions {
	readonly policy: FeedAssemblyPolicy
}

/** Supplies host filesystem paths for one `FeedAssembler.execute` run. */
export interface FeedAssemblyInput {
	readonly prose: string
	readonly base: string
	readonly output: string
	readonly filename?: string
	readonly manifest?: string
}

/** Summarizes the outputs and balance metrics of one `FeedAssembler.execute` run. */
export interface FeedAssemblyResult {
	readonly clean: boolean
	readonly errors: readonly string[]
	readonly total: number
	readonly framed: number
	readonly raw: number
	readonly abstain: number
	readonly pools: Readonly<Record<string, number>>
	readonly sources: Readonly<Record<string, Readonly<Record<string, number>>>>
	readonly submix: Readonly<Record<string, Readonly<Record<string, number>>>>
	readonly dataset: string
	readonly manifest: string
}

/** Exposes `execute` orchestration for `FeedAssembler`. */
export interface FeedAssemblerInterface {
	readonly policy: FeedAssemblyPolicy
	/** Assembles a balanced feed dataset from frozen prose and base rows. */
	execute(input: FeedAssemblyInput): Promise<FeedAssemblyResult>
}
