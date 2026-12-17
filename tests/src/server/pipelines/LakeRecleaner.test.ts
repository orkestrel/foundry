import { createScratch } from '@orkestrel/test/server'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { CatalogStore, LakePipeline, LakeRecleaner, SealGuard } from '@src/server'
import {
	buildRawLakeInputFixture,
	createCommitDriftSealGuard,
	executeRawSQLite,
	resignReleaseFixtures,
} from '../../../setupServer.js'

const disposers: Array<() => void> = []

describe('LakeRecleaner versioned lineage and tombstone propagation', () => {
	afterEach(() => {
		while (disposers.length > 0) {
			disposers.pop()?.()
		}
	})

	it('recleans canonical HTML rows cleanly, skips revoked rows, increments version, and tracks diffs', async () => {
		const tmp = createScratch({ prefix: 'foundry-rec-' })
		disposers.push(() => tmp.destroy())

		const sealedPath = join(tmp.path, 'sealed.txt')
		writeFileSync(
			sealedPath,
			'Audited sealed benchmark exclusion record exceeding eight words total.',
		)
		const seal = new SealGuard({ database: join(tmp.path, 'seal.sqlite') })
		disposers.push(() => seal.close())
		seal.build({ sealed: [sealedPath], ledgers: [] })

		const lakeRoot = join(tmp.path, 'lake')
		const pipeline = new LakePipeline({ shards: { compress: false } })
		await pipeline.ingest({
			release: 'v1',
			root: lakeRoot,
			inputs: [
				{
					...buildRawLakeInputFixture({
						key: 'html-retained',
						format: 'html',
						payload: '<p>Revenue rose 15 percent in fiscal 2025 cleanly.</p>',
					}),
					subdomain: 'equities',
				},
				buildRawLakeInputFixture({
					key: 'prose-updated',
					format: 'text',
					payload: 'Contact controller@example.org for quarterly reserve notes.',
				}),
				buildRawLakeInputFixture({
					key: 'prose-revoked',
					format: 'text',
					payload: 'Third sovereign paragraph scheduled for tombstone revocation before v2.',
				}),
			],
			seal,
			compress: false,
		})

		const v1CatalogPath = join(
			lakeRoot,
			'zone2a-sovereign',
			'v1',
			'catalog',
			'sovereign-lake.sqlite',
		)
		const v1Catalog = new CatalogStore({ zone: 'sovereign', path: v1CatalogPath })
		v1Catalog.open()
		const revokedTarget = [...v1Catalog.iterate({})].find((doc) => doc.key === 'prose-revoked')
		expect(revokedTarget).toBeDefined()
		v1Catalog.revoke({
			record: revokedTarget?.id ?? '',
			revocation: 'takedown',
			evidence: 'DMCA notice 2026-12',
			date: '2026-12-16',
		})
		v1Catalog.close()

		const recleaner = new LakeRecleaner({ shards: { compress: false } })
		const v2Result = await recleaner.reclean({
			root: lakeRoot,
			source: 'v1',
			release: 'v2',
			seal,
			compress: false,
		})

		expect(v2Result.manifest.version).toBe(2)
		expect(v2Result.manifest.totals.rows).toBe(2)
		expect(v2Result.diff.scanned).toBe(3)
		expect(v2Result.diff.retained).toBe(2)
		expect(v2Result.diff.dropped.revoked).toBe(1)

		const v2Catalog = new CatalogStore({
			zone: 'sovereign',
			path: join(lakeRoot, 'zone2a-sovereign', 'v2', 'catalog', 'sovereign-lake.sqlite'),
			readonly: true,
		})
		disposers.push(() => v2Catalog.close())
		v2Catalog.open()
		expect(v2Catalog.stats().revoked).toBe(0)
		const retainedDoc = v2Catalog.query({}).find((doc) => doc.key === 'html-retained')
		expect(retainedDoc?.taxonomy.subdomain).toBe('equities')
		expect(v2Catalog.query({}).some((doc) => doc.key === 'prose-revoked')).toBe(false)

		const stressCatalog = new CatalogStore({
			zone: 'stress',
			path: join(lakeRoot, 'zone1-parser-stress', 'parser-stress.sqlite'),
			readonly: true,
		})
		disposers.push(() => stressCatalog.close())
		stressCatalog.open()
		expect(stressCatalog.quarantines(10).some((q) => q.stage === 'tombstone')).toBe(true)
		stressCatalog.close()

		const proseDoc = [...v2Catalog.iterate({})].find((doc) => doc.key === 'prose-updated')
		if (proseDoc === undefined) {
			throw new Error('Expected prose-updated document in v2 catalog.')
		}
		const wCat = new CatalogStore({
			zone: 'sovereign',
			path: join(lakeRoot, 'zone2a-sovereign', 'v2', 'catalog', 'sovereign-lake.sqlite'),
		})
		wCat.open()
		wCat.revoke({
			record: proseDoc.id,
			revocation: 'takedown',
			evidence: 'Batch revocation carry test',
			date: '2026-12-16',
		})
		wCat.close()
		const smallBatchRecleaner = new LakeRecleaner({ batch: 1, shards: { compress: false } })
		const v3Result = await smallBatchRecleaner.reclean({
			root: lakeRoot,
			source: 'v2',
			release: 'v3',
			seal,
			compress: false,
		})
		expect(v3Result.manifest.version).toBe(3)
		expect(v3Result.diff.dropped.revoked).toBe(1)
	})

	it('refuses recleaning when source release checksums fail verification', async () => {
		const tmp = createScratch({ prefix: 'foundry-rec-bad-' })
		disposers.push(() => tmp.destroy())

		const sealedPath = join(tmp.path, 'sealed.txt')
		writeFileSync(sealedPath, 'Sealed record excluding overlapping prose spans cleanly.')
		const seal = new SealGuard({ database: join(tmp.path, 'seal.sqlite') })
		disposers.push(() => seal.close())
		seal.build({ sealed: [sealedPath], ledgers: [] })

		const lakeRoot = join(tmp.path, 'lake')
		const pipeline = new LakePipeline({ shards: { compress: false } })
		const ingested = await pipeline.ingest({
			release: 'v1',
			root: lakeRoot,
			inputs: [buildRawLakeInputFixture({ key: 'row-1' })],
			seal,
			compress: false,
		})
		const shardRel = ingested.sovereign?.shards[0]?.path ?? 'shards/sovereign-v1-00000.jsonl'
		writeFileSync(join(lakeRoot, 'zone2a-sovereign', 'v1', shardRel), '{"corrupt":true}\n', 'utf8')

		const recleaner = new LakeRecleaner({ shards: { compress: false } })
		await expect(
			recleaner.reclean({ root: lakeRoot, source: 'v1', release: 'v2', seal }),
		).rejects.toThrow(/SHA-256 mismatch/i)
	})

	it('refuses look ledger drift before mutating stress catalog and checks revoked source catalog integrity', async () => {
		const tmp = createScratch({ prefix: 'foundry-rec-r4-' })
		disposers.push(() => tmp.destroy())

		const sealedPath = join(tmp.path, 'sealed.txt')
		const ledgerPath = join(tmp.path, 'looks.json')
		writeFileSync(sealedPath, 'Sealed exclusion record text for recleaner ledger gate.', 'utf8')
		writeFileSync(ledgerPath, '[]', 'utf8')
		const seal = new SealGuard({ database: join(tmp.path, 'seal.sqlite') })
		disposers.push(() => seal.close())
		seal.build({ sealed: [sealedPath], ledgers: [ledgerPath] })

		const lakeRoot = join(tmp.path, 'lake')
		const pipeline = new LakePipeline({ shards: { compress: false } })
		await pipeline.ingest({
			release: 'v1',
			root: lakeRoot,
			inputs: [
				buildRawLakeInputFixture({
					key: 'rev-1',
					payload: 'Sovereign row scheduled for revocation before ledger drift test.',
				}),
				buildRawLakeInputFixture({
					key: 'keep-1',
					locator: 'https://example.org/keep-1',
					payload: 'Clean sovereign row remaining active during reclean ledger test.',
				}),
			],
			seal,
			compress: false,
			ledgers: [ledgerPath],
		})

		const catPath = join(lakeRoot, 'zone2a-sovereign', 'v1', 'catalog', 'sovereign-lake.sqlite')
		const cat = new CatalogStore({ zone: 'sovereign', path: catPath })
		cat.open()
		const revDoc = cat.query({}).find((d) => d.key === 'rev-1')
		if (revDoc === undefined) throw new Error('Expected rev-1 document.')
		cat.revoke({
			record: revDoc.id,
			revocation: 'takedown',
			evidence: 'Notice',
			date: '2026-12-16',
		})
		cat.close()

		writeFileSync(ledgerPath, JSON.stringify([{ suite: 'drift' }]), 'utf8')
		const recleaner = new LakeRecleaner({ shards: { compress: false } })
		await expect(
			recleaner.reclean({
				root: lakeRoot,
				source: 'v1',
				release: 'v2',
				seal,
				ledgers: [ledgerPath],
			}),
		).rejects.toThrow(/drifted/i)

		const stressDbPath = join(lakeRoot, 'zone1-parser-stress', 'parser-stress.sqlite')
		expect(existsSync(stressDbPath)).toBe(false)

		writeFileSync(ledgerPath, '[]', 'utf8')
		const manifestPath = join(lakeRoot, 'zone2a-sovereign', 'v1', 'manifest.json')
		const manifestObj = JSON.parse(readFileSync(manifestPath, 'utf8'))
		writeFileSync(
			manifestPath,
			JSON.stringify({
				...manifestObj,
				totals: { ...manifestObj.totals, rows: 999 },
			}),
			'utf8',
		)
		await expect(
			recleaner.reclean({
				root: lakeRoot,
				source: 'v1',
				release: 'v2-parity',
				seal,
				ledgers: [ledgerPath],
			}),
		).rejects.toThrow(/integrity mismatch/i)

		const v1ManifestObj = JSON.parse(readFileSync(manifestPath, 'utf8'))
		writeFileSync(manifestPath, JSON.stringify({ ...v1ManifestObj }, undefined, '\t'), 'utf8')
		const v1Res = await pipeline.ingest({
			release: 'v1-resplit',
			root: lakeRoot,
			inputs: [
				buildRawLakeInputFixture({
					key: 'split-key',
					payload: `${'Re-split multi chunk sentence '.repeat(1200)}\n\n${'Second block of v1 document '.repeat(1200)}`,
				}),
			],
			seal,
			compress: false,
			ledgers: [ledgerPath],
		})
		expect(v1Res.counts.sovereign).toBe(2)

		const resplitReclean = await recleaner.reclean({
			root: lakeRoot,
			source: 'v1-resplit',
			release: 'v2-resplit',
			seal,
			ledgers: [ledgerPath],
		})
		expect(resplitReclean.manifest.totals.rows).toBe(2)

		const retryRoot = join(tmp.path, 'retry-lake')
		const retryLedger = join(tmp.path, 'retry-looks.json')
		writeFileSync(retryLedger, '[]', 'utf8')
		await pipeline.ingest({
			release: 'v1-src',
			root: retryRoot,
			inputs: [
				buildRawLakeInputFixture({
					key: 'retry-keep',
					locator: 'https://example.org/retry-keep',
					payload: 'Sovereign row retained across retry after failed reclean cleanup.',
				}),
			],
			seal,
			compress: false,
			ledgers: [retryLedger],
		})
		const orphanStressShard = join(
			retryRoot,
			'zone1-parser-stress',
			'shards',
			'stress-v2-retry-00000.jsonl',
		)
		const orphanStressTmp = join(
			retryRoot,
			'zone1-parser-stress',
			'shards',
			'.stress-v2-retry-00000.jsonl.tmp',
		)
		mkdirSync(join(retryRoot, 'zone1-parser-stress', 'shards'), { recursive: true })
		writeFileSync(orphanStressTmp, '{"tmp":true}\n', 'utf8')
		await expect(
			recleaner.reclean({
				root: retryRoot,
				source: 'v1-src',
				release: 'v2-retry',
				seal: createCommitDriftSealGuard(seal, orphanStressShard),
				ledgers: [retryLedger],
			}),
		).rejects.toThrow(/Simulated post-ingest ledger drift/i)
		expect(existsSync(orphanStressShard)).toBe(false)
		expect(existsSync(orphanStressTmp)).toBe(false)

		const recovered = await recleaner.reclean({
			root: retryRoot,
			source: 'v1-src',
			release: 'v2-retry',
			seal,
			ledgers: [retryLedger],
		})
		expect(recovered.manifest.totals.rows).toBe(1)
		const stressDbRetry = join(retryRoot, 'zone1-parser-stress', 'parser-stress.sqlite')
		expect(existsSync(stressDbRetry)).toBe(false)

		await expect(
			recleaner.reclean({
				root: retryRoot,
				source: 'v1-src',
				release: 'v2-retry',
				seal,
				ledgers: [retryLedger],
			}),
		).rejects.toThrow(/already exists/i)

		// Reclean producing stress shards from flagged sovereign hygiene rows preserves live stress shards
		const stressRoot = join(tmp.path, 'stress-reclean-lake')
		await pipeline.ingest({
			release: 'v1',
			root: stressRoot,
			inputs: [
				buildRawLakeInputFixture({
					key: 'flagged-1',
					payload:
						'Initial clean sovereign guide paragraph exceeding minimum token lengths cleanly.',
				}),
				buildRawLakeInputFixture({
					key: 'clean-1',
					payload: 'Completely clean sovereign paragraph exceeding minimum token lengths.',
				}),
			],
			seal,
			compress: false,
		})
		const v1Dir = join(stressRoot, 'zone2a-sovereign', 'v1')
		const v1Shard = join(v1Dir, 'shards', 'sovereign-v1-00000.jsonl')
		const v1Lines = readFileSync(v1Shard, 'utf8')
			.trim()
			.split('\n')
			.map((line) => JSON.parse(line))
		const updatedV1Lines = v1Lines.map((row) => {
			if (row.key !== 'flagged-1') return row
			const flaggedText =
				'Reviewed sovereign guide note <script>markup</script> with flagged HTML markup.'
			const nextContent = createHash('sha256').update(flaggedText, 'utf8').digest('hex')
			executeRawSQLite(
				join(v1Dir, 'catalog', 'sovereign-lake.sqlite'),
				`UPDATE records SET content_sha256 = '${nextContent}' WHERE id = '${String(row.record)}';`,
			)
			return { ...row, text: flaggedText, content: nextContent, characters: flaggedText.length }
		})
		writeFileSync(
			v1Shard,
			`${updatedV1Lines.map((row) => JSON.stringify(row)).join('\n')}\n`,
			'utf8',
		)
		resignReleaseFixtures(v1Dir)

		const recleanWithStress = await recleaner.reclean({
			root: stressRoot,
			source: 'v1',
			release: 'v2',
			seal,
			compress: false,
		})
		expect(recleanWithStress.release).toBe('v2')
		const stressShardsDir = join(stressRoot, 'zone1-parser-stress', 'shards')
		expect(readdirSync(stressShardsDir).some((name) => name.startsWith('stress-v2-'))).toBe(true)

		// Recleaning rows with unscrubbed body PII replaces stale pre-scrub parent_sha256 digests and counts diff.updated
		const piiRecleanRoot = join(tmp.path, 'pii-reclean-lake')
		await pipeline.ingest({
			release: 'v1',
			root: piiRecleanRoot,
			inputs: [
				buildRawLakeInputFixture({
					key: 'pii-upgrade-1',
					payload: 'Clean sovereign baseline document awaiting legacy unscrubbed injection.',
				}),
			],
			seal,
			compress: false,
		})
		const piiV1Dir = join(piiRecleanRoot, 'zone2a-sovereign', 'v1')
		const piiV1Shard = join(piiV1Dir, 'shards', 'sovereign-v1-00000.jsonl')
		const piiRowOrig = JSON.parse(readFileSync(piiV1Shard, 'utf8').trim())
		const rawLegacyText = 'Customer record referencing 123-45-6789 before cleaner v1.2.0.'
		const rawLegacyContent = createHash('sha256').update(rawLegacyText, 'utf8').digest('hex')
		const rawLegacyParent = createHash('sha256')
			.update('legacy-pre-scrub-parent', 'utf8')
			.digest('hex')
		const legacyRow = {
			...piiRowOrig,
			text: rawLegacyText,
			content: rawLegacyContent,
			parent: rawLegacyParent,
			characters: rawLegacyText.length,
		}
		writeFileSync(piiV1Shard, `${JSON.stringify(legacyRow)}\n`, 'utf8')
		executeRawSQLite(
			join(piiV1Dir, 'catalog', 'sovereign-lake.sqlite'),
			`UPDATE records SET content_sha256 = '${rawLegacyContent}', parent_sha256 = '${rawLegacyParent}' WHERE id = '${String(piiRowOrig.record)}';`,
		)
		resignReleaseFixtures(piiV1Dir)
		const piiRecleaned = await recleaner.reclean({
			root: piiRecleanRoot,
			source: 'v1',
			release: 'v2',
			seal,
			compress: false,
		})
		expect(piiRecleaned.diff.updated).toBe(1)
		const piiV2Cat = new CatalogStore({
			zone: 'sovereign',
			path: join(piiRecleanRoot, 'zone2a-sovereign', 'v2', 'catalog', 'sovereign-lake.sqlite'),
			readonly: true,
		})
		piiV2Cat.open()
		const upgradedDocs = piiV2Cat.query({})
		expect(upgradedDocs).toHaveLength(1)
		expect(upgradedDocs[0]?.digests.parent).not.toBe(rawLegacyParent)
		piiV2Cat.close()
	})
})
