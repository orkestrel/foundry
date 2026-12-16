import { FOUNDRY_EXIT_REFUSAL } from './constants.js'
import { FoundryCLI } from './FoundryCLI.js'

process.exitCode = await new FoundryCLI({ cwd: process.cwd() })
	.execute(process.argv.slice(2))
	.catch(() => FOUNDRY_EXIT_REFUSAL)
