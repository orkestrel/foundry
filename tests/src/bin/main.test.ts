import { describe, expect, it } from 'vitest'
import { FOUNDRY_EXIT_CLEAN } from '../../../src/bin/constants.js'

describe('main executable', () => {
	it('reads process arguments, exposes zero exports, and assigns the exit code', async () => {
		const argv = process.argv
		const before = process.exitCode
		try {
			process.argv = [argv[0] ?? 'node', 'foundry', '--help']
			const entry = await import('../../../src/bin/main.js')
			expect(Object.keys(entry)).toStrictEqual([])
			expect(process.exitCode).toBe(FOUNDRY_EXIT_CLEAN)
		} finally {
			process.argv = argv
			process.exitCode = before
		}
	})
})
