import { isRecord, parseJSON } from '@orkestrel/contract'
import { createScratch } from '@orkestrel/test/server'
import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { FOUNDRY_SIGNAL_MODES } from '@src/core'
import {
	createCatalogStore,
	createLakePipeline,
	createSealGuard,
	FOUNDRY_SIGNALS_VERSION,
	readReleaseManifestFile,
} from '@src/server'
import { FoundryVerifier } from '../../../src/bin/FoundryVerifier.js'
import {
	buildRawLakeInputFixture,
	executeRawSQLite,
	resignReleaseFixtures,
} from '../../setupServer.js'

describe('FoundryVerifier', () => {
	it('refuses invalid constructor options through resolveOptions', () => {
		const invalid = parseJSON('{"verbose":"yes"}')
		expect(() => Reflect.construct(FoundryVerifier, [invalid])).toThrow(/Invalid option/u)
	})

	it('executes adversarial seal, scrub, isolation, and release checks cleanly', async () => {
		const verifier = new FoundryVerifier({ verbose: true })
		const result = await verifier.execute()
		expect(result.passed).toBe(true)
		expect(result.checks).toStrictEqual({
			seal: true,
			scrub: true,
			isolation: true,
			release: true,
		})
		expect(result.details.seal).toContain('exact/shingle/entity')
		expect(result.details.scrub).toContain('PEM')
		expect(result.details.isolation).toContain('application_id')
		expect(result.details.release).toContain('manifest-last')
	})

	it('inspects a real sovereign root non-destructively and refuses missing, empty, symlinked, or tampered roots', async () => {
		const scratch = createScratch({ prefix: 'foundry-verifier-root-' })
		try {
			const verifier = new FoundryVerifier()
			const emptyResult = await verifier.execute({ root: scratch.path, verbose: false })
			expect(emptyResult.passed).toBe(false)
			expect(emptyResult.checks.root).toBe(false)

			const emptySovRoot = join(scratch.path, 'empty-sov')
			mkdirSync(join(emptySovRoot, 'sovereign-lake'), { recursive: true })
			expect((await verifier.execute({ root: emptySovRoot })).checks.root).toBe(false)

			const sealedFile = join(scratch.path, 'sealed.txt')
			writeFileSync(
				sealedFile,
				'Held out sovereign verifier exclusion sequence spanning eight normalized words.',
				'utf8',
			)
			const seal = createSealGuard({ database: join(scratch.path, 'seal.sqlite') })
			try {
				seal.build({ sealed: [sealedFile], ledgers: [] })
				const lakeRoot = join(scratch.path, 'real-lake')
				await createLakePipeline({ shards: { compress: false } }).ingest({
					release: 'v1',
					root: lakeRoot,
					compress: false,
					seal,
					inputs: [buildRawLakeInputFixture({ key: 'ver-1' })],
				})
				const validResult = await verifier.execute({ root: lakeRoot, verbose: false })
				expect(validResult.passed).toBe(true)
				expect(validResult.checks.root).toBe(true)

				const missingManifestDir = join(lakeRoot, 'sovereign-lake', 'v-broken')
				mkdirSync(missingManifestDir, { recursive: true })
				expect((await verifier.execute({ root: lakeRoot })).checks.root).toBe(false)

				const symLakeRoot = join(scratch.path, 'sym-lake')
				mkdirSync(join(symLakeRoot, 'sovereign-lake'), { recursive: true })
				const targetDir = join(lakeRoot, 'sovereign-lake', 'v1')
				symlinkSync(
					targetDir,
					join(symLakeRoot, 'sovereign-lake', 'v1'),
					process.platform === 'win32' ? 'junction' : 'dir',
				)
				expect((await verifier.execute({ root: symLakeRoot })).checks.root).toBe(false)

				// Stage 3 R13 regressions: re-signed root with tampered catalog_meta refuses
				const badMetaLake = join(scratch.path, 'bad-meta-lake')
				await createLakePipeline({ shards: { compress: false } }).ingest({
					release: 'v1',
					root: badMetaLake,
					compress: false,
					seal,
					inputs: [buildRawLakeInputFixture({ key: 'ver-meta-1' })],
				})
				const badRelDir = join(badMetaLake, 'sovereign-lake', 'v1')
				const badCatPath = join(badRelDir, 'catalog', 'sovereign-lake.sqlite')
				executeRawSQLite(
					badCatPath,
					"UPDATE catalog_meta SET seal_index_digest = '0000000000000000000000000000000000000000000000000000000000000000' WHERE id = 1;",
				)
				resignReleaseFixtures(badRelDir)
				expect((await verifier.execute({ root: badMetaLake })).checks.root).toBe(false)
			} finally {
				seal.close()
			}

			const missingResult = await verifier.execute({
				root: join(scratch.path, 'does-not-exist'),
			})
			expect(missingResult.passed).toBe(false)
			expect(missingResult.checks.root).toBe(false)
		} finally {
			scratch.destroy()
		}
	}, 60_000)

	it('verifies clean sovereign root and refuses symlink, empty, view, quarantine, or licence tampering', async () => {
		const scratch = createScratch({ prefix: 'foundry-verify-r14-' })
		try {
			// Stage 3 R14 regressions: sovereign workspace verification passes clean root and fails symlink/empty/view/quarantine/shard-licence tampering
			const r14Verifier = new FoundryVerifier({ verbose: false })
			const sealFile = join(scratch.path, 'sealed.txt')
			writeFileSync(
				sealFile,
				'Confidential benchmark question exceeding eight words verified here.',
				'utf8',
			)
			const r14Seal = createSealGuard({ database: join(scratch.path, 'seal.sqlite') })
			r14Seal.build({ sealed: [sealFile], ledgers: [] })
			const pipeline = createLakePipeline({ shards: { compress: false } })
			try {
				const cleanRoot = join(scratch.path, 'root-clean')
				await pipeline.ingest({
					release: 'v1',
					root: cleanRoot,
					seal: r14Seal,
					inputs: [buildRawLakeInputFixture({ key: 'ver-clean-1' })],
				})
				const cleanRes = await r14Verifier.execute({ root: cleanRoot })
				expect(cleanRes.passed).toBe(true)
				expect(cleanRes.checks.root).toBe(true)

				const symlinkType: 'junction' | 'dir' = process.platform === 'win32' ? 'junction' : 'dir'
				const symRoot = join(scratch.path, 'root-symlink')
				symlinkSync(cleanRoot, symRoot, symlinkType)
				const symRes = await r14Verifier.execute({ root: symRoot })
				expect(symRes.passed).toBe(false)
				expect(symRes.checks.root).toBe(false)

				const emptyRoot = join(scratch.path, 'root-empty')
				await pipeline.ingest({
					release: 'v1',
					root: emptyRoot,
					seal: r14Seal,
					inputs: [buildRawLakeInputFixture({ key: 'ver-empty-1' })],
				})
				const emptyRelDir = join(emptyRoot, 'sovereign-lake', 'v1')
				executeRawSQLite(
					join(emptyRelDir, 'catalog', 'sovereign-lake.sqlite'),
					'DELETE FROM records; DELETE FROM shards;',
				)
				writeFileSync(
					join(emptyRelDir, 'shards', readdirSync(join(emptyRelDir, 'shards'))[0] ?? ''),
					'',
					'utf8',
				)
				resignReleaseFixtures(emptyRelDir)
				const emptyRes = await r14Verifier.execute({ root: emptyRoot })
				expect(emptyRes.passed).toBe(false)
				expect(emptyRes.checks.root).toBe(false)

				const viewRoot = join(scratch.path, 'root-view')
				await pipeline.ingest({
					release: 'v1',
					root: viewRoot,
					seal: r14Seal,
					inputs: [buildRawLakeInputFixture({ key: 'ver-view-1' })],
				})
				const viewRelDir = join(viewRoot, 'sovereign-lake', 'v1')
				executeRawSQLite(
					join(viewRelDir, 'catalog', 'sovereign-lake.sqlite'),
					'DROP VIEW trainable; CREATE VIEW trainable AS SELECT * FROM records;',
				)
				resignReleaseFixtures(viewRelDir)
				const viewRes = await r14Verifier.execute({ root: viewRoot })
				expect(viewRes.passed).toBe(false)
				expect(viewRes.checks.root).toBe(false)

				const quarRoot = join(scratch.path, 'root-quarantine')
				await pipeline.ingest({
					release: 'v1',
					root: quarRoot,
					seal: r14Seal,
					inputs: [buildRawLakeInputFixture({ key: 'ver-quar-1' })],
				})
				const quarRelDir = join(quarRoot, 'sovereign-lake', 'v1')
				executeRawSQLite(
					join(quarRelDir, 'catalog', 'sovereign-lake.sqlite'),
					`INSERT INTO quarantine_events (item_key, source, format, stage, reason, detail, date)
					 VALUES ('q-1', 'corpus-a', 'text', 'seal', 'exact_hmac', 'injected', '2026-12-17')`,
				)
				resignReleaseFixtures(quarRelDir)
				const quarRes = await r14Verifier.execute({ root: quarRoot })
				expect(quarRes.passed).toBe(false)
				expect(quarRes.checks.root).toBe(false)

				const licRoot = join(scratch.path, 'root-licence')
				await pipeline.ingest({
					release: 'v1',
					root: licRoot,
					seal: r14Seal,
					inputs: [buildRawLakeInputFixture({ key: 'ver-lic-1' })],
				})
				const licRelDir = join(licRoot, 'sovereign-lake', 'v1')
				const licShardPath = join(
					licRelDir,
					'shards',
					readdirSync(join(licRelDir, 'shards')).find((n) => n.endsWith('.jsonl')) ?? '',
				)
				const licRowRaw = parseJSON(readFileSync(licShardPath, 'utf8').trim())
				const licObj = isRecord(licRowRaw) ? licRowRaw : {}
				const licText = `${String(licObj['text'] ?? '')} tampered`
				const licDigest = createHash('sha256').update(licText, 'utf8').digest('hex')
				const tamperedRow = {
					...licObj,
					licence: 'GPL-3.0-only',
					text: licText,
					content: licDigest,
				}
				writeFileSync(licShardPath, `${JSON.stringify(tamperedRow)}\n`, 'utf8')
				resignReleaseFixtures(licRelDir)
				const licRes = await r14Verifier.execute({ root: licRoot })
				expect(licRes.passed).toBe(false)
				expect(licRes.checks.root).toBe(false)
			} finally {
				r14Seal.close()
			}
		} finally {
			scratch.destroy()
		}
	}, 30_000)

	it('accepts a stamped release in each signal mode and refuses a manifest that disagrees with its catalog', async () => {
		const scratch = createScratch({ prefix: 'foundry-verify-stamp-' })
		try {
			const verifier = new FoundryVerifier({ verbose: false })
			const sealFile = join(scratch.path, 'sealed.txt')
			writeFileSync(
				sealFile,
				'Confidential benchmark question exceeding eight words verified here.',
				'utf8',
			)
			const seal = createSealGuard({ database: join(scratch.path, 'seal.sqlite') })
			seal.build({ sealed: [sealFile], ledgers: [] })
			try {
				for (const signals of FOUNDRY_SIGNAL_MODES) {
					const root = join(scratch.path, `root-${signals}`)
					await createLakePipeline({ shards: { compress: false }, signals }).ingest({
						release: 'v1',
						root,
						seal,
						inputs: [buildRawLakeInputFixture({ key: `ver-stamp-${signals}` })],
					})
					const relDir = join(root, 'sovereign-lake', 'v1')
					const manifestPath = join(relDir, 'manifest.json')
					const original = readFileSync(manifestPath, 'utf8')
					const manifest = readReleaseManifestFile(relDir)
					const catalog = createCatalogStore({
						zone: 'sovereign',
						path: join(relDir, manifest.catalog.path),
						readonly: true,
					})
					catalog.open()
					const meta = catalog.meta()
					catalog.close()

					expect(manifest.versions.signals).toBe(FOUNDRY_SIGNALS_VERSION)
					expect(manifest.signals).toBe(signals)
					expect(meta?.versions.signals).toBe(FOUNDRY_SIGNALS_VERSION)
					expect(meta?.signals).toBe(signals)
					expect((await verifier.execute({ root })).checks.root).toBe(true)

					// A zone disagreement never reaches the check: the catalog open refuses it first.
					const disagreements = [
						['seal', { ...manifest, seal: '0'.repeat(64) }],
						['versions.pii', { ...manifest, versions: { ...manifest.versions, pii: 'other-pii' } }],
						[
							'versions.hygiene',
							{ ...manifest, versions: { ...manifest.versions, hygiene: 'other-hygiene' } },
						],
						[
							'versions.signals',
							{ ...manifest, versions: { ...manifest.versions, signals: 'other-signals' } },
						],
						['signals', { ...manifest, signals: signals === 'full' ? 'fast' : 'full' }],
					] as const
					for (const [member, disagreement] of disagreements) {
						writeFileSync(manifestPath, JSON.stringify(disagreement), 'utf8')
						const refused = await verifier.execute({ root })
						expect(refused.checks.root).toBe(false)
						expect(refused.details.root).toContain(`disagreeing members: ${member}.`)
					}

					writeFileSync(manifestPath, original, 'utf8')
					expect((await verifier.execute({ root })).checks.root).toBe(true)
				}
			} finally {
				seal.close()
			}
		} finally {
			scratch.destroy()
		}
	}, 30_000)

	it('refuses sovereign tombstones tampering and dangling symlink roots', async () => {
		const scratch = createScratch({ prefix: 'foundry-verify-r19-' })
		try {
			const verifier = new FoundryVerifier({ verbose: false })
			const sealFile = join(scratch.path, 'sealed.txt')
			writeFileSync(
				sealFile,
				'Confidential benchmark question exceeding eight words verified here.',
				'utf8',
			)
			const seal = createSealGuard({ database: join(scratch.path, 'seal.sqlite') })
			seal.build({ sealed: [sealFile], ledgers: [] })
			const pipeline = createLakePipeline({ shards: { compress: false } })
			try {
				const tombRoot = join(scratch.path, 'root-tombstone')
				await pipeline.ingest({
					release: 'v1',
					root: tombRoot,
					seal,
					inputs: [buildRawLakeInputFixture({ key: 'ver-tomb-1' })],
				})
				const relDir = join(tombRoot, 'sovereign-lake', 'v1')
				executeRawSQLite(
					join(relDir, 'catalog', 'sovereign-lake.sqlite'),
					"INSERT INTO tombstones (record, revocation, evidence, date) SELECT id, 'takedown', 'tamper test', '2026-12-17' FROM records LIMIT 1;",
				)
				resignReleaseFixtures(relDir)
				const tombRes = await verifier.execute({ root: tombRoot })
				expect(tombRes.passed).toBe(false)
				expect(tombRes.checks.root).toBe(false)

				const targetDir = join(scratch.path, 'dangling-target')
				const danglingRoot = join(scratch.path, 'dangling-root')
				mkdirSync(targetDir, { recursive: true })
				symlinkSync(targetDir, danglingRoot, process.platform === 'win32' ? 'junction' : 'dir')
				rmSync(targetDir, { recursive: true, force: true })
				const danglingRes = await verifier.execute({ root: danglingRoot })
				expect(danglingRes.passed).toBe(false)
				expect(danglingRes.checks.root).toBe(false)

				// Stage 3 R21: whitespace-only root refuses cleanly
				await expect(verifier.execute({ root: '   ' })).rejects.toThrow(/Invalid option/i)
			} finally {
				seal.close()
			}
		} finally {
			scratch.destroy()
		}
	}, 30_000)

	it('fails closed when catalog line_number values are swapped, duplicated, or shifted', async () => {
		const scratch = createScratch({ prefix: 'foundry-verify-line-num-' })
		try {
			const verifier = new FoundryVerifier({ verbose: false })
			const sealFile = join(scratch.path, 'sealed.txt')
			writeFileSync(
				sealFile,
				'Confidential benchmark question exceeding eight words verified here.',
				'utf8',
			)
			const seal = createSealGuard({ database: join(scratch.path, 'seal.sqlite') })
			seal.build({ sealed: [sealFile], ledgers: [] })
			const pipeline = createLakePipeline({ shards: { compress: false } })
			try {
				const inputs = [
					buildRawLakeInputFixture({
						key: 'ver-line-1',
						locator: 'https://example.org/ver-line-1',
						payload: 'First sovereign filing row asserting line number one cleanly.',
					}),
					buildRawLakeInputFixture({
						key: 'ver-line-2',
						locator: 'https://example.org/ver-line-2',
						payload: 'Second sovereign filing row asserting line number two cleanly.',
					}),
				]
				const cleanRoot = join(scratch.path, 'line-clean')
				await pipeline.ingest({ release: 'v1', root: cleanRoot, seal, inputs })
				const cleanRes = await verifier.execute({ root: cleanRoot })
				expect(cleanRes.passed).toBe(true)
				expect(cleanRes.checks.root).toBe(true)

				const cases = [
					{ name: 'swapped', sql: 'UPDATE records SET line_number = 3 - line_number;' },
					{ name: 'duplicate', sql: 'UPDATE records SET line_number = 1;' },
					{ name: 'shifted', sql: 'UPDATE records SET line_number = line_number + 1;' },
				]
				for (const item of cases) {
					const tamperRoot = join(scratch.path, `line-${item.name}`)
					await pipeline.ingest({ release: 'v1', root: tamperRoot, seal, inputs })
					const relDir = join(tamperRoot, 'sovereign-lake', 'v1')
					executeRawSQLite(join(relDir, 'catalog', 'sovereign-lake.sqlite'), item.sql)
					resignReleaseFixtures(relDir)
					const tamperRes = await verifier.execute({ root: tamperRoot })
					expect(tamperRes.passed).toBe(false)
					expect(tamperRes.checks.root).toBe(false)
				}
			} finally {
				seal.close()
			}
		} finally {
			scratch.destroy()
		}
	}, 30_000)
})
