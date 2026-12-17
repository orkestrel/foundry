import { createScratch } from '@orkestrel/test/server'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createShardSegment, ShardSegment } from '@src/server'

const disposers: Array<() => void> = []

describe('ShardSegment single active file handle lifecycle', () => {
	afterEach(() => {
		while (disposers.length > 0) {
			disposers.pop()?.()
		}
	})

	it('validates constructor options strictly without unsafe defaults', () => {
		const tmp = createScratch({ prefix: 'foundry-seg-opt-' })
		disposers.push(() => tmp.destroy())

		expect(() => createShardSegment({ directory: '', prefix: 'sov', index: 0 })).toThrow(
			/directory/i,
		)
		expect(() => createShardSegment({ directory: tmp.path, prefix: '../bad', index: 0 })).toThrow(
			/prefix/i,
		)
		expect(() => createShardSegment({ directory: tmp.path, prefix: 'sov', index: -1 })).toThrow(
			/index/i,
		)
	})

	it('appends bytes, returns 1-based line and byte offsets, hashes incrementally, and guards close', () => {
		const tmp = createScratch({ prefix: 'foundry-seg-run-' })
		disposers.push(() => tmp.destroy())

		const dir = join(tmp.path, 'shards')
		mkdirSync(dir, { recursive: true })

		const seg = createShardSegment({ directory: dir, prefix: 'sovereign-v1', index: 3 })
		expect(seg).toBeInstanceOf(ShardSegment)
		expect(seg.id).toBe('sovereign-v1-00003')
		expect(seg.filename).toBe('sovereign-v1-00003.jsonl')
		expect(seg.closed).toBe(false)

		const lineA = Buffer.from('{"a":1}\n', 'utf8')
		const lineB = Buffer.from('{"b":22}\n', 'utf8')
		expect(seg.append(lineA)).toStrictEqual({ line: 1, offset: 0 })
		expect(seg.append(lineB)).toStrictEqual({ line: 2, offset: lineA.length })
		expect(seg.rows).toBe(2)
		expect(seg.bytes).toBe(lineA.length + lineB.length)

		seg.close()
		seg.close()
		expect(seg.closed).toBe(true)

		expect(() => seg.append(Buffer.from('{"c":3}\n', 'utf8'))).toThrow(/closed shard segment/i)

		const expectedHash = createHash('sha256').update(readFileSync(seg.staging)).digest('hex')
		expect(seg.digest()).toBe(expectedHash)
	})
})
