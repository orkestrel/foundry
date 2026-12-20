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

		// Global PAX size must not corrupt GNU 'L' longname metadata headers, and malformed PAX sizes fail closed
		const longnameGlobalPath = join(tmp.path, 'pax-global-longname.tar.gz')
		const paxGlobalSize = Buffer.from('10 size=4\n', 'utf8')
		const paxGlobalSizePad = Buffer.alloc(512, 0)
		paxGlobalSize.copy(paxGlobalSizePad, 0)
		const longPath = Buffer.from('nested/longdir/item.txt\0', 'utf8')
		const longPathPad = Buffer.alloc(512, 0)
		longPath.copy(longPathPad, 0)
		const targetBody = Buffer.from('hello', 'utf8')
		const targetPad = Buffer.alloc(512, 0)
		targetBody.copy(targetPad, 0)
		writeFileSync(
			longnameGlobalPath,
			gzipSync(
				Buffer.concat([
					buildTarFrame('./PaxHeaders/global', paxGlobalSize, 'g', false),
					paxGlobalSizePad,
					buildTarFrame('././@LongLink', longPath, 'L', false),
					longPathPad,
					buildTarFrame('truncated.txt', targetBody, '0', false),
					targetPad,
					Buffer.alloc(1024, 0),
				]),
			),
		)
		const longItems = await collect(createTarArchiveStream(longnameGlobalPath).iterate())
		expect(longItems.map((item) => item.entry.path)).toStrictEqual(['nested/longdir/item.txt'])
		expect(Buffer.from(longItems[0]?.bytes ?? []).toString('utf8')).toBe('hell')

		for (const badSizeAttr of ['11 size=-5\n', '12 size=abc\n']) {
			const badPaxPath = join(tmp.path, `bad-pax-${badSizeAttr.length}.tar.gz`)
			const paxRec = Buffer.from(badSizeAttr, 'utf8')
			const paxPad = Buffer.alloc(512, 0)
			paxRec.copy(paxPad, 0)
			writeFileSync(
				badPaxPath,
				gzipSync(
					Buffer.concat([
						buildTarFrame('./PaxHeaders/entry', paxRec, 'x', false),
						paxPad,
						buildTarFrame('entry.txt', targetBody, '0', false),
						targetPad,
						Buffer.alloc(1024, 0),
					]),
				),
			)
			await expect(collect(createTarArchiveStream(badPaxPath).iterate())).rejects.toThrow(
				/Malformed PAX size/i,
			)
		}
	})

	it('isolates yielded TAR entry buffers so mutating a large entry never exposes or corrupts a following PAX entry', async () => {
		const tmp = createScratch({ prefix: 'foundry-tar-isolate-' })
		disposers.push(() => tmp.destroy())

		const entry1Text = 't'.repeat(12_000)
		const secretMarker = 'SECRET-PAX-SLAB-LEAK-MARKER-9F3C'
		const secretText = `${secretMarker}-payload-`.repeat(12)
		const secretBytes = Buffer.from(secretMarker, 'utf8')
		const tarPath = join(tmp.path, 'isolated-pax.tar.gz')
		writeSyntheticTarGz(
			tarPath,
			[
				['first.bin', entry1Text],
				['nested/pax-secret.txt', secretText],
			],
			{ mode: 'pax' },
		)

		const entry1Buffers: ArrayBufferLike[] = []
		const entry2Chunks: Buffer[] = []
		const stats = { entry1Bytes: 0 }
		for await (const item of createTarArchiveStream(tarPath).iterate()) {
			const bytes = item.bytes ?? new Uint8Array(0)
			const isFirst = item.entry.path === 'first.bin'
			const isSecond = item.entry.path === 'nested/pax-secret.txt'
			stats.entry1Bytes += isFirst ? bytes.byteLength : 0
			entry1Buffers.push(...(isFirst ? [bytes.buffer] : []))
			entry2Chunks.push(...(isSecond ? [Buffer.from(bytes)] : []))
			for (let idx = 0; item.entry.path === 'first.bin' && idx < bytes.byteLength; idx += 1) {
				bytes[idx] = 0xff
			}
		}

		expect(stats.entry1Bytes).toBe(12_000)
		expect(entry1Buffers).toHaveLength(1)
		expect(Buffer.concat(entry2Chunks).toString('utf8')).toBe(secretText)
		for (const backing of entry1Buffers) {
			expect(Buffer.from(backing).includes(secretBytes)).toBe(false)
		}
	})
})
