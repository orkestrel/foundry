import { createScratch } from '@orkestrel/test/server'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createPublishSeenIndex, PublishSeenIndex } from '@src/server'

const disposers: Array<() => void> = []

describe('PublishSeenIndex shard digest deduplication', () => {
	afterEach(() => {
		while (disposers.length > 0) {
			disposers.pop()?.()
		}
	})

	it('tracks unique claimed digests, accumulates token tallies, and closes scratch DB idempotently', () => {
		const tmp = createScratch({ prefix: 'foundry-pub-seen-' })
		disposers.push(() => tmp.destroy())

		const dbPath = join(tmp.path, 'publish-seen.sqlite')
		const seen = createPublishSeenIndex(dbPath)
		expect(seen).toBeInstanceOf(PublishSeenIndex)

		const idA = 'a'.repeat(64)
		const idB = 'b'.repeat(64)

		expect(seen.claim(idA, 25)).toBe(true)
		expect(seen.claim(idA, 25)).toBe(false)
		expect(seen.claim(idB, 15)).toBe(true)
		expect(seen.claim('c'.repeat(64))).toBe(true)

		expect(seen.rows).toBe(3)
		expect(seen.tokens).toBe(40)

		seen.close()
		seen.close()
		expect(() => seen.claim('d'.repeat(64))).toThrow(/not connected|closed/i)

		for (const badCtrl of ['', '   ', `bad\0seen`, 'bad\nseen', 'bad\u0085seen']) {
			expect(() => createPublishSeenIndex(badCtrl)).toThrow(
				/requires a non-empty SQLite path|control characters/i,
			)
		}
	})
})
