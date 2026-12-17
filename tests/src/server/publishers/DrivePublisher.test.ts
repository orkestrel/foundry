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
	createServerScratchDir,
	createStubDriveClient,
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

		const stubDrive = createStubDriveClient()
		const publisher = new DrivePublisher({ client: stubDrive })

		const dryRes = await publisher.publish({
			root: lakeRoot,
			release: 'v1',
			seal,
			dry: true,
		})
		expect(dryRes.dry).toBe(true)
		expect('matched' in dryRes).toBe(false)
		expect(stubDrive.uploads).toHaveLength(0)

		const liveRes = await publisher.publish({
			root: lakeRoot,
			release: 'v1',
			seal,
			dry: false,
		})
		expect(liveRes.dry).toBe(false)
		expect(liveRes.matched).toBe(true)
		expect(stubDrive.uploads.at(-1)?.name).toBe('manifest.json')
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

		const preseededDrive = createStubDriveClient({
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

		const publisher = new DrivePublisher({ client: createStubDriveClient() })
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
				client: createStubDriveClient({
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
				client: createStubDriveClient({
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

		const shardRawBytes = readFileSync(join(releaseDir, manifest.shards[0].path))
		const resumeClient = createStubDriveClient({
			preseeded: {
				'foundry/v1/sovereign/v1': [{ id: 'sum-ok', name: 'SHA256SUMS', bytes: origSums.length }],
				'foundry/v1/sovereign/v1/shards': [{ id: 's1', name: shardName, bytes: shardBytes }],
			},
			preseededContent: { 'sum-ok': origSums },
			preseededBytes: { s1: shardRawBytes },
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

		const mismatchClient = createStubDriveClient({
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
		const missingAttrErr = await new DrivePublisher({ client: createStubDriveClient() })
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
		const attrLeakErr = await new DrivePublisher({ client: createStubDriveClient() })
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
				async digest() {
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
		const baseDelegate = createStubDriveClient()
		const driftPublisher = new DrivePublisher({
			client: {
				mkdir: (p) => baseDelegate.mkdir(p),
				list: (id) => baseDelegate.list(id),
				read: (id) => baseDelegate.read(id),
				digest: (id) => baseDelegate.digest(id),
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

	it('verifies resume digests for shard/catalog/attribution, blocks extra root files before manifest upload, and scans row.language for seals', async () => {
		const tmp = createServerScratchDir('foundry-pub-r4-')
		disposers.push(() => tmp.dispose())

		const sealedPath = join(tmp.path, 'sealed.txt')
		writeFileSync(
			sealedPath,
			'Confidential sealed passage spanning more than eight consecutive tokens cleanly.',
			'utf8',
		)
		const seal = new SealGuard({ database: join(tmp.path, 'seal.sqlite') })
		disposers.push(() => seal.close())
		seal.build({ sealed: [sealedPath], ledgers: [], tickers: ['ORKX'] })

		const lakeRoot = join(tmp.path, 'lake')
		const pipeline = new LakePipeline({ shards: { compress: false } })
		await pipeline.ingest({
			release: 'v1',
			root: lakeRoot,
			inputs: [buildRawLakeInputFixture({ key: 'pub-r4-1' })],
			seal,
			compress: false,
		})

		const releaseDir = join(lakeRoot, 'zone2a-sovereign', 'v1')
		const manifest = JSON.parse(readFileSync(join(releaseDir, 'manifest.json'), 'utf8'))
		const shardName = manifest.shards[0].path.split('/').pop() ?? 'sovereign-v1-00000.jsonl'
		const shardBytesRaw = readFileSync(join(releaseDir, manifest.shards[0].path))
		const catalogBytesRaw = readFileSync(join(releaseDir, manifest.catalog.path))
		const attrBytesRaw = readFileSync(join(releaseDir, 'attribution.csv'))
		const sumsText = readFileSync(join(releaseDir, 'SHA256SUMS'), 'utf8')

		await expect(
			new DrivePublisher({
				client: createStubDriveClient({
					preseeded: {
						'foundry/v1/sovereign/v1': [
							{ id: 'sum-1', name: 'SHA256SUMS', bytes: sumsText.length },
						],
						'foundry/v1/sovereign/v1/shards': [
							{ id: 's-1', name: shardName, bytes: shardBytesRaw.length },
						],
					},
					preseededContent: { 'sum-1': sumsText },
					preseededBytes: { 's-1': Buffer.alloc(shardBytesRaw.length, 0x20) },
				}),
			}).publish({ root: lakeRoot, release: 'v1', seal, resume: true }),
		).rejects.toThrow(/shard.*SHA-256 digest mismatches/i)

		await expect(
			new DrivePublisher({
				client: createStubDriveClient({
					preseeded: {
						'foundry/v1/sovereign/v1': [
							{ id: 'sum-2', name: 'SHA256SUMS', bytes: sumsText.length },
						],
						'foundry/v1/sovereign/v1/catalog': [
							{ id: 'cat-1', name: 'sovereign-lake.sqlite', bytes: catalogBytesRaw.length },
						],
					},
					preseededContent: { 'sum-2': sumsText },
					preseededBytes: { 'cat-1': Buffer.alloc(catalogBytesRaw.length, 0x41) },
				}),
			}).publish({ root: lakeRoot, release: 'v1', seal, resume: true }),
		).rejects.toThrow(/catalog.*SHA-256 digest mismatches/i)

		await expect(
			new DrivePublisher({
				client: createStubDriveClient({
					preseeded: {
						'foundry/v1/sovereign/v1': [
							{ id: 'sum-3', name: 'SHA256SUMS', bytes: sumsText.length },
							{ id: 'att-1', name: 'attribution.csv', bytes: attrBytesRaw.length },
						],
					},
					preseededContent: { 'sum-3': sumsText },
					preseededBytes: { 'att-1': Buffer.alloc(attrBytesRaw.length, 0x78) },
				}),
			}).publish({ root: lakeRoot, release: 'v1', seal, resume: true }),
		).rejects.toThrow(/attribution\.csv SHA-256 digest mismatches/i)

		const extraRootDelegate = createStubDriveClient()
		const extraRootUploads: string[] = []
		const extraRootErr = await new DrivePublisher({
			client: {
				mkdir: (p) => extraRootDelegate.mkdir(p),
				read: (id) => extraRootDelegate.read(id),
				digest: (id) => extraRootDelegate.digest(id),
				async upload(localPath, folderId, name) {
					extraRootUploads.push(name)
					return extraRootDelegate.upload(localPath, folderId, name)
				},
				async list(folderId) {
					const listed = await extraRootDelegate.list(folderId)
					if (folderId === extraRootDelegate.folders.get('foundry/v1/sovereign/v1')) {
						return [...listed, { id: 'rogue-id', name: 'unexpected-root.txt', bytes: 12 }]
					}
					return listed
				},
			},
		})
			.publish({ root: lakeRoot, release: 'v1', seal })
			.catch((err: unknown) => err)
		expect(isFoundryError(extraRootErr)).toBe(true)
		expect(extraRootUploads).not.toContain('manifest.json')

		const shardFilePath = join(releaseDir, manifest.shards[0].path)
		const origShardRow = JSON.parse(readFileSync(shardFilePath, 'utf8').trim())
		const langLeakRow = { ...origShardRow, language: 'ORKX' }
		writeFileSync(shardFilePath, `${JSON.stringify(langLeakRow)}\n`, 'utf8')
		const newShardDigest = computeFileDigestSync(shardFilePath)
		const newShardBytes = readFileSync(shardFilePath).length
		writeFileSync(
			join(releaseDir, 'manifest.json'),
			JSON.stringify(
				{
					...manifest,
					totals: {
						...manifest.totals,
						raw: newShardBytes,
						compressed: newShardBytes,
					},
					shards: [
						{
							...manifest.shards[0],
							bytes: { raw: newShardBytes, compressed: newShardBytes },
							digest: { raw: newShardDigest },
						},
					],
				},
				undefined,
				'\t',
			),
			'utf8',
		)
		writeFileSync(
			join(releaseDir, 'SHA256SUMS'),
			sumsText.replace(/^[0-9a-f]{64}(?= {2}shards\/)/mu, newShardDigest),
			'utf8',
		)
		const langErr = await new DrivePublisher({ client: createStubDriveClient() })
			.publish({ root: lakeRoot, release: 'v1', seal, dry: true })
			.catch((err: unknown) => err)
		expect(isFoundryError(langErr) && langErr.context?.['gate']).toBe('provenance')

		await expect(
			new DrivePublisher({ client: createStubDriveClient() }).publish({
				root: lakeRoot,
				release: 'v1',
				seal,
				prefix: '../escape',
				dry: true,
			}),
		).rejects.toThrow(/Invalid Drive release prefix/i)

		const domainDriftRow = { ...origShardRow, domain: 'tampered-domain' }
		writeFileSync(shardFilePath, `${JSON.stringify(domainDriftRow)}\n`, 'utf8')
		const ddDigest = computeFileDigestSync(shardFilePath)
		const ddBytes = readFileSync(shardFilePath).length
		writeFileSync(
			join(releaseDir, 'manifest.json'),
			JSON.stringify(
				{
					...manifest,
					totals: { ...manifest.totals, raw: ddBytes, compressed: ddBytes },
					shards: [
						{
							...manifest.shards[0],
							bytes: { raw: ddBytes, compressed: ddBytes },
							digest: { raw: ddDigest },
						},
					],
				},
				undefined,
				'\t',
			),
			'utf8',
		)
		writeFileSync(
			join(releaseDir, 'SHA256SUMS'),
			sumsText.replace(/^[0-9a-f]{64}(?= {2}shards\/)/mu, ddDigest),
			'utf8',
		)
		await expect(
			new DrivePublisher({ client: createStubDriveClient() }).publish({
				root: lakeRoot,
				release: 'v1',
				seal,
				dry: true,
			}),
		).rejects.toThrow(/1:1 catalog reconciliation/i)
	})
})
