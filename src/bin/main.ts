import { FOUNDRY_EXIT_REFUSAL } from './constants.js'
import { FoundryCLI } from './FoundryCLI.js'

process.exitCode = await new FoundryCLI({ cwd: process.cwd() })
	.execute(process.argv.slice(2))
	.catch((error: unknown) => {
		const message = error instanceof Error ? (error.stack ?? error.message) : String(error)
		process.stderr.write(`Foundry CLI failed unexpectedly: ${message}\n`)
		return FOUNDRY_EXIT_REFUSAL
	})
