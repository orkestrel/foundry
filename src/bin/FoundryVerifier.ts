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

		const workDir = mkdtempSync(join(tmpdir(), 'foundry-verify-'))
		try {
			const results = [
				await this.#runCheck('seal', () =>
					verifySealCheck(join(workDir, 'seal'), resolved.verbose),
				),
				await this.#runCheck('scrub', () => verifyScrubCheck(resolved.verbose)),
				await this.#runCheck('isolation', () =>
					verifyIsolationCheck(join(workDir, 'isolation'), resolved.verbose),
				),
				await this.#runCheck('release', () =>
					verifyReleaseCheck(join(workDir, 'release'), resolved.verbose),
				),
				...(resolved.root === undefined
					? []
					: [
							await this.#runCheck('root', () =>
								verifyWorkspaceRootCheck(resolved.root ?? '', resolved.verbose),
							),
						]),
			]
			const checks = Object.freeze(
				Object.fromEntries(results.map(([name, ok]) => [name, ok] as const)),
			)
			const details = Object.freeze(
				Object.fromEntries(results.map(([name, , detail]) => [name, detail] as const)),
			)
			return Object.freeze({
				passed: results.every(([, ok]) => ok),
				checks,
				details,
			})
		} finally {
			rmSync(workDir, { recursive: true, force: true })
		}
	}

	async #runCheck(
		name: string,
		step: () => Promise<string> | string,
	): Promise<readonly [string, boolean, string]> {
		const outcome = await settle(() => Promise.resolve().then(step))
		if (!outcome.success) {
			return Object.freeze([name, false, formatCLIError(outcome.error)] as const)
		}
		return Object.freeze([name, true, outcome.value] as const)
	}
}
