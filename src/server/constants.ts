import type { NumberUnreadable } from '@orkestrel/interpret'
import type { LayoutDocument } from '@orkestrel/markdown'

/** Holds the default maximum character length accepted before `InterpretScorer` fails closed. */
export const FOUNDRY_INTERPRET_LENGTH = 32_768

/** Holds the default minimum declaration-to-eligible-number coverage required for `interpret.high`. */
export const FOUNDRY_INTERPRET_COVERAGE = 0.5

/** Lists intentional `NumberUnreadable` codes treated as expected non-errors by `InterpretScorer`. */
export const FOUNDRY_INTERPRET_EXPECTED_UNREADABLE: readonly NumberUnreadable[] = Object.freeze([
	'undeclared',
	'grouping',
	'range',
])

/** Holds the default version string reported by `InterpretScorer`. */
export const FOUNDRY_INTERPRET_VERSION = '1.0.0'

/** Holds the SHA-256 digest of `{ coverage: 0.5, length: 32768, name: "interpret", version: "1.0.0" }`. */
export const FOUNDRY_INTERPRET_CONFIG =
	'aab9273ef216a7790d7c6e11330e9f48c58b7a959bd23d8afb5fbb0e60a43ce7'

/** Holds the active signals version: the revision of `evaluateChunkSignals`, then the `@orkestrel/interpret` and `@orkestrel/markdown` versions whose scans decide its readings.
 * @remarks A release records this value as `LakeReleaseManifest.versions.signals` and
 * `CatalogMeta.versions.signals`. Compare by string equality, never by precedence. Raise the
 * revision before the `+` when a change in this package moves a signal reading, and rewrite the
 * `interpret` and `markdown` versions when `package.json` moves either dependency. */
export const FOUNDRY_SIGNALS_VERSION = '1.0.0+interpret.0.0.61.markdown.0.0.47'

/** Holds the current SQLite catalog schema version. */
export const DEFAULT_CATALOG_SCHEMA_VERSION = 3

/** Holds the upper bound enforced on SQLite catalog batch sizes and query limits. */
export const DEFAULT_CATALOG_BATCH_LIMIT = 1_000_000

/** Holds the fixed 1 MiB chunk buffer size used when hashing files synchronously. */
export const DEFAULT_DIGEST_CHUNK_BYTES = 1024 * 1024

/** Holds the bounded high-water mark for streaming row channel backpressure. */
export const DEFAULT_CHANNEL_HIGH_WATER = 64

/** Holds the 1 MiB byte size (`8,388,608` bits) of the keyed sealed-shingle prefix bloom filter. */
export const DEFAULT_SEAL_BLOOM_BYTES = 1024 * 1024

/** Holds the persisted text normalizer schema version for seal vault integrity checks. */
export const DEFAULT_SEAL_NORMALIZER_VERSION = 1

/** Holds the HMAC domain label used to detect wrong seal vault keys immediately. */
export const DEFAULT_SEAL_KEY_CHECK_LABEL = 'foundry-seal-key-check-v1'

/** Holds the HMAC domain label used to derive Bloom prefilter hash seeds. */
export const DEFAULT_SEAL_BLOOM_SEED_LABEL = 'foundry-seal-bloom-seed-v1'

/** Holds the default uncompressed byte limit before rotating an archive stream read. */
export const DEFAULT_ARCHIVE_ENTRY_BYTES = 512 * 1024 * 1024

/** Holds the upper byte cap (1 MiB) permitted for PAX or GNU long-name TAR metadata blocks. */
export const DEFAULT_TAR_METADATA_BYTES = 1024 * 1024

/** Holds the default chunk byte limit (`64 KiB`) emitted during `O(1)` archive member streaming. */
export const DEFAULT_ARCHIVE_STREAM_CHUNK = 64 * 1024

/** Holds the default archive compression-ratio guard (`200x`) against zip bombs. */
export const DEFAULT_ARCHIVE_RATIO_LIMIT = 200

/** Holds the default archive entry limit per container extraction run. */
export const DEFAULT_ARCHIVE_ENTRIES = 500_000

/** Holds the fixed POSIX/USTAR tar header block size in bytes. */
export const TAR_BLOCK_BYTES = 512

/** Holds the ZIP End-of-Central-Directory signature bytes as little-endian integer. */
export const ZIP_EOCD_SIGNATURE = 0x06054b50

/** Holds the ZIP64 End-of-Central-Directory locator signature bytes. */
export const ZIP64_EOCD_LOCATOR_SIGNATURE = 0x07064b50

/** Holds the ZIP64 End-of-Central-Directory record signature bytes. */
export const ZIP64_EOCD_SIGNATURE = 0x06064b50

/** Holds the ZIP Central Directory file header signature bytes. */
export const ZIP_CENTRAL_SIGNATURE = 0x02014b50

/** Holds the ZIP Local File Header signature bytes. */
export const ZIP_LOCAL_SIGNATURE = 0x04034b50

/** Holds the ZIP64 extended information extra field identifier. */
export const ZIP64_EXTRA_ID = 0x0001

/** Holds the default zstd compression level (`6`) balancing ratio and speed. */
export const DEFAULT_ZSTD_LEVEL = 6

/** Holds the uncompressed byte size (`1 MiB`) of each independent zstd frame. */
export const DEFAULT_ZSTD_FRAME_BYTES = 1_048_576

/** Holds the default number of zstd frames compressed at once, matching the default libuv thread pool. */
export const DEFAULT_ZSTD_FRAME_CONCURRENCY = 4

/** Holds the oldest Node version this package supports for concatenated zstd frames. */
export const MINIMUM_ZSTD_NODE_VERSION = '24.22.0'

/** Holds the short texts that `supportsZstdFrames` compresses into one zstd frame each. */
export const ZSTD_PROBE_TEXTS: readonly string[] = Object.freeze(['{"frame":1}\n', '{"frame":2}\n'])

/** Holds the default SQLite busy timeout in milliseconds. */
export const DEFAULT_CATALOG_TIMEOUT = 5_000

/** Holds the largest worker count the host-derived default takes, which every host without a reading at its processor count resolves to; the `workers` option itself admits `1..64`. */
export const PIPELINE_WORKER_DEFAULT_LIMIT = 8

/** Holds the default worker count for hosts with 1 through 4 processors, indexed by processor count minus 1, with no entry under 2. */
export const PIPELINE_WORKER_DEFAULTS: readonly number[] = Object.freeze([2, 2, 2, 3])

/** Holds the default batch row ceiling dispatched per worker-pool cleaning request. */
export const DEFAULT_PIPELINE_WORKER_BATCH = 64

/** Holds the default UTF-8 byte ceiling per worker-pool cleaning batch (`512 KiB`). */
export const DEFAULT_PIPELINE_WORKER_BYTES = 524_288

/** Holds the default buffered byte ceiling (`256 KiB`) before a spool writer flushes to disk. */
export const DEFAULT_SPOOL_BUFFER_BYTES = 262_144

/** Holds the inline bootstrap script evaluated inside `LakeWorkerPool` threads. */
export const DEFAULT_CLEANER_WORKER_SOURCE =
	"import { parentPort, workerData } from 'node:worker_threads'; const mod = await import(workerData.module); await mod.serveLakeCleanWorker(parentPort, workerData);"

/** Holds the inline bootstrap script evaluated inside `DrivePublisher` Gate 3 verification worker threads. */
export const DEFAULT_PUBLISH_WORKER_SOURCE =
	"import { parentPort, workerData } from 'node:worker_threads'; const mod = await import(workerData.module); await mod.servePublishGateWorker(parentPort, workerData);"

/** Holds the default SQLite transaction batch size during ingestion and re-cleaning. */
export const DEFAULT_CATALOG_BATCH = 5_000

/** Holds the default subprocess execution timeout in milliseconds for Google Drive CLI calls. */
export const DEFAULT_GDRIVE_TIMEOUT = 600_000

/** Holds the default maximum retry attempts on transient Google Drive CLI rate-limit or server errors. */
export const DEFAULT_GDRIVE_RETRIES = 6

/** Holds the default base backoff delay in milliseconds between transient Google Drive CLI retries. */
export const DEFAULT_GDRIVE_RETRY_DELAY = 2_000

/** Holds the default buffered stdout/stderr limit in bytes for Google Drive CLI calls. */
export const DEFAULT_GDRIVE_BUFFER_LIMIT = 16 * 1024 * 1024

/** Holds the MinHash LSH band width (`4` consecutive 32-bit signature words per band). */
export const DEFAULT_MINHASH_BAND_WIDTH = 4

/** Holds the Jaccard similarity threshold required to mark a streaming document near-duplicate. */
export const DEFAULT_MINHASH_THRESHOLD = 0.85

/** Holds the Jaccard similarity threshold marking prose documents near-duplicate. */
export const DEFAULT_MINHASH_PROSE_THRESHOLD = 0.75

/** Holds the Jaccard similarity threshold marking code documents near-duplicate. */
export const DEFAULT_MINHASH_CODE_THRESHOLD = 0.85

/** Holds the minimum host RAM (`32 GiB`) required before `auto` dedup selects the in-memory index. */
export const DEFAULT_MEMORY_DEDUP_MIN_RAM_BYTES = 32 * 1024 * 1024 * 1024

/** Lists supported deduplication index backends (`auto`, `memory`, `sqlite`). */
export const FOUNDRY_DEDUP_MODES = Object.freeze(['auto', 'memory', 'sqlite'] as const)

/** Lists the measured lake stages in report order.
 * @remarks `seal`, `ingest`, `reclean`, and `export` are whole-call stages: each times one call in
 * one span on the calling thread. During an ingestion, `read`, `spawn`, `clean`, `order`, `shard`,
 * `catalog`, and `manifest` nest in `ingest`; `ingest` is a whole-call stage that also nests in
 * `reclean`. A directly metered worker pool reports `spawn` and `clean`, and a directly metered
 * shard write reports `shard`, with no stage around them. Never add a stage's figures to those of
 * a stage it nests in, except worker `cpu` as stated here. Spans of different stages can overlap
 * on one thread, so never sum `value` or `cpu` across the stage names of one thread: read the
 * calling thread's total from the whole-call stage. That total holds no worker time: a call's
 * processor time is the whole-call `cpu` plus the `cpu` of every reading that carries `worker`.
 * Compression threads appear in no `cpu`.
 *
 * Every reading carries `value`. It carries `cpu` where the stage was started, and `worker` where
 * a worker thread reports. A stage carries only the further members its entry names, and a figure
 * tallied at the end of a call is absent when the call throws:
 * - `seal`: one `SealGuard.build` call. `rows` counts the distinct sealed records stored
 *   (`SealSnapshot.records`) and `bytes` the bytes of the sealed input files. Carries `memory`.
 * - `read`: the time the `inputs` iterable of an ingestion takes to produce each raw input,
 *   Parquet expansion included; in a reclean, the read of the source release. `rows` counts the
 *   raw inputs produced and `bytes` the bytes of their `payload` (UTF-8 bytes for a string).
 *   `queue` is present when worker threads clean: `peak` counts batches dispatched and not yet
 *   returned in input order, and `wait` is the milliseconds the reads stood parked because that
 *   window was full. No `read` is reported when the clean cache replays.
 * - `spawn`: one worker thread's start, reported by that worker when it becomes ready. `value`
 *   runs from the pool's creation of the thread to the worker's `ready` post and covers module
 *   load, the seal snapshot check, and the tokenizer load. `cpu` is the thread's processor time
 *   over the same interval. Carries `memory`, where `heap` is the thread's heap in use at
 *   readiness.
 * - `clean`: `LakeCleaner.clean` calls. A worker thread opens one span per batch, so its `clean`
 *   excludes the time between batches and `cpu` divided by `value` is its busy share inside
 *   batches; it carries `memory`, where `heap` is the thread's heap change from the open of its
 *   first batch to the close of its last. The calling thread reports `clean` when it cleans in
 *   process, and when the clean cache replays, where the stage covers reading and parsing the
 *   cached results, not the earlier check that the cache matches. `rows` counts the raw inputs
 *   cleaned, or the cached results replayed. `bytes` counts the `payload` bytes of the inputs
 *   cleaned and is absent on a replay. `cache` is present on the calling thread when
 *   `LakeIngestInput.cache` is set: `hits` counts the results replayed and `misses` the results
 *   cleaned because the cache did not match. Where worker threads cleaned them, that
 *   calling-thread reading has `value` 0 and carries `cache` alone: the workers' readings hold
 *   the rows and bytes.
 * - `order`: deduplication and canonical ordering: the dedup transaction of each cleaned batch,
 *   and the canonical flush, whose span stays open while it hands rows to the shard writers.
 *   `rows` counts the cleaned chunks entering deduplication. `cache` is present when a canonical
 *   flush ran: `hits` counts canonical source lookups answered from memory and `misses` those
 *   read from scratch storage.
 * - `shard`: `ShardWriter.write` and `ShardWriter.finish` for every zone of the call, with the
 *   waits for compression, whose zstd work runs on other threads and stays out of `cpu`. `rows`
 *   counts the rows of the shard segments closed and `bytes` their raw JSONL bytes before
 *   compression (`LakeShard.bytes.raw`). `queue` is present inside an ingestion: `peak` counts
 *   rows queued in one zone's channel, and `wait` is the milliseconds the ingestion stood parked
 *   in `AsyncRowChannelInterface.push`, summed over the zone channels.
 * - `catalog`: the zone catalog writes of an ingestion: the copy of an existing adapter or stress
 *   catalog, the inserts, the stress quarantine flush, `stamp`, and `compact`. `rows` counts the
 *   documents passed to `CatalogStoreInterface.insert`. The copy and `compact` scale with the
 *   existing catalog, so `rows` divided by `value` is not an insert rate.
 * - `manifest`: the sovereign release artifacts: the staged catalog's digest, the manifest, the
 *   checksum ledger, and the attribution file. Reported when the ingestion wrote sovereign rows.
 * - `ingest`: one `LakePipeline.ingest` call. `rows` counts the shard rows written across the
 *   three zones. Carries `memory`. One raw input can yield several rows, so `ingest.rows` divided
 *   by `read.rows` is not a survival rate. `ingest` also covers work no other stage reports, such
 *   as writing and matching the clean cache, cleaner setup in process, spool writes, and the zone
 *   swap.
 * - `reclean`: one `LakeRecleaner.reclean` call. `rows` counts the source release rows scanned
 *   (`LakeRecleanDiff.scanned`). Carries `memory`.
 * - `export`: one `LakeExporter.export` call. `rows` counts the feed rows written
 *   (`LakeExportResult.rows`) and `bytes` the bytes of the feed file. `cache` counts seal scans
 *   of row metadata: `hits` the scans skipped because the same string already scanned clean,
 *   and `misses` the scans run. Carries `memory`. */
export const FOUNDRY_METRICS = Object.freeze([
	'seal',
	'read',
	'spawn',
	'clean',
	'order',
	'shard',
	'catalog',
	'manifest',
	'ingest',
	'reclean',
	'export',
] as const)

/** Holds the default look ledger relative paths verified across every guard snapshot. */
export const DEFAULT_SEAL_LEDGERS: readonly string[] = Object.freeze([
	'tmp/scratch-tier1/looks.json',
	'tmp/scratch-rung1/looks.json',
	'tmp/foundry/looks.json',
])

/** Lists path patterns strictly prohibited from entering cloud releases or exports. */
export const DEFAULT_FORBIDDEN_EXPORT_PATTERNS: readonly RegExp[] = Object.freeze([
	/(?:^|[\\/])looks\.json$/iu,
	/(?:^|[\\/])seal(?:-exclusions)?(?:\.sqlite(?:-(?:wal|shm|journal))?|\.key|\.json)$/iu,
	/(?:^|[\\/])sealed(?:[-_./\\]|$)/iu,
	/(?:^|[\\/])holdout(?:[-_./\\]|$)/iu,
	/(?:^|[\\/])(?:zone\d+[a-z]*-)?adapter(?:-lake)?(?:[-_.]|[\\/]|$)/iu,
	/(?:^|[\\/])(?:zone\d+[a-z]*-)?(?:parser-)?stress(?:-lake)?(?:[-_.]|[\\/]|$)/iu,
	/(?:^|[\\/])wave4-raw(?:[-_./\\]|$)/iu,
])

/** Lists non-content metadata property keys excluded during recursive sealed record text extraction. */
export const SEAL_IGNORED_METADATA_KEYS: readonly string[] = Object.freeze([
	'id',
	'task_id',
	'sha256',
	'digest',
	'date',
	'split',
	'source',
	'licence',
	'license',
	'format',
	'language',
	'domain',
	'category',
	'modality',
	'zone',
	'shard',
	'version',
])

/** Holds the canonical Google Drive root prefix for immutable sovereign releases. */
export const DEFAULT_DRIVE_RELEASE_PREFIX = 'foundry/v1/sovereign'

/** Lists closed-vocabulary protocol abstention reasons permitted in constant abstention boilerplate. */
export const SEAL_BOILERPLATE_ABSTAIN_REASONS: readonly string[] = Object.freeze([
	'conflict',
	'missing',
	'ambiguous',
	'ungrounded',
	'insufficient',
	'incomplete',
	'invalid',
	'refused',
	'out_of_scope',
	'none',
])

/** Lists ordered primary content property names concatenated first when screening sealed records. */
export const SEAL_PRIMARY_TEXT_KEYS: readonly string[] = Object.freeze([
	'text',
	'prompt',
	'completion',
	'context',
	'question',
	'answer',
	'raw',
	'body',
	'content',
	'passage',
	'response',
	'input',
	'output',
	'instruction',
])

/** Holds the PDF binary magic prefix `%PDF-`. */
export const PDF_MAGIC_PREFIX: readonly number[] = Object.freeze([0x25, 0x50, 0x44, 0x46, 0x2d])

/** Holds the maximum multi-word entity phrase length scanned against sealed company/ticker names. */
export const DEFAULT_SEAL_MAX_ENTITY_WORDS = 12

/** Holds the OLE2/CFB binary magic prefix used by legacy Outlook `.msg` containers. */
export const CFB_MAGIC_PREFIX: readonly number[] = Object.freeze([
	0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1,
])

/** Lists multiplicative magnitude scales checked during numeric source grounding. */
export const DEFAULT_GROUND_SCALES: readonly number[] = Object.freeze([
	1, 1e-2, 1e2, 1e3, 1e6, 1e9, 1e-3, 1e-6,
])

/** Lists standard structural numeric constants permitted without direct source text appearance. */
export const DEFAULT_GROUND_CONSTANTS: readonly number[] = Object.freeze([
	1, 2, 3, 4, 10, 12, 100, 1000,
])

/** Holds the default relative numeric comparison tolerance for `checkFoundryGround`. */
export const DEFAULT_GROUND_RELATIVE_TOLERANCE = 1e-3

/** Holds an immutable empty `LayoutDocument` sentinel reused when layout extraction is skipped. */
export const EMPTY_LAYOUT_DOCUMENT: LayoutDocument = Object.freeze({
	structure: 'document',
	children: Object.freeze([]),
})

/** Holds the default absolute numeric comparison tolerance for `checkFoundryGround`. */
export const DEFAULT_GROUND_ABSOLUTE_TOLERANCE = 1e-4

/** Holds the default SQLite page-cache budget (`128 MiB`, negative KiB syntax) for out-of-core scratch databases. */
export const FOUNDRY_SCRATCH_CACHE_KB = -131_072

/** Holds the default SQLite page-cache budget (`64 MiB`, negative KiB syntax) for zone catalog connections. */
export const FOUNDRY_CATALOG_CACHE_KB = -65_536

/** Holds a shared immutable zero-byte `Buffer` sentinel for empty reads and EOF flushes. */
export const FOUNDRY_EMPTY_BUFFER: Buffer = Object.freeze(Buffer.alloc(0))

/** Holds frozen plain-text normalization options reused across tabular cell extraction loops. */
export const FOUNDRY_TEXT_FORMAT_OPTIONS: Readonly<{ readonly format: 'text' }> = Object.freeze({
	format: 'text',
})

/** Matches case-folded control tags, protocol headers, abstain markers, or Unicode escapes requiring boilerplate stripping. */
export const SEAL_BOILERPLATE_HINT_PATTERN =
	/<\|(?:bos|eos|im_end)\|>|(?:json|record|verdict|fields|check|schema):|abstain|\\u/iu

/** Maps closed-vocabulary protocol abstention reasons for `O(1)` lookup during boilerplate stripping. */
export const SEAL_BOILERPLATE_ABSTAIN_REASON_MAP: Readonly<Record<string, true>> = Object.freeze({
	conflict: true,
	missing: true,
	ambiguous: true,
	ungrounded: true,
	insufficient: true,
	incomplete: true,
	invalid: true,
	refused: true,
	out_of_scope: true,
	none: true,
})

/** Maps the 24 canonical `LakeShardRow` property names for `O(1)` shard JSON key validation. */
export const FOUNDRY_SHARD_ROW_KEY_MAP: Readonly<Record<string, true>> = Object.freeze({
	record: true,
	text: true,
	source: true,
	key: true,
	domain: true,
	category: true,
	language: true,
	modality: true,
	structure: true,
	format: true,
	origin: true,
	verifier: true,
	generator: true,
	date: true,
	licence: true,
	evidence: true,
	attribution: true,
	digest: true,
	content: true,
	parent: true,
	chunk: true,
	seal: true,
	characters: true,
	tokens: true,
})

/** Guards against accidental reads inside sealed evaluation directories or sidecar files. */
export const PROSE_SEALS_PATH_PATTERN =
	/(?:^|[\\/])seals(?:-backups)?(?:[\\/]|$)|decontam-sidecar/iu

/** Holds the Phase 2 manifest schema literal emitted by `CorpusFreezer`. */
export const PROSE_FREEZE_MANIFEST_SCHEMA = 'orkestrel.prose-freeze-manifest/v2.1'

/** Holds the Phase 2 manifest schema literal emitted by `FeedAssembler`. */
export const PROSE_FEED_MANIFEST_SCHEMA = 'orkestrel.feed-assembly-manifest/v2.1'

/** Holds default output filenames used when `CorpusFreezer` or `FeedAssembler` callers omit overrides. */
export const PROSE_SERVER_DEFAULT_FILENAMES = Object.freeze({
	dataset: 'frozen-prose.jsonl',
	attribution: 'attribution-manifest.jsonl',
	manifest: 'freeze-manifest.json',
	feed: 'assembled-feed.jsonl',
	feedManifest: 'assembled-manifest.json',
})

/** Matches markdown bullet or numbered list lines rejected by plain-text feed selection. */
export const PROSE_LIST_LINE_PATTERN = /(?:^|\n)\s*(?:[-*+]|\d+\.)\s+\S/u

/** Matches chunked shard filenames paired with a consolidated `<stem>.jsonl` shard file. */
export const PROSE_CHUNK_SHARD_PATTERN = /^(.*)-chunk-(\d+)\.jsonl$/u
