import { describe, expect, it } from 'vitest'
import { createFoundryCLI, createFoundryVerifier } from '../../../src/bin/factories.js'
import { FoundryCLI } from '../../../src/bin/FoundryCLI.js'
import { FoundryVerifier } from '../../../src/bin/FoundryVerifier.js'

describe('bin factories', () => {
	it('creates FoundryCLI and FoundryVerifier instances', () => {
		const cli = createFoundryCLI({ cwd: process.cwd() })
		const verifier = createFoundryVerifier({ verbose: false })
		expect(cli).toBeInstanceOf(FoundryCLI)
		expect(verifier).toBeInstanceOf(FoundryVerifier)
	})
})
