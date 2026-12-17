import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
	createArchiveReader,
	createCatalogStore,
	createDrivePublisher,
	createGdriveClient,
	createInterpretScorer,
	createLakeExporter,
	createLakePipeline,
	createLakeRecleaner,
	createSealGuard,
	createShardStore,
	isDriveClientInterface,
	isSealGuardInterface,
} from '@src/server'
import {
	createServerScratchDir,
	createStubDriveClient,
	createStubGdriveRunner,
} from '../../setupServer.js'

const disposers: Array<() => void> = []

describe('server factory constructors', () => {
	afterEach(() => {
		while (disposers.length > 0) {
			disposers.pop()?.()
		}
	})

	it('constructs working instances implementing every server interface cleanly', () => {
		const tmp = createServerScratchDir('foundry-fac-')
		disposers.push(() => tmp.dispose())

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
		const stubRunner = createStubGdriveRunner()
		const gdrive = createGdriveClient({ timeout: 5000, limit: 4096, runner: stubRunner.runner })
		const stubDrive = createStubDriveClient()
		const publisher = createDrivePublisher({ client: stubDrive })

		expect(scorer.name).toBe('interpret')
		expect(catalog.zone).toBe('sovereign')
		expect(typeof seal.guard).toBe('function')
		expect(typeof archive.list).toBe('function')
		expect(typeof shards.write).toBe('function')
		expect(typeof pipeline.ingest).toBe('function')
		expect(typeof recleaner.reclean).toBe('function')
		expect(typeof exporter.export).toBe('function')
		expect(isDriveClientInterface(gdrive)).toBe(true)
		expect(typeof publisher.publish).toBe('function')
	})

	it('rejects malformed options forwarded into factory doors', () => {
		expect(() => createGdriveClient({ timeout: -1 })).toThrow(/timeout/i)
		expect(() => createGdriveClient({ limit: 10 })).toThrow(/limit/i)
		expect(() => createShardStore({ level: 99 })).toThrow(/level/i)
		expect(() => createCatalogStore({ zone: 'sovereign', path: ':memory:', timeout: -5 })).toThrow(
			/timeout/i,
		)
		expect(isSealGuardInterface({})).toBe(false)
	})
})
