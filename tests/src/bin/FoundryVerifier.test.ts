import { createScratch } from '@orkestrel/test/server'
import { parseJSON } from '@orkestrel/contract'
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createLakePipeline, createSealGuard } from '@src/server'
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
			mkdirSync(join(emptySovRoot, 'zone2a-sovereign'), { recursive: true })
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

				const missingManifestDir = join(lakeRoot, 'zone2a-sovereign', 'v-broken')
				mkdirSync(missingManifestDir, { recursive: true })
				expect((await verifier.execute({ root: lakeRoot })).checks.root).toBe(false)

				const symLakeRoot = join(scratch.path, 'sym-lake')
				mkdirSync(join(symLakeRoot, 'zone2a-sovereign'), { recursive: true })
				const targetDir = join(lakeRoot, 'zone2a-sovereign', 'v1')
				symlinkSync(
					targetDir,
					join(symLakeRoot, 'zone2a-sovereign', 'v1'),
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
				const badRelDir = join(badMetaLake, 'zone2a-sovereign', 'v1')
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
	})
})
