import { collect } from '@orkestrel/test'
import { createScratch } from '@orkestrel/test/server'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import { createTarArchiveStream, TarArchiveStream, TarByteQueue } from '@src/server'
import { buildTarFrame, writeSyntheticTarGz } from '../../../setupServer.js'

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

		const tinyChunks = await collect(createTarArchiveStream(paxPath).stream({ chunk: 1 }))
		expect(Buffer.concat(tinyChunks.map((c) => Buffer.from(c.bytes))).toString('utf8')).toBe(
			'pax payload',
		)
		const subMinChunks = await collect(createTarArchiveStream(paxPath).stream({ chunk: 32 }))
		expect(Buffer.concat(subMinChunks.map((c) => Buffer.from(c.bytes))).toString('utf8')).toBe(
			'pax payload',
		)

		// Missing end-of-archive zero blocks must fail closed
		const noEndPath = join(tmp.path, 'missing-eof.tar.gz')
		const rawEntry = Buffer.from('hello', 'utf8')
		const paddedEntry = Buffer.alloc(512, 0)
		rawEntry.copy(paddedEntry, 0)
		writeFileSync(
			noEndPath,
			gzipSync(Buffer.concat([buildTarFrame('hello.txt', rawEntry, '0', false), paddedEntry])),
		)
		await expect(collect(createTarArchiveStream(noEndPath).iterate())).rejects.toThrow(
			/end-of-archive zero blocks/i,
		)

		// Sequential global PAX ('g') headers merge keys per POSIX.1-2001
		const mergedGlobalPath = join(tmp.path, 'merged-global-pax.tar.gz')
		const paxOne = Buffer.from('23 path=global/hit.txt\n', 'utf8')
		const paxOnePad = Buffer.alloc(Math.ceil(paxOne.length / 512) * 512, 0)
		paxOne.copy(paxOnePad, 0)
		const paxTwo = Buffer.from('19 comment=ignored\n', 'utf8')
		const paxTwoPad = Buffer.alloc(Math.ceil(paxTwo.length / 512) * 512, 0)
		paxTwo.copy(paxTwoPad, 0)
		const entryBody = Buffer.from('ok', 'utf8')
		const entryPad = Buffer.alloc(512, 0)
		entryBody.copy(entryPad, 0)
		writeFileSync(
			mergedGlobalPath,
			gzipSync(
				Buffer.concat([
					buildTarFrame('./PaxHeaders/global', paxOne, 'g', false),
					paxOnePad,
					buildTarFrame('./PaxHeaders/global', paxTwo, 'g', false),
					paxTwoPad,
					buildTarFrame('fallback.txt', entryBody, '0', false),
					entryPad,
					Buffer.alloc(1024, 0),
				]),
			),
		)
		const mergedItems = await collect(createTarArchiveStream(mergedGlobalPath).iterate())
		expect(mergedItems.map((item) => item.entry.path)).toStrictEqual(['global/hit.txt'])
	})
})
