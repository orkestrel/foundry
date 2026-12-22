import type { FoundryZone, LakeReleaseManifest } from '@src/core'
import type { DriveClientInterface, LakeRawInput, SealSnapshot } from '@src/server'
import type {
	FoundryAuditResult,
	FoundryCLIInterface,
	FoundryCLIOptions,
	FoundryOutputHandler,
} from './types.js'
import { createSQLiteDatabase } from '@orkestrel/sqlite'
import { lstatSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import {
	attempt,
	defaultOption,
	isString,
	optionalOption,
	pickDefined,
	resolveOptions,
	settle,
} from '@orkestrel/contract'
import { FoundryError } from '@src/core'
import {
	assertNoSymlinkPath,
	auditFoundryFeed,
	createCatalogStore,
	createDrivePublisher,
	createGDriveClient,
	createLakeExporter,
	createLakePipeline,
	createLakeRecleaner,
	createSealGuard,
	DEFAULT_SEAL_LEDGERS,
	isDriveClientInterface,
	readReleaseManifestFile,
	readSQLiteNumber,
	resolveContainedReleasePath,
	resolveZonePaths,
	verifyReleaseManifestChecksums,
	verifyReleaseSumsLedger,
} from '@src/server'
import { FOUNDRY_EXIT_CLEAN, FOUNDRY_EXIT_REFUSAL } from './constants.js'
import { FoundryInputStream } from './FoundryInputStream.js'
import { FoundryVerifier } from './FoundryVerifier.js'
import {
	collectSealedInputFiles,
	errorToExitCode,
	formatCLIError,
	formatCLIOutput,
	refuseBinOptionFault,
	renderFoundryUsage,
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
				cwd: defaultOption(
					(value): value is string =>
						isString(value) && value.trim().length > 0 && !/\p{Cc}/u.test(value),
					process.cwd(),
				),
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
						...pickDefined({
							ledgers,
							tickers: command.tickers.length > 0 ? command.tickers : undefined,
						}),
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
					recheck: 5_000,
					...pickDefined({
						key: command.key === undefined ? undefined : resolve(this.#cwd, command.key),
					}),
				})
				try {
					const inputs = command.inputs.map((entry) => resolve(this.#cwd, entry))
					const ledgers = this.#resolveLedgers(command.ledger)
					const result = await createLakePipeline(
						pickDefined({
							workers: command.workers,
							dedup: command.dedup,
							signals: command.signals,
						}),
					).ingest({
						release: command.release,
						root: resolve(this.#cwd, command.root),
						inputs: this.#streamInputs(inputs),
						seal,
						...pickDefined({
							compress: command.compress,
							ledgers,
						}),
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
					recheck: 5_000,
					...pickDefined({
						key: command.key === undefined ? undefined : resolve(this.#cwd, command.key),
					}),
				})
				try {
					const ledgers = this.#resolveLedgers(command.ledger)
					const result = await createLakeRecleaner(
						pickDefined({
							workers: command.workers,
							dedup: command.dedup,
							signals: command.signals,
							reuse: command.reuse,
						}),
					).reclean({
						source: command.source,
						release: command.release,
						root: resolve(this.#cwd, command.root),
						seal,
						...pickDefined({
							compress: command.compress,
							ledgers,
						}),
					})
					this.#emit({ verb: 'reclean', ...result }, command.json)
					return FOUNDRY_EXIT_CLEAN
				} finally {
					seal.close()
				}
			}

			case 'audit': {
				const ledgers = this.#resolveLedgers(command.ledger)
				if ('feed' in command) {
					const seal = createSealGuard({
						database: resolve(this.#cwd, command.database),
						recheck: 5_000,
						...pickDefined({
							key: command.key === undefined ? undefined : resolve(this.#cwd, command.key),
						}),
					})
					try {
						const result = await auditFoundryFeed({
							feed: resolve(this.#cwd, command.feed),
							seal,
							...pickDefined({
								ledgers,
								profile: command.profile,
								stripped: command.strip,
								limit: command.limit,
							}),
						})
						if (seal.digest !== result.vault) {
							throw new FoundryError('Seal vault digest changed during feed audit.', {
								code: 'SEAL',
							})
						}
						if (command.out !== undefined) {
							const outPath = resolve(this.#cwd, command.out)
							assertNoSymlinkPath(dirname(outPath))
							assertNoSymlinkPath(outPath)
							seal.guard(outPath)
							mkdirSync(dirname(outPath), { recursive: true })
							writeFileSync(outPath, `${JSON.stringify(result, null, '\t')}\n`, 'utf8')
						}
						this.#emit({ verb: 'audit', ...result }, command.json)
						return result.passed ? FOUNDRY_EXIT_CLEAN : FOUNDRY_EXIT_REFUSAL
					} finally {
						seal.close()
					}
				}
				const audit = this.#auditRelease({
					root: resolve(this.#cwd, command.root),
					release: command.release,
					zone: command.zone,
					...pickDefined({
						database:
							command.database === undefined ? undefined : resolve(this.#cwd, command.database),
						key: command.key === undefined ? undefined : resolve(this.#cwd, command.key),
						ledgers,
					}),
				})
				this.#emit({ verb: 'audit', ...audit }, command.json)
				return FOUNDRY_EXIT_CLEAN
			}

			case 'export': {
				const seal = createSealGuard({
					database: resolve(this.#cwd, command.database),
					recheck: 5_000,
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
						...pickDefined({
							seed: command.seed,
							context: command.context,
							query: Object.keys(command.query).length > 0 ? command.query : undefined,
							ledgers,
						}),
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
					recheck: 5_000,
					...pickDefined({
						key: command.key === undefined ? undefined : resolve(this.#cwd, command.key),
					}),
				})
				try {
					const ledgers = this.#resolveLedgers(command.ledger)
					const client =
						this.#drive ??
						(command.timeout === undefined && command.project === undefined
							? undefined
							: createGDriveClient(
									pickDefined({ timeout: command.timeout, project: command.project }),
								))
					const publisher = createDrivePublisher(pickDefined({ client, workers: command.workers }))
					const result = await publisher.publish({
						root: resolve(this.#cwd, command.root),
						release: command.release,
						seal,
						...pickDefined({
							prefix: command.prefix,
							dry: command.dry,
							resume: command.resume,
							ledgers,
						}),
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
		const discovered = DEFAULT_SEAL_LEDGERS.map((entry) => resolve(this.#cwd, entry)).filter(
			(p) => attempt(() => lstatSync(p)).success,
		)
		return discovered
	}

	async *#streamInputs(inputPaths: readonly string[]): AsyncGenerator<LakeRawInput> {
		for (const rawPath of inputPaths) {
			yield* new FoundryInputStream(rawPath).iterate()
		}
	}

	#verifyAuditSealGuard(input: {
		readonly zone: FoundryZone
		readonly sovereignDirectory: string
		readonly database?: string
		readonly key?: string
		readonly ledgers?: readonly string[]
	}): { readonly snapshot: SealSnapshot; readonly digest: string } | undefined {
		if (input.database === undefined) return undefined
		const guard = createSealGuard({
			database: input.database,
			...pickDefined({ key: input.key }),
		})
		try {
			guard.ledgers(input.ledgers)
			const snapshot = guard.snapshot()
			if (input.zone === 'sovereign') {
				guard.guard(input.sovereignDirectory)
			}
			return { snapshot, digest: snapshot.digest }
		} finally {
			guard.close()
		}
	}

	#verifyAuditReleaseManifest(input: {
		readonly zone: FoundryZone
		readonly release: string
		readonly sovereignDirectory: string
		readonly sealDigest?: string
	}): { readonly manifest?: LakeReleaseManifest; readonly verified: boolean } {
		if (input.zone !== 'sovereign') {
			return { verified: false }
		}
		const manifest = readReleaseManifestFile(input.sovereignDirectory)
		if (manifest.release !== input.release) {
			throw new FoundryError(
				`Manifest release "${manifest.release}" does not match "${input.release}".`,
				{ code: 'PUBLISH' },
			)
		}
		if (manifest.zone !== 'sovereign' || !manifest.eligible) {
			throw new FoundryError(`Refusing non-sovereign release "${input.release}".`, {
				code: 'SEAL',
			})
		}
		verifyReleaseManifestChecksums(input.sovereignDirectory, manifest)
		verifyReleaseSumsLedger(input.sovereignDirectory, manifest)
		if (input.sealDigest !== undefined && manifest.seal !== input.sealDigest) {
			throw new FoundryError(
				`Manifest seal digest mismatch: expected ${input.sealDigest}, found ${manifest.seal}.`,
				{ code: 'SEAL' },
			)
		}
		return { manifest, verified: true }
	}

	#auditRelease(input: {
		readonly root: string
		readonly release: string
		readonly zone: FoundryZone
		readonly database?: string
		readonly key?: string
		readonly ledgers?: readonly string[]
	}): FoundryAuditResult {
		const paths = resolveZonePaths(input.root, input.release)
		const sealChecked = this.#verifyAuditSealGuard({
			zone: input.zone,
			sovereignDirectory: paths.sovereign.directory,
			...pickDefined({
				database: input.database,
				key: input.key,
				ledgers: input.ledgers,
			}),
		})
		const manifestChecked = this.#verifyAuditReleaseManifest({
			zone: input.zone,
			release: input.release,
			sovereignDirectory: paths.sovereign.directory,
			...pickDefined({ sealDigest: sealChecked?.digest }),
		})

		const catalogPath =
			manifestChecked.manifest !== undefined
				? resolveContainedReleasePath(
						paths.sovereign.directory,
						manifestChecked.manifest.catalog.path,
					)
				: input.zone === 'adapter'
					? paths.adapter.catalog
					: paths.stress.catalog
		const resolvedRoot = resolve(input.root)
		assertNoSymlinkPath(resolvedRoot)
		assertNoSymlinkPath(catalogPath, resolvedRoot)
		const catalog = createCatalogStore({ zone: input.zone, path: catalogPath, readonly: true })
		try {
			catalog.open()
			const stats = catalog.stats()
			if (input.zone === 'sovereign') {
				if (stats.revoked !== 0) {
					throw new FoundryError(
						`Refusing sovereign release catalog containing ${String(stats.revoked)} revoked records.`,
						{ code: 'SEAL' },
					)
				}
				const rawDB = createSQLiteDatabase({ path: catalogPath, readonly: true })
				try {
					rawDB.connect()
					const integrityRow = rawDB
						.prepare(
							'SELECT (SELECT COUNT(*) FROM quarantine_events) AS quarantine_cnt, (SELECT COUNT(*) FROM tombstones) AS tombstone_cnt, (SELECT COUNT(*) FROM sources) AS source_cnt, (SELECT COUNT(*) FROM sources WHERE verified != 1) AS invalid_source_cnt',
						)
						.get()
					const quarantineCount = readSQLiteNumber(integrityRow, 'quarantine_cnt')
					const tombstoneCount = readSQLiteNumber(integrityRow, 'tombstone_cnt')
					const sourceCount = readSQLiteNumber(integrityRow, 'source_cnt')
					const invalidSourceCount = readSQLiteNumber(integrityRow, 'invalid_source_cnt')
					if (
						quarantineCount !== 0 ||
						tombstoneCount !== 0 ||
						sourceCount === 0 ||
						invalidSourceCount !== 0
					) {
						throw new FoundryError(
							`Refusing sovereign release catalog failing quarantine (${String(quarantineCount)}), tombstone (${String(tombstoneCount)}), or source verification checks.`,
							{ code: 'SEAL' },
						)
					}
				} finally {
					attempt(() => rawDB.close())
				}
			}
			if (stats.zone !== input.zone) {
				throw new FoundryError(`Catalog zone "${stats.zone}" does not match "${input.zone}".`, {
					code: 'CATALOG',
				})
			}
			if (
				manifestChecked.manifest !== undefined &&
				(stats.rows !== manifestChecked.manifest.totals.rows ||
					stats.tokens !== manifestChecked.manifest.totals.tokens)
			) {
				throw new FoundryError(
					`Catalog totals (${String(stats.rows)} rows / ${String(stats.tokens)} tokens) mismatch manifest.`,
					{ code: 'CATALOG' },
				)
			}
			if (sealChecked !== undefined && stats.seal !== sealChecked.digest) {
				throw new FoundryError(
					`Catalog seal digest mismatch: expected ${sealChecked.digest}, found ${stats.seal}.`,
					{ code: 'SEAL' },
				)
			}
			return Object.freeze({
				release: input.release,
				zone: input.zone,
				rows: stats.rows,
				tokens: stats.tokens,
				verified: Object.freeze({
					manifest: manifestChecked.verified,
					seal: sealChecked !== undefined,
				}),
				...pickDefined({
					snapshot: sealChecked?.snapshot,
					manifest: manifestChecked.manifest,
				}),
			})
		} finally {
			catalog.close()
		}
	}
}
