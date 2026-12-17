import type { OptionFault } from '@orkestrel/contract'
import type {
	FoundryErrorCode,
	FoundryZone,
	LakeDensityClass,
	LakeModality,
	LakeReleaseManifest,
	LakeTokenBucket,
} from '@src/core'
import type { CatalogQuery, LakeRawInput, SealSnapshot } from '@src/server'
import type { FoundryAuditResult, FoundryCLIVerb } from './types.js'
import {
	attempt,
	isArray,
	isNonEmptyString,
	isRecord,
	isSafeInteger,
	isString,
	parseJSON,
	pickDefined,
	settle,
} from '@orkestrel/contract'
import { parseArgs } from 'node:util'
import { createSQLiteDatabase } from '@orkestrel/sqlite'
import {
	cpSync,
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	realpathSync,
	statSync,
	writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import {
	classifyFoundryLicence,
	computeCanonicalDigest,
	FOUNDRY_APPLICATION_IDS,
	FoundryError,
	isFoundryDateString,
	isFoundryError,
	isFoundryZone,
	isLakeDensityClass,
	isLakeModality,
	isLakeSourceFormat,
	isLakeStructure,
	isLakeTokenBucket,
	scrubFoundryPII,
} from '@src/core'
import {
	createCatalogStore,
	createDrivePublisher,
	createLakeExporter,
	createLakePipeline,
	createLakeRecleaner,
	createSealGuard,
	isLakeLicenceProof,
	isSafeReleaseName,
	parseLakeLicenceProof,
	readReleaseManifestFile,
	resolveSovereignCatalogPath,
	resolveZonePaths,
	verifyReleaseManifestChecksums,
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
import { createLocalDriveClient } from './factories.js'
import { FoundryInputStream } from './FoundryInputStream.js'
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
	const lines: string[] = []
	for (const [key, value] of Object.entries(payload)) {
		if (value === undefined) continue
		const rendered =
			typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
				? String(value)
				: JSON.stringify(value)
		lines.push(`${key}: ${rendered}`)
	}
	return Object.freeze(lines)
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
	visitedDirs: Set<string> = new Set(),
): readonly string[] {
	const files: string[] = []
	for (const target of targets) {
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
			files.push(resolved)
			continue
		}
		if (rootStatOutcome.value.isDirectory()) {
			const realDir = realpathSync(resolved)
			if (visitedDirs.has(realDir)) continue
			visitedDirs.add(realDir)
			const entries = readdirSync(realDir, { withFileTypes: true }).sort((a, b) =>
				a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
			)
			for (const entry of entries) {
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
						files.push(...collectSealedInputFiles([child], visitedDirs))
					} else if (linkStat.value.isFile()) {
						files.push(child)
					}
					continue
				}
				if (entry.isDirectory()) {
					files.push(...collectSealedInputFiles([child], visitedDirs))
				} else if (entry.isFile()) {
					files.push(child)
				}
			}
			continue
		}
		files.push(resolved)
	}
	return Object.freeze(files)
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
	readonly timeout?: number
	readonly dry?: boolean
	readonly resume?: boolean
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
			timeout: validateOptionalIntegerFlag(values.timeout, 'timeout', { min: 1, max: 3_600_000 }),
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
	if (originRaw !== undefined && originRaw !== 'human' && originRaw !== 'symbolic') {
		throw new FoundryError(
			`Unsupported origin "${String(originRaw)}" at ${sourceLabel}:${String(lineNumber)}.`,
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
	const decoded = parseJSON(line)
	if (decoded === undefined) {
		throw new FoundryError(`Invalid JSON line at ${sourceLabel}:${String(lineNumber)}.`, {
			code: 'ARGUMENT',
		})
	}
	return requireLakeRawInputRecord(decoded, sourceLabel, lineNumber)
}

/** Streams validated `LakeRawInput` records from `.ndjson`, `.jsonl`, `.zip`, and `.tar.gz` paths. */
export async function* streamFoundryInputs(
	inputPaths: readonly string[],
): AsyncGenerator<LakeRawInput> {
	for (const rawPath of inputPaths) {
		yield* new FoundryInputStream(rawPath).iterate()
	}
}

/** Verifies the seal guard, ledgers, and sovereign path against an audit run when configured. */
export function verifyAuditSealGuard(input: {
	readonly zone: FoundryZone
	readonly sovereignDir: string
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
			guard.guard(input.sovereignDir)
		}
		return { snapshot, digest: snapshot.digest }
	} finally {
		guard.close()
	}
}

/** Verifies the sovereign release manifest and checksums during an audit run when zoning is sovereign. */
export function verifyAuditReleaseManifest(input: {
	readonly zone: FoundryZone
	readonly release: string
	readonly sovereignDir: string
	readonly sealDigest?: string
}): { readonly manifest?: LakeReleaseManifest; readonly verified: boolean } {
	if (input.zone !== 'sovereign') {
		return { verified: false }
	}
	const manifest = readReleaseManifestFile(input.sovereignDir)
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
	verifyReleaseManifestChecksums(input.sovereignDir, manifest)
	if (input.sealDigest !== undefined && manifest.seal !== input.sealDigest) {
		throw new FoundryError(
			`Manifest seal digest mismatch: expected ${input.sealDigest}, found ${manifest.seal}.`,
			{ code: 'SEAL' },
		)
	}
	return { manifest, verified: true }
}

/** Audits release manifest checksums, isolated SQLite catalog stats, and optional seal vault parity. */
export function runFoundryAudit(input: {
	readonly root: string
	readonly release: string
	readonly zone: FoundryZone
	readonly database?: string
	readonly key?: string
	readonly ledgers?: readonly string[]
}): FoundryAuditResult {
	const paths = resolveZonePaths(input.root, input.release)
	const sealChecked = verifyAuditSealGuard({
		zone: input.zone,
		sovereignDir: paths.sovereignDir,
		...pickDefined({
			database: input.database,
			key: input.key,
			ledgers: input.ledgers,
		}),
	})
	const manifestChecked = verifyAuditReleaseManifest({
		zone: input.zone,
		release: input.release,
		sovereignDir: paths.sovereignDir,
		...pickDefined({ sealDigest: sealChecked?.digest }),
	})

	const catalogPath =
		input.zone === 'sovereign'
			? resolveSovereignCatalogPath(paths.sovereignDir)
			: input.zone === 'adapter'
				? paths.adapterCatalogPath
				: paths.stressCatalogPath
	const catalog = createCatalogStore({ zone: input.zone, path: catalogPath, readonly: true })
	try {
		catalog.open()
		const stats = catalog.stats()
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

/** Runs the independent seal verification check inside `dir`. */
export function verifySealCheck(dir: string, verbose: boolean): string {
	mkdirSync(dir, { recursive: true })
	const sealedFile = join(dir, 'sealed-eval.jsonl')
	const sealedSentence =
		'alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike november oscar'
	writeFileSync(
		sealedFile,
		`${JSON.stringify({ prompt: sealedSentence, completion: 'quantum fiscal attestation period' })}\n`,
		'utf8',
	)
	const sealDb = join(dir, 'seal-exclusions.sqlite')
	const keyPath = join(dir, 'seal.key')
	const guard = createSealGuard({ database: sealDb, key: keyPath })
	try {
		guard.build({ sealed: [sealedFile], tickers: ['NVDA', 'AAPL'] })
		const exact = guard.scan(`${sealedSentence}\nquantum fiscal attestation period`)
		if (exact.clean || exact.match !== 'exact_hmac') {
			throw new FoundryError('Exact sealed match was not caught.', { code: 'SEAL' })
		}
		const shingle = guard.scan(
			'leading context alpha bravo charlie delta echo foxtrot golf hotel trailing context',
		)
		if (shingle.clean || shingle.match !== 'shingle_hmac') {
			throw new FoundryError('Shingle sealed match was not caught.', { code: 'SEAL' })
		}
		const entity = guard.scan('Quarterly NVDA operating margin commentary.')
		if (entity.clean || entity.match !== 'entity_hmac') {
			throw new FoundryError('Entity ticker match was not caught.', { code: 'SEAL' })
		}
		const benign = guard.scan('Completely unrelated benign sovereign finance narrative.')
		if (!benign.clean) {
			throw new FoundryError('Benign text falsely triggered SealGuard.', { code: 'SEAL' })
		}

		const safeDir = join(dir, 'zone2a-sovereign', 'v1')
		mkdirSync(safeDir, { recursive: true })
		guard.guard(safeDir)
		expectFoundryRefusal(
			() => guard.guard(join(dir, 'zone2b-adapter', 'leak.jsonl')),
			'SEAL',
			'adapter directory pattern guard',
		)
		expectFoundryRefusal(
			() => guard.guard(join(dir, 'looks.json')),
			'SEAL',
			'looks.json path guard',
		)
	} finally {
		guard.close()
	}

	const rawDb = createSQLiteDatabase({ path: sealDb })
	rawDb.connect()
	try {
		rawDb.execute('UPDATE seal_snapshot SET bloom = zeroblob(16) WHERE id = 1;')
	} finally {
		rawDb.close()
	}
	const corruptGuard = createSealGuard({ database: sealDb, key: keyPath })
	try {
		expectFoundryRefusal(
			() => corruptGuard.scan('Any candidate text'),
			'SEAL',
			'corrupt Bloom filter fail-closed guard',
		)
	} finally {
		corruptGuard.close()
	}

	return verbose
		? 'exact/shingle/entity hits, EISDIR-safe dir guard, pattern refusal, and corrupt-Bloom fail-closed verified'
		: 'seal check passed'
}

/** Runs the independent multi-line secret and GitTables pipe-table PII scrub check. */
export function verifyScrubCheck(verbose: boolean): string {
	const pem = [
		'Header line',
		'-----BEGIN PRIVATE KEY-----',
		'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7',
		'-----END PRIVATE KEY-----',
		'Footer line',
	].join('\n')
	const pemResult = scrubFoundryPII(pem)
	if (
		pemResult.secrets < 1 ||
		pemResult.text.includes('BEGIN PRIVATE KEY') ||
		pemResult.text.includes('MIIEvQIB') ||
		!pemResult.text.includes('[SECRET]')
	) {
		throw new FoundryError('Multi-line PEM private key was not scrubbed.', { code: 'LEAK' })
	}

	const pipeTable = [
		'| Metric | Value |',
		'| --- | --- |',
		'| Address | 10.0.0.1 |',
		'| Release | v1.2.3.4 |',
	].join('\n')
	const tableResult = scrubFoundryPII(pipeTable)
	if (
		!tableResult.text.includes('10.0.0.1') ||
		!tableResult.text.includes('v1.2.3.4') ||
		tableResult.text.includes('[IP]') ||
		tableResult.ips !== 0
	) {
		throw new FoundryError('GitTables pipe-table numeric cell was corrupted by PII scrub.', {
			code: 'ARGUMENT',
		})
	}

	const proseResult = scrubFoundryPII(
		'Contact alice@example.com from 192.168.10.25 ref 123-45-6789.',
	)
	if (proseResult.emails !== 1 || proseResult.ips !== 1 || proseResult.ssns !== 1) {
		throw new FoundryError('Prose PII counts did not match expected redactions.', { code: 'LEAK' })
	}

	return verbose
		? 'multi-line PEM secret scrub, GitTables numeric preservation, and prose PII verified'
		: 'scrub check passed'
}

/** Runs the cross-zone licence refusal and SQLite isolation verification check inside `dir`. */
export function verifyIsolationCheck(dir: string, verbose: boolean): string {
	mkdirSync(dir, { recursive: true })
	const missingAttr = classifyFoundryLicence({
		identifier: 'MIT',
		evidence: 'Repository root LICENSE',
		verified: true,
	})
	if (
		missingAttr.zone !== 'quarantine' ||
		missingAttr.eligible ||
		missingAttr.reason !== 'licence_missing_attribution'
	) {
		throw new FoundryError('MIT licence without attribution must be quarantined.', {
			code: 'CATALOG',
		})
	}
	const validMit = classifyFoundryLicence({
		identifier: 'MIT',
		evidence: 'Repository root LICENSE',
		attribution: 'Orkestrel',
		verified: true,
	})
	if (validMit.zone !== 'sovereign' || !validMit.eligible) {
		throw new FoundryError('MIT licence with attribution must admit to sovereign.', {
			code: 'CATALOG',
		})
	}
	const missingStatute = classifyFoundryLicence({
		identifier: 'LicenseRef-US-Gov-PD',
		evidence: 'Government release memo',
		verified: true,
	})
	if (missingStatute.zone !== 'quarantine' || missingStatute.eligible) {
		throw new FoundryError('LicenseRef-US-Gov-PD without 17 USC 105 must be quarantined.', {
			code: 'CATALOG',
		})
	}
	const validStatute = classifyFoundryLicence({
		identifier: 'LicenseRef-US-Gov-PD',
		evidence: '17 U.S.C. § 105 public domain work',
		verified: true,
	})
	if (validStatute.zone !== 'sovereign' || !validStatute.eligible) {
		throw new FoundryError('LicenseRef-US-Gov-PD with 17 USC 105 must admit to sovereign.', {
			code: 'CATALOG',
		})
	}

	const sovPath = join(dir, 'sovereign-lake.sqlite')
	const adpPath = join(dir, 'adapter-lake.sqlite')
	const sovStore = createCatalogStore({ zone: 'sovereign', path: sovPath })
	const adpStore = createCatalogStore({ zone: 'adapter', path: adpPath })
	try {
		sovStore.open()
		adpStore.open()
	} finally {
		sovStore.close()
		adpStore.close()
	}

	const sovRaw = createSQLiteDatabase({ path: sovPath, readonly: true })
	const adpRaw = createSQLiteDatabase({ path: adpPath, readonly: true })
	try {
		sovRaw.connect()
		adpRaw.connect()
		const sovDbs = sovRaw.prepare('PRAGMA database_list').all()
		if (sovDbs.length !== 1) {
			throw new FoundryError('Sovereign catalog PRAGMA database_list count !== 1.', {
				code: 'CATALOG',
			})
		}
		const sovAppRow = sovRaw.prepare('PRAGMA application_id').get()
		const adpAppRow = adpRaw.prepare('PRAGMA application_id').get()
		const sovId = isRecord(sovAppRow) ? Number(sovAppRow.application_id ?? 0) : 0
		const adpId = isRecord(adpAppRow) ? Number(adpAppRow.application_id ?? 0) : 0
		if (sovId !== FOUNDRY_APPLICATION_IDS.sovereign || adpId !== FOUNDRY_APPLICATION_IDS.adapter) {
			throw new FoundryError('Zone SQLite application_id isolation check failed.', {
				code: 'CATALOG',
			})
		}
	} finally {
		sovRaw.close()
		adpRaw.close()
	}

	const mismatched = createCatalogStore({ zone: 'adapter', path: sovPath, readonly: true })
	try {
		expectFoundryRefusal(
			() => mismatched.open(),
			'CATALOG',
			'cross-zone application_id mismatch open',
		)
	} finally {
		mismatched.close()
	}

	return verbose
		? 'MIT attribution & US-Gov-PD statute checks, distinct application_id, and single-DB PRAGMA database_list verified'
		: 'isolation check passed'
}

/** Runs end-to-end ingest/reclean/export/publish determinism and refusal checks inside `dir`. */
export async function verifyReleaseCheck(dir: string, verbose: boolean): Promise<string> {
	mkdirSync(dir, { recursive: true })
	const sealedFile = join(dir, 'sealed.jsonl')
	const sealedText =
		'confidential sealed benchmark sequence delta echo foxtrot golf hotel india juliet kilo'
	writeFileSync(sealedFile, `${JSON.stringify({ text: sealedText })}\n`, 'utf8')

	const sealDb = join(dir, 'seal-exclusions.sqlite')
	const keyPath = join(dir, 'seal.key')
	const guard = createSealGuard({ database: sealDb, key: keyPath })
	const root = join(dir, 'lake')

	try {
		guard.build({ sealed: [sealedFile] })
		const inputs: readonly LakeRawInput[] = [
			{
				key: 'doc-1',
				source: { name: 'verify-corpus', locator: 'local://doc-1', date: '2026-12-16' },
				format: 'markdown',
				domain: 'finance',
				language: 'en',
				payload:
					'The operating margin expanded by 120 basis points during fiscal year 2026 across all divisions.',
				licence: {
					identifier: 'CC0-1.0',
					evidence: 'Public domain dedication',
					proof: 'repository_file',
					verified: true,
				},
			},
			{
				key: 'doc-2',
				source: { name: 'verify-corpus', locator: 'local://doc-2', date: '2026-12-16' },
				format: 'markdown',
				domain: 'finance',
				language: 'en',
				payload:
					'Free cash flow reached 420 million dollars with zero net leverage on the balance sheet.',
				licence: {
					identifier: 'MIT',
					evidence: 'Repository root LICENSE',
					proof: 'repository_file',
					attribution: 'Orkestrel',
					verified: true,
				},
			},
			{
				key: 'doc-sealed',
				source: { name: 'verify-corpus', locator: 'local://doc-sealed', date: '2026-12-16' },
				format: 'markdown',
				domain: 'finance',
				language: 'en',
				payload: `Embedded contamination: ${sealedText} inside sovereign training candidate.`,
				licence: {
					identifier: 'CC0-1.0',
					evidence: 'Public domain dedication',
					proof: 'repository_file',
					verified: true,
				},
			},
		]

		const pipeline = createLakePipeline({ shards: { compress: false } })
		const ingestRes = await pipeline.ingest({
			release: 'v1',
			root,
			inputs,
			seal: guard,
			compress: false,
		})
		if (
			ingestRes.sovereign === undefined ||
			ingestRes.counts.sovereign < 2 ||
			ingestRes.counts.seal < 1
		) {
			throw new FoundryError('Release ingest failed expected sovereign/seal routing.', {
				code: 'ARCHIVE',
			})
		}

		const recleaner = createLakeRecleaner({ shards: { compress: false } })
		const recleanRes = await recleaner.reclean({
			source: 'v1',
			release: 'v2',
			root,
			seal: guard,
			compress: false,
		})
		if (recleanRes.manifest.release !== 'v2') {
			throw new FoundryError('Reclean did not produce release v2.', { code: 'ARCHIVE' })
		}

		const exporter = createLakeExporter()
		const exportA = await exporter.export({
			root,
			release: 'v2',
			out: join(dir, 'export-a.jsonl'),
			seal: guard,
			budget: 10_000,
			seed: 42,
		})
		const exportB = await exporter.export({
			root,
			release: 'v2',
			out: join(dir, 'export-b.jsonl'),
			seal: guard,
			budget: 10_000,
			seed: 42,
		})
		if (exportA.digest !== exportB.digest || exportA.rows !== exportB.rows || exportA.rows < 2) {
			throw new FoundryError('Seeded release export was not deterministic.', { code: 'DIGEST' })
		}

		const staleSealFile = join(dir, 'sealed-v2.jsonl')
		writeFileSync(
			staleSealFile,
			`${JSON.stringify({ text: 'extra stale seal benchmark record' })}\n`,
			'utf8',
		)
		const staleGuard = createSealGuard({
			database: join(dir, 'stale-seal.sqlite'),
			key: join(dir, 'stale-seal.key'),
		})
		try {
			staleGuard.build({ sealed: [sealedFile, staleSealFile] })
			await expectAsyncRefusal(
				() =>
					exporter.export({
						root,
						release: 'v2',
						out: join(dir, 'stale-export.jsonl'),
						seal: staleGuard,
						budget: 10_000,
					}),
				'stale seal export',
				'SEAL',
			)
		} finally {
			staleGuard.close()
		}

		const drive = createLocalDriveClient(join(dir, 'drive-mirror'))
		const publisher = createDrivePublisher({ client: drive })

		const tamperedRoot = join(dir, 'tampered-lake')
		const tamperedRelease = join(tamperedRoot, 'zone2a-sovereign', 'v2')
		mkdirSync(dirname(tamperedRelease), { recursive: true })
		cpSync(join(root, 'zone2a-sovereign', 'v2'), tamperedRelease, { recursive: true })
		const rawManifest = parseJSON(readFileSync(join(tamperedRelease, 'manifest.json'), 'utf8'))
		if (
			!isRecord(rawManifest) ||
			!isArray(rawManifest.shards) ||
			!isRecord(rawManifest.shards[0])
		) {
			throw new FoundryError('Tampered manifest fixture missing shard entry.', {
				code: 'PUBLISH',
			})
		}
		const traversalManifest = {
			...rawManifest,
			shards: [
				{ ...rawManifest.shards[0], path: '../escape.jsonl' },
				...rawManifest.shards.slice(1),
			],
		}
		writeFileSync(
			join(tamperedRelease, 'manifest.json'),
			JSON.stringify(traversalManifest, null, 2),
			'utf8',
		)
		await expectAsyncRefusal(
			() =>
				publisher.publish({
					root: tamperedRoot,
					release: 'v2',
					seal: guard,
					dry: true,
				}),
			'manifest path traversal',
			'PUBLISH',
		)

		const publishRes = await publisher.publish({
			root,
			release: 'v2',
			seal: guard,
			dry: false,
		})
		const lastUpload = drive.uploads.at(-1)
		if (
			publishRes.dry ||
			publishRes.matched !== true ||
			drive.uploads.length !== publishRes.files ||
			lastUpload?.name !== 'manifest.json'
		) {
			throw new FoundryError('Publish did not upload manifest.json strictly last with parity.', {
				code: 'PUBLISH',
			})
		}
	} finally {
		guard.close()
	}

	const digestProof = await computeCanonicalDigest({ release: 'v2', deterministic: true })
	return verbose
		? `ingest->reclean->export determinism, stale seal & traversal refusals, and manifest-last Drive publish (${digestProof.slice(0, 12)}) verified`
		: 'release check passed'
}

/** Inspects an optional workspace or data root passed to `verify --root` non-destructively. */
export function verifyWorkspaceRootCheck(rootPath: string, verbose: boolean): string {
	const resolved = resolve(rootPath)
	if (!existsSync(resolved) || !statSync(resolved).isDirectory()) {
		throw new FoundryError(`Verification root "${rootPath}" does not exist as a directory.`, {
			code: 'ARGUMENT',
			context: { root: rootPath },
		})
	}
	const sovereignRoot = join(resolved, 'zone2a-sovereign')
	const checkedReleases: string[] = []
	if (existsSync(sovereignRoot) && statSync(sovereignRoot).isDirectory()) {
		const entries = readdirSync(sovereignRoot, { withFileTypes: true }).sort((a, b) =>
			a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
		)
		for (const entry of entries) {
			if (!entry.isDirectory()) continue
			const relDir = join(sovereignRoot, entry.name)
			if (existsSync(join(relDir, 'manifest.json'))) {
				const manifest = readReleaseManifestFile(relDir)
				verifyReleaseManifestChecksums(relDir, manifest)
				checkedReleases.push(manifest.release)
			}
		}
	}
	return verbose
		? `inspected "${resolved}" (${String(checkedReleases.length)} sovereign releases verified)`
		: 'workspace root check passed'
}
