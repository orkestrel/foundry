import type { OptionFault } from '@orkestrel/contract'
import type {
	FoundryErrorCode,
	FoundryHygieneProfile,
	FoundryOrigin,
	FoundryTier,
	FoundryVerifierClass,
	FoundryZone,
	LakeDensityClass,
	LakeModality,
	LakeSignalMode,
	LakeTokenBucket,
} from '@src/core'
import type { CatalogQuery, LakeDedupMode, LakeRawInput } from '@src/server'
import type { FoundryCLIVerb } from './types.js'
import {
	attempt,
	isNonEmptyString,
	isRecord,
	isSafeInteger,
	isString,
	pickDefined,
	settle,
} from '@orkestrel/contract'
import { parseArgs } from 'node:util'
import { lstatSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import {
	FoundryError,
	isFoundryDateString,
	isFoundryDigestString,
	isFoundryError,
	isFoundryHygieneProfile,
	isFoundryOrigin,
	isFoundryTier,
	isFoundryVerifierClass,
	isFoundryZone,
	isLakeDensityClass,
	isLakeModality,
	isLakeSignalMode,
	isLakeSourceFormat,
	isLakeStructure,
	isLakeTokenBucket,
	parseFoundryValue,
} from '@src/core'
import {
	isGDriveProject,
	isLakeDedupMode,
	isLakeLicenceProof,
	isSafeReleaseName,
	parseLakeLicenceProof,
} from '@src/server'
import {
	FOUNDRY_COMMAND_OPTIONS,
	FOUNDRY_EXECUTABLE_NAME,
	FOUNDRY_EXIT_REFUSAL,
	FOUNDRY_EXIT_USAGE,
	FOUNDRY_USAGE_LINES,
	FOUNDRY_VERB_OPTIONS,
} from './constants.js'
import { isUsageError, UsageError } from './errors.js'
import { parseLakeRawInputRecord } from './parsers.js'
import { isFoundryCLIVerb } from './validators.js'

/** Writes one line to standard output. */
export function writeOutput(line: string): void {
	process.stdout.write(`${line}\n`)
}

/** Writes one line to standard error. */
export function writeDiagnostic(line: string): void {
	process.stderr.write(`${line}\n`)
}

/** Returns the static CLI usage lines for `--help`. */
export function renderFoundryUsage(): readonly string[] {
	return FOUNDRY_USAGE_LINES
}

/** Formats a command result payload as JSON or concise human-readable lines. */
export function formatCLIOutput(payload: unknown, json: boolean): readonly string[] {
	if (json) {
		return Object.freeze([JSON.stringify(payload, null, 2)])
	}
	if (!isRecord(payload)) {
		return Object.freeze([String(payload)])
	}
	return Object.freeze(
		Object.entries(payload).flatMap(([key, value]) => {
			if (value === undefined) return []
			const rendered =
				typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
					? String(value)
					: JSON.stringify(value)
			return [`${key}: ${rendered}`]
		}),
	)
}

/** Extracts a concise diagnostic message from any thrown error value. */
export function formatCLIError(error: unknown): string {
	return error instanceof Error ? error.message : String(error)
}

/** Maps a thrown usage or domain error to its canonical process exit code. */
export function errorToExitCode(error: unknown): number {
	return isUsageError(error) ? FOUNDRY_EXIT_USAGE : FOUNDRY_EXIT_REFUSAL
}

/** Converts an `@orkestrel/contract` option fault into a structured `FoundryError`. */
export function refuseBinOptionFault(fault: OptionFault): FoundryError {
	const pathLabel = Array.isArray(fault.path) ? fault.path.join('.') : fault.path
	const target = pathLabel.length > 0 ? pathLabel : (fault.key ?? 'options')
	return new FoundryError(`Invalid option "${target}": ${fault.reason}.`, {
		code: 'ARGUMENT',
		context: { reason: fault.reason, key: fault.key, path: fault.path },
	})
}

/** Collects sorted sealed file paths, expanding directories and symlinks safely without cycles. */
export function collectSealedInputFiles(
	targets: readonly string[],
	visitedDirs: ReadonlySet<string> = new Set(),
): readonly string[] {
	const files = targets.flatMap((target): readonly string[] => {
		if (!isString(target) || target.trim().length === 0 || /\p{Cc}/u.test(target)) {
			throw new FoundryError(`Invalid sealed input path "${String(target)}".`, {
				code: 'SEAL',
			})
		}
		const resolved = resolve(target)
		const rootStatOutcome = attempt(() => statSync(resolved))
		if (!rootStatOutcome.success) {
			const rootLstat = attempt(() => lstatSync(resolved))
			if (rootLstat.success && rootLstat.value.isSymbolicLink()) {
				throw new FoundryError(`Refused broken sealed input symlink "${target}".`, {
					code: 'SEAL',
					context: { path: target },
				})
			}
			return [resolved]
		}
		if (rootStatOutcome.value.isDirectory()) {
			const realDir = realpathSync(resolved)
			if (visitedDirs.has(realDir)) return []
			const nextVisited = new Set<string>([...visitedDirs, realDir])
			const entries = readdirSync(realDir, { withFileTypes: true }).sort((a, b) =>
				a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
			)
			return entries.flatMap((entry): readonly string[] => {
				const child = join(realDir, entry.name)
				if (entry.isSymbolicLink()) {
					const linkStat = attempt(() => statSync(child))
					if (!linkStat.success) {
						throw new FoundryError(`Refused broken sealed input symlink "${child}".`, {
							code: 'SEAL',
							context: { path: child },
						})
					}
					if (linkStat.value.isDirectory()) {
						return collectSealedInputFiles([child], nextVisited)
					}
					return linkStat.value.isFile() ? [child] : []
				}
				if (entry.isDirectory()) {
					return collectSealedInputFiles([child], nextVisited)
				}
				return entry.isFile() ? [child] : []
			})
		}
		return [resolved]
	})
	return Object.freeze([...new Set(files)])
}

/** Requires a non-empty trimmed string flag value without control characters or throws a `UsageError`. */
export function requireStringFlag(value: unknown, flag: string): string {
	if (!isString(value) || value.trim().length === 0 || /\p{Cc}/u.test(value)) {
		throw new UsageError(`Missing or invalid required flag --${flag}.`)
	}
	return value.trim()
}

/** Validates an optional non-empty string flag value without control characters or throws a `UsageError`. */
export function validateOptionalStringFlag(value: unknown, flag: string): string | undefined {
	if (value === undefined) return undefined
	if (!isString(value) || value.trim().length === 0 || /\p{Cc}/u.test(value)) {
		throw new UsageError(`Invalid value for --${flag}; expected a non-empty string.`)
	}
	return value.trim()
}

/** Validates a repeatable string flag, flattening comma-separated items across occurrences. */
export function validateRepeatedStringFlag(
	value: unknown,
	flag: string,
	required = false,
): readonly string[] {
	if (value === undefined) {
		if (required) {
			throw new UsageError(`Missing required flag --${flag}.`)
		}
		return Object.freeze([])
	}
	const rawItems = Array.isArray(value) ? value : [value]
	const out = rawItems.flatMap((raw) => {
		if (!isString(raw) || /\p{Cc}/u.test(raw)) {
			throw new UsageError(`Invalid value for --${flag}; expected clean string entries.`)
		}
		return raw.split(',').map((part) => {
			const trimmed = part.trim()
			if (trimmed.length === 0 || /\p{Cc}/u.test(trimmed)) {
				throw new UsageError(`Invalid empty entry in --${flag}.`)
			}
			return trimmed
		})
	})
	if (required && out.length === 0) {
		throw new UsageError(`Missing required flag --${flag}.`)
	}
	return Object.freeze(out)
}

/** Validates an optional boolean CLI flag or throws a `UsageError`. */
export function validateBooleanFlag(value: unknown, flag: string): boolean | undefined {
	if (value === undefined) return undefined
	if (typeof value !== 'boolean') {
		throw new UsageError(`Invalid boolean flag --${flag}.`)
	}
	return value
}

/** Requires a safe integer CLI flag within optional inclusive bounds or throws a `UsageError`. */
export function requireIntegerFlag(
	value: unknown,
	flag: string,
	bounds?: { readonly min?: number; readonly max?: number },
): number {
	if (value === undefined) {
		throw new UsageError(`Missing required integer flag --${flag}.`)
	}
	if (!isString(value) || !/^-?\d+$/u.test(value.trim())) {
		throw new UsageError(`Invalid integer flag --${flag}=${String(value)}.`)
	}
	const parsed = Number(value.trim())
	if (!isSafeInteger(parsed)) {
		throw new UsageError(`Integer flag --${flag}=${value} exceeds safe integer bounds.`)
	}
	if (bounds?.min !== undefined && parsed < bounds.min) {
		throw new UsageError(`Flag --${flag} must be at least ${String(bounds.min)}.`)
	}
	if (bounds?.max !== undefined && parsed > bounds.max) {
		throw new UsageError(`Flag --${flag} must be at most ${String(bounds.max)}.`)
	}
	return parsed
}

/** Validates an optional safe integer CLI flag within inclusive bounds or throws a `UsageError`. */
export function validateOptionalIntegerFlag(
	value: unknown,
	flag: string,
	bounds?: { readonly min?: number; readonly max?: number },
): number | undefined {
	if (value === undefined) return undefined
	return requireIntegerFlag(value, flag, bounds)
}

/** Validates a required safe release identifier flag without path traversal tokens. */
export function validateReleaseFlag(value: unknown, flag: string): string {
	const raw = requireStringFlag(value, flag)
	if (!isSafeReleaseName(raw)) {
		throw new UsageError(
			`Invalid release identifier "${raw}" for --${flag}; expected 1-54 [a-zA-Z0-9._-] characters starting with alphanumeric.`,
		)
	}
	return raw
}

/** Validates an optional `--zone` flag against the declared physical lake trust zones. */
export function validateZoneFlag(value: unknown): FoundryZone {
	if (value === undefined) return 'sovereign'
	const raw = requireStringFlag(value, 'zone')
	if (!isFoundryZone(raw)) {
		throw new UsageError(
			`Unsupported zone "${raw}" for --zone; expected sovereign, adapter, or stress.`,
		)
	}
	return raw
}

/** Validates an optional `--modality` export filter against `LAKE_MODALITIES`. */
export function validateModalityFlag(value: unknown): LakeModality | undefined {
	if (value === undefined) return undefined
	const raw = requireStringFlag(value, 'modality')
	if (!isLakeModality(raw)) {
		throw new UsageError(`Unsupported modality "${raw}" for --modality.`)
	}
	return raw
}

/** Validates an optional `--bucket` export filter against `FOUNDRY_TOKEN_BUCKETS`. */
export function validateBucketFlag(value: unknown): LakeTokenBucket | undefined {
	if (value === undefined) return undefined
	const raw = requireStringFlag(value, 'bucket')
	if (!isLakeTokenBucket(raw)) {
		throw new UsageError(`Unsupported token bucket "${raw}" for --bucket.`)
	}
	return raw
}

/** Validates an optional `--profile` hygiene profile flag against `FOUNDRY_HYGIENE_PROFILES`. */
export function validateProfileFlag(value: unknown): FoundryHygieneProfile | undefined {
	if (value === undefined) return undefined
	const raw = requireStringFlag(value, 'profile')
	if (!isFoundryHygieneProfile(raw)) {
		throw new UsageError(
			`Unsupported profile "${raw}" for --profile; expected default, code, or tabular.`,
		)
	}
	return raw
}

/** Validates an optional `--density` export filter against `FOUNDRY_DENSITY_CLASSES`. */
export function validateDensityFlag(value: unknown): LakeDensityClass | undefined {
	if (value === undefined) return undefined
	const raw = requireStringFlag(value, 'density')
	if (!isLakeDensityClass(raw)) {
		throw new UsageError(`Unsupported density class "${raw}" for --density.`)
	}
	return raw
}

/** Validates an optional `--origin` export filter against `FOUNDRY_ORIGINS`. */
export function validateOriginFlag(value: unknown): FoundryOrigin | undefined {
	if (value === undefined) return undefined
	const raw = requireStringFlag(value, 'origin')
	if (!isFoundryOrigin(raw)) {
		throw new UsageError(
			`Unsupported origin "${raw}" for --origin; expected symbolic, human, or model.`,
		)
	}
	return raw
}

/** Validates an optional `--verifier` export filter against `FOUNDRY_VERIFIER_CLASSES`. */
export function validateVerifierFlag(value: unknown): FoundryVerifierClass | undefined {
	if (value === undefined) return undefined
	const raw = requireStringFlag(value, 'verifier')
	if (!isFoundryVerifierClass(raw)) {
		throw new UsageError(
			`Unsupported verifier "${raw}" for --verifier; expected none, compiler, executor, validator, or replay.`,
		)
	}
	return raw
}

/** Validates an optional `--tier` export filter against `FOUNDRY_TIERS`. */
export function validateTierFlag(value: unknown): FoundryTier | undefined {
	if (value === undefined) return undefined
	const raw = requireStringFlag(value, 'tier')
	if (!isFoundryTier(raw)) {
		throw new UsageError(
			`Unsupported tier "${raw}" for --tier; expected verified, audited, or synthetic.`,
		)
	}
	return raw
}

/** Validates an optional `--signals` extraction mode against `FOUNDRY_SIGNAL_MODES`. */
export function validateSignalsFlag(value: unknown): LakeSignalMode | undefined {
	if (value === undefined) return undefined
	const raw = requireStringFlag(value, 'signals')
	if (!isLakeSignalMode(raw)) {
		throw new UsageError(`Unsupported signal mode "${raw}" for --signals; expected full or fast.`)
	}
	return raw
}

/** Validates an optional `--dedup` index backend against `FOUNDRY_DEDUP_MODES`. */
export function validateDedupFlag(value: unknown): LakeDedupMode | undefined {
	if (value === undefined) return undefined
	const raw = requireStringFlag(value, 'dedup')
	if (!isLakeDedupMode(raw)) {
		throw new UsageError(
			`Unsupported dedup mode "${raw}" for --dedup; expected auto, memory, or sqlite.`,
		)
	}
	return raw
}

/** Validates parsed `seal` options into a frozen execution payload. */
export function validateSealVerbArgs(
	values: Readonly<Record<string, unknown>>,
	json: boolean,
): {
	readonly help: false
	readonly json: boolean
	readonly verb: 'seal'
	readonly database: string
	readonly key?: string
	readonly sealed: readonly string[]
	readonly ledger: readonly string[]
	readonly tickers: readonly string[]
} {
	return Object.freeze({
		help: false,
		json,
		verb: 'seal',
		database: requireStringFlag(values.database, 'database'),
		...pickDefined({ key: validateOptionalStringFlag(values.key, 'key') }),
		sealed: validateRepeatedStringFlag(values.sealed, 'sealed', true),
		ledger: validateRepeatedStringFlag(values.ledger, 'ledger'),
		tickers: validateRepeatedStringFlag(values.tickers, 'tickers'),
	})
}

/** Validates parsed `ingest` options into a frozen execution payload. */
export function validateIngestVerbArgs(
	values: Readonly<Record<string, unknown>>,
	json: boolean,
): {
	readonly help: false
	readonly json: boolean
	readonly verb: 'ingest'
	readonly root: string
	readonly release: string
	readonly inputs: readonly string[]
	readonly database: string
	readonly key?: string
	readonly ledger: readonly string[]
	readonly compress?: boolean
	readonly workers?: number
	readonly signals?: LakeSignalMode
	readonly dedup?: LakeDedupMode
} {
	return Object.freeze({
		help: false,
		json,
		verb: 'ingest',
		root: requireStringFlag(values.root, 'root'),
		release: validateReleaseFlag(values.release, 'release'),
		inputs: validateRepeatedStringFlag(values.inputs, 'inputs', true),
		database: requireStringFlag(values.database, 'database'),
		...pickDefined({
			key: validateOptionalStringFlag(values.key, 'key'),
			compress: validateBooleanFlag(values.compress, 'compress'),
			workers: validateOptionalIntegerFlag(values.workers, 'workers', { min: 1, max: 64 }),
			signals: validateSignalsFlag(values.signals),
			dedup: validateDedupFlag(values.dedup),
		}),
		ledger: validateRepeatedStringFlag(values.ledger, 'ledger'),
	})
}

/** Validates parsed `reclean` options into a frozen execution payload. */
export function validateRecleanVerbArgs(
	values: Readonly<Record<string, unknown>>,
	json: boolean,
): {
	readonly help: false
	readonly json: boolean
	readonly verb: 'reclean'
	readonly root: string
	readonly source: string
	readonly release: string
	readonly database: string
	readonly key?: string
	readonly ledger: readonly string[]
	readonly compress?: boolean
	readonly reuse?: boolean
	readonly workers?: number
	readonly signals?: LakeSignalMode
	readonly dedup?: LakeDedupMode
} {
	const source = validateReleaseFlag(values.source, 'source')
	const release = validateReleaseFlag(values.release, 'release')
	if (source === release) {
		throw new UsageError('Target --release must differ from --source.')
	}
	return Object.freeze({
		help: false,
		json,
		verb: 'reclean',
		root: requireStringFlag(values.root, 'root'),
		source,
		release,
		database: requireStringFlag(values.database, 'database'),
		...pickDefined({
			key: validateOptionalStringFlag(values.key, 'key'),
			compress: validateBooleanFlag(values.compress, 'compress'),
			reuse: validateBooleanFlag(values.reuse, 'reuse'),
			workers: validateOptionalIntegerFlag(values.workers, 'workers', { min: 1, max: 64 }),
			signals: validateSignalsFlag(values.signals),
			dedup: validateDedupFlag(values.dedup),
		}),
		ledger: validateRepeatedStringFlag(values.ledger, 'ledger'),
	})
}

/** Validates parsed `audit` options into a frozen execution payload for release or feed verification. */
export function validateAuditVerbArgs(
	values: Readonly<Record<string, unknown>>,
	json: boolean,
):
	| {
			readonly help: false
			readonly json: boolean
			readonly verb: 'audit'
			readonly feed: string
			readonly database: string
			readonly key?: string
			readonly ledger: readonly string[]
			readonly out?: string
			readonly limit?: number
			readonly profile?: FoundryHygieneProfile
			readonly strip?: boolean
	  }
	| {
			readonly help: false
			readonly json: boolean
			readonly verb: 'audit'
			readonly root: string
			readonly release: string
			readonly zone: FoundryZone
			readonly database?: string
			readonly key?: string
			readonly ledger: readonly string[]
	  } {
	const feed = validateOptionalStringFlag(values.feed, 'feed')
	if (feed !== undefined) {
		if (values.root !== undefined || values.release !== undefined || values.zone !== undefined) {
			throw new UsageError(
				'Subcommand "audit --feed" cannot be combined with --root, --release, or --zone.',
			)
		}
		return Object.freeze({
			help: false,
			json,
			verb: 'audit',
			feed,
			database: requireStringFlag(values.database, 'database'),
			...pickDefined({
				key: validateOptionalStringFlag(values.key, 'key'),
				out: validateOptionalStringFlag(values.out, 'out'),
				limit: validateOptionalIntegerFlag(values.limit, 'limit', { min: 1 }),
				profile: validateProfileFlag(values.profile),
				strip: validateBooleanFlag(values.strip, 'strip'),
			}),
			ledger: validateRepeatedStringFlag(values.ledger, 'ledger'),
		})
	}
	if (
		values.out !== undefined ||
		values.limit !== undefined ||
		values.profile !== undefined ||
		values.strip !== undefined
	) {
		throw new UsageError('Options --out, --limit, --profile, and --strip require --feed.')
	}
	const database = validateOptionalStringFlag(values.database, 'database')
	const key = validateOptionalStringFlag(values.key, 'key')
	const ledger = validateRepeatedStringFlag(values.ledger, 'ledger')
	if (database === undefined && (key !== undefined || ledger.length > 0)) {
		throw new UsageError('Subcommand "audit" requires --database when --key or --ledger is passed.')
	}
	return Object.freeze({
		help: false,
		json,
		verb: 'audit',
		root: requireStringFlag(values.root, 'root'),
		release: validateReleaseFlag(values.release, 'release'),
		zone: validateZoneFlag(values.zone),
		...pickDefined({ database, key }),
		ledger,
	})
}

/** Validates parsed `export` options into a frozen execution payload. */
export function validateExportVerbArgs(
	values: Readonly<Record<string, unknown>>,
	json: boolean,
): {
	readonly help: false
	readonly json: boolean
	readonly verb: 'export'
	readonly root: string
	readonly release: string
	readonly out: string
	readonly database: string
	readonly key?: string
	readonly ledger: readonly string[]
	readonly budget: number
	readonly seed?: number
	readonly context?: number
	readonly query: CatalogQuery
} {
	const query: CatalogQuery = Object.freeze(
		pickDefined({
			domain: validateOptionalStringFlag(values.domain, 'domain'),
			category: validateOptionalStringFlag(values.category, 'category'),
			language: validateOptionalStringFlag(values.language, 'language'),
			modality: validateModalityFlag(values.modality),
			licence: validateOptionalStringFlag(values.licence, 'licence'),
			bucket: validateBucketFlag(values.bucket),
			density: validateDensityFlag(values.density),
			origin: validateOriginFlag(values.origin),
			verifier: validateVerifierFlag(values.verifier),
			generator: validateOptionalStringFlag(values.generator, 'generator'),
			tier: validateTierFlag(values.tier),
		}),
	)
	return Object.freeze({
		help: false,
		json,
		verb: 'export',
		root: requireStringFlag(values.root, 'root'),
		release: validateReleaseFlag(values.release, 'release'),
		out: requireStringFlag(values.out, 'out'),
		database: requireStringFlag(values.database, 'database'),
		...pickDefined({
			key: validateOptionalStringFlag(values.key, 'key'),
			seed: validateOptionalIntegerFlag(values.seed, 'seed', { min: 0 }),
			context: validateOptionalIntegerFlag(values.context, 'context', { min: 64 }),
		}),
		ledger: validateRepeatedStringFlag(values.ledger, 'ledger'),
		budget: requireIntegerFlag(values.budget, 'budget', { min: 1 }),
		query,
	})
}

/** Validates parsed `publish` options into a frozen execution payload. */
export function validatePublishVerbArgs(
	values: Readonly<Record<string, unknown>>,
	json: boolean,
): {
	readonly help: false
	readonly json: boolean
	readonly verb: 'publish'
	readonly root: string
	readonly release: string
	readonly database: string
	readonly key?: string
	readonly ledger: readonly string[]
	readonly prefix?: string
	readonly project?: string
	readonly timeout?: number
	readonly workers?: number
	readonly dry?: boolean
	readonly resume?: boolean
} {
	const project = validateOptionalStringFlag(values.project, 'project')
	if (project !== undefined && !isGDriveProject(project)) {
		throw new UsageError(
			`Invalid GCP quota project identifier "${project}" for --project; expected 6-30 lowercase letters, digits, or hyphens.`,
		)
	}
	return Object.freeze({
		help: false,
		json,
		verb: 'publish',
		root: requireStringFlag(values.root, 'root'),
		release: validateReleaseFlag(values.release, 'release'),
		database: requireStringFlag(values.database, 'database'),
		...pickDefined({
			key: validateOptionalStringFlag(values.key, 'key'),
			prefix: validateOptionalStringFlag(values.prefix, 'prefix'),
			project,
			timeout: validateOptionalIntegerFlag(values.timeout, 'timeout', { min: 1, max: 3_600_000 }),
			workers: validateOptionalIntegerFlag(values.workers, 'workers', { min: 1, max: 64 }),
			dry: validateBooleanFlag(values.dry, 'dry'),
			resume: validateBooleanFlag(values.resume, 'resume'),
		}),
		ledger: validateRepeatedStringFlag(values.ledger, 'ledger'),
	})
}

/** Validates parsed `verify` options into a frozen execution payload. */
export function validateVerifyVerbArgs(
	values: Readonly<Record<string, unknown>>,
	json: boolean,
): {
	readonly help: false
	readonly json: boolean
	readonly verb: 'verify'
	readonly root?: string
	readonly verbose?: boolean
} {
	return Object.freeze({
		help: false,
		json,
		verb: 'verify',
		...pickDefined({
			root: validateOptionalStringFlag(values.root, 'root'),
			verbose: validateBooleanFlag(values.verbose, 'verbose'),
		}),
	})
}

/** Validates CLI arguments against `FOUNDRY_CLI_VERBS` and `FOUNDRY_VERB_OPTIONS`. */
export function validateFoundryCLIArgs(
	argv: readonly string[],
):
	| { readonly help: true; readonly json: boolean; readonly verb?: FoundryCLIVerb }
	| ReturnType<typeof validateSealVerbArgs>
	| ReturnType<typeof validateIngestVerbArgs>
	| ReturnType<typeof validateRecleanVerbArgs>
	| ReturnType<typeof validateAuditVerbArgs>
	| ReturnType<typeof validateExportVerbArgs>
	| ReturnType<typeof validatePublishVerbArgs>
	| ReturnType<typeof validateVerifyVerbArgs> {
	const parsed = attempt(() =>
		parseArgs({
			args: [...argv],
			options: FOUNDRY_COMMAND_OPTIONS,
			strict: true,
			allowPositionals: true,
			allowNegative: true,
		}),
	)
	if (!parsed.success) {
		const message = parsed.error instanceof Error ? parsed.error.message : 'Invalid CLI arguments.'
		throw new UsageError(message)
	}

	const { values, positionals } = parsed.value
	const json = validateBooleanFlag(values.json, 'json') ?? false
	const help = validateBooleanFlag(values.help, 'help') ?? false

	if (positionals.length === 0) {
		if (help) {
			return Object.freeze({ help: true, json })
		}
		throw new UsageError(
			`No subcommand provided. Run "${FOUNDRY_EXECUTABLE_NAME} --help" for usage.`,
		)
	}

	if (positionals.length > 1) {
		throw new UsageError(`Unexpected positional argument "${String(positionals[1])}".`)
	}

	const candidateVerb = positionals[0]
	if (!isFoundryCLIVerb(candidateVerb)) {
		throw new UsageError(
			`Unknown subcommand "${String(candidateVerb)}". Run "${FOUNDRY_EXECUTABLE_NAME} --help" for usage.`,
		)
	}

	const allowed = FOUNDRY_VERB_OPTIONS[candidateVerb]
	const forbidden = Object.keys(values).filter(
		(key) => values[key] !== undefined && !allowed.includes(key),
	)
	if (forbidden.length > 0) {
		const names = forbidden.map((key) => `--${key}`).join(', ')
		throw new UsageError(`Subcommand "${candidateVerb}" does not accept ${names}.`)
	}

	if (help) {
		return Object.freeze({ help: true, json, verb: candidateVerb })
	}

	switch (candidateVerb) {
		case 'seal':
			return validateSealVerbArgs(values, json)
		case 'ingest':
			return validateIngestVerbArgs(values, json)
		case 'reclean':
			return validateRecleanVerbArgs(values, json)
		case 'audit':
			return validateAuditVerbArgs(values, json)
		case 'export':
			return validateExportVerbArgs(values, json)
		case 'publish':
			return validatePublishVerbArgs(values, json)
		case 'verify':
			return validateVerifyVerbArgs(values, json)
	}
}

/** Validates a decoded NDJSON value at `sourceLabel:lineNumber`, throwing a contextual `ARGUMENT` error on fault. */
export function requireLakeRawInputRecord(
	value: unknown,
	sourceLabel: string,
	lineNumber: number,
): LakeRawInput {
	const parsed = parseLakeRawInputRecord(value)
	if (parsed !== undefined) return parsed
	if (!isRecord(value)) {
		throw new FoundryError(`Expected JSON object at ${sourceLabel}:${String(lineNumber)}.`, {
			code: 'ARGUMENT',
		})
	}
	const key = value['key']
	const sourceRaw = value['source']
	const licenceRaw = value['licence']
	const payload = value['payload']
	if (
		!isNonEmptyString(key) ||
		!isRecord(sourceRaw) ||
		!isNonEmptyString(sourceRaw['name']) ||
		!isNonEmptyString(sourceRaw['locator']) ||
		!isRecord(licenceRaw) ||
		!isNonEmptyString(licenceRaw['identifier']) ||
		!isNonEmptyString(licenceRaw['evidence']) ||
		(!isString(payload) && !(payload instanceof Uint8Array))
	) {
		throw new FoundryError(
			`Malformed LakeRawInput fields at ${sourceLabel}:${String(lineNumber)}.`,
			{ code: 'ARGUMENT', context: { source: sourceLabel, line: lineNumber } },
		)
	}
	const formatRaw = value['format']
	if (formatRaw !== undefined && !isLakeSourceFormat(formatRaw)) {
		throw new FoundryError(
			`Unsupported format "${String(formatRaw)}" at ${sourceLabel}:${String(lineNumber)}.`,
			{ code: 'ARGUMENT' },
		)
	}
	const encodingRaw = value['encoding']
	if (encodingRaw !== undefined && encodingRaw !== 'utf8' && encodingRaw !== 'windows-1252') {
		throw new FoundryError(
			`Unsupported encoding "${String(encodingRaw)}" at ${sourceLabel}:${String(lineNumber)}.`,
			{ code: 'ARGUMENT' },
		)
	}
	const structureRaw = value['structure']
	if (structureRaw !== undefined && !isLakeStructure(structureRaw)) {
		throw new FoundryError(
			`Unsupported structure "${String(structureRaw)}" at ${sourceLabel}:${String(lineNumber)}.`,
			{ code: 'ARGUMENT' },
		)
	}
	const originRaw = value['origin']
	if (originRaw !== undefined && !isFoundryOrigin(originRaw)) {
		throw new FoundryError(
			`Unsupported origin "${String(originRaw)}" at ${sourceLabel}:${String(lineNumber)}.`,
			{ code: 'ARGUMENT' },
		)
	}
	const verifierRaw = value['verifier']
	if (verifierRaw !== undefined && !isFoundryVerifierClass(verifierRaw)) {
		throw new FoundryError(
			`Unsupported verifier "${String(verifierRaw)}" at ${sourceLabel}:${String(lineNumber)}.`,
			{ code: 'ARGUMENT' },
		)
	}
	const canonicalRaw = value['canonical']
	if (canonicalRaw !== undefined && typeof canonicalRaw !== 'boolean') {
		throw new FoundryError(`Invalid canonical flag at ${sourceLabel}:${String(lineNumber)}.`, {
			code: 'ARGUMENT',
		})
	}
	if (licenceRaw['verified'] !== undefined && typeof licenceRaw['verified'] !== 'boolean') {
		throw new FoundryError(
			`Invalid licence.verified flag at ${sourceLabel}:${String(lineNumber)}.`,
			{ code: 'ARGUMENT' },
		)
	}
	const domainRaw = value['domain']
	if (domainRaw !== undefined && (!isString(domainRaw) || domainRaw.trim().length === 0)) {
		throw new FoundryError(`Invalid empty domain at ${sourceLabel}:${String(lineNumber)}.`, {
			code: 'ARGUMENT',
		})
	}
	const languageRaw = value['language']
	if (languageRaw !== undefined && (!isString(languageRaw) || languageRaw.trim().length === 0)) {
		throw new FoundryError(`Invalid empty language at ${sourceLabel}:${String(lineNumber)}.`, {
			code: 'ARGUMENT',
		})
	}
	if (sourceRaw['publisher'] !== undefined && !isString(sourceRaw['publisher'])) {
		throw new FoundryError(`Invalid source.publisher at ${sourceLabel}:${String(lineNumber)}.`, {
			code: 'ARGUMENT',
		})
	}
	const dateRaw = sourceRaw['date']
	if (dateRaw !== undefined && (!isString(dateRaw) || !isFoundryDateString(dateRaw))) {
		throw new FoundryError(`Invalid source.date at ${sourceLabel}:${String(lineNumber)}.`, {
			code: 'ARGUMENT',
		})
	}
	if (licenceRaw['attribution'] !== undefined && !isString(licenceRaw['attribution'])) {
		throw new FoundryError(`Invalid licence.attribution at ${sourceLabel}:${String(lineNumber)}.`, {
			code: 'ARGUMENT',
		})
	}
	if (licenceRaw['compilation'] !== undefined && !isString(licenceRaw['compilation'])) {
		throw new FoundryError(`Invalid licence.compilation at ${sourceLabel}:${String(lineNumber)}.`, {
			code: 'ARGUMENT',
		})
	}
	if (value['subdomain'] !== undefined && !isString(value['subdomain'])) {
		throw new FoundryError(`Invalid subdomain at ${sourceLabel}:${String(lineNumber)}.`, {
			code: 'ARGUMENT',
		})
	}
	if (value['generator'] !== undefined && !isString(value['generator'])) {
		throw new FoundryError(`Invalid generator at ${sourceLabel}:${String(lineNumber)}.`, {
			code: 'ARGUMENT',
		})
	}
	if (value['parent'] !== undefined && !isFoundryDigestString(value['parent'])) {
		throw new FoundryError(`Invalid parent digest at ${sourceLabel}:${String(lineNumber)}.`, {
			code: 'ARGUMENT',
		})
	}
	const chunkRaw = value['chunk']
	if (chunkRaw !== undefined) {
		const chunkIndex = isRecord(chunkRaw) ? chunkRaw['index'] : undefined
		const chunkCount = isRecord(chunkRaw) ? chunkRaw['count'] : undefined
		if (
			!isRecord(chunkRaw) ||
			!isSafeInteger(chunkIndex) ||
			!isSafeInteger(chunkCount) ||
			chunkIndex < 0 ||
			chunkCount < 1 ||
			chunkIndex >= chunkCount
		) {
			throw new FoundryError(`Invalid chunk descriptor at ${sourceLabel}:${String(lineNumber)}.`, {
				code: 'ARGUMENT',
			})
		}
	}
	const proofRaw = licenceRaw['proof']
	if (
		proofRaw !== undefined &&
		!isLakeLicenceProof(proofRaw) &&
		parseLakeLicenceProof(proofRaw) === undefined
	) {
		throw new FoundryError(
			`Invalid licence.proof "${String(proofRaw)}" at ${sourceLabel}:${String(lineNumber)}.`,
			{ code: 'ARGUMENT' },
		)
	}
	throw new FoundryError(`Malformed LakeRawInput at ${sourceLabel}:${String(lineNumber)}.`, {
		code: 'ARGUMENT',
	})
}

/** Parses and validates one complete NDJSON line at `sourceLabel:lineNumber`, throwing on syntax or field errors. */
export function requireLakeRawInputLine(
	line: string,
	sourceLabel: string,
	lineNumber: number,
): LakeRawInput {
	const decoded = parseFoundryValue(line, isRecord)
	if (decoded === undefined) {
		throw new FoundryError(`Invalid JSON line at ${sourceLabel}:${String(lineNumber)}.`, {
			code: 'ARGUMENT',
		})
	}
	return requireLakeRawInputRecord(decoded, sourceLabel, lineNumber)
}

/** Asserts that a synchronous callback throws a `FoundryError` with the expected code. */
export function expectFoundryRefusal(
	fn: () => unknown,
	code: FoundryErrorCode,
	label: string,
): void {
	const outcome = attempt(fn)
	if (outcome.success) {
		throw new FoundryError(`Verification failure: ${label} did not refuse.`, { code })
	}
	if (!isFoundryError(outcome.error) || outcome.error.code !== code) {
		const actual = isFoundryError(outcome.error) ? outcome.error.code : String(outcome.error)
		throw new FoundryError(`Verification failure: ${label} threw ${actual} instead of ${code}.`, {
			code,
			cause: outcome.error,
		})
	}
}

/** Asserts that an asynchronous callback rejects with an error. */
export async function expectAsyncRefusal(
	fn: () => Promise<unknown>,
	label: string,
	expectedCode?: FoundryErrorCode,
): Promise<void> {
	const outcome = await settle(fn)
	if (outcome.success) {
		throw new FoundryError(`Verification failure: ${label} did not reject.`, {
			code: expectedCode ?? 'SEAL',
		})
	}
	if (
		expectedCode !== undefined &&
		(!isFoundryError(outcome.error) || outcome.error.code !== expectedCode)
	) {
		const actual = isFoundryError(outcome.error) ? outcome.error.code : String(outcome.error)
		throw new FoundryError(
			`Verification failure: ${label} rejected with ${actual} instead of ${expectedCode}.`,
			{ code: expectedCode, cause: outcome.error },
		)
	}
}
