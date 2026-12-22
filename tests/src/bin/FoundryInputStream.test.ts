import { collect } from '@orkestrel/test'
import { createScratch } from '@orkestrel/test/server'
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import { createFoundryInputStream } from '../../../src/bin/factories.js'
import { FoundryInputStream } from '../../../src/bin/FoundryInputStream.js'
import {
	buildRawLakeInputFixture,
	writeSyntheticTarGz,
	writeSyntheticZip,
} from '../../setupServer.js'

const disposers: Array<() => void> = []

describe('FoundryInputStream bounded streaming input decoder', () => {
	afterEach(() => {
		while (disposers.length > 0) {
			disposers.pop()?.()
		}
	})

	it('validates paths, chunk option bounds, unsupported extensions, and double iteration', async () => {
		const tmp = createScratch({ prefix: 'foundry-in-opt-' })
		disposers.push(() => tmp.destroy())

		expect(() => new FoundryInputStream('')).toThrow(/non-empty path/i)
		expect(() => new FoundryInputStream('   ')).toThrow(/non-empty path/i)
		expect(() => createFoundryInputStream('a.jsonl', { chunk: 0 })).toThrow(/chunk/i)

		const unsupported = join(tmp.path, 'bad.csv')
		writeFileSync(unsupported, 'a,b\n1,2\n', 'utf8')
		await expect(collect(createFoundryInputStream(unsupported).iterate())).rejects.toThrow(
			/Unsupported input file/i,
		)
		await expect(
			collect(createFoundryInputStream(join(tmp.path, 'missing.jsonl')).iterate()),
		).rejects.toThrow(/Missing input file/i)

		const ndjsonPath = join(tmp.path, 'one.ndjson')
		writeFileSync(
			ndjsonPath,
			`${JSON.stringify(buildRawLakeInputFixture({ key: 'one' }))}\n`,
			'utf8',
		)
		const stream = createFoundryInputStream(ndjsonPath)
		expect(stream).toBeInstanceOf(FoundryInputStream)
		expect(await collect(stream.iterate())).toHaveLength(1)
		await expect(collect(stream.iterate())).rejects.toThrow(/cannot be iterated twice/i)
	})

	it('streams multi-chunk NDJSON with accurate 1-based line numbers and rejects malformed lines', async () => {
		const tmp = createScratch({ prefix: 'foundry-in-ndjson-' })
		disposers.push(() => tmp.destroy())

		const rowA = buildRawLakeInputFixture({ key: 'row-a' })
		const rowB = buildRawLakeInputFixture({ key: 'row-b' })
		const ndjsonPath = join(tmp.path, 'multi.ndjson')
		writeFileSync(ndjsonPath, `${JSON.stringify(rowA)}\n\n${JSON.stringify(rowB)}\n`, 'utf8')

		const rows = await collect(createFoundryInputStream(ndjsonPath, { chunk: 64 }).iterate())
		expect(rows.map((row) => row.key)).toStrictEqual(['row-a', 'row-b'])

		const badRecordPath = join(tmp.path, 'bad-field.jsonl')
		writeFileSync(
			badRecordPath,
			`${JSON.stringify(rowA)}\n${JSON.stringify({ ...rowB, domain: '   ' })}\n`,
			'utf8',
		)
		await expect(
			collect(createFoundryInputStream(badRecordPath, { chunk: 64 }).iterate()),
		).rejects.toThrow(/Invalid empty domain at .+:2\./i)

		const validBig = JSON.stringify(
			buildRawLakeInputFixture({ key: 'big', payload: 'x'.repeat(1024) }),
		)
		const badTail = JSON.stringify({ invalid: true })
		const tailFailPath = join(tmp.path, 'tail-71.ndjson')
		writeFileSync(
			tailFailPath,
			`${[...Array.from({ length: 70 }, () => validBig), badTail].join('\n')}\n`,
			'utf8',
		)
		await expect(collect(createFoundryInputStream(tailFailPath).iterate())).rejects.toThrow(/71/u)
	})

	it('streams NDJSON, multi-chunk ZIP, and tar.gz entries in O(1) chunks while preserving U+2028', async () => {
		const tmp = createScratch({ prefix: 'foundry-in-arch-' })
		disposers.push(() => tmp.destroy())

		const rowZip = buildRawLakeInputFixture({
			key: 'zip-row',
			payload: `Line separator\u2028inside compressed text ${'alpha '.repeat(24)}`,
		})
		const rowTar = buildRawLakeInputFixture({
			key: 'tar-row',
			payload: `Clean tar record ${'bravo '.repeat(24)}`,
		})
		const multiRows = Array.from({ length: 120 }, (_, idx) =>
			JSON.stringify(
				buildRawLakeInputFixture({
					key: `multi-${String(idx)}`,
					payload: `Deterministic sovereign streaming entry ${String(idx)} ${'gamma '.repeat(300)}`,
				}),
			),
		).join('\n')
		const zipPath = join(tmp.path, 'inputs.zip')
		const tarPath = join(tmp.path, 'inputs.tar.gz')
		const multiZipPath = join(tmp.path, 'multi-chunk.zip')
		const multiTarPath = join(tmp.path, 'multi-chunk.tar.gz')

		writeSyntheticZip(zipPath, [['part-01.jsonl', `${JSON.stringify(rowZip)}\n`]])
		writeSyntheticTarGz(tarPath, [['nested/part-01.ndjson', `${JSON.stringify(rowTar)}\n`]])
		writeSyntheticZip(multiZipPath, [['part-01.jsonl', `${multiRows}\n`]])
		writeSyntheticTarGz(multiTarPath, [['part-01.ndjson', `${multiRows}\n`]])

		const fromZip = await collect(createFoundryInputStream(zipPath, { chunk: 64 }).iterate())
		const fromTar = await collect(createFoundryInputStream(tarPath, { chunk: 64 }).iterate())
		const fromMultiZip = await collect(
			createFoundryInputStream(multiZipPath, { chunk: 16_384 }).iterate(),
		)
		const fromMultiTar = await collect(
			createFoundryInputStream(multiTarPath, { chunk: 16_384 }).iterate(),
		)
		expect(fromZip.map((row) => row.key)).toStrictEqual(['zip-row'])
		expect(fromZip[0]?.payload).toContain('\u2028')
		expect(fromTar.map((row) => row.key)).toStrictEqual(['tar-row'])
		expect(fromMultiZip).toHaveLength(120)
		expect(fromMultiZip.at(-1)?.key).toBe('multi-119')
		expect(fromMultiTar).toHaveLength(120)
		expect(fromMultiTar.at(-1)?.key).toBe('multi-119')

		const badZipPath = join(tmp.path, 'bad-entry.zip')
		writeSyntheticZip(badZipPath, [['README.md', '# not ndjson\n']])
		await expect(collect(createFoundryInputStream(badZipPath).iterate())).rejects.toThrow(
			/contains malformed NDJSON/i,
		)

		// Reject duplicate JSON object keys in plain NDJSON and ZIP entries
		const validLine = JSON.stringify(buildRawLakeInputFixture({ key: 'dup-check' }))
		const dupNdjsonPath = join(tmp.path, 'dup-key.ndjson')
		writeFileSync(dupNdjsonPath, `{"key":"first",${validLine.slice(1)}\n`, 'utf8')
		await expect(collect(createFoundryInputStream(dupNdjsonPath).iterate())).rejects.toThrow(
			/malformed NDJSON/i,
		)
		const dupZipPath = join(tmp.path, 'dup-key.zip')
		writeSyntheticZip(dupZipPath, [['part-01.jsonl', `{"key":"first",${validLine.slice(1)}\n`]])
		await expect(collect(createFoundryInputStream(dupZipPath).iterate())).rejects.toThrow(
			/malformed NDJSON/i,
		)

		// Stage 3 R14/R16 regressions: .ndjson directory (EISDIR) and symlinked input paths wrap in FoundryError ARCHIVE
		const dirAsNdjson = join(tmp.path, 'dir-as-input.ndjson')
		mkdirSync(dirAsNdjson, { recursive: true })
		await expect(collect(createFoundryInputStream(dirAsNdjson).iterate())).rejects.toThrow(
			/not a regular file/i,
		)

		const realSymSrc = join(tmp.path, 'real-sym-src')
		const linkSymSrc = join(tmp.path, 'link-sym-src')
		mkdirSync(realSymSrc, { recursive: true })
		writeFileSync(join(realSymSrc, 'ok.ndjson'), `${validLine}\n`, 'utf8')
		writeSyntheticZip(join(realSymSrc, 'ok.zip'), [['part-01.jsonl', `${validLine}\n`]])
		symlinkSync(realSymSrc, linkSymSrc, process.platform === 'win32' ? 'junction' : 'dir')
		await expect(
			collect(createFoundryInputStream(join(linkSymSrc, 'ok.ndjson')).iterate()),
		).rejects.toThrow(/Refused symlinked path/i)
		await expect(
			collect(createFoundryInputStream(join(linkSymSrc, 'ok.zip')).iterate()),
		).rejects.toThrow(/Refused symlinked/i)

		// Stage 3 R19 regression: dangling input symlink refuses as symlink rather than missing file
		const danglingTarget = join(tmp.path, 'dangling-in-target')
		const danglingInput = join(tmp.path, 'dangling-input.ndjson')
		mkdirSync(danglingTarget, { recursive: true })
		symlinkSync(danglingTarget, danglingInput, process.platform === 'win32' ? 'junction' : 'dir')
		rmSync(danglingTarget, { recursive: true, force: true })
		await expect(collect(createFoundryInputStream(danglingInput).iterate())).rejects.toThrow(
			/Refused symlinked path/i,
		)
	})

	it('streams .jsonl.zst and .ndjson.zst identically and rejects truncated or malformed zst inputs', async () => {
		const tmp = createScratch({ prefix: 'foundry-in-zst-' })
		disposers.push(() => tmp.destroy())

		const rows = [
			buildRawLakeInputFixture({ key: 'zst-1', payload: 'First zstd record alpha beta gamma.' }),
			buildRawLakeInputFixture({ key: 'zst-2', payload: 'Second zstd record delta epsilon zeta.' }),
			buildRawLakeInputFixture({ key: 'zst-3', payload: 'Third zstd record eta theta iota.' }),
		]
		const rawText = `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`
		const compressed = zstdCompressSync(Buffer.from(rawText, 'utf8'))

		const plainPath = join(tmp.path, 'sample.jsonl')
		const jsonlZstPath = join(tmp.path, 'sample.jsonl.zst')
		const ndjsonZstPath = join(tmp.path, 'sample.ndjson.zst')
		writeFileSync(plainPath, rawText, 'utf8')
		writeFileSync(jsonlZstPath, compressed)
		writeFileSync(ndjsonZstPath, compressed)

		const expected = await collect(createFoundryInputStream(plainPath, { chunk: 64 }).iterate())
		const fromJsonlZst = await collect(
			createFoundryInputStream(jsonlZstPath, { chunk: 64 }).iterate(),
		)
		const fromNdjsonZst = await collect(
			createFoundryInputStream(ndjsonZstPath, { chunk: 64 }).iterate(),
		)
		expect(fromJsonlZst).toStrictEqual(expected)
		expect(fromNdjsonZst).toStrictEqual(expected)

		// Truncated .zst must fail closed instead of silently dropping records.
		const truncatedPath = join(tmp.path, 'truncated.jsonl.zst')
		writeFileSync(truncatedPath, compressed.subarray(0, Math.max(1, compressed.byteLength - 6)))
		await expect(collect(createFoundryInputStream(truncatedPath).iterate())).rejects.toThrow(
			/unexpected|end|failed|zst|corrupt|decompr|truncated|archive/i,
		)

		// Malformed UTF-8 inside valid .zst frame must throw.
		const badUtf8Path = join(tmp.path, 'bad-utf8.jsonl.zst')
		writeFileSync(badUtf8Path, zstdCompressSync(Buffer.from([0xff, 0xfe, 0x0a])))
		await expect(collect(createFoundryInputStream(badUtf8Path).iterate())).rejects.toThrow(
			/invalid UTF-8/i,
		)

		// Malformed JSON inside valid .zst frame must throw.
		const badJsonPath = join(tmp.path, 'bad-json.jsonl.zst')
		writeFileSync(badJsonPath, zstdCompressSync(Buffer.from('{not-json\n', 'utf8')))
		await expect(collect(createFoundryInputStream(badJsonPath).iterate())).rejects.toThrow(
			/malformed NDJSON/i,
		)
	})
})
