import type { DriveClientInterface } from '@src/server'
import type { FoundryCLIInterface, FoundryCLIOptions, FoundryOutputHandler } from './types.js'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import {
	attempt,
	defaultOption,
	isNonEmptyString,
	optionalOption,
	pickDefined,
	resolveOptions,
	settle,
} from '@orkestrel/contract'
import {
	createDrivePublisher,
	createGdriveClient,
	createLakeExporter,
	createLakePipeline,
	createLakeRecleaner,
	createSealGuard,
	DEFAULT_SEAL_LEDGERS,
	isDriveClientInterface,
} from '@src/server'
import { FOUNDRY_EXIT_CLEAN } from './constants.js'
import { FoundryVerifier } from './FoundryVerifier.js'
import {
	collectSealedInputFiles,
	errorToExitCode,
	formatCLIError,
	formatCLIOutput,
	refuseBinOptionFault,
	renderFoundryUsage,
	runFoundryAudit,
	streamFoundryInputs,
	validateFoundryCLIArgs,
	writeDiagnostic,
	writeOutput,
} from './helpers.js'
import { isFoundryOutputHandler } from './validators.js'

/**
 * Parses and executes the `foundry` command-line interface across all curation and release verbs.
 *
 * @remarks
 * Invalid flags, unknown verbs, or missing operands return exit code `2`; domain refusals and
 * failed verification gates return exit code `1`; clean runs return `0`.
 *
 * @example
 * ```ts
 * import { FoundryCLI } from './FoundryCLI.js'
 *
 * const cli = new FoundryCLI()
 * const code = await cli.execute(['--help'])
 * ```
 */
export class FoundryCLI implements FoundryCLIInterface {
	readonly #output: FoundryOutputHandler
	readonly #diagnostic: FoundryOutputHandler
	readonly #cwd: string
	readonly #drive: DriveClientInterface | undefined

	/**
	 * Creates a command runner with optional output, diagnostic, working directory, and Drive client handlers.
	 *
	 * @param options - Optional output, diagnostic, cwd, and Drive transport overrides
	 */
	constructor(options: FoundryCLIOptions = {}) {
		const resolved = resolveOptions(
			options,
			{
				output: defaultOption(isFoundryOutputHandler, writeOutput),
				diagnostic: defaultOption(isFoundryOutputHandler, writeDiagnostic),
				cwd: defaultOption(isNonEmptyString, process.cwd()),
				drive: optionalOption(isDriveClientInterface),
			},
			{ door: 'FoundryCLI', refuse: refuseBinOptionFault },
		)
		this.#output = resolved.output
		this.#diagnostic = resolved.diagnostic
		this.#cwd = resolve(resolved.cwd)
		this.#drive = resolved.drive
	}

	/**
	 * Executes one `foundry` CLI invocation and returns its process exit code.
	 *
	 * @param argv - Command arguments following the executable name
	 * @returns Exit code `0` for success, `1` for refusal, or `2` for usage errors
	 */
	async execute(argv: readonly string[]): Promise<number> {
		const parsed = attempt(() => validateFoundryCLIArgs(argv))
		if (!parsed.success) {
			this.#diagnostic(formatCLIError(parsed.error))
			return errorToExitCode(parsed.error)
		}

		const command = parsed.value
		if (command.help) {
			if (command.json) {
				this.#emit({ verb: command.verb ?? 'help', usage: renderFoundryUsage() }, true)
			} else {
				for (const line of renderFoundryUsage()) {
					this.#output(line)
				}
			}
			return FOUNDRY_EXIT_CLEAN
		}

		const outcome = await settle(() => this.#dispatch(command))
		if (!outcome.success) {
			this.#diagnostic(formatCLIError(outcome.error))
			return errorToExitCode(outcome.error)
		}
		return outcome.value
	}

	#emit(payload: unknown, json: boolean): void {
		for (const line of formatCLIOutput(payload, json)) {
			this.#output(line)
		}
	}

	async #dispatch(
		command: Exclude<ReturnType<typeof validateFoundryCLIArgs>, { readonly help: true }>,
	): Promise<number> {
		switch (command.verb) {
			case 'seal': {
				const seal = createSealGuard({
					database: resolve(this.#cwd, command.database),
					...pickDefined({
						key: command.key === undefined ? undefined : resolve(this.#cwd, command.key),
					}),
				})
				try {
					const sealed = collectSealedInputFiles(
						command.sealed.map((entry) => resolve(this.#cwd, entry)),
					)
					const ledgers = this.#resolveLedgers(command.ledger)
					const snapshot = seal.build({
						sealed,
						...(ledgers === undefined ? {} : { ledgers }),
						...(command.tickers.length > 0 ? { tickers: command.tickers } : {}),
					})
					this.#emit({ verb: 'seal', ...snapshot }, command.json)
					return FOUNDRY_EXIT_CLEAN
				} finally {
					seal.close()
				}
			}

			case 'ingest': {
				const seal = createSealGuard({
					database: resolve(this.#cwd, command.database),
					...pickDefined({
						key: command.key === undefined ? undefined : resolve(this.#cwd, command.key),
					}),
				})
				try {
					const inputs = command.inputs.map((entry) => resolve(this.#cwd, entry))
					const ledgers = this.#resolveLedgers(command.ledger)
					const result = await createLakePipeline().ingest({
						release: command.release,
						root: resolve(this.#cwd, command.root),
						inputs: streamFoundryInputs(inputs),
						seal,
						...(command.compress === undefined ? {} : { compress: command.compress }),
						...(ledgers === undefined ? {} : { ledgers }),
					})
					this.#emit({ verb: 'ingest', ...result }, command.json)
					return FOUNDRY_EXIT_CLEAN
				} finally {
					seal.close()
				}
			}

			case 'reclean': {
				const seal = createSealGuard({
					database: resolve(this.#cwd, command.database),
					...pickDefined({
						key: command.key === undefined ? undefined : resolve(this.#cwd, command.key),
					}),
				})
				try {
					const ledgers = this.#resolveLedgers(command.ledger)
					const result = await createLakeRecleaner().reclean({
						source: command.source,
						release: command.release,
						root: resolve(this.#cwd, command.root),
						seal,
						...(command.compress === undefined ? {} : { compress: command.compress }),
						...(ledgers === undefined ? {} : { ledgers }),
					})
					this.#emit({ verb: 'reclean', ...result }, command.json)
					return FOUNDRY_EXIT_CLEAN
				} finally {
					seal.close()
				}
			}

			case 'audit': {
				const ledgers = this.#resolveLedgers(command.ledger)
				const audit = runFoundryAudit({
					root: resolve(this.#cwd, command.root),
					release: command.release,
					zone: command.zone,
					...pickDefined({
						database:
							command.database === undefined ? undefined : resolve(this.#cwd, command.database),
						key: command.key === undefined ? undefined : resolve(this.#cwd, command.key),
					}),
					...(ledgers === undefined ? {} : { ledgers }),
				})
				this.#emit({ verb: 'audit', ...audit }, command.json)
				return FOUNDRY_EXIT_CLEAN
			}

			case 'export': {
				const seal = createSealGuard({
					database: resolve(this.#cwd, command.database),
					...pickDefined({
						key: command.key === undefined ? undefined : resolve(this.#cwd, command.key),
					}),
				})
				try {
					const ledgers = this.#resolveLedgers(command.ledger)
					const result = await createLakeExporter().export({
						root: resolve(this.#cwd, command.root),
						release: command.release,
						out: resolve(this.#cwd, command.out),
						seal,
						budget: command.budget,
						...(command.seed === undefined ? {} : { seed: command.seed }),
						...(Object.keys(command.query).length > 0 ? { query: command.query } : {}),
						...(ledgers === undefined ? {} : { ledgers }),
					})
					this.#emit({ verb: 'export', ...result }, command.json)
					return FOUNDRY_EXIT_CLEAN
				} finally {
					seal.close()
				}
			}

			case 'publish': {
				const seal = createSealGuard({
					database: resolve(this.#cwd, command.database),
					...pickDefined({
						key: command.key === undefined ? undefined : resolve(this.#cwd, command.key),
					}),
				})
				try {
					const ledgers = this.#resolveLedgers(command.ledger)
					const client =
						this.#drive ??
						(command.timeout === undefined
							? undefined
							: createGdriveClient({ timeout: command.timeout }))
					const publisher = createDrivePublisher(pickDefined({ client }))
					const result = await publisher.publish({
						root: resolve(this.#cwd, command.root),
						release: command.release,
						seal,
						...(command.prefix === undefined ? {} : { prefix: command.prefix }),
						...(command.dry === undefined ? {} : { dry: command.dry }),
						...(command.resume === undefined ? {} : { resume: command.resume }),
						...(ledgers === undefined ? {} : { ledgers }),
					})
					this.#emit({ verb: 'publish', ...result }, command.json)
					return FOUNDRY_EXIT_CLEAN
				} finally {
					seal.close()
				}
			}

			case 'verify': {
				const verifier = new FoundryVerifier(pickDefined({ verbose: command.verbose }))
				const result = await verifier.execute(
					pickDefined({
						root: command.root === undefined ? undefined : resolve(this.#cwd, command.root),
						verbose: command.verbose,
					}),
				)
				this.#emit({ verb: 'verify', ...result }, command.json)
				return result.passed ? FOUNDRY_EXIT_CLEAN : errorToExitCode(new Error('verify failed'))
			}
		}
	}

	#resolveLedgers(explicit: readonly string[]): readonly string[] | undefined {
		if (explicit.length > 0) {
			return explicit.map((entry) => resolve(this.#cwd, entry))
		}
		if (this.#cwd === process.cwd()) {
			return undefined
		}
		const discovered = DEFAULT_SEAL_LEDGERS.map((entry) => resolve(this.#cwd, entry)).filter((p) =>
			existsSync(p),
		)
		return discovered.length > 0 ? discovered : undefined
	}
}
