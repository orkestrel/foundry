import type { LakeSignalMode } from '@src/core'
import type { FoundryMetricHandler } from '@src/server'
import { isRecord, parseJSON } from '@orkestrel/contract'
import { createRecorder } from '@orkestrel/test'
import { createScratch } from '@orkestrel/test/server'
import { createHash } from 'node:crypto'
import { subscribe, unsubscribe } from 'node:diagnostics_channel'
import {
	cpSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs'
import { availableParallelism } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { isFoundryOrigin, isLakeSourceFormat, isLakeStructure } from '@src/core'
import {
	CatalogStore,
	computePipelineWorkers,
	FOUNDRY_SIGNALS_VERSION,
	LakePipeline,
	LakeRecleaner,
	readReleaseManifestFile,
	SealGuard,
	ShardStore,
} from '@src/server'
import hygieneCorpus from '../../../fixtures/hygiene.json' with { type: 'json' }
import signalsCorpus from '../../../fixtures/signals.json' with { type: 'json' }
import {
	buildRawLakeInputFixture,
	collectMetricReadings,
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

		const v1CatalogPath = join(lakeRoot, 'sovereign-lake', 'v1', 'catalog', 'sovereign-lake.sqlite')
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
			path: join(lakeRoot, 'sovereign-lake', 'v2', 'catalog', 'sovereign-lake.sqlite'),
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
			path: join(lakeRoot, 'stress-lake', 'stress-lake.sqlite'),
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
			path: join(lakeRoot, 'sovereign-lake', 'v2', 'catalog', 'sovereign-lake.sqlite'),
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

	it('starts the host-derived worker count when the workers option is absent', async () => {
		const tmp = createScratch({ prefix: 'foundry-rec-default-' })
		disposers.push(() => tmp.destroy())

		const sealedPath = join(tmp.path, 'sealed.txt')
		writeFileSync(sealedPath, 'Sealed record excluding overlapping prose spans cleanly.')
		const seal = new SealGuard({ database: join(tmp.path, 'seal.sqlite') })
		disposers.push(() => seal.close())
		seal.build({ sealed: [sealedPath], ledgers: [] })

		const lakeRoot = join(tmp.path, 'lake')
		// The 65th source row outgrows the probe, so the reclean starts a pool.
		const source = await new LakePipeline({ workers: 1, shards: { compress: false } }).ingest({
			release: 'v1',
			root: lakeRoot,
			inputs: Array.from({ length: 65 }, (_, index) =>
				buildRawLakeInputFixture({
					key: `row-${String(index)}`,
					payload: `Regional freight ledger ${String(index)} lists harbor tonnage ${String(index * 17)} beside rainfall marker${String(index * 31)} and orchard yields.`,
				}),
			),
			seal,
			compress: false,
		})
		expect(source.counts.sovereign).toBe(65)

		const created = createRecorder<readonly [event: unknown, channel: string | symbol]>()
		subscribe('worker_threads', created.handler)
		disposers.push(() => {
			unsubscribe('worker_threads', created.handler)
		})
		await new LakeRecleaner({ shards: { compress: false } }).reclean({
			root: lakeRoot,
			source: 'v1',
			release: 'v2',
			seal,
			compress: false,
		})
		const hostCount = computePipelineWorkers(availableParallelism())
		expect(created.count).toBe(hostCount)

		// An explicit count of 1 outranks the default and cleans on the calling thread.
		await new LakeRecleaner({ workers: 1, shards: { compress: false } }).reclean({
			root: lakeRoot,
			source: 'v1',
			release: 'v3',
			seal,
			compress: false,
		})
		expect(created.count).toBe(hostCount)
	}, 120_000)

	// A marked catalog row holds a value no evaluator computes, so the target shows which side decided it.
	it.each<{
		readonly label: string
		readonly options: { readonly reuse?: boolean; readonly signals?: LakeSignalMode }
		readonly workers: number
		readonly versions: Readonly<Record<string, string>>
		readonly stored: LakeSignalMode
		readonly revoked: readonly string[]
		readonly hygiene: 'marked' | 'truth'
		readonly signals: 'marked' | 'truth'
	}>([
		{
			label: 'every release input matches',
			options: {},
			workers: 1,
			versions: {},
			stored: 'full',
			revoked: [],
			hygiene: 'marked',
			signals: 'marked',
		},
		{
			label: 'every release input matches',
			options: { reuse: true },
			workers: 2,
			versions: {},
			stored: 'full',
			revoked: [],
			hygiene: 'marked',
			signals: 'marked',
		},
		{
			label: 'reuse is false',
			options: { reuse: false },
			workers: 1,
			versions: {},
			stored: 'full',
			revoked: [],
			hygiene: 'truth',
			signals: 'truth',
		},
		{
			label: 'reuse is false',
			options: { reuse: false },
			workers: 2,
			versions: {},
			stored: 'full',
			revoked: [],
			hygiene: 'truth',
			signals: 'truth',
		},
		{
			label: 'the stored signals version differs',
			options: {},
			workers: 1,
			versions: { signals: '0.0.1' },
			stored: 'full',
			revoked: [],
			hygiene: 'marked',
			signals: 'truth',
		},
		{
			label: 'the stored hygiene version differs',
			options: {},
			workers: 1,
			versions: { hygiene: '0.0.1' },
			stored: 'full',
			revoked: [],
			hygiene: 'truth',
			signals: 'marked',
		},
		{
			label: 'the stored mode is fast',
			options: {},
			workers: 1,
			versions: {},
			stored: 'fast',
			revoked: [],
			hygiene: 'marked',
			signals: 'truth',
		},
		{
			label: 'the active mode is fast',
			options: { signals: 'fast' },
			workers: 1,
			versions: {},
			stored: 'full',
			revoked: [],
			hygiene: 'marked',
			signals: 'truth',
		},
		{
			label: 'a revocation moved the catalog digest',
			options: {},
			workers: 1,
			versions: {},
			stored: 'full',
			revoked: ['row-7'],
			hygiene: 'truth',
			signals: 'truth',
		},
	])(
		'writes $hygiene hygiene and $signals signals at $workers workers when $label',
		async ({ options, workers, versions, stored, revoked, hygiene, signals }) => {
			const tmp = createScratch({ prefix: 'foundry-rec-reuse-' })
			disposers.push(() => tmp.destroy())
			const sealedPath = join(tmp.path, 'sealed.txt')
			writeFileSync(sealedPath, 'Sealed record excluding overlapping prose spans cleanly.')
			const seal = new SealGuard({ database: join(tmp.path, 'seal.sqlite') })
			disposers.push(() => seal.close())
			seal.build({ sealed: [sealedPath], ledgers: [] })

			const root = join(tmp.path, 'lake')
			// The 65th source row outgrows the probe, so a count above 1 cleans through a pool.
			const source = await new LakePipeline({ workers: 1, shards: { compress: false } }).ingest({
				release: 'v1',
				root,
				inputs: Array.from({ length: 66 }, (_, index) =>
					buildRawLakeInputFixture({
						key: `row-${String(index)}`,
						payload: `Regional freight ledger ${String(index)} lists harbor tonnage ${String(index * 17)} beside rainfall marker${String(index * 31)} and orchard yields.`,
					}),
				),
				seal,
				compress: false,
			})
			expect(source.counts.sovereign).toBe(66)
			// The unmarked source gives the true values under the active mode.
			await new LakeRecleaner({
				...options,
				workers: 1,
				reuse: false,
				shards: { compress: false },
			}).reclean({ root, source: 'v1', release: 'truth', seal, compress: false })

			const directory = join(root, 'sovereign-lake', 'v1')
			const path = join(directory, 'catalog', 'sovereign-lake.sqlite')
			executeRawSQLite(
				path,
				'UPDATE records SET decl_count = decl_count + 1000, quality_score = 0.5',
			)
			const manifest = readReleaseManifestFile(directory)
			writeFileSync(
				join(directory, 'manifest.json'),
				JSON.stringify({
					...manifest,
					versions: { ...manifest.versions, ...versions },
					signals: stored,
				}),
				'utf8',
			)
			resignReleaseFixtures(directory)
			// A writable open alone moves the catalog digest, so only a revoking case opens the source.
			for (const key of revoked) {
				const catalog = new CatalogStore({ zone: 'sovereign', path })
				disposers.push(() => catalog.close())
				catalog.open()
				const record = catalog.query({}).find((document) => document.key === key)?.id ?? ''
				expect(
					catalog.revoke({
						record,
						revocation: 'takedown',
						evidence: 'Notice',
						date: '2026-12-16',
					}),
				).toBe(true)
				catalog.close()
			}

			const created = createRecorder<readonly [event: unknown, channel: string | symbol]>()
			subscribe('worker_threads', created.handler)
			disposers.push(() => {
				unsubscribe('worker_threads', created.handler)
			})
			await new LakeRecleaner({ ...options, workers, shards: { compress: false } }).reclean({
				root,
				source: 'v1',
				release: 'v2',
				seal,
				compress: false,
			})
			expect(created.count).toBe(workers === 1 ? 0 : workers)

			const [truths, marks, targets] = ['truth', 'v1', 'v2'].map((release) => {
				const catalog = new CatalogStore({
					zone: 'sovereign',
					path: join(root, 'sovereign-lake', release, 'catalog', 'sovereign-lake.sqlite'),
					readonly: true,
				})
				disposers.push(() => catalog.close())
				catalog.open()
				return new Map(catalog.query({}).map((document) => [document.key, document]))
			})
			const readings = [...(targets ?? [])].map(([key, document]) => ({
				key,
				hygiene: document.hygiene.score,
				signals: document.metrics.declarations,
			}))
			expect(readings).toHaveLength(66 - revoked.length)
			expect(readings).toStrictEqual(
				readings.map(({ key }) => ({
					key,
					hygiene: { marked: marks, truth: truths }[hygiene]?.get(key)?.hygiene.score,
					signals: { marked: marks, truth: truths }[signals]?.get(key)?.metrics.declarations,
				})),
			)
			// Control: every mark differs from the true value beside it.
			expect(
				readings.filter(
					({ key }) =>
						marks?.get(key)?.hygiene.score === 0.5 &&
						truths?.get(key)?.hygiene.score === 1 &&
						(marks.get(key)?.metrics.declarations ?? 0) >= 1000 &&
						(truths.get(key)?.metrics.declarations ?? 1000) < 1000,
				),
			).toHaveLength(readings.length)
		},
		120_000,
	)

	it.each([1, 2])(
		'writes the same shards, sources, and records with and without reuse at %i workers',
		async (workers) => {
			const tmp = createScratch({ prefix: 'foundry-rec-equal-' })
			disposers.push(() => tmp.destroy())
			const sealedPath = join(tmp.path, 'sealed.txt')
			writeFileSync(sealedPath, 'Sealed record excluding overlapping prose spans cleanly.')
			const seal = new SealGuard({ database: join(tmp.path, 'seal.sqlite') })
			disposers.push(() => seal.close())
			seal.build({ sealed: [sealedPath], ledgers: [] })

			const inputs = [
				...Array.from({ length: 66 }, (_, index) =>
					buildRawLakeInputFixture({
						key: `row-${String(index)}`,
						payload: `Regional freight ledger ${String(index)} lists harbor tonnage ${String(index * 17)} beside rainfall marker${String(index * 31)} and orchard yields.`,
					}),
				),
				...signalsCorpus.cases.map((entry, index) => ({
					...buildRawLakeInputFixture({
						key: `signals-${String(index)}`,
						payload:
							`${entry.head ?? ''}${entry.body.repeat(entry.repeat ?? 1)}${entry.tail ?? ''}`.slice(
								0,
								entry.limit,
							),
					}),
					...(isLakeSourceFormat(entry.format) ? { format: entry.format } : {}),
					...(isFoundryOrigin(entry.origin) ? { origin: entry.origin } : {}),
					...(isLakeStructure(entry.structure) ? { structure: entry.structure } : {}),
				})),
				...hygieneCorpus.cases.map((entry, index) =>
					buildRawLakeInputFixture({ key: `hygiene-${String(index)}`, payload: entry.text }),
				),
			]
			const stored = join(tmp.path, 'stored')
			const source = await new LakePipeline({ workers: 1, shards: { compress: false } }).ingest({
				release: 'v1',
				root: stored,
				inputs,
				seal,
				compress: false,
			})
			expect(source.counts.sovereign).toBeGreaterThan(66)

			const arms = [
				{ name: 'carried', reuse: true, sql: 'UPDATE records SET decl_count = decl_count' },
				{ name: 'computed', reuse: false, sql: 'UPDATE records SET decl_count = decl_count' },
				{ name: 'marked', reuse: true, sql: 'UPDATE records SET decl_count = decl_count + 1000' },
			]
			const releases = []
			for (const { name, reuse, sql } of arms) {
				const root = join(tmp.path, name)
				cpSync(stored, root, { recursive: true })
				const directory = join(root, 'sovereign-lake', 'v1')
				executeRawSQLite(join(directory, 'catalog', 'sovereign-lake.sqlite'), sql)
				resignReleaseFixtures(directory)
				const { manifest, diff } = await new LakeRecleaner({
					workers,
					reuse,
					shards: { compress: false },
				}).reclean({ root, source: 'v1', release: 'v2', seal, compress: false })
				const catalog = new CatalogStore({
					zone: 'sovereign',
					path: join(root, 'sovereign-lake', 'v2', 'catalog', 'sovereign-lake.sqlite'),
					readonly: true,
				})
				disposers.push(() => catalog.close())
				catalog.open()
				releases.push({
					diff,
					totals: manifest.totals,
					versions: manifest.versions,
					signals: manifest.signals,
					// `created` and `seal.date` are the clock of the reclean that wrote them.
					shards: manifest.shards.map((shard) => ({ ...shard, created: '' })),
					sources: catalog.sources(),
					stats: catalog.stats(),
					records: catalog
						.query({})
						.map((document) => ({ ...document, seal: { ...document.seal, date: '' } })),
				})
			}
			const [carried, computed, marked] = releases
			expect(carried?.records.length).toBeGreaterThan(66)
			expect(carried).toStrictEqual(computed)
			// Control: the planted value reaches every row, so each one was carried and the comparison reads it.
			expect(marked?.records).toStrictEqual(
				computed?.records.map((document) => ({
					...document,
					metrics: {
						...document.metrics,
						declarations: document.metrics.declarations + 1000,
					},
				})),
			)
		},
		120_000,
	)

	it('stamps the signals version and signal mode on a stress catalog that only revocations create', async () => {
		const tmp = createScratch({ prefix: 'foundry-rec-stress-stamp-' })
		disposers.push(() => tmp.destroy())

		const sealedPath = join(tmp.path, 'sealed.txt')
		writeFileSync(sealedPath, 'Sealed record excluding overlapping prose spans cleanly.')
		const seal = new SealGuard({ database: join(tmp.path, 'seal.sqlite') })
		disposers.push(() => seal.close())
		seal.build({ sealed: [sealedPath], ledgers: [] })

		const lakeRoot = join(tmp.path, 'lake')
		await new LakePipeline({ shards: { compress: false } }).ingest({
			release: 'v1',
			root: lakeRoot,
			inputs: [
				buildRawLakeInputFixture({
					key: 'stamp-kept',
					payload: 'Clean sovereign row remaining active through the stamped reclean.',
				}),
				buildRawLakeInputFixture({
					key: 'stamp-revoked',
					payload: 'Sovereign row scheduled for revocation before the stamped reclean.',
				}),
			],
			seal,
			compress: false,
		})
		const source = new CatalogStore({
			zone: 'sovereign',
			path: join(lakeRoot, 'sovereign-lake', 'v1', 'catalog', 'sovereign-lake.sqlite'),
		})
		disposers.push(() => source.close())
		source.open()
		source.revoke({
			record: source.query({}).find((doc) => doc.key === 'stamp-revoked')?.id ?? '',
			revocation: 'takedown',
			evidence: 'Notice',
			date: '2026-12-16',
		})
		source.close()

		const stressPath = join(lakeRoot, 'stress-lake', 'stress-lake.sqlite')
		expect(existsSync(stressPath)).toBe(false)
		await new LakeRecleaner({ shards: { compress: false }, signals: 'fast' }).reclean({
			root: lakeRoot,
			source: 'v1',
			release: 'v2',
			seal,
			compress: false,
		})

		const stress = new CatalogStore({ zone: 'stress', path: stressPath, readonly: true })
		disposers.push(() => stress.close())
		stress.open()
		expect(stress.meta()?.signals).toBe('fast')
		expect(stress.meta()?.versions.signals).toBe(FOUNDRY_SIGNALS_VERSION)
		expect(stress.meta()?.seal).toBe(seal.digest)
	})

	it('meters a reclean around the ingestion inside it', async () => {
		const tmp = createScratch({ prefix: 'foundry-rec-meter-' })
		disposers.push(() => tmp.destroy())

		const sealedPath = join(tmp.path, 'sealed.txt')
		writeFileSync(sealedPath, 'Sealed record excluding overlapping prose spans cleanly.')
		const seal = new SealGuard({ database: join(tmp.path, 'seal.sqlite') })
		disposers.push(() => seal.close())
		seal.build({ sealed: [sealedPath], ledgers: [] })

		const lakeRoot = join(tmp.path, 'lake')
		await new LakePipeline({ shards: { compress: false } }).ingest({
			release: 'v1',
			root: lakeRoot,
			inputs: Array.from({ length: 4 }, (_, index) =>
				buildRawLakeInputFixture({
					key: `row-${String(index)}`,
					payload: `Regional freight ledger ${String(index)} lists harbor tonnage ${String(index * 17)} beside rainfall marker${String(index * 31)} and orchard yields.`,
				}),
			),
			seal,
			compress: false,
		})
		const recorder = createRecorder<Parameters<FoundryMetricHandler>>()
		const input = { root: lakeRoot, source: 'v1', seal, compress: false }
		const recleaner = new LakeRecleaner({ shards: { compress: false } })
		const reads = createRecorder<readonly []>()
		const metered = await recleaner.reclean({
			...input,
			release: 'v2',
			get metric() {
				reads.handler()
				return recorder.handler
			},
		})
		// A later read would let a caller swap the handler while the call runs.
		expect(reads.count).toBe(1)
		const readings = collectMetricReadings(recorder.calls)
		expect([...readings.keys()]).toStrictEqual([
			'read',
			'clean',
			'order',
			'shard',
			'catalog',
			'manifest',
			'ingest',
			'reclean',
		])
		expect(recorder.count).toBe(readings.size)
		expect(readings.get('reclean')?.rows).toBe(metered.diff.scanned)
		expect(readings.get('read')?.rows).toBe(4)
		expect(readings.get('ingest')?.rows).toBe(metered.manifest.totals.rows)
		expect(readings.get('reclean')?.value).toBeGreaterThan(
			readings.get('ingest')?.value ?? Infinity,
		)
		expect(readings.get('reclean')?.memory).toBeDefined()
		// Every recleaned chunk is canonical, and all four rows share one source.
		expect(readings.get('order')?.cache).toStrictEqual({ hits: 3, misses: 1 })

		const plain = await recleaner.reclean({ ...input, release: 'v3' })
		expect(plain.manifest.totals.raw).toBe(metered.manifest.totals.raw)
		expect(plain.diff).toStrictEqual(metered.diff)
		expect(recorder.count).toBe(readings.size)

		const refused = createRecorder<Parameters<FoundryMetricHandler>>()
		await expect(
			recleaner.reclean({ ...input, source: 'absent', release: 'v4', metric: refused.handler }),
		).rejects.toThrow(/absent/)
		expect(refused.calls.map(([name]) => name)).toStrictEqual(['reclean'])
		expect(refused.calls[0]?.[2].rows).toBeUndefined()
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
		writeFileSync(join(lakeRoot, 'sovereign-lake', 'v1', shardRel), '{"corrupt":true}\n', 'utf8')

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

		const catPath = join(lakeRoot, 'sovereign-lake', 'v1', 'catalog', 'sovereign-lake.sqlite')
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

		writeFileSync(
			ledgerPath,
			JSON.stringify([{ suite: 'look-1' }, { suite: 'look-2' }, { suite: 'look-3' }]),
			'utf8',
		)
		const recleaner = new LakeRecleaner({ shards: { compress: false } })
		await expect(
			recleaner.reclean({
				root: lakeRoot,
				source: 'v1',
				release: 'v2',
				seal,
				ledgers: [ledgerPath],
			}),
		).rejects.toThrow(/exceeded limit/i)

		const stressDbPath = join(lakeRoot, 'stress-lake', 'stress-lake.sqlite')
		expect(existsSync(stressDbPath)).toBe(false)

		writeFileSync(ledgerPath, '[]', 'utf8')
		const manifestPath = join(lakeRoot, 'sovereign-lake', 'v1', 'manifest.json')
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
			'stress-lake',
			'shards',
			'stress-v2-retry-00000.jsonl',
		)
		const orphanStressTmp = join(
			retryRoot,
			'stress-lake',
			'shards',
			'.stress-v2-retry-00000.jsonl.tmp',
		)
		mkdirSync(join(retryRoot, 'stress-lake', 'shards'), { recursive: true })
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
		const stressDbRetry = join(retryRoot, 'stress-lake', 'stress-lake.sqlite')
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
		const v1Dir = join(stressRoot, 'sovereign-lake', 'v1')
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
		// The stored verdict still reads clean, so the release must name the earlier screening that gave it.
		const v1Manifest = readReleaseManifestFile(v1Dir)
		writeFileSync(
			join(v1Dir, 'manifest.json'),
			JSON.stringify({
				...v1Manifest,
				versions: { ...v1Manifest.versions, hygiene: '0.0.1' },
			}),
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
		const stressShardsDir = join(stressRoot, 'stress-lake', 'shards')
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
		const piiV1Dir = join(piiRecleanRoot, 'sovereign-lake', 'v1')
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
			path: join(piiRecleanRoot, 'sovereign-lake', 'v2', 'catalog', 'sovereign-lake.sqlite'),
			readonly: true,
		})
		piiV2Cat.open()
		const upgradedDocs = piiV2Cat.query({})
		expect(upgradedDocs).toHaveLength(1)
		expect(upgradedDocs[0]?.digests.parent).not.toBe(rawLegacyParent)
		piiV2Cat.close()
	}, 15_000)

	it('never republishes stale pre-scrub or partial v1 parent digests across multi-chunk recleans', async () => {
		const tmp = createScratch({ prefix: 'foundry-rec-multi-' })
		disposers.push(() => tmp.destroy())

		const sealedPath = join(tmp.path, 'sealed.txt')
		writeFileSync(
			sealedPath,
			'Audited multi-chunk sealed benchmark sentence exceeding eight words.',
		)
		const seal = new SealGuard({ database: join(tmp.path, 'seal.sqlite') })
		disposers.push(() => seal.close())
		seal.build({ sealed: [sealedPath], ledgers: [] })

		const pipeline = new LakePipeline({ shards: { compress: false } })
		const recleaner = new LakeRecleaner({ shards: { compress: false } })

		// 1. Partial PII across a 2-chunk document: SSN injected only into chunk 0 leaves chunk 1 free of PII
		const piiMultiRoot = join(tmp.path, 'pii-multi-lake')
		const longTwoChunkBody = `${Array.from({ length: 450 }, (_, step) => `Section one technical note ${String(step)} discussing balanced trees and lockfree queues.`).join(' ')}\n\n${Array.from({ length: 450 }, (_, step) => `Section two technical note ${String(step)} discussing deterministic checkpoint verification.`).join(' ')}`
		const v1MultiRes = await pipeline.ingest({
			release: 'v1',
			root: piiMultiRoot,
			inputs: [buildRawLakeInputFixture({ key: 'multi-pii-doc', payload: longTwoChunkBody })],
			seal,
			compress: false,
		})
		expect(v1MultiRes.counts.sovereign).toBe(2)

		const v1Dir = join(piiMultiRoot, 'sovereign-lake', 'v1')
		const v1ShardPath = join(v1Dir, 'shards', 'sovereign-v1-00000.jsonl')
		const v1CatPath = join(v1Dir, 'catalog', 'sovereign-lake.sqlite')
		const v1Rows = readFileSync(v1ShardPath, 'utf8')
			.trim()
			.split('\n')
			.map((line) => JSON.parse(line))
		const rawMultiParent = createHash('sha256')
			.update('legacy-multi-chunk-raw-parent', 'utf8')
			.digest('hex')
		const updatedRows = v1Rows.map((row) => {
			if (row.chunk?.index === 0) {
				const injectedText = `${String(row.text)} Legacy SSN 123-45-6789 before cleaner.`
				const injectedContent = createHash('sha256').update(injectedText, 'utf8').digest('hex')
				executeRawSQLite(
					v1CatPath,
					`UPDATE records SET content_sha256 = '${injectedContent}', parent_sha256 = '${rawMultiParent}' WHERE id = '${String(row.record)}';`,
				)
				return {
					...row,
					text: injectedText,
					content: injectedContent,
					parent: rawMultiParent,
					characters: injectedText.length,
				}
			}
			executeRawSQLite(
				v1CatPath,
				`UPDATE records SET parent_sha256 = '${rawMultiParent}' WHERE id = '${String(row.record)}';`,
			)
			return { ...row, parent: rawMultiParent }
		})
		writeFileSync(
			v1ShardPath,
			`${updatedRows.map((row) => JSON.stringify(row)).join('\n')}\n`,
			'utf8',
		)
		resignReleaseFixtures(v1Dir)

		const v2Multi = await recleaner.reclean({
			root: piiMultiRoot,
			source: 'v1',
			release: 'v2',
			seal,
			compress: false,
		})
		expect(v2Multi.diff.updated).toBe(1)
		expect(v2Multi.diff.retained).toBe(1)
		expect(v2Multi.diff.changes.pii).toBe(1)
		const v2Cat = new CatalogStore({
			zone: 'sovereign',
			path: join(piiMultiRoot, 'sovereign-lake', 'v2', 'catalog', 'sovereign-lake.sqlite'),
			readonly: true,
		})
		disposers.push(() => v2Cat.close())
		v2Cat.open()
		const v2Docs = v2Cat.query({})
		expect(v2Docs).toHaveLength(2)
		expect(v2Docs[0]?.digests.parent).not.toBe(rawMultiParent)
		expect(v2Docs[1]?.digests.parent).not.toBe(rawMultiParent)
		expect(v2Docs[0]?.digests.parent).toBe(v2Docs[1]?.digests.parent)
		for await (const shardRow of new ShardStore().read(
			join(piiMultiRoot, 'sovereign-lake', 'v2', v2Multi.manifest.shards[0]?.path ?? ''),
		)) {
			expect(shardRow.parent).toBe(v2Docs[0]?.digests.parent)
			expect(shardRow.parent).not.toBe(rawMultiParent)
		}

		// 2. Revoking chunk 0 forces surviving chunk 1 to recompute a post-revocation parent digest
		const revRoot = join(tmp.path, 'rev-multi-lake')
		const v1RevRes = await pipeline.ingest({
			release: 'v1',
			root: revRoot,
			inputs: [buildRawLakeInputFixture({ key: 'multi-rev-doc', payload: longTwoChunkBody })],
			seal,
			compress: false,
		})
		expect(v1RevRes.counts.sovereign).toBe(2)
		const revCat = new CatalogStore({
			zone: 'sovereign',
			path: join(revRoot, 'sovereign-lake', 'v1', 'catalog', 'sovereign-lake.sqlite'),
		})
		revCat.open()
		const revV1Docs = revCat.query({})
		const revChunk0 = revV1Docs.find((doc) => doc.chunk.index === 0)
		const v1SharedParent = revChunk0?.digests.parent ?? ''
		revCat.revoke({
			record: revChunk0?.id ?? '',
			revocation: 'takedown',
			evidence: 'Partial chunk takedown',
			date: '2026-12-16',
		})
		revCat.close()

		await recleaner.reclean({
			root: revRoot,
			source: 'v1',
			release: 'v2',
			seal,
			compress: false,
		})
		const revV2Cat = new CatalogStore({
			zone: 'sovereign',
			path: join(revRoot, 'sovereign-lake', 'v2', 'catalog', 'sovereign-lake.sqlite'),
			readonly: true,
		})
		disposers.push(() => revV2Cat.close())
		revV2Cat.open()
		const revSurviving = revV2Cat.query({})
		expect(revSurviving).toHaveLength(1)
		expect(revSurviving[0]?.digests.parent).not.toBe(v1SharedParent)

		// 3. Stale manifest versions.pii forces fresh post-scrub parent computation across clean sibling chunks
		const staleRoot = join(tmp.path, 'stale-pii-ver-lake')
		await pipeline.ingest({
			release: 'v1',
			root: staleRoot,
			inputs: [buildRawLakeInputFixture({ key: 'multi-stale-doc', payload: longTwoChunkBody })],
			seal,
			compress: false,
		})
		const staleV1Dir = join(staleRoot, 'sovereign-lake', 'v1')
		const staleManifest = JSON.parse(readFileSync(join(staleV1Dir, 'manifest.json'), 'utf8'))
		const staleCat = new CatalogStore({
			zone: 'sovereign',
			path: join(staleV1Dir, 'catalog', 'sovereign-lake.sqlite'),
			readonly: true,
		})
		staleCat.open()
		const staleOrigParent = staleCat.query({})[0]?.digests.parent ?? ''
		staleCat.close()
		writeFileSync(
			join(staleV1Dir, 'manifest.json'),
			JSON.stringify({
				...staleManifest,
				versions: { ...staleManifest.versions, pii: '1.0.0', hygiene: '1.2.0' },
			}),
			'utf8',
		)
		await recleaner.reclean({
			root: staleRoot,
			source: 'v1',
			release: 'v2',
			seal,
			compress: false,
		})
		const staleV2Cat = new CatalogStore({
			zone: 'sovereign',
			path: join(staleRoot, 'sovereign-lake', 'v2', 'catalog', 'sovereign-lake.sqlite'),
			readonly: true,
		})
		disposers.push(() => staleV2Cat.close())
		staleV2Cat.open()
		const staleV2Docs = staleV2Cat.query({})
		expect(staleV2Docs).toHaveLength(2)
		expect(staleV2Docs[0]?.digests.parent).not.toBe(staleOrigParent)
		expect(staleV2Docs[0]?.digests.parent).toBe(staleV2Docs[1]?.digests.parent)

		// Stage 3 R13 regressions: cleaner upgrade across multi-chunk docs with distinct keys stays grouped
		const distinctRoot = join(tmp.path, 'distinct-upgrade-lake')
		const legacyDistinctParent = createHash('sha256')
			.update('distinct-multi-legacy-parent', 'utf8')
			.digest('hex')
		await pipeline.ingest({
			release: 'v1',
			root: distinctRoot,
			seal,
			compress: false,
			inputs: [
				{
					...buildRawLakeInputFixture({
						key: 'distinct-part-a',
						payload:
							'Distinct key part A technical note discussing write-ahead logging invariants.',
					}),
					canonical: true,
					parent: legacyDistinctParent,
					chunk: { index: 0, count: 2 },
				},
				{
					...buildRawLakeInputFixture({
						key: 'distinct-part-b',
						payload: 'Distinct key part B technical note discussing B-tree page latch coupling.',
					}),
					canonical: true,
					parent: legacyDistinctParent,
					chunk: { index: 1, count: 2 },
				},
			],
		})
		const distinctV1Dir = join(distinctRoot, 'sovereign-lake', 'v1')
		const distinctV1Manifest = JSON.parse(
			readFileSync(join(distinctV1Dir, 'manifest.json'), 'utf8'),
		)
		writeFileSync(
			join(distinctV1Dir, 'manifest.json'),
			JSON.stringify({
				...distinctV1Manifest,
				versions: { ...distinctV1Manifest.versions, pii: '1.0.0', hygiene: '1.2.0' },
			}),
			'utf8',
		)
		await recleaner.reclean({
			root: distinctRoot,
			source: 'v1',
			release: 'v2',
			seal,
			compress: false,
		})
		const distinctV2Cat = new CatalogStore({
			zone: 'sovereign',
			path: join(distinctRoot, 'sovereign-lake', 'v2', 'catalog', 'sovereign-lake.sqlite'),
			readonly: true,
		})
		disposers.push(() => distinctV2Cat.close())
		distinctV2Cat.open()
		const distinctV2Docs = distinctV2Cat.query({})
		expect(distinctV2Docs).toHaveLength(2)
		expect(distinctV2Docs[0]?.digests.parent).toBe(distinctV2Docs[1]?.digests.parent)
		expect(distinctV2Docs[0]?.digests.parent).not.toBe(legacyDistinctParent)

		// Stage 3 R14 regression: multi-chunk v1 -> v2 -> v3 where PII growth pushes chunk 0 over FOUNDRY_CHUNK_CHAR_LIMIT
		const splitRoot = join(tmp.path, 'lake-multisplit')
		const longCanonicalText = Array.from(
			{ length: 680 },
			(_, idx) =>
				`Paragraph ${String(idx).padStart(4, '0')} documents verified corporate governance controls and capital allocation zzz999.`,
		).join('\n')
		await pipeline.ingest({
			release: 'v1',
			root: splitRoot,
			seal,
			inputs: [
				buildRawLakeInputFixture({
					key: 'multi-grow-doc',
					payload: longCanonicalText,
				}),
			],
		})
		const splitV1Dir = join(splitRoot, 'sovereign-lake', 'v1')
		const splitV1CatalogPath = join(splitV1Dir, 'catalog', 'sovereign-lake.sqlite')
		const splitV1ShardName =
			readdirSync(join(splitV1Dir, 'shards')).find((name) => name.endsWith('.jsonl')) ?? ''
		const splitV1ShardPath = join(splitV1Dir, 'shards', splitV1ShardName)
		const splitV1Lines = readFileSync(splitV1ShardPath, 'utf8')
			.trim()
			.split('\n')
			.map((line) => parseJSON(line))
		expect(splitV1Lines).toHaveLength(2)
		const v1Updated = splitV1Lines.map((row) => {
			const rowObjRaw = isRecord(row) ? row : {}
			const chunkObj = rowObjRaw['chunk']
			const idxVal = isRecord(chunkObj) ? chunkObj['index'] : -1
			const rawText = String(rowObjRaw['text'] ?? '')
			const scrubbedSeedText = idxVal === 0 ? rawText.replaceAll(' zzz999', ' u@v.io') : rawText
			const contentDigest = createHash('sha256').update(scrubbedSeedText, 'utf8').digest('hex')
			return {
				rowObj: { ...rowObjRaw, text: scrubbedSeedText, content: contentDigest },
				id: String(rowObjRaw['record'] ?? ''),
				content: contentDigest,
				isZero: idxVal === 0,
			}
		})
		writeFileSync(
			splitV1ShardPath,
			`${v1Updated.map((item) => JSON.stringify(item.rowObj)).join('\n')}\n`,
			'utf8',
		)
		const zeroItem = v1Updated.find((item) => item.isZero)
		executeRawSQLite(
			splitV1CatalogPath,
			`UPDATE records SET content_sha256 = '${zeroItem?.content ?? ''}' WHERE id = '${zeroItem?.id ?? ''}'`,
		)
		resignReleaseFixtures(splitV1Dir)

		await recleaner.reclean({ root: splitRoot, source: 'v1', release: 'v2', seal })
		const splitV2Cat = new CatalogStore({
			zone: 'sovereign',
			path: join(splitRoot, 'sovereign-lake', 'v2', 'catalog', 'sovereign-lake.sqlite'),
			readonly: true,
		})
		disposers.push(() => splitV2Cat.close())
		splitV2Cat.open()
		const splitV2Docs = splitV2Cat
			.query({})
			.slice()
			.sort((left, right) => left.chunk.index - right.chunk.index)
		expect(splitV2Docs).toHaveLength(3)
		expect(
			splitV2Docs.map((doc) => `${String(doc.chunk.index)}/${String(doc.chunk.count)}`),
		).toStrictEqual(['0/3', '1/3', '2/3'])
		expect(new Set(splitV2Docs.map((doc) => doc.digests.parent)).size).toBe(1)

		await recleaner.reclean({ root: splitRoot, source: 'v2', release: 'v3', seal })
		const splitV3Cat = new CatalogStore({
			zone: 'sovereign',
			path: join(splitRoot, 'sovereign-lake', 'v3', 'catalog', 'sovereign-lake.sqlite'),
			readonly: true,
		})
		disposers.push(() => splitV3Cat.close())
		splitV3Cat.open()
		const splitV3Docs = splitV3Cat
			.query({})
			.slice()
			.sort((left, right) => left.chunk.index - right.chunk.index)
		expect(splitV3Docs).toHaveLength(3)
		expect(splitV3Docs.map((doc) => doc.id)).toStrictEqual(splitV2Docs.map((doc) => doc.id))
		expect(splitV3Docs.map((doc) => doc.digests.parent)).toStrictEqual(
			splitV2Docs.map((doc) => doc.digests.parent),
		)

		// Stage 3 R18 P2-1 regression: stress catalog -wal leaf symlink refused unconditionally even when stress-lake.sqlite is absent
		const stressLeafTarget = join(tmp.path, 'stress-leaf-target')
		mkdirSync(stressLeafTarget, { recursive: true })
		mkdirSync(join(splitRoot, 'stress-lake'), { recursive: true })
		symlinkSync(
			stressLeafTarget,
			join(splitRoot, 'stress-lake', 'stress-lake.sqlite-wal'),
			process.platform === 'win32' ? 'junction' : 'dir',
		)
		await expect(
			recleaner.reclean({ root: splitRoot, source: 'v3', release: 'v4', seal }),
		).rejects.toThrow(/Refused symlinked path/i)

		// Stage 3 R20: blank and control-char root paths reject cleanly
		for (const invalidRoot of ['', '   ', `bad\0root`, 'bad\nroot', 'bad\u0085root']) {
			await expect(
				recleaner.reclean({ root: invalidRoot, source: 'v1', release: 'v2', seal }),
			).rejects.toThrow(/requires a non-empty root directory|control characters/i)
		}

		// Multi-worker reclean matches single-worker reclean bit-for-bit on raw shards
		for (const badWorkers of [0, -1, 1.5, 65]) {
			expect(() => new LakeRecleaner({ workers: badWorkers })).toThrow(/valid option/i)
		}
		const parityRoot = join(tmp.path, 'reclean-workers-parity')
		await pipeline.ingest({
			release: 'v1',
			root: parityRoot,
			inputs: Array.from({ length: 6 }, (_, idx) =>
				buildRawLakeInputFixture({
					key: `rec-worker-${String(idx)}`,
					locator: `https://example.org/rec-worker/${String(idx)}`,
					payload: `Clean sovereign paragraph ${String(idx)} verifying single-worker vs two-worker reclean parity.`,
				}),
			),
			seal,
			compress: false,
		})
		const singleRes = await new LakeRecleaner({
			workers: 1,
			shards: { compress: false },
		}).reclean({ root: parityRoot, source: 'v1', release: 'v2-w1', seal, compress: false })
		const multiRes = await new LakeRecleaner({
			workers: 2,
			shards: { compress: false },
		}).reclean({ root: parityRoot, source: 'v1', release: 'v2-w2', seal, compress: false })
		expect(multiRes.manifest.totals.rows).toBe(singleRes.manifest.totals.rows)
		expect(multiRes.manifest.totals.tokens).toBe(singleRes.manifest.totals.tokens)
		expect(multiRes.manifest.shards.map((shard) => shard.digest.raw)).toStrictEqual(
			singleRes.manifest.shards.map((shard) => shard.digest.raw),
		)
	}, 15_000)
})
