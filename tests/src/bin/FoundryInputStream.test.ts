import { collect } from '@orkestrel/test'
import { createScratch } from '@orkestrel/test/server'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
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
		expect(() => createFoundryInputStream('a.jsonl', { chunk: 0 })).toThrow(/chunk/i)

		const unsupported = join(tmp.path, 'bad.csv')
		writeFileSync(unsupported, 'a,b\n1,2\n', 'utf8')
		await expect(collect(createFoundryInputStream(unsupported).iterate())).rejects.toThrow(
			/Unsupported input file/i,
		)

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
	})

	it('streams NDJSON entries lazily out of .zip and .tar.gz archives', async () => {
		const tmp = createScratch({ prefix: 'foundry-in-arch-' })
		disposers.push(() => tmp.destroy())

		const rowZip = buildRawLakeInputFixture({ key: 'zip-row' })
		const rowTar = buildRawLakeInputFixture({ key: 'tar-row' })
		const zipPath = join(tmp.path, 'inputs.zip')
		const tarPath = join(tmp.path, 'inputs.tar.gz')

		writeSyntheticZip(zipPath, [['part-01.jsonl', `${JSON.stringify(rowZip)}\n`]])
		writeSyntheticTarGz(tarPath, [['nested/part-01.ndjson', `${JSON.stringify(rowTar)}\n`]])

		const fromZip = await collect(createFoundryInputStream(zipPath, { chunk: 64 }).iterate())
		const fromTar = await collect(createFoundryInputStream(tarPath, { chunk: 64 }).iterate())
		expect(fromZip.map((row) => row.key)).toStrictEqual(['zip-row'])
		expect(fromTar.map((row) => row.key)).toStrictEqual(['tar-row'])

		const badZipPath = join(tmp.path, 'bad-entry.zip')
		writeSyntheticZip(badZipPath, [['README.md', '# not ndjson\n']])
		await expect(collect(createFoundryInputStream(badZipPath).iterate())).rejects.toThrow(
			/contains malformed NDJSON/i,
		)
	})
})
