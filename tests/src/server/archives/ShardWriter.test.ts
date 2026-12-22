import { collect } from '@orkestrel/test'
import { createScratch } from '@orkestrel/test/server'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { createZstdDecompress, zstdDecompressSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import { createShardWriter, DEFAULT_ZSTD_FRAME_BYTES, ShardStore, ShardWriter } from '@src/server'
import { buildLakeShardRowFixture } from '../../../setupServer.js'

const disposers: Array<() => void> = []

describe('ShardWriter per-call shard rotation and option enforcement', () => {
	afterEach(() => {
		while (disposers.length > 0) {
			disposers.pop()?.()
		}
	})

	it('enforces resolveOptions validation including unsafe release or prefix traversal', () => {
		const tmp = createScratch({ prefix: 'foundry-sw-opt-' })
		disposers.push(() => tmp.destroy())

		expect(() =>
			createShardWriter({
				directory: tmp.path,
				release: '../bad',
				zone: 'sovereign',
			}),
		).toThrow(/release/i)
		expect(() =>
			createShardWriter({
				directory: tmp.path,
				release: 'v1',
				zone: 'sovereign',
				prefix: '../escape',
			}),
		).toThrow(/prefix/i)
		expect(
			() =>
				new ShardWriter({
					directory: tmp.path,
					release: 'v1',
					zone: 'sovereign',
					limit: 0,
				}),
		).toThrow(/limit/i)
	})

	it.each([{ compress: true }, { compress: false }])(
		'constructs and creates an empty directory when compress is $compress',
		async ({ compress }) => {
			const tmp = createScratch({ prefix: 'foundry-sw-construct-' })
			disposers.push(() => tmp.destroy())

			const directory = join(tmp.path, 'shards')
			const writer = new ShardWriter({ directory, release: 'v1', zone: 'sovereign', compress })
			expect(readdirSync(directory)).toStrictEqual([])
			expect((await writer.finish()).shards).toStrictEqual([])
		},
	)

	it('rotates compressed and uncompressed shards and cleans up temp files on abort', async () => {
		const tmp = createScratch({ prefix: 'foundry-sw-rot-' })
		disposers.push(() => tmp.destroy())

		const zstDir = join(tmp.path, 'zst')
		const writer = createShardWriter({
			directory: zstDir,
			release: 'v1',
			zone: 'sovereign',
			prefix: 'sov',
			limit: 900,
			compress: true,
			level: 3,
		})
		await writer.write(buildLakeShardRowFixture('1'.repeat(64), 'Alpha content '.repeat(35)))
		await writer.write(buildLakeShardRowFixture('2'.repeat(64), 'Beta content '.repeat(35)))
		await writer.write(buildLakeShardRowFixture('3'.repeat(64), 'Gamma content '.repeat(35)))
		const zstRes = await writer.finish()
		expect(zstRes.shards.length).toBeGreaterThanOrEqual(2)
		expect(zstRes.locations).toHaveLength(3)
		expect(zstRes.shards.every((s) => s.path.endsWith('.jsonl.zst'))).toBe(true)

		const store = new ShardStore({ compress: true })
		const readBack = []
		for (const shard of zstRes.shards) {
			const relName = shard.path.replace(/^shards\//u, '')
			readBack.push(...(await collect(store.read(join(zstDir, relName)))))
		}
		expect(readBack.map((r) => r.record)).toStrictEqual([
			'1'.repeat(64),
			'2'.repeat(64),
			'3'.repeat(64),
		])

		const rawDir = join(tmp.path, 'raw')
		const rawWriter = new ShardWriter({
			directory: rawDir,
			release: 'v2',
			zone: 'sovereign',
			compress: false,
		})
		await rawWriter.write(buildLakeShardRowFixture('4'.repeat(64), 'Uncompressed sovereign row.'))
		const rawRes = await rawWriter.finish()
		expect(rawRes.shards).toHaveLength(1)
		const rawShardName = rawRes.shards[0]?.path.replace(/^shards\//u, '') ?? ''
		expect(rawShardName.endsWith('.jsonl')).toBe(true)
		expect(existsSync(join(rawDir, rawShardName))).toBe(true)
		expect(readFileSync(join(rawDir, rawShardName), 'utf8')).toContain('4'.repeat(64))

		const abortDir = join(tmp.path, 'aborted')
		const abortedWriter = createShardWriter({
			directory: abortDir,
			release: 'v3',
			zone: 'sovereign',
			compress: false,
		})
		await abortedWriter.write(
			buildLakeShardRowFixture('5'.repeat(64), 'Aborted write rolls back cleanly.'),
		)
		await abortedWriter.abort()
		await expect(
			abortedWriter.write(buildLakeShardRowFixture('6'.repeat(64), 'Write after abort refused.')),
		).rejects.toThrow(/aborted/i)
		const afterAbort = await abortedWriter.finish()
		expect(afterAbort.shards).toHaveLength(0)
		expect(afterAbort.locations).toHaveLength(0)
		expect(existsSync(abortDir) ? readdirSync(abortDir) : []).toStrictEqual([])

		const realShardTarget = join(tmp.path, 'real-shard-target')
		const symShardDir = join(tmp.path, 'sym-shard-dir')
		mkdirSync(realShardTarget, { recursive: true })
		symlinkSync(realShardTarget, symShardDir, process.platform === 'win32' ? 'junction' : 'dir')
		expect(() =>
			createShardWriter({
				directory: symShardDir,
				release: 'v4',
				zone: 'sovereign',
			}),
		).toThrow(/Refused symlinked shard directory/i)

		// Stage 3 R18 P2-2 regression: planted symlink at staging leaf filename refused cleanly
		const sharedShardDir = join(tmp.path, 'shared-shard-dir')
		mkdirSync(sharedShardDir, { recursive: true })
		symlinkSync(
			realShardTarget,
			join(sharedShardDir, '.sovereign-v5-00000.jsonl.tmp'),
			process.platform === 'win32' ? 'junction' : 'dir',
		)
		const leafWriter = createShardWriter({
			directory: sharedShardDir,
			release: 'v5',
			prefix: 'sovereign-v5',
			zone: 'sovereign',
			compress: false,
		})
		await expect(
			leafWriter.write(buildLakeShardRowFixture('6'.repeat(64), 'Refused staging leaf symlink.')),
		).rejects.toThrow(/Refused symlinked shard staging path/i)
	})

	it('rolls back unfinalized locations and staging files when shard finalization fails', async () => {
		const tmp = createScratch({ prefix: 'foundry-sw-rollback-' })
		disposers.push(() => tmp.destroy())
		const linkType: 'junction' | 'dir' = process.platform === 'win32' ? 'junction' : 'dir'
		const realTarget = join(tmp.path, 'real-target')
		mkdirSync(realTarget, { recursive: true })

		const rawDir = join(tmp.path, 'raw-fail')
		mkdirSync(rawDir, { recursive: true })
		const rawWriter = createShardWriter({
			directory: rawDir,
			release: 'v6',
			prefix: 'sov-u',
			zone: 'sovereign',
			compress: false,
		})
		await rawWriter.write(
			buildLakeShardRowFixture('a'.repeat(64), 'Uncompressed row before finalize failure.'),
		)
		symlinkSync(realTarget, join(rawDir, 'sov-u-00000.jsonl'), linkType)
		await expect(rawWriter.finish()).rejects.toThrow(/Refused symlinked shard staging path/i)
		expect(existsSync(join(rawDir, '.sov-u-00000.jsonl.tmp'))).toBe(false)
		const afterRawFail = await rawWriter.finish()
		expect(afterRawFail.shards).toHaveLength(0)
		expect(afterRawFail.locations).toHaveLength(0)

		const zstDir = join(tmp.path, 'zst-fail')
		mkdirSync(zstDir, { recursive: true })
		const zstWriter = createShardWriter({
			directory: zstDir,
			release: 'v6',
			prefix: 'sov-c',
			zone: 'sovereign',
			limit: 600,
			compress: true,
			level: 3,
		})
		await zstWriter.write(buildLakeShardRowFixture('b'.repeat(64), 'Shard zero '.repeat(45)))
		await zstWriter.write(buildLakeShardRowFixture('c'.repeat(64), 'Shard one '.repeat(45)))
		symlinkSync(realTarget, join(zstDir, 'sov-c-00001.jsonl.zst'), linkType)
		await expect(zstWriter.finish()).rejects.toThrow(/Refused symlinked shard staging path/i)
		expect(existsSync(join(zstDir, '.sov-c-00001.jsonl.tmp'))).toBe(false)
		expect(existsSync(join(zstDir, '.sov-c-00001.jsonl.zst.tmp'))).toBe(false)
		const afterZstFail = await zstWriter.finish()
		expect(afterZstFail.shards).toHaveLength(1)
		expect(afterZstFail.locations).toHaveLength(1)
		expect(afterZstFail.locations[0]?.shard).toBe(afterZstFail.shards[0]?.id)
	})

	it('rotates five or more compressed shards concurrently in strict index order without leftover temp files', async () => {
		const tmp = createScratch({ prefix: 'foundry-sw-concurrent-' })
		disposers.push(() => tmp.destroy())

		const zstDir = join(tmp.path, 'zst-concurrent')
		const writer = createShardWriter({
			directory: zstDir,
			release: 'v7',
			zone: 'sovereign',
			prefix: 'sov',
			limit: 600,
			compress: true,
			level: 3,
		})
		const rows = Array.from({ length: 6 }, (_unused, idx) =>
			buildLakeShardRowFixture(
				String(idx + 1).repeat(64),
				`Concurrent row ${String(idx)} ${'segment-payload-'.repeat(30)}`,
			),
		)
		for (const row of rows) {
			await writer.write(row)
		}
		const zstRes = await writer.finish()
		expect(zstRes.shards.length).toBeGreaterThanOrEqual(5)
		expect(zstRes.shards.map((shard) => shard.path)).toStrictEqual(
			zstRes.shards.map((_shard, idx) => `shards/sov-${String(idx).padStart(5, '0')}.jsonl.zst`),
		)

		const store = new ShardStore({ compress: true })
		const readBack = []
		for (const shard of zstRes.shards) {
			const relName = shard.path.replace(/^shards\//u, '')
			readBack.push(...(await collect(store.read(join(zstDir, relName)))))
		}
		expect(readBack.map((row) => row.record)).toStrictEqual(rows.map((row) => row.record))
		expect(readBack.map((row) => row.text)).toStrictEqual(rows.map((row) => row.text))
		expect(readdirSync(zstDir).filter((name) => name.endsWith('.tmp'))).toStrictEqual([])
	})

	it('cancels in-flight compressed shard jobs and removes all files on abort without EBUSY', async () => {
		const tmp = createScratch({ prefix: 'foundry-sw-abort-zst-' })
		disposers.push(() => tmp.destroy())

		const abortZstDir = join(tmp.path, 'zst-abort')
		const writer = createShardWriter({
			directory: abortZstDir,
			release: 'v8',
			zone: 'sovereign',
			prefix: 'sov',
			limit: 900,
			compress: true,
			level: 3,
		})
		for (let idx = 0; idx < 4; idx += 1) {
			await writer.write(
				buildLakeShardRowFixture(
					String(idx + 1).repeat(64),
					`Abort zstd payload ${String(idx)} ${'compressible-shard-block-'.repeat(40)}`,
				),
			)
		}
		await writer.abort()
		expect(existsSync(abortZstDir) ? readdirSync(abortZstDir) : []).toStrictEqual([])
		rmSync(abortZstDir, { recursive: true, force: true })
		expect(existsSync(abortZstDir)).toBe(false)
		const afterAbort = await writer.finish()
		expect(afterAbort.shards).toHaveLength(0)
		expect(afterAbort.locations).toHaveLength(0)
	})

	it('decodes multi-frame zstd shards bit-identically and never enables zstd worker threads', async () => {
		const tmp = createScratch({ prefix: 'foundry-sw-frames-' })
		disposers.push(() => tmp.destroy())

		const rows = Array.from({ length: 1200 }, (_unused, idx) => {
			const salt = createHash('sha512')
				.update(`frame-row-${String(idx)}`)
				.digest('hex')
			return buildLakeShardRowFixture(
				createHash('sha256').update(String(idx)).digest('hex'),
				`Row ${String(idx)} café ${salt} ${`${salt.slice(0, 24)} repeated ledger prose. `.repeat(80)}`,
			)
		})
		const raw = Buffer.from(rows.map((row) => `${JSON.stringify(row)}\n`).join(''), 'utf8')
		expect(raw.byteLength).toBeGreaterThan(4 * DEFAULT_ZSTD_FRAME_BYTES)

		const writer = createShardWriter({
			directory: tmp.path,
			release: 'v9',
			zone: 'sovereign',
			prefix: 'sov',
			compress: true,
			level: 3,
		})
		for (const row of rows) {
			await writer.write(row)
		}
		const { shards } = await writer.finish()
		expect(shards).toHaveLength(1)
		const file = readFileSync(join(tmp.path, 'sov-00000.jsonl.zst'))
		expect(shards[0]?.bytes).toStrictEqual({ raw: raw.byteLength, compressed: file.byteLength })
		expect(shards[0]?.digest).toStrictEqual({
			raw: createHash('sha256').update(raw).digest('hex'),
			compressed: createHash('sha256').update(file).digest('hex'),
		})
		// Every frame opens with the RFC 8878 magic number.
		const frames = file.toString('latin1').split('(µ/ý').length - 1
		expect(frames).toBeGreaterThanOrEqual(Math.ceil(raw.byteLength / DEFAULT_ZSTD_FRAME_BYTES))

		expect(zstdDecompressSync(file).equals(raw)).toBe(true)
		const step = 17 * 1024
		const pieces = Array.from({ length: Math.ceil(file.byteLength / step) }, (_unused, idx) =>
			file.subarray(idx * step, (idx + 1) * step),
		)
		const decoded = await collect(Readable.from(pieces).pipe(createZstdDecompress()))
		expect(Buffer.concat(decoded).equals(raw)).toBe(true)

		// Worker threads in Node's zstd binding lose bytes (nodejs/node#67988).
		const sourceRoot = fileURLToPath(new URL('../../../../src/', import.meta.url))
		const sources = readdirSync(sourceRoot, { recursive: true, encoding: 'utf8' }).filter((name) =>
			name.endsWith('.ts'),
		)
		expect(sources).toContain(join('server', 'helpers.ts'))
		expect(
			sources.filter((name) =>
				readFileSync(join(sourceRoot, name), 'utf8').includes('ZSTD_c_nbWorkers'),
			),
		).toStrictEqual([])
	})
})
