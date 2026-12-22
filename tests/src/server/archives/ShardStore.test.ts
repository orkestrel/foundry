import type { FoundryMetricHandler } from '@src/server'
import { collect, createRecorder } from '@orkestrel/test'
import { createScratch } from '@orkestrel/test/server'
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { isFoundryError } from '@src/core'
import { createFoundryStopwatch, DEFAULT_ZSTD_FRAME_BYTES, ShardStore } from '@src/server'
import { buildLakeShardRowFixture, collectMetricReadings } from '../../../setupServer.js'

const disposers: Array<() => void> = []

describe('ShardStore rotated NDJSON and Zstandard storage', () => {
	afterEach(() => {
		while (disposers.length > 0) {
			disposers.pop()?.()
		}
	})

	it('validates constructor options cleanly via resolveOptions', () => {
		expect(() => new ShardStore({ limit: 0 })).toThrow(/limit/i)
		expect(() => new ShardStore({ level: 0 })).toThrow(/level/i)
		expect(() => new ShardStore({ level: 23 })).toThrow(/level/i)
	})

	it('forwards the caller stopwatch to its writer and leaves the shard bytes unchanged', async () => {
		const tmp = createScratch({ prefix: 'foundry-shard-meter-' })
		disposers.push(() => tmp.destroy())

		const recorder = createRecorder<Parameters<FoundryMetricHandler>>()
		const stopwatch = createFoundryStopwatch({ metric: recorder.handler })
		const store = new ShardStore({ compress: false })
		const rows = [
			buildLakeShardRowFixture('1'.repeat(64), 'Alpha content'),
			buildLakeShardRowFixture('2'.repeat(64), 'Beta content'),
		]
		const options = { release: 'v1', zone: 'sovereign' as const }
		const plain = await store.write(join(tmp.path, 'plain'), rows, options)
		const metered = await store.write(join(tmp.path, 'metered'), rows, { ...options, stopwatch })
		stopwatch.stop()
		expect(metered.shards.map((shard) => shard.digest)).toStrictEqual(
			plain.shards.map((shard) => shard.digest),
		)
		expect(collectMetricReadings(recorder.calls).get('shard')).toMatchObject({
			rows: 2,
			bytes: metered.shards[0]?.bytes.raw,
		})
	})

	it('rotates compressed shards and preserves U+2028 and U+2029 inside shard rows intact', async () => {
		const tmp = createScratch({ prefix: 'foundry-shard-' })
		disposers.push(() => tmp.destroy())

		const store = new ShardStore({ limit: 1024, compress: true })
		const separatorText = `Paragraph\u2028line-sep\u2029end ${'Alpha content '.repeat(40)}`
		const rows = [
			buildLakeShardRowFixture('1'.repeat(64), separatorText),
			buildLakeShardRowFixture('2'.repeat(64), 'Beta content '.repeat(40)),
			buildLakeShardRowFixture('3'.repeat(64), 'Gamma content '.repeat(40)),
		]
		const written = await store.write(join(tmp.path, 'shards'), rows, {
			release: 'v1',
			zone: 'sovereign',
			prefix: 'sovereign',
		})
		expect(written.shards.length).toBeGreaterThanOrEqual(2)
		expect(written.locations).toHaveLength(3)

		const roundTrip = []
		for (const shard of written.shards) {
			const fileOnly = shard.path.replace(/^shards\//u, '')
			roundTrip.push(...(await collect(store.read(join(tmp.path, 'shards', fileOnly)))))
		}
		expect(roundTrip.map((r) => r.record)).toStrictEqual([
			'1'.repeat(64),
			'2'.repeat(64),
			'3'.repeat(64),
		])
		expect(roundTrip[0]?.text).toBe(separatorText)
	})

	it('reads back every row of a compressed shard that spans several zstd frames', async () => {
		const tmp = createScratch({ prefix: 'foundry-shard-frames-' })
		disposers.push(() => tmp.destroy())

		const rows = Array.from({ length: 800 }, (_unused, idx) =>
			buildLakeShardRowFixture(
				createHash('sha256').update(String(idx)).digest('hex'),
				`Row ${String(idx)} café ${'deterministic ledger prose. '.repeat(160)}`,
			),
		)
		const store = new ShardStore({ compress: true, level: 3 })
		const { shards } = await store.write(tmp.path, rows, {
			release: 'v1',
			zone: 'sovereign',
			prefix: 'sov',
		})
		expect(shards).toHaveLength(1)
		expect(shards[0]?.compression).toBe('zstd')
		expect(shards[0]?.rows).toBe(rows.length)
		expect(shards[0]?.bytes.raw).toBeGreaterThan(3 * DEFAULT_ZSTD_FRAME_BYTES)

		const readBack = await collect(store.read(join(tmp.path, 'sov-00000.jsonl.zst')))
		const lines = readBack.map((row) => Buffer.from(`${JSON.stringify(row)}\n`, 'utf8'))
		expect(readBack).toHaveLength(rows.length)
		expect(lines.reduce((sum, line) => sum + line.byteLength, 0)).toBe(shards[0]?.bytes.raw)
		expect(createHash('sha256').update(Buffer.concat(lines)).digest('hex')).toBe(
			shards[0]?.digest.raw,
		)
	})

	it('refuses malformed shard JSONL lines instead of silently skipping', async () => {
		const tmp = createScratch({ prefix: 'foundry-shard-bad-' })
		disposers.push(() => tmp.destroy())

		const badPath = join(tmp.path, 'corrupt.jsonl')
		writeFileSync(badPath, '{not valid json\n', 'utf8')
		const store = new ShardStore({ compress: false })
		await expect(collect(store.read(badPath))).rejects.toThrow(/Malformed shard row/i)

		const badZstPath = join(tmp.path, 'corrupt.jsonl.zst')
		writeFileSync(badZstPath, Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0x00, 0xff, 0xff]))
		const zstError = await collect(store.read(badZstPath)).catch((err: unknown) => err)
		if (!isFoundryError(zstError)) {
			throw new Error('Expected FoundryError from corrupted zst shard.')
		}
		expect(zstError.code).toBe('ARCHIVE')

		const multiDir = join(tmp.path, 'early-close')
		mkdirSync(multiDir, { recursive: true })
		const multiWritten = await store.write(
			multiDir,
			[
				buildLakeShardRowFixture('1'.repeat(64), 'Row one text'),
				buildLakeShardRowFixture('2'.repeat(64), 'Row two text'),
			],
			{ release: 'v1', zone: 'sovereign', compress: true },
		)
		const firstShard = join(
			multiDir,
			(multiWritten.shards[0]?.path ?? '').replace(/^shards\//u, ''),
		)
		const earlyRows: string[] = []
		for await (const row of store.read(firstShard)) {
			earlyRows.push(row.record)
			break
		}
		expect(earlyRows).toHaveLength(1)

		// Duplicate JSON keys inside .jsonl and .jsonl.zst shards refuse with FoundryError ARCHIVE
		const dupRow = buildLakeShardRowFixture('4'.repeat(64), 'Unique payload row.')
		const dupJsonlPath = join(tmp.path, 'dup-key.jsonl')
		writeFileSync(dupJsonlPath, `{"key":"stale",${JSON.stringify(dupRow).slice(1)}\n`, 'utf8')
		const dupErr = await collect(store.read(dupJsonlPath)).catch((err: unknown) => err)
		expect(isFoundryError(dupErr) && dupErr.code).toBe('ARCHIVE')

		// Stage 3 R20: blank and control-char paths reject in ShardStore
		for (const invalidPath of ['', '   ', `bad\0shard`, 'bad\nshard', 'bad\u0085shard']) {
			const writeErr = await store
				.write(invalidPath, [], { release: 'v1', zone: 'sovereign' })
				.catch((err: unknown) => err)
			expect(isFoundryError(writeErr) && writeErr.code).toBe('ARCHIVE')
			const readErr = await collect(store.read(invalidPath)).catch((err: unknown) => err)
			expect(isFoundryError(readErr) && readErr.code).toBe('ARCHIVE')
		}
	})

	it('rejects duplicate record keys inside JSONL shards with FoundryError ARCHIVE', async () => {
		const tmp = createScratch({ prefix: 'foundry-shard-dup-record-' })
		disposers.push(() => tmp.destroy())

		const recordId = '9'.repeat(64)
		const serialized = JSON.stringify(
			buildLakeShardRowFixture(recordId, 'Duplicate record key validation payload.'),
		)
		const needle = `"record":"${recordId}"`
		const injected = serialized.replace(needle, `${needle},${needle}`)
		expect(injected).not.toBe(serialized)

		const dupPath = join(tmp.path, 'dup-record.jsonl')
		writeFileSync(dupPath, `${injected}\n`, 'utf8')
		const store = new ShardStore({ compress: false })
		const err = await collect(store.read(dupPath)).catch((cause: unknown) => cause)
		if (!isFoundryError(err)) {
			throw new Error('Expected FoundryError for duplicate record key in JSONL shard.')
		}
		expect(err.code).toBe('ARCHIVE')
	})
})
