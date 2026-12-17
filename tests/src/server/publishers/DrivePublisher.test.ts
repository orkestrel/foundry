import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { FoundryError, isFoundryError } from '@src/core'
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

	it('enforces attribution.csv SHA256SUMS integrity, provenance scanning, and fail-closed resumable uploads', async () => {
		const tmp = createServerScratchDir('foundry-pub-r2-')
		disposers.push(() => tmp.dispose())

		const sealedPath = join(tmp.path, 'sealed.txt')
		writeFileSync(
			sealedPath,
			'Confidential held-out attribution benchmark string exceeding shingle width threshold.',
		)
		const seal = new SealGuard({ database: join(tmp.path, 'seal.sqlite'), windows: [8] })
		disposers.push(() => seal.close())
		seal.build({ sealed: [sealedPath], ledgers: [], tickers: ['NVDA'] })

		const lakeRoot = join(tmp.path, 'lake')
		const pipeline = new LakePipeline({ shards: { compress: false } })
		await pipeline.ingest({
			release: 'v1',
			root: lakeRoot,
			inputs: [
				{
					...buildRawLakeInputFixture({
						key: 'res-1',
						payload: 'Audited sovereign corpus passage covering central bank reserves cleanly.',
					}),
					subdomain: 'macro',
				},
			],
			seal,
			compress: false,
		})

		const releaseDir = join(lakeRoot, 'zone2a-sovereign', 'v1')
		const manifest = JSON.parse(readFileSync(join(releaseDir, 'manifest.json'), 'utf8'))
		const shardName = manifest.shards[0].path.split('/').pop() ?? 'sovereign-v1-00000.jsonl'
		const shardBytes = readFileSync(join(releaseDir, manifest.shards[0].path)).length

		const sumsPath = join(releaseDir, 'SHA256SUMS')
		const origSums = readFileSync(sumsPath, 'utf8')

		await expect(
			new DrivePublisher({
				client: createFakeDriveClient({
					preseeded: {
						'foundry/v1/sovereign/v1/shards': [{ id: 's1', name: shardName, bytes: shardBytes }],
					},
				}),
			}).publish({ root: lakeRoot, release: 'v1', seal, resume: true }),
		).rejects.toThrow(/remote SHA256SUMS ledger is missing/i)

		const equalLenCorruptSums = origSums.replace(/^[0-9a-f]{64}/mu, 'f'.repeat(64))
		expect(equalLenCorruptSums.length).toBe(origSums.length)
		await expect(
			new DrivePublisher({
				client: createFakeDriveClient({
					preseeded: {
						'foundry/v1/sovereign/v1': [
							{ id: 'sum-bad', name: 'SHA256SUMS', bytes: origSums.length },
						],
						'foundry/v1/sovereign/v1/shards': [{ id: 's1', name: shardName, bytes: shardBytes }],
					},
					preseededContent: { 'sum-bad': equalLenCorruptSums },
				}),
			}).publish({ root: lakeRoot, release: 'v1', seal, resume: true }),
		).rejects.toThrow(/remote SHA256SUMS digests mismatch/i)

		const resumeClient = createFakeDriveClient({
			preseeded: {
				'foundry/v1/sovereign/v1': [{ id: 'sum-ok', name: 'SHA256SUMS', bytes: origSums.length }],
				'foundry/v1/sovereign/v1/shards': [{ id: 's1', name: shardName, bytes: shardBytes }],
			},
			preseededContent: { 'sum-ok': origSums },
		})
		const resumePublisher = new DrivePublisher({ client: resumeClient })
		const resumed = await resumePublisher.publish({
			root: lakeRoot,
			release: 'v1',
			seal,
			resume: true,
		})
		expect(resumed.matched).toBe(true)
		expect(resumeClient.uploads.some((u) => u.name === shardName)).toBe(false)
		expect(resumeClient.uploads.some((u) => u.name === 'SHA256SUMS')).toBe(false)
		expect(resumeClient.uploads.at(-1)?.name).toBe('manifest.json')

		await expect(
			resumePublisher.publish({ root: lakeRoot, release: 'v1', seal, resume: true }),
		).rejects.toThrow(/non-empty remote release/i)

		const mismatchClient = createFakeDriveClient({
			preseeded: {
				'foundry/v1/sovereign/v1/shards': [{ id: 's1', name: shardName, bytes: shardBytes + 1 }],
			},
		})
		await expect(
			new DrivePublisher({ client: mismatchClient }).publish({
				root: lakeRoot,
				release: 'v1',
				seal,
				resume: true,
			}),
		).rejects.toThrow(/Resume aborted.*mismatches local/i)

		writeFileSync(
			sumsPath,
			origSums
				.split(/\r?\n/u)
				.filter((line) => !line.endsWith('  attribution.csv') && line.length > 0)
				.join('\n') + '\n',
			'utf8',
		)
		const missingAttrErr = await new DrivePublisher({ client: createFakeDriveClient() })
			.publish({
				root: lakeRoot,
				release: 'v1',
				seal,
				dry: true,
			})
			.catch((err: unknown) => err)
		expect(isFoundryError(missingAttrErr) && missingAttrErr.context?.['gate']).toBe('digest')
		writeFileSync(sumsPath, origSums, 'utf8')

		const attrPath = join(releaseDir, 'attribution.csv')
		const tamperedAttr =
			'source,licence,attribution\nres,MIT,"Confidential NVDA Attribution Leak"\n'
		writeFileSync(attrPath, tamperedAttr, 'utf8')
		const newAttrDigest = computeFileDigestSync(attrPath)
		const oldAttrDigest = origSums
			.split(/\r?\n/u)
			.find((line) => line.endsWith('  attribution.csv'))
			?.slice(0, 64)
		if (oldAttrDigest === undefined) {
			throw new Error('Expected attribution.csv digest in SHA256SUMS')
		}
		writeFileSync(sumsPath, origSums.replace(oldAttrDigest, newAttrDigest), 'utf8')
		const attrLeakErr = await new DrivePublisher({ client: createFakeDriveClient() })
			.publish({
				root: lakeRoot,
				release: 'v1',
				seal,
				dry: true,
			})
			.catch((err: unknown) => err)
		expect(isFoundryError(attrLeakErr) && attrLeakErr.context?.['gate']).toBe('provenance')

		const failingDrivePublisher = new DrivePublisher({
			client: {
				async mkdir() {
					throw new Error('remote mkdir socket reset')
				},
				async upload() {
					throw new Error('upload unreachable')
				},
				async list() {
					return []
				},
				async read() {
					return ''
				},
			},
		})
		const tmpFresh = createServerScratchDir('foundry-pub-gates-')
		disposers.push(() => tmpFresh.dispose())
		const ledgerPath = join(tmpFresh.path, 'looks.json')
		writeFileSync(ledgerPath, '[]', 'utf8')
		const freshSeal = new SealGuard({ database: join(tmpFresh.path, 'seal.sqlite') })
		disposers.push(() => freshSeal.close())
		freshSeal.build({ sealed: [sealedPath], ledgers: [ledgerPath] })
		await pipeline.ingest({
			release: 'v-gate',
			root: join(tmpFresh.path, 'lake'),
			inputs: [buildRawLakeInputFixture({ key: 'g-1' })],
			seal: freshSeal,
			compress: false,
		})
		const driveErr = await failingDrivePublisher
			.publish({ root: join(tmpFresh.path, 'lake'), release: 'v-gate', seal: freshSeal })
			.catch((err: unknown) => err)
		expect(isFoundryError(driveErr) && driveErr.context?.['gate']).toBe('publish')

		const driftedUploads: string[] = []
		const baseDelegate = createFakeDriveClient()
		const driftPublisher = new DrivePublisher({
			client: {
				mkdir: (p) => baseDelegate.mkdir(p),
				list: (id) => baseDelegate.list(id),
				read: (id) => baseDelegate.read(id),
				async upload(localPath, folderId, name) {
					driftedUploads.push(name)
					if (name === 'attribution.csv') {
						writeFileSync(ledgerPath, JSON.stringify([{ suite: 'drift' }]), 'utf8')
					}
					return baseDelegate.upload(localPath, folderId, name)
				},
			},
		})
		const driftErr = await driftPublisher
			.publish({
				root: join(tmpFresh.path, 'lake'),
				release: 'v-gate',
				seal: freshSeal,
				ledgers: [ledgerPath],
			})
			.catch((err: unknown) => err)
		expect(isFoundryError(driftErr) && driftErr.code).toBe('LOOK')
		expect(isFoundryError(driftErr) && driftErr.context?.['gate']).toBe('seal')
		expect(driftedUploads).not.toContain('manifest.json')
	})
})
