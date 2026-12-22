import type { MatrixCase, MatrixSubject } from '@orkestrel/test'
import type {
	FoundryObservation,
	FoundryPolicy,
	FoundryTombstone,
	LakeDocument,
	LakeShardRow,
} from '@src/core'
import type { DriveRemoteEntry, LakeRawInput } from '@src/server'
import { createHash } from 'node:crypto'
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { attempt, settle } from '@orkestrel/contract'
import * as tla from 'tla'
import {
	appendMatrixConflict,
	buildMatrixSubjects,
	dropMatrixRow,
	filterMatrixDistinct,
	renderTLAFindings,
	replaceMatrixOutcome,
	replaceMatrixWhy,
	scanMatrix,
	scanMatrixCases,
	scanMatrixConflicts,
	scanMatrixIds,
	scanMatrixIdle,
	scanMatrixSilent,
	scanMatrixSpoken,
	scanMatrixUnlisted,
} from '@orkestrel/test'
import {
	createScratch,
	listTLASpecs,
	readMatrix,
	readTLASpec,
	scanTLA,
	scanTLACitations,
} from '@orkestrel/test/server'
import {
	FOUNDRY_ADAPTER_LICENCES,
	FOUNDRY_CAUSES,
	FOUNDRY_EVALUATION_LICENCES,
	FOUNDRY_HYGIENE_CONFIG,
	FOUNDRY_HYGIENE_VERSION,
	FOUNDRY_LOOK_LIMIT,
	FOUNDRY_ORIGINS,
	FOUNDRY_SIGNAL_MODES,
	FOUNDRY_SOURCE_FORMATS,
	FOUNDRY_SOVEREIGN_LICENCES,
	FOUNDRY_TIERS,
	FOUNDRY_ZONES,
	FOUNDRY_ZERO_DIGEST,
	Foundry,
	classifyFoundryLicence,
	computeAdmission,
	computeCanonicalDigest,
	isFoundryError,
} from '@src/core'
import {
	createCatalogStore,
	createDrivePublisher,
	createLakeCleaner,
	createLakePipeline,
	createLakeRecleaner,
	createSealGuard,
	createShardStore,
	readReleaseManifestFile,
	resolveZonePaths,
	streamSealScanFile,
} from '@src/server'
import {
	buildFoundryObservationFixture,
	buildFoundryPolicyFixture,
	buildFoundryRecordFixture,
	buildFoundryTombstoneFixture,
} from './setup.js'
import {
	buildLakeCleanPriorFixture,
	buildRawLakeInputFixture,
	createStubDriveClient,
	executeRawSQLite,
	resignReleaseFixtures,
	TLA_CASES,
} from './setupServer.js'

const MATRIX_DIRECTORY = join(import.meta.dirname, 'fixtures', 'matrices')
const TLA_DIRECTORY = join(import.meta.dirname, 'fixtures', 'tla')
const PACKAGE_ROOT = join(import.meta.dirname, '..')
const MATRIX_SCOPES = ['admission', 'licence', 'seal', 'reclean', 'publish'] as const

const SPOKEN_RULES: Readonly<
	Record<(typeof MATRIX_SCOPES)[number], ReadonlyArray<readonly [RegExp, readonly string[]]>>
> = Object.freeze({
	admission: [
		[/tombstone/i, ['tombstone']],
		[/lineage/i, ['lineage']],
		[/licence/i, ['licence']],
		[/origin/i, ['origin']],
		[/policy bars/i, ['policyBars']],
		[/grade bars/i, ['gradeBars']],
	],
	licence: [
		[/US-Gov-PD|identifier|SPDX/i, ['identifier']],
		[/evidence/i, ['evidence']],
		[/statute/i, ['statute']],
		[/attribution/i, ['attribution']],
		[/verified|verification/i, ['verified']],
	],
	seal: [
		[/vault/i, ['vault']],
		[/key/i, ['key']],
		[/window/i, ['windows']],
		[/bloom/i, ['bloom']],
		[/ledger/i, ['ledger']],
		[/forbidden|directory|file|text|target/i, ['target']],
		[/clear|file digest|exact HMAC|shingle HMAC|entity HMAC/i, ['match']],
	],
	reclean: [
		[/target release/i, ['targetExists']],
		[/revoked/i, ['revoked']],
		[/format/i, ['format', 'formatMatch']],
		[/seal/i, ['sealHit']],
		[/duplicate/i, ['duplicate']],
		[/hygiene/i, ['hygiene', 'hygieneMatch', 'hygienePart']],
		[/reuse grant/i, ['reuse']],
		[/catalog/i, ['catalogMatch']],
		[/signals version/i, ['signalsMatch']],
		[/stored fast mode/i, ['storedMode']],
		[/active fast mode|in (?:fast|full) mode/i, ['activeMode']],
		[/absent prior|malformed prior|valid prior/i, ['prior']],
		[/signals part/i, ['signalsPart']],
		[/content digest/i, ['contentMatch']],
		[/chunk text/i, ['textMatch']],
		[/another origin|format, origin/i, ['originMatch']],
		[/structure/i, ['structureMatch']],
	],
	publish: [
		[/release/i, ['release']],
		[/zone/i, ['zone']],
		[/seal/i, ['seal']],
		[/containment/i, ['containment']],
		[/checksum/i, ['checksums']],
		[/parity/i, ['parity']],
		[/provenance/i, ['scan']],
		[/remote/i, ['remote']],
		[/resume/i, ['resume']],
		[/dry/i, ['dry']],
		[/verification|matched remote/i, ['verified']],
	],
})

describe('Foundry decision matrices and live contract parity', () => {
	it('validates structural rules, identifier sequences, and conflict freedom across all five matrices', () => {
		const summaries = MATRIX_SCOPES.map((scope) => {
			const matrix = readMatrix(MATRIX_DIRECTORY, scope)
			return Object.freeze({
				scope,
				rows: matrix.rows.length,
				parse: matrix.findings,
				scan: scanMatrix(matrix),
				ids: scanMatrixIds(
					scope,
					matrix.rows.map((row) => row.id),
				),
				conflicts: scanMatrixConflicts(matrix.rows, 'ruled'),
			})
		})

		expect(summaries.every((entry) => entry.rows > 0)).toBe(true)
		expect(
			summaries.flatMap((entry) => [
				...entry.parse,
				...entry.scan,
				...entry.ids,
				...entry.conflicts,
			]),
		).toEqual([])
	})

	it('proves spoken prose alignment, unlisted constant coverage, and outcome completeness across all matrices', () => {
		const admission = readMatrix(MATRIX_DIRECTORY, 'admission')
		const licence = readMatrix(MATRIX_DIRECTORY, 'licence')
		const seal = readMatrix(MATRIX_DIRECTORY, 'seal')
		const reclean = readMatrix(MATRIX_DIRECTORY, 'reclean')
		const publish = readMatrix(MATRIX_DIRECTORY, 'publish')

		const spokenFindings = [
			...scanMatrixSpoken(admission, SPOKEN_RULES.admission),
			...scanMatrixSpoken(licence, SPOKEN_RULES.licence),
			...scanMatrixSpoken(seal, SPOKEN_RULES.seal),
			...scanMatrixSpoken(reclean, SPOKEN_RULES.reclean),
			...scanMatrixSpoken(publish, SPOKEN_RULES.publish),
		]
		const unlistedFindings = [
			...scanMatrixUnlisted(admission, 'origin', [...FOUNDRY_ORIGINS]),
			...scanMatrixUnlisted(licence, 'identifier', [
				...FOUNDRY_SOVEREIGN_LICENCES,
				...FOUNDRY_ADAPTER_LICENCES,
				...FOUNDRY_EVALUATION_LICENCES,
			]),
			...scanMatrixUnlisted(reclean, 'format', [...FOUNDRY_SOURCE_FORMATS]),
			...scanMatrixUnlisted(publish, 'zone', [...FOUNDRY_ZONES]),
		]

		const admissionOutcomes = new Set(
			admission.rows.flatMap((row) =>
				row.outcomes.filter((entry) => entry.key === 'outcome').map((entry) => String(entry.value)),
			),
		)
		const admissionCauses = new Set(
			admission.rows.flatMap((row) =>
				row.outcomes.filter((entry) => entry.key === 'cause').map((entry) => String(entry.value)),
			),
		)
		const licenceZones = new Set(
			licence.rows.flatMap((row) =>
				row.outcomes.filter((entry) => entry.key === 'zone').map((entry) => String(entry.value)),
			),
		)

		expect(spokenFindings).toEqual([])
		expect(unlistedFindings).toEqual([])
		expect(FOUNDRY_TIERS.every((tier) => admissionOutcomes.has(tier))).toBe(true)
		expect(FOUNDRY_CAUSES.every((cause) => admissionCauses.has(cause))).toBe(true)
		expect([...FOUNDRY_ZONES, 'quarantine'].every((zone) => licenceZones.has(zone))).toBe(true)
	})

	it('catches planted structural, conflict, outcome, and spoken defects across matrix mutators', () => {
		const admission = readMatrix(MATRIX_DIRECTORY, 'admission')
		const licence = readMatrix(MATRIX_DIRECTORY, 'licence')
		const publish = readMatrix(MATRIX_DIRECTORY, 'publish')
		const reclean = readMatrix(MATRIX_DIRECTORY, 'reclean')
		const seal = readMatrix(MATRIX_DIRECTORY, 'seal')

		const admissionSubjects = buildMatrixSubjects({
			tombstone: ['clear', 'revoked'],
			lineage: ['valid', 'missing', 'mismatch'],
			licence: ['sovereign', 'adapter', 'barred'],
			origin: [...FOUNDRY_ORIGINS],
			policyBars: ['met', 'origin_barred', 'unmet'],
			gradeBars: ['met', 'unread', 'unmet'],
		})

		const droppedAdmission = dropMatrixRow(admission, 'admission-9')
		const idleSubjects = admissionSubjects.filter((subject) => subject.origin !== 'symbolic')
		const droppedIdleFindings = scanMatrixIdle(admission, idleSubjects)
		const droppedSilentFindings = scanMatrixSilent(droppedAdmission, admissionSubjects, 'outcome')

		const conflictedLicence = appendMatrixConflict(licence, 'licence-11', 'zone', 'stress')
		const conflictFindings = scanMatrixConflicts(conflictedLicence.rows, 'ruled')

		const wrongPublishOutcome = replaceMatrixOutcome(publish, 'publish-8', 'verdict', 'allow')
		const wrongOutcomeFindings = scanMatrixCases(wrongPublishOutcome, [
			{
				label: 'dry-run-control',
				subject: {
					release: 'valid',
					zone: 'sovereign',
					seal: 'intact',
					containment: 'intact',
					checksums: 'valid',
					parity: 'matched',
					scan: 'clean',
					remote: 'absent',
					dry: true,
					verified: 'matched',
				},
				observed: { verdict: 'dry', gate: 'dry' },
			},
		])

		const ungroundedSeal = replaceMatrixWhy(seal, 'seal-1', 'An ungrounded target key fails.')
		const spokenFindings = scanMatrixSpoken(ungroundedSeal, SPOKEN_RULES.seal)
		const conflictedReclean = appendMatrixConflict(reclean, 'reclean-1', 'bucket', 'retained')
		const recleanConflictFindings = scanMatrixConflicts(conflictedReclean.rows, 'ruled')

		expect(droppedIdleFindings.length).toBeGreaterThan(0)
		expect(droppedSilentFindings.length).toBeGreaterThan(0)
		expect(conflictFindings.length).toBeGreaterThan(0)
		expect(recleanConflictFindings.length).toBeGreaterThan(0)
		expect(wrongOutcomeFindings.length).toBeGreaterThan(0)
		expect(spokenFindings.length).toBeGreaterThan(0)
	})

	it('verifies admission matrix against live computeAdmission and Foundry workflows', async () => {
		const admission = readMatrix(MATRIX_DIRECTORY, 'admission')
		const subjects = buildMatrixSubjects({
			tombstone: ['clear', 'revoked'],
			lineage: ['valid', 'missing', 'mismatch'],
			licence: ['sovereign', 'adapter', 'barred'],
			origin: [...FOUNDRY_ORIGINS],
			policyBars: ['met', 'origin_barred', 'unmet'],
			gradeBars: ['met', 'unread', 'unmet'],
		})

		expect(scanMatrixIdle(admission, subjects)).toEqual([])
		expect(scanMatrixSilent(admission, subjects, 'outcome')).toEqual([])

		const symClean = await buildFoundryRecordFixture(
			'Symbolic derivation verified cleanly with transparent mathematical reasoning.',
			{ origin: 'symbolic', licence: 'MIT', attribution: 'Orkestrel Symbolic Lab' },
		)
		const symAdapter = await buildFoundryRecordFixture(
			'Symbolic copyleft derivation tested under adapter policy scope cleanly.',
			{ origin: 'symbolic', licence: 'GPL-3.0-only', attribution: 'Orkestrel Copyleft' },
		)
		const symBarred = await buildFoundryRecordFixture(
			'Symbolic evaluation-only text rejected under sovereign and adapter scopes.',
			{ origin: 'symbolic', licence: 'CC-BY-NC-4.0', attribution: 'Orkestrel NC' },
		)
		const humClean = await buildFoundryRecordFixture(
			'Human curated technical explanation authored under MIT terms.',
			{ origin: 'human', licence: 'MIT', attribution: 'Orkestrel Authors' },
		)
		const humAdapter = await buildFoundryRecordFixture(
			'Human curated adapter note authored under GPL terms cleanly.',
			{ origin: 'human', licence: 'GPL-3.0-only', attribution: 'Orkestrel Copyleft' },
		)
		const humBarred = await buildFoundryRecordFixture(
			'Human evaluation-only text rejected under sovereign and adapter scopes.',
			{ origin: 'human', licence: 'CC-BY-NC-4.0', attribution: 'Orkestrel NC' },
		)
		const modClean = await buildFoundryRecordFixture(
			'Model distillation grounded directly on verified symbolic parent.',
			{
				origin: 'model',
				licence: 'MIT',
				attribution: 'Orkestrel Synthetic Lab',
				parent: symClean.id,
			},
		)
		const modAdapter = await buildFoundryRecordFixture(
			'Model adapter distillation grounded cleanly on verified symbolic parent.',
			{
				origin: 'model',
				licence: 'GPL-3.0-only',
				attribution: 'Orkestrel Copyleft',
				parent: symAdapter.id,
			},
		)
		const modBarred = await buildFoundryRecordFixture(
			'Model evaluation distillation blocked by non-commercial ancestor.',
			{
				origin: 'model',
				licence: 'CC-BY-NC-4.0',
				attribution: 'Orkestrel NC',
				parent: symClean.id,
			},
		)
		const modAuditedParent = await buildFoundryRecordFixture(
			'Model child attempting distillation from non-verified audited parent.',
			{
				origin: 'model',
				licence: 'MIT',
				attribution: 'Orkestrel Synthetic Lab',
				parent: humClean.id,
			},
		)
		const missingParentDigest = 'f'.repeat(64)
		const symMissingParent = await buildFoundryRecordFixture(
			'Symbolic child referencing an absent ancestor digest.',
			{
				origin: 'symbolic',
				licence: 'MIT',
				attribution: 'Orkestrel Symbolic Lab',
				parent: missingParentDigest,
			},
		)
		const humMissingParent = await buildFoundryRecordFixture(
			'Human child referencing an absent ancestor digest.',
			{
				origin: 'human',
				licence: 'MIT',
				attribution: 'Orkestrel Authors',
				parent: missingParentDigest,
			},
		)
		const modMissingParent = await buildFoundryRecordFixture(
			'Model child referencing an absent ancestor digest.',
			{
				origin: 'model',
				licence: 'MIT',
				attribution: 'Orkestrel Synthetic Lab',
				parent: missingParentDigest,
			},
		)
		const symCyclicBase = await buildFoundryRecordFixture(
			'Symbolic self-referential cyclic lineage record.',
			{
				origin: 'symbolic',
				licence: 'MIT',
				attribution: 'Orkestrel Symbolic Lab',
			},
		)
		const symCyclicLineage = Object.freeze({
			...symCyclicBase,
			parent: symCyclicBase.id,
		})
		const humCyclicBase = await buildFoundryRecordFixture(
			'Human self-referential cyclic lineage record.',
			{
				origin: 'human',
				licence: 'MIT',
				attribution: 'Orkestrel Authors',
			},
		)
		const humCyclicLineage = Object.freeze({
			...humCyclicBase,
			parent: humCyclicBase.id,
		})
		const symMissingAdapter = await buildFoundryRecordFixture(
			'Symbolic adapter child missing parent.',
			{
				origin: 'symbolic',
				licence: 'GPL-3.0-only',
				attribution: 'Orkestrel Copyleft',
				parent: missingParentDigest,
			},
		)
		const symMissingBarred = await buildFoundryRecordFixture(
			'Symbolic barred child missing parent.',
			{
				origin: 'symbolic',
				licence: 'CC-BY-NC-4.0',
				attribution: 'Orkestrel NC',
				parent: missingParentDigest,
			},
		)
		const humMissingAdapter = await buildFoundryRecordFixture(
			'Human adapter child missing parent.',
			{
				origin: 'human',
				licence: 'GPL-3.0-only',
				attribution: 'Orkestrel Copyleft',
				parent: missingParentDigest,
			},
		)
		const humMissingBarred = await buildFoundryRecordFixture('Human barred child missing parent.', {
			origin: 'human',
			licence: 'CC-BY-NC-4.0',
			attribution: 'Orkestrel NC',
			parent: missingParentDigest,
		})
		const modMissingAdapter = await buildFoundryRecordFixture(
			'Model adapter child missing parent.',
			{
				origin: 'model',
				licence: 'GPL-3.0-only',
				attribution: 'Orkestrel Copyleft',
				parent: missingParentDigest,
			},
		)
		const modMissingBarred = await buildFoundryRecordFixture('Model barred child missing parent.', {
			origin: 'model',
			licence: 'CC-BY-NC-4.0',
			attribution: 'Orkestrel NC',
			parent: missingParentDigest,
		})
		const symCyclicAdapterBase = await buildFoundryRecordFixture('Symbolic adapter cyclic.', {
			origin: 'symbolic',
			licence: 'GPL-3.0-only',
			attribution: 'Orkestrel Copyleft',
		})
		const symCyclicAdapter = Object.freeze({
			...symCyclicAdapterBase,
			parent: symCyclicAdapterBase.id,
		})
		const symCyclicBarredBase = await buildFoundryRecordFixture('Symbolic barred cyclic.', {
			origin: 'symbolic',
			licence: 'CC-BY-NC-4.0',
			attribution: 'Orkestrel NC',
		})
		const symCyclicBarred = Object.freeze({
			...symCyclicBarredBase,
			parent: symCyclicBarredBase.id,
		})
		const humCyclicAdapterBase = await buildFoundryRecordFixture('Human adapter cyclic.', {
			origin: 'human',
			licence: 'GPL-3.0-only',
			attribution: 'Orkestrel Copyleft',
		})
		const humCyclicAdapter = Object.freeze({
			...humCyclicAdapterBase,
			parent: humCyclicAdapterBase.id,
		})
		const humCyclicBarredBase = await buildFoundryRecordFixture('Human barred cyclic.', {
			origin: 'human',
			licence: 'CC-BY-NC-4.0',
			attribution: 'Orkestrel NC',
		})
		const humCyclicBarred = Object.freeze({
			...humCyclicBarredBase,
			parent: humCyclicBarredBase.id,
		})
		const modAuditedAdapter = await buildFoundryRecordFixture(
			'Model adapter child with audited parent.',
			{
				origin: 'model',
				licence: 'GPL-3.0-only',
				attribution: 'Orkestrel Copyleft',
				parent: humAdapter.id,
			},
		)
		const modAuditedBarred = await buildFoundryRecordFixture(
			'Model barred child with audited parent.',
			{
				origin: 'model',
				licence: 'CC-BY-NC-4.0',
				attribution: 'Orkestrel NC',
				parent: humBarred.id,
			},
		)

		const recordsByCombo: Readonly<Record<string, typeof symClean>> = {
			'symbolic:valid:sovereign': symClean,
			'symbolic:valid:adapter': symAdapter,
			'symbolic:valid:barred': symBarred,
			'human:valid:sovereign': humClean,
			'human:valid:adapter': humAdapter,
			'human:valid:barred': humBarred,
			'model:valid:sovereign': modClean,
			'model:valid:adapter': modAdapter,
			'model:valid:barred': modBarred,
			'symbolic:missing:sovereign': symMissingParent,
			'symbolic:missing:adapter': symMissingAdapter,
			'symbolic:missing:barred': symMissingBarred,
			'human:missing:sovereign': humMissingParent,
			'human:missing:adapter': humMissingAdapter,
			'human:missing:barred': humMissingBarred,
			'model:missing:sovereign': modMissingParent,
			'model:missing:adapter': modMissingAdapter,
			'model:missing:barred': modMissingBarred,
			'symbolic:mismatch:sovereign': symCyclicLineage,
			'symbolic:mismatch:adapter': symCyclicAdapter,
			'symbolic:mismatch:barred': symCyclicBarred,
			'human:mismatch:sovereign': humCyclicLineage,
			'human:mismatch:adapter': humCyclicAdapter,
			'human:mismatch:barred': humCyclicBarred,
			'model:mismatch:sovereign': modAuditedParent,
			'model:mismatch:adapter': modAuditedAdapter,
			'model:mismatch:barred': modAuditedBarred,
		}

		const hygieneBar = Object.freeze({
			scorer: 'hygiene',
			version: FOUNDRY_HYGIENE_VERSION,
			config: FOUNDRY_HYGIENE_CONFIG,
			metric: 'hygiene.total',
			ceiling: 0,
		})

		const cases: readonly MatrixCase[] = subjects.map((subject, index) => {
			const origin = String(subject.origin)
			const lineage = String(subject.lineage)
			const licence = String(subject.licence)
			const policyBars = String(subject.policyBars)
			const gradeBars = String(subject.gradeBars)
			const record = recordsByCombo[`${origin}:${lineage}:${licence}`] ?? symClean
			const basePolicy = buildFoundryPolicyFixture()
			const policy: FoundryPolicy = {
				...basePolicy,
				scope: licence === 'adapter' ? 'adapter' : 'sovereign',
				bars: policyBars === 'unmet' ? [hygieneBar] : [],
				grades: (policyBars === 'origin_barred'
					? FOUNDRY_ORIGINS.filter((entry) => entry !== origin)
					: FOUNDRY_ORIGINS
				).map((entry) =>
					Object.freeze({
						tier: entry === 'symbolic' ? 'verified' : entry === 'human' ? 'audited' : 'synthetic',
						origins: [entry],
						bars: gradeBars === 'met' ? [] : [hygieneBar],
						share: [0, 1] as const,
					}),
				),
			}
			const ancestors = [symClean, symAdapter, humClean, humAdapter, humBarred]
			const tombstones: readonly FoundryTombstone[] =
				subject.tombstone === 'revoked' ? [buildFoundryTombstoneFixture(record.id)] : []
			const parentObservations: readonly FoundryObservation[] = [
				buildFoundryObservationFixture(symClean.id, { metrics: { 'hygiene.total': 0 } }),
				buildFoundryObservationFixture(symAdapter.id, { metrics: { 'hygiene.total': 0 } }),
				buildFoundryObservationFixture(humClean.id, { metrics: { 'hygiene.total': 0 } }),
				buildFoundryObservationFixture(humAdapter.id, { metrics: { 'hygiene.total': 0 } }),
				buildFoundryObservationFixture(humBarred.id, { metrics: { 'hygiene.total': 0 } }),
			]
			const recordObservations: readonly FoundryObservation[] =
				policyBars === 'unmet' || gradeBars === 'unmet'
					? [buildFoundryObservationFixture(record.id, { metrics: { 'hygiene.total': 1 } })]
					: gradeBars === 'unread'
						? []
						: [buildFoundryObservationFixture(record.id, { metrics: { 'hygiene.total': 0 } })]
			const decision = computeAdmission(record, policy, {
				ancestors,
				observations: [
					...parentObservations.filter((obs) => obs.record !== record.id),
					...recordObservations,
				],
				tombstones,
			})
			const primaryCause = decision.reasons[0]?.cause ?? 'clear'
			return {
				label: `admission-${String(index)}`,
				subject,
				observed: {
					outcome: decision.tier ?? 'refused',
					cause: decision.tier === undefined ? primaryCause : 'clear',
				},
			}
		})

		const foundryPolicy: FoundryPolicy = {
			...buildFoundryPolicyFixture(),
			bars: [],
			grades: [
				{ tier: 'verified', origins: ['symbolic'], bars: [], share: [0, 1] },
				{ tier: 'audited', origins: ['human'], bars: [], share: [0, 1] },
				{ tier: 'synthetic', origins: ['model'], bars: [], share: [0, 1] },
			],
		}
		const liveFoundry = new Foundry({ policy: foundryPolicy, date: '2026-12-16' })
		await liveFoundry.add(symClean)
		await liveFoundry.add(humClean)
		const liveSymAdmission = await liveFoundry.admit(symClean.id)
		const liveHumAdmission = await liveFoundry.admit(humClean.id)

		expect(scanMatrixCases(admission, filterMatrixDistinct(cases))).toEqual([])
		expect([liveSymAdmission.tier, liveHumAdmission.tier]).toEqual(['verified', 'audited'])
	})

	it('verifies licence matrix exhaustively against live classifyFoundryLicence across all SPDX identifiers', () => {
		const licence = readMatrix(MATRIX_DIRECTORY, 'licence')
		const identifiers = [
			...FOUNDRY_SOVEREIGN_LICENCES,
			...FOUNDRY_ADAPTER_LICENCES,
			...FOUNDRY_EVALUATION_LICENCES,
			'US-Gov-PD',
			'unknown',
		]
		const subjects: readonly MatrixSubject[] = buildMatrixSubjects({
			identifier: identifiers,
			evidence: ['present', 'missing'],
			statute: ['present', 'missing'],
			attribution: ['present', 'missing'],
			verified: ['verified', 'unverified', 'omitted'],
		})

		expect(scanMatrixIdle(licence, subjects)).toEqual([])
		expect(scanMatrixSilent(licence, subjects, 'zone')).toEqual([])

		const cases: readonly MatrixCase[] = subjects.map((subject, index) => {
			const identifier = String(subject.identifier)
			const evidence =
				subject.evidence === 'missing'
					? '   '
					: subject.statute === 'present'
						? '17 U.S.C. § 105 federal statutory public domain notice'
						: 'SPDX repository header'
			const verifiedOption =
				subject.verified === 'omitted' ? {} : { verified: subject.verified === 'verified' }
			const classified = classifyFoundryLicence({
				identifier,
				evidence,
				...(subject.attribution === 'present'
					? { attribution: 'Orkestrel Corpus Contributors' }
					: {}),
				...verifiedOption,
			})
			return {
				label: `licence-${String(index)}`,
				subject,
				observed: {
					zone: classified.zone,
					eligible: classified.eligible ? 'yes' : 'no',
					reason: classified.reason ?? 'clean',
				},
			}
		})

		const omittedSovereign = classifyFoundryLicence({
			identifier: 'MIT',
			evidence: 'LICENSE',
			attribution: 'Orkestrel Corpus Contributors',
		})
		const omittedAdapter = classifyFoundryLicence({
			identifier: 'GPL-3.0-only',
			evidence: 'COPYING',
			attribution: 'Orkestrel Corpus Contributors',
		})
		const omittedStress = classifyFoundryLicence({
			identifier: 'CC-BY-NC-4.0',
			evidence: 'LICENSE-NC',
		})

		expect(scanMatrixCases(licence, filterMatrixDistinct(cases))).toEqual([])
		expect(omittedSovereign).toEqual({
			zone: 'quarantine',
			eligible: false,
			reason: 'licence_unverified_wrapper',
		})
		expect(omittedAdapter).toEqual({
			zone: 'quarantine',
			eligible: false,
			reason: 'licence_unverified_wrapper',
		})
		expect(omittedStress).toEqual({
			zone: 'quarantine',
			eligible: false,
			reason: 'licence_unverified_wrapper',
		})
	})

	it('verifies seal matrix against live SealGuard directory, key, window, bloom, ledger, and scan paths', async () => {
		const sealMatrix = readMatrix(MATRIX_DIRECTORY, 'seal')
		const subjects = buildMatrixSubjects({
			vault: ['intact', 'empty'],
			key: ['valid', 'mismatch'],
			windows: ['complete', 'incomplete'],
			bloom: ['intact', 'corrupt'],
			ledger: ['valid', 'missing', 'exceeds_look'],
			target: ['dir', 'file', 'text', 'forbidden_path'],
			match: ['clear', 'file_digest', 'exact_hmac', 'shingle_hmac', 'entity_hmac'],
		}).filter(
			(subject) =>
				!(subject.target !== 'file' && subject.match === 'file_digest') &&
				!(subject.target === 'dir' && subject.match !== 'clear'),
		)

		expect(scanMatrixIdle(sealMatrix, subjects)).toEqual([])
		expect(scanMatrixSilent(sealMatrix, subjects, 'verdict')).toEqual([])

		const scratch = createScratch({ prefix: 'foundry-tree-seal-' })
		try {
			const exactPhrase =
				'Alpha benchmark riddle zebra equinox delta charlie foxtrot hotel india juliet kilo lima mike.'
			const keyPath = join(scratch.path, 'seal.key')
			const wrongKeyPath = join(scratch.path, 'wrong.key')
			const dbPath = join(scratch.path, 'seal.sqlite')
			const emptyDbPath = join(scratch.path, 'empty.sqlite')
			const windowsDbPath = join(scratch.path, 'windows.sqlite')
			const bloomDbPath = join(scratch.path, 'bloom.sqlite')
			const sealedFile = join(scratch.path, 'sealed', 'corpus.txt')
			const ledgerPath = join(scratch.path, 'looks.json')
			const exceedsLedgerPath = join(scratch.path, 'looks-exceeded.json')
			const missingLedgerPath = join(scratch.path, 'missing-looks.json')
			const cleanDir = join(scratch.path, 'clean-dir')
			const cleanFile = join(cleanDir, 'clean.txt')
			const exactBytesFile = join(scratch.path, 'clean-copy-exact-bytes.txt')

			writeFileSync(keyPath, '01'.repeat(32), 'utf8')
			writeFileSync(wrongKeyPath, '02'.repeat(32), 'utf8')
			mkdirSync(join(scratch.path, 'sealed'), { recursive: true })
			mkdirSync(cleanDir, { recursive: true })
			writeFileSync(sealedFile, exactPhrase, 'utf8')
			writeFileSync(exactBytesFile, exactPhrase, 'utf8')
			writeFileSync(
				cleanFile,
				'Completely independent technical explanation about deterministic finite automata.',
				'utf8',
			)
			writeFileSync(ledgerPath, '[]', 'utf8')
			writeFileSync(
				exceedsLedgerPath,
				JSON.stringify(
					Array.from({ length: FOUNDRY_LOOK_LIMIT + 1 }, (_item, index) => ({
						suite: `s-${String(index)}`,
						looks: 1,
					})),
				),
				'utf8',
			)

			const validGuard = createSealGuard({ database: dbPath, key: keyPath })
			try {
				validGuard.build({
					sealed: [sealedFile],
					ledgers: [ledgerPath],
					tickers: ['ORKX_CONFIDENTIAL'],
				})
				validGuard.close()

				cpSync(dbPath, windowsDbPath)
				cpSync(dbPath, bloomDbPath)

				executeRawSQLite(
					windowsDbPath,
					"UPDATE seal_snapshot SET windows_json = '[8]' WHERE id = 1",
				)
				executeRawSQLite(bloomDbPath, "UPDATE seal_snapshot SET bloom = X'01020304' WHERE id = 1")

				const emptyGuard = createSealGuard({ database: emptyDbPath, key: keyPath })
				const emptyAttempt = attempt(() => emptyGuard.scan('benign candidate text'))
				emptyGuard.close()

				const keyAttempt = attempt(() => {
					const mismatchGuard = createSealGuard({ database: dbPath, key: wrongKeyPath })
					try {
						mismatchGuard.scan('benign candidate text')
					} finally {
						mismatchGuard.close()
					}
				})

				const windowsAttempt = attempt(() => {
					const incompleteGuard = createSealGuard({ database: windowsDbPath, key: keyPath })
					try {
						incompleteGuard.scan('benign candidate text')
					} finally {
						incompleteGuard.close()
					}
				})

				const bloomAttempt = attempt(() => {
					const corruptGuard = createSealGuard({ database: bloomDbPath, key: keyPath })
					try {
						corruptGuard.scan('benign candidate text')
					} finally {
						corruptGuard.close()
					}
				})

				const missingLedgerAttempt = attempt(() => validGuard.ledgers([missingLedgerPath]))
				const exceedsLedgerAttempt = attempt(() => validGuard.ledgers([exceedsLedgerPath]))
				const forbiddenAttempt = attempt(() =>
					validGuard.guard(join(scratch.path, 'adapter-lake', 'shard.jsonl')),
				)
				const fileDigestAttempt = attempt(() => validGuard.guard(exactBytesFile))
				const exactTextInput = `   ${exactPhrase}   `
				const shingleTextInput =
					'Prefix framing alpha benchmark riddle zebra equinox delta charlie foxtrot hotel india juliet kilo lima mike suffix framing.'
				const entityTextInput = 'Unrelated text referencing ORKX_CONFIDENTIAL inside clean prose.'
				const exactHitFile = join(scratch.path, 'exact-hit.txt')
				const shingleHitFile = join(scratch.path, 'shingle-hit.txt')
				const entityHitFile = join(scratch.path, 'entity-hit.txt')
				writeFileSync(exactHitFile, exactTextInput, 'utf8')
				writeFileSync(shingleHitFile, shingleTextInput, 'utf8')
				writeFileSync(entityHitFile, entityTextInput, 'utf8')

				const exactScan = validGuard.scan(exactTextInput)
				const exactFileAttempt = await attempt(() => streamSealScanFile(exactHitFile, validGuard))
				const shingleScan = validGuard.scan(shingleTextInput)
				const shingleFileAttempt = await attempt(() =>
					streamSealScanFile(shingleHitFile, validGuard),
				)
				const entityScan = validGuard.scan(entityTextInput)
				const entityFileAttempt = await attempt(() => streamSealScanFile(entityHitFile, validGuard))
				const dirAttempt = attempt(() => validGuard.guard(cleanDir))
				const fileAttempt = attempt(() => validGuard.guard(cleanFile))
				const textScan = validGuard.scan(
					'Independent prose regarding lattice reductions without confidential identifiers.',
				)

				const cases: readonly MatrixCase[] = [
					{
						label: 'seal-1',
						subject: {
							vault: 'empty',
							key: 'valid',
							windows: 'complete',
							bloom: 'intact',
							ledger: 'valid',
							target: 'text',
							match: 'clear',
						},
						observed: {
							verdict: emptyAttempt.success ? 'clean' : 'refuse',
							reason: emptyAttempt.success
								? 'clean'
								: isFoundryError(emptyAttempt.error)
									? typeof emptyAttempt.error.context?.['reason'] === 'string'
										? emptyAttempt.error.context['reason']
										: emptyAttempt.error.code.toLowerCase()
									: 'unexpected',
						},
					},
					{
						label: 'seal-2',
						subject: {
							vault: 'intact',
							key: 'mismatch',
							windows: 'complete',
							bloom: 'intact',
							ledger: 'valid',
							target: 'text',
							match: 'clear',
						},
						observed: {
							verdict: keyAttempt.success ? 'clean' : 'refuse',
							reason: keyAttempt.success
								? 'clean'
								: isFoundryError(keyAttempt.error)
									? typeof keyAttempt.error.context?.['reason'] === 'string'
										? keyAttempt.error.context['reason']
										: keyAttempt.error.code.toLowerCase()
									: 'unexpected',
						},
					},
					{
						label: 'seal-3',
						subject: {
							vault: 'intact',
							key: 'valid',
							windows: 'incomplete',
							bloom: 'intact',
							ledger: 'valid',
							target: 'text',
							match: 'clear',
						},
						observed: {
							verdict: windowsAttempt.success ? 'clean' : 'refuse',
							reason: windowsAttempt.success
								? 'clean'
								: isFoundryError(windowsAttempt.error)
									? typeof windowsAttempt.error.context?.['reason'] === 'string'
										? windowsAttempt.error.context['reason']
										: windowsAttempt.error.code.toLowerCase()
									: 'unexpected',
						},
					},
					{
						label: 'seal-4',
						subject: {
							vault: 'intact',
							key: 'valid',
							windows: 'complete',
							bloom: 'corrupt',
							ledger: 'valid',
							target: 'text',
							match: 'clear',
						},
						observed: {
							verdict: bloomAttempt.success ? 'clean' : 'refuse',
							reason: bloomAttempt.success
								? 'clean'
								: isFoundryError(bloomAttempt.error)
									? typeof bloomAttempt.error.context?.['reason'] === 'string'
										? bloomAttempt.error.context['reason']
										: bloomAttempt.error.code.toLowerCase()
									: 'unexpected',
						},
					},
					{
						label: 'seal-5',
						subject: {
							vault: 'intact',
							key: 'valid',
							windows: 'complete',
							bloom: 'intact',
							ledger: 'missing',
							target: 'text',
							match: 'clear',
						},
						observed: {
							verdict: missingLedgerAttempt.success ? 'clean' : 'refuse',
							reason: missingLedgerAttempt.success
								? 'clean'
								: isFoundryError(missingLedgerAttempt.error)
									? typeof missingLedgerAttempt.error.context?.['reason'] === 'string'
										? missingLedgerAttempt.error.context['reason']
										: missingLedgerAttempt.error.code.toLowerCase()
									: 'unexpected',
						},
					},
					{
						label: 'seal-6',
						subject: {
							vault: 'intact',
							key: 'valid',
							windows: 'complete',
							bloom: 'intact',
							ledger: 'exceeds_look',
							target: 'text',
							match: 'clear',
						},
						observed: {
							verdict: exceedsLedgerAttempt.success ? 'clean' : 'refuse',
							reason: exceedsLedgerAttempt.success
								? 'clean'
								: isFoundryError(exceedsLedgerAttempt.error)
									? typeof exceedsLedgerAttempt.error.context?.['reason'] === 'string'
										? exceedsLedgerAttempt.error.context['reason']
										: exceedsLedgerAttempt.error.code.toLowerCase()
									: 'unexpected',
						},
					},
					{
						label: 'seal-7',
						subject: {
							vault: 'intact',
							key: 'valid',
							windows: 'complete',
							bloom: 'intact',
							ledger: 'valid',
							target: 'forbidden_path',
							match: 'clear',
						},
						observed: {
							verdict: forbiddenAttempt.success ? 'clean' : 'refuse',
							reason: forbiddenAttempt.success
								? 'clean'
								: isFoundryError(forbiddenAttempt.error)
									? typeof forbiddenAttempt.error.context?.['reason'] === 'string'
										? forbiddenAttempt.error.context['reason']
										: forbiddenAttempt.error.code.toLowerCase()
									: 'unexpected',
						},
					},
					{
						label: 'seal-8',
						subject: {
							vault: 'intact',
							key: 'valid',
							windows: 'complete',
							bloom: 'intact',
							ledger: 'valid',
							target: 'file',
							match: 'file_digest',
						},
						observed: {
							verdict: fileDigestAttempt.success ? 'clean' : 'refuse',
							reason: fileDigestAttempt.success
								? 'clean'
								: isFoundryError(fileDigestAttempt.error)
									? typeof fileDigestAttempt.error.context?.['reason'] === 'string'
										? fileDigestAttempt.error.context['reason']
										: fileDigestAttempt.error.code.toLowerCase()
									: 'unexpected',
						},
					},
					{
						label: 'seal-9-text',
						subject: {
							vault: 'intact',
							key: 'valid',
							windows: 'complete',
							bloom: 'intact',
							ledger: 'valid',
							target: 'text',
							match: 'exact_hmac',
						},
						observed: {
							verdict: exactScan.clean ? 'clean' : 'refuse',
							reason: exactScan.match ?? 'clean',
						},
					},
					{
						label: 'seal-9-file',
						subject: {
							vault: 'intact',
							key: 'valid',
							windows: 'complete',
							bloom: 'intact',
							ledger: 'valid',
							target: 'file',
							match: 'exact_hmac',
						},
						observed: {
							verdict: exactFileAttempt.success ? 'clean' : 'refuse',
							reason: exactFileAttempt.success
								? 'clean'
								: isFoundryError(exactFileAttempt.error)
									? typeof exactFileAttempt.error.context?.['match'] === 'string'
										? exactFileAttempt.error.context['match']
										: typeof exactFileAttempt.error.context?.['reason'] === 'string'
											? exactFileAttempt.error.context['reason']
											: exactFileAttempt.error.code.toLowerCase()
									: 'unexpected',
						},
					},
					{
						label: 'seal-10-text',
						subject: {
							vault: 'intact',
							key: 'valid',
							windows: 'complete',
							bloom: 'intact',
							ledger: 'valid',
							target: 'text',
							match: 'shingle_hmac',
						},
						observed: {
							verdict: shingleScan.clean ? 'clean' : 'refuse',
							reason: shingleScan.match ?? 'clean',
						},
					},
					{
						label: 'seal-10-file',
						subject: {
							vault: 'intact',
							key: 'valid',
							windows: 'complete',
							bloom: 'intact',
							ledger: 'valid',
							target: 'file',
							match: 'shingle_hmac',
						},
						observed: {
							verdict: shingleFileAttempt.success ? 'clean' : 'refuse',
							reason: shingleFileAttempt.success
								? 'clean'
								: isFoundryError(shingleFileAttempt.error)
									? typeof shingleFileAttempt.error.context?.['match'] === 'string'
										? shingleFileAttempt.error.context['match']
										: typeof shingleFileAttempt.error.context?.['reason'] === 'string'
											? shingleFileAttempt.error.context['reason']
											: shingleFileAttempt.error.code.toLowerCase()
									: 'unexpected',
						},
					},
					{
						label: 'seal-11-text',
						subject: {
							vault: 'intact',
							key: 'valid',
							windows: 'complete',
							bloom: 'intact',
							ledger: 'valid',
							target: 'text',
							match: 'entity_hmac',
						},
						observed: {
							verdict: entityScan.clean ? 'clean' : 'refuse',
							reason: entityScan.match ?? 'clean',
						},
					},
					{
						label: 'seal-11-file',
						subject: {
							vault: 'intact',
							key: 'valid',
							windows: 'complete',
							bloom: 'intact',
							ledger: 'valid',
							target: 'file',
							match: 'entity_hmac',
						},
						observed: {
							verdict: entityFileAttempt.success ? 'clean' : 'refuse',
							reason: entityFileAttempt.success
								? 'clean'
								: isFoundryError(entityFileAttempt.error)
									? typeof entityFileAttempt.error.context?.['match'] === 'string'
										? entityFileAttempt.error.context['match']
										: typeof entityFileAttempt.error.context?.['reason'] === 'string'
											? entityFileAttempt.error.context['reason']
											: entityFileAttempt.error.code.toLowerCase()
									: 'unexpected',
						},
					},
					{
						label: 'seal-12-dir',
						subject: {
							vault: 'intact',
							key: 'valid',
							windows: 'complete',
							bloom: 'intact',
							ledger: 'valid',
							target: 'dir',
							match: 'clear',
						},
						observed: {
							verdict: dirAttempt.success ? 'clean' : 'refuse',
							reason: dirAttempt.success
								? 'clean'
								: isFoundryError(dirAttempt.error)
									? typeof dirAttempt.error.context?.['reason'] === 'string'
										? dirAttempt.error.context['reason']
										: dirAttempt.error.code.toLowerCase()
									: 'unexpected',
						},
					},
					{
						label: 'seal-12-file',
						subject: {
							vault: 'intact',
							key: 'valid',
							windows: 'complete',
							bloom: 'intact',
							ledger: 'valid',
							target: 'file',
							match: 'clear',
						},
						observed: {
							verdict: fileAttempt.success ? 'clean' : 'refuse',
							reason: fileAttempt.success
								? 'clean'
								: isFoundryError(fileAttempt.error)
									? typeof fileAttempt.error.context?.['reason'] === 'string'
										? fileAttempt.error.context['reason']
										: fileAttempt.error.code.toLowerCase()
									: 'unexpected',
						},
					},
					{
						label: 'seal-12-text',
						subject: {
							vault: 'intact',
							key: 'valid',
							windows: 'complete',
							bloom: 'intact',
							ledger: 'valid',
							target: 'text',
							match: 'clear',
						},
						observed: {
							verdict: textScan.clean ? 'clean' : 'refuse',
							reason: textScan.match ?? (textScan.clean ? 'clean' : 'unexpected'),
						},
					},
				]

				expect(scanMatrixCases(sealMatrix, cases)).toEqual([])
				expect(dirAttempt.success).toBe(true)
			} finally {
				validGuard.close()
			}
		} finally {
			scratch.destroy()
		}
	})

	it('verifies reclean matrix against live LakeRecleaner across all 11 source formats and diff buckets', async () => {
		const matrix = readMatrix(MATRIX_DIRECTORY, 'reclean')
		const recleanMatrix = {
			...matrix,
			rows: matrix.rows.filter((row) => row.section === 'Reclean rules'),
		}
		expect(recleanMatrix.rows).toHaveLength(8)
		const subjects = buildMatrixSubjects({
			targetExists: [true, false],
			revoked: [true, false],
			format: [...FOUNDRY_SOURCE_FORMATS],
			sealHit: [true, false],
			duplicate: [true, false],
			hygiene: ['unchanged', 'scrubbed', 'absent_prior', 'quarantined'],
		})

		expect(scanMatrixIdle(recleanMatrix, subjects)).toEqual([])
		expect(scanMatrixSilent(recleanMatrix, subjects, 'bucket')).toEqual([])

		const scratch = createScratch({ prefix: 'foundry-tree-reclean-' })
		try {
			const root = join(scratch.path, 'lake')
			const keyPath = join(scratch.path, 'seal.key')
			const dbV1Path = join(scratch.path, 'seal-v1.sqlite')
			const dbV2Path = join(scratch.path, 'seal-v2.sqlite')
			const sealedV1Path = join(scratch.path, 'sealed-v1.txt')
			const sealedV2Path = join(scratch.path, 'sealed-v2.txt')
			const ledgerPath = join(scratch.path, 'looks.json')

			writeFileSync(keyPath, '03'.repeat(32), 'utf8')
			const sealedFirst =
				'Closed evaluation sentence gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi.'
			const sealedOnRecleanSentence =
				'Secondary sealed paragraph turned confidential between v1 and v2 reclean across thirteen words here.'
			writeFileSync(sealedV1Path, sealedFirst, 'utf8')
			writeFileSync(sealedV2Path, `${sealedFirst}\n${sealedOnRecleanSentence}`, 'utf8')
			writeFileSync(ledgerPath, '[]', 'utf8')

			const sealV1 = createSealGuard({ database: dbV1Path, key: keyPath })
			const sealV2 = createSealGuard({ database: dbV2Path, key: keyPath })
			try {
				sealV1.build({ sealed: [sealedV1Path], ledgers: [ledgerPath] })
				sealV2.build({ sealed: [sealedV2Path], ledgers: [ledgerPath] })

				const pipeline = createLakePipeline()
				const recleaner = createLakeRecleaner()

				const formatInputs: readonly LakeRawInput[] = FOUNDRY_SOURCE_FORMATS.map(
					(format, index): LakeRawInput =>
						Object.freeze<LakeRawInput>({
							key: `fmt-${format}-${String(index)}`,
							source: { name: `source-${format}`, locator: `local://${format}` },
							format,
							canonical: true,
							origin: 'human',
							licence: {
								identifier: 'MIT',
								evidence: 'Repository LICENSE',
								proof: 'repository_file',
								attribution: 'Orkestrel Corpus Authors',
								verified: true,
							},
							payload: `Technical passage for canonical ${format} format index ${String(index)} exploring compiler optimization passes, register allocation graphs, instruction scheduling tables, and deterministic build verification across independent runs without PII or repetition.`,
						}),
				)
				const revokeCandidate: LakeRawInput = Object.freeze<LakeRawInput>({
					key: 'revoke-target',
					source: { name: 'revoke-src', locator: 'local://revoke' },
					format: 'text',
					origin: 'human',
					licence: {
						identifier: 'MIT',
						evidence: 'Repository LICENSE',
						proof: 'repository_file',
						attribution: 'Orkestrel Corpus Authors',
						verified: true,
					},
					payload:
						'Document scheduled for tombstone revocation prior to version two recleaning, covering distributed consensus protocols, quorum intersection proofs, and state machine replication invariants cleanly.',
				})
				const sealLaterCandidate: LakeRawInput = Object.freeze<LakeRawInput>({
					key: 'seal-later-target',
					source: { name: 'seal-later', locator: 'local://seal-later' },
					format: 'text',
					origin: 'human',
					licence: {
						identifier: 'MIT',
						evidence: 'Repository LICENSE',
						proof: 'repository_file',
						attribution: 'Orkestrel Corpus Authors',
						verified: true,
					},
					payload: `${sealedOnRecleanSentence} Context explaining modular arithmetic, prime moduli, and Montgomery multiplication speedups cleanly across finite fields.`,
				})

				const ingestRes = await pipeline.ingest({
					release: 'v1',
					root,
					inputs: [...formatInputs, revokeCandidate, sealLaterCandidate],
					seal: sealV1,
					compress: false,
				})
				expect(ingestRes.counts.sovereign).toBe(FOUNDRY_SOURCE_FORMATS.length + 2)

				const v1Paths = resolveZonePaths(root, 'v1')
				const v1Catalog = createCatalogStore({
					zone: 'sovereign',
					path: v1Paths.sovereign.catalog,
				})
				try {
					v1Catalog.open()
					const docs = v1Catalog.query({})
					const revokedDoc = docs.find((entry) => entry.key === 'revoke-target')
					expect(revokedDoc).toBeDefined()
					v1Catalog.revoke({
						record: revokedDoc?.id ?? FOUNDRY_ZERO_DIGEST,
						revocation: 'takedown',
						evidence: 'Ticket #202',
						date: '2026-12-16',
					})
				} finally {
					v1Catalog.close()
				}

				const recleanV2 = await recleaner.reclean({
					source: 'v1',
					release: 'v2',
					root,
					seal: sealV2,
					compress: false,
				})

				const collisionAttempt = await settle(() =>
					recleaner.reclean({
						source: 'v1',
						release: 'v2',
						root,
						seal: sealV2,
						compress: false,
					}),
				)

				const v2Paths = resolveZonePaths(root, 'v2')
				const v2Catalog = createCatalogStore({
					zone: 'sovereign',
					path: v2Paths.sovereign.catalog,
					readonly: true,
				})
				const v2DocsByKey = new Map<string, LakeDocument>()
				const recleanChecks = { revokedPresent: true }
				try {
					v2Catalog.open()
					const v2Docs = v2Catalog.query({})
					for (const doc of v2Docs) {
						v2DocsByKey.set(doc.key, doc)
					}
					const preservedFormats = new Set(v2Docs.map((doc) => doc.taxonomy.format))
					expect(FOUNDRY_SOURCE_FORMATS.every((fmt) => preservedFormats.has(fmt))).toBe(true)
					recleanChecks.revokedPresent = v2Docs.some((doc) => doc.key === 'revoke-target')
					expect(recleanChecks.revokedPresent).toBe(false)
					expect(v2Docs.some((doc) => doc.key === 'seal-later-target')).toBe(false)
				} finally {
					v2Catalog.close()
				}

				const legacyRoot = join(scratch.path, 'legacy-lake')
				const legacyPaths = resolveZonePaths(legacyRoot, 'v1')
				const legacyReleaseDir = legacyPaths.sovereign.directory
				const legacyShardsDir = legacyPaths.sovereign.shards
				const legacyCatalogPath = legacyPaths.sovereign.catalog
				mkdirSync(legacyShardsDir, { recursive: true })
				mkdirSync(dirname(legacyCatalogPath), { recursive: true })

				const shardStore = createShardStore({ compress: false })
				const dupCleanText =
					'Exact duplicate sovereign technical narrative discussing garbage collection barriers, tricolor invariants, incremental marking, and generational compaction.'
				const dupTrailingText = `${dupCleanText}   `
				const badHygieneText = '<|bos|><div>All rights reserved.</div><div>Page 1 of 4</div><|eos|>'
				const srcId = await computeCanonicalDigest({
					name: 'legacy-source',
					locator: 'local://legacy',
					licence: 'MIT',
					evidence: 'LICENSE',
					attribution: 'Orkestrel Legacy',
				})

				const dupDigest = await computeCanonicalDigest(dupCleanText)
				const dupTrailingDigest = await computeCanonicalDigest(dupTrailingText)
				const badDigest = await computeCanonicalDigest(badHygieneText)

				const piiRows: LakeShardRow[] = []
				const splitRows: LakeShardRow[] = []
				for (const [index, format] of FOUNDRY_SOURCE_FORMATS.entries()) {
					const piiRowText = `Technical architecture report for format ${format} section ${String(index)} addressing cache coherence protocols, MESI invalidation messages, store buffers, memory barriers, and Email: stale-${String(index)}@example.com from older cleaning generation.`
					const piiRowDigest = await computeCanonicalDigest(piiRowText)
					piiRows.push({
						record: await computeCanonicalDigest({
							source: srcId,
							key: `legacy-pii-${format}`,
							chunkIndex: 0,
						}),
						text: piiRowText,
						source: 'legacy-source',
						key: `legacy-pii-${format}`,
						domain: 'general',
						category: 'systems',
						language: 'en',
						modality: 'text',
						structure: 'prose',
						format,
						origin: 'human',
						generator: 'foundry-cleaner',
						date: '2026-12-16',
						licence: 'MIT',
						evidence: 'LICENSE',
						attribution: 'Orkestrel Legacy',
						digest: piiRowDigest,
						content: piiRowDigest,
						parent: FOUNDRY_ZERO_DIGEST,
						chunk: { index: 0, count: 1 },
						seal: sealV1.digest,
						characters: piiRowText.length,
						tokens: 26,
					})

					const splitLead = Array.from(
						{ length: 450 },
						(_unused, step) =>
							`Measure theory derivation for ${format} index ${String(index)} lemma ${String(step)} proving Borel measurability on lattice partition ${(((index + 1) * 97 + step * 7919) % 104729).toString(36)}.`,
					).join(' ')
					const splitTail = Array.from(
						{ length: 20 },
						(_unused, step) =>
							`Compiler engineering SSA pass ${String(step)} resolves dominance frontiers, Chaitin graph coloring, phi lowering, and store-load fences in ${format} unit ${String(index)}.`,
					).join(' ')
					const splitRowText = `${splitLead}\n\n${splitTail}`
					const splitRowDigest = await computeCanonicalDigest(splitRowText)
					splitRows.push({
						record: await computeCanonicalDigest({
							key: `legacy-split-${format}`,
							text: splitRowText,
						}),
						text: splitRowText,
						source: 'legacy-source',
						key: `legacy-split-${format}`,
						domain: 'general',
						category: 'math',
						language: 'en',
						modality: 'text',
						structure: 'prose',
						format,
						origin: 'human',
						generator: 'foundry-cleaner',
						date: '2026-12-16',
						licence: 'MIT',
						evidence: 'LICENSE',
						attribution: 'Orkestrel Legacy',
						digest: splitRowDigest,
						content: splitRowDigest,
						parent: FOUNDRY_ZERO_DIGEST,
						chunk: { index: 0, count: 1 },
						seal: sealV1.digest,
						characters: splitRowText.length,
						tokens: 12000,
					})
				}

				const shardRows: readonly LakeShardRow[] = [
					...piiRows,
					...splitRows,
					{
						record: await computeCanonicalDigest({ key: 'legacy-dup-1', text: dupCleanText }),
						text: dupCleanText,
						source: 'legacy-dup-1',
						key: 'legacy-dup-1',
						domain: 'general',
						category: 'systems',
						language: 'en',
						modality: 'text',
						structure: 'prose',
						format: 'text',
						origin: 'human',
						generator: 'foundry-cleaner',
						date: '2026-12-16',
						licence: 'MIT',
						evidence: 'LICENSE',
						attribution: 'Orkestrel Legacy',
						digest: dupDigest,
						content: dupDigest,
						parent: FOUNDRY_ZERO_DIGEST,
						chunk: { index: 0, count: 1 },
						seal: sealV1.digest,
						characters: dupCleanText.length,
						tokens: 20,
					},
					{
						record: await computeCanonicalDigest({ key: 'legacy-dup-2', text: dupTrailingText }),
						text: dupTrailingText,
						source: 'legacy-dup-2',
						key: 'legacy-dup-2',
						domain: 'general',
						category: 'systems',
						language: 'en',
						modality: 'text',
						structure: 'prose',
						format: 'text',
						origin: 'human',
						generator: 'foundry-cleaner',
						date: '2026-12-16',
						licence: 'MIT',
						evidence: 'LICENSE',
						attribution: 'Orkestrel Legacy',
						digest: dupTrailingDigest,
						content: dupTrailingDigest,
						parent: FOUNDRY_ZERO_DIGEST,
						chunk: { index: 0, count: 1 },
						seal: sealV1.digest,
						characters: dupTrailingText.length,
						tokens: 20,
					},
					{
						record: await computeCanonicalDigest({
							key: 'legacy-quarantine',
							text: badHygieneText,
						}),
						text: badHygieneText,
						source: 'legacy-quarantine',
						key: 'legacy-quarantine',
						domain: 'general',
						category: 'general',
						language: 'en',
						modality: 'text',
						structure: 'prose',
						format: 'text',
						origin: 'human',
						generator: 'foundry-cleaner',
						date: '2026-12-16',
						licence: 'MIT',
						evidence: 'LICENSE',
						attribution: 'Orkestrel Legacy',
						digest: badDigest,
						content: badDigest,
						parent: FOUNDRY_ZERO_DIGEST,
						chunk: { index: 0, count: 1 },
						seal: sealV1.digest,
						characters: badHygieneText.length,
						tokens: 1,
					},
				]

				const written = await shardStore.write(legacyShardsDir, shardRows, {
					release: 'v1',
					zone: 'sovereign',
					compress: false,
				})
				const legacyCatalog = createCatalogStore({ zone: 'sovereign', path: legacyCatalogPath })
				try {
					legacyCatalog.open()
					legacyCatalog.stamp({
						seal: sealV1.digest,
						versions: { pii: '1.0.0', hygiene: '1.0.0', signals: '1.0.0' },
					})
					const legacyDocuments: readonly LakeDocument[] = shardRows.map(
						(row, idx): LakeDocument => ({
							id: row.record,
							source: srcId,
							key: row.key,
							cluster: `cluster-${row.key}`,
							licence: row.licence,
							evidence: row.evidence,
							proof: 'repository_file',
							...(row.attribution === undefined ? {} : { attribution: row.attribution }),
							zone: 'sovereign',
							eligible: true,
							tier: 'audited',
							revoked: false,
							seal: { verified: true, digest: sealV1.digest, date: '2026-12-16' },
							taxonomy: {
								category: row.category,
								domain: row.domain,
								subdomain: row.category,
								language: row.language,
								modality: row.modality,
								structure: row.structure,
								format: row.format,
								origin: row.origin,
								generator: row.generator,
							},
							hygiene: { status: 'clean', total: 0, score: 1 },
							pii: { scrubbed: true, replacements: 0 },
							metrics: {
								declarations: 0,
								tables: 0,
								grouped: 0,
								unreadable: 0,
								foreign: 0,
							},
							signals: {
								numeric: false,
								threshold: false,
								worked: false,
								density: 'prose-clean',
							},
							digests: {
								content: row.content,
								parent: row.parent,
								signature: row.content.slice(0, 16),
							},
							location: {
								shard: written.shards[0]?.id ?? 'sovereign-00000',
								line: idx + 1,
								offset: written.locations[idx]?.offset ?? 0,
								length: written.locations[idx]?.length ?? row.text.length,
								characters: row.characters,
							},
							chunk: row.chunk,
							tokens: {
								count: row.tokens,
								mode: 'estimated',
								bucket: 'm',
							},
							sample: 1,
						}),
					)
					legacyCatalog.insert({
						sources: [
							{
								id: srcId,
								name: 'legacy-source',
								locator: 'local://legacy',
								digest: srcId,
								publisher: 'Orkestrel',
								date: '2026-12-16',
								licence: 'MIT',
								evidence: 'LICENSE',
								attribution: 'Orkestrel Legacy',
								verified: true,
							},
						],
						shards: written.shards,
						documents: legacyDocuments,
					})
				} finally {
					legacyCatalog.close()
				}

				const attrPath = join(legacyReleaseDir, 'attribution.csv')
				writeFileSync(
					attrPath,
					'source,licence,attribution\nlegacy-source,MIT,Orkestrel Legacy\n',
					'utf8',
				)
				const legacyCatalogDigest = createHash('sha256')
					.update(readFileSync(legacyCatalogPath))
					.digest('hex')
				const firstShard = written.shards[0]
				if (firstShard === undefined) {
					throw new Error('Expected at least one shard from ShardStore.write.')
				}
				const legacyCatalogRel = relative(legacyReleaseDir, legacyCatalogPath).replace(/\\/g, '/')
				const shardDigest = createHash('sha256')
					.update(readFileSync(join(legacyReleaseDir, firstShard.path)))
					.digest('hex')
				const legacyAttrDigest = createHash('sha256').update(readFileSync(attrPath)).digest('hex')
				writeFileSync(
					join(legacyReleaseDir, 'SHA256SUMS'),
					`${shardDigest}  ${firstShard.path}\n${legacyCatalogDigest}  ${legacyCatalogRel}\n${legacyAttrDigest}  attribution.csv\n`,
					'utf8',
				)
				const legacyManifest = {
					version: 1,
					release: 'v1',
					zone: 'sovereign',
					eligible: true,
					seal: sealV1.digest,
					versions: { pii: '1.0.0', hygiene: '1.0.0', signals: '1.0.0' },
					signals: 'full',
					created: '2026-12-16T00:00:00.000Z',
					totals: {
						rows: shardRows.length,
						tokens: shardRows.reduce((acc, row) => acc + row.tokens, 0),
						raw: written.shards.reduce((acc, shard) => acc + shard.bytes.raw, 0),
						compressed: written.shards.reduce((acc, shard) => acc + shard.bytes.compressed, 0),
					},
					shards: written.shards,
					catalog: { path: legacyCatalogRel, digest: legacyCatalogDigest },
					sums: 'SHA256SUMS',
					attribution: 'attribution.csv',
				}
				writeFileSync(
					join(legacyReleaseDir, 'manifest.json'),
					JSON.stringify(legacyManifest, undefined, '\t'),
					'utf8',
				)

				const legacyReclean = await recleaner.reclean({
					source: 'v1',
					release: 'v2',
					root: legacyRoot,
					seal: sealV1,
					compress: false,
				})

				const legacyV2Catalog = createCatalogStore({
					zone: 'sovereign',
					path: resolveZonePaths(legacyRoot, 'v2').sovereign.catalog,
					readonly: true,
				})
				const legacyDocsByKey = new Map<string, LakeDocument[]>()
				const sourceShardIds = new Set(shardRows.map((row) => row.record))
				try {
					legacyV2Catalog.open()
					for (const doc of legacyV2Catalog.query({})) {
						const bucket = legacyDocsByKey.get(doc.key) ?? []
						bucket.push(doc)
						legacyDocsByKey.set(doc.key, bucket)
					}
					for (const fmt of FOUNDRY_SOURCE_FORMATS) {
						expect(legacyDocsByKey.has(`legacy-pii-${fmt}`)).toBe(true)
						expect(legacyDocsByKey.has(`legacy-split-${fmt}`)).toBe(true)
					}
				} finally {
					legacyV2Catalog.close()
				}

				expect(recleanV2.diff.retained).toBe(FOUNDRY_SOURCE_FORMATS.length)
				expect(legacyReclean.diff.updated).toBe(FOUNDRY_SOURCE_FORMATS.length)
				expect(legacyReclean.diff.promoted).toBeGreaterThanOrEqual(FOUNDRY_SOURCE_FORMATS.length)

				const cases: readonly MatrixCase[] = [
					{
						label: 'reclean-1',
						subject: {
							targetExists: true,
							revoked: false,
							format: 'text',
							sealHit: false,
							duplicate: false,
							hygiene: 'unchanged',
						},
						observed: {
							verdict: collisionAttempt.success ? 'admit' : 'refuse',
							bucket: collisionAttempt.success ? 'retained' : 'refuse',
						},
					},
					{
						label: 'reclean-2',
						subject: {
							targetExists: false,
							revoked: true,
							format: 'text',
							sealHit: false,
							duplicate: false,
							hygiene: 'unchanged',
						},
						observed: {
							verdict:
								recleanV2.diff.dropped.revoked > 0 && !recleanChecks.revokedPresent
									? 'drop'
									: 'admit',
							bucket:
								recleanV2.diff.dropped.revoked > 0 && !recleanChecks.revokedPresent
									? 'dropped'
									: 'retained',
						},
					},
					{
						label: 'reclean-3',
						subject: {
							targetExists: false,
							revoked: false,
							format: 'text',
							sealHit: true,
							duplicate: false,
							hygiene: 'unchanged',
						},
						observed: {
							verdict: recleanV2.diff.dropped.seal > 0 ? 'drop' : 'admit',
							bucket: recleanV2.diff.dropped.seal > 0 ? 'dropped' : 'retained',
						},
					},
					{
						label: 'reclean-4',
						subject: {
							targetExists: false,
							revoked: false,
							format: 'text',
							sealHit: false,
							duplicate: true,
							hygiene: 'unchanged',
						},
						observed: {
							verdict: legacyReclean.diff.dropped.duplicate > 0 ? 'drop' : 'admit',
							bucket: legacyReclean.diff.dropped.duplicate > 0 ? 'dropped' : 'retained',
						},
					},
					{
						label: 'reclean-5',
						subject: {
							targetExists: false,
							revoked: false,
							format: 'text',
							sealHit: false,
							duplicate: false,
							hygiene: 'quarantined',
						},
						observed: {
							verdict: legacyReclean.diff.quarantined > 0 ? 'quarantine' : 'admit',
							bucket: legacyReclean.diff.quarantined > 0 ? 'quarantined' : 'retained',
						},
					},
					...FOUNDRY_SOURCE_FORMATS.map((format, index): MatrixCase => {
						const retainedDoc = v2DocsByKey.get(`fmt-${format}-${String(index)}`)
						const isRetained =
							recleanV2.diff.retained === FOUNDRY_SOURCE_FORMATS.length &&
							retainedDoc !== undefined &&
							retainedDoc.taxonomy.format === format &&
							retainedDoc.pii.replacements === 0
						return {
							label: `reclean-6-${format}`,
							subject: {
								targetExists: false,
								revoked: false,
								format,
								sealHit: false,
								duplicate: false,
								hygiene: 'unchanged',
							},
							observed: {
								verdict: isRetained ? 'admit' : 'drop',
								bucket: isRetained ? 'retained' : 'dropped',
							},
						}
					}),
					...FOUNDRY_SOURCE_FORMATS.map((format): MatrixCase => {
						const updatedDocs = legacyDocsByKey.get(`legacy-pii-${format}`) ?? []
						const isUpdated =
							legacyReclean.diff.updated === FOUNDRY_SOURCE_FORMATS.length &&
							updatedDocs.some(
								(doc) =>
									doc.taxonomy.format === format &&
									doc.pii.replacements > 0 &&
									sourceShardIds.has(doc.id),
							)
						return {
							label: `reclean-7-${format}`,
							subject: {
								targetExists: false,
								revoked: false,
								format,
								sealHit: false,
								duplicate: false,
								hygiene: 'scrubbed',
							},
							observed: {
								verdict: isUpdated ? 'admit' : 'drop',
								bucket: isUpdated ? 'updated' : 'dropped',
							},
						}
					}),
					...FOUNDRY_SOURCE_FORMATS.map((format): MatrixCase => {
						const promotedDocs = legacyDocsByKey.get(`legacy-split-${format}`) ?? []
						const isPromoted =
							legacyReclean.diff.promoted >= promotedDocs.length &&
							promotedDocs.length >= 1 &&
							promotedDocs.every(
								(doc) => doc.taxonomy.format === format && !sourceShardIds.has(doc.id),
							)
						return {
							label: `reclean-8-${format}`,
							subject: {
								targetExists: false,
								revoked: false,
								format,
								sealHit: false,
								duplicate: false,
								hygiene: 'absent_prior',
							},
							observed: {
								verdict: isPromoted ? 'admit' : 'drop',
								bucket: isPromoted ? 'promoted' : 'dropped',
							},
						}
					}),
				]

				expect(recleanV2.manifest.version).toBe(2)
				expect(scanMatrixCases(recleanMatrix, cases)).toEqual([])
			} finally {
				sealV1.close()
				sealV2.close()
			}
		} finally {
			scratch.destroy()
		}
	}, 20_000)

	it('verifies the release reuse rules against live LakeRecleaner over every subject', async () => {
		const matrix = readMatrix(MATRIX_DIRECTORY, 'reclean')
		const rules = {
			...matrix,
			rows: matrix.rows.filter((row) => row.section === 'Release reuse rules'),
		}
		const subjects = buildMatrixSubjects({
			reuse: [true, false],
			catalogMatch: [true, false],
			hygieneMatch: [true, false],
			signalsMatch: [true, false],
			storedMode: [...FOUNDRY_SIGNAL_MODES],
			activeMode: [...FOUNDRY_SIGNAL_MODES],
		})
		expect(scanMatrixIdle(rules, subjects)).toEqual([])
		expect(scanMatrixSilent(rules, subjects, 'hygieneOffer')).toEqual([])
		expect(scanMatrixSilent(rules, subjects, 'signalsOffer')).toEqual([])

		const scratch = createScratch({ prefix: 'foundry-tree-reuse-' })
		const sealedPath = join(scratch.path, 'sealed.txt')
		writeFileSync(sealedPath, 'Sealed record excluding overlapping prose spans cleanly.', 'utf8')
		const seal = createSealGuard({ database: join(scratch.path, 'seal.sqlite') })
		try {
			seal.build({ sealed: [sealedPath], ledgers: [] })
			const intact = join(scratch.path, 'intact')
			const revoked = join(scratch.path, 'revoked')
			await createLakePipeline({ workers: 1 }).ingest({
				release: 'v1',
				root: intact,
				inputs: ['Harbor tonnage reached 42 units.', 'Orchard yields fell by 7 percent.'].map(
					(payload, index) => buildRawLakeInputFixture({ key: `row-${String(index)}`, payload }),
				),
				seal,
				compress: false,
			})
			// The marks hold values no evaluator computes, so a target value shows whether its row was offered one.
			executeRawSQLite(
				resolveZonePaths(intact, 'v1').sovereign.catalog,
				'UPDATE records SET decl_count = 1000, quality_score = 0.5',
			)
			resignReleaseFixtures(resolveZonePaths(intact, 'v1').sovereign.directory)
			cpSync(intact, revoked, { recursive: true })
			executeRawSQLite(
				resolveZonePaths(revoked, 'v1').sovereign.catalog,
				"UPDATE records SET revoked = 1 WHERE key = 'row-1'",
			)
			const manifest = readReleaseManifestFile(resolveZonePaths(intact, 'v1').sovereign.directory)

			const cases: MatrixCase[] = []
			for (const [index, subject] of subjects.entries()) {
				const root = subject.catalogMatch === true ? intact : revoked
				const release = `r-${String(index)}`
				writeFileSync(
					join(resolveZonePaths(root, 'v1').sovereign.directory, 'manifest.json'),
					JSON.stringify({
						...manifest,
						versions: {
							...manifest.versions,
							...(subject.hygieneMatch === true ? {} : { hygiene: '0.0.1' }),
							...(subject.signalsMatch === true ? {} : { signals: '0.0.1' }),
						},
						signals: subject.storedMode,
					}),
					'utf8',
				)
				await createLakeRecleaner({
					workers: 1,
					reuse: subject.reuse === true,
					signals: subject.activeMode === 'fast' ? 'fast' : 'full',
				}).reclean({ root, source: 'v1', release, seal, compress: false })
				const target = createCatalogStore({
					zone: 'sovereign',
					path: resolveZonePaths(root, release).sovereign.catalog,
					readonly: true,
				})
				target.open()
				const document = target.query({}).find(({ key }) => key === 'row-0')
				target.close()
				cases.push({
					label: JSON.stringify(subject),
					subject,
					observed: {
						hygieneOffer: document?.hygiene.score === 0.5 ? 'offered' : 'withheld',
						signalsOffer: document?.metrics.declarations === 1000 ? 'offered' : 'withheld',
					},
				})
			}
			expect(cases).toHaveLength(64)
			expect(scanMatrixCases(rules, cases)).toEqual([])
			// Control: one flipped outcome is reported.
			expect(
				scanMatrixCases(replaceMatrixOutcome(rules, 'reclean-14', 'signalsOffer', 'offered'), cases)
					.length,
			).toBeGreaterThan(0)
		} finally {
			seal.close()
			scratch.destroy()
		}
	}, 120_000)

	it('verifies the chunk reuse rules against live LakeCleaner over every subject', async () => {
		const matrix = readMatrix(MATRIX_DIRECTORY, 'reclean')
		const rules = {
			...matrix,
			rows: matrix.rows.filter((row) => row.section === 'Chunk reuse rules'),
		}
		const subjects = buildMatrixSubjects({
			reuse: [true, false],
			prior: ['absent', 'malformed', 'valid'],
			contentMatch: [true, false],
			textMatch: [true, false],
			formatMatch: [true, false],
			hygienePart: [true, false],
			signalsPart: [true, false],
			originMatch: [true, false],
			structureMatch: [true, false],
			activeMode: [...FOUNDRY_SIGNAL_MODES],
		})
		expect(scanMatrixIdle(rules, subjects)).toEqual([])
		expect(scanMatrixSilent(rules, subjects, 'hygieneValue')).toEqual([])
		expect(scanMatrixSilent(rules, subjects, 'signalsValue')).toEqual([])

		const scratch = createScratch({ prefix: 'foundry-tree-chunk-' })
		const sealedPath = join(scratch.path, 'sealed.txt')
		writeFileSync(sealedPath, 'Sealed record excluding overlapping prose spans cleanly.', 'utf8')
		const seal = createSealGuard({ database: join(scratch.path, 'seal.sqlite') })
		try {
			const { digest } = seal.build({ sealed: [sealedPath], ledgers: [] })
			const text = 'Orchard revenue reached 42 million dollars while harbor tonnage held.'
			const { hygiene, signals, ...key } = buildLakeCleanPriorFixture(text)
			const cases: MatrixCase[] = []
			for (const subject of subjects) {
				const prior = {
					...key,
					...(subject.contentMatch === true ? {} : { content: 'a'.repeat(64) }),
					...(subject.formatMatch === true ? {} : { format: 'markdown' as const }),
					...(subject.originMatch === true ? {} : { origin: 'model' as const }),
					...(subject.structureMatch === true ? {} : { structure: 'dialogue' as const }),
					...(subject.hygienePart === true ? { hygiene } : {}),
					...(subject.signalsPart === true ? { signals } : {}),
					...(subject.prior === 'malformed' ? { content: 'malformed' } : {}),
				}
				const cleaned = await settle(() =>
					createLakeCleaner({
						seal,
						digest,
						now: '2026-12-17T00:00:00.000Z',
						reuse: subject.reuse === true,
						signals: subject.activeMode === 'fast' ? 'fast' : 'full',
					}).clean({
						...buildRawLakeInputFixture({
							payload: subject.textMatch === true ? text : `${text}\r\n\r\n`,
							format: 'text',
						}),
						structure: 'prose',
						...(subject.prior === 'absent' ? {} : { prior }),
					}),
				)
				const document = cleaned.success ? cleaned.value.chunks[0]?.document : undefined
				cases.push({
					label: JSON.stringify(subject),
					subject,
					observed: {
						hygieneValue:
							document === undefined
								? 'refused'
								: document.hygiene.score === hygiene.score
									? 'carried'
									: 'computed',
						signalsValue:
							document === undefined
								? 'refused'
								: document.metrics.declarations === signals.metrics.declarations
									? 'carried'
									: 'computed',
					},
				})
			}
			expect(cases).toHaveLength(1536)
			expect(scanMatrixCases(rules, cases)).toEqual([])
			// Control: one flipped outcome is reported.
			expect(
				scanMatrixCases(replaceMatrixOutcome(rules, 'reclean-26', 'signalsValue', 'carried'), cases)
					.length,
			).toBeGreaterThan(0)
		} finally {
			seal.close()
			scratch.destroy()
		}
	}, 120_000)

	it('verifies publish matrix against live DrivePublisher across Gates 1 through 4 and dry-run mode', async () => {
		const publishMatrix = readMatrix(MATRIX_DIRECTORY, 'publish')
		const subjects = buildMatrixSubjects({
			release: ['valid', 'invalid'],
			zone: [...FOUNDRY_ZONES],
			seal: ['intact', 'failed'],
			containment: ['intact', 'breached'],
			checksums: ['valid', 'mismatch'],
			parity: ['matched', 'mismatch'],
			scan: ['clean', 'failed'],
			remote: ['absent', 'partial_match', 'partial_mismatch', 'complete'],
			resume: [true, false],
			dry: [true, false],
			verified: ['matched', 'mismatch'],
		})

		expect(scanMatrixIdle(publishMatrix, subjects)).toEqual([])
		expect(scanMatrixSilent(publishMatrix, subjects, 'verdict')).toEqual([])

		const scratch = createScratch({ prefix: 'foundry-tree-publish-' })
		try {
			const cleanRoot = join(scratch.path, 'clean-lake')
			const adapterRoot = join(scratch.path, 'var-adapter')
			const stressRoot = join(scratch.path, 'var-stress')
			const containmentRoot = join(scratch.path, 'var-containment')
			const checksumRoot = join(scratch.path, 'var-checksum')
			const parityRoot = join(scratch.path, 'var-parity')
			const provenanceRoot = join(scratch.path, 'var-provenance')
			const keyPath = join(scratch.path, 'seal.key')
			const dbPath = join(scratch.path, 'seal.sqlite')
			const badDbPath = join(scratch.path, 'empty-seal.sqlite')
			const sealedPath = join(scratch.path, 'sealed.txt')
			const ledgerPath = join(scratch.path, 'looks.json')

			writeFileSync(keyPath, '04'.repeat(32), 'utf8')
			writeFileSync(
				sealedPath,
				'Confidential held-out benchmark sentence for publish gating.',
				'utf8',
			)
			writeFileSync(ledgerPath, '[]', 'utf8')

			const seal = createSealGuard({ database: dbPath, key: keyPath })
			const emptySeal = createSealGuard({ database: badDbPath, key: keyPath })
			try {
				seal.build({ sealed: [sealedPath], ledgers: [ledgerPath] })

				const pipeline = createLakePipeline()
				await pipeline.ingest({
					release: 'v1',
					root: cleanRoot,
					seal,
					compress: false,
					inputs: [
						{
							key: 'pub-doc-1',
							source: { name: 'pub-source', locator: 'local://pub' },
							format: 'text',
							origin: 'human',
							licence: {
								identifier: 'MIT',
								evidence: 'Repository LICENSE',
								proof: 'repository_file' as const,
								attribution: 'Orkestrel Sovereign Authors',
								verified: true,
							},
							payload:
								'Clean sovereign release article covering deterministic build trees, cryptographic hash chains, checksum verification, and immutable release publication invariants.',
						},
					],
				})

				cpSync(cleanRoot, adapterRoot, { recursive: true })
				cpSync(cleanRoot, stressRoot, { recursive: true })
				cpSync(cleanRoot, containmentRoot, { recursive: true })
				cpSync(cleanRoot, checksumRoot, { recursive: true })
				cpSync(cleanRoot, parityRoot, { recursive: true })
				cpSync(cleanRoot, provenanceRoot, { recursive: true })

				const cleanSovDir = resolveZonePaths(cleanRoot, 'v1').sovereign.directory
				const adapterSovDir = resolveZonePaths(adapterRoot, 'v1').sovereign.directory
				const stressSovDir = resolveZonePaths(stressRoot, 'v1').sovereign.directory
				const containmentSovDir = resolveZonePaths(containmentRoot, 'v1').sovereign.directory
				const checksumSovDir = resolveZonePaths(checksumRoot, 'v1').sovereign.directory
				const paritySovDir = resolveZonePaths(parityRoot, 'v1').sovereign.directory
				const provDir = resolveZonePaths(provenanceRoot, 'v1').sovereign.directory

				const cleanManifest = readReleaseManifestFile(cleanSovDir)
				if (cleanManifest.shards[0] === undefined) {
					throw new Error('Expected parsed clean release manifest shard.')
				}

				writeFileSync(
					join(adapterSovDir, 'manifest.json'),
					JSON.stringify(
						{
							...cleanManifest,
							zone: 'adapter',
							eligible: false,
							shards: [{ ...cleanManifest.shards[0], zone: 'adapter' }],
						},
						undefined,
						'\t',
					),
					'utf8',
				)
				writeFileSync(
					join(stressSovDir, 'manifest.json'),
					JSON.stringify(
						{
							...cleanManifest,
							zone: 'stress',
							eligible: false,
							shards: [{ ...cleanManifest.shards[0], zone: 'stress' }],
						},
						undefined,
						'\t',
					),
					'utf8',
				)
				writeFileSync(
					join(containmentSovDir, 'manifest.json'),
					JSON.stringify(
						{
							...cleanManifest,
							shards: [{ ...cleanManifest.shards[0], path: '../outside.jsonl' }],
						},
						undefined,
						'\t',
					),
					'utf8',
				)
				writeFileSync(
					join(checksumSovDir, 'SHA256SUMS'),
					`${'0'.repeat(64)}  attribution.csv\n`,
					'utf8',
				)
				writeFileSync(
					join(paritySovDir, 'manifest.json'),
					JSON.stringify(
						{
							...cleanManifest,
							shards: [{ ...cleanManifest.shards[0], rows: 999 }],
						},
						undefined,
						'\t',
					),
					'utf8',
				)

				const provShardRel = cleanManifest.shards[0].path
				const provShardFull = join(provDir, provShardRel)
				const shardReader = createShardStore({ compress: false })
				const existingRows: LakeShardRow[] = []
				for await (const row of shardReader.read(provShardFull)) {
					existingRows.push(row)
				}
				const baseRow = existingRows[0]
				if (baseRow === undefined) {
					throw new Error('Expected existing shard row in clean v1 release.')
				}
				const tamperedShard = `${JSON.stringify({
					...baseRow,
					licence: 'GPL-3.0-only',
				})}\n`
				writeFileSync(provShardFull, tamperedShard, 'utf8')
				const tamperedDigest = createHash('sha256').update(tamperedShard).digest('hex')
				const tamperedCatalogPath = join(provDir, cleanManifest.catalog.path)
				executeRawSQLite(
					tamperedCatalogPath,
					`UPDATE shards SET sha256_raw = '${tamperedDigest}', sha256_compressed = '${tamperedDigest}', bytes_raw = ${String(Buffer.byteLength(tamperedShard))}, bytes_compressed = ${String(Buffer.byteLength(tamperedShard))} WHERE id = '${cleanManifest.shards[0].id}'`,
				)
				const provCatalogDigest = createHash('sha256')
					.update(readFileSync(tamperedCatalogPath))
					.digest('hex')
				const provAttrDigest = createHash('sha256')
					.update(readFileSync(join(provDir, cleanManifest.attribution)))
					.digest('hex')
				writeFileSync(
					join(provDir, cleanManifest.sums),
					`${tamperedDigest}  ${provShardRel}\n${provCatalogDigest}  ${cleanManifest.catalog.path}\n${provAttrDigest}  ${cleanManifest.attribution}\n`,
					'utf8',
				)
				writeFileSync(
					join(provDir, 'manifest.json'),
					JSON.stringify(
						{
							...cleanManifest,
							totals: {
								...cleanManifest.totals,
								raw: Buffer.byteLength(tamperedShard),
								compressed: Buffer.byteLength(tamperedShard),
							},
							catalog: { ...cleanManifest.catalog, digest: provCatalogDigest },
							shards: [
								{
									...cleanManifest.shards[0],
									bytes: {
										raw: Buffer.byteLength(tamperedShard),
										compressed: Buffer.byteLength(tamperedShard),
									},
									digest: { raw: tamperedDigest, compressed: tamperedDigest },
								},
							],
						},
						undefined,
						'\t',
					),
					'utf8',
				)

				const memoryClient = createStubDriveClient()
				const dryPublisher = createDrivePublisher({ client: memoryClient })
				const invalidAttempt = await settle(() =>
					dryPublisher.publish({ root: cleanRoot, release: '../bad', seal }),
				)
				const adapterAttempt = await settle(() =>
					dryPublisher.publish({ root: adapterRoot, release: 'v1', seal }),
				)
				const stressAttempt = await settle(() =>
					dryPublisher.publish({ root: stressRoot, release: 'v1', seal }),
				)
				const sealAttempt = await settle(() =>
					dryPublisher.publish({ root: cleanRoot, release: 'v1', seal: emptySeal }),
				)
				const containmentAttempt = await settle(() =>
					dryPublisher.publish({ root: containmentRoot, release: 'v1', seal }),
				)
				const checksumAttempt = await settle(() =>
					dryPublisher.publish({ root: checksumRoot, release: 'v1', seal }),
				)
				const parityAttempt = await settle(() =>
					dryPublisher.publish({ root: parityRoot, release: 'v1', seal }),
				)
				const provenanceAttempt = await settle(() =>
					dryPublisher.publish({ root: provenanceRoot, release: 'v1', seal }),
				)
				const dryResult = await dryPublisher.publish({
					root: cleanRoot,
					release: 'v1',
					seal,
					dry: true,
				})

				const remoteExistsPublisher = createDrivePublisher({
					client: {
						async mkdir() {
							return 'existing-folder'
						},
						async upload(_local, _folderId, name): Promise<DriveRemoteEntry> {
							return { id: '1', name, bytes: 10 }
						},
						async list() {
							return [{ id: '1', name: 'manifest.json', bytes: 128 }]
						},
						async read() {
							return ''
						},
						async digest() {
							return ''
						},
					},
				})
				const remoteExistsAttempt = await settle(() =>
					remoteExistsPublisher.publish({
						root: cleanRoot,
						release: 'v1',
						seal,
						dry: false,
						resume: false,
					}),
				)
				const remoteCompleteResumeAttempt = await settle(() =>
					remoteExistsPublisher.publish({
						root: cleanRoot,
						release: 'v1',
						seal,
						dry: false,
						resume: true,
					}),
				)

				const cleanSumsPath = join(cleanSovDir, cleanManifest.sums)
				const cleanSumsContent = readFileSync(cleanSumsPath, 'utf8')
				const cleanSumsBytes = readFileSync(cleanSumsPath).byteLength
				const partialFolders = new Map<
					string,
					Array<{
						readonly id: string
						readonly name: string
						readonly bytes: number
						readonly content: Buffer
					}>
				>([
					[
						'release-v1',
						[
							{
								id: 'pre-sums-id',
								name: cleanManifest.sums,
								bytes: cleanSumsBytes,
								content: Buffer.from(cleanSumsContent, 'utf8'),
							},
						],
					],
				])
				const partialPublisher = createDrivePublisher({
					client: {
						async mkdir(path) {
							const id = path.endsWith('/shards')
								? 'release-v1/shards'
								: path.endsWith('/catalog')
									? 'release-v1/catalog'
									: 'release-v1'
							if (!partialFolders.has(id)) partialFolders.set(id, [])
							return id
						},
						async upload(local, folderId, name): Promise<DriveRemoteEntry> {
							const buf = readFileSync(local)
							const id = `${folderId}:${name}`
							const entry = {
								id,
								name,
								bytes: buf.byteLength,
								content: buf,
							}
							const bucket = partialFolders.get(folderId) ?? []
							const next = bucket.filter((item) => item.name !== name)
							next.push(entry)
							partialFolders.set(folderId, next)
							return { id, name, bytes: buf.byteLength }
						},
						async list(folderId) {
							return (partialFolders.get(folderId) ?? []).map((item) => ({
								id: item.id,
								name: item.name,
								bytes: item.bytes,
							}))
						},
						async read(fileId) {
							for (const bucket of partialFolders.values()) {
								const hit = bucket.find((item) => item.id === fileId)
								if (hit !== undefined) return hit.content.toString('utf8')
							}
							return ''
						},
						async digest(fileId) {
							for (const bucket of partialFolders.values()) {
								const hit = bucket.find((item) => item.id === fileId)
								if (hit !== undefined) {
									return createHash('sha256').update(hit.content).digest('hex')
								}
							}
							return ''
						},
					},
				})
				const partialNoResumeAttempt = await settle(() =>
					partialPublisher.publish({
						root: cleanRoot,
						release: 'v1',
						seal,
						dry: false,
						resume: false,
					}),
				)
				const partialResumeLiveResult = await partialPublisher.publish({
					root: cleanRoot,
					release: 'v1',
					seal,
					dry: false,
					resume: true,
				})

				const partialMismatchPublisher = createDrivePublisher({
					client: {
						async mkdir(path) {
							return path.endsWith('/shards')
								? 'mismatch-partial/shards'
								: path.endsWith('/catalog')
									? 'mismatch-partial/catalog'
									: 'mismatch-partial'
						},
						async upload(_local, _folderId, name): Promise<DriveRemoteEntry> {
							return { id: '1', name, bytes: 10 }
						},
						async list(folderId) {
							return folderId === 'mismatch-partial'
								? [{ id: 'bad-sums-id', name: cleanManifest.sums, bytes: cleanSumsBytes }]
								: []
						},
						async read(fileId) {
							return fileId === 'bad-sums-id'
								? '0'.repeat(cleanSumsContent.length)
								: cleanSumsContent
						},
						async digest(fileId) {
							const text =
								fileId === 'bad-sums-id' ? '0'.repeat(cleanSumsContent.length) : cleanSumsContent
							return createHash('sha256').update(text, 'utf8').digest('hex')
						},
					},
				})
				const partialMismatchNoResumeAttempt = await settle(() =>
					partialMismatchPublisher.publish({
						root: cleanRoot,
						release: 'v1',
						seal,
						dry: false,
						resume: false,
					}),
				)
				const partialMismatchResumeAttempt = await settle(() =>
					partialMismatchPublisher.publish({
						root: cleanRoot,
						release: 'v1',
						seal,
						dry: false,
						resume: true,
					}),
				)

				const partialVerifyFailPublisher = createDrivePublisher({
					client: {
						async mkdir(path) {
							return path.endsWith('/shards')
								? 'partial-fail/shards'
								: path.endsWith('/catalog')
									? 'partial-fail/catalog'
									: 'partial-fail'
						},
						async upload(_local, _folderId, name): Promise<DriveRemoteEntry> {
							return { id: `u:${name}`, name, bytes: 10 }
						},
						async list(folderId) {
							if (folderId === 'partial-fail') {
								return [{ id: 'pre-sums-id', name: cleanManifest.sums, bytes: cleanSumsBytes }]
							}
							return []
						},
						async read(fileId) {
							return fileId === 'pre-sums-id' ? cleanSumsContent : ''
						},
						async digest(fileId) {
							const text = fileId === 'pre-sums-id' ? cleanSumsContent : ''
							return createHash('sha256').update(text, 'utf8').digest('hex')
						},
					},
				})
				const partialVerifyFailAttempt = await settle(() =>
					partialVerifyFailPublisher.publish({
						root: cleanRoot,
						release: 'v1',
						seal,
						dry: false,
						resume: true,
					}),
				)

				const mismatchPublisher = createDrivePublisher({
					client: {
						async mkdir() {
							return 'mismatch-folder'
						},
						async upload(_local, _folderId, name): Promise<DriveRemoteEntry> {
							return { id: '1', name, bytes: 10 }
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
				const mismatchAttempt = await settle(() =>
					mismatchPublisher.publish({
						root: cleanRoot,
						release: 'v1',
						seal,
						dry: false,
						resume: false,
					}),
				)

				const mismatchResumeAttempt = await settle(() =>
					mismatchPublisher.publish({
						root: cleanRoot,
						release: 'v1',
						seal,
						dry: false,
						resume: true,
					}),
				)

				const liveResult = await dryPublisher.publish({
					root: cleanRoot,
					release: 'v1',
					seal,
					dry: false,
					resume: false,
				})
				const liveResumeClient = createStubDriveClient()
				const liveResumeResult = await createDrivePublisher({ client: liveResumeClient }).publish({
					root: cleanRoot,
					release: 'v1',
					seal,
					dry: false,
					resume: true,
				})

				expect(
					!invalidAttempt.success && isFoundryError(invalidAttempt.error)
						? invalidAttempt.error.message
						: '',
				).toMatch(/Invalid release identifier/i)
				expect(
					!adapterAttempt.success && isFoundryError(adapterAttempt.error)
						? adapterAttempt.error.message
						: '',
				).toMatch(/forbidden shard zone|non-sovereign release/i)
				expect(
					!stressAttempt.success && isFoundryError(stressAttempt.error)
						? stressAttempt.error.message
						: '',
				).toMatch(/forbidden shard zone|non-sovereign release/i)
				expect(
					!sealAttempt.success && isFoundryError(sealAttempt.error)
						? sealAttempt.error.message
						: '',
				).toMatch(/Seal vault|valid SealGuard/i)
				expect(
					!containmentAttempt.success && isFoundryError(containmentAttempt.error)
						? containmentAttempt.error.message
						: '',
				).toMatch(/Invalid manifest\.json payload|unsafe relative release path/i)
				expect(
					!checksumAttempt.success && isFoundryError(checksumAttempt.error)
						? checksumAttempt.error.message
						: '',
				).toMatch(/SHA256SUMS/i)
				expect(
					!parityAttempt.success && isFoundryError(parityAttempt.error)
						? parityAttempt.error.message
						: '',
				).toMatch(/row count.*mismatches/i)
				expect(
					!provenanceAttempt.success && isFoundryError(provenanceAttempt.error)
						? provenanceAttempt.error.message
						: '',
				).toMatch(/Non-sovereign licence/i)
				expect(
					!remoteExistsAttempt.success && isFoundryError(remoteExistsAttempt.error)
						? remoteExistsAttempt.error.message
						: '',
				).toMatch(/non-empty remote release/i)
				expect(
					!mismatchAttempt.success && isFoundryError(mismatchAttempt.error)
						? mismatchAttempt.error.message
						: '',
				).toMatch(/Remote shard or catalog file count parity|Remote verification failed/i)

				const cases: readonly MatrixCase[] = [
					{
						label: 'publish-1',
						subject: {
							release: 'invalid',
							zone: 'sovereign',
							seal: 'intact',
							containment: 'intact',
							checksums: 'valid',
							parity: 'matched',
							scan: 'clean',
							remote: 'absent',
							resume: false,
							dry: false,
							verified: 'matched',
						},
						observed: {
							verdict: invalidAttempt.success ? 'allow' : 'refuse',
							gate: invalidAttempt.success
								? 'allow'
								: isFoundryError(invalidAttempt.error) &&
									  typeof invalidAttempt.error.context?.['gate'] === 'string'
									? invalidAttempt.error.context['gate']
									: 'unexpected',
						},
					},
					{
						label: 'publish-2-adapter',
						subject: {
							release: 'valid',
							zone: 'adapter',
							seal: 'intact',
							containment: 'intact',
							checksums: 'valid',
							parity: 'matched',
							scan: 'clean',
							remote: 'absent',
							resume: false,
							dry: false,
							verified: 'matched',
						},
						observed: {
							verdict: adapterAttempt.success ? 'allow' : 'refuse',
							gate: adapterAttempt.success
								? 'allow'
								: isFoundryError(adapterAttempt.error) &&
									  typeof adapterAttempt.error.context?.['gate'] === 'string'
									? adapterAttempt.error.context['gate']
									: 'unexpected',
						},
					},
					{
						label: 'publish-2-stress',
						subject: {
							release: 'valid',
							zone: 'stress',
							seal: 'intact',
							containment: 'intact',
							checksums: 'valid',
							parity: 'matched',
							scan: 'clean',
							remote: 'absent',
							resume: false,
							dry: false,
							verified: 'matched',
						},
						observed: {
							verdict: stressAttempt.success ? 'allow' : 'refuse',
							gate: stressAttempt.success
								? 'allow'
								: isFoundryError(stressAttempt.error) &&
									  typeof stressAttempt.error.context?.['gate'] === 'string'
									? stressAttempt.error.context['gate']
									: 'unexpected',
						},
					},
					{
						label: 'publish-3',
						subject: {
							release: 'valid',
							zone: 'sovereign',
							seal: 'failed',
							containment: 'intact',
							checksums: 'valid',
							parity: 'matched',
							scan: 'clean',
							remote: 'absent',
							resume: false,
							dry: false,
							verified: 'matched',
						},
						observed: {
							verdict: sealAttempt.success ? 'allow' : 'refuse',
							gate: sealAttempt.success
								? 'allow'
								: isFoundryError(sealAttempt.error) &&
									  typeof sealAttempt.error.context?.['gate'] === 'string'
									? sealAttempt.error.context['gate']
									: 'unexpected',
						},
					},
					{
						label: 'publish-4',
						subject: {
							release: 'valid',
							zone: 'sovereign',
							seal: 'intact',
							containment: 'breached',
							checksums: 'valid',
							parity: 'matched',
							scan: 'clean',
							remote: 'absent',
							resume: false,
							dry: false,
							verified: 'matched',
						},
						observed: {
							verdict: containmentAttempt.success ? 'allow' : 'refuse',
							gate: containmentAttempt.success
								? 'allow'
								: isFoundryError(containmentAttempt.error) &&
									  typeof containmentAttempt.error.context?.['gate'] === 'string'
									? containmentAttempt.error.context['gate']
									: 'unexpected',
						},
					},
					{
						label: 'publish-5',
						subject: {
							release: 'valid',
							zone: 'sovereign',
							seal: 'intact',
							containment: 'intact',
							checksums: 'mismatch',
							parity: 'matched',
							scan: 'clean',
							remote: 'absent',
							resume: false,
							dry: false,
							verified: 'matched',
						},
						observed: {
							verdict: checksumAttempt.success ? 'allow' : 'refuse',
							gate: checksumAttempt.success
								? 'allow'
								: isFoundryError(checksumAttempt.error) &&
									  typeof checksumAttempt.error.context?.['gate'] === 'string'
									? checksumAttempt.error.context['gate']
									: 'unexpected',
						},
					},
					{
						label: 'publish-6',
						subject: {
							release: 'valid',
							zone: 'sovereign',
							seal: 'intact',
							containment: 'intact',
							checksums: 'valid',
							parity: 'mismatch',
							scan: 'clean',
							remote: 'absent',
							resume: false,
							dry: false,
							verified: 'matched',
						},
						observed: {
							verdict: parityAttempt.success ? 'allow' : 'refuse',
							gate: parityAttempt.success
								? 'allow'
								: isFoundryError(parityAttempt.error) &&
									  typeof parityAttempt.error.context?.['gate'] === 'string'
									? parityAttempt.error.context['gate']
									: 'unexpected',
						},
					},
					{
						label: 'publish-7',
						subject: {
							release: 'valid',
							zone: 'sovereign',
							seal: 'intact',
							containment: 'intact',
							checksums: 'valid',
							parity: 'matched',
							scan: 'failed',
							remote: 'absent',
							resume: false,
							dry: false,
							verified: 'matched',
						},
						observed: {
							verdict: provenanceAttempt.success ? 'allow' : 'refuse',
							gate: provenanceAttempt.success
								? 'allow'
								: isFoundryError(provenanceAttempt.error) &&
									  typeof provenanceAttempt.error.context?.['gate'] === 'string'
									? provenanceAttempt.error.context['gate']
									: 'unexpected',
						},
					},
					{
						label: 'publish-8',
						subject: {
							release: 'valid',
							zone: 'sovereign',
							seal: 'intact',
							containment: 'intact',
							checksums: 'valid',
							parity: 'matched',
							scan: 'clean',
							remote: 'absent',
							resume: false,
							dry: true,
							verified: 'matched',
						},
						observed: {
							verdict: dryResult.dry ? 'dry' : 'allow',
							gate: dryResult.dry ? 'dry' : 'allow',
						},
					},
					{
						label: 'publish-9-no-resume',
						subject: {
							release: 'valid',
							zone: 'sovereign',
							seal: 'intact',
							containment: 'intact',
							checksums: 'valid',
							parity: 'matched',
							scan: 'clean',
							remote: 'complete',
							resume: false,
							dry: false,
							verified: 'matched',
						},
						observed: {
							verdict: remoteExistsAttempt.success ? 'allow' : 'refuse',
							gate: remoteExistsAttempt.success
								? 'allow'
								: isFoundryError(remoteExistsAttempt.error) &&
									  typeof remoteExistsAttempt.error.context?.['gate'] === 'string'
									? remoteExistsAttempt.error.context['gate']
									: 'unexpected',
						},
					},
					{
						label: 'publish-9-resume',
						subject: {
							release: 'valid',
							zone: 'sovereign',
							seal: 'intact',
							containment: 'intact',
							checksums: 'valid',
							parity: 'matched',
							scan: 'clean',
							remote: 'complete',
							resume: true,
							dry: false,
							verified: 'matched',
						},
						observed: {
							verdict: remoteCompleteResumeAttempt.success ? 'allow' : 'refuse',
							gate: remoteCompleteResumeAttempt.success
								? 'allow'
								: isFoundryError(remoteCompleteResumeAttempt.error) &&
									  typeof remoteCompleteResumeAttempt.error.context?.['gate'] === 'string'
									? remoteCompleteResumeAttempt.error.context['gate']
									: 'unexpected',
						},
					},
					{
						label: 'publish-10-match',
						subject: {
							release: 'valid',
							zone: 'sovereign',
							seal: 'intact',
							containment: 'intact',
							checksums: 'valid',
							parity: 'matched',
							scan: 'clean',
							remote: 'partial_match',
							resume: false,
							dry: false,
							verified: 'matched',
						},
						observed: {
							verdict: partialNoResumeAttempt.success ? 'allow' : 'refuse',
							gate: partialNoResumeAttempt.success
								? 'allow'
								: isFoundryError(partialNoResumeAttempt.error) &&
									  typeof partialNoResumeAttempt.error.context?.['gate'] === 'string'
									? partialNoResumeAttempt.error.context['gate']
									: 'unexpected',
						},
					},
					{
						label: 'publish-10-mismatch',
						subject: {
							release: 'valid',
							zone: 'sovereign',
							seal: 'intact',
							containment: 'intact',
							checksums: 'valid',
							parity: 'matched',
							scan: 'clean',
							remote: 'partial_mismatch',
							resume: false,
							dry: false,
							verified: 'matched',
						},
						observed: {
							verdict: partialMismatchNoResumeAttempt.success ? 'allow' : 'refuse',
							gate: partialMismatchNoResumeAttempt.success
								? 'allow'
								: isFoundryError(partialMismatchNoResumeAttempt.error) &&
									  typeof partialMismatchNoResumeAttempt.error.context?.['gate'] === 'string'
									? partialMismatchNoResumeAttempt.error.context['gate']
									: 'unexpected',
						},
					},
					{
						label: 'publish-11',
						subject: {
							release: 'valid',
							zone: 'sovereign',
							seal: 'intact',
							containment: 'intact',
							checksums: 'valid',
							parity: 'matched',
							scan: 'clean',
							remote: 'partial_mismatch',
							resume: true,
							dry: false,
							verified: 'matched',
						},
						observed: {
							verdict: partialMismatchResumeAttempt.success ? 'allow' : 'refuse',
							gate: partialMismatchResumeAttempt.success
								? 'allow'
								: isFoundryError(partialMismatchResumeAttempt.error) &&
									  typeof partialMismatchResumeAttempt.error.context?.['gate'] === 'string'
									? partialMismatchResumeAttempt.error.context['gate']
									: 'unexpected',
						},
					},
					{
						label: 'publish-12',
						subject: {
							release: 'valid',
							zone: 'sovereign',
							seal: 'intact',
							containment: 'intact',
							checksums: 'valid',
							parity: 'matched',
							scan: 'clean',
							remote: 'absent',
							resume: false,
							dry: false,
							verified: 'mismatch',
						},
						observed: {
							verdict: mismatchAttempt.success ? 'allow' : 'refuse',
							gate: mismatchAttempt.success
								? 'allow'
								: isFoundryError(mismatchAttempt.error) &&
									  typeof mismatchAttempt.error.context?.['gate'] === 'string'
									? mismatchAttempt.error.context['gate']
									: 'unexpected',
						},
					},
					{
						label: 'publish-12-resume',
						subject: {
							release: 'valid',
							zone: 'sovereign',
							seal: 'intact',
							containment: 'intact',
							checksums: 'valid',
							parity: 'matched',
							scan: 'clean',
							remote: 'absent',
							resume: true,
							dry: false,
							verified: 'mismatch',
						},
						observed: {
							verdict: mismatchResumeAttempt.success ? 'allow' : 'refuse',
							gate: mismatchResumeAttempt.success
								? 'allow'
								: isFoundryError(mismatchResumeAttempt.error) &&
									  typeof mismatchResumeAttempt.error.context?.['gate'] === 'string'
									? mismatchResumeAttempt.error.context['gate']
									: 'unexpected',
						},
					},
					{
						label: 'publish-13',
						subject: {
							release: 'valid',
							zone: 'sovereign',
							seal: 'intact',
							containment: 'intact',
							checksums: 'valid',
							parity: 'matched',
							scan: 'clean',
							remote: 'partial_match',
							resume: true,
							dry: false,
							verified: 'mismatch',
						},
						observed: {
							verdict: partialVerifyFailAttempt.success ? 'allow' : 'refuse',
							gate: partialVerifyFailAttempt.success
								? 'allow'
								: isFoundryError(partialVerifyFailAttempt.error) &&
									  typeof partialVerifyFailAttempt.error.context?.['gate'] === 'string'
									? partialVerifyFailAttempt.error.context['gate']
									: 'unexpected',
						},
					},
					{
						label: 'publish-14',
						subject: {
							release: 'valid',
							zone: 'sovereign',
							seal: 'intact',
							containment: 'intact',
							checksums: 'valid',
							parity: 'matched',
							scan: 'clean',
							remote: 'absent',
							resume: false,
							dry: false,
							verified: 'matched',
						},
						observed: {
							verdict: liveResult.matched === true ? 'allow' : 'refuse',
							gate: liveResult.matched === true ? 'allow' : 'publish',
						},
					},
					{
						label: 'publish-14-resume',
						subject: {
							release: 'valid',
							zone: 'sovereign',
							seal: 'intact',
							containment: 'intact',
							checksums: 'valid',
							parity: 'matched',
							scan: 'clean',
							remote: 'absent',
							resume: true,
							dry: false,
							verified: 'matched',
						},
						observed: {
							verdict: liveResumeResult.matched === true ? 'allow' : 'refuse',
							gate: liveResumeResult.matched === true ? 'allow' : 'publish',
						},
					},
					{
						label: 'publish-15',
						subject: {
							release: 'valid',
							zone: 'sovereign',
							seal: 'intact',
							containment: 'intact',
							checksums: 'valid',
							parity: 'matched',
							scan: 'clean',
							remote: 'partial_match',
							resume: true,
							dry: false,
							verified: 'matched',
						},
						observed: {
							verdict: partialResumeLiveResult.matched === true ? 'allow' : 'refuse',
							gate: partialResumeLiveResult.matched === true ? 'allow' : 'publish',
						},
					},
				]

				expect(dryResult.matched).toBeUndefined()
				expect(memoryClient.uploads.at(-1)?.name).toBe('manifest.json')
				expect(scanMatrixCases(publishMatrix, cases)).toEqual([])
			} finally {
				seal.close()
				emptySeal.close()
			}
		} finally {
			scratch.destroy()
		}
	})
})

describe('Foundry TLA-ts concurrency models', () => {
	it('lists every tracked TLA-ts specification 1:1 with TLA_CASES', () => {
		expect(listTLASpecs(TLA_DIRECTORY)).toStrictEqual(
			[...TLA_CASES.map((entry) => entry.name)].sort(),
		)
	})

	it.for(TLA_CASES)(
		'verifies $name TLA-ts model and negative controls',
		{ timeout: 60_000 },
		async (entry) => {
			const source = readTLASpec(TLA_DIRECTORY, entry.name)
			const citationFindings = scanTLACitations(PACKAGE_ROOT, entry, source)
			expect(renderTLAFindings(citationFindings)).toBe('')
			const result = await scanTLA(tla, entry, source)
			expect(renderTLAFindings(result.findings)).toBe('')
			expect(result.distinct).toBeGreaterThan(0)
		},
	)
})
