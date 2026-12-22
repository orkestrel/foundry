import type { FoundryMetricHandler } from '@src/server'
import { createRecorder } from '@orkestrel/test'
import { createScratch } from '@orkestrel/test/server'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
	createArchiveReader,
	createCatalogStore,
	createDrivePublisher,
	createExportScratchIndex,
	createFoundryStopwatch,
	createGDriveClient,
	createInterpretScorer,
	createLakeExporter,
	createLakePipeline,
	createLakeRecleaner,
	createPublishSeenIndex,
	createRecleanScratchIndex,
	createSealGuard,
	createShardSegment,
	createShardStore,
	createSourceAccumulator,
	createStreamingDedupIndex,
	createTarArchiveStream,
	createZipArchiveStream,
	FoundryStopwatch,
	isDriveClientInterface,
	isSealGuardInterface,
} from '@src/server'
import {
	createStubDriveClient,
	createStubGDriveRunner,
	writeSyntheticTarGz,
	writeSyntheticZip,
} from '../../setupServer.js'

const disposers: Array<() => void> = []

describe('server factory constructors', () => {
	afterEach(() => {
		while (disposers.length > 0) {
			disposers.pop()?.()
		}
	})

	it('constructs working instances implementing every server interface cleanly', () => {
		const tmp = createScratch({ prefix: 'foundry-fac-' })
		disposers.push(() => tmp.destroy())

		const scorer = createInterpretScorer()
		const catalog = createCatalogStore({
			zone: 'sovereign',
			path: join(tmp.path, 'sovereign.sqlite'),
		})
		const seal = createSealGuard({ database: join(tmp.path, 'seal.sqlite') })
		const archive = createArchiveReader()
		const shards = createShardStore()
		const pipeline = createLakePipeline()
		const recleaner = createLakeRecleaner()
		const exporter = createLakeExporter()
		const stubRunner = createStubGDriveRunner()
		const gdrive = createGDriveClient({ timeout: 5000, limit: 4096, runner: stubRunner.runner })
		const stubDrive = createStubDriveClient()
		const publisher = createDrivePublisher({ client: stubDrive })
		const seg = createShardSegment({ directory: tmp.path, prefix: 'sov', index: 0 })
		disposers.push(() => seg.close())
		const tgzPath = join(tmp.path, 'fac.tar.gz')
		writeSyntheticTarGz(tgzPath, [['fac.txt', 'ok']])
		const tarStream = createTarArchiveStream(tgzPath)
		const zipPath = join(tmp.path, 'fac.zip')
		writeSyntheticZip(zipPath, [['fac.txt', 'ok']])
		const zipStream = createZipArchiveStream(zipPath)
		const dedup = createStreamingDedupIndex(join(tmp.path, 'dedup.sqlite'))
		disposers.push(() => dedup.close())
		const exportIdx = createExportScratchIndex(join(tmp.path, 'export-idx.sqlite'))
		disposers.push(() => exportIdx.close())
		const recleanIdx = createRecleanScratchIndex(join(tmp.path, 'reclean-idx.sqlite'))
		disposers.push(() => recleanIdx.close())
		const publishIdx = createPublishSeenIndex(join(tmp.path, 'publish-idx.sqlite'))
		disposers.push(() => publishIdx.close())
		const sourceAcc = createSourceAccumulator(join(tmp.path, 'source-acc.sqlite'))
		disposers.push(() => sourceAcc.close())

		expect(scorer.name).toBe('interpret')
		expect(catalog.zone).toBe('sovereign')
		expect(typeof seal.guard).toBe('function')
		expect(typeof archive.list).toBe('function')
		expect(typeof shards.write).toBe('function')
		expect(typeof pipeline.ingest).toBe('function')
		expect(typeof recleaner.reclean).toBe('function')
		expect(typeof exporter.export).toBe('function')
		expect(isDriveClientInterface(gdrive)).toBe(true)
		expect(seg.id).toBe('sov-00000')
		expect(typeof tarStream.iterate).toBe('function')
		expect(typeof zipStream.stream).toBe('function')
		expect(typeof publisher.publish).toBe('function')
		expect(dedup.exact).toBe(0)
		expect(dedup.near).toBe(0)
		exportIdx.tally(42)
		expect(exportIdx.written).toStrictEqual({ rows: 1, tokens: 42 })
		expect(recleanIdx.scanned).toBe(0)
		expect(publishIdx.rows).toBe(0)
		expect(sourceAcc.count).toBe(0)
	})

	it('creates a live stopwatch whose handler receives its stage', () => {
		const recorder = createRecorder<Parameters<FoundryMetricHandler>>()
		const stopwatch = createFoundryStopwatch({ metric: recorder.handler })
		expect(stopwatch).toBeInstanceOf(FoundryStopwatch)
		expect(stopwatch.tally('read', { rows: 1 })).toBe(true)
		stopwatch.stop()
		expect(recorder.calls).toStrictEqual([['read', 0, { rows: 1 }]])
	})

	it('rejects malformed options forwarded into factory doors', () => {
		expect(() => createGDriveClient({ timeout: -1 })).toThrow(/timeout/i)
		expect(() => createGDriveClient({ limit: 10 })).toThrow(/limit/i)
		expect(() => createShardStore({ level: 99 })).toThrow(/level/i)
		expect(() => createCatalogStore({ zone: 'sovereign', path: ':memory:', timeout: -5 })).toThrow(
			/timeout/i,
		)
		expect(isSealGuardInterface({})).toBe(false)
	})
})
