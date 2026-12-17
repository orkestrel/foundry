import type { Digest } from '@orkestrel/infer'
import type { FoundryZone, LakeReleaseManifest } from '@src/core'
import type {
	DriveClientInterface,
	DriveRemoteEntry,
	LakeRawInput,
	SealSnapshot,
} from '@src/server'

/** Names the closed `foundry` subcommand vocabulary. */
export type FoundryCLIVerb =
	| 'seal'
	| 'ingest'
	| 'reclean'
	| 'audit'
	| 'export'
	| 'publish'
	| 'verify'

/** Writes one line to a destination the executable does not own. */
export type FoundryOutputHandler = (line: string) => void

/** Configures the `foundry` executable output, diagnostic, working directory, and Drive client handlers. */
export interface FoundryCLIOptions {
	readonly output?: FoundryOutputHandler
	readonly diagnostic?: FoundryOutputHandler
	readonly cwd?: string
	readonly drive?: DriveClientInterface
}

/** Describes the `foundry` executable boundary. */
export interface FoundryCLIInterface {
	execute(argv: readonly string[]): Promise<number>
}

/** Configures the `FoundryVerifier` construction defaults. */
export interface FoundryVerifierOptions {
	readonly verbose?: boolean
}

/** Configures one execution of the built-in self-verification suite behind `foundry verify`. */
export interface FoundryVerifierInput {
	readonly root?: string
	readonly verbose?: boolean
}

/** Reports the pass/fail outcome of every built-in zero-leak, isolation, and determinism check. */
export interface FoundryVerifierResult {
	readonly passed: boolean
	readonly checks: Readonly<Record<string, boolean>>
	readonly details: Readonly<Record<string, string>>
}

/** Runs the built-in independent leak, PII, isolation, and determinism suite. */
export interface FoundryVerifierInterface {
	execute(input?: FoundryVerifierInput): Promise<FoundryVerifierResult>
}

/** Configures byte chunk sizing for one `FoundryInputStream` file pass. */
export interface FoundryInputStreamOptions {
	readonly chunk?: number
}

/** Streams validated raw ingest records incrementally from one NDJSON, JSONL, or archive file. */
export interface FoundryInputStreamInterface {
	/** Iterates validated `LakeRawInput` records in O(1) streaming memory per entry. */
	iterate(): AsyncGenerator<LakeRawInput>
}

/** Summarizes one mirrored artifact upload recorded by `createLocalDriveClient`. */
export interface LocalDriveUpload {
	readonly folder: string
	readonly name: string
	readonly bytes: number
}

/** Exposes a local filesystem-backed `DriveClientInterface` recording folders and upload order. */
export interface LocalDriveClientInterface extends DriveClientInterface {
	readonly uploads: readonly LocalDriveUpload[]
	readonly folders: ReadonlyMap<string, string>
	/** Creates or resolves a folder directory relative to the local mirror root. */
	mkdir(path: string): Promise<string>
	/** Copies one local artifact into the mirrored folder and records upload order. */
	upload(localPath: string, folderId: string, name: string): Promise<DriveRemoteEntry>
	/** Lists files stored inside one mirrored folder sorted by filename. */
	list(folderId: string): Promise<readonly DriveRemoteEntry[]>
	/** Reads UTF-8 text content of one mirrored artifact by relative identifier. */
	read(fileId: string, bytes?: number): Promise<string>
	/** Computes the SHA-256 hex digest of one mirrored artifact by relative identifier. */
	digest(fileId: string, bytes?: number): Promise<Digest>
}

/** Summarizes CLI audit metrics for a data root or release directory. */
export interface FoundryAuditResult {
	readonly release: string
	readonly zone: FoundryZone
	readonly rows: number
	readonly tokens: number
	readonly verified: {
		readonly manifest: boolean
		readonly seal: boolean
	}
	readonly snapshot?: SealSnapshot
	readonly manifest?: LakeReleaseManifest
}
