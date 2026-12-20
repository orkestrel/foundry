import { createScratch } from '@orkestrel/test/server'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createExportScratchIndex, ExportScratchIndex } from '@src/server'
import { explainSQLiteQueryPlan } from '../../../setupServer.js'

const disposers: Array<() => void> = []

describe('ExportScratchIndex out-of-core export selection', () => {
	afterEach(() => {
		while (disposers.length > 0) {
			disposers.pop()?.()
		}
	})

	it('ranks candidates deterministically, selects within budget, tracks tallies, and closes idempotently', () => {
		const tmp = createScratch({ prefix: 'foundry-exp-idx-' })
		disposers.push(() => tmp.destroy())

		const dbPath = join(tmp.path, 'export-scratch.sqlite')
		const index = createExportScratchIndex(dbPath)
		expect(index).toBeInstanceOf(ExportScratchIndex)

		const idA = 'a'.repeat(64)
		const idB = 'b'.repeat(64)
		const idC = 'c'.repeat(64)

		index.add([
			{
				rank: '002',
				id: idB,
				shard: 'shards/sovereign-00001.jsonl.zst',
				tokens: 60,
				content: '2'.repeat(64),
				licence: 'CC0-1.0',
			},
			{
				rank: '001',
				id: idA,
				shard: 'shards/sovereign-00000.jsonl.zst',
				tokens: 50,
				content: '1'.repeat(64),
				licence: 'MIT',
			},
			{
				rank: '003',
				id: idC,
				shard: 'shards/sovereign-00002.jsonl.zst',
				tokens: 90,
				content: '3'.repeat(64),
				licence: 'Apache-2.0',
			},
		])

		expect(() =>
			index.add([
				{
					rank: '001',
					id: idA,
					shard: 'shards/sovereign-00000.jsonl.zst',
					tokens: 50,
					content: '1'.repeat(64),
					licence: 'MIT',
				},
			]),
		).not.toThrow()

		const selected = index.select(120)
		expect(selected).toStrictEqual({ rows: 2, tokens: 110 })
		expect(index.shards()).toStrictEqual([
			'shards/sovereign-00000.jsonl.zst',
			'shards/sovereign-00001.jsonl.zst',
		])
		expect(index.get(idA)).toStrictEqual({
			content: '1'.repeat(64),
			tokens: 50,
			licence: 'MIT',
		})
		expect(index.get(idB)?.licence).toBe('CC0-1.0')
		expect(index.get(idC)).toBeUndefined()

		index.tally(50)
		index.tally(60, 2)
		expect(index.written).toStrictEqual({ rows: 3, tokens: 110 })
		expect(index.matched).toBe(2)

		index.close()
		index.close()
		expect(() => index.shards()).toThrow(/not connected|closed/i)

		const shardPlan = explainSQLiteQueryPlan(
			dbPath,
			'SELECT DISTINCT shard FROM selected_docs ORDER BY shard ASC',
		)
		expect(shardPlan.join(' ')).toMatch(/idx_selected_docs_shard/i)
		expect(shardPlan.join(' ')).not.toMatch(/USE TEMP B-TREE/i)

		for (const badCtrl of ['', '   ', `bad\0idx`, 'bad\nidx', 'bad\u0085idx']) {
			expect(() => createExportScratchIndex(badCtrl)).toThrow(
				/requires a non-empty SQLite path|control characters/i,
			)
		}
	})
})
