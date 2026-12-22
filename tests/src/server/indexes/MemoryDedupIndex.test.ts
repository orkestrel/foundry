import { createScratch } from '@orkestrel/test/server'
import { computeMinHashSignature } from '@orkestrel/train'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { FOUNDRY_ZERO_DIGEST, FoundryError } from '@src/core'
import { createMemoryDedupIndex, createStreamingDedupIndex, MemoryDedupIndex } from '@src/server'
import { makeDeterministicSignature } from '../../../setupServer.js'

const disposers: Array<() => void> = []

describe('MemoryDedupIndex parity, thresholds, scaling, and validation', () => {
	afterEach(() => {
		while (disposers.length > 0) {
			disposers.pop()?.()
		}
	})

	it('matches StreamingDedupIndex across exact, near, 32-entry descending window, and first-seen order', () => {
		const tmp = createScratch({ prefix: 'foundry-mem-dedup-' })
		disposers.push(() => tmp.destroy())

		const mem = createMemoryDedupIndex({ capacity: 16 })
		const sql = createStreamingDedupIndex(join(tmp.path, 'ref-dedup.sqlite'))
		expect(mem).toBeInstanceOf(MemoryDedupIndex)
		disposers.push(() => mem.close())
		disposers.push(() => sql.close())

		const anchor = makeDeterministicSignature(1)
		const anchorDigest = '1'.repeat(64)
		expect(mem.classify(anchorDigest, '', anchor)).toStrictEqual(
			sql.classify(anchorDigest, '', anchor),
		)
		expect(mem.classify(anchorDigest, 'ignored text')).toStrictEqual(
			sql.classify(anchorDigest, 'ignored text'),
		)

		// Build 40 colliding-band rows (same first 4 words, distinct tail so non-duplicate vs each other)
		for (let i = 0; i < 40; i += 1) {
			const sig = new Uint32Array(64)
			sig[0] = anchor[0] ?? 0
			sig[1] = anchor[1] ?? 0
			sig[2] = anchor[2] ?? 0
			sig[3] = anchor[3] ?? 0
			for (let k = 4; k < 64; k += 1) {
				sig[k] = (i + 10) * 10_000 + k
			}
			const digest = (i + 100).toString(16).padStart(64, '0')
			expect(mem.classify(digest, '', sig)).toStrictEqual(sql.classify(digest, '', sig))
		}

		// A query matching anchor (row=1, now pushed beyond the 32 most-recent entries in band 0)
		// must behave identically in MemoryDedupIndex and StreamingDedupIndex.
		const oldProbeDigest = '2'.repeat(64)
		expect(mem.classify(oldProbeDigest, '', anchor, 0.85)).toStrictEqual(
			sql.classify(oldProbeDigest, '', anchor, 0.85),
		)

		// A query matching the newest colliding row (within 32 entries) must match identically.
		const recentSig = new Uint32Array(64)
		recentSig[0] = anchor[0] ?? 0
		recentSig[1] = anchor[1] ?? 0
		recentSig[2] = anchor[2] ?? 0
		recentSig[3] = anchor[3] ?? 0
		for (let k = 4; k < 64; k += 1) {
			recentSig[k] = (39 + 10) * 10_000 + k
		}
		const recentDigest = '3'.repeat(64)
		expect(mem.classify(recentDigest, '', recentSig, 0.85)).toStrictEqual(
			sql.classify(recentDigest, '', recentSig, 0.85),
		)

		// Check claim() for zero digest, normal 64-hex digest, and non-hex string.
		expect(mem.claim(FOUNDRY_ZERO_DIGEST)).toBe(sql.claim(FOUNDRY_ZERO_DIGEST))
		expect(mem.claim(FOUNDRY_ZERO_DIGEST)).toBe(sql.claim(FOUNDRY_ZERO_DIGEST))
		expect(mem.claim('non-hex-id')).toBe(sql.claim('non-hex-id'))
		expect(mem.claim('non-hex-id')).toBe(sql.claim('non-hex-id'))
		expect(mem.exact).toBe(sql.exact)
		expect(mem.near).toBe(sql.near)
	})

	it('respects threshold overrides (0.75 vs 0.85) and grows dynamically past 20000 signatures', () => {
		const mem = createMemoryDedupIndex({ capacity: 64 })
		disposers.push(() => mem.close())

		const base = new Uint32Array(64)
		for (let i = 0; i < 64; i += 1) base[i] = i + 1
		// 50/64 = 0.78125 similarity: kept at 0.85, duplicate at 0.75.
		const similar = new Uint32Array(64)
		for (let i = 0; i < 50; i += 1) similar[i] = i + 1
		for (let i = 50; i < 64; i += 1) similar[i] = 900 + i

		expect(mem.classify('a'.repeat(64), '', base, 0.85)).toStrictEqual({ duplicate: false })
		expect(mem.classify('b'.repeat(64), '', similar, 0.85)).toStrictEqual({ duplicate: false })
		expect(mem.classify('c'.repeat(64), '', similar, 0.75)).toMatchObject({
			duplicate: true,
			cause: 'near',
		})

		const grow = createMemoryDedupIndex({ capacity: 64 })
		disposers.push(() => grow.close())
		for (let i = 0; i < 20_000; i += 1) {
			const digest = (i + 1).toString(16).padStart(64, '0')
			const res = grow.classify(digest, '', makeDeterministicSignature(i))
			expect(res.duplicate).toBe(false)
		}
		expect(grow.exact).toBe(20_000)
		expect(grow.near).toBe(20_000)
		expect(grow.classify('1'.padStart(64, '0'), '')).toStrictEqual({
			duplicate: true,
			cause: 'exact',
			detail: '1'.padStart(64, '0'),
		})
	})

	it('validates thresholds, signature widths, and post-close access across both indexes', () => {
		const tmp = createScratch({ prefix: 'foundry-dedup-val-' })
		disposers.push(() => tmp.destroy())

		const mem = createMemoryDedupIndex({ bandWidth: 4 })
		const sql = createStreamingDedupIndex(join(tmp.path, 'val.sqlite'))
		disposers.push(() => mem.close())
		disposers.push(() => sql.close())

		const sampleSig = computeMinHashSignature('alpha beta gamma delta epsilon zeta eta theta')
		expect(mem.classify('0'.repeat(64), '', sampleSig)).toStrictEqual({ duplicate: false })
		expect(() => mem.classify('1'.repeat(64), '', new Uint32Array(32))).toThrow(FoundryError)
		expect(() => mem.classify('1'.repeat(64), '', new Uint32Array(2))).toThrow(FoundryError)
		for (const badThreshold of [-0.1, 1.1, Number.NaN]) {
			expect(() => mem.classify('2'.repeat(64), '', sampleSig, badThreshold)).toThrow(FoundryError)
			expect(() => sql.classify('2'.repeat(64), '', sampleSig, badThreshold)).toThrow(FoundryError)
		}

		expect(mem.transact(() => 42)).toBe(42)
		mem.close()
		mem.close()
		expect(() => mem.claim('3'.repeat(64))).toThrow(/closed/i)
		expect(() => mem.classify('3'.repeat(64), '', sampleSig)).toThrow(/closed/i)
	})
})
