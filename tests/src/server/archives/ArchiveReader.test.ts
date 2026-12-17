import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ArchiveReader } from '@src/server'
import {
	collectAsyncItems,
	createServerScratchDir,
	writeSyntheticTarGz,
	writeSyntheticZip,
} from '../../../setupServer.js'

const disposers: Array<() => void> = []

describe('ArchiveReader safe ZIP, ZIP64, and TAR.GZ streaming', () => {
	afterEach(() => {
		while (disposers.length > 0) {
			disposers.pop()?.()
		}
	})

	it('validates limits constructor options via resolveOptions', () => {
		expect(() => new ArchiveReader({ limits: { entries: 0 } })).toThrow(/limits/i)
		expect(() => new ArchiveReader({ limits: { ratio: 0 } })).toThrow(/limits/i)
		const reader = new ArchiveReader({
			limits: { entries: 10, entry: 4096, total: 8192, ratio: 50 },
		})
		expect(typeof reader.list).toBe('function')
	})

	it('streams valid ZIP, ZIP64, PAX tar.gz, and GNU LongName tar.gz archives safely', async () => {
		const tmp = createServerScratchDir('foundry-arch-ok-')
		disposers.push(() => tmp.dispose())

		const reader = new ArchiveReader()

		const validZip = join(tmp.path, 'valid.zip')
		writeSyntheticZip(validZip, [['docs/a.txt', 'hello sovereign lake']])
		const extractedZip = await collectAsyncItems(reader.extract(validZip))
		expect(extractedZip.map((p) => [p.path, Buffer.from(p.bytes).toString('utf8')])).toStrictEqual([
			['docs/a.txt', 'hello sovereign lake'],
		])

		const zip64 = join(tmp.path, 'valid64.zip')
		writeSyntheticZip(zip64, [['deep/z64.txt', 'zip64 verified payload']], { zip64: true })
		const extractedZip64 = await collectAsyncItems(reader.extract(zip64))
		expect(
			extractedZip64.map((p) => [p.path, Buffer.from(p.bytes).toString('utf8')]),
		).toStrictEqual([['deep/z64.txt', 'zip64 verified payload']])

		const ustarTar = join(tmp.path, 'ustar.tar.gz')
		writeSyntheticTarGz(ustarTar, [['sub/b.txt', 'tar payload ok']])
		const ustarOut = await collectAsyncItems(reader.extract(ustarTar))
		expect(ustarOut.map((p) => [p.path, Buffer.from(p.bytes).toString('utf8')])).toStrictEqual([
			['sub/b.txt', 'tar payload ok'],
		])

		const paxLongPath = `nested/${'longdir/'.repeat(12)}entry.txt`
		const paxTar = join(tmp.path, 'pax.tar.gz')
		writeSyntheticTarGz(paxTar, [[paxLongPath, 'pax payload ok']], { mode: 'pax' })
		const paxOut = await collectAsyncItems(reader.extract(paxTar))
		expect(paxOut[0]?.path).toBe(paxLongPath)
		expect(Buffer.from(paxOut[0]?.bytes ?? []).toString('utf8')).toBe('pax payload ok')

		const gnuTar = join(tmp.path, 'gnu.tar.gz')
		writeSyntheticTarGz(gnuTar, [[paxLongPath, 'gnu payload ok']], { mode: 'gnu-longname' })
		const gnuOut = await collectAsyncItems(reader.extract(gnuTar))
		expect(gnuOut[0]?.path).toBe(paxLongPath)
		expect(Buffer.from(gnuOut[0]?.bytes ?? []).toString('utf8')).toBe('gnu payload ok')

		const largeTar = join(tmp.path, 'large.tar.gz')
		const largePayload = 'sovereign-chunk-'.repeat(12_000)
		writeSyntheticTarGz(largeTar, [['large/payload.txt', largePayload]])
		const largeOut = await collectAsyncItems(reader.extract(largeTar))
		expect(largeOut).toHaveLength(1)
		expect(Buffer.from(largeOut[0]?.bytes ?? []).toString('utf8')).toBe(largePayload)
	})

	it('rejects path traversal, CRC-32 mismatches, tar header corruption, and entry bomb bounds', async () => {
		const tmp = createServerScratchDir('foundry-arch-bad-')
		disposers.push(() => tmp.dispose())

		const reader = new ArchiveReader({ limits: { entry: 1024 } })

		const unsafeZip = join(tmp.path, 'unsafe.zip')
		writeSyntheticZip(unsafeZip, [['../../etc/passwd', 'blocked']])
		await expect(reader.list(unsafeZip)).rejects.toThrow(/unsafe archive path/i)

		const badCrcZip = join(tmp.path, 'badcrc.zip')
		writeSyntheticZip(badCrcZip, [['docs/a.txt', 'hello sovereign lake']], { corruptCrc: true })
		await expect(collectAsyncItems(reader.extract(badCrcZip))).rejects.toThrow(/CRC-32 mismatch/i)

		const bombHeaderZip = join(tmp.path, 'bombhdr.zip')
		writeSyntheticZip(bombHeaderZip, [['docs/a.txt', 'tiny']], {
			headerOverride: { rawBytes: 999_999 },
		})
		await expect(collectAsyncItems(reader.extract(bombHeaderZip))).rejects.toThrow(
			/exceeds maxEntryBytes/i,
		)

		const badChecksumTar = join(tmp.path, 'badtar.tar.gz')
		writeSyntheticTarGz(badChecksumTar, [['docs/b.txt', 'tar text']], { corruptChecksum: true })
		await expect(reader.list(badChecksumTar)).rejects.toThrow(/checksum verification failed/i)

		const bigTar = join(tmp.path, 'big.tar.gz')
		writeSyntheticTarGz(bigTar, [['docs/big.txt', 'a'.repeat(2048)]])
		await expect(collectAsyncItems(reader.extract(bigTar))).rejects.toThrow(/exceeds size cap/i)

		const encryptedZip = join(tmp.path, 'enc.zip')
		writeSyntheticZip(encryptedZip, [['docs/secret.txt', 'encrypted bytes']], { encrypted: true })
		await expect(collectAsyncItems(new ArchiveReader().extract(encryptedZip))).rejects.toThrow(
			/encrypted ZIP archive entry/i,
		)

		const validTarGz = join(tmp.path, 'crc-check.tar.gz')
		writeSyntheticTarGz(validTarGz, [['docs/a.txt', 'ok']])
		const rawGz = Buffer.from(readFileSync(validTarGz))
		rawGz[rawGz.length - 6] = (rawGz[rawGz.length - 6] ?? 0) ^ 0xff
		writeFileSync(validTarGz, rawGz)
		await expect(collectAsyncItems(new ArchiveReader().extract(validTarGz))).rejects.toThrow(
			/Failed streaming tar archive/i,
		)
	})
})
