import type {
	FoundryVerifierInput,
	FoundryVerifierInterface,
	FoundryVerifierOptions,
	FoundryVerifierResult,
} from './types.js'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
	defaultOption,
	isBoolean,
	isNonEmptyString,
	optionalOption,
	resolveOptions,
	settle,
} from '@orkestrel/contract'
import {
	formatCLIError,
	refuseBinOptionFault,
	verifyIsolationCheck,
	verifyReleaseCheck,
	verifyScrubCheck,
	verifySealCheck,
	verifyWorkspaceRootCheck,
} from './helpers.js'

/**
 * Executes independent seal, PII, zone isolation, and release verification checks.
 *
 * @example
 * ```ts
 * import { FoundryVerifier } from './FoundryVerifier.js'
 *
 * const verifier = new FoundryVerifier({ verbose: true })
 * const result = await verifier.execute()
 * ```
 */
export class FoundryVerifier implements FoundryVerifierInterface {
	readonly #verbose: boolean

	/**
	 * Creates an independent verifier configured with default verbosity.
	 *
	 * @param options - Optional default verbosity configuration
	 */
	constructor(options: FoundryVerifierOptions = {}) {
		const resolved = resolveOptions(
			options,
			{
				verbose: defaultOption(isBoolean, false),
			},
			{ door: 'FoundryVerifier', refuse: refuseBinOptionFault },
		)
		this.#verbose = resolved.verbose
	}

	/**
	 * Runs seal, scrub, isolation, release, and optional root checks inside a temporary workspace.
	 *
	 * @param input - Optional non-destructive target root and per-run verbosity override
	 * @returns Verification pass status, per-check boolean map, and detail lines
	 */
	async execute(input: FoundryVerifierInput = {}): Promise<FoundryVerifierResult> {
		const resolved = resolveOptions(
			input,
			{
				root: optionalOption(isNonEmptyString),
				verbose: defaultOption(isBoolean, this.#verbose),
			},
			{ door: 'FoundryVerifier.execute', refuse: refuseBinOptionFault },
		)

		const checks: Record<string, boolean> = {}
		const details: Record<string, string> = {}
		const workDir = mkdtempSync(join(tmpdir(), 'foundry-verify-'))

		try {
			await this.#record('seal', checks, details, () =>
				verifySealCheck(join(workDir, 'seal'), resolved.verbose),
			)
			await this.#record('scrub', checks, details, () => verifyScrubCheck(resolved.verbose))
			await this.#record('isolation', checks, details, () =>
				verifyIsolationCheck(join(workDir, 'isolation'), resolved.verbose),
			)
			await this.#record('release', checks, details, () =>
				verifyReleaseCheck(join(workDir, 'release'), resolved.verbose),
			)
			const rootTarget = resolved.root
			if (rootTarget !== undefined) {
				await this.#record('root', checks, details, () =>
					verifyWorkspaceRootCheck(rootTarget, resolved.verbose),
				)
			}
		} finally {
			rmSync(workDir, { recursive: true, force: true })
		}

		return Object.freeze({
			passed: Object.values(checks).every(Boolean),
			checks: Object.freeze(checks),
			details: Object.freeze(details),
		})
	}

	async #record(
		name: string,
		checks: Record<string, boolean>,
		details: Record<string, string>,
		step: () => Promise<string> | string,
	): Promise<void> {
		const outcome = await settle(() => Promise.resolve().then(step))
		if (!outcome.success) {
			checks[name] = false
			details[name] = formatCLIError(outcome.error)
			return
		}
		checks[name] = true
		details[name] = outcome.value
	}
}
