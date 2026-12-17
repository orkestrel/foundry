import type {
	FoundryCLIInterface,
	FoundryCLIOptions,
	FoundryInputStreamInterface,
	FoundryInputStreamOptions,
	FoundryVerifierInterface,
	FoundryVerifierOptions,
	LocalDriveClientInterface,
} from './types.js'
import { FoundryCLI } from './FoundryCLI.js'
import { FoundryInputStream } from './FoundryInputStream.js'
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

/** Creates an O(1) streaming file input decoder for NDJSON, JSONL, ZIP, and gzipped TAR files. */
export function createFoundryInputStream(
	path: string,
	options?: FoundryInputStreamOptions,
): FoundryInputStreamInterface {
	return new FoundryInputStream(path, options)
}
