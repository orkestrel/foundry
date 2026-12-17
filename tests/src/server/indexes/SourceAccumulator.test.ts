import { createScratch } from '@orkestrel/test/server'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createSourceAccumulator, SourceAccumulator } from '@src/server'
import { buildLakeSourceFixture } from '../../../setupServer.js'

const disposers: Array<() => void> = []

describe('SourceAccumulator out-of-core source digest aggregation', () => {
	afterEach(() => {
		while (disposers.length > 0) {
			disposers.pop()?.()
		}
	})

	it('accumulates deterministic per-source rolling digests for matching chunk streams', async () => {
		const tmp = createScratch({ prefix: 'foundry-src-acc-' })
		disposers.push(() => tmp.destroy())

		const srcOne = await buildLakeSourceFixture('MIT', 'Root LICENSE', {
			name: 'beta-source',
			locator: 'https://example.org/beta',
			digest: '1'.repeat(64),
		})
		const srcTwo = await buildLakeSourceFixture('CC0-1.0', 'Public domain', {
			name: 'alpha-source',
			locator: 'https://example.org/alpha',
			digest: '2'.repeat(64),
		})

		const dbA = join(tmp.path, 'acc-a.sqlite')
		const accA = createSourceAccumulator(dbA)
		expect(accA).toBeInstanceOf(SourceAccumulator)
		accA.record(srcOne, 'k-1', 'a'.repeat(64))
		accA.record(srcOne, 'k-2', 'b'.repeat(64))
		accA.record(srcTwo, 'k-3', 'c'.repeat(64))
		expect(accA.count).toBe(2)
		const listA = Array.from(accA.iterate())
		accA.close()
		accA.close()
		expect(() => Array.from(accA.iterate())).toThrow(/not connected|closed/i)

		const dbB = join(tmp.path, 'acc-b.sqlite')
		const accB = createSourceAccumulator(dbB)
		accB.record(srcTwo, 'k-3', 'c'.repeat(64))
		accB.record(srcOne, 'k-1', 'a'.repeat(64))
		accB.record(srcOne, 'k-2', 'b'.repeat(64))
		const listB = Array.from(accB.iterate())
		accB.close()

		const dbC = join(tmp.path, 'acc-c.sqlite')
		const accC = createSourceAccumulator(dbC)
		accC.record(srcOne, 'k-2', 'b'.repeat(64))
		accC.record(srcOne, 'k-1', 'a'.repeat(64))
		accC.record(srcTwo, 'k-3', 'c'.repeat(64))
		const listC = Array.from(accC.iterate())
		accC.close()

		expect(listA.map((src) => src.name)).toStrictEqual(['alpha-source', 'beta-source'])
		expect(listA).toStrictEqual(listB)
		expect(listC[1]?.digest).not.toBe(listA[1]?.digest)

		for (const badCtrl of ['', '   ', `bad\0acc`, 'bad\nacc', 'bad\u0085acc']) {
			expect(() => createSourceAccumulator(badCtrl)).toThrow(
				/requires a non-empty SQLite path|control characters/i,
			)
		}
	})
})
