import { collect } from '@orkestrel/test'
import { createScratch } from '@orkestrel/test/server'
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { isFoundryError } from '@src/core'
import { ArchiveReader, TarArchiveStream, ZipArchiveStream } from '@src/server'
import { writeSyntheticTarGz, writeSyntheticZip } from '../../../setupServer.js'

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
		const tmp = createScratch({ prefix: 'foundry-arch-ok-' })
		disposers.push(() => tmp.destroy())

		const reader = new ArchiveReader()

		const validZip = join(tmp.path, 'valid.zip')
		writeSyntheticZip(validZip, [['docs/a.txt', 'hello sovereign lake']])
		const extractedZip = await collect(reader.extract(validZip))
		expect(extractedZip.map((p) => [p.path, Buffer.from(p.bytes).toString('utf8')])).toStrictEqual([
			['docs/a.txt', 'hello sovereign lake'],
		])

		const zip64 = join(tmp.path, 'valid64.zip')
		writeSyntheticZip(zip64, [['deep/z64.txt', 'zip64 verified payload']], { zip64: true })
		const extractedZip64 = await collect(reader.extract(zip64))
		expect(
			extractedZip64.map((p) => [p.path, Buffer.from(p.bytes).toString('utf8')]),
		).toStrictEqual([['deep/z64.txt', 'zip64 verified payload']])

		const ustarTar = join(tmp.path, 'ustar.tar.gz')
		writeSyntheticTarGz(ustarTar, [['sub/b.txt', 'tar payload ok']])
		const ustarOut = await collect(reader.extract(ustarTar))
		expect(ustarOut.map((p) => [p.path, Buffer.from(p.bytes).toString('utf8')])).toStrictEqual([
			['sub/b.txt', 'tar payload ok'],
		])

		const paxLongPath = `nested/${'longdir/'.repeat(12)}entry.txt`
		const paxTar = join(tmp.path, 'pax.tar.gz')
		writeSyntheticTarGz(paxTar, [[paxLongPath, 'pax payload ok']], { mode: 'pax' })
		const paxOut = await collect(reader.extract(paxTar))
		expect(paxOut[0]?.path).toBe(paxLongPath)
		expect(Buffer.from(paxOut[0]?.bytes ?? []).toString('utf8')).toBe('pax payload ok')

		const gnuTar = join(tmp.path, 'gnu.tar.gz')
		writeSyntheticTarGz(gnuTar, [[paxLongPath, 'gnu payload ok']], { mode: 'gnu-longname' })
		const gnuOut = await collect(reader.extract(gnuTar))
		expect(gnuOut[0]?.path).toBe(paxLongPath)
		expect(Buffer.from(gnuOut[0]?.bytes ?? []).toString('utf8')).toBe('gnu payload ok')

		const largeTar = join(tmp.path, 'large.tar.gz')
		const largePayload = 'sovereign-chunk-'.repeat(12_000)
		writeSyntheticTarGz(largeTar, [['large/payload.txt', largePayload]])
		const largeOut = await collect(reader.extract(largeTar))
		expect(largeOut).toHaveLength(1)
		expect(Buffer.from(largeOut[0]?.bytes ?? []).toString('utf8')).toBe(largePayload)
	})

	it('rejects path traversal, CRC-32 mismatches, tar header corruption, and entry bomb bounds', async () => {
		const tmp = createScratch({ prefix: 'foundry-arch-bad-' })
		disposers.push(() => tmp.destroy())

		const reader = new ArchiveReader({ limits: { entry: 1024 } })

		const unsafeZip = join(tmp.path, 'unsafe.zip')
		writeSyntheticZip(unsafeZip, [['../../etc/passwd', 'blocked']])
		await expect(reader.list(unsafeZip)).rejects.toThrow(/unsafe archive path/i)

		const badCrcZip = join(tmp.path, 'badcrc.zip')
		writeSyntheticZip(badCrcZip, [['docs/a.txt', 'hello sovereign lake']], { corruptCrc: true })
		await expect(collect(reader.extract(badCrcZip))).rejects.toThrow(/CRC-32 mismatch/i)

		const bombHeaderZip = join(tmp.path, 'bombhdr.zip')
		writeSyntheticZip(bombHeaderZip, [['docs/a.txt', 'tiny']], {
			headerOverride: { rawBytes: 999_999 },
		})
		await expect(collect(reader.extract(bombHeaderZip))).rejects.toThrow(/exceeds maxEntryBytes/i)

		const badChecksumTar = join(tmp.path, 'badtar.tar.gz')
		writeSyntheticTarGz(badChecksumTar, [['docs/b.txt', 'tar text']], { corruptChecksum: true })
		await expect(reader.list(badChecksumTar)).rejects.toThrow(
			/Malformed or checksum-invalid tar header block/i,
		)

		const bigTar = join(tmp.path, 'big.tar.gz')
		writeSyntheticTarGz(bigTar, [['docs/big.txt', 'a'.repeat(2048)]])
		await expect(collect(reader.extract(bigTar))).rejects.toThrow(/exceeds size cap/i)

		const encryptedZip = join(tmp.path, 'enc.zip')
		writeSyntheticZip(encryptedZip, [['docs/secret.txt', 'encrypted bytes']], { encrypted: true })
		await expect(collect(new ArchiveReader().extract(encryptedZip))).rejects.toThrow(
			/encrypted ZIP archive entry/i,
		)

		const validTarGz = join(tmp.path, 'crc-check.tar.gz')
		writeSyntheticTarGz(validTarGz, [['docs/a.txt', 'ok']])
		const rawGz = Buffer.from(readFileSync(validTarGz))
		rawGz[rawGz.length - 6] = (rawGz[rawGz.length - 6] ?? 0) ^ 0xff
		writeFileSync(validTarGz, rawGz)
		await expect(collect(new ArchiveReader().extract(validTarGz))).rejects.toThrow(
			/Failed streaming tar archive/i,
		)
	})

	it('streams multi-chunk DEFLATE ZIP and tar.gz payloads in O(1) chunks and aborts mid-stream bombs or corrupt CRCs', async () => {
		const tmp = createScratch({ prefix: 'foundry-arch-stream-' })
		disposers.push(() => tmp.destroy())

		const largePayload = Array.from(
			{ length: 4000 },
			(_, idx) => `row-${String(idx)}-${((idx * 2654435761) >>> 0).toString(16)}\n`,
		).join('')
		const streamZip = join(tmp.path, 'stream.zip')
		const streamTar = join(tmp.path, 'stream.tar.gz')
		writeSyntheticZip(streamZip, [['large/data.jsonl', largePayload]])
		writeSyntheticTarGz(streamTar, [['large/data.jsonl', largePayload]])

		const reader = new ArchiveReader()
		const zipChunks = await collect(reader.stream(streamZip, { chunk: 16_384 }))
		expect(zipChunks.length).toBeGreaterThan(4)
		expect(zipChunks.at(-1)?.done).toBe(true)
		for (const c of zipChunks) {
			expect(c.path).toBe('large/data.jsonl')
			expect(c.bytes.byteLength).toBeLessThanOrEqual(16_384)
		}
		expect(Buffer.concat(zipChunks.map((c) => Buffer.from(c.bytes))).toString('utf8')).toBe(
			largePayload,
		)

		const tarChunks = await collect(reader.stream(streamTar, { chunk: 16_384 }))
		expect(tarChunks.length).toBeGreaterThan(4)
		expect(tarChunks.at(-1)?.done).toBe(true)
		expect(Buffer.concat(tarChunks.map((c) => Buffer.from(c.bytes))).toString('utf8')).toBe(
			largePayload,
		)

		const badZip = join(tmp.path, 'bad-stream.zip')
		writeSyntheticZip(badZip, [['docs/a.txt', largePayload]], { corruptCrc: true })
		await expect(collect(reader.stream(badZip, { chunk: 16_384 }))).rejects.toThrow(
			/CRC-32 mismatch/i,
		)

		const bombZip = join(tmp.path, 'bomb-stream.zip')
		writeSyntheticZip(bombZip, [['docs/bomb.txt', 'B'.repeat(250_000)]])
		const tinyReader = new ArchiveReader({
			limits: { entry: 65_536, total: 131_072, ratio: 10_000 },
		})
		await expect(collect(tinyReader.stream(bombZip, { chunk: 16_384 }))).rejects.toThrow(
			/exceeds maxEntryBytes|total extracted bytes exceeded cap/i,
		)

		const forgedStreamBombZip = join(tmp.path, 'forged-stream-bomb.zip')
		writeSyntheticZip(forgedStreamBombZip, [['docs/forged.txt', largePayload]], {
			headerOverride: { rawBytes: 512 },
		})
		await expect(collect(reader.stream(forgedStreamBombZip, { chunk: 16_384 }))).rejects.toThrow(
			/exceeds maxEntryBytes or declared size/i,
		)
	})

	it('wraps corrupt deflate errors in FoundryError ARCHIVE', async () => {
		const tmp = createScratch({ prefix: 'foundry-arch-corrupt-' })
		disposers.push(() => tmp.destroy())

		const reader = new ArchiveReader()
		const corruptDeflateZip = join(tmp.path, 'corrupt-deflate.zip')
		writeSyntheticZip(
			corruptDeflateZip,
			[['docs/corrupt.txt', 'Audited ZIP payload content for deflate error wrapping check.']],
			{ method: 8 },
		)
		const zipBytes = readFileSync(corruptDeflateZip)
		zipBytes[55] = (zipBytes[55] ?? 0) ^ 0xff
		writeFileSync(corruptDeflateZip, zipBytes)
		const corruptOutcome = await collect(reader.extract(corruptDeflateZip)).catch(
			(error: unknown) => error,
		)
		expect(isFoundryError(corruptOutcome) && corruptOutcome.code).toBe('ARCHIVE')

		// Missing and directory ZIP paths wrap platform errors into FoundryError ARCHIVE
		const missingZip = new ZipArchiveStream(join(tmp.path, 'does-not-exist.zip'))
		for (const op of [
			collect(missingZip.entries()),
			collect(missingZip.iterate()),
			collect(missingZip.stream()),
		]) {
			const missingErr = await op.catch((error: unknown) => error)
			expect(isFoundryError(missingErr) && missingErr.code).toBe('ARCHIVE')
		}
		const dirZip = new ZipArchiveStream(tmp.path)
		for (const op of [
			collect(dirZip.entries()),
			collect(dirZip.iterate()),
			collect(dirZip.stream()),
		]) {
			const dirErr = await op.catch((error: unknown) => error)
			expect(isFoundryError(dirErr) && dirErr.code).toBe('ARCHIVE')
		}

		for (const invalidPath of ['', '   ', `bad${String.fromCharCode(0)}path.zip`]) {
			expect(() => new ZipArchiveStream(invalidPath)).toThrow(/non-empty archive path/i)

			const invalidReader = new ArchiveReader()
			for (const op of [
				invalidReader.list(invalidPath),
				collect(invalidReader.extract(invalidPath)),
				collect(invalidReader.stream(invalidPath)),
			]) {
				const readerErr = await op.catch((error: unknown) => error)
				expect(isFoundryError(readerErr) && readerErr.code).toBe('ARCHIVE')
			}
		}

		// Stage 3 R15 regressions: symlinked archive ancestor refuses ArchiveReader, ZipArchiveStream, and TarArchiveStream
		const realArchDir = join(tmp.path, 'real-arch')
		const symArchDir = join(tmp.path, 'sym-arch')
		mkdirSync(realArchDir, { recursive: true })
		symlinkSync(realArchDir, symArchDir, process.platform === 'win32' ? 'junction' : 'dir')

		const realZip = join(realArchDir, 'sample.zip')
		writeSyntheticZip(realZip, [['docs/a.txt', 'hello zip']])
		const realTar = join(realArchDir, 'sample.tar.gz')
		writeSyntheticTarGz(realTar, [['docs/b.txt', 'hello tar']])

		const symZip = join(symArchDir, 'sample.zip')
		const symTar = join(symArchDir, 'sample.tar.gz')
		const symReader = new ArchiveReader()
		const symZipStream = new ZipArchiveStream(symZip)
		const symTarStream = new TarArchiveStream(symTar)
		for (const op of [
			symReader.list(symZip),
			collect(symReader.extract(symZip)),
			collect(symReader.stream(symZip)),
			symReader.list(symTar),
			collect(symReader.extract(symTar)),
			collect(symReader.stream(symTar)),
			collect(symZipStream.entries()),
			collect(symZipStream.iterate()),
			collect(symZipStream.stream()),
			collect(symTarStream.entries()),
			collect(symTarStream.iterate()),
			collect(symTarStream.stream()),
		]) {
			const symErr = await op.catch((error: unknown) => error)
			expect(isFoundryError(symErr) && symErr.code).toBe('ARCHIVE')
		}

		// Stage 3 R20: blank and C0/C1 control characters reject in ArchiveReader, ZipArchiveStream, TarArchiveStream
		for (const badCtrl of ['', '   ', `bad\0arch.zip`, 'bad\narch.zip', 'bad\u0085arch.zip']) {
			expect(() => new ZipArchiveStream(badCtrl)).toThrow(
				/requires a non-empty|control characters/i,
			)
			expect(() => new TarArchiveStream(badCtrl)).toThrow(
				/requires a non-empty|control characters/i,
			)
			const rErr = await new ArchiveReader().list(badCtrl).catch((err: unknown) => err)
			expect(isFoundryError(rErr) && rErr.code).toBe('ARCHIVE')
		}
	})
})
