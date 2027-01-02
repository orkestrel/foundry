import { isRecord, parseJSON } from '@orkestrel/contract'
import { createRecorder } from '@orkestrel/test'
import { createScratch } from '@orkestrel/test/server'
import { createHash } from 'node:crypto'
import { subscribe, unsubscribe } from 'node:diagnostics_channel'
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { FOUNDRY_PII_VERSION, FoundryError, isFoundryError } from '@src/core'
import {
	CatalogStore,
	computeFileDigestSync,
	computePipelineWorkers,
	DrivePublisher,
	LakePipeline,
	readReleaseManifestFile,
	SealGuard,
} from '@src/server'
import {
	buildRawLakeInputFixture,
	createStubDriveClient,
	executeRawSQLite,
	resignReleaseFixtures,
} from '../../../setupServer.js'

const disposers: Array<() => void> = []

describe('DrivePublisher 4-gate zero-leak release chokepoint', () => {
	afterEach(() => {
		while (disposers.length > 0) {
			disposers.pop()?.()
		}
	})

	it('validates dry runs without matched field and publishes manifest.json strictly last', async () => {
		const tmp = createScratch({ prefix: 'foundry-pub-' })
		disposers.push(() => tmp.destroy())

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
		expect(
			stubDrive.reads.every((entry) => typeof entry.bytes === 'number' && entry.bytes > 0),
		).toBe(true)
		expect(
			stubDrive.digests.every((entry) => typeof entry.bytes === 'number' && entry.bytes > 0),
		).toBe(true)
	})

	it('refuses non-empty remote folders, tampered SHA256SUMS, revoked catalog records, and stale seals', async () => {
		const tmp = createScratch({ prefix: 'foundry-pub-fail-' })
		disposers.push(() => tmp.destroy())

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

		const releaseDir = join(lakeRoot, 'sovereign-lake', 'v1')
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
		const tmp = createScratch({ prefix: 'foundry-pub-r2-' })
		disposers.push(() => tmp.destroy())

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

		const releaseDir = join(lakeRoot, 'sovereign-lake', 'v1')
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
		const tmpFresh = createScratch({ prefix: 'foundry-pub-gates-' })
		disposers.push(() => tmpFresh.destroy())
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
	}, 20000)

	it('verifies resume digests for shard/catalog/attribution, blocks extra root files before manifest upload, and scans row.language for seals', async () => {
		const tmp = createScratch({ prefix: 'foundry-pub-r4-' })
		disposers.push(() => tmp.destroy())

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

		const releaseDir = join(lakeRoot, 'sovereign-lake', 'v1')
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
		const catalogDbPath = join(releaseDir, 'catalog', 'sovereign-lake.sqlite')
		const langLeakRow = { ...origShardRow, language: 'ORKX' }
		writeFileSync(shardFilePath, `${JSON.stringify(langLeakRow)}\n`, 'utf8')
		executeRawSQLite(catalogDbPath, "UPDATE records SET language = 'ORKX'")
		resignReleaseFixtures(releaseDir)
		const langErr = await new DrivePublisher({ client: createStubDriveClient() })
			.publish({ root: lakeRoot, release: 'v1', seal, dry: true })
			.catch((err: unknown) => err)
		expect(isFoundryError(langErr) && langErr.context?.['gate']).toBe('provenance')

		executeRawSQLite(catalogDbPath, "UPDATE records SET language = 'en'")
		for (const badPrefix of ['../escape', '-leading/v1', 'foundry/-bad']) {
			await expect(
				new DrivePublisher({ client: createStubDriveClient() }).publish({
					root: lakeRoot,
					release: 'v1',
					seal,
					prefix: badPrefix,
					dry: true,
				}),
			).rejects.toThrow(/Invalid Drive release prefix/i)
		}

		for (const mutatedRow of [
			{ ...origShardRow, domain: 'tampered-domain' },
			{ ...origShardRow, category: 'tampered-cat' },
			{ ...origShardRow, language: 'fr' },
			{ ...origShardRow, generator: 'tampered-gen' },
		]) {
			writeFileSync(shardFilePath, `${JSON.stringify(mutatedRow)}\n`, 'utf8')
			resignReleaseFixtures(releaseDir)
			await expect(
				new DrivePublisher({ client: createStubDriveClient() }).publish({
					root: lakeRoot,
					release: 'v1',
					seal,
					dry: true,
				}),
			).rejects.toThrow(/1:1 catalog reconciliation/i)
		}

		writeFileSync(shardFilePath, `${JSON.stringify(origShardRow)}\n`, 'utf8')
		resignReleaseFixtures(releaseDir)
		await expect(
			new DrivePublisher({
				client: createStubDriveClient({ corruptDigestName: 'sovereign-v1-00000.jsonl' }),
			}).publish({
				root: lakeRoot,
				release: 'v1',
				seal,
			}),
		).rejects.toThrow(/Remote SHA-256 digest verification failed/i)

		// Detect manifest.json TOCTOU tamper strictly before Gate 4 uploads manifest.json
		const manifestPath = join(releaseDir, 'manifest.json')
		const origManifest = readFileSync(manifestPath, 'utf8')
		const baseClient = createStubDriveClient()
		const uploadedNames: string[] = []
		await expect(
			new DrivePublisher({
				client: {
					...baseClient,
					mkdir: baseClient.mkdir.bind(baseClient),
					list: baseClient.list.bind(baseClient),
					read: baseClient.read.bind(baseClient),
					digest: baseClient.digest.bind(baseClient),
					async upload(localPath: string, folderId: string, name: string) {
						uploadedNames.push(name)
						const res = await baseClient.upload(localPath, folderId, name)
						if (name === 'SHA256SUMS') {
							writeFileSync(manifestPath, `${origManifest}\n`, 'utf8')
						}
						return res
					},
				},
			}).publish({
				root: lakeRoot,
				release: 'v1',
				seal,
			}),
		).rejects.toThrow(/Local manifest\.json changed/i)
		expect(uploadedNames).not.toContain('manifest.json')
		writeFileSync(manifestPath, origManifest, 'utf8')

		// Pre-upload local shard tamper is caught before uploading that shard
		const shardTamperBase = createStubDriveClient()
		const shardUploadedNames: string[] = []
		const origShardBytes = readFileSync(shardFilePath, 'utf8')
		await expect(
			new DrivePublisher({
				client: {
					...shardTamperBase,
					mkdir: shardTamperBase.mkdir.bind(shardTamperBase),
					list: shardTamperBase.list.bind(shardTamperBase),
					read: shardTamperBase.read.bind(shardTamperBase),
					digest: shardTamperBase.digest.bind(shardTamperBase),
					async upload(localPath: string, folderId: string, name: string) {
						shardUploadedNames.push(name)
						const res = await shardTamperBase.upload(localPath, folderId, name)
						if (name === 'SHA256SUMS') {
							writeFileSync(shardFilePath, `${origShardBytes}\n`, 'utf8')
						}
						return res
					},
				},
			}).publish({
				root: lakeRoot,
				release: 'v1',
				seal,
			}),
		).rejects.toThrow(/changed between Gate 2 validation and Gate 4 upload/i)
		expect(shardUploadedNames).toStrictEqual(['SHA256SUMS'])
		writeFileSync(shardFilePath, origShardBytes, 'utf8')
		resignReleaseFixtures(releaseDir)

		// Gate 3 rejects unscrubbed PII in catalog sources even when attribution.csv and SHA256SUMS match
		executeRawSQLite(
			catalogDbPath,
			"UPDATE sources SET publisher = 'Contact admin@example.com' WHERE 1 = 1;",
		)
		resignReleaseFixtures(releaseDir)
		await expect(
			new DrivePublisher({ client: createStubDriveClient() }).publish({
				root: lakeRoot,
				release: 'v1',
				seal,
				dry: true,
			}),
		).rejects.toThrow(/Unscrubbed PII detected in catalog source/i)

		// Gate 3 rejects catalog sources -> attribution.csv mismatch even on resigned harmless CSV
		const attrFilePath = join(releaseDir, 'attribution.csv')
		const origAttrCsv = readFileSync(attrFilePath, 'utf8')
		executeRawSQLite(
			catalogDbPath,
			"UPDATE sources SET publisher = 'Different Publisher Inc' WHERE 1 = 1;",
		)
		resignReleaseFixtures(releaseDir)
		await expect(
			new DrivePublisher({ client: createStubDriveClient() }).publish({
				root: lakeRoot,
				release: 'v1',
				seal,
				dry: true,
			}),
		).rejects.toThrow(/attribution\.csv does not match catalog sources table/i)
		writeFileSync(attrFilePath, origAttrCsv, 'utf8')
	}, 15_000)

	it('refuses stale cleaner versions, unscrubbed shard PII, swap journals, and active write locks', async () => {
		const tmp = createScratch({ prefix: 'foundry-pub-r10-' })
		disposers.push(() => tmp.destroy())

		const sealedFile = join(tmp.path, 'sealed.txt')
		writeFileSync(sealedFile, 'Strictly sealed benchmark passage for R10 publisher gates.', 'utf8')
		const seal = new SealGuard({
			database: join(tmp.path, 'seal.sqlite'),
			key: join(tmp.path, 'seal.key'),
		})
		disposers.push(() => seal.close())
		seal.build({ sealed: [sealedFile], ledgers: [] })

		const lakeRoot = join(tmp.path, 'lake-r10')
		await new LakePipeline({ shards: { compress: false } }).ingest({
			release: 'v1',
			root: lakeRoot,
			compress: false,
			seal,
			inputs: [
				buildRawLakeInputFixture({
					key: 'pub-r10-1',
					payload: 'Audited sovereign engineering note passing all hygiene rules cleanly.',
				}),
			],
		})
		const releaseDir = join(lakeRoot, 'sovereign-lake', 'v1')
		const catalogDbPath = join(releaseDir, 'catalog', 'sovereign-lake.sqlite')
		const shardFilePath = join(releaseDir, 'shards', 'sovereign-v1-00000.jsonl')
		const manifestPath = join(releaseDir, 'manifest.json')

		// Interrupted swap journal and active live write lock refuse at Gate 2
		const journalPath = join(lakeRoot, '.foundry-swap-journal.json')
		writeFileSync(journalPath, '{"staging":"x"}', 'utf8')
		const journalErr = await new DrivePublisher({ client: createStubDriveClient() })
			.publish({ root: lakeRoot, release: 'v1', seal, dry: true })
			.catch((err: unknown) => err)
		expect(isFoundryError(journalErr) && journalErr.context?.['gate']).toBe('digest')
		rmSync(journalPath, { force: true })

		const lockPath = join(lakeRoot, '.foundry-write.lock')
		writeFileSync(
			lockPath,
			JSON.stringify({ owner: 'writer', token: 't', pid: process.pid }),
			'utf8',
		)
		const lockErr = await new DrivePublisher({ client: createStubDriveClient() })
			.publish({ root: lakeRoot, release: 'v1', seal, dry: true })
			.catch((err: unknown) => err)
		expect(isFoundryError(lockErr) && lockErr.context?.['gate']).toBe('digest')
		rmSync(lockPath, { force: true })

		// Stale manifest cleaner versions refuse at Gate 2 (gate: 'provenance')
		const origManifestRaw = readFileSync(manifestPath, 'utf8')
		const origManifestObj = JSON.parse(origManifestRaw)
		writeFileSync(
			manifestPath,
			JSON.stringify({
				...origManifestObj,
				versions: { ...origManifestObj.versions, pii: '1.0.0', hygiene: '1.0.0' },
			}),
			'utf8',
		)
		const staleManErr = await new DrivePublisher({ client: createStubDriveClient() })
			.publish({ root: lakeRoot, release: 'v1', seal, dry: true })
			.catch((err: unknown) => err)
		expect(isFoundryError(staleManErr) && staleManErr.context?.['gate']).toBe('provenance')
		writeFileSync(manifestPath, origManifestRaw, 'utf8')

		// Stale catalog_meta cleaner versions refuse at Gate 2 (gate: 'provenance')
		executeRawSQLite(catalogDbPath, "UPDATE catalog_meta SET pii_version = '1.0.0' WHERE id = 1;")
		resignReleaseFixtures(releaseDir)
		const staleMetaErr = await new DrivePublisher({ client: createStubDriveClient() })
			.publish({ root: lakeRoot, release: 'v1', seal, dry: true })
			.catch((err: unknown) => err)
		expect(isFoundryError(staleMetaErr) && staleMetaErr.context?.['gate']).toBe('provenance')
		executeRawSQLite(
			catalogDbPath,
			`UPDATE catalog_meta SET pii_version = '${FOUNDRY_PII_VERSION}' WHERE id = 1;`,
		)

		// Unscrubbed PII in shard row text refuses at Gate 3 (gate: 'provenance')
		const origShardText = readFileSync(shardFilePath, 'utf8')
		const rowObj = JSON.parse(origShardText.trim())
		const piiText = 'Leak alice@example.com passed older cleaner rules.'
		const piiHash = createHash('sha256').update(piiText, 'utf8').digest('hex')
		writeFileSync(
			shardFilePath,
			`${JSON.stringify({ ...rowObj, text: piiText, content: piiHash, characters: piiText.length })}\n`,
			'utf8',
		)
		executeRawSQLite(
			catalogDbPath,
			`UPDATE records SET content_sha256 = '${piiHash}', char_count = ${String(piiText.length)} WHERE id = '${String(rowObj.record)}';`,
		)
		resignReleaseFixtures(releaseDir)
		const rowPiiErr = await new DrivePublisher({ client: createStubDriveClient() })
			.publish({ root: lakeRoot, release: 'v1', seal, dry: true })
			.catch((err: unknown) => err)
		expect(isFoundryError(rowPiiErr) && rowPiiErr.context?.['gate']).toBe('provenance')
		expect(existsSync(manifestPath)).toBe(true)
	})

	it.each(['versions.signals', 'signals'] as const)(
		'refuses a release whose manifest alone changes %s at Gate 2',
		async (member) => {
			const tmp = createScratch({ prefix: 'foundry-pub-signals-' })
			disposers.push(() => tmp.destroy())

			const sealedPath = join(tmp.path, 'sealed.txt')
			writeFileSync(sealedPath, 'Strictly sealed benchmark passage for signals member gates.')
			const seal = new SealGuard({ database: join(tmp.path, 'seal.sqlite') })
			disposers.push(() => seal.close())
			seal.build({ sealed: [sealedPath], ledgers: [] })

			const lakeRoot = join(tmp.path, 'lake')
			await new LakePipeline({ shards: { compress: false } }).ingest({
				release: 'v1',
				root: lakeRoot,
				inputs: [buildRawLakeInputFixture({ key: 'pub-signals-1' })],
				seal,
				compress: false,
			})
			const releaseDir = join(lakeRoot, 'sovereign-lake', 'v1')
			const publisher = new DrivePublisher({ client: createStubDriveClient() })
			const input = { root: lakeRoot, release: 'v1', seal, dry: true }
			expect((await publisher.publish(input)).dry).toBe(true)

			const manifest = readReleaseManifestFile(releaseDir)
			writeFileSync(
				join(releaseDir, 'manifest.json'),
				JSON.stringify(
					member === 'signals'
						? { ...manifest, signals: 'fast' }
						: { ...manifest, versions: { ...manifest.versions, signals: 'other-signals' } },
				),
				'utf8',
			)
			const refused = await publisher.publish(input).catch((err: unknown) => err)
			expect(refused).toMatchObject({ code: 'PUBLISH', context: { gate: 'provenance' } })
			expect(String(refused)).toContain('Stale catalog cleaner versions or signal mode')
			expect(String(refused)).toContain(
				`versions.signals=${manifest.versions.signals}, signals=${manifest.signals}; expected`,
			)
			expect(String(refused)).toContain(
				member === 'signals'
					? 'signals=fast). Re-clean'
					: 'versions.signals=other-signals, signals=',
			)
		},
	)

	it('refuses Gate 3 non-sovereign shard row evidence, field mismatch, quarantine events, and unexpected tables', async () => {
		const tmp = createScratch({ prefix: 'foundry-pub-g3-ext-' })
		disposers.push(() => tmp.destroy())

		const sealedPath = join(tmp.path, 'sealed.txt')
		writeFileSync(
			sealedPath,
			'Confidential sealed benchmark string with nine distinct words total.',
		)
		const seal = new SealGuard({ database: join(tmp.path, 'seal.sqlite') })
		disposers.push(() => seal.close())
		seal.build({ sealed: [sealedPath], ledgers: [] })

		const lakeRoot = join(tmp.path, 'lake')
		const pipeline = new LakePipeline({ shards: { compress: false } })
		await pipeline.ingest({
			release: 'v1',
			root: lakeRoot,
			inputs: [buildRawLakeInputFixture({ key: 'pub-ext-1' })],
			seal,
			compress: false,
		})

		const releaseDir = join(lakeRoot, 'sovereign-lake', 'v1')
		const catalogDbPath = join(releaseDir, 'catalog', 'sovereign-lake.sqlite')
		const shardFilePath = join(releaseDir, 'shards', 'sovereign-v1-00000.jsonl')
		const origCatalogBytes = readFileSync(catalogDbPath)
		const origShardBytes = readFileSync(shardFilePath)
		const parsedRow = parseJSON(origShardBytes.toString('utf8').trim())
		if (!isRecord(parsedRow)) {
			throw new FoundryError('Expected valid shard row fixture.', { code: 'PUBLISH' })
		}

		// Shard row carrying unicode-prefixed US-Gov statute fails Gate 3 sovereign licence check
		writeFileSync(
			shardFilePath,
			`${JSON.stringify({ ...parsedRow, licence: 'LicenseRef-US-Gov-PD', evidence: '\u03b117 U.S.C. \u00a7 105' })}\n`,
			'utf8',
		)
		resignReleaseFixtures(releaseDir)
		const badStatuteErr = await new DrivePublisher({ client: createStubDriveClient() })
			.publish({ root: lakeRoot, release: 'v1', seal, dry: true })
			.catch((err: unknown) => err)
		expect(isFoundryError(badStatuteErr) && badStatuteErr.context?.['gate']).toBe('provenance')

		// Restore and verify shard/catalog chunk count mismatch refuses at digest gate
		writeFileSync(catalogDbPath, origCatalogBytes)
		writeFileSync(shardFilePath, origShardBytes)
		writeFileSync(
			shardFilePath,
			`${JSON.stringify({ ...parsedRow, chunk: { index: 0, count: 2 } })}\n`,
			'utf8',
		)
		resignReleaseFixtures(releaseDir)
		const mismatchErr = await new DrivePublisher({ client: createStubDriveClient() })
			.publish({ root: lakeRoot, release: 'v1', seal, dry: true })
			.catch((err: unknown) => err)
		expect(isFoundryError(mismatchErr) && mismatchErr.context?.['gate']).toBe('digest')

		// Restore and verify non-empty quarantine_events in sovereign catalog refuses
		writeFileSync(catalogDbPath, origCatalogBytes)
		writeFileSync(shardFilePath, origShardBytes)
		executeRawSQLite(
			catalogDbPath,
			"INSERT INTO quarantine_events (item_key, source, format, stage, reason, detail, date) VALUES ('q1', 'src', 'markdown', 'hygiene', 'rogue_quarantine', NULL, '2026-12-16');",
		)
		resignReleaseFixtures(releaseDir)
		const quarErr = await new DrivePublisher({ client: createStubDriveClient() })
			.publish({ root: lakeRoot, release: 'v1', seal, dry: true })
			.catch((err: unknown) => err)
		expect(isFoundryError(quarErr) && quarErr.context?.['gate']).toBe('provenance')

		// Restore and verify unexpected user table in sqlite_master refuses
		writeFileSync(catalogDbPath, origCatalogBytes)
		writeFileSync(shardFilePath, origShardBytes)
		executeRawSQLite(catalogDbPath, 'CREATE TABLE rogue_table (payload TEXT) STRICT;')
		resignReleaseFixtures(releaseDir)
		const rogueTableErr = await new DrivePublisher({ client: createStubDriveClient() })
			.publish({ root: lakeRoot, release: 'v1', seal, dry: true })
			.catch((err: unknown) => err)
		expect(isFoundryError(rogueTableErr) && rogueTableErr.context?.['gate']).toBe('provenance')
	})

	it('refuses undeclared shard fields, duplicate JSON keys, unexpected schema objects, manifest PII, and location mismatches', async () => {
		const tmp = createScratch({ prefix: 'foundry-pub-r12-' })
		disposers.push(() => tmp.destroy())

		const sealedPath = join(tmp.path, 'sealed.txt')
		writeFileSync(sealedPath, 'Strictly sealed R12 benchmark sentence for chokepoint checks.')
		const seal = new SealGuard({ database: join(tmp.path, 'seal.sqlite') })
		disposers.push(() => seal.close())
		seal.build({ sealed: [sealedPath], ledgers: [] })

		const lakeRoot = join(tmp.path, 'lake')
		await new LakePipeline({ shards: { compress: false } }).ingest({
			release: 'v1',
			root: lakeRoot,
			inputs: [buildRawLakeInputFixture({ key: 'r12-pub-1' })],
			seal,
			compress: false,
		})
		const releaseDir = join(lakeRoot, 'sovereign-lake', 'v1')
		const catalogDbPath = join(releaseDir, 'catalog', 'sovereign-lake.sqlite')
		const shardFilePath = join(releaseDir, 'shards', 'sovereign-v1-00000.jsonl')
		const manifestPath = join(releaseDir, 'manifest.json')
		const origCatalogBytes = readFileSync(catalogDbPath)
		const origShardBytes = readFileSync(shardFilePath)
		const origManifestBytes = readFileSync(manifestPath)
		const parsedRow = parseJSON(origShardBytes.toString('utf8').trim())
		if (!isRecord(parsedRow)) {
			throw new FoundryError('Expected valid R12 shard row fixture.', { code: 'PUBLISH' })
		}

		// Undeclared top-level shard property refuses at Gate 3
		writeFileSync(
			shardFilePath,
			`${JSON.stringify({ ...parsedRow, raw_text: 'leak@example.com' })}\n`,
			'utf8',
		)
		resignReleaseFixtures(releaseDir)
		await expect(
			new DrivePublisher({ client: createStubDriveClient() }).publish({
				root: lakeRoot,
				release: 'v1',
				seal,
				dry: true,
			}),
		).rejects.toThrow(/Invalid LakeShardRow payload/i)

		// Undeclared nested chunk property refuses at Gate 3
		writeFileSync(
			shardFilePath,
			`${JSON.stringify({ ...parsedRow, chunk: { index: 0, count: 1, extra: 'leak' } })}\n`,
			'utf8',
		)
		resignReleaseFixtures(releaseDir)
		await expect(
			new DrivePublisher({ client: createStubDriveClient() }).publish({
				root: lakeRoot,
				release: 'v1',
				seal,
				dry: true,
			}),
		).rejects.toThrow(/Invalid LakeShardRow payload/i)

		// Duplicate JSON key smuggling raw text behind a clean duplicate key refuses through raw byte digest parity
		const canonicalLine = JSON.stringify(parsedRow)
		const dupKeyLine = `{"text":"leak@example.com",${canonicalLine.slice(1)}`
		writeFileSync(shardFilePath, `${dupKeyLine}\n`, 'utf8')
		resignReleaseFixtures(releaseDir)
		const dupKeyErr = await new DrivePublisher({ client: createStubDriveClient() })
			.publish({ root: lakeRoot, release: 'v1', seal, dry: true })
			.catch((err: unknown) => err)
		expect(isFoundryError(dupKeyErr) && dupKeyErr.code).toBe('ARCHIVE')

		// Unexpected column, view, and trigger on sovereign catalog refuse at Gate 3 provenance
		writeFileSync(shardFilePath, origShardBytes)
		for (const ddl of [
			'ALTER TABLE records ADD COLUMN leaked TEXT;',
			'CREATE VIEW rogue_view AS SELECT id FROM records;',
			'CREATE TRIGGER rogue_trig AFTER INSERT ON sources BEGIN SELECT 1; END;',
		]) {
			writeFileSync(catalogDbPath, origCatalogBytes)
			executeRawSQLite(catalogDbPath, ddl)
			resignReleaseFixtures(releaseDir)
			const schemaErr = await new DrivePublisher({ client: createStubDriveClient() })
				.publish({ root: lakeRoot, release: 'v1', seal, dry: true })
				.catch((err: unknown) => err)
			expect(isFoundryError(schemaErr) && schemaErr.context?.['gate']).toBe('provenance')
		}

		// Catalog location offset mismatch refuses at Gate 3 digest
		writeFileSync(catalogDbPath, origCatalogBytes)
		executeRawSQLite(catalogDbPath, 'UPDATE records SET byte_length = byte_length + 1;')
		resignReleaseFixtures(releaseDir)
		const locErr = await new DrivePublisher({ client: createStubDriveClient() })
			.publish({ root: lakeRoot, release: 'v1', seal, dry: true })
			.catch((err: unknown) => err)
		expect(isFoundryError(locErr) && locErr.context?.['gate']).toBe('digest')

		// Manifest carrying unscrubbed PII refuses at Gate 3 provenance
		writeFileSync(catalogDbPath, origCatalogBytes)
		writeFileSync(manifestPath, origManifestBytes)
		resignReleaseFixtures(releaseDir)
		const manifestObj = JSON.parse(readFileSync(manifestPath, 'utf8'))
		writeFileSync(
			manifestPath,
			JSON.stringify({
				...manifestObj,
				shards: [{ ...manifestObj.shards[0], id: 'sk-0123456789abcdef0123456789abcdef' }],
			}),
			'utf8',
		)
		const manifestPiiErr = await new DrivePublisher({ client: createStubDriveClient() })
			.publish({ root: lakeRoot, release: 'v1', seal, dry: true })
			.catch((err: unknown) => err)
		expect(isFoundryError(manifestPiiErr) && manifestPiiErr.context?.['gate']).toBe('provenance')

		// Rogue index on a declared catalog table refuses at Gate 3 provenance
		writeFileSync(manifestPath, origManifestBytes)
		writeFileSync(catalogDbPath, origCatalogBytes)
		executeRawSQLite(catalogDbPath, 'CREATE INDEX idx_rogue_key ON records (key);')
		resignReleaseFixtures(releaseDir)
		const rogueIndexErr = await new DrivePublisher({ client: createStubDriveClient() })
			.publish({ root: lakeRoot, release: 'v1', seal, dry: true })
			.catch((err: unknown) => err)
		expect(isFoundryError(rogueIndexErr) && rogueIndexErr.context?.['gate']).toBe('provenance')

		// Duplicate JSON keys inside manifest.json refuse at Gate 1 before upload
		writeFileSync(catalogDbPath, origCatalogBytes)
		resignReleaseFixtures(releaseDir)
		const freshManifestRaw = readFileSync(manifestPath, 'utf8').trim()
		writeFileSync(manifestPath, `{"zone":"stress",${freshManifestRaw.slice(1)}`, 'utf8')
		const dupManifestErr = await new DrivePublisher({ client: createStubDriveClient() })
			.publish({ root: lakeRoot, release: 'v1', seal, dry: false })
			.catch((err: unknown) => err)
		expect(isFoundryError(dupManifestErr) && dupManifestErr.code).toBe('PUBLISH')

		// Mid-publish seal vault rebuild refuses before uploading manifest.json
		writeFileSync(manifestPath, origManifestBytes)
		resignReleaseFixtures(releaseDir)
		const baseClient = createStubDriveClient()
		const midSealWriter = new SealGuard({ database: join(tmp.path, 'seal.sqlite') })
		disposers.push(() => midSealWriter.close())
		const extraSealed = join(tmp.path, 'mid-publish-sealed.txt')
		writeFileSync(
			extraSealed,
			'Mid-publish confidential sequence injected before manifest upload commit.',
			'utf8',
		)
		const initialDigest = seal.digest
		const midPubErr = await new DrivePublisher({
			client: {
				mkdir: (folderPath: string) => baseClient.mkdir(folderPath),
				list: (folderId: string) => baseClient.list(folderId),
				read: (fileId: string, bytes?: number) => baseClient.read(fileId, bytes),
				digest: (fileId: string, bytes?: number) => baseClient.digest(fileId, bytes),
				async upload(localPath: string, folderId: string, name: string) {
					if (name === 'SHA256SUMS' && seal.digest === initialDigest) {
						midSealWriter.build({ sealed: [sealedPath, extraSealed], ledgers: [] })
					}
					return await baseClient.upload(localPath, folderId, name)
				},
			},
		})
			.publish({ root: lakeRoot, release: 'v1', seal, dry: false })
			.catch((err: unknown) => err)
		expect(isFoundryError(midPubErr) && midPubErr.code).toBe('SEAL')
		expect(baseClient.uploads.some((entry) => entry.name === 'manifest.json')).toBe(false)

		const symlinkType: 'junction' | 'dir' = process.platform === 'win32' ? 'junction' : 'dir'
		const linkedReleaseDir = join(lakeRoot, 'sovereign-lake', 'v1-linked')
		mkdirSync(join(lakeRoot, 'sovereign-lake'), { recursive: true })
		symlinkSync(join(lakeRoot, 'sovereign-lake', 'v1'), linkedReleaseDir, symlinkType)
		const symPubErr = await new DrivePublisher({ client: createStubDriveClient() })
			.publish({ root: lakeRoot, release: 'v1-linked', seal, dry: true })
			.catch((err: unknown) => err)
		expect(isFoundryError(symPubErr) && symPubErr.code).toBe('PUBLISH')

		// Stage 3 R15 regression: control-char Drive prefix rejected as ARGUMENT
		const ctrlPrefixErr = await new DrivePublisher({ client: createStubDriveClient() })
			.publish({
				root: lakeRoot,
				release: 'v1',
				seal,
				dry: true,
				prefix: `foundry/bad${String.fromCharCode(7)}dir`,
			})
			.catch((err: unknown) => err)
		expect(isFoundryError(ctrlPrefixErr) && ctrlPrefixErr.code).toBe('ARGUMENT')

		// Stage 3 R16 P2-1: tombstones in sovereign catalog fail publish cleanly
		const tombRoot = join(tmp.path, 'lake-tomb')
		await new LakePipeline({ shards: { compress: false } }).ingest({
			release: 'v1-tomb',
			root: tombRoot,
			seal,
			inputs: [buildRawLakeInputFixture({ key: 'pub-r16-tomb' })],
		})
		const tombRelDir = join(tombRoot, 'sovereign-lake', 'v1-tomb')
		executeRawSQLite(
			join(tombRelDir, 'catalog', 'sovereign-lake.sqlite'),
			`INSERT INTO tombstones (record, revocation, evidence, date)
			 SELECT id, 'defect', 'manual revocation', '2026-12-17' FROM records LIMIT 1;`,
		)
		resignReleaseFixtures(tombRelDir)
		const tombPubErr = await new DrivePublisher({ client: createStubDriveClient() })
			.publish({ root: tombRoot, release: 'v1-tomb', seal, dry: true })
			.catch((err: unknown) => err)
		expect(isFoundryError(tombPubErr) && tombPubErr.code).toBe('SEAL')

		// Stage 3 R20: blank and control-char root paths reject cleanly
		for (const invalidRoot of ['', '   ', `bad\0pub`, 'bad\npub', 'bad\u0085pub']) {
			const rootErr = await new DrivePublisher({ client: createStubDriveClient() })
				.publish({ root: invalidRoot, release: 'v1', seal, dry: true })
				.catch((err: unknown) => err)
			expect(isFoundryError(rootErr) && rootErr.code).toBe('ARGUMENT')
		}
	})

	it('refuses tampered catalog line_number orderings (swapped, duplicate, and shifted)', async () => {
		const tmp = createScratch({ prefix: 'foundry-pub-lines-' })
		disposers.push(() => tmp.destroy())

		const sealedPath = join(tmp.path, 'sealed.txt')
		writeFileSync(
			sealedPath,
			'Strictly sealed benchmark passage for line number reconciliation checks.',
			'utf8',
		)
		const seal = new SealGuard({ database: join(tmp.path, 'seal.sqlite') })
		disposers.push(() => seal.close())
		seal.build({ sealed: [sealedPath], ledgers: [] })

		const lakeRoot = join(tmp.path, 'lake')
		await new LakePipeline({ shards: { compress: false } }).ingest({
			release: 'v1',
			root: lakeRoot,
			inputs: [
				buildRawLakeInputFixture({
					key: 'line-1',
					payload:
						'First distinct sovereign document covering compiler register allocation invariants cleanly.',
				}),
				buildRawLakeInputFixture({
					key: 'line-2',
					payload:
						'Second distinct sovereign document covering distributed consensus quorum safety cleanly.',
				}),
			],
			seal,
			compress: false,
		})

		const releaseDir = join(lakeRoot, 'sovereign-lake', 'v1')
		const catalogDbPath = join(releaseDir, 'catalog', 'sovereign-lake.sqlite')
		const shardFilePath = join(releaseDir, 'shards', 'sovereign-v1-00000.jsonl')
		const origCatalogBytes = readFileSync(catalogDbPath)
		const lines = readFileSync(shardFilePath, 'utf8').trim().split('\n')
		expect(lines).toHaveLength(2)
		const firstRow = parseJSON(lines[0] ?? '')
		const secondRow = parseJSON(lines[1] ?? '')
		if (!isRecord(firstRow) || !isRecord(secondRow)) {
			throw new FoundryError('Expected two valid shard rows.', { code: 'PUBLISH' })
		}
		const firstId = String(firstRow['record'])
		const secondId = String(secondRow['record'])
		expect(firstId).not.toBe(secondId)

		const baseline = await new DrivePublisher({ client: createStubDriveClient() }).publish({
			root: lakeRoot,
			release: 'v1',
			seal,
			dry: true,
		})
		expect(baseline.dry).toBe(true)

		for (const tamperSQL of [
			`UPDATE records SET line_number = CASE WHEN id = '${firstId}' THEN 2 ELSE 1 END;`,
			'UPDATE records SET line_number = 1;',
			'UPDATE records SET line_number = line_number + 1;',
		]) {
			writeFileSync(catalogDbPath, origCatalogBytes)
			executeRawSQLite(catalogDbPath, tamperSQL)
			resignReleaseFixtures(releaseDir)
			const lineErr = await new DrivePublisher({ client: createStubDriveClient() })
				.publish({ root: lakeRoot, release: 'v1', seal, dry: true })
				.catch((err: unknown) => err)
			expect(isFoundryError(lineErr) && lineErr.code).toBe('PUBLISH')
			expect(isFoundryError(lineErr) && lineErr.context?.['gate']).toBe('digest')
		}
	})

	it('starts the host-derived worker count when the workers option is absent', async () => {
		const tmp = createScratch({ prefix: 'foundry-pub-default-' })
		disposers.push(() => tmp.destroy())

		const sealedPath = join(tmp.path, 'sealed.txt')
		writeFileSync(
			sealedPath,
			'Confidential default-count sealed evaluation phrase spanning nine words.',
		)
		const seal = new SealGuard({ database: join(tmp.path, 'seal.sqlite') })
		disposers.push(() => seal.close())
		seal.build({ sealed: [sealedPath], ledgers: [] })

		const lakeRoot = join(tmp.path, 'lake')
		await new LakePipeline({ shards: { compress: false, limit: 1 } }).ingest({
			release: 'v1',
			root: lakeRoot,
			inputs: Array.from({ length: 9 }, (_, index) =>
				buildRawLakeInputFixture({
					key: `default-doc-${String(index)}`,
					payload: `Regional freight ledger ${String(index)} lists harbor tonnage ${String(index * 17)} beside rainfall marker${String(index * 31)} and orchard yields.`,
				}),
			),
			seal,
			compress: false,
		})
		// Nine shards exceed the default limit of 8, so the shard count never caps the pool.
		const manifest = JSON.parse(
			readFileSync(join(lakeRoot, 'sovereign-lake', 'v1', 'manifest.json'), 'utf8'),
		)
		expect(manifest.shards).toHaveLength(9)

		const created = createRecorder<readonly [event: unknown, channel: string | symbol]>()
		subscribe('worker_threads', created.handler)
		disposers.push(() => {
			unsubscribe('worker_threads', created.handler)
		})
		await new DrivePublisher({ client: createStubDriveClient() }).publish({
			root: lakeRoot,
			release: 'v1',
			seal,
			dry: true,
		})
		const hostCount = computePipelineWorkers(availableParallelism())
		expect(created.count).toBe(hostCount)

		// An explicit count of 1 outranks the default and verifies on the calling thread.
		await new DrivePublisher({ client: createStubDriveClient(), workers: 1 }).publish({
			root: lakeRoot,
			release: 'v1',
			seal,
			dry: true,
		})
		expect(created.count).toBe(hostCount)
	}, 120_000)

	it('publishes, dry-runs, resumes, and fails closed across multi-shard zstd releases with workers', async () => {
		const tmp = createScratch({ prefix: 'foundry-pub-workers-' })
		disposers.push(() => tmp.destroy())

		expect(() => new DrivePublisher({ client: createStubDriveClient(), workers: 0 })).toThrow(
			/Invalid|workers/i,
		)
		expect(() => new DrivePublisher({ client: createStubDriveClient(), workers: 65 })).toThrow(
			/Invalid|workers/i,
		)

		const sealedPath = join(tmp.path, 'sealed.txt')
		writeFileSync(
			sealedPath,
			'Confidential multi-worker sealed evaluation phrase spanning nine words.',
			'utf8',
		)
		const seal = new SealGuard({ database: join(tmp.path, 'seal.sqlite') })
		disposers.push(() => seal.close())
		seal.build({ sealed: [sealedPath], ledgers: [] })

		const lakeRoot = join(tmp.path, 'lake')
		const inputs = Array.from({ length: 12 }, (_, idx) =>
			buildRawLakeInputFixture({
				key: `mw-doc-${String(idx)}`,
				payload: `Multi-worker sovereign corpus article ${String(idx)} discussing quarterly liquidity ratios, treasury yields, and reserve adequacy buffers cleanly. ${'Padding prose segment verifying zstd shard rotation invariants. '.repeat(6)}`,
			}),
		)
		await new LakePipeline({ shards: { compress: true, limit: 2048 } }).ingest({
			release: 'v1',
			root: lakeRoot,
			inputs,
			seal,
			compress: true,
		})

		const releaseDir = join(lakeRoot, 'sovereign-lake', 'v1')
		const manifestPath = join(releaseDir, 'manifest.json')
		const origManifestRaw = readFileSync(manifestPath, 'utf8')
		const manifestObj = JSON.parse(origManifestRaw)
		expect(manifestObj.shards.length).toBeGreaterThanOrEqual(3)

		const dryClient = createStubDriveClient()
		const dryRes = await new DrivePublisher({ client: dryClient, workers: 4 }).publish({
			root: lakeRoot,
			release: 'v1',
			seal,
			dry: true,
		})
		expect(dryRes.dry).toBe(true)
		expect(dryClient.uploads).toHaveLength(0)

		const liveClient = createStubDriveClient()
		const liveRes = await new DrivePublisher({ client: liveClient, workers: 4 }).publish({
			root: lakeRoot,
			release: 'v1',
			seal,
			dry: false,
		})
		expect(liveRes.dry).toBe(false)
		expect(liveRes.matched).toBe(true)
		expect(liveClient.uploads[0]?.name).toBe('SHA256SUMS')
		expect(liveClient.uploads.at(-1)?.name).toBe('manifest.json')

		// Resume with workers > 1 after partial upload (SHA256SUMS + first shard already uploaded)
		const resumeClient = createStubDriveClient()
		const remoteRootId = await resumeClient.mkdir('foundry/v1/sovereign/v1')
		const remoteShardsId = await resumeClient.mkdir('foundry/v1/sovereign/v1/shards')
		await resumeClient.upload(join(releaseDir, 'SHA256SUMS'), remoteRootId, 'SHA256SUMS')
		const firstShardPath = join(releaseDir, manifestObj.shards[0].path)
		const firstShardName = String(manifestObj.shards[0].path).split('/').at(-1) ?? ''
		await resumeClient.upload(firstShardPath, remoteShardsId, firstShardName)
		const resumeRes = await new DrivePublisher({ client: resumeClient, workers: 4 }).publish({
			root: lakeRoot,
			release: 'v1',
			seal,
			dry: false,
			resume: true,
		})
		expect(resumeRes.matched).toBe(true)
		expect(resumeClient.uploads.at(-1)?.name).toBe('manifest.json')

		// Uncompressed multi-shard fixture for fast fail-closed Gate 3 parallel tests
		const rawRoot = join(tmp.path, 'lake-raw')
		await new LakePipeline({ shards: { compress: false, limit: 2048 } }).ingest({
			release: 'v1',
			root: rawRoot,
			inputs,
			seal,
			compress: false,
		})
		const rawReleaseDir = join(rawRoot, 'sovereign-lake', 'v1')
		const rawCatalogDb = join(rawReleaseDir, 'catalog', 'sovereign-lake.sqlite')
		const rawManifest = JSON.parse(readFileSync(join(rawReleaseDir, 'manifest.json'), 'utf8'))
		expect(rawManifest.shards.length).toBeGreaterThanOrEqual(3)
		const shardAPath = join(rawReleaseDir, rawManifest.shards[0].path)
		const shardBPath = join(rawReleaseDir, rawManifest.shards[1].path)
		const origCatalogBytes = readFileSync(rawCatalogDb)
		const origShardABytes = readFileSync(shardAPath)
		const origShardBBytes = readFileSync(shardBPath)
		const shardARows = origShardABytes
			.toString('utf8')
			.trim()
			.split('\n')
			.map((line) => JSON.parse(line))
		const shardBRows = origShardBBytes
			.toString('utf8')
			.trim()
			.split('\n')
			.map((line) => JSON.parse(line))

		// Fail-closed: unscrubbed PII inside shard row under workers > 1
		const piiText = 'Parallel leak bob@example.com in shard row.'
		const piiHash = createHash('sha256').update(piiText, 'utf8').digest('hex')
		const piiRows = [
			{ ...shardARows[0], text: piiText, content: piiHash, characters: piiText.length },
			...shardARows.slice(1),
		]
		writeFileSync(
			shardAPath,
			`${piiRows.map((entry) => JSON.stringify(entry)).join('\n')}\n`,
			'utf8',
		)
		executeRawSQLite(
			rawCatalogDb,
			`UPDATE records SET content_sha256 = '${piiHash}', char_count = ${String(piiText.length)} WHERE id = '${String(shardARows[0].record)}';`,
		)
		resignReleaseFixtures(rawReleaseDir)
		const piiWorkerErr = await new DrivePublisher({ client: createStubDriveClient(), workers: 4 })
			.publish({ root: rawRoot, release: 'v1', seal, dry: true })
			.catch((err: unknown) => err)
		expect(isFoundryError(piiWorkerErr) && piiWorkerErr.code).toBe('SEAL')
		expect(isFoundryError(piiWorkerErr) && piiWorkerErr.context?.['gate']).toBe('provenance')

		// Fail-closed: sealed exclusion hit inside shard row under workers > 1
		writeFileSync(rawCatalogDb, origCatalogBytes)
		const leakText = 'Confidential multi-worker sealed evaluation phrase spanning nine words.'
		const leakHash = createHash('sha256').update(leakText, 'utf8').digest('hex')
		const leakRows = [
			{ ...shardBRows[0], text: leakText, content: leakHash, characters: leakText.length },
			...shardBRows.slice(1),
		]
		writeFileSync(shardAPath, origShardABytes)
		writeFileSync(
			shardBPath,
			`${leakRows.map((entry) => JSON.stringify(entry)).join('\n')}\n`,
			'utf8',
		)
		executeRawSQLite(
			rawCatalogDb,
			`UPDATE records SET content_sha256 = '${leakHash}', char_count = ${String(leakText.length)} WHERE id = '${String(shardBRows[0].record)}';`,
		)
		resignReleaseFixtures(rawReleaseDir)
		const sealWorkerErr = await new DrivePublisher({ client: createStubDriveClient(), workers: 4 })
			.publish({ root: rawRoot, release: 'v1', seal, dry: true })
			.catch((err: unknown) => err)
		expect(isFoundryError(sealWorkerErr) && sealWorkerErr.code).toBe('SEAL')
		expect(isFoundryError(sealWorkerErr) && sealWorkerErr.context?.['gate']).toBe('provenance')

		// Fail-closed: cross-shard duplicate record ID under workers > 1
		const dupRoot = join(tmp.path, 'lake-dup')
		await new LakePipeline({ shards: { compress: false, limit: 1 } }).ingest({
			release: 'v1',
			root: dupRoot,
			inputs: [
				buildRawLakeInputFixture({
					key: 'dup-doc-1',
					payload: 'Alpha sovereign record holding identical token count across shards cleanly.',
				}),
				buildRawLakeInputFixture({
					key: 'dup-doc-2',
					payload: 'Municipal auditors reviewed pension reserves before quarterly debt matured.',
				}),
			],
			seal,
			compress: false,
		})
		const dupReleaseDir = join(dupRoot, 'sovereign-lake', 'v1')
		const dupManifestPath = join(dupReleaseDir, 'manifest.json')
		const dupManifestObj = JSON.parse(readFileSync(dupManifestPath, 'utf8'))
		expect(dupManifestObj.shards).toHaveLength(2)
		const firstDupShard = dupManifestObj.shards[0]
		const dupCopyRel = 'shards/sovereign-v1-00000-dup.jsonl'
		writeFileSync(
			join(dupReleaseDir, dupCopyRel),
			readFileSync(join(dupReleaseDir, firstDupShard.path)),
		)
		const nextDupManifest = {
			...dupManifestObj,
			shards: [firstDupShard, { ...firstDupShard, path: dupCopyRel }],
			totals: {
				...dupManifestObj.totals,
				raw: firstDupShard.bytes.raw * 2,
				compressed: firstDupShard.bytes.compressed * 2,
			},
		}
		writeFileSync(dupManifestPath, `${JSON.stringify(nextDupManifest, null, 2)}\n`, 'utf8')
		const dupCatalogDigest = nextDupManifest.catalog.digest
		const dupAttrDigest = computeFileDigestSync(join(dupReleaseDir, 'attribution.csv'))
		const dupShardDigest = firstDupShard.digest.raw
		writeFileSync(
			join(dupReleaseDir, 'SHA256SUMS'),
			[
				`${dupCatalogDigest}  ${nextDupManifest.catalog.path}`,
				`${dupAttrDigest}  attribution.csv`,
				`${dupShardDigest}  ${firstDupShard.path}`,
				`${dupShardDigest}  ${dupCopyRel}`,
			].join('\n') + '\n',
			'utf8',
		)
		const dupWorkerErr = await new DrivePublisher({ client: createStubDriveClient(), workers: 2 })
			.publish({ root: dupRoot, release: 'v1', seal, dry: true })
			.catch((err: unknown) => err)
		expect(isFoundryError(dupWorkerErr) && dupWorkerErr.code).toBe('PUBLISH')
		expect(isFoundryError(dupWorkerErr) && dupWorkerErr.context?.['gate']).toBe('digest')
		expect(dupWorkerErr instanceof Error ? dupWorkerErr.message : '').toMatch(
			/Duplicate shard record/i,
		)
	}, 120_000)
})
