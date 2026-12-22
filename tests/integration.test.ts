import type { LakeRawInput } from '@src/server'
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { getHeapSpaceStatistics, setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { isFunction, isRecord, parseJSON } from '@orkestrel/contract'
import { createScratch } from '@orkestrel/test/server'
import {
	FOUNDRY_HYGIENE_CONFIG,
	FOUNDRY_HYGIENE_VERSION,
	Foundry,
	HygieneScorer,
	TokenScorer,
	classifyFoundryLicence,
	computeAdmission,
	countDiagnosticBuckets,
	isLakeFeedRow,
	parseLakeFeedRow,
} from '@src/core'
import {
	InterpretScorer,
	createCatalogStore,
	createDrivePublisher,
	createLakeExporter,
	createLakePipeline,
	createLakeRecleaner,
	createSealGuard,
	readReleaseManifestFile,
	resolveZonePaths,
} from '@src/server'
import { FoundryCLI } from '../src/bin/FoundryCLI.js'
import { LocalDriveClient } from '../src/bin/LocalDriveClient.js'
import {
	FOUNDRY_EXIT_CLEAN,
	FOUNDRY_EXIT_REFUSAL,
	FOUNDRY_EXIT_USAGE,
} from '../src/bin/constants.js'
import {
	buildFoundryObservationFixture,
	buildFoundryPolicyFixture,
	buildFoundryRecordFixture,
	buildFoundryTokenizer,
	buildFoundryTombstoneFixture,
} from './setup.js'
import { createStubDriveClient } from './setupServer.js'

const STREAM_SUBJECTS = [
	'algebraic topology',
	'financial auditing',
	'compiler optimization',
	'hydrology modeling',
	'distributed consensus',
	'crystallography lattice',
	'maritime logistics',
	'thermodynamic cycles',
	'cryptographic commitments',
	'lexical analysis',
] as const

const STREAM_METHODS = [
	'spectrometric regression',
	'symbolic differentiation',
	'merkle inclusion',
	'trapezoidal quadrature',
	'bipartite matching',
	'barometric calibration',
	'eigenvalue iteration',
	'convolutional filtering',
	'amortized scheduling',
	'harmonic interpolation',
] as const

const STREAM_OUTCOMES = [
	'steady throughput',
	'bounded variance',
	'canonical determinism',
	'lossless compression',
	'low latency',
	'strict provenance',
	'monotone convergence',
	'balanced sharding',
	'verified checksums',
	'reproducible metrics',
] as const

const heapGarbageState: { collector: unknown; initialized: boolean } = {
	collector: undefined,
	initialized: false,
}

/** Runs a synchronous V8 major collection so streaming heap checks measure live retained memory rather than lazy old-space garbage. */
function collectHeapGarbage(): void {
	if (!heapGarbageState.initialized) {
		setFlagsFromString('--expose_gc')
		heapGarbageState.collector = runInNewContext('gc')
		heapGarbageState.initialized = true
	}
	if (isFunction(heapGarbageState.collector)) {
		Reflect.apply(heapGarbageState.collector, undefined, [])
	}
}

/** Streams deterministic sovereign raw records without preallocating a full batch array. */
async function* generateK1Stream(
	count: number,
	tag: string,
	onSample: (heapUsed: number, retainedHeapUsed: number) => void,
	onPayloadBytes?: (bytes: number) => void,
): AsyncGenerator<LakeRawInput> {
	for (let index = 0; index < count; index += 1) {
		if (index % 25 === 0) {
			if (index % 200 === 0) {
				collectHeapGarbage()
			}
			const heapUsed = process.memoryUsage().heapUsed
			const newSpaceUsed =
				getHeapSpaceStatistics().find((space) => space.space_name === 'new_space')
					?.space_used_size ?? 0
			onSample(heapUsed, Math.max(0, heapUsed - newSpaceUsed))
		}
		const subject = STREAM_SUBJECTS[index % STREAM_SUBJECTS.length] ?? 'general science'
		const method = STREAM_METHODS[Math.floor(index / 10) % STREAM_METHODS.length] ?? 'analysis'
		const outcome = STREAM_OUTCOMES[(index * 7) % STREAM_OUTCOMES.length] ?? 'clarity'
		const tokenA = (((index + 1) * 7919) % 104729).toString(36)
		const tokenB = (((index + 13) * 15485863) % 982451653).toString(36)
		const header = `Entry ${tag} alpha-${tokenA}-${String(index)} beta-${tokenB}-${String(index * 13)} examines ${subject} under ${method} reaching ${outcome}.`
		const segments: string[] = [header]
		for (let seg = 0; seg < 300; seg += 1) {
			const codeA = String(((index + 17) * 2654435761 + seg * 7919) >>> 0)
			const codeB = String(((index + 31) * 2246822519 + seg * 104729) >>> 0)
			const segSubject = STREAM_SUBJECTS[(index + seg) % STREAM_SUBJECTS.length] ?? 'science'
			const segMethod = STREAM_METHODS[(index + seg * 3) % STREAM_METHODS.length] ?? 'method'
			const segOutcome = STREAM_OUTCOMES[(index + seg * 7) % STREAM_OUTCOMES.length] ?? 'clarity'
			segments.push(
				`Cohort k1_${codeA} verified ${segSubject} via ${segMethod} attaining ${segOutcome} calibration baseline across independent run r_${codeB}_${String(index)}_${String(seg)}.`,
			)
		}
		const payload = segments.join(' ')
		onPayloadBytes?.(Buffer.byteLength(payload, 'utf8'))
		const row: LakeRawInput = Object.freeze<LakeRawInput>({
			key: `k1-${tag}-${String(index)}`,
			source: { name: `k1-${tag}`, locator: `local://${tag}/${String(index)}` },
			format: 'code',
			canonical: true,
			origin: 'human',
			licence: {
				identifier: 'MIT',
				evidence: 'Repository LICENSE',
				proof: 'repository_file',
				attribution: 'Orkestrel Streaming Authors',
				verified: true,
			},
			payload,
		})
		yield row
	}
	const heapUsed = process.memoryUsage().heapUsed
	const newSpaceUsed =
		getHeapSpaceStatistics().find((space) => space.space_name === 'new_space')?.space_used_size ?? 0
	onSample(heapUsed, Math.max(0, heapUsed - newSpaceUsed))
}

describe('Foundry end-to-end curation and K-1 parity integration', () => {
	it('completes end-to-end seal, ingest, audit, reclean, export, dry publish, live publish, and verify workflows', async () => {
		const scratch = createScratch({ prefix: 'foundry-integration-' })
		try {
			const root = join(scratch.path, 'lake')
			const v2OnlyRoot = join(scratch.path, 'verify-v2-lake')
			const sealedDir = join(scratch.path, 'sealed')
			const sealedFile = join(sealedDir, 'sealed-l1-l2.ndjson')
			const ledgerPath = join(scratch.path, 'looks.json')
			const keyPath = join(scratch.path, 'seal.key')
			const dbPath = join(scratch.path, 'seal-exclusions.sqlite')
			const inputsPath = join(scratch.path, 'inputs.ndjson')
			const exportPath = join(scratch.path, 'export-v2.jsonl')

			mkdirSync(sealedDir, { recursive: true })
			const sealedBenchmarkSentence =
				'Held-out evaluation sequence gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron.'
			writeFileSync(sealedFile, `${JSON.stringify({ text: sealedBenchmarkSentence })}\n`, 'utf8')
			writeFileSync(ledgerPath, '[]', 'utf8')
			writeFileSync(keyPath, '07'.repeat(32), 'utf8')

			const revokeTargetText =
				'Sovereign document earmarked for post-ingest tombstone revocation detailing quorum protocols, asynchronous gossip convergence, and distributed leader election invariants.'
			const cleanMitText =
				'Foundational primer on deterministic state machines, regular language closure properties, finite automaton minimization, and lexical tokenization pipelines.'
			const cleanCc0Text =
				'Public domain technical note covering integer lattice basis reduction, Gram-Schmidt orthogonalization norms, and convex polyhedron intersections.'
			const cleanUsGovText =
				'Statutory public domain hydrological survey documenting river basin sediment flux measurements, seasonal runoff tables, and gauge calibration bounds.'
			const tableSovereignText = [
				'| server_ip | extension | build_version | service_state |',
				'| --- | --- | --- | --- |',
				'| 10.20.30.40 | 555-0192 | v1.2.3.4 | active |',
				'| 10.20.30.41 | 555-0193 | v1.2.3.5 | standby |',
				'Administrative owner notice Email: leak@example.com for cluster audit records.',
			].join('\n')
			const adapterText =
				'Copyleft GPL kernel driver documentation describing interrupt descriptor tables, DMA ring buffers, and memory-mapped I/O fencing semantics.'
			const stressText =
				'Non-commercial stress corpus passage evaluating multilingual morphological disambiguation and long-horizon discourse coreference accuracy.'

			const rawInputLines = [
				{
					key: 'sov-mit-keep',
					source: { name: 'mit-corpus', locator: 'local://mit-keep', date: '2026-12-16' },
					format: 'markdown',
					origin: 'human',
					domain: 'systems',
					language: 'en',
					licence: {
						identifier: 'MIT',
						evidence: 'Repository LICENSE',
						proof: 'repository_file',
						attribution: 'Orkestrel MIT Authors',
						verified: true,
					},
					payload: cleanMitText,
				},
				{
					key: 'sov-mit-revoke',
					source: { name: 'mit-revoke', locator: 'local://mit-revoke', date: '2026-12-16' },
					format: 'text',
					origin: 'human',
					domain: 'systems',
					language: 'en',
					licence: {
						identifier: 'MIT',
						evidence: 'Repository LICENSE',
						proof: 'repository_file',
						attribution: 'Revoked MIT Authors',
						verified: true,
					},
					payload: revokeTargetText,
				},
				{
					key: 'sov-cc0',
					source: { name: 'cc0-corpus', locator: 'local://cc0', date: '2026-12-16' },
					format: 'text',
					origin: 'symbolic',
					domain: 'math',
					language: 'en',
					licence: {
						identifier: 'CC0-1.0',
						evidence: 'CC0 universal dedication file',
						proof: 'repository_file',
						verified: true,
					},
					payload: cleanCc0Text,
				},
				{
					key: 'sov-usgov',
					source: { name: 'usgov-corpus', locator: 'local://usgov', date: '2026-12-16' },
					format: 'text',
					origin: 'human',
					domain: 'science',
					language: 'en',
					licence: {
						identifier: 'LicenseRef-US-Gov-PD',
						evidence: '17 U.S.C. § 105 federal statutory public-domain work',
						proof: 'statute',
						verified: true,
					},
					payload: cleanUsGovText,
				},
				{
					key: 'sov-gittables-table',
					source: { name: 'gittables-sample', locator: 'local://table', date: '2026-12-16' },
					format: 'csv',
					canonical: true,
					structure: 'table',
					origin: 'human',
					domain: 'telemetry',
					language: 'en',
					licence: {
						identifier: 'MIT',
						evidence: 'Repository LICENSE',
						proof: 'repository_file',
						attribution: 'GitTables Telemetry Authors',
						verified: true,
					},
					payload: tableSovereignText,
				},
				{
					key: 'adp-gpl',
					source: { name: 'gpl-corpus', locator: 'local://gpl', date: '2026-12-16' },
					format: 'code',
					origin: 'human',
					domain: 'systems',
					language: 'en',
					licence: {
						identifier: 'GPL-3.0-only',
						evidence: 'COPYING GPL-3.0 header',
						proof: 'file_header',
						attribution: 'GPL Authors',
						verified: true,
					},
					payload: adapterText,
				},
				{
					key: 'stress-nc',
					source: { name: 'nc-corpus', locator: 'local://nc', date: '2026-12-16' },
					format: 'text',
					origin: 'human',
					domain: 'linguistics',
					language: 'en',
					licence: {
						identifier: 'CC-BY-NC-4.0',
						evidence: 'Dataset README licence block',
						proof: 'publisher_statement',
						attribution: 'NC Stress Authors',
						verified: true,
					},
					payload: stressText,
				},
				{
					key: 'quarantine-unknown',
					source: { name: 'unknown-src', locator: 'local://unknown', date: '2026-12-16' },
					format: 'text',
					origin: 'human',
					domain: 'general',
					language: 'en',
					licence: {
						identifier: 'WTFPL-99',
						evidence: 'Header note',
						proof: 'file_header',
						verified: true,
					},
					payload:
						'Unknown proprietary licence documentation that must remain strictly inside quarantine storage.',
				},
				{
					key: 'quarantine-bare-usgov',
					source: { name: 'bare-usgov', locator: 'local://bare-usgov', date: '2026-12-16' },
					format: 'text',
					origin: 'human',
					domain: 'general',
					language: 'en',
					licence: {
						identifier: 'US-Gov-PD',
						evidence: '17 U.S.C. § 105 federal work',
						proof: 'statute',
						verified: true,
					},
					payload:
						'Bare US-Gov-PD token lacking SPDX Annex D qualifier must remain strictly quarantined.',
				},
				{
					key: 'sealed-overlap',
					source: { name: 'contaminated', locator: 'local://sealed-hit', date: '2026-12-16' },
					format: 'text',
					origin: 'human',
					domain: 'general',
					language: 'en',
					licence: {
						identifier: 'CC0-1.0',
						evidence: 'CC0 dedication',
						proof: 'repository_file',
						verified: true,
					},
					payload: `Contaminated prefix ${sealedBenchmarkSentence} trailing suffix phrase.`,
				},
			]
			writeFileSync(
				inputsPath,
				`${rawInputLines.map((entry) => JSON.stringify(entry)).join('\n')}\n`,
				'utf8',
			)

			const memoryDrive = createStubDriveClient()
			const outputs: string[] = []
			const diagnostics: string[] = []
			const cli = new FoundryCLI({
				cwd: scratch.path,
				drive: memoryDrive,
				output(line: string) {
					outputs.push(line)
				},
				diagnostic(line: string) {
					diagnostics.push(line)
				},
			})

			const badFlagCode = await cli.execute(['unknown-verb'])
			expect(badFlagCode).toBe(FOUNDRY_EXIT_USAGE)

			const sealCode = await cli.execute([
				'seal',
				'--database',
				dbPath,
				'--key',
				keyPath,
				'--sealed',
				sealedDir,
				'--ledger',
				ledgerPath,
				'--json',
			])
			expect(sealCode).toBe(FOUNDRY_EXIT_CLEAN)
			const sealPayload = parseJSON(outputs.at(-1) ?? '{}')
			expect(isRecord(sealPayload) && Number(sealPayload.records ?? 0) > 0).toBe(true)

			const ingestCode = await cli.execute([
				'ingest',
				'--root',
				root,
				'--release',
				'v1',
				'--inputs',
				inputsPath,
				'--database',
				dbPath,
				'--key',
				keyPath,
				'--ledger',
				ledgerPath,
				'--json',
			])
			expect(ingestCode).toBe(FOUNDRY_EXIT_CLEAN)
			const ingestPayload = parseJSON(outputs.at(-1) ?? '{}')
			const ingestCounts =
				isRecord(ingestPayload) && isRecord(ingestPayload.counts) ? ingestPayload.counts : {}
			expect(ingestCounts.sovereign).toBe(5)
			expect(ingestCounts.adapter).toBe(1)
			expect(ingestCounts.stress).toBe(1)
			expect(Number(ingestCounts.quarantined ?? 0)).toBeGreaterThanOrEqual(2)
			expect(Number(ingestCounts.seal ?? 0)).toBeGreaterThanOrEqual(1)

			const v1Paths = resolveZonePaths(root, 'v1')
			const v1Manifest = readReleaseManifestFile(v1Paths.sovereign.directory)
			expect(v1Manifest.version).toBe(1)

			const auditCode = await cli.execute([
				'audit',
				'--root',
				root,
				'--release',
				'v1',
				'--zone',
				'sovereign',
				'--database',
				dbPath,
				'--key',
				keyPath,
				'--ledger',
				ledgerPath,
				'--json',
			])
			expect(auditCode).toBe(FOUNDRY_EXIT_CLEAN)

			const v1Catalog = createCatalogStore({
				zone: 'sovereign',
				path: v1Paths.sovereign.catalog,
			})
			try {
				v1Catalog.open()
				const v1Docs = v1Catalog.query({})
				const targetRevoke = v1Docs.find((doc) => doc.key === 'sov-mit-revoke')
				if (targetRevoke === undefined) {
					throw new Error('Expected sovereign document scheduled for revocation in v1 catalog.')
				}
				v1Catalog.revoke({
					record: targetRevoke.id,
					revocation: 'takedown',
					evidence: 'Integration tombstone revocation',
					date: '2026-12-16',
				})
			} finally {
				v1Catalog.close()
			}

			const recleanCode = await cli.execute([
				'reclean',
				'--root',
				root,
				'--source',
				'v1',
				'--release',
				'v2',
				'--database',
				dbPath,
				'--key',
				keyPath,
				'--ledger',
				ledgerPath,
				'--json',
			])
			expect(recleanCode).toBe(FOUNDRY_EXIT_CLEAN)

			const v2Paths = resolveZonePaths(root, 'v2')
			const v2Manifest = readReleaseManifestFile(v2Paths.sovereign.directory)
			expect(v2Manifest.version).toBe(2)

			const v2Catalog = createCatalogStore({
				zone: 'sovereign',
				path: v2Paths.sovereign.catalog,
				readonly: true,
			})
			try {
				v2Catalog.open()
				const v2Docs = v2Catalog.query({})
				expect(v2Docs).toHaveLength(4)
				expect(v2Docs.some((doc) => doc.key === 'sov-mit-revoke')).toBe(false)
				const tableDoc = v2Docs.find((doc) => doc.key === 'sov-gittables-table')
				expect(tableDoc?.taxonomy.format).toBe('csv')
			} finally {
				v2Catalog.close()
			}

			const exportCode = await cli.execute([
				'export',
				'--root',
				root,
				'--release',
				'v2',
				'--out',
				exportPath,
				'--database',
				dbPath,
				'--key',
				keyPath,
				'--ledger',
				ledgerPath,
				'--budget',
				'10000',
				'--seed',
				'42',
				'--json',
			])
			expect(exportCode).toBe(FOUNDRY_EXIT_CLEAN)

			const exportedLines = readFileSync(exportPath, 'utf8')
				.trim()
				.split('\n')
				.filter((line) => line.length > 0)
			const exportedRows = exportedLines.map((line) => parseJSON(line))
			expect(exportedRows).toHaveLength(4)
			expect(
				exportedRows.every((row) => isLakeFeedRow(row) && parseLakeFeedRow(row) !== undefined),
			).toBe(true)
			const exportedCorpus = exportedLines.join('\n')
			expect(exportedCorpus).toContain('10.20.30.40')
			expect(exportedCorpus).toContain('555-0192')
			expect(exportedCorpus).toContain('v1.2.3.4')
			expect(exportedCorpus).not.toContain('leak@example.com')
			expect(exportedCorpus).not.toContain('tombstone revocation')
			expect(exportedCorpus).not.toContain('Copyleft GPL kernel')
			expect(exportedCorpus).not.toContain('Non-commercial stress')
			expect(exportedCorpus).not.toContain(sealedBenchmarkSentence)

			const dryPublishCode = await cli.execute([
				'publish',
				'--root',
				root,
				'--release',
				'v2',
				'--database',
				dbPath,
				'--key',
				keyPath,
				'--ledger',
				ledgerPath,
				'--dry',
				'--json',
			])
			expect(dryPublishCode).toBe(FOUNDRY_EXIT_CLEAN)
			const dryPublishPayload = parseJSON(outputs.at(-1) ?? '{}')
			expect(isRecord(dryPublishPayload) ? dryPublishPayload.dry : undefined).toBe(true)
			expect(isRecord(dryPublishPayload) ? dryPublishPayload.matched : 'unexpected').toBeUndefined()
			expect(memoryDrive.uploads).toHaveLength(0)

			const livePublishCode = await cli.execute([
				'publish',
				'--root',
				root,
				'--release',
				'v2',
				'--database',
				dbPath,
				'--key',
				keyPath,
				'--ledger',
				ledgerPath,
				'--json',
			])
			expect(livePublishCode).toBe(FOUNDRY_EXIT_CLEAN)
			const livePublishPayload = parseJSON(outputs.at(-1) ?? '{}')
			expect(isRecord(livePublishPayload) ? livePublishPayload.dry : undefined).toBe(false)
			expect(isRecord(livePublishPayload) ? livePublishPayload.matched : undefined).toBe(true)
			expect(memoryDrive.uploads.length).toBeGreaterThan(0)
			expect(memoryDrive.uploads.at(-1)?.name).toBe('manifest.json')

			const duplicatePublishCode = await cli.execute([
				'publish',
				'--root',
				root,
				'--release',
				'v2',
				'--database',
				dbPath,
				'--key',
				keyPath,
				'--ledger',
				ledgerPath,
				'--json',
			])
			expect(duplicatePublishCode).toBe(FOUNDRY_EXIT_REFUSAL)

			mkdirSync(resolveZonePaths(v2OnlyRoot, 'v2').sovereign.directory, { recursive: true })
			cpSync(v2Paths.sovereign.directory, resolveZonePaths(v2OnlyRoot, 'v2').sovereign.directory, {
				recursive: true,
			})
			const verifyCode = await cli.execute(['verify', '--root', v2OnlyRoot, '--json'])
			expect(verifyCode).toBe(FOUNDRY_EXIT_CLEAN)
			const verifyPayload = parseJSON(outputs.at(-1) ?? '{}')
			expect(isRecord(verifyPayload) ? verifyPayload.passed : undefined).toBe(true)
			expect(readFileSync(ledgerPath, 'utf8')).toBe('[]')
			expect(diagnostics.length).toBeGreaterThanOrEqual(2)
		} finally {
			scratch.destroy()
		}
	})

	it('meets K-1 parity gates on clean sources, synthetic defects, governance boundaries, and streaming heap budget', async () => {
		const maxKnownGoodRefused = 2
		const maxHouseDocsRefused = 0
		const minPlantedCorruptedCaught = 90
		const minNaturalLowHygieneCaught = 75
		const maxGovernanceFalseAdmissions = 0
		const maxStreamingPeakDeltaBytes = 167_772_160
		const maxRetainedFloorDeltaBytes = 33_554_432

		const cleanPermissiveSources = [
			{
				identifier: 'Apache-2.0',
				evidence: 'NOTICE and LICENSE',
				attribution: 'Apache Contributors',
			},
			{ identifier: 'MIT', evidence: 'MIT LICENSE', attribution: 'MIT Authors' },
			{ identifier: 'BSD-3-Clause', evidence: 'BSD-3 LICENSE', attribution: 'BSD Authors' },
			{ identifier: 'CC-BY-4.0', evidence: 'CC-BY-4.0 notice', attribution: 'CC Authors' },
			{ identifier: 'CC0-1.0', evidence: 'CC0 public domain dedication' },
			{ identifier: 'LicenseRef-US-Gov-PD', evidence: '17 U.S.C. § 105 federal public work' },
		] as const
		const sourceClassifications = cleanPermissiveSources.map((source) =>
			classifyFoundryLicence({ ...source, verified: true }),
		)
		expect(
			sourceClassifications.every((entry) => entry.zone === 'sovereign' && entry.eligible),
		).toBe(true)

		const policy = buildFoundryPolicyFixture()
		const hygiene = new HygieneScorer()
		const tokenScorer = new TokenScorer(buildFoundryTokenizer())
		const interpretScorer = new InterpretScorer()

		const cleanTexts = Array.from(
			{ length: 100 },
			(_unused, index) =>
				`Deterministic sample ${String(index)} discussing sparse Cholesky factorization, convex duality certificates, and regular relation closures cleanly without ambiguity.`,
		)
		const houseTexts = Array.from(
			{ length: 50 },
			(_unused, index) =>
				`House curation note ${String(index)} documenting @orkestrel/foundry licence zoning, cryptographic seal gating, and deterministic SHA256SUMS ledger verification.`,
		)
		const defectTemplates = [
			'Broken UTF-8 payload \uFFFD\uFFFD\uFFFD replacement glyphs in text body',
			'<div><script>alert(1)</script>Unstripped markup body</div>',
			'Notice text stating All rights reserved. Page 3 of 12 inside prose',
			'Leaked token marker <|im_end|> present inside generated body',
			'Embedded bell control character \u0007 present inside technical note',
			'Repeated stutter token token token token token across body clause',
			'Truncated paragraph ending mid sentence without completion...',
			'Collapsed alignment containing    four spaces inside prose clause',
			'Leaked benchmark identifier sealed-l1-l2 referenced inside text',
			'Unintended reference to looks.json accounting file inside text',
		] as const
		const corruptedTexts = Array.from(
			{ length: 100 },
			(_unused, index) =>
				`${defectTemplates[index % defectTemplates.length] ?? 'Bad \uFFFD'} [${String(index)}]`,
		)
		const lowHygieneTemplates = [
			'Low hygiene scrape with replacement glyph \uFFFD inside summary',
			'Archived snippet keeping <span>stray HTML wrapper</span> around figure',
			'Draft memo carrying Generated automatically footer boilerplate notice',
			'Cut excerpt ending abruptly mid derivation...',
			'Raw text line carrying stray form feed \u000c separator character',
			'Tabbed dump containing    irregular inline whitespace gaps',
		] as const
		const lowHygieneTexts = Array.from(
			{ length: 100 },
			(_unused, index) =>
				`${lowHygieneTemplates[index % lowHygieneTemplates.length] ?? 'Bad \uFFFD'} item ${String(index)}`,
		)

		const cleanRecords = await Promise.all(
			cleanTexts.map((text, index) =>
				buildFoundryRecordFixture(text, {
					origin: 'human',
					licence:
						cleanPermissiveSources[index % cleanPermissiveSources.length]?.identifier ?? 'MIT',
					evidence:
						cleanPermissiveSources[index % cleanPermissiveSources.length]?.evidence ?? 'LICENSE',
				}),
			),
		)
		const houseRecords = await Promise.all(
			houseTexts.map((text) =>
				buildFoundryRecordFixture(text, {
					origin: 'symbolic',
					licence: 'MIT',
					attribution: 'Orkestrel',
				}),
			),
		)
		const corruptedRecords = await Promise.all(
			corruptedTexts.map((text) =>
				buildFoundryRecordFixture(text, {
					origin: 'human',
					licence: 'MIT',
					attribution: 'Orkestrel',
				}),
			),
		)
		const lowHygieneRecords = await Promise.all(
			lowHygieneTexts.map((text) =>
				buildFoundryRecordFixture(text, {
					origin: 'human',
					licence: 'MIT',
					attribution: 'Orkestrel',
				}),
			),
		)

		const adapterLicences = ['GPL-3.0-only', 'CC-BY-SA-4.0', 'LGPL-3.0-only', 'MPL-2.0'] as const
		const stressLicences = ['CC-BY-NC-4.0', 'CC-BY-NC-SA-4.0', 'CC-BY-ND-4.0'] as const
		const revokedRecords = await Promise.all(
			Array.from({ length: 15 }, (_unused, index) =>
				buildFoundryRecordFixture(
					`Clean prose ${String(index)} subsequently revoked through an append-only takedown tombstone.`,
					{ origin: 'human', licence: 'MIT', attribution: 'Orkestrel' },
				),
			),
		)
		const adapterRecords = await Promise.all(
			Array.from({ length: 15 }, (_unused, index) =>
				buildFoundryRecordFixture(
					`Copyleft passage ${String(index)} outside sovereign admission scope.`,
					{
						origin: 'human',
						licence: adapterLicences[index % adapterLicences.length] ?? 'GPL-3.0-only',
						attribution: 'Copyleft Authors',
					},
				),
			),
		)
		const stressRecords = await Promise.all(
			Array.from({ length: 15 }, (_unused, index) =>
				buildFoundryRecordFixture(
					`Non-commercial passage ${String(index)} outside sovereign admission scope.`,
					{
						origin: 'human',
						licence: stressLicences[index % stressLicences.length] ?? 'CC-BY-NC-4.0',
						attribution: 'NC Authors',
					},
				),
			),
		)
		const missingLineageRecords = await Promise.all(
			Array.from({ length: 15 }, (_unused, index) =>
				buildFoundryRecordFixture(
					`Record ${String(index)} referencing an unrecorded parent ancestor digest.`,
					{ origin: 'human', licence: 'MIT', attribution: 'Orkestrel', parent: 'e'.repeat(64) },
				),
			),
		)
		const governanceRecords = [
			...revokedRecords,
			...adapterRecords,
			...stressRecords,
			...missingLineageRecords,
		]

		const allRecords = [
			...cleanRecords,
			...houseRecords,
			...corruptedRecords,
			...lowHygieneRecords,
			...governanceRecords,
		]
		const hygieneScores = await Promise.all(allRecords.map((record) => hygiene.score(record)))
		const tokenScores = await Promise.all(allRecords.map((record) => tokenScorer.score(record)))
		const firstCleanRecord = cleanRecords[0]
		if (firstCleanRecord === undefined) {
			throw new Error('Expected at least one clean synthetic record.')
		}
		const interpretScore = await interpretScorer.score(firstCleanRecord)
		expect(interpretScore.metrics['interpret.coverage']).toBeGreaterThanOrEqual(0)
		expect(tokenScores.length).toBe(allRecords.length)

		const observations = hygieneScores.map((score, index) =>
			buildFoundryObservationFixture(allRecords[index]?.id ?? '', {
				scorer: hygiene.name,
				version: FOUNDRY_HYGIENE_VERSION,
				config: FOUNDRY_HYGIENE_CONFIG,
				metrics: score.metrics,
			}),
		)
		const missingLineageIds = new Set(missingLineageRecords.map((record) => record.id))
		const evidence = {
			ancestors: [],
			observations,
			tombstones: revokedRecords.map((record) => buildFoundryTombstoneFixture(record.id)),
		}

		const foundry = new Foundry({ policy, date: '2026-12-16' })
		for (const missingRecord of missingLineageRecords) {
			await expect(foundry.add(missingRecord)).rejects.toThrow(/Missing parent record/i)
		}
		const storeableRecords = allRecords.filter((record) => !missingLineageIds.has(record.id))
		for (const record of storeableRecords) {
			await foundry.add(record)
		}
		for (const observation of observations.filter((item) => !missingLineageIds.has(item.record))) {
			foundry.observe(observation)
		}
		for (const tombstone of evidence.tombstones) {
			foundry.revoke(tombstone)
		}
		const admittedAll = await Promise.all(
			storeableRecords.map((record) => foundry.admit(record.id)),
		)
		const admittedIds = new Set(
			admittedAll.filter((entry) => entry.tier !== undefined).map((entry) => entry.record),
		)

		const knownGoodRefused = cleanRecords.filter((record) => !admittedIds.has(record.id)).length
		const houseDocsRefused = houseRecords.filter((record) => !admittedIds.has(record.id)).length
		const plantedCorruptedCaught = corruptedRecords.filter(
			(record) => !admittedIds.has(record.id),
		).length
		const naturalLowHygieneCaught = lowHygieneRecords.filter(
			(record) => !admittedIds.has(record.id),
		).length
		const governanceFalseAdmissions = governanceRecords.filter((record) =>
			admittedIds.has(record.id),
		).length

		const corruptedAndLowIds = new Set(
			[...corruptedRecords, ...lowHygieneRecords].map((record) => record.id),
		)
		const decisions = allRecords.map((record) => computeAdmission(record, policy, evidence))
		const bucketCounts = countDiagnosticBuckets(
			decisions.map((decision) => ({
				clean: !corruptedAndLowIds.has(decision.record),
				high: decision.tier !== undefined,
			})),
		)
		const bucketSum = Object.values(bucketCounts).reduce((acc, value) => acc + value, 0)

		expect(knownGoodRefused).toBeLessThanOrEqual(maxKnownGoodRefused)
		expect(houseDocsRefused).toBeLessThanOrEqual(maxHouseDocsRefused)
		expect(plantedCorruptedCaught).toBeGreaterThanOrEqual(minPlantedCorruptedCaught)
		expect(naturalLowHygieneCaught).toBeGreaterThanOrEqual(minNaturalLowHygieneCaught)
		expect(governanceFalseAdmissions).toBeLessThanOrEqual(maxGovernanceFalseAdmissions)
		expect(bucketSum).toBe(allRecords.length)

		const scratch = createScratch({ prefix: 'foundry-k1-stream-' })
		try {
			const dbPath = join(scratch.path, 'seal.sqlite')
			const keyPath = join(scratch.path, 'seal.key')
			const sealedPath = join(scratch.path, 'sealed.txt')
			const ledgerPath = join(scratch.path, 'looks.json')
			writeFileSync(keyPath, '08'.repeat(32), 'utf8')
			writeFileSync(sealedPath, 'Confidential K1 streaming seal baseline text sequence.', 'utf8')
			writeFileSync(ledgerPath, '[]', 'utf8')

			const seal = createSealGuard({ database: dbPath, key: keyPath })
			try {
				seal.build({ sealed: [sealedPath], ledgers: [ledgerPath] })
				// The heap ceilings bound an in-flight window that grows with the worker count, so it is fixed.
				const pipeline = createLakePipeline({
					batch: 50,
					workers: 8,
					shards: { limit: 4 * 1024 * 1024, compress: true },
				})
				await pipeline.ingest({
					release: 'v1-warmup',
					root: join(scratch.path, 'lake-warmup'),
					inputs: generateK1Stream(40, 'warmup', () => {}),
					seal,
					compress: true,
				})
				collectHeapGarbage()
				const smallHeapSamples = [process.memoryUsage().heapUsed]
				const smallResult = await pipeline.ingest({
					release: 'v1-small',
					root: join(scratch.path, 'lake-small'),
					inputs: generateK1Stream(100, 'small', (sample) => {
						smallHeapSamples.push(sample)
					}),
					seal,
					compress: true,
				})
				smallHeapSamples.push(process.memoryUsage().heapUsed)
				const heapDeltaSmall = Math.max(
					0,
					Math.max(...smallHeapSamples) - (smallHeapSamples[0] ?? 0),
				)

				const payloadByteLog: number[] = []
				collectHeapGarbage()
				const initialLargeHeap = process.memoryUsage().heapUsed
				const initialLargeNewSpace =
					getHeapSpaceStatistics().find((space) => space.space_name === 'new_space')
						?.space_used_size ?? 0
				const largeHeapSamples = [initialLargeHeap]
				const largeRetainedSamples = [Math.max(0, initialLargeHeap - initialLargeNewSpace)]
				const streamResult = await pipeline.ingest({
					release: 'v1-large',
					root: join(scratch.path, 'lake-large'),
					inputs: generateK1Stream(
						3600,
						'large',
						(sample, retained) => {
							largeHeapSamples.push(sample)
							largeRetainedSamples.push(retained)
						},
						(bytes) => {
							payloadByteLog.push(bytes)
						},
					),
					seal,
					compress: true,
				})
				collectHeapGarbage()
				const finalLargeHeap = process.memoryUsage().heapUsed
				const finalLargeNewSpace =
					getHeapSpaceStatistics().find((space) => space.space_name === 'new_space')
						?.space_used_size ?? 0
				largeHeapSamples.push(finalLargeHeap)
				largeRetainedSamples.push(Math.max(0, finalLargeHeap - finalLargeNewSpace))
				const totalStreamedBytes = payloadByteLog.reduce((acc, value) => acc + value, 0)
				const heapDeltaLarge = Math.max(
					0,
					Math.max(...largeHeapSamples) - (largeHeapSamples[0] ?? 0),
				)
				const secondHalfRetainedSamples = largeRetainedSamples.slice(
					Math.floor(largeRetainedSamples.length / 2),
				)
				const retainedFloorSecondHalf = Math.max(
					0,
					Math.min(...secondHalfRetainedSamples) - (largeRetainedSamples[0] ?? 0),
				)

				const sumsLines = readFileSync(
					join(scratch.path, 'lake-large', 'sovereign-lake', 'v1-large', 'SHA256SUMS'),
					'utf8',
				)
					.trim()
					.split(/\r?\n/u)
				expect(smallResult.counts.sovereign).toBe(100)
				expect(streamResult.counts.sovereign).toBe(3600)
				expect(streamResult.sovereign?.shards.length ?? 0).toBeGreaterThanOrEqual(3)
				expect(sumsLines.some((line) => line.endsWith('  attribution.csv'))).toBe(true)
				expect(sumsLines).toHaveLength((streamResult.sovereign?.shards.length ?? 0) + 2)
				expect(totalStreamedBytes).toBeGreaterThan(maxStreamingPeakDeltaBytes)
				expect(heapDeltaSmall).toBeLessThan(maxStreamingPeakDeltaBytes)
				expect(heapDeltaLarge).toBeLessThan(maxStreamingPeakDeltaBytes)
				expect(heapDeltaLarge).toBeLessThan(totalStreamedBytes)
				expect(retainedFloorSecondHalf).toBeLessThan(maxRetainedFloorDeltaBytes)

				const largeRoot = join(scratch.path, 'lake-large')
				const recleaner = createLakeRecleaner({
					batch: 50,
					shards: { limit: 4 * 1024 * 1024, compress: true },
				})
				collectHeapGarbage()
				const recleanHeapStart = process.memoryUsage().heapUsed
				const recleanRes = await recleaner.reclean({
					root: largeRoot,
					source: 'v1-large',
					release: 'v2-large',
					seal,
					compress: true,
				})
				collectHeapGarbage()
				const recleanHeapEnd = process.memoryUsage().heapUsed
				expect(recleanRes.diff.retained).toBe(3600)
				expect(Math.max(0, recleanHeapEnd - recleanHeapStart)).toBeLessThan(
					maxStreamingPeakDeltaBytes,
				)
				expect(Math.max(0, recleanHeapEnd - recleanHeapStart)).toBeLessThan(totalStreamedBytes)

				const exporter = createLakeExporter({
					batch: 50,
				})
				const exportOutPath = join(scratch.path, 'v2-large-export.jsonl')
				collectHeapGarbage()
				const exportHeapStart = process.memoryUsage().heapUsed
				const exportRes = await exporter.export({
					root: largeRoot,
					release: 'v2-large',
					out: exportOutPath,
					seal,
					budget: 50_000,
					seed: 19,
				})
				collectHeapGarbage()
				const exportHeapEnd = process.memoryUsage().heapUsed
				expect(exportRes.rows).toBeGreaterThan(0)
				expect(Math.max(0, exportHeapEnd - exportHeapStart)).toBeLessThan(
					maxStreamingPeakDeltaBytes,
				)
				expect(Math.max(0, exportHeapEnd - exportHeapStart)).toBeLessThan(totalStreamedBytes)

				const localDriveRoot = join(scratch.path, 'drive-remote')
				mkdirSync(localDriveRoot, { recursive: true })
				const localDrive = new LocalDriveClient(localDriveRoot)
				collectHeapGarbage()
				const publishSamples = [process.memoryUsage().heapUsed]
				const publisher = createDrivePublisher({
					client: {
						mkdir: (pathArg) => localDrive.mkdir(pathArg),
						list: (folderId) => localDrive.list(folderId),
						read: (fileId, bytes) => localDrive.read(fileId, bytes),
						digest: (fileId, bytes) => localDrive.digest(fileId, bytes),
						async upload(localPath, folderId, name) {
							publishSamples.push(process.memoryUsage().heapUsed)
							return localDrive.upload(localPath, folderId, name)
						},
					},
				})
				const publishRes = await publisher.publish({
					root: largeRoot,
					release: 'v2-large',
					seal,
				})
				publishSamples.push(process.memoryUsage().heapUsed)
				const publishHeapDelta = Math.max(0, Math.max(...publishSamples) - (publishSamples[0] ?? 0))
				expect(publishRes.matched).toBe(true)
				expect(publishRes.files).toBe(recleanRes.manifest.shards.length + 4)
				expect(publishHeapDelta).toBeLessThan(maxStreamingPeakDeltaBytes)
				expect(publishHeapDelta).toBeLessThan(totalStreamedBytes)
			} finally {
				seal.close()
			}
		} finally {
			scratch.destroy()
		}
	}, 240_000)
})
