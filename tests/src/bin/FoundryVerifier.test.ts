import { parseJSON } from '@orkestrel/contract'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { FoundryVerifier } from '../../../src/bin/FoundryVerifier.js'
import { createServerScratchDir } from '../../setupServer.js'

describe('FoundryVerifier', () => {
	it('refuses invalid constructor options through resolveOptions', () => {
		const invalid = parseJSON('{"verbose":"yes"}')
		expect(() => Reflect.construct(FoundryVerifier, [invalid])).toThrow(/Invalid option/u)
	})

	it('executes adversarial seal, scrub, isolation, and release checks cleanly', async () => {
		const verifier = new FoundryVerifier({ verbose: true })
		const result = await verifier.execute()
		expect(result.passed).toBe(true)
		expect(result.checks).toStrictEqual({
			seal: true,
			scrub: true,
			isolation: true,
			release: true,
		})
		expect(result.details.seal).toContain('exact/shingle/entity')
		expect(result.details.scrub).toContain('PEM')
		expect(result.details.isolation).toContain('application_id')
		expect(result.details.release).toContain('manifest-last')
	})

	it('inspects an existing root non-destructively and refuses missing roots', async () => {
		const scratch = createServerScratchDir('foundry-verifier-root-')
		try {
			const verifier = new FoundryVerifier()
			const validResult = await verifier.execute({ root: scratch.path, verbose: false })
			expect(validResult.passed).toBe(true)
			expect(validResult.checks.root).toBe(true)

			const missingResult = await verifier.execute({
				root: join(scratch.path, 'does-not-exist'),
			})
			expect(missingResult.passed).toBe(false)
			expect(missingResult.checks.root).toBe(false)
		} finally {
			scratch.dispose()
		}
	})
})
