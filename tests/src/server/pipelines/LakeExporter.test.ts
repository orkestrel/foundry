import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { computeFileDigestSync, LakeExporter, LakePipeline, SealGuard } from '@src/server'
import {
	buildRawLakeInputFixture,
	createServerScratchDir,
	executeRawSQLite,
} from '../../../setupServer.js'

const disposers: Array<() => void> = []

describe('LakeExporter deterministic scratch SQLite slicing', () => {
	afterEach(() => {
		while (disposers.length > 0) {
			disposers.pop()?.()
		}
	})

	it('exports seeded slices deterministically beyond batch size and verifies row integrity', async () => {
		const tmp = createServerScratchDir('foundry-exp-')
		disposers.push(() => tmp.dispose())

		const sealedPath = join(tmp.path, 'sealed.txt')
		writeFileSync(sealedPath, 'Sealed exclusion record exceeding eight words threshold cleanly.')
		const seal = new SealGuard({ database: join(tmp.path, 'seal.sqlite') })
		disposers.push(() => seal.close())
		seal.build({ sealed: [sealedPath], ledgers: [] })

		const lakeRoot = join(tmp.path, 'lake')
		const pipeline = new LakePipeline({ shards: { compress: false } })
		await pipeline.ingest({
			release: 'v1',
			root: lakeRoot,
			inputs: [
				buildRawLakeInputFixture({
					key: 'exp-1',
					payload: 'First sovereign financial note reporting net margin at 14 percent.',
				}),
				buildRawLakeInputFixture({
					key: 'exp-2',
					payload: 'Second sovereign financial note reporting cash reserves at $90 million.',
				}),
				buildRawLakeInputFixture({
					key: 'exp-3',
					payload: 'Third sovereign financial note reporting equity ratio at 62 percent.',
				}),
			],
			seal,
			compress: false,
		})

		const exporter = new LakeExporter({ batch: 1 })
		const out1 = join(tmp.path, 'out', 'feed1.jsonl')
		const out2 = join(tmp.path, 'out', 'feed2.jsonl')
		const res1 = await exporter.export({
			root: lakeRoot,
			release: 'v1',
			out: out1,
			seal,
			budget: 1000,
			seed: 42,
		})
		const res2 = await exporter.export({
			root: lakeRoot,
			release: 'v1',
			out: out2,
			seal,
			budget: 1000,
			seed: 42,
		})

		expect(res1.rows).toBe(3)
		expect(res1.digest).toBe(res2.digest)
		expect(readFileSync(out1, 'utf8')).toBe(readFileSync(out2, 'utf8'))

		const boundedOut = join(tmp.path, 'out', 'bounded.jsonl')
		const capped = await exporter.export({
			root: lakeRoot,
			release: 'v1',
			out: boundedOut,
			seal,
			budget: Math.max(1, res1.tokens - 1),
			seed: 42,
		})
		expect(capped.tokens).toBeLessThanOrEqual(res1.tokens - 1)
		expect(capped.rows).toBeLessThan(3)

		const zeroBudgetOut = join(tmp.path, 'out', 'zero-budget.jsonl')
		const tightZero = await exporter.export({
			root: lakeRoot,
			release: 'v1',
			out: zeroBudgetOut,
			seal,
			budget: 1,
			seed: 42,
		})
		expect(tightZero.rows).toBe(0)
		expect(tightZero.tokens).toBe(0)
		expect(readFileSync(zeroBudgetOut, 'utf8')).toBe('')
	})

	it('refuses look ledger drift before atomic export rename leaves any output file', async () => {
		const tmp = createServerScratchDir('foundry-exp-ledger-')
		disposers.push(() => tmp.dispose())

		const sealedPath = join(tmp.path, 'sealed.txt')
		const ledgerPath = join(tmp.path, 'looks.json')
		writeFileSync(
			sealedPath,
			'Sealed exclusion record text used to test ledger check before rename.',
		)
		writeFileSync(ledgerPath, '[]', 'utf8')
		const seal = new SealGuard({ database: join(tmp.path, 'seal.sqlite') })
		disposers.push(() => seal.close())
		seal.build({ sealed: [sealedPath], ledgers: [ledgerPath] })

		const lakeRoot = join(tmp.path, 'lake')
		const pipeline = new LakePipeline({ shards: { compress: false } })
		await pipeline.ingest({
			release: 'v1',
			root: lakeRoot,
			inputs: [buildRawLakeInputFixture({ key: 'row-ledger' })],
			seal,
			compress: false,
		})

		const outPath = join(tmp.path, 'out', 'atomic-refused.jsonl')
		writeFileSync(ledgerPath, JSON.stringify([{ suite: 'tamper' }]), 'utf8')
		const exporter = new LakeExporter()
		await expect(
			exporter.export({
				root: lakeRoot,
				release: 'v1',
				out: outPath,
				seal,
				budget: 1000,
				ledgers: [ledgerPath],
			}),
		).rejects.toThrow(/drifted from seal snapshot hash/i)
		expect(existsSync(outPath)).toBe(false)
	})

	it('refuses tampered shards, removes temp output files cleanly, and guards forbidden paths', async () => {
		const tmp = createServerScratchDir('foundry-exp-bad-')
		disposers.push(() => tmp.dispose())

		const sealedPath = join(tmp.path, 'sealed.txt')
		writeFileSync(sealedPath, 'Sealed exclusion record text used to reject export leaks.')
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
		const shardFile = join(lakeRoot, 'zone2a-sovereign', 'v1', shardRel)
		const row = JSON.parse(readFileSync(shardFile, 'utf8').trim())
		writeFileSync(
			shardFile,
			`${JSON.stringify({ ...row, text: 'Tampered shard text!' })}\n`,
			'utf8',
		)

		const exporter = new LakeExporter()
		const outDir = join(tmp.path, 'out')
		const outPath = join(outDir, 'bad.jsonl')
		await expect(
			exporter.export({ root: lakeRoot, release: 'v1', out: outPath, seal, budget: 100 }),
		).rejects.toThrow(/Content digest verification failed/i)

		expect(existsSync(outPath)).toBe(false)
		expect(readdirSync(outDir)).toStrictEqual([])

		await expect(
			exporter.export({
				root: lakeRoot,
				release: 'v1',
				out: join(tmp.path, 'sealed-leak.jsonl'),
				seal,
				budget: 100,
			}),
		).rejects.toThrow(/Refused restricted path/i)
	})

	it('refuses mismatched manifest release metadata and shard/catalog token parity drift', async () => {
		const tmp = createServerScratchDir('foundry-exp-r4-')
		disposers.push(() => tmp.dispose())

		const sealedPath = join(tmp.path, 'sealed.txt')
		writeFileSync(sealedPath, 'Sealed exclusion record text for exporter manifest parity.', 'utf8')
		const seal = new SealGuard({ database: join(tmp.path, 'seal.sqlite') })
		disposers.push(() => seal.close())
		seal.build({ sealed: [sealedPath], ledgers: [] })

		const lakeRoot = join(tmp.path, 'lake')
		const pipeline = new LakePipeline({ shards: { compress: false } })
		await pipeline.ingest({
			release: 'v1',
			root: lakeRoot,
			inputs: [buildRawLakeInputFixture({ key: 'exp-r4-1' })],
			seal,
			compress: false,
		})

		const releaseDir = join(lakeRoot, 'zone2a-sovereign', 'v1')
		const manifestPath = join(releaseDir, 'manifest.json')
		const origManifest = readFileSync(manifestPath, 'utf8')
		const parsedManifest = JSON.parse(origManifest)
		writeFileSync(manifestPath, JSON.stringify({ ...parsedManifest, release: 'wrong' }), 'utf8')
		const exporter = new LakeExporter()
		await expect(
			exporter.export({
				root: lakeRoot,
				release: 'v1',
				out: join(tmp.path, 'out', 'bad-release-manifest.jsonl'),
				seal,
				budget: 500,
			}),
		).rejects.toThrow(/manifest metadata/i)

		writeFileSync(manifestPath, JSON.stringify({ ...parsedManifest, seal: '0'.repeat(64) }), 'utf8')
		await expect(
			exporter.export({
				root: lakeRoot,
				release: 'v1',
				out: join(tmp.path, 'out', 'bad-manifest.jsonl'),
				seal,
				budget: 500,
			}),
		).rejects.toThrow(/seal digest mismatch/i)
		writeFileSync(manifestPath, origManifest, 'utf8')

		const catalogPath = join(releaseDir, 'catalog', 'sovereign-lake.sqlite')
		const sumsPath = join(releaseDir, 'SHA256SUMS')
		const sumsRaw = readFileSync(sumsPath, 'utf8')
		executeRawSQLite(catalogPath, 'UPDATE records SET token_count = token_count + 50;')
		const newCatHash = computeFileDigestSync(catalogPath)
		writeFileSync(
			sumsPath,
			sumsRaw.replace(/^[0-9a-f]{64}(?= {2}catalog\/sovereign-lake\.sqlite$)/mu, newCatHash),
			'utf8',
		)
		await expect(
			exporter.export({
				root: lakeRoot,
				release: 'v1',
				out: join(tmp.path, 'out', 'token-drift.jsonl'),
				seal,
				budget: 500,
			}),
		).rejects.toThrow(/token count.*mismatches catalog/i)
	})
})
