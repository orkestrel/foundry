import type {
	FoundryCLIInterface,
	FoundryCLIOptions,
	FoundryVerifierInterface,
	FoundryVerifierOptions,
	LocalDriveClientInterface,
} from './types.js'
import { FoundryCLI } from './FoundryCLI.js'
import { FoundryVerifier } from './FoundryVerifier.js'
import { LocalDriveClient } from './LocalDriveClient.js'

/** Creates a command-line runner implementing `FoundryCLIInterface`. */
export function createFoundryCLI(options?: FoundryCLIOptions): FoundryCLIInterface {
	return new FoundryCLI(options)
}

/** Creates an independent verification suite implementing `FoundryVerifierInterface`. */
export function createFoundryVerifier(options?: FoundryVerifierOptions): FoundryVerifierInterface {
	return new FoundryVerifier(options)
}

/** Creates a local filesystem-backed `LocalDriveClientInterface` mirroring folder and file transfers under `rootDir`. */
export function createLocalDriveClient(rootDir: string): LocalDriveClientInterface {
	return new LocalDriveClient(rootDir)
}
