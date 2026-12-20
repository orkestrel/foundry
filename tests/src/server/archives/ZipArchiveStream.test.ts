import { collect } from '@orkestrel/test'
import { createScratch } from '@orkestrel/test/server'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createZipArchiveStream, ZipArchiveStream } from '@src/server'
import { writeSyntheticZip } from '../../../setupServer.js'

const disposers: Array<() => void> = []

describe('ZipArchiveStream bounded streaming ZIP decoder', () => {
	afterEach(() => {
		while (disposers.length > 0) {
			disposers.pop()?.()
		}
	})

	it('validates path and options strictly and refuses double iteration', async () => {
		const tmp = createScratch({ prefix: 'foundry-zip-opt-' })
		disposers.push(() => tmp.destroy())

		const zipPath = join(tmp.path, 'sample.zip')
		writeSyntheticZip(zipPath, [
			['alpha.txt', 'alpha'],
			['empty.txt', ''],
		])

		expect(() => new ZipArchiveStream('')).toThrow(/non-empty archive path/i)
		expect(() => createZipArchiveStream(zipPath, { limits: { entries: 0 } })).toThrow(/limits/i)

		const listedStream = createZipArchiveStream(zipPath)
		expect(listedStream).toBeInstanceOf(ZipArchiveStream)
		const entries = await collect(listedStream.entries())
		expect(entries.map((entry) => entry.path)).toStrictEqual(['alpha.txt', 'empty.txt'])
		await expect(collect(listedStream.entries())).rejects.toThrow(/cannot be iterated twice/i)

		const iterateStream = createZipArchiveStream(zipPath)
		const items = await collect(iterateStream.iterate())
		expect(
			items.map((item) => [item.path, Buffer.from(item.bytes).toString('utf8')]),
		).toStrictEqual([
			['alpha.txt', 'alpha'],
			['empty.txt', ''],
		])
		await expect(collect(iterateStream.iterate())).rejects.toThrow(/cannot be iterated twice/i)
	})

	it('streams multi-chunk payloads at tiny chunk sizes and refuses corrupted archives', async () => {
		const tmp = createScratch({ prefix: 'foundry-zip-run-' })
		disposers.push(() => tmp.destroy())

		const zipPath = join(tmp.path, 'multi.zip')
		const text = 'zip-stream-row-alpha-bravo\n'.repeat(120)
		writeSyntheticZip(zipPath, [['sub/big.ndjson', text]])

		const tinyChunks = await collect(createZipArchiveStream(zipPath).stream({ chunk: 1 }))
		expect(tinyChunks.length).toBeGreaterThan(100)
		expect(tinyChunks.at(-1)?.done).toBe(true)
		expect(
			Buffer.concat(tinyChunks.map((chunk) => Buffer.from(chunk.bytes))).toString('utf8'),
		).toBe(text)

		const midChunks = await collect(createZipArchiveStream(zipPath).stream({ chunk: 64 }))
		expect(Buffer.concat(midChunks.map((chunk) => Buffer.from(chunk.bytes))).toString('utf8')).toBe(
			text,
		)
		await expect(collect(createZipArchiveStream(zipPath).stream({ chunk: 0 }))).rejects.toThrow(
			/chunk size/i,
		)

		const badCrc = join(tmp.path, 'bad-crc.zip')
		writeSyntheticZip(badCrc, [['a.txt', 'payload']], { corruptCrc: true })
		await expect(collect(createZipArchiveStream(badCrc).iterate())).rejects.toThrow(/CRC-32/i)
		await expect(collect(createZipArchiveStream(badCrc).stream())).rejects.toThrow(/CRC-32/i)

		const traversal = join(tmp.path, 'traversal.zip')
		writeSyntheticZip(traversal, [['../escape.txt', 'evil']])
		await expect(collect(createZipArchiveStream(traversal).entries())).rejects.toThrow(
			/Refused unsafe/i,
		)
	})

	it('isolates yielded entry chunks so mutating entry 1 bytes in place never corrupts entry 2', async () => {
		const tmp = createScratch({ prefix: 'foundry-zip-isolate-' })
		disposers.push(() => tmp.destroy())

		const entry1Text = 'first-entry-block-'.repeat(700)
		const secretMarker = 'second-entry-sentinel-payload-'
		const entry2Text = secretMarker.repeat(40)
		const secretBytes = Buffer.from(secretMarker, 'utf8')
		const expectedEntry2 = Buffer.from(entry2Text, 'utf8')
		const zipPath = join(tmp.path, 'two-entries.zip')
		writeSyntheticZip(zipPath, [
			['first.bin', entry1Text],
			['second.bin', entry2Text],
		])

		const stats = { entry1Bytes: 0 }
		const entry1Buffers: ArrayBufferLike[] = []
		const entry2Chunks: Buffer[] = []
		for await (const chunk of createZipArchiveStream(zipPath).stream()) {
			stats.entry1Bytes += chunk.path === 'first.bin' ? chunk.bytes.byteLength : 0
			entry1Buffers.push(
				...(chunk.path === 'first.bin' && chunk.bytes.byteLength > 0 ? [chunk.bytes.buffer] : []),
			)
			entry2Chunks.push(
				...(chunk.path === 'second.bin' && chunk.bytes.byteLength > 0
					? [Buffer.from(chunk.bytes)]
					: []),
			)
			for (let idx = 0; chunk.path === 'first.bin' && idx < chunk.bytes.byteLength; idx += 1) {
				chunk.bytes[idx] = 0xff
			}
		}

		expect(stats.entry1Bytes).toBeGreaterThanOrEqual(12_000)
		expect(stats.entry1Bytes).toBe(Buffer.byteLength(entry1Text, 'utf8'))
		expect(entry1Buffers.length).toBeGreaterThan(0)
		expect(Buffer.concat(entry2Chunks).equals(expectedEntry2)).toBe(true)
		for (const backing of entry1Buffers) {
			expect(Buffer.from(backing).includes(secretBytes)).toBe(false)
		}
	})
})
