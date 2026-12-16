import type { FoundryZone, LakeRecleanDiff, LakeReleaseManifest } from '@src/core'
import type { DriveClientInterface, SealSnapshot } from '@src/server'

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

/** Runs the built-in adversarial leak, PII, isolation, and determinism suite. */
export interface FoundryVerifierInterface {
	execute(input?: FoundryVerifierInput): Promise<FoundryVerifierResult>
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
	readonly reclean?: LakeRecleanDiff
	readonly manifest?: LakeReleaseManifest
}
