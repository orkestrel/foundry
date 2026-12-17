import { collect } from '@orkestrel/test'
import { createScratch } from '@orkestrel/test/server'
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createShardWriter, ShardStore, ShardWriter } from '@src/server'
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
		abortedWriter.abort()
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
})
