import type {
	ArchiveReaderInterface,
	ArchiveReaderOptions,
	CatalogStoreInterface,
	CatalogStoreOptions,
	DriveClientInterface,
	DrivePublisherInterface,
	DrivePublisherOptions,
	FoundryInterpretScorerOptions,
	GdriveClientOptions,
	LakeExporterInterface,
	LakeExporterOptions,
	LakePipelineInterface,
	LakePipelineOptions,
	LakeRecleanerInterface,
	LakeRecleanerOptions,
	SealGuardInterface,
	SealGuardOptions,
	ShardStoreInterface,
	ShardStoreOptions,
} from './types.js'
import type { FoundryScorerInterface } from '@src/core'
import { ArchiveReader } from './archives/ArchiveReader.js'
import { ShardStore } from './archives/ShardStore.js'
import { CatalogStore } from './catalogs/CatalogStore.js'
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

/** Creates a deterministic sovereign curriculum exporter producing `kiln`-compatible feeds. */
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
