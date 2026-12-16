import type { FoundryZone, LakeDensityClass, LakeModality, LakeTokenBucket } from '@src/core'
import type { CatalogQuery } from '@src/server'
import type { FoundryCLIVerb, FoundryOutputHandler } from './types.js'
import { parseArgs } from 'node:util'
import { attempt, isFunction, isSafeInteger, isString, pickDefined } from '@orkestrel/contract'
import { isFoundryZone, isLakeDensityClass, isLakeModality, isLakeTokenBucket } from '@src/core'
import { isSafeReleaseName } from '@src/server'
import {
	FOUNDRY_CLI_VERBS,
	FOUNDRY_COMMAND_OPTIONS,
	FOUNDRY_EXECUTABLE_NAME,
	FOUNDRY_VERB_OPTIONS,
} from './constants.js'
import { UsageError } from './errors.js'

/** Checks whether a candidate string matches one of the declared `foundry` CLI subcommands. */
export function isFoundryCLIVerb(value: unknown): value is FoundryCLIVerb {
	return isString(value) && FOUNDRY_CLI_VERBS.some((verb) => verb === value)
}

/** Checks whether an unknown runtime value is a callable CLI line handler. */
export function isFoundryOutputHandler(value: unknown): value is FoundryOutputHandler {
	return isFunction(value)
}

/** Requires a non-empty trimmed string flag value or throws a `UsageError`. */
export function requireStringFlag(value: unknown, flag: string): string {
	if (!isString(value) || value.trim().length === 0) {
		throw new UsageError(`Missing or invalid required flag --${flag}.`)
	}
	return value.trim()
}

/** Validates an optional non-empty string flag value or throws a `UsageError`. */
export function validateOptionalStringFlag(value: unknown, flag: string): string | undefined {
	if (value === undefined) return undefined
	if (!isString(value) || value.trim().length === 0) {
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
	const out: string[] = []
	for (const raw of rawItems) {
		if (!isString(raw)) {
			throw new UsageError(`Invalid value for --${flag}; expected string entries.`)
		}
		const parts = raw.split(',')
		for (const part of parts) {
			const trimmed = part.trim()
			if (trimmed.length === 0) {
				throw new UsageError(`Invalid empty entry in --${flag}.`)
			}
			out.push(trimmed)
		}
	}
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
			`Invalid release identifier "${raw}" for --${flag}; expected 1-64 [a-zA-Z0-9._-] characters starting with alphanumeric.`,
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

/** Validates an optional `--density` export filter against `FOUNDRY_DENSITY_CLASSES`. */
export function validateDensityFlag(value: unknown): LakeDensityClass | undefined {
	if (value === undefined) return undefined
	const raw = requireStringFlag(value, 'density')
	if (!isLakeDensityClass(raw)) {
		throw new UsageError(`Unsupported density class "${raw}" for --density.`)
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
		}),
		ledger: validateRepeatedStringFlag(values.ledger, 'ledger'),
	})
}

/** Validates parsed `audit` options into a frozen execution payload. */
export function validateAuditVerbArgs(
	values: Readonly<Record<string, unknown>>,
	json: boolean,
): {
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
	readonly dry?: boolean
} {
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
			dry: validateBooleanFlag(values.dry, 'dry'),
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

/** Parses and strictly validates CLI arguments against `FOUNDRY_CLI_VERBS` and `FOUNDRY_VERB_OPTIONS`. */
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
