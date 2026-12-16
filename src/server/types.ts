import type { Digest, TokenizerInterface } from '@orkestrel/infer'
import type {
	FoundryRevocation,
	FoundryScorerOptions,
	FoundryZone,
	LakeDensityClass,
	LakeDocument,
	LakeLicenceProof,
	LakeModality,
	LakeRecleanDiff,
	LakeReleaseManifest,
	LakeShard,
	LakeShardRow,
	LakeSource,
	LakeSourceFormat,
	LakeStructure,
	LakeTokenBucket,
	LakeTokenCount,
} from '@src/core'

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

/** Summarizes catalog metadata stored in `catalog_meta`. */
export interface CatalogMeta {
	readonly schema: number
	readonly zone: FoundryZone
	readonly seal: Digest
	readonly versions: {
		readonly pii: string
		readonly hygiene: string
	}
	readonly updated: string
}

/** Carries updated stamp fields recorded on `catalog_meta`. */
export interface CatalogMetaUpdate {
	readonly seal: Digest
	readonly versions?: {
		readonly pii?: string
		readonly hygiene?: string
	}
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

/** Records one append-only quarantine failure stored inside `parser-stress.sqlite`. */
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

/** Exposes strict typed access over one isolated SQLite zone catalog (`PRAGMA database_list` === 1). */
export interface CatalogStoreInterface {
	readonly zone: FoundryZone
	readonly path: string
	open(): void
	close(): void
	compact(): void
	meta(): CatalogMeta | undefined
	stamp(update: CatalogMetaUpdate): void
	source(id: Digest): LakeSource | undefined
	sources(): readonly LakeSource[]
	shard(id: string): LakeShard | undefined
	shards(): readonly LakeShard[]
	record(id: Digest): LakeDocument | undefined
	query(filter: CatalogQuery): readonly LakeDocument[]
	iterate(filter: CatalogQuery): IterableIterator<LakeDocument>
	insert(batch: CatalogInsertBatch): CatalogInsertResult
	quarantines(limit?: number): readonly CatalogQuarantine[]
	quarantine(events: readonly CatalogQuarantine[]): number
	revoke(tombstone: CatalogTombstone): boolean
	stats(): CatalogStats
}

/** Configures building or querying the local cryptographic `seal-exclusions.sqlite` vault. */
export interface SealGuardOptions {
	readonly database: string
	readonly key?: string
	readonly patterns?: readonly RegExp[]
	readonly windows?: readonly number[]
}

/** Specifies local sealed suite files, ledger files, and FinQA tickers hashed into `seal-exclusions.sqlite`. */
export interface SealBuildInput {
	readonly sealed: readonly string[]
	readonly ledgers?: readonly string[]
	readonly tickers?: readonly string[]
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

/** Guards against accidental sealed evaluation contamination in cleaned shards and cloud exports. */
export interface SealGuardInterface {
	readonly digest: Digest
	build(input: SealBuildInput): SealSnapshot
	snapshot(): SealSnapshot
	guard(targetPath: string): void
	scan(candidate: string): SealCheckResult
	ledgers(
		paths?: readonly string[],
		before?: Readonly<Record<string, string | undefined>>,
	): Readonly<Record<string, string | undefined>>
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

/** Configures archive streaming limits guarding against zip bombs and path traversal. */
export interface ArchiveReaderOptions {
	readonly limits?: {
		readonly entries?: number
		readonly entry?: number
		readonly total?: number
		readonly ratio?: number
	}
}

/** Lists and inspects entries safely from ZIP/ZIP64 and tar.gz archives. */
export interface ArchiveReaderInterface {
	list(archivePath: string): Promise<readonly ArchiveEntry[]>
	extract(archivePath: string): AsyncGenerator<ArchivePayload>
}

/** Configures sharded JSONL/JSONL.ZST defaults on a `ShardStore`. */
export interface ShardStoreOptions {
	readonly limit?: number
	readonly compress?: boolean
	readonly level?: number
}

/** Configures per-write sharded JSONL/JSONL.ZST output sizing and determinism. */
export interface ShardWriteOptions {
	readonly release: string
	readonly zone: FoundryZone
	readonly prefix?: string
	readonly limit?: number
	readonly compress?: boolean
	readonly level?: number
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
	write(
		directory: string,
		rows: AsyncIterable<LakeShardRow> | Iterable<LakeShardRow>,
		options: ShardWriteOptions,
	): Promise<ShardWriteResult>
	read(shardPath: string): AsyncGenerator<LakeShardRow>
}

/** Describes one raw record submitted to `LakePipeline.ingest`. */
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
	readonly origin?: 'human' | 'symbolic'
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
}

/** Streams parsed records from an external isolated Parquet conversion command. */
export type LakeParquetFunction = (path: string) => AsyncIterable<LakeRawInput>

/** Configures `LakePipeline` defaults and optional external Parquet stream adapter. */
export interface LakePipelineOptions {
	readonly batch?: number
	readonly shards?: ShardStoreOptions
	readonly parquet?: LakeParquetFunction
}

/** Configures an end-to-end streaming ingestion run writing isolated zone SQLite DBs and shards. */
export interface LakeIngestInput {
	readonly release: string
	readonly root: string
	readonly inputs: AsyncIterable<LakeRawInput> | Iterable<LakeRawInput>
	readonly seal: SealGuardInterface
	readonly tokenizer?: { readonly instance: TokenizerInterface; readonly digest: Digest }
	readonly compress?: boolean
	readonly ledgers?: readonly string[]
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
	ingest(input: LakeIngestInput): Promise<LakeIngestResult>
}

/** Configures `LakeRecleaner` batching and shard defaults. */
export interface LakeRecleanerOptions {
	readonly batch?: number
	readonly shards?: ShardStoreOptions
}

/** Configures an immutable versioned re-clean pass from an existing release/catalog into `v(N+1)`. */
export interface LakeRecleanInput {
	readonly source: string
	readonly release: string
	readonly root: string
	readonly seal: SealGuardInterface
	readonly tokenizer?: { readonly instance: TokenizerInterface; readonly digest: Digest }
	readonly compress?: boolean
	readonly ledgers?: readonly string[]
}

/** Summarizes diff and output manifests produced by `LakeRecleaner.reclean`. */
export interface LakeRecleanResult {
	readonly release: string
	readonly manifest: LakeReleaseManifest
	readonly diff: LakeRecleanDiff
}

/** Re-cleans an existing release under upgraded cleaners, parser versions, and seal digest into `v(N+1)`. */
export interface LakeRecleanerInterface {
	reclean(input: LakeRecleanInput): Promise<LakeRecleanResult>
}

/** Configures `LakeExporter` defaults. */
export interface LakeExporterOptions {
	readonly batch?: number
}

/** Configures deterministic curriculum sampling from `sovereign-lake.sqlite` to a `kiln`-ready feed. */
export interface LakeExportInput {
	readonly root: string
	readonly release: string
	readonly out: string
	readonly seal: SealGuardInterface
	readonly budget: number
	readonly seed?: number
	readonly query?: CatalogQuery
	readonly ledgers?: readonly string[]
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

/** Configures `GdriveClient` subprocess timeout, buffer `limit`, and optional runner seam. */
export interface GdriveClientOptions {
	readonly timeout?: number
	readonly limit?: number
	readonly runner?: ExternalCommandFunction
}

/** Abstracts Google Drive folder creation, file upload, and verification without mocking globals. */
export interface DriveClientInterface {
	mkdir(path: string): Promise<string>
	upload(localPath: string, folderId: string, name: string): Promise<DriveRemoteEntry>
	list(folderId: string): Promise<readonly DriveRemoteEntry[]>
}

/** Configures `DrivePublisher` with an optional injected `DriveClientInterface` transport. */
export interface DrivePublisherOptions {
	readonly client?: DriveClientInterface
}

/** Configures publishing or dry-run validation of an immutable sovereign release to Google Drive. */
export interface DrivePublishInput {
	readonly root: string
	readonly release: string
	readonly seal: SealGuardInterface
	readonly prefix?: string
	readonly dry?: boolean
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
	publish(input: DrivePublishInput): Promise<DrivePublishResult>
}

/** Represents a parsed POSIX, GNU, or PAX tar entry header block. */
export interface TarEntryHeader {
	readonly name: string
	readonly size: number
	readonly typeFlag: string
	readonly linkName: string
}

/** Represents one streamed tar archive entry paired with regular-file payload bytes when present. */
export interface TarArchiveItem {
	readonly entry: ArchiveEntry
	readonly bytes?: Uint8Array
}

/** Represents one decoded ZIP or ZIP64 central directory entry location and checksum. */
export interface ZipCentralEntry {
	readonly path: string
	readonly method: number
	readonly crc32: number
	readonly compressed: number
	readonly raw: number
	readonly offset: number
}

/** Coordinates bounded producer-consumer row streaming with error propagation. */
export interface AsyncRowChannel<T> {
	push(value: T): Promise<void>
	close(): void
	fail(error: unknown): void
	iterate(): AsyncGenerator<T>
}

/** Resolves all directory and SQLite catalog paths under one release root. */
export interface ZoneWorkspacePaths {
	readonly sovereignDir: string
	readonly sovereignShardsDir: string
	readonly sovereignCatalogPath: string
	readonly adapterDir: string
	readonly adapterShardsDir: string
	readonly adapterCatalogPath: string
	readonly stressDir: string
	readonly stressShardsDir: string
	readonly stressCatalogPath: string
}

/** Holds verified in-memory HMAC sets and keyed Bloom index loaded from `seal-exclusions.sqlite`. */
export interface SealVaultIndex {
	readonly digest: Digest
	readonly created: string
	readonly filesCount: number
	readonly recordsCount: number
	readonly shinglesCount: number
	readonly entitiesCount: number
	readonly ledgers: Readonly<Record<string, string | undefined>>
	readonly windows: readonly number[]
	readonly bloomBytes: number
	readonly normalizerVersion: number
	readonly keyCheckHmac: string
	readonly fileDigests: ReadonlyMap<string, string>
	readonly recordHmacs: ReadonlySet<string>
	readonly shingleHmacs: ReadonlySet<string>
	readonly entityHmacs: ReadonlySet<string>
	readonly bloom: Uint8Array
	readonly bloomSeeds: readonly [number, number, number, number]
}

/** Classifies exact and near duplicates using an out-of-core SQLite scratch index. */
export interface StreamingDedupIndex {
	readonly exactCount: number
	readonly lshCount: number
	classify(
		contentDigestHex: string,
		text: string,
	): {
		readonly duplicate: boolean
		readonly cause?: 'exact' | 'near'
		readonly detail?: string
	}
	claim(id: Digest): boolean
	close(): void
}

/** Provides an out-of-core SQLite scratch index tracking prior release lineage, diffs, and revocations. */
export interface RecleanScratchIndex {
	insertBatch(
		rows: ReadonlyArray<{
			readonly id: Digest
			readonly source: Digest
			readonly proof: LakeLicenceProof
			readonly content: Digest
			readonly tables: number
			readonly revoked: boolean
		}>,
	): void
	lookup(id: Digest):
		| {
				readonly source: Digest
				readonly proof: LakeLicenceProof
				readonly content: Digest
				readonly tables: number
				readonly revoked: boolean
		  }
		| undefined
	markSeenNew(id: Digest): void
	countMissingPrev(): number
	close(): void
}

/** Provides an out-of-core SQLite scratch sorter and selector for curriculum export projection. */
export interface ExportScratchIndex {
	insertCandidates(
		rows: ReadonlyArray<{
			readonly rank: string
			readonly id: Digest
			readonly shard: string
			readonly tokens: number
			readonly content: Digest
		}>,
	): void
	selectWithinBudget(budget: number): { readonly selectedCount: number; readonly tokens: number }
	shards(): readonly string[]
	lookupSelected(id: Digest): { readonly content: Digest } | undefined
	close(): void
}

/** Provides an out-of-core SQLite deduplication tracker reconciling shard records against catalog totals. */
export interface PublishSeenIndex {
	claim(id: Digest): boolean
	readonly count: number
	close(): void
}
