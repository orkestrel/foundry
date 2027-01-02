import type { FoundryScorerInterface } from '@src/core'
import type {
	ArchiveReaderInterface,
	ArchiveReaderOptions,
	AsyncRowChannelInterface,
	AsyncRowChannelOptions,
	CatalogStoreInterface,
	CatalogStoreOptions,
	CorpusFreezerInterface,
	CorpusFreezerOptions,
	DriveClientInterface,
	DrivePublisherInterface,
	DrivePublisherOptions,
	ExportScratchIndexInterface,
	FeedAssemblerInterface,
	FeedAssemblerOptions,
	FoundryInterpretScorerOptions,
	FoundryStopwatchInterface,
	FoundryStopwatchOptions,
	GDriveClientOptions,
	LakeCleanerInterface,
	LakeCleanerOptions,
	LakeExporterInterface,
	LakeExporterOptions,
	LakePipelineInterface,
	LakePipelineOptions,
	LakeRecleanerInterface,
	LakeRecleanerOptions,
	LakeWorkerPoolInterface,
	LakeWorkerPoolOptions,
	MemoryDedupIndexOptions,
	PublishSeenIndexInterface,
	RecleanScratchIndexInterface,
	SealGuardInterface,
	SealGuardOptions,
	ShardSegmentInterface,
	ShardSegmentOptions,
	ShardStoreInterface,
	ShardStoreOptions,
	ShardWriterInterface,
	ShardWriterOptions,
	SourceAccumulatorInterface,
	StreamingDedupIndexInterface,
	TarArchiveStreamInterface,
	TarArchiveStreamOptions,
	TarByteQueueInterface,
	ZipArchiveStreamInterface,
	ZipArchiveStreamOptions,
} from './types.js'
import { ArchiveReader } from './archives/ArchiveReader.js'
import { ShardSegment } from './archives/ShardSegment.js'
import { ShardStore } from './archives/ShardStore.js'
import { ShardWriter } from './archives/ShardWriter.js'
import { TarArchiveStream } from './archives/TarArchiveStream.js'
import { TarByteQueue } from './archives/TarByteQueue.js'
import { ZipArchiveStream } from './archives/ZipArchiveStream.js'
import { CatalogStore } from './catalogs/CatalogStore.js'
import { ExportScratchIndex } from './indexes/ExportScratchIndex.js'
import { MemoryDedupIndex } from './indexes/MemoryDedupIndex.js'
import { PublishSeenIndex } from './indexes/PublishSeenIndex.js'
import { RecleanScratchIndex } from './indexes/RecleanScratchIndex.js'
import { SourceAccumulator } from './indexes/SourceAccumulator.js'
import { StreamingDedupIndex } from './indexes/StreamingDedupIndex.js'
import { AsyncRowChannel } from './pipelines/AsyncRowChannel.js'
import { CorpusFreezer } from './pipelines/CorpusFreezer.js'
import { FeedAssembler } from './pipelines/FeedAssembler.js'
import { LakeCleaner } from './pipelines/LakeCleaner.js'
import { LakeExporter } from './pipelines/LakeExporter.js'
import { LakePipeline } from './pipelines/LakePipeline.js'
import { LakeRecleaner } from './pipelines/LakeRecleaner.js'
import { LakeWorkerPool } from './pipelines/LakeWorkerPool.js'
import { DrivePublisher } from './publishers/DrivePublisher.js'
import { GDriveClient } from './publishers/GDriveClient.js'
import { InterpretScorer } from './scorers/InterpretScorer.js'
import { SealGuard } from './seals/SealGuard.js'
import { FoundryStopwatch } from './stopwatches/FoundryStopwatch.js'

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

/** Creates a reusable single-record lake cleaner bound to a seal guard snapshot and timestamp. */
export function createLakeCleaner(options: LakeCleanerOptions): LakeCleanerInterface {
	return new LakeCleaner(options)
}

/** Creates a fixed-size worker-thread pool cleaning batches of raw lake records in order. */
export function createLakeWorkerPool(options: LakeWorkerPoolOptions): LakeWorkerPoolInterface {
	return new LakeWorkerPool(options)
}

/** Creates an immutable versioned lake re-cleaner emitting upgraded `v(N+1)` releases. */
export function createLakeRecleaner(options?: LakeRecleanerOptions): LakeRecleanerInterface {
	return new LakeRecleaner(options)
}

/** Creates a deterministic sovereign curriculum exporter producing `kiln`-ready feeds. */
export function createLakeExporter(options?: LakeExporterOptions): LakeExporterInterface {
	return new LakeExporter(options)
}

/**
 * Creates a live stage stopwatch for one metered call on one thread.
 *
 * @example
 * ```ts
 * const stopwatch = createFoundryStopwatch({
 * 	metric: (name, value, reading) => console.log(name, value, reading.rows),
 * })
 * stopwatch.tally('shard', { rows: 2 }) // true
 * stopwatch.stop() // reports `shard` with 2 rows
 * ```
 */
export function createFoundryStopwatch(
	options: FoundryStopwatchOptions,
): FoundryStopwatchInterface {
	return new FoundryStopwatch(options)
}

/** Creates an external `gdrive` CLI client implementing `DriveClientInterface`. */
export function createGDriveClient(options?: GDriveClientOptions): DriveClientInterface {
	return new GDriveClient(options)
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
export function createStreamingDedupIndex(scratchDBPath: string): StreamingDedupIndexInterface {
	return new StreamingDedupIndex(scratchDBPath)
}

/** Creates an in-memory index for exact, LSH near-duplicate, and record-ID tracking. */
export function createMemoryDedupIndex(
	options?: MemoryDedupIndexOptions,
): StreamingDedupIndexInterface {
	return new MemoryDedupIndex(options)
}

/** Creates an out-of-core SQLite accumulator tracking per-source metadata and rolling SHA-256 digests. */
export function createSourceAccumulator(scratchDBPath: string): SourceAccumulatorInterface {
	return new SourceAccumulator(scratchDBPath)
}

/** Creates an out-of-core SQLite scratch index tracking prior release records, proofs, and revocations. */
export function createRecleanScratchIndex(scratchDBPath: string): RecleanScratchIndexInterface {
	return new RecleanScratchIndex(scratchDBPath)
}

/** Creates an out-of-core SQLite scratch sorter and budget selector for curriculum exports. */
export function createExportScratchIndex(scratchDBPath: string): ExportScratchIndexInterface {
	return new ExportScratchIndex(scratchDBPath)
}

/** Creates an out-of-core SQLite set tracking shard records during Gate 3 release publishing. */
export function createPublishSeenIndex(scratchDBPath: string): PublishSeenIndexInterface {
	return new PublishSeenIndex(scratchDBPath)
}

/** Creates a streaming `ShardWriterInterface` bound to validated shard options. */
export function createShardWriter(options: ShardWriterOptions): ShardWriterInterface {
	return new ShardWriter(options)
}

/** Creates an active staging shard file segment handler bound to validated options. */
export function createShardSegment(options: ShardSegmentOptions): ShardSegmentInterface {
	return new ShardSegment(options)
}

/** Creates a streaming TAR archive decoder bound to `archivePath` and safety caps. */
export function createTarArchiveStream(
	archivePath: string,
	options?: TarArchiveStreamOptions,
): TarArchiveStreamInterface {
	return new TarArchiveStream(archivePath, options)
}

/** Creates a streaming ZIP archive decoder bound to `archivePath` and safety caps. */
export function createZipArchiveStream(
	archivePath: string,
	options?: ZipArchiveStreamOptions,
): ZipArchiveStreamInterface {
	return new ZipArchiveStream(archivePath, options)
}

/** Creates a {@link CorpusFreezer} implementing {@link CorpusFreezerInterface}. */
export function createCorpusFreezer(options: CorpusFreezerOptions): CorpusFreezerInterface {
	return new CorpusFreezer(options)
}

/** Creates a {@link FeedAssembler} implementing {@link FeedAssemblerInterface}. */
export function createFeedAssembler(options: FeedAssemblerOptions): FeedAssemblerInterface {
	return new FeedAssembler(options)
}
