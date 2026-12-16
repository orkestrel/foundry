import type {
	FoundryCLIInterface,
	FoundryCLIOptions,
	FoundryVerifierInterface,
	FoundryVerifierOptions,
} from './types.js'
import { FoundryCLI } from './FoundryCLI.js'
import { FoundryVerifier } from './FoundryVerifier.js'

/** Creates a command-line runner implementing `FoundryCLIInterface`. */
export function createFoundryCLI(options?: FoundryCLIOptions): FoundryCLIInterface {
	return new FoundryCLI(options)
}

/** Creates an adversarial verification suite implementing `FoundryVerifierInterface`. */
export function createFoundryVerifier(options?: FoundryVerifierOptions): FoundryVerifierInterface {
	return new FoundryVerifier(options)
}
