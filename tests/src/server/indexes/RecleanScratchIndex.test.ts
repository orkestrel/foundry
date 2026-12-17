import { createScratch } from '@orkestrel/test/server'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createRecleanScratchIndex, RecleanScratchIndex } from '@src/server'

const disposers: Array<() => void> = []

describe('RecleanScratchIndex prior lineage and quarantine storage', () => {
	afterEach(() => {
		while (disposers.length > 0) {
			disposers.pop()?.()
		}
	})

	it('tracks prior lineage, diffs, carried quarantines in batches, and closes scratch DB idempotently', () => {
		const tmp = createScratch({ prefix: 'foundry-rec-idx-' })
		disposers.push(() => tmp.destroy())

		const dbPath = join(tmp.path, 'reclean-scratch.sqlite')
		const index = createRecleanScratchIndex(dbPath)
		expect(index).toBeInstanceOf(RecleanScratchIndex)

		const idA = 'a'.repeat(64)
		const idB = 'b'.repeat(64)
		const idC = 'c'.repeat(64)
		const srcA = '1'.repeat(64)

		index.add([
			{
				id: idA,
				source: srcA,
				proof: 'repository_file',
				subdomain: 'filings',
				content: '2'.repeat(64),
				tables: 2,
				revoked: false,
			},
			{
				id: idB,
				source: srcA,
				proof: 'statute',
				subdomain: 'statutes',
				content: '3'.repeat(64),
				tables: 1,
				revoked: true,
			},
		])

		expect(index.lookup(idA)).toStrictEqual({
			source: srcA,
			proof: 'repository_file',
			subdomain: 'filings',
			content: '2'.repeat(64),
			tables: 2,
			revoked: false,
		})
		expect(index.lookup('f'.repeat(64))).toBeUndefined()

		index.mark(idB)
		expect(index.revoked).toBe(0)

		index.tally(3, 120)
		expect(index.scanned).toBe(3)
		expect(index.tokens).toBe(120)

		index.compare({ id: idA, content: '2'.repeat(64), tables: 2, pii: 1 })
		index.compare({ id: idC, content: '4'.repeat(64), tables: 0, pii: 2 })
		expect(index.summary()).toStrictEqual({
			retained: 1,
			updated: 0,
			promoted: 1,
			changes: { pii: 3, tables: 0 },
		})

		index.quarantine([
			{
				key: 'q-1',
				source: 'src-a',
				format: 'text',
				stage: 'reclean',
				reason: 'hygiene-drop',
				detail: 'high noise',
				date: '2026-12-16',
			},
			{
				key: 'q-2',
				source: 'src-b',
				stage: 'reclean',
				reason: 'seal-drop',
				date: '2026-12-16',
			},
		])
		expect(index.revoked).toBe(2)

		const batches = Array.from(index.quarantines(1))
		expect(batches).toHaveLength(2)
		expect(batches[0]?.[0]?.key).toBe('q-1')
		expect(batches[1]?.[0]?.key).toBe('q-2')

		index.close()
		index.close()
		expect(() => index.summary()).toThrow(/not connected|closed/i)

		for (const badCtrl of ['', '   ', `bad\0rec`, 'bad\nrec', 'bad\u0085rec']) {
			expect(() => createRecleanScratchIndex(badCtrl)).toThrow(
				/requires a non-empty SQLite path|control characters/i,
			)
		}
	})
})
