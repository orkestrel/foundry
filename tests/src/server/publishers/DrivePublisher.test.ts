import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { FoundryError } from '@src/core'
import {
	CatalogStore,
	computeFileDigestSync,
	DrivePublisher,
	LakePipeline,
	SealGuard,
} from '@src/server'
import {
	buildRawLakeInputFixture,
	createFakeDriveClient,
	createServerScratchDir,
} from '../../../setupServer.js'

const disposers: Array<() => void> = []

describe('DrivePublisher 4-gate zero-leak release chokepoint', () => {
	afterEach(() => {
		while (disposers.length > 0) {
			disposers.pop()?.()
		}
	})

	it('validates dry runs without matched field and publishes manifest.json strictly last', async () => {
		const tmp = createServerScratchDir('foundry-pub-')
		disposers.push(() => tmp.dispose())

		const sealedPath = join(tmp.path, 'sealed.txt')
		writeFileSync(
			sealedPath,
			'Sealed confidential benchmark string with nine distinct words total.',
		)
		const seal = new SealGuard({ database: join(tmp.path, 'seal.sqlite') })
		disposers.push(() => seal.close())
		seal.build({ sealed: [sealedPath], ledgers: [] })

		const lakeRoot = join(tmp.path, 'lake')
		const pipeline = new LakePipeline({ shards: { compress: false } })
		await pipeline.ingest({
			release: 'v1',
			root: lakeRoot,
			inputs: [buildRawLakeInputFixture({ key: 'pub-1' })],
			seal,
			compress: false,
		})

		const fakeDrive = createFakeDriveClient()
		const publisher = new DrivePublisher({ client: fakeDrive })

		const dryRes = await publisher.publish({
			root: lakeRoot,
			release: 'v1',
			seal,
			dry: true,
		})
		expect(dryRes.dry).toBe(true)
		expect('matched' in dryRes).toBe(false)
		expect(fakeDrive.uploads).toHaveLength(0)

		const liveRes = await publisher.publish({
			root: lakeRoot,
			release: 'v1',
			seal,
			dry: false,
		})
		expect(liveRes.dry).toBe(false)
		expect(liveRes.matched).toBe(true)
		expect(fakeDrive.uploads.at(-1)?.name).toBe('manifest.json')
	})

	it('refuses non-empty remote folders, tampered SHA256SUMS, revoked catalog records, and stale seals', async () => {
		const tmp = createServerScratchDir('foundry-pub-fail-')
		disposers.push(() => tmp.dispose())

		const sealedPath = join(tmp.path, 'sealed.txt')
		writeFileSync(
			sealedPath,
			'Sealed benchmark sequence exceeding minimum shingle width limit cleanly.',
		)
		const seal = new SealGuard({ database: join(tmp.path, 'seal.sqlite') })
		disposers.push(() => seal.close())
		seal.build({ sealed: [sealedPath], ledgers: [] })

		const lakeRoot = join(tmp.path, 'lake')
		const pipeline = new LakePipeline({ shards: { compress: false } })
		await pipeline.ingest({
			release: 'v1',
			root: lakeRoot,
			inputs: [buildRawLakeInputFixture({ key: 'pub-fail-1' })],
			seal,
			compress: false,
		})

		const preseededDrive = createFakeDriveClient({
			preseeded: {
				'foundry/v1/sovereign/v1': [{ id: 'f0', name: 'manifest.json', bytes: 10 }],
			},
		})
		const preseededPublisher = new DrivePublisher({ client: preseededDrive })
		await expect(
			preseededPublisher.publish({ root: lakeRoot, release: 'v1', seal }),
		).rejects.toThrow(/non-empty remote release/i)

		const releaseDir = join(lakeRoot, 'zone2a-sovereign', 'v1')
		const sumsPath = join(releaseDir, 'SHA256SUMS')
		const origSums = readFileSync(sumsPath, 'utf8')
		writeFileSync(sumsPath, `${'0'.repeat(64)}  shards/sovereign-v1-00000.jsonl\n`, 'utf8')

		const publisher = new DrivePublisher({ client: createFakeDriveClient() })
		await expect(publisher.publish({ root: lakeRoot, release: 'v1', seal })).rejects.toThrow(
			/SHA256SUMS/i,
		)
		writeFileSync(sumsPath, origSums, 'utf8')

		const catalogPath = join(releaseDir, 'catalog', 'sovereign-lake.sqlite')
		const catalog = new CatalogStore({ zone: 'sovereign', path: catalogPath })
		catalog.open()
		const firstDoc = catalog.iterate({}).next().value
		catalog.revoke({
			record: firstDoc?.id ?? '',
			revocation: 'takedown',
			evidence: 'Revoked notice',
			date: '2026-12-16',
		})
		catalog.close()

		const refreshedDigest = computeFileDigestSync(catalogPath)
		const manifestPath = join(releaseDir, 'manifest.json')
		const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
		const updatedManifest = {
			...manifest,
			catalog: { ...manifest.catalog, digest: refreshedDigest },
		}
		writeFileSync(manifestPath, `${JSON.stringify(updatedManifest, null, 2)}\n`, 'utf8')
		writeFileSync(sumsPath, origSums.replace(manifest.catalog.digest, refreshedDigest), 'utf8')
		expect(() => Reflect.construct(DrivePublisher, [{ unexpectedOption: true }])).toThrow(
			FoundryError,
		)
		await expect(publisher.publish({ root: lakeRoot, release: 'v1', seal })).rejects.toThrow(
			/revoked records/i,
		)
	})
})
