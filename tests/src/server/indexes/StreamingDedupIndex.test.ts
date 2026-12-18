import { createScratch } from '@orkestrel/test/server'
import { computeMinHashSignature } from '@orkestrel/train'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createStreamingDedupIndex, StreamingDedupIndex } from '@src/server'

const disposers: Array<() => void> = []

describe('StreamingDedupIndex exact and near-duplicate classification', () => {
	afterEach(() => {
		while (disposers.length > 0) {
			disposers.pop()?.()
		}
	})

	it('detects exact content duplicates, near MinHash duplicates, claims unique ids, and closes idempotently', () => {
		const tmp = createScratch({ prefix: 'foundry-dedup-idx-' })
		disposers.push(() => tmp.destroy())

		const dbPath = join(tmp.path, 'streaming-dedup.sqlite')
		const dedup = createStreamingDedupIndex(dbPath)
		expect(dedup).toBeInstanceOf(StreamingDedupIndex)

		const baseText =
			'Consolidated balance sheet revenue and operating cash flow climbed steadily across regulated commercial banking segments during fiscal quarter four of the audited annual report period.'
		const nearText =
			'Consolidated balance sheet revenue and operating cash flow climbed steadily across regulated commercial banking segments during fiscal quarter four of the audited annual report cycle.'

		const sigA = computeMinHashSignature(baseText)
		const sigB = computeMinHashSignature(baseText)
		expect(sigA).toStrictEqual(sigB)

		expect(dedup.classify('1'.repeat(64), baseText, sigA)).toStrictEqual({ duplicate: false })
		expect(dedup.classify('1'.repeat(64), 'completely different filler words')).toStrictEqual({
			duplicate: true,
			cause: 'exact',
			detail: '1'.repeat(64),
		})
		expect(
			dedup.classify('2'.repeat(64), nearText, computeMinHashSignature(nearText)),
		).toStrictEqual({
			duplicate: true,
			cause: 'near',
			detail: 'row=1',
		})

		expect(dedup.claim('a'.repeat(64))).toBe(true)
		expect(dedup.claim('a'.repeat(64))).toBe(false)
		expect(dedup.exact).toBe(1)
		expect(dedup.near).toBe(1)

		dedup.close()
		dedup.close()
		expect(() => dedup.claim('b'.repeat(64))).toThrow(/not connected|closed/i)

		for (const badCtrl of ['', '   ', `bad\0dedup`, 'bad\ndedup', 'bad\u0085dedup']) {
			expect(() => createStreamingDedupIndex(badCtrl)).toThrow(
				/requires a non-empty SQLite path|control characters/i,
			)
		}
	})
})
