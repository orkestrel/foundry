import type { FoundryMetricHandler } from '@src/server'
import { parseJSON } from '@orkestrel/contract'
import { createRecorder } from '@orkestrel/test'
import { createScratch } from '@orkestrel/test/server'
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { FoundryError } from '@src/core'
import { computeFileDigestSync, LakeExporter, LakePipeline, SealGuard } from '@src/server'
import {
	buildRawLakeInputFixture,
	collectMetricReadings,
	executeRawSQLite,
	resignReleaseFixtures,
} from '../../../setupServer.js'

const disposers: Array<() => void> = []

describe('LakeExporter deterministic scratch SQLite slicing', () => {
	afterEach(() => {
		while (disposers.length > 0) {
			disposers.pop()?.()
		}
	})

	it('exports seeded slices deterministically beyond batch size and verifies row integrity', async () => {
		const tmp = createScratch({ prefix: 'foundry-exp-' })
		disposers.push(() => tmp.destroy())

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

	it('meters one export with figures equal to the result and the feed file', async () => {
		const tmp = createScratch({ prefix: 'foundry-exp-meter-' })
		disposers.push(() => tmp.destroy())

		const sealedPath = join(tmp.path, 'sealed.txt')
		writeFileSync(sealedPath, 'Sealed exclusion record exceeding eight words threshold cleanly.')
		const seal = new SealGuard({ database: join(tmp.path, 'seal.sqlite') })
		disposers.push(() => seal.close())
		seal.build({ sealed: [sealedPath], ledgers: [] })

		const lakeRoot = join(tmp.path, 'lake')
		await new LakePipeline({ shards: { compress: false } }).ingest({
			release: 'v1',
			root: lakeRoot,
			inputs: Array.from({ length: 3 }, (_, index) =>
				buildRawLakeInputFixture({
					key: `exp-${String(index)}`,
					payload: `Regional réseau ledger ${String(index)} lists harbor tonnage ${String(index * 17)} beside rainfall marker${String(index * 31)} and orchard yields.`,
				}),
			),
			seal,
			compress: false,
		})
		const input = { root: lakeRoot, release: 'v1', seal, budget: 1000, seed: 42 }
		// One row per batch splits the catalog reads, and the figures stay those of the default batch.
		const exporter = new LakeExporter({ batch: 1 })
		const recorder = createRecorder<Parameters<FoundryMetricHandler>>()
		const reads = createRecorder<readonly []>()
		const metered = await exporter.export({
			...input,
			out: join(tmp.path, 'out', 'metered.jsonl'),
			get metric() {
				reads.handler()
				return recorder.handler
			},
		})
		// A later read would let a caller swap the handler while the call runs.
		expect(reads.count).toBe(1)
		expect(recorder.calls.map(([name]) => name)).toStrictEqual(['export'])
		const reading = collectMetricReadings(recorder.calls).get('export')
		expect(metered.rows).toBe(3)
		expect(reading).toMatchObject({ rows: metered.rows, bytes: statSync(metered.out).size })
		expect(reading?.value).toBeGreaterThan(0)
		expect(reading?.memory).toBeDefined()
		// Each row checks eight metadata strings, all rows share them, and the two categories are equal.
		expect(reading?.cache).toStrictEqual({ hits: 17, misses: 7 })

		const whole = createRecorder<Parameters<FoundryMetricHandler>>()
		await new LakeExporter().export({
			...input,
			out: join(tmp.path, 'out', 'whole.jsonl'),
			metric: whole.handler,
		})
		expect(collectMetricReadings(whole.calls).get('export')?.cache).toStrictEqual(reading?.cache)

		const plain = await exporter.export({ ...input, out: join(tmp.path, 'out', 'plain.jsonl') })
		expect(plain.digest).toBe(metered.digest)
		expect(recorder.count).toBe(1)

		const refused = createRecorder<Parameters<FoundryMetricHandler>>()
		await expect(
			exporter.export({
				...input,
				release: 'absent',
				out: join(tmp.path, 'out', 'refused.jsonl'),
				metric: refused.handler,
			}),
		).rejects.toThrow(FoundryError)
		expect(refused.calls.map(([name]) => name)).toStrictEqual(['export'])
		expect(refused.calls[0]?.[2].rows).toBeUndefined()
	})

	it('allows bounded post-seal look growth and refuses overflow or disappearance before atomic export rename', async () => {
		const tmp = createScratch({ prefix: 'foundry-exp-ledger-' })
		disposers.push(() => tmp.destroy())

		const sealedPath = join(tmp.path, 'sealed.txt')
		const ledgerPath = join(tmp.path, 'looks.json')
		writeFileSync(
			sealedPath,
			'Sealed exclusion record text used to test ledger check before rename.',
		)
		writeFileSync(ledgerPath, '[]', 'utf8')
		const seal = new SealGuard({ database: join(tmp.path, 'seal.sqlite') })
		disposers.push(() => seal.close())
		const initialSnap = seal.build({ sealed: [sealedPath], ledgers: [ledgerPath] })

		const lakeRoot = join(tmp.path, 'lake')
		const pipeline = new LakePipeline({ shards: { compress: false } })
		await pipeline.ingest({
			release: 'v1',
			root: lakeRoot,
			inputs: [buildRawLakeInputFixture({ key: 'row-ledger' })],
			seal,
			compress: false,
		})

		const exporter = new LakeExporter()
		const okOutPath = join(tmp.path, 'out', 'post-seal-ok.jsonl')
		writeFileSync(ledgerPath, JSON.stringify([{ suite: 'rung1-look1' }]), 'utf8')
		const okResult = await exporter.export({
			root: lakeRoot,
			release: 'v1',
			out: okOutPath,
			seal,
			budget: 1000,
			ledgers: [ledgerPath],
		})
		expect(okResult.rows).toBe(1)
		expect(seal.digest).toBe(initialSnap.digest)
		expect(existsSync(okOutPath)).toBe(true)

		const overflowOutPath = join(tmp.path, 'out', 'overflow-refused.jsonl')
		writeFileSync(
			ledgerPath,
			JSON.stringify([{ suite: 'look-1' }, { suite: 'look-2' }, { suite: 'look-3' }]),
			'utf8',
		)
		await expect(
			exporter.export({
				root: lakeRoot,
				release: 'v1',
				out: overflowOutPath,
				seal,
				budget: 1000,
				ledgers: [ledgerPath],
			}),
		).rejects.toThrow(/exceeded limit/i)
		expect(existsSync(overflowOutPath)).toBe(false)
		expect(readdirSync(join(tmp.path, 'out')).filter((name) => name.includes('.tmp'))).toHaveLength(
			0,
		)

		const missingOutPath = join(tmp.path, 'out', 'missing-refused.jsonl')
		rmSync(ledgerPath)
		await expect(
			exporter.export({
				root: lakeRoot,
				release: 'v1',
				out: missingOutPath,
				seal,
				budget: 1000,
				ledgers: [ledgerPath],
			}),
		).rejects.toThrow(/disappeared after seal snapshot/i)
		expect(existsSync(missingOutPath)).toBe(false)
		expect(readdirSync(join(tmp.path, 'out')).filter((name) => name.includes('.tmp'))).toHaveLength(
			0,
		)
	})

	it('refuses tampered shards, removes temp output files cleanly, and guards forbidden paths', async () => {
		const tmp = createScratch({ prefix: 'foundry-exp-bad-' })
		disposers.push(() => tmp.destroy())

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
		const releaseDirBad = join(lakeRoot, 'sovereign-lake', 'v1')
		const shardFile = join(releaseDirBad, shardRel)
		const origShardRaw = readFileSync(shardFile, 'utf8')
		const row = JSON.parse(origShardRaw.trim())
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
		).rejects.toThrow(/SHA-256 mismatch/i)

		resignReleaseFixtures(releaseDirBad)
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
		const tmp = createScratch({ prefix: 'foundry-exp-r4-' })
		disposers.push(() => tmp.destroy())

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

		const releaseDir = join(lakeRoot, 'sovereign-lake', 'v1')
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
		).rejects.toThrow(/Catalog SHA-256 mismatch/i)

		resignReleaseFixtures(releaseDir)
		await expect(
			exporter.export({
				root: lakeRoot,
				release: 'v1',
				out: join(tmp.path, 'out', 'token-drift-row.jsonl'),
				seal,
				budget: 500,
			}),
		).rejects.toThrow(/Catalog totals.*mismatch manifest totals/i)
	})

	it('refuses invalid seeds, non-sovereign or mismatched row licences, sealed categories/subdomains, and exports 2000 rows fast', async () => {
		const tmp = createScratch({ prefix: 'foundry-exp-r5-' })
		disposers.push(() => tmp.destroy())

		const sealedPath = join(tmp.path, 'sealed.txt')
		writeFileSync(
			sealedPath,
			'Confidential sovereign export test record sentence spanning over eight words.',
			'utf8',
		)
		const seal = new SealGuard({ database: join(tmp.path, 'seal.sqlite') })
		disposers.push(() => seal.close())
		seal.build({ sealed: [sealedPath], ledgers: [], tickers: ['PRIVX'] })

		const lakeRoot = join(tmp.path, 'lake')
		const pipeline = new LakePipeline({ shards: { compress: false }, batch: 500 })
		const manyInputs = Array.from({ length: 2000 }, (_u, idx) => ({
			...buildRawLakeInputFixture({
				key: `fast-${String(idx)}`,
				locator: `https://example.org/fast/${String(idx)}`,
				payload: `Clean sovereign corpus entry ${String(idx)} studying capital adequacy and cash flow.`,
			}),
			subdomain: `sub_${String(idx)}`,
		}))
		await pipeline.ingest({
			release: 'v1-fast',
			root: lakeRoot,
			inputs: manyInputs,
			seal,
			compress: false,
		})

		const exporter = new LakeExporter({ batch: 500 })
		expect(() => Reflect.construct(LakeExporter, [{ batch: -1 }])).toThrow(FoundryError)
		expect(() => Reflect.construct(LakeExporter, [{ unexpectedOption: true }])).toThrow(
			FoundryError,
		)
		await expect(
			exporter.export({
				root: lakeRoot,
				release: 'v1-fast',
				out: join(tmp.path, 'out', 'bad-seed.jsonl'),
				seal,
				budget: 1000,
				seed: -1,
			}),
		).rejects.toThrow(/non-negative safe integer/i)

		const fastRes = await exporter.export({
			root: lakeRoot,
			release: 'v1-fast',
			out: join(tmp.path, 'out', 'fast-2000.jsonl'),
			seal,
			budget: 1_000_000,
			seed: 7,
		})
		expect(fastRes.rows).toBe(2000)

		const smallRoot = join(tmp.path, 'small-lake')
		await pipeline.ingest({
			release: 'v1-small',
			root: smallRoot,
			inputs: [
				{
					...buildRawLakeInputFixture({
						key: 'small-1',
						payload: 'Sovereign note without any sealed tokens or leaked categories.',
					}),
					subdomain: 'public-finance',
				},
			],
			seal,
			compress: false,
		})
		const smallDir = join(smallRoot, 'sovereign-lake', 'v1-small')
		const smallShard = join(smallDir, 'shards', 'sovereign-v1-small-00000.jsonl')
		const smallRow = JSON.parse(readFileSync(smallShard, 'utf8').trim())
		const shardTokenRow = JSON.parse(readFileSync(smallShard, 'utf8').trim())
		writeFileSync(
			smallShard,
			`${JSON.stringify({ ...shardTokenRow, tokens: Number(shardTokenRow.tokens) + 5 })}\n`,
			'utf8',
		)
		resignReleaseFixtures(smallDir)
		await expect(
			exporter.export({
				root: smallRoot,
				release: 'v1-small',
				out: join(tmp.path, 'out', 'row-token-drift.jsonl'),
				seal,
				budget: 10_000,
			}),
		).rejects.toThrow(/token count.*mismatches catalog/i)

		writeFileSync(
			smallShard,
			`${JSON.stringify({ ...smallRow, licence: 'GPL-3.0-only' })}\n`,
			'utf8',
		)
		resignReleaseFixtures(smallDir)
		await expect(
			exporter.export({
				root: smallRoot,
				release: 'v1-small',
				out: join(tmp.path, 'out', 'bad-lic.jsonl'),
				seal,
				budget: 10_000,
			}),
		).rejects.toThrow(/mismatches catalog|non-sovereign/i)

		writeFileSync(smallShard, `${JSON.stringify({ ...smallRow, category: 'PRIVX' })}\n`, 'utf8')
		resignReleaseFixtures(smallDir)
		await expect(
			exporter.export({
				root: smallRoot,
				release: 'v1-small',
				out: join(smallDir, 'feed-inside-sovereign.jsonl'),
				seal,
				budget: 10_000,
			}),
		).rejects.toThrow(/inside immutable sovereign zone/i)

		await expect(
			exporter.export({
				root: smallRoot,
				release: 'v1-small',
				out: join(tmp.path, 'out', 'cat-leak.jsonl'),
				seal,
				budget: 10_000,
			}),
		).rejects.toThrow(/Sealed exclusion detected/i)

		const ctxRoot = join(tmp.path, 'ctx-lake')
		const longSentence = Array.from(
			{ length: 220 },
			(_, idx) => `segment${String(idx)} audited sovereign prose block`,
		).join(' ')
		await pipeline.ingest({
			release: 'v1-ctx',
			root: ctxRoot,
			inputs: [
				buildRawLakeInputFixture({
					key: 'long-ctx-doc',
					payload: longSentence,
				}),
			],
			seal,
			compress: false,
		})
		await expect(
			exporter.export({
				root: ctxRoot,
				release: 'v1-ctx',
				out: join(tmp.path, 'out', 'bad-ctx.jsonl'),
				seal,
				budget: 10_000,
				context: 32,
			}),
		).rejects.toThrow(/safe integer >= 64/i)

		const unsplitCtxResult = await exporter.export({
			root: ctxRoot,
			release: 'v1-ctx',
			out: join(tmp.path, 'out', 'ctx-unsplit.jsonl'),
			seal,
			budget: 10_000,
		})
		const ctxOutPath = join(tmp.path, 'out', 'ctx-64.jsonl')
		const ctxResult = await exporter.export({
			root: ctxRoot,
			release: 'v1-ctx',
			out: ctxOutPath,
			seal,
			budget: 10_000,
			context: 64,
		})
		expect(ctxResult.rows).toBeGreaterThan(1)
		expect(ctxResult.tokens).toBeLessThanOrEqual(10_000)
		expect(ctxResult.tokens).toBe(unsplitCtxResult.tokens)
		const ctxLines = readFileSync(ctxOutPath, 'utf8')
			.trim()
			.split('\n')
			.map((line) => JSON.parse(line))
		expect(ctxLines).toHaveLength(ctxResult.rows)
		for (const row of ctxLines) {
			expect(String(row.text).length).toBeLessThanOrEqual(248)
			expect(row.seal).toBe(seal.digest)
			expect(row.provenance.source).toBe('unit-source')
		}

		// Dense 1-char/token split ceiling (<64 -> <= 62 UTF-8 bytes) and custom tokenizer enforcement
		const denseCtxRoot = join(tmp.path, 'dense-ctx-lake')
		const denseText = `${'Q'.repeat(150)} closing prose tail`
		await pipeline.ingest({
			release: 'v1-dense',
			root: denseCtxRoot,
			inputs: [buildRawLakeInputFixture({ key: 'dense-ctx-doc', payload: denseText })],
			seal,
			compress: false,
		})
		const denseOutPath = join(tmp.path, 'out', 'dense-64.jsonl')
		const denseRes = await exporter.export({
			root: denseCtxRoot,
			release: 'v1-dense',
			out: denseOutPath,
			seal,
			budget: 10_000,
			context: 64,
		})
		expect(denseRes.rows).toBeGreaterThanOrEqual(3)
		for (const rawLine of readFileSync(denseOutPath, 'utf8').trim().split('\n')) {
			const parsed = JSON.parse(rawLine)
			expect(Buffer.byteLength(String(parsed.text), 'utf8')).toBeLessThanOrEqual(62)
		}

		const tokOutPath = join(tmp.path, 'out', 'tok-64.jsonl')
		const tokRes = await exporter.export({
			root: denseCtxRoot,
			release: 'v1-dense',
			out: tokOutPath,
			seal,
			budget: 10_000,
			context: 64,
			tokenizer: (text) => Array.from({ length: text.length }, (_, idx) => idx + 1),
		})
		expect(tokRes.rows).toBeGreaterThanOrEqual(3)
		for (const rawLine of readFileSync(tokOutPath, 'utf8').trim().split('\n')) {
			const parsed = JSON.parse(rawLine)
			expect(String(parsed.text).length).toBeLessThanOrEqual(62)
		}
		await expect(
			exporter.export(
				Object.assign(
					{
						root: denseCtxRoot,
						release: 'v1-dense',
						out: join(tmp.path, 'out', 'bad-tok.jsonl'),
						seal,
						budget: 10_000,
					},
					parseJSON('{"tokenizer":"bad"}'),
				),
			),
		).rejects.toThrow(/tokenizer option must be a function/i)

		// Realpath sovereign zone containment: sibling release, ..hidden, symlink/junction & dangling link
		const sovV1Dir = join(denseCtxRoot, 'sovereign-lake', 'v1-dense')
		const linkType: 'junction' | 'dir' = process.platform === 'win32' ? 'junction' : 'dir'
		const aliasLink = join(tmp.path, 'sov-alias-link')
		symlinkSync(sovV1Dir, aliasLink, linkType)
		await expect(
			exporter.export({
				root: denseCtxRoot,
				release: 'v1-dense',
				out: join(aliasLink, 'escaped.jsonl'),
				seal,
				budget: 10_000,
			}),
		).rejects.toThrow(/inside immutable sovereign zone/i)

		const danglingTarget = join(denseCtxRoot, 'sovereign-lake', 'v2-future')
		mkdirSync(danglingTarget, { recursive: true })
		const danglingAlias = join(tmp.path, 'sov-dangling-link')
		symlinkSync(danglingTarget, danglingAlias, linkType)
		rmSync(danglingTarget, { recursive: true, force: true })
		await expect(
			exporter.export({
				root: denseCtxRoot,
				release: 'v1-dense',
				out: join(danglingAlias, 'feed.jsonl'),
				seal,
				budget: 10_000,
			}),
		).rejects.toThrow(/inside immutable sovereign zone/i)

		await expect(
			exporter.export({
				root: denseCtxRoot,
				release: 'v1-dense',
				out: join(denseCtxRoot, 'sovereign-lake', 'v2-sibling', 'feed.jsonl'),
				seal,
				budget: 10_000,
			}),
		).rejects.toThrow(/inside immutable sovereign zone/i)

		await expect(
			exporter.export({
				root: denseCtxRoot,
				release: 'v1-dense',
				out: join(denseCtxRoot, 'sovereign-lake', '..hidden.jsonl'),
				seal,
				budget: 10_000,
			}),
		).rejects.toThrow(/inside immutable sovereign zone/i)

		// Tokenizer budget enforcement: catalog estimate (~40 tokens) < real 1-char tokenizer (~160 tokens)
		const overBudgetOut = join(tmp.path, 'out', 'over-budget-char.jsonl')
		const excludedByTokBudget = await exporter.export({
			root: denseCtxRoot,
			release: 'v1-dense',
			out: overBudgetOut,
			seal,
			budget: 80,
			tokenizer: (text) => Array.from({ length: text.length }, (_, idx) => idx + 1),
		})
		expect(excludedByTokBudget.rows).toBe(0)
		expect(excludedByTokBudget.tokens).toBe(0)
		expect(readFileSync(overBudgetOut, 'utf8')).toBe('')

		const exactTokOut = join(tmp.path, 'out', 'exact-char-budget.jsonl')
		const exactTokBudget = await exporter.export({
			root: denseCtxRoot,
			release: 'v1-dense',
			out: exactTokOut,
			seal,
			budget: denseText.length,
			tokenizer: (text) => Array.from({ length: text.length }, (_, idx) => idx + 1),
		})
		expect(exactTokBudget.rows).toBe(1)
		expect(exactTokBudget.tokens).toBe(denseText.length)

		// Interrupted swap journal and active write lock fail closed during export
		const exportJournal = join(denseCtxRoot, '.foundry-swap-journal.json')
		writeFileSync(exportJournal, '{"staging":"s"}', 'utf8')
		await expect(
			exporter.export({
				root: denseCtxRoot,
				release: 'v1-dense',
				out: join(tmp.path, 'out', 'blocked-journal.jsonl'),
				seal,
				budget: 1000,
			}),
		).rejects.toThrow(/Interrupted lake zone swap journal/i)
		rmSync(exportJournal, { force: true })

		const exportLock = join(denseCtxRoot, '.foundry-write.lock')
		writeFileSync(
			exportLock,
			JSON.stringify({ owner: 'writer', token: 't', pid: process.pid }),
			'utf8',
		)
		await expect(
			exporter.export({
				root: denseCtxRoot,
				release: 'v1-dense',
				out: join(tmp.path, 'out', 'blocked-lock.jsonl'),
				seal,
				budget: 1000,
			}),
		).rejects.toThrow(/Concurrent Foundry write lock/i)
		rmSync(exportLock, { force: true })

		// Stage 3 R13 regressions: mid-export seal vault rebuild refuses before output rename & duplicate shard keys refuse
		const midSealOut = join(tmp.path, 'out', 'mid-seal-rebuilt.jsonl')
		const writerSeal = new SealGuard({ database: join(tmp.path, 'seal.sqlite') })
		disposers.push(() => writerSeal.close())
		const extraSealed = join(tmp.path, 'extra-mid-seal.txt')
		writeFileSync(
			extraSealed,
			'Mid-export newly sealed paragraph exceeding eight normalized words cleanly.',
			'utf8',
		)
		const initialSealDigest = seal.digest
		const midSealErr = await exporter
			.export({
				root: denseCtxRoot,
				release: 'v1-dense',
				out: midSealOut,
				seal,
				budget: 100_000,
				tokenizer: (text) => {
					if (seal.digest === initialSealDigest) {
						writerSeal.build({
							sealed: [sealedPath, extraSealed],
							ledgers: [],
							tickers: ['PRIVX'],
						})
					}
					return Array.from(
						{ length: Math.max(1, Math.ceil(text.length / 4)) },
						(_, idx) => idx + 1,
					)
				},
			})
			.catch((err: unknown) => err)
		expect(midSealErr instanceof FoundryError && midSealErr.code).toBe('SEAL')
		expect(existsSync(midSealOut)).toBe(false)

		// Duplicate JSON keys inside sovereign shard row fail closed before export output creation
		const dupRoot = join(tmp.path, 'dup-shard-lake')
		const dupSeal = new SealGuard({ database: join(tmp.path, 'dup-seal.sqlite') })
		disposers.push(() => dupSeal.close())
		dupSeal.build({ sealed: [sealedPath], ledgers: [] })
		await new LakePipeline({ shards: { compress: false } }).ingest({
			release: 'v1-dup',
			root: dupRoot,
			compress: false,
			seal: dupSeal,
			inputs: [buildRawLakeInputFixture({ key: 'dup-exp-1' })],
		})
		const dupRelDir = join(dupRoot, 'sovereign-lake', 'v1-dup')
		const dupShardDir = join(dupRelDir, 'shards')
		const firstShard = readdirSync(dupShardDir)[0] ?? ''
		const firstShardPath = join(dupShardDir, firstShard)
		const rawShardLine = readFileSync(firstShardPath, 'utf8').trim()
		writeFileSync(firstShardPath, `{"key":"stale",${rawShardLine.slice(1)}\n`, 'utf8')
		resignReleaseFixtures(dupRelDir)
		const dupExportErr = await exporter
			.export({
				root: dupRoot,
				release: 'v1-dup',
				out: join(tmp.path, 'out', 'dup-shard-export.jsonl'),
				seal: dupSeal,
				budget: 100_000,
			})
			.catch((err: unknown) => err)
		expect(dupExportErr instanceof FoundryError && dupExportErr.code).toBe('ARCHIVE')
	}, 120_000)

	it('refuses symlinked releaseDir, quarantine_events, and tombstones on sovereign export', async () => {
		const tmp = createScratch({ prefix: 'foundry-exp-r15-' })
		disposers.push(() => tmp.destroy())

		const sealedPath = join(tmp.path, 'sealed.txt')
		writeFileSync(
			sealedPath,
			'Confidential proprietary sentence exceeding eight words cleanly.',
			'utf8',
		)
		const seal = new SealGuard({ database: join(tmp.path, 'seal.sqlite'), windows: [8] })
		disposers.push(() => seal.close())
		seal.build({ sealed: [sealedPath], ledgers: [] })

		const pipeline = new LakePipeline({ shards: { compress: false } })
		const exporter = new LakeExporter({ batch: 500 })
		const r14Root = join(tmp.path, 'lake-r14')
		await pipeline.ingest({
			release: 'v1-real',
			root: r14Root,
			seal,
			inputs: [buildRawLakeInputFixture({ key: 'exp-r14-1' })],
		})
		const symlinkType: 'junction' | 'dir' = process.platform === 'win32' ? 'junction' : 'dir'
		const realReleaseDir = join(r14Root, 'sovereign-lake', 'v1-real')
		const linkedReleaseDir = join(r14Root, 'sovereign-lake', 'v1-linked')
		symlinkSync(realReleaseDir, linkedReleaseDir, symlinkType)
		const symExportErr = await exporter
			.export({
				root: r14Root,
				release: 'v1-linked',
				out: join(tmp.path, 'out', 'sym-export.jsonl'),
				seal,
				budget: 100_000,
			})
			.catch((err: unknown) => err)
		expect(symExportErr instanceof FoundryError && symExportErr.code).toBe('PUBLISH')

		rmSync(linkedReleaseDir, { force: true, recursive: true })
		executeRawSQLite(
			join(realReleaseDir, 'catalog', 'sovereign-lake.sqlite'),
			`INSERT INTO quarantine_events (item_key, source, format, stage, reason, detail, date)
			 VALUES ('q-1', 'corpus-a', 'text', 'seal', 'exact_hmac', 'injected', '2026-12-17')`,
		)
		resignReleaseFixtures(realReleaseDir)
		const quarExportErr = await exporter
			.export({
				root: r14Root,
				release: 'v1-real',
				out: join(tmp.path, 'out', 'quar-export.jsonl'),
				seal,
				budget: 100_000,
			})
			.catch((err: unknown) => err)
		expect(quarExportErr instanceof FoundryError && quarExportErr.code).toBe('SEAL')

		await pipeline.ingest({
			release: 'v1-tomb',
			root: r14Root,
			seal,
			inputs: [buildRawLakeInputFixture({ key: 'exp-r15-tomb' })],
		})
		const tombDir = join(r14Root, 'sovereign-lake', 'v1-tomb')
		executeRawSQLite(
			join(tombDir, 'catalog', 'sovereign-lake.sqlite'),
			`INSERT INTO tombstones (record, revocation, evidence, date)
			 SELECT id, 'defect', 'manual revocation', '2026-12-17' FROM records LIMIT 1;`,
		)
		resignReleaseFixtures(tombDir)
		const tombExportErr = await exporter
			.export({
				root: r14Root,
				release: 'v1-tomb',
				out: join(tmp.path, 'out', 'tomb-export.jsonl'),
				seal,
				budget: 100_000,
			})
			.catch((err: unknown) => err)
		expect(tombExportErr instanceof FoundryError && tombExportErr.code).toBe('SEAL')

		// Stage 3 R20 regressions: external symlinked out ancestor, dangling leaf out, and control-char paths refuse cleanly
		const outRealTarget = join(tmp.path, 'out-real-target')
		const outLinkDir = join(tmp.path, 'out-sym-dir')
		mkdirSync(outRealTarget, { recursive: true })
		symlinkSync(outRealTarget, outLinkDir, symlinkType)
		await expect(
			exporter.export({
				root: r14Root,
				release: 'v1-real',
				out: join(outLinkDir, 'nested', 'feed.jsonl'),
				seal,
				budget: 10_000,
			}),
		).rejects.toThrow(/Refused symlinked path/i)

		const danglingOutFile = join(tmp.path, 'out-dangling.jsonl')
		const danglingTargetDir = join(tmp.path, 'out-dangling-target')
		mkdirSync(danglingTargetDir, { recursive: true })
		symlinkSync(danglingTargetDir, danglingOutFile, symlinkType)
		rmSync(danglingTargetDir, { recursive: true, force: true })
		await expect(
			exporter.export({
				root: r14Root,
				release: 'v1-real',
				out: danglingOutFile,
				seal,
				budget: 10_000,
			}),
		).rejects.toThrow(/Refused symlinked path/i)

		for (const badCtrl of [`bad\0path`, 'bad\npath', 'bad\u0085path']) {
			const outCtrlErr = await exporter
				.export({
					root: r14Root,
					release: 'v1-real',
					out: badCtrl,
					seal,
					budget: 10_000,
				})
				.catch((err: unknown) => err)
			expect(outCtrlErr instanceof FoundryError && outCtrlErr.code).toBe('ARGUMENT')
			const rootCtrlErr = await exporter
				.export({
					root: badCtrl,
					release: 'v1',
					out: join(tmp.path, 'out', 'ctrl-root.jsonl'),
					seal,
					budget: 10_000,
				})
				.catch((err: unknown) => err)
			expect(rootCtrlErr instanceof FoundryError && rootCtrlErr.code).toBe('ARGUMENT')
		}
	}, 30_000)
})
