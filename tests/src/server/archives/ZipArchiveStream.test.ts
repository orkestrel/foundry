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
})
