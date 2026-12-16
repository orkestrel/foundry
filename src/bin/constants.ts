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

/** Declares all strict CLI option definitions accepted by `parseArgs`. */
export const FOUNDRY_COMMAND_OPTIONS: ParseArgsOptionsConfig = Object.freeze({
	root: Object.freeze({ type: 'string' }),
	out: Object.freeze({ type: 'string' }),
	release: Object.freeze({ type: 'string' }),
	source: Object.freeze({ type: 'string' }),
	inputs: Object.freeze({ type: 'string' }),
	database: Object.freeze({ type: 'string' }),
	key: Object.freeze({ type: 'string' }),
	sealed: Object.freeze({ type: 'string' }),
	ledger: Object.freeze({ type: 'string' }),
	tickers: Object.freeze({ type: 'string' }),
	zone: Object.freeze({ type: 'string' }),
	domain: Object.freeze({ type: 'string' }),
	category: Object.freeze({ type: 'string' }),
	language: Object.freeze({ type: 'string' }),
	modality: Object.freeze({ type: 'string' }),
	licence: Object.freeze({ type: 'string' }),
	bucket: Object.freeze({ type: 'string' }),
	density: Object.freeze({ type: 'string' }),
	budget: Object.freeze({ type: 'string' }),
	seed: Object.freeze({ type: 'string' }),
	prefix: Object.freeze({ type: 'string' }),
	compress: Object.freeze({ type: 'boolean' }),
	dry: Object.freeze({ type: 'boolean' }),
	verbose: Object.freeze({ type: 'boolean' }),
	json: Object.freeze({ type: 'boolean' }),
	help: Object.freeze({ type: 'boolean', short: 'h' }),
})
