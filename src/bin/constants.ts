import type { ParseArgsOptionsConfig } from 'node:util'
import type { FoundryCLIVerb } from './types.js'

/** Names the `foundry` CLI executable. */
export const FOUNDRY_EXECUTABLE_NAME = 'foundry'

/** Lists every `foundry` CLI subcommand verb in dispatch order. */
export const FOUNDRY_CLI_VERBS: readonly FoundryCLIVerb[] = Object.freeze([
	'seal',
	'ingest',
	'reclean',
	'audit',
	'export',
	'publish',
	'verify',
])

/** Names the clean exit code returned when a command succeeds. */
export const FOUNDRY_EXIT_CLEAN = 0

/** Names the exit code returned when a domain operation or verification gate refuses. */
export const FOUNDRY_EXIT_REFUSAL = 1

/** Names the exit code returned when CLI flags or arguments are invalid. */
export const FOUNDRY_EXIT_USAGE = 2

/** Identifies branded `UsageError` instances for CLI argument/flag failures (exit `2`). */
export const FOUNDRY_USAGE_ERROR_BRAND: unique symbol = Symbol.for('@orkestrel/foundry.UsageError')

/** Declares all strict CLI option definitions accepted by `parseArgs`. */
export const FOUNDRY_COMMAND_OPTIONS: ParseArgsOptionsConfig = Object.freeze({
	root: Object.freeze({ type: 'string' }),
	out: Object.freeze({ type: 'string' }),
	release: Object.freeze({ type: 'string' }),
	source: Object.freeze({ type: 'string' }),
	inputs: Object.freeze({ type: 'string', multiple: true }),
	database: Object.freeze({ type: 'string' }),
	key: Object.freeze({ type: 'string' }),
	sealed: Object.freeze({ type: 'string', multiple: true }),
	ledger: Object.freeze({ type: 'string', multiple: true }),
	tickers: Object.freeze({ type: 'string', multiple: true }),
	zone: Object.freeze({ type: 'string' }),
	domain: Object.freeze({ type: 'string' }),
	category: Object.freeze({ type: 'string' }),
	language: Object.freeze({ type: 'string' }),
	modality: Object.freeze({ type: 'string' }),
	licence: Object.freeze({ type: 'string' }),
	bucket: Object.freeze({ type: 'string' }),
	density: Object.freeze({ type: 'string' }),
	origin: Object.freeze({ type: 'string' }),
	verifier: Object.freeze({ type: 'string' }),
	generator: Object.freeze({ type: 'string' }),
	tier: Object.freeze({ type: 'string' }),
	signals: Object.freeze({ type: 'string' }),
	dedup: Object.freeze({ type: 'string' }),
	budget: Object.freeze({ type: 'string' }),
	seed: Object.freeze({ type: 'string' }),
	context: Object.freeze({ type: 'string' }),
	prefix: Object.freeze({ type: 'string' }),
	project: Object.freeze({ type: 'string' }),
	timeout: Object.freeze({ type: 'string' }),
	feed: Object.freeze({ type: 'string' }),
	limit: Object.freeze({ type: 'string' }),
	profile: Object.freeze({ type: 'string' }),
	strip: Object.freeze({ type: 'boolean' }),
	workers: Object.freeze({ type: 'string' }),
	compress: Object.freeze({ type: 'boolean' }),
	reuse: Object.freeze({ type: 'boolean' }),
	dry: Object.freeze({ type: 'boolean' }),
	resume: Object.freeze({ type: 'boolean' }),
	verbose: Object.freeze({ type: 'boolean' }),
	json: Object.freeze({ type: 'boolean' }),
	help: Object.freeze({ type: 'boolean', short: 'h' }),
})

/** Maps each `foundry` CLI subcommand verb to its permitted option names. */
export const FOUNDRY_VERB_OPTIONS: Readonly<Record<FoundryCLIVerb, readonly string[]>> =
	Object.freeze({
		seal: Object.freeze(['database', 'key', 'sealed', 'ledger', 'tickers', 'json', 'help']),
		ingest: Object.freeze([
			'root',
			'release',
			'inputs',
			'database',
			'key',
			'ledger',
			'compress',
			'workers',
			'signals',
			'dedup',
			'json',
			'help',
		]),
		reclean: Object.freeze([
			'root',
			'source',
			'release',
			'database',
			'key',
			'ledger',
			'compress',
			'reuse',
			'workers',
			'signals',
			'dedup',
			'json',
			'help',
		]),
		audit: Object.freeze([
			'root',
			'release',
			'zone',
			'feed',
			'out',
			'limit',
			'profile',
			'strip',
			'database',
			'key',
			'ledger',
			'json',
			'help',
		]),
		export: Object.freeze([
			'root',
			'release',
			'out',
			'database',
			'key',
			'ledger',
			'budget',
			'seed',
			'context',
			'domain',
			'category',
			'language',
			'modality',
			'licence',
			'bucket',
			'density',
			'origin',
			'verifier',
			'generator',
			'tier',
			'json',
			'help',
		]),
		publish: Object.freeze([
			'root',
			'release',
			'database',
			'key',
			'ledger',
			'prefix',
			'project',
			'timeout',
			'workers',
			'dry',
			'resume',
			'json',
			'help',
		]),
		verify: Object.freeze(['root', 'verbose', 'json', 'help']),
	})

/** Lists concise usage lines printed on `foundry --help` and usage failures. */
export const FOUNDRY_USAGE_LINES: readonly string[] = Object.freeze([
	'Usage: foundry <verb> [options]',
	'',
	'Verbs:',
	'  seal      Build local seal-exclusions.sqlite from sealed files, ledgers, and tickers',
	'  ingest    Stream raw NDJSON/archives into isolated zone SQLite DBs and shards (--no-compress)',
	'  reclean   Upgrade an existing sovereign release into an immutable target release (--no-compress, --no-reuse)',
	'  audit     Verify manifest checksums, catalog stats, seal index parity, or feed cleanliness (--feed, --strip)',
	'  export    Sample a deterministic seeded kiln JSONL slice from sovereign-lake.sqlite (--context)',
	'  publish   Run the 4-gate zero-leak check and mirror a sovereign release to Drive (--project, --timeout, --workers, --resume)',
	'  verify    Execute independent self-checks over SQLite, seals, PII, and release gates',
])
