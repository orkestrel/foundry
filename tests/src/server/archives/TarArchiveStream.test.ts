import { collect } from '@orkestrel/test'
import { createScratch } from '@orkestrel/test/server'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createTarArchiveStream, TarArchiveStream, TarByteQueue } from '@src/server'
import { writeSyntheticTarGz } from '../../../setupServer.js'

const disposers: Array<() => void> = []

describe('TarArchiveStream incremental streaming TAR decoder', () => {
	afterEach(() => {
		while (disposers.length > 0) {
			disposers.pop()?.()
		}
	})

	it('validates path and options strictly and refuses double iteration', async () => {
		const tmp = createScratch({ prefix: 'foundry-tar-opt-' })
		disposers.push(() => tmp.destroy())

		const tgz = join(tmp.path, 'sample.tar.gz')
		writeSyntheticTarGz(tgz, [['a.txt', 'alpha']])

		expect(() => new TarArchiveStream('')).toThrow(/non-empty archive path/i)
		expect(() => createTarArchiveStream(tgz, { limits: { entries: 0 } })).toThrow(/limits/i)

		const stream = createTarArchiveStream(tgz, { queue: new TarByteQueue() })
		expect(stream).toBeInstanceOf(TarArchiveStream)
		const items = await collect(stream.iterate())
		expect(items).toHaveLength(1)
		expect(items[0]?.entry.path).toBe('a.txt')
		expect(Buffer.from(items[0]?.bytes ?? []).toString('utf8')).toBe('alpha')

		await expect(collect(stream.iterate())).rejects.toThrow(/cannot be iterated twice/i)
	})

	it('supports PAX and GNU longname headers while enforcing ratio and count bounds', async () => {
		const tmp = createScratch({ prefix: 'foundry-tar-modes-' })
		disposers.push(() => tmp.destroy())

		const paxPath = join(tmp.path, 'pax.tar.gz')
		writeSyntheticTarGz(paxPath, [['deep/nested/pax-entry.ndjson', 'pax payload']], { mode: 'pax' })
		const paxItems = await collect(createTarArchiveStream(paxPath).iterate())
		expect(paxItems[0]?.entry.path).toBe('deep/nested/pax-entry.ndjson')

		const gnuPath = join(tmp.path, 'gnu.tar.gz')
		const longName = `${'long-dir/'.repeat(12)}file.ndjson`
		writeSyntheticTarGz(gnuPath, [[longName, 'gnu payload']], { mode: 'gnu-longname' })
		const gnuItems = await collect(createTarArchiveStream(gnuPath).iterate())
		expect(gnuItems[0]?.entry.path).toBe(longName)

		const cappedPath = join(tmp.path, 'capped.tar.gz')
		writeSyntheticTarGz(cappedPath, [
			['one.txt', '1'],
			['two.txt', '2'],
		])
		await expect(
			collect(createTarArchiveStream(cappedPath, { limits: { entries: 1 } }).iterate()),
		).rejects.toThrow(/entries|limit/i)

		const bigTarPath = join(tmp.path, 'multi-chunk.tar.gz')
		const bigText = 'tar-stream-row-alpha-bravo-charlie\n'.repeat(6000)
		writeSyntheticTarGz(bigTarPath, [['sub/big.ndjson', bigText]])
		const listed = await collect(createTarArchiveStream(bigTarPath).entries())
		const expectedBytes = Buffer.byteLength(bigText, 'utf8')
		expect(listed.map((entry) => [entry.path, entry.bytes])).toStrictEqual([
			['sub/big.ndjson', { raw: expectedBytes, compressed: expectedBytes }],
		])

		const chunks = await collect(createTarArchiveStream(bigTarPath).stream({ chunk: 16_384 }))
		expect(chunks.length).toBeGreaterThan(4)
		expect(chunks.at(-1)?.done).toBe(true)
		expect(Buffer.concat(chunks.map((c) => Buffer.from(c.bytes))).toString('utf8')).toBe(bigText)
		await expect(collect(createTarArchiveStream(bigTarPath).stream({ chunk: 0 }))).rejects.toThrow(
			/chunk size/i,
		)
	})
})
