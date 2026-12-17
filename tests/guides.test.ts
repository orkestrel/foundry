import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseJSON, isRecord } from '@orkestrel/contract'
import { GuideCommand } from '@orkestrel/guide/server'
import { createScratch, readInventory } from '@orkestrel/test/server'
import { createVitest } from 'vitest/node'

/** Every fence language this package's guides are allowed to use. */
const FENCE_LANGUAGES = Object.freeze(['ts'])
/** The fence language whose blocks count as worked examples. */
const EXAMPLE_LANGUAGE = 'ts'
/** The one guide this package sources, whose tagline the README pitch equals. */
const GUIDE_SPEC = 'guides/foundry.md'
/** The package identity that binds its manifest, module map, and README pitch. */
const PACKAGE_NAME = '@orkestrel/foundry'
/** Each import specifier this package's own guides may resolve against, per published face. */
const MODULES = Object.freeze({
	[PACKAGE_NAME]: 'src/core',
	'@src/core': 'src/core',
	[`${PACKAGE_NAME}/server`]: 'src/server',
	'@src/server': 'src/server',
})
/** Lists the fence lines whose claims the executed cases assert. */
const FENCE_LINES: readonly string[] = Object.freeze([
	"const digest = 'a'.repeat(64)",
	'foundry.clear()',
	'manifest.digest.length // 64',
	"const seal = createSealGuard({ database: '/tmp/foundry/seal-exclusions.sqlite' })",
	'const publisher = createDrivePublisher({ client })',
])

await new GuideCommand({
	root: new URL('../', import.meta.url),
	patterns: ['src/**/*.ts', 'tests/**/*.ts', 'guides/*.md', '*.md', 'package.json'],
	modules: MODULES,
	languages: FENCE_LANGUAGES,
	language: EXAMPLE_LANGUAGE,
	reader: readInventory,
	runner: createVitest,
}).execute(async ({ files, report, rows }) => {
	const { computeSymbolKey, findMissingSymbols } = await import('@orkestrel/guide')
	const { requireValue } = await import('@orkestrel/test')
	const {
		FOUNDRY_HYGIENE_CONFIG,
		FOUNDRY_HYGIENE_VERSION,
		buildFoundryManifest,
		classifyFoundryLicence,
		createFoundry,
		createHygieneScorer,
		scrubFoundryPII,
	} = await import('@src/core')
	const { createDrivePublisher, createGDriveClient, createLakePipeline, createSealGuard } =
		await import('@src/server')
	const { describe, expect, it } = await import('vitest')

	const manifest = parseJSON(requireValue(files['package.json'], 'Missing inventory: package.json'))
	if (!isRecord(manifest)) throw new Error('Invalid package manifest: package.json')
	const guideText = requireValue(files[GUIDE_SPEC], `Missing file: ${GUIDE_SPEC}`)

	it('lists at least one guide in the manifest', () => {
		expect(report.input).toEqual([])
		expect(rows.length).toBeGreaterThan(0)
		expect(rows.map((row) => row.entry.spec)).toContain(GUIDE_SPEC)
	})

	it('opens the README with the guide tagline', () => {
		expect(manifest.name).toBe(PACKAGE_NAME)
		expect(report.pitch).toEqual([])
	})

	describe.for(rows)('$entry.concept', ({ entry, guide, source }) => {
		it('uses only listed fence languages', () => {
			expect(report.fences.filter((finding) => finding.spec === entry.spec)).toEqual([])
		})

		it('extracts a non-empty documented surface', () => {
			expect(guide.surface().length).toBeGreaterThan(0)
		})

		it('carries a summary for every documented and declared symbol', () => {
			expect(guide.surface().filter((symbol) => symbol.summary === undefined)).toEqual([])
			expect(source.surface().filter((symbol) => symbol.summary === undefined)).toEqual([])
		})

		it('re-exports every direct declaration', () => {
			expect(findMissingSymbols(source.exports(), source.surface())).toEqual([])
		})

		it('re-exports only direct declarations', () => {
			expect(findMissingSymbols(source.surface(), source.exports())).toEqual([])
		})

		it('documents every barrel export', () => {
			expect(findMissingSymbols(source.surface(), guide.surface())).toEqual([])
		})

		it('documents only barrel exports', () => {
			expect(findMissingSymbols(guide.surface(), source.surface())).toEqual([])
		})

		it('exposes no hidden module-scope declarations', () => {
			expect(source.hidden().map(computeSymbolKey)).toEqual([])
		})

		it('documents a populated method group', () => {
			expect(report.sections.filter((finding) => finding.spec === entry.spec)).toEqual([])
		})

		it('keeps behavioral interfaces and implementing classes in parity', () => {
			expect(report.methods.filter((finding) => finding.spec === entry.spec)).toEqual([])
			expect(report.declarations.filter((finding) => finding.spec === entry.spec)).toEqual([])
		})

		it('keeps every compared summary and signature equal to its source', () => {
			expect(report.drift.filter((finding) => finding.spec === entry.spec)).toEqual([])
		})

		it('documents an example for every Surface function', () => {
			expect(report.examples.fences.filter((finding) => finding.spec === entry.spec)).toEqual([])
			expect(report.examples.functions.filter((finding) => finding.spec === entry.spec)).toEqual([])
			expect(report.examples.titles.filter((finding) => finding.spec === entry.spec)).toEqual([])
		})

		it('documents an example for every method', () => {
			expect(report.examples.methods.filter((finding) => finding.spec === entry.spec)).toEqual([])
		})

		it('imports only real exports in every ```ts fence', () => {
			expect(report.imports.filter((finding) => finding.spec === entry.spec)).toEqual([])
		})

		it('resolves every relative link', () => {
			expect(report.links.filter((finding) => finding.spec === entry.spec)).toEqual([])
		})

		it('links only to test files that exist', () => {
			expect(report.tests.filter((finding) => finding.spec === entry.spec)).toEqual([])
		})

		it('lists every test file on disk under ## Tests', () => {
			const testsStart = guideText.indexOf('\n## Tests\n')
			expect(testsStart).toBeGreaterThan(-1)
			const testsBody = guideText.slice(testsStart)
			const diskTests = Object.keys(files)
				.filter((path) => path.startsWith('tests/') && path.endsWith('.test.ts'))
				.sort()
			expect(diskTests.length).toBeGreaterThan(0)
			for (const testFile of diskTests) {
				expect(testsBody).toContain(`(../${testFile})`)
			}
		})

		it('records exact Return types in ## Methods instead of unknown', () => {
			const methodsStart = guideText.indexOf('\n## Methods\n')
			const testsStart = guideText.indexOf('\n## Tests\n')
			expect(methodsStart).toBeGreaterThan(-1)
			expect(testsStart).toBeGreaterThan(methodsStart)
			const methodsBody = guideText.slice(methodsStart, testsStart)
			expect(methodsBody).not.toMatch(/\|\s*`unknown`\s*\|/u)
		})
	})

	describe('flagship fences', () => {
		it('carries the flagship fence lines verbatim', () => {
			for (const line of FENCE_LINES) {
				expect(guideText).toContain(line)
			}
		})

		it('executes the flagship curation, governance, and server dry-run fences', async () => {
			const digest = 'a'.repeat(64)
			const foundry = createFoundry({
				policy: {
					name: 'sovereign-v1',
					version: 1,
					track: 'language',
					scope: 'sovereign',
					bars: [
						{
							scorer: 'hygiene',
							version: FOUNDRY_HYGIENE_VERSION,
							config: FOUNDRY_HYGIENE_CONFIG,
							metric: 'hygiene.total',
							ceiling: 0,
						},
					],
					grades: [{ tier: 'verified', origins: ['human', 'symbolic'], bars: [], share: [0.3, 1] }],
				},
				date: '2026-12-16',
				scorers: [createHygieneScorer()],
			})
			foundry.clear()
			const built = await buildFoundryManifest({
				policy: digest,
				tokenizer: digest,
				seed: 1,
				chunks: [],
				overlaps: [],
			})
			expect(built.digest).toHaveLength(64)
			expect(foundry.records()).toStrictEqual([])
			expect(
				classifyFoundryLicence({
					identifier: 'LicenseRef-US-Gov-PD',
					evidence: '17 U.S.C. § 105 Federal Public Domain Work',
					verified: true,
				}).zone,
			).toBe('sovereign')
			expect(scrubFoundryPII('Contact alice@example.com cleanly.').emails).toBe(1)

			const gdrive = createGDriveClient({ timeout: 600_000 })
			expect(typeof gdrive.upload).toBe('function')

			const scratch = createScratch({ prefix: 'foundry-guide-fence-' })
			try {
				const sealedFile = join(scratch.path, 'sealed.txt')
				writeFileSync(
					sealedFile,
					'Held out benchmark exclusion sequence spanning eight words.',
					'utf8',
				)
				const seal = createSealGuard({ database: join(scratch.path, 'seal.sqlite') })
				try {
					seal.build({ sealed: [sealedFile], ledgers: [] })
					const pipeline = createLakePipeline({ shards: { compress: false } })
					await pipeline.ingest({
						release: 'v1',
						root: join(scratch.path, 'lake'),
						compress: false,
						seal,
						inputs: [
							{
								key: 'guide-row-1',
								source: { name: 'guide-src', locator: 'https://example.org/guide-src' },
								format: 'text',
								origin: 'human',
								licence: {
									identifier: 'CC0-1.0',
									evidence: 'Public domain dedication',
									proof: 'repository_file',
									verified: true,
								},
								payload:
									'Audited sovereign training prose describing deterministic release validation.',
							},
						],
					})
					const dry = await createDrivePublisher({ client: gdrive }).publish({
						root: join(scratch.path, 'lake'),
						release: 'v1',
						seal,
						dry: true,
					})
					expect(dry.dry).toBe(true)
					expect(dry.files).toBe(5)
				} finally {
					seal.close()
				}
			} finally {
				scratch.destroy()
			}
		})
	})
})
