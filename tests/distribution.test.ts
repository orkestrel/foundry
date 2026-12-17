import { cpSync } from 'node:fs'
import { join } from 'node:path'
import {
	// These exports remain available to proofs emitted by earlier scaffold releases.
	buildDistributionCases,
	createDistributionSuite,
	readDistributionOutput,
	runDistributionNode,
	writeDistributionFile,
} from './setupDistribution.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const DISTRIBUTION_SUITE = createDistributionSuite()

describe('installed package consumer', () => {
	const cases = buildDistributionCases(DISTRIBUTION_SUITE).map((row) => [row.label, row] as const)

	beforeAll(() => DISTRIBUTION_SUITE.start())

	afterAll(() => DISTRIBUTION_SUITE.destroy())

	it.for(cases)('proves the package %s', async ([, row], context) => {
		const observation = await row.observe(context)
		expect(observation.actual).toStrictEqual(observation.expected)
	})

	it('publishes no browser face this proof cannot drive [requires the registry]', (context) => {
		const faces = DISTRIBUTION_SUITE.read(context).entries.filter((entry) => entry.browsable)
		expect(faces.map((entry) => entry.subpath)).toStrictEqual([])
	})

	it('recognizes branded FoundryError across distinct installed copies and refuses unbranded and proxy values [requires the registry]', (context) => {
		const stage = DISTRIBUTION_SUITE.read(context)
		const copy = join(stage.consumer, 'node_modules', '@orkestrel', 'foundry-copy')
		cpSync(stage.installed, copy, { recursive: true })
		const driver = join(stage.consumer, 'foundry-errors.mjs')
		writeDistributionFile(
			driver,
			`import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as imported from '@orkestrel/foundry'
import * as copied from './node_modules/@orkestrel/foundry-copy/dist/src/core/index.js'
const required = createRequire(import.meta.url)('@orkestrel/foundry')
const copies = [imported, required, copied]
assert.equal(new Set(copies.map((entry) => entry.FoundryError)).size, copies.length)
for (const source of copies) {
	const error = new source.FoundryError('Reserved', { code: 'DIGEST' })
	class Derived extends source.FoundryError {
		constructor() {
			super('Reserved', { code: 'DIGEST' })
			this.name = 'Derived'
		}
	}
	for (const reader of copies) {
		assert.equal(reader.isFoundryError(error), true)
		assert.equal(reader.isFoundryError(new Derived()), true)
		assert.equal(reader.isFoundryError(Object.assign(new Error('Reserved'), { code: 'DIGEST' })), false)
		assert.equal(reader.isFoundryError(new Proxy(error, {})), false)
		const plain = {}
		Object.defineProperty(plain, Symbol.for('@orkestrel/foundry.FoundryError'), { value: plain })
		assert.equal(reader.isFoundryError(plain), false)
	}
}
`,
		)
		const result = runDistributionNode([driver], stage.consumer)
		expect(readDistributionOutput(result)).toBe('')
		expect(result.status).toBe(0)
	})
})
