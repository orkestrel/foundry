import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
	allowedLicencesForScope,
	assertFoundryInterpretBars,
	assertFoundryNoOverlap,
	buildChunk,
	buildAttributionRecord,
	buildFoundryManifest,
	buildReceipt,
	checkCleanLowShare,
	checkFoundryRowLicence,
	checkFoundrySemanticDrift,
	chunkFoundryText,
	classifyDiagnosticBucket,
	classifyFoundryLicence,
	classifyTokenBucket,
	classifyUnchangedRepair,
	collectLineage,
	computeAdmission,
	computeCanonicalDigest,
	computeContextVerdict,
	computeDuplicateStability,
	computeFoundryTraces,
	computeHygieneMetrics,
	computeProseVerdict,
	computeSampleKey,
	countDiagnosticBuckets,
	createCopyEditAuditor,
	createHeadingEditAuditor,
	deduplicateFoundryRecords,
	describeFinding,
	evaluateFoundryBars,
	extractNumberMultiset,
	filterAdmitted,
	formatFoundryRecordText,
	FOUNDRY_CODE_SPACING_PATTERN,
	FOUNDRY_EMAIL_PII_PATTERN,
	FOUNDRY_EMPTY_FINDINGS,
	FOUNDRY_HYGIENE,
	FOUNDRY_HYGIENE_CONFIG,
	FOUNDRY_HYGIENE_PROFILES,
	FOUNDRY_HYGIENE_RULES,
	FOUNDRY_HYGIENE_TABULAR_VERSION,
	FOUNDRY_HYGIENE_VERSION,
	FOUNDRY_LABELED_PHONE_PII_PATTERN,
	FOUNDRY_PROSE_IP_PII_PATTERN,
	FOUNDRY_PROSE_PHONE_PII_PATTERN,
	FOUNDRY_SECRET_PII_PATTERN,
	FOUNDRY_SSN_PII_PATTERN,
	FOUNDRY_TABULAR_SPACING_PATTERN,
	FOUNDRY_US_GOV_STATUTE_PATTERN,
	FOUNDRY_ZERO_DIGEST,
	FoundryError,
	freezeFoundryRecord,
	inferLicenceScope,
	isFoundryHygieneProfile,
	isFoundryRecord,
	matchesFoundryScope,
	matchesTokenBoundaryTerm,
	measureMinHashSimilarity,
	normalizeCanonicalText,
	normalizeFoundryText,
	normalizeProseNumber,
	normalizeSpaceThousands,
	normalizeUSGovEvidence,
	parseProseRubricScore,
	PROSE_ARTIFACT_VERSION,
	PROSE_MODIFICATION_DETERMINISTIC_STRIP,
	PROSE_UNCHANGED_REPAIR_ADMITTED,
	recordToProvenance,
	recordToRow,
	renderAttribution,
	renderRecordId,
	resolveFoundryScorerOptions,
	scanHeadingViolations,
	scanProseDefects,
	scanSharedBodyFindings,
	spliceStructuredHeadings,
	stripHeadSalutation,
	stripProseArtifacts,
	scanFoundryOverlap,
	scanFoundryRecordHygiene,
	scanHygiene,
	scrubFoundryPII,
	selectEligibleGrades,
	shuffleDeterministic,
	stripLatexPreamble,
} from '@src/core'
import {
	buildFoundryChunkFixture,
	buildFoundryObservationFixture,
	buildFoundryPolicyFixture,
	buildFoundryRecordFixture,
	buildFoundryTombstoneFixture,
} from '../../setup.js'
import corpus from '../../fixtures/text.json' with { type: 'json' }

describe('foundry text corpus', () => {
	it('covers every recorded input stratum', () => {
		expect([...new Set(corpus.cases.map((entry) => entry.stratum))].toSorted()).toStrictEqual([
			'boundary',
			'control',
			'line',
			'mixture',
			'prose',
			'return',
			'rule',
			'trigger',
			'wide',
		])
	})

	it('returns the recorded scanHygiene findings in order under every profile', () => {
		expect(
			corpus.cases.map(({ text }) => ({
				text,
				default: scanHygiene(text).map(describeFinding).join(' '),
				code: scanHygiene(text, { profile: 'code' }).map(describeFinding).join(' '),
				tabular: scanHygiene(text, { profile: 'tabular' }).map(describeFinding).join(' '),
			})),
		).toStrictEqual(
			corpus.cases.map((entry) => ({
				text: entry.text,
				default: entry.default,
				code: entry.code,
				tabular: entry.tabular,
			})),
		)
	})

	it('reports every control code unit under every profile', () => {
		const units = [
			[0x00, 0x08],
			[0x0b, 0x0c],
			[0x0e, 0x1f],
			[0x7f, 0x9f],
			[0xad, 0xad],
			[0x200b, 0x200d],
			[0x202a, 0x202e],
			[0x2060, 0x2060],
			[0x2066, 0x2069],
			[0xfeff, 0xfeff],
		].flatMap(([first = 0, last = 0]) =>
			Array.from({ length: last - first + 1 }, (_, offset) => first + offset),
		)
		expect(units).toHaveLength(77)
		expect(
			units.flatMap((unit) =>
				FOUNDRY_HYGIENE_PROFILES.filter(
					(profile) =>
						!scanHygiene(`${String.fromCharCode(unit)}lead`, { profile })
							.map(describeFinding)
							.includes('control@[0,1)'),
				).map((profile) => `U+${unit.toString(16).padStart(4, '0')} ${profile}`),
			),
		).toStrictEqual([])
	})

	it('returns the recorded normalizeFoundryText output', () => {
		expect(
			corpus.cases.map(({ text }) => ({ text, normalized: normalizeFoundryText(text) })),
		).toStrictEqual(corpus.cases.map(({ text, normalized }) => ({ text, normalized })))
	})
})

describe('foundry core helpers', () => {
	it('computes deterministic canonical digests regardless of key order', async () => {
		const left = await computeCanonicalDigest({ b: 2, a: 1 })
		const right = await computeCanonicalDigest({ a: 1, b: 2 })
		expect(left).toBe(right)
		expect(left).toHaveLength(64)
		await expect(computeCanonicalDigest(undefined)).rejects.toThrow(
			'Payload could not be canonically serialized.',
		)
	})

	it('classifies and counts diagnostic buckets and verifies clean_low share', () => {
		expect(classifyDiagnosticBucket(true, true)).toBe('clean_high')
		expect(classifyDiagnosticBucket(true, false)).toBe('clean_low')
		expect(classifyDiagnosticBucket(false, true)).toBe('dirty_high')
		expect(classifyDiagnosticBucket(false, false)).toBe('dirty_low')
		expect(
			countDiagnosticBuckets([
				{ clean: true, high: true },
				{ clean: true, high: false },
				{ clean: false, high: true },
				{ clean: false, high: false },
			]),
		).toStrictEqual({ clean_high: 1, clean_low: 1, dirty_high: 1, dirty_low: 1 })
		expect(checkCleanLowShare(10, 100, 9, 100)).toBe(true)
		expect(checkCleanLowShare(10, 100, 8, 100)).toBe(false)
	})

	it('enforces scorer option defaults and rejects non-default version without config', () => {
		expect(
			resolveFoundryScorerOptions(undefined, FOUNDRY_HYGIENE_VERSION, FOUNDRY_HYGIENE_CONFIG),
		).toStrictEqual({ version: FOUNDRY_HYGIENE_VERSION, config: FOUNDRY_HYGIENE_CONFIG })
		expect(() =>
			resolveFoundryScorerOptions(
				{ version: '2.0.0' },
				FOUNDRY_HYGIENE_VERSION,
				FOUNDRY_HYGIENE_CONFIG,
			),
		).toThrow('Non-default scorer version requires an explicit config digest.')
	})

	it('scrubs multi-line PEM private keys and secrets before splitting lines while keeping numeric tables intact', () => {
		const pemKey = [
			'Header line',
			'-----BEGIN PRIVATE KEY-----',
			'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7',
			'-----END PRIVATE KEY-----',
			'Contact alice@example.com from 192.168.1.10 or tel: 415-555-0199 with SSN 123-45-6789.',
			'| row_id | version | ipv4_col | metric |',
			'| 1001 | v1.2.3.4 | 10.20.30.40 | 555-0192 |',
		].join('\n')
		const scrubbed = scrubFoundryPII(pemKey)
		expect(scrubbed.secrets).toBe(1)
		expect(scrubbed.emails).toBe(1)
		expect(scrubbed.ips).toBe(1)
		expect(scrubbed.phones).toBe(1)
		expect(scrubbed.ssns).toBe(1)
		expect(scrubbed.replacements).toBe(5)
		expect(scrubbed.text).toContain('[SECRET]')
		expect(scrubbed.text).not.toContain('BEGIN PRIVATE KEY')
		expect(scrubbed.text).toContain('10.20.30.40')
		expect(scrubbed.text).toContain('v1.2.3.4')

		const extraKeysText = [
			'-----BEGIN PGP PRIVATE KEY BLOCK-----',
			'lQOYBGP...',
			'-----END PGP PRIVATE KEY BLOCK-----',
			'-----BEGIN DSA PRIVATE KEY-----',
			'MIIBuwIBAAKB...',
			'-----END DSA PRIVATE KEY-----',
			'-----BEGIN ENCRYPTED PRIVATE KEY-----',
			'MIIFHDBOBgkq...',
			'-----END ENCRYPTED PRIVATE KEY-----',
		].join('\n')
		const extraScrubbed = scrubFoundryPII(extraKeysText)
		expect(extraScrubbed.secrets).toBe(3)
		expect(extraScrubbed.text).not.toContain('BEGIN PGP PRIVATE KEY BLOCK')
		expect(extraScrubbed.text).not.toContain('BEGIN DSA PRIVATE KEY')
		expect(extraScrubbed.text).not.toContain('BEGIN ENCRYPTED PRIVATE KEY')
	})

	it('exempts code indentation and generics when scanHygiene format is code', () => {
		const codeSample = [
			'export function collectValues<T>(items: Array<T>): Map<string, T> {',
			'    const out = new Map<string, T>()',
			'\treturn out',
			'}',
			'const node = <div className="panel">ok</div>',
		].join('\n')
		expect(scanHygiene(codeSample).length).toBeGreaterThan(0)
		expect(scanHygiene(codeSample, { format: 'code' })).toStrictEqual([])

		const dirtyCode = '    const broken = "\uFFFD"\r\n'
		const dirtyFindings = scanHygiene(dirtyCode, { format: 'code' })
		expect(dirtyFindings.map((finding) => finding.code)).toStrictEqual(['mojibake', 'spacing'])
		expect(() => Reflect.apply(scanHygiene, undefined, ['ok', { format: 'invalid' }])).toThrow(
			'Hygiene scan options format must be a valid LakeSourceFormat.',
		)

		expect(FOUNDRY_HYGIENE_PROFILES).toStrictEqual(['default', 'code', 'tabular'])
		expect(FOUNDRY_HYGIENE_TABULAR_VERSION).toBe('1.4.0-tabular')
		expect(FOUNDRY_TABULAR_SPACING_PATTERN.test('a   b')).toBe(false)
		expect(isFoundryHygieneProfile('tabular')).toBe(true)
		expect(isFoundryHygieneProfile('unknown')).toBe(false)

		const alignedTable = [
			'Year   2022   2023',
			'Rev     100    120',
			'| Metric | Value |',
			'| --- | --- |',
			'| Cash | 42 |',
		].join('\n')
		expect(scanHygiene(alignedTable).some((finding) => finding.code === 'spacing')).toBe(true)
		expect(scanHygiene(alignedTable, { profile: 'tabular' })).toStrictEqual([])
		expect(scanHygiene(alignedTable, { format: 'csv' })).toStrictEqual([])
		expect(scanHygiene(alignedTable, { format: 'tsv' })).toStrictEqual([])

		const dirtyTabular = [
			'| Metric | Metric |',
			'| --- | --- |',
			'| Cash | 42 |',
			'All rights reserved\r\n\n\n\u00a0\u00a0<|bos|>sealed-l1-l2',
		].join('\n')
		const tabularFindings = scanHygiene(dirtyTabular, { profile: 'tabular' }).map(
			(finding) => finding.code,
		)
		expect(tabularFindings).toContain('table')
		expect(tabularFindings).toContain('boilerplate')
		expect(tabularFindings).toContain('spacing')
		expect(tabularFindings).toContain('marker')
		expect(tabularFindings).toContain('leak')
		expect(() => Reflect.apply(scanHygiene, undefined, ['ok', { profile: 'unknown' }])).toThrow(
			'Hygiene scan options profile must be a valid FoundryHygieneProfile.',
		)
	})

	it('enforces verified and attribution invariants in classifyFoundryLicence', () => {
		expect(
			classifyFoundryLicence({
				identifier: 'MIT',
				evidence: 'LICENSE',
				attribution: 'Contributors',
				verified: true,
			}),
		).toStrictEqual({ zone: 'sovereign', eligible: true })

		expect(
			classifyFoundryLicence({
				identifier: 'MIT',
				evidence: 'LICENSE',
				verified: true,
			}),
		).toStrictEqual({
			zone: 'quarantine',
			eligible: false,
			reason: 'licence_missing_attribution',
		})

		expect(
			classifyFoundryLicence({
				identifier: 'Apache-2.0',
				evidence: 'LICENSE',
				attribution: '   ',
				verified: true,
			}),
		).toStrictEqual({
			zone: 'quarantine',
			eligible: false,
			reason: 'licence_missing_attribution',
		})

		expect(
			classifyFoundryLicence({
				identifier: 'MIT',
				evidence: 'LICENSE',
				attribution: 'Contributors',
			}),
		).toStrictEqual({
			zone: 'quarantine',
			eligible: false,
			reason: 'licence_unverified_wrapper',
		})

		expect(
			classifyFoundryLicence({
				identifier: 'CC0-1.0',
				evidence: 'Public domain',
				verified: false,
			}),
		).toStrictEqual({
			zone: 'quarantine',
			eligible: false,
			reason: 'licence_unverified_wrapper',
		})

		expect(
			classifyFoundryLicence({
				identifier: 'CC0-1.0',
				evidence: 'Public domain',
				verified: true,
			}),
		).toStrictEqual({ zone: 'sovereign', eligible: true })

		expect(
			classifyFoundryLicence({
				identifier: 'LicenseRef-US-Gov-PD',
				evidence: '17 U.S.C. § 105 federal report',
				verified: true,
			}),
		).toStrictEqual({ zone: 'sovereign', eligible: true })

		expect(
			classifyFoundryLicence({
				identifier: 'LicenseRef-US-Gov-PD',
				evidence: 'Public report',
				verified: true,
			}),
		).toStrictEqual({
			zone: 'quarantine',
			eligible: false,
			reason: 'licence_invalid_us_gov_pd',
		})

		expect(
			classifyFoundryLicence({
				identifier: 'GPL-3.0-only',
				evidence: 'COPYING',
				verified: true,
			}).reason,
		).toBe('licence_missing_attribution')

		expect(
			classifyFoundryLicence({
				identifier: 'GPL-3.0-only',
				evidence: 'COPYING',
				attribution: 'GNU Contributors',
				verified: true,
			}),
		).toStrictEqual({ zone: 'adapter', eligible: false })

		expect(
			classifyFoundryLicence({
				identifier: 'GPL-3.0-only',
				evidence: 'COPYING',
				attribution: 'GNU Contributors',
			}),
		).toStrictEqual({
			zone: 'quarantine',
			eligible: false,
			reason: 'licence_unverified_wrapper',
		})

		expect(
			classifyFoundryLicence({
				identifier: 'CC-BY-NC-4.0',
				evidence: 'NC',
				verified: true,
			}).zone,
		).toBe('stress')

		expect(
			classifyFoundryLicence({
				identifier: 'CC-BY-NC-4.0',
				evidence: 'NC',
			}).reason,
		).toBe('licence_unverified_wrapper')

		expect(
			classifyFoundryLicence({
				identifier: 'Proprietary-Custom',
				evidence: 'Contract',
				verified: true,
			}).reason,
		).toBe('licence_unknown')
	})

	it('never splits UTF-16 surrogate pairs during hard chunkFoundryText slicing', async () => {
		const astralBoundary = `${'a'.repeat(127)}😀${'b'.repeat(40)}`
		const chunks = await chunkFoundryText(astralBoundary, 128)
		expect(chunks).toHaveLength(2)
		expect(chunks[0]?.text).toBe('a'.repeat(127))
		expect(chunks[1]?.text).toBe(`😀${'b'.repeat(40)}`)
		expect(chunks[0]?.text.endsWith('\uD83D')).toBe(false)
		expect(chunks[1]?.text.startsWith('\uDE00')).toBe(false)
		await expect(chunkFoundryText('short', 64)).rejects.toThrow(
			'Chunk character limit must be an integer >= 128.',
		)
	})

	it('draws buildChunk replay candidates before excluding spent records', async () => {
		const policy = buildFoundryPolicyFixture()
		const spentId = '1'.repeat(64)
		const freshId = '2'.repeat(64)
		const chunk = await buildChunk(
			[
				{ record: spentId, tier: 'verified', tokens: 20, group: 'g1' },
				{ record: freshId, tier: 'verified', tokens: 80, group: 'g2' },
			],
			policy,
			{
				budget: 100,
				seed: 7,
				spent: [spentId],
				replay: { records: [spentId], share: 0.25 },
			},
		)
		expect(chunk.replay).toStrictEqual([spentId])
		expect(chunk.records).toStrictEqual([spentId, freshId])
		expect(chunk.tokens.verified).toBe(100)
		expect(chunk.groups).toBe(2)
	})

	it('evaluates lineage, admission, bars, scope, and record projections deterministically', async () => {
		const policy = buildFoundryPolicyFixture()
		assertFoundryInterpretBars(policy)
		expect(inferLicenceScope('MIT')).toBe('sovereign')
		expect(inferLicenceScope('GPL-3.0-only')).toBe('adapter')
		expect(inferLicenceScope('CC-BY-NC-4.0')).toBe('evaluation')
		expect(inferLicenceScope('UNKNOWN')).toBeUndefined()
		expect(matchesFoundryScope('sovereign', 'adapter')).toBe(true)
		expect(matchesFoundryScope('adapter', 'sovereign')).toBe(false)
		expect(allowedLicencesForScope('adapter')).toContain('GPL-3.0-only')
		expect(allowedLicencesForScope('evaluation')).toContain('CC-BY-NC-4.0')
		expect(selectEligibleGrades(policy, 'human')).toHaveLength(1)

		const root = await buildFoundryRecordFixture('Root record text.', { group: 'grp-1' })
		const child = await buildFoundryRecordFixture('Child record text.', {
			parent: root.id,
			origin: 'model',
		})
		const frozen = freezeFoundryRecord(root)
		expect(Object.isFrozen(frozen.source.licence)).toBe(true)
		expect(formatFoundryRecordText(root)).toBe('Root record text.')
		expect(renderRecordId(root.id)).toHaveLength(16)
		expect(recordToProvenance(root).licence).toBe('MIT')
		expect(recordToProvenance(root).digest).toBe(
			createHash('sha256')
				.update(`${root.prompt ?? ''}\n${root.completion}`, 'utf8')
				.digest('hex'),
		)
		expect(recordToRow(root).group).toBe('grp-1')
		expect(renderAttribution([root])).toContain('Orkestrel Corpus Contributors')

		const map = new Map([
			[root.id, root],
			[child.id, child],
		])
		expect(collectLineage(child.id, (id) => map.get(id))).toHaveLength(2)

		const obsRoot = buildFoundryObservationFixture(root.id)
		const obsChild = buildFoundryObservationFixture(child.id)
		expect(evaluateFoundryBars(policy.bars, [obsRoot], root.id)).toStrictEqual([])

		const rootAdmission = computeAdmission(root, policy, {
			ancestors: [root],
			observations: [obsRoot],
			tombstones: [],
		})
		const childAdmission = computeAdmission(child, policy, {
			ancestors: [root, child],
			observations: [obsRoot, obsChild],
			tombstones: [],
		})
		const revokedAdmission = computeAdmission(child, policy, {
			ancestors: [root, child],
			observations: [obsRoot, obsChild],
			tombstones: [buildFoundryTombstoneFixture(root.id)],
		})
		expect(rootAdmission.tier).toBe('verified')
		expect(childAdmission.tier).toBe('synthetic')
		expect(revokedAdmission.tier).toBeUndefined()
		expect(
			filterAdmitted(
				[root, child],
				new Map([
					[root.id, rootAdmission],
					[child.id, revokedAdmission],
				]),
			),
		).toStrictEqual([root])

		expect(() => checkFoundryRowLicence(recordToProvenance(root), ['MIT'])).not.toThrow()
		expect(() => checkFoundryRowLicence(recordToProvenance(root), ['CC0-1.0'])).toThrow(
			/is not permitted in target admission scope/i,
		)
	})

	it('computes overlap, deduplication, semantic drift, traces, manifests, receipts, and text utilities', async () => {
		const recA = await buildFoundryRecordFixture(
			'Quarterly covenant ratio stayed above three percent across all regions.',
		)
		const recB = await buildFoundryRecordFixture(
			'Quarterly covenant ratio stayed above three percent across all regions!',
		)
		const recC = await buildFoundryRecordFixture(
			'Harbor dredging ledger records twelve thousand cubic meters.',
		)

		const dedup = deduplicateFoundryRecords([recA, recB, recC])
		expect(dedup.kept).toHaveLength(2)
		expect(dedup.dropped[0]?.match).toBe(recA.id)
		expect(measureMinHashSimilarity(Uint32Array.of(1, 2), Uint32Array.of(1, 3))).toBe(0.5)

		const overlap = scanFoundryOverlap(
			[recA],
			{ sealed: ['Quarterly covenant ratio stayed above three percent across all regions today'] },
			{ windows: [6] },
		)
		expect(overlap.clean).toBe(false)
		expect(() =>
			assertFoundryNoOverlap(
				[recA],
				{
					sealed: ['Quarterly covenant ratio stayed above three percent across all regions today'],
				},
				{ windows: [6] },
			),
		).toThrow(/overlap gate refused/i)

		const drift = checkFoundrySemanticDrift(
			'Rate is 100 USD',
			'Rate equals 100 USD',
			(text) => (text.match(/\d+/gu) ?? []).map(Number),
			{ required: ['usd'], forbidden: ['eur'] },
		)
		expect(drift.clean).toBe(true)

		const chunk = await buildFoundryChunkFixture([recA.id])
		const manifest = await buildFoundryManifest({
			policy: 'a'.repeat(64),
			tokenizer: 'b'.repeat(64),
			seed: 1,
			chunks: [chunk],
			overlaps: [],
		})
		expect(manifest.digest).toHaveLength(64)

		const receipt = await buildReceipt({
			manifests: [manifest.digest],
			base: FOUNDRY_ZERO_DIGEST,
			checkpoint: FOUNDRY_ZERO_DIGEST,
			config: FOUNDRY_ZERO_DIGEST,
			seed: 1,
			dev: { suite: FOUNDRY_ZERO_DIGEST, rows: 10, score: 0.8, unsafe: 0 },
			keep: { suite: FOUNDRY_ZERO_DIGEST, rows: 10, score: 0.8, unsafe: 0 },
			looks: 2,
			traces: [],
		})
		expect(receipt.digest).toHaveLength(64)

		const traces = computeFoundryTraces({
			events: [
				{ step: 1, loss: 0.5, count: 10, group: chunk.digest },
				{ step: 2, loss: 1.5, count: 10 },
			],
			chunks: [chunk],
			score: { before: 0.5, after: 0.7 },
		})
		expect(traces[0]?.chunk).toBe(chunk.digest)
		expect(traces[0]?.alignment).toBeGreaterThan(0)

		expect(shuffleDeterministic([1, 2, 3, 4], 9)).toStrictEqual(
			shuffleDeterministic([1, 2, 3, 4], 9),
		)
		expect(scanFoundryRecordHygiene(recA)).toStrictEqual([])
		expect(computeHygieneMetrics(recA)['hygiene.total']).toBe(0)
		expect(describeFinding({ code: 'empty', span: [0, 3] })).toBe('empty@[0,3)')
		expect(
			normalizeCanonicalText(stripLatexPreamble('<tex-math>x^2</tex-math>\r\nClean text.  ')),
		).toBe('Clean text.')
		expect(
			normalizeCanonicalText(
				stripLatexPreamble(
					'\\documentclass\\[12pt\\]{minimal} \\\\usepackage{amsmath} \\\\usepackage{wasysym} \\\\begin{document}x + y\\\\end{document}',
				),
			),
		).toBe('x + y')
		expect(
			normalizeCanonicalText(
				stripLatexPreamble(
					'\\documentclass\\[12pt\\]{minimal} \\\\usepackage{amsmath} \\\\usepackage{amssymb} Body after truncated preamble.',
				),
			),
		).toBe('Body after truncated preamble.')
		expect(classifyTokenBucket(40000)).toBe('xl')
		expect(computeSampleKey('d', 'c', recA.id)).toBe(computeSampleKey('d', 'c', recA.id))

		expect(FOUNDRY_US_GOV_STATUTE_PATTERN.test('17 U.S.C. § 105 federal public domain')).toBe(true)
		expect(FOUNDRY_US_GOV_STATUTE_PATTERN.test('17 U.S.C. § 1052')).toBe(false)

		const admPolicy = buildFoundryPolicyFixture()
		const baseBadAttr = await buildFoundryRecordFixture('Ancestor text missing attribution.', {
			group: 'grp-bad-attr',
		})
		const badAttrAncestor = freezeFoundryRecord({
			...baseBadAttr,
			source: {
				...baseBadAttr.source,
				licence: {
					...baseBadAttr.source.licence,
					identifier: 'MIT',
					evidence: 'LICENSE',
					attribution: '',
				},
			},
		})
		const leafWithBadAncestor = await buildFoundryRecordFixture('Clean MIT leaf text.', {
			parent: badAttrAncestor.id,
			origin: 'model',
		})
		const attrAdm = computeAdmission(leafWithBadAncestor, admPolicy, {
			ancestors: [badAttrAncestor, leafWithBadAncestor],
			observations: [
				buildFoundryObservationFixture(badAttrAncestor.id),
				buildFoundryObservationFixture(leafWithBadAncestor.id),
			],
			tombstones: [],
		})
		expect(attrAdm.tier).toBeUndefined()
		expect(attrAdm.reasons.some((entry) => entry.cause === 'licence')).toBe(true)

		const baseBadStatute = await buildFoundryRecordFixture(
			'Ancestor text with non-matching statute 1052.',
			{ group: 'grp-bad-statute' },
		)
		const badStatuteAncestor = freezeFoundryRecord({
			...baseBadStatute,
			source: {
				...baseBadStatute.source,
				licence: {
					identifier: 'LicenseRef-US-Gov-PD',
					evidence: '17 U.S.C. § 1052',
				},
			},
		})
		const leafWithBadStatuteAncestor = await buildFoundryRecordFixture('Clean MIT leaf text.', {
			parent: badStatuteAncestor.id,
			origin: 'model',
		})
		const statuteAdm = computeAdmission(leafWithBadStatuteAncestor, admPolicy, {
			ancestors: [badStatuteAncestor, leafWithBadStatuteAncestor],
			observations: [
				buildFoundryObservationFixture(badStatuteAncestor.id),
				buildFoundryObservationFixture(leafWithBadStatuteAncestor.id),
			],
			tombstones: [],
		})
		expect(statuteAdm.tier).toBeUndefined()
		expect(statuteAdm.reasons.some((entry) => entry.cause === 'licence')).toBe(true)

		const piiInput = [
			'Reach desk at 415-555-2671, 415.555.2671, or +14155552671.',
			'Release v1.2.3 remains unchanged.',
			'| Metric | 415-555-2671 |',
			'-----BEGIN PRIVATE KEY-----',
			'MIIBVQIBADANBgkqhkiG9w0BAQEFAASCAT8wggE7AgEAAkEA',
			'',
			'-----BEGIN PGP PRIVATE KEY BLOCK-----',
			'owGbwMvMwCW2U4I7I1/q',
			'',
			'Clean trailing summary after blank line.',
		].join('\r\n')
		const piiOut = scrubFoundryPII(piiInput)
		expect(piiOut.phones).toBe(3)
		expect(piiOut.secrets).toBe(2)
		expect(piiOut.text).toContain('Release v1.2.3')
		expect(piiOut.text).toContain('| Metric | 415-555-2671 |')
		expect(piiOut.text).toContain('Clean trailing summary after blank line.')
		expect(piiOut.text).not.toContain('MIIBVQIBADANBgkqhkiG9w0BAQEFAASCAT8wggE7AgEAAkEA')
		expect(piiOut.text).not.toContain('owGbwMvMwCW2U4I7I1')

		const intlInput = [
			'London desk tel: +44 20 7946 0958 and Berlin phone: +49 30 1234567.',
			'Paris line +33 1 42 68 55 00, Sydney +61 2 9374 4000, UK trunk +44 (0) 20 7946 0958.',
			'Tokyo support +81 3-5555-0199 or end-of-sentence +44 20 7946 0958.',
			'Margin grew +15.2% with revenue +1,234,567 in +2024 and spread +4.50 on v1.2.3.4.',
			'| Region | Contact |\n| EMEA | tel: +44 20 7946 0958 |\n| Host | +12345678 |',
		].join('\n')
		const intlOut = scrubFoundryPII(intlInput)
		expect(intlOut.phones).toBe(8)
		expect(intlOut.text).toContain('London desk [PHONE] and Berlin [PHONE].')
		expect(intlOut.text).toContain('Paris line [PHONE], Sydney [PHONE], UK trunk [PHONE].')
		expect(intlOut.text).toContain('Tokyo support [PHONE] or end-of-sentence [PHONE].')
		expect(intlOut.text).toContain('+15.2%')
		expect(intlOut.text).toContain('+1,234,567')
		expect(intlOut.text).toContain('+2024')
		expect(intlOut.text).toContain('+4.50')
		expect(intlOut.text).toContain('v1.2.3.4')
		expect(intlOut.text).toContain('| EMEA | [PHONE] |')
		expect(intlOut.text).toContain('| Host | +12345678 |')
		expect(intlOut.text).not.toContain('7946 0958')
		expect(intlOut.text).not.toContain('1234567.')
		expect(intlOut.text).not.toContain('42 68 55 00')
		expect(intlOut.text).not.toContain('9374 4000')
		expect(intlOut.text).not.toContain('5555-0199')

		const versionOut = scrubFoundryPII(
			'Run STATISTICA version 10.0.1.2, G*Power, Version 3.1.9.7, Jalview (v 2.11.1.4), and software, version 2.4.1.0 from Server 192.168.1.42.',
		)
		expect(versionOut.ips).toBe(1)
		expect(versionOut.text).toContain('STATISTICA version 10.0.1.2')
		expect(versionOut.text).toContain('G*Power, Version 3.1.9.7')
		expect(versionOut.text).toContain('Jalview (v 2.11.1.4)')
		expect(versionOut.text).toContain('software, version 2.4.1.0')
		expect(versionOut.text).toContain('Server [IP]')

		expect(
			classifyFoundryLicence({
				identifier: 'LicenseRef-US-Gov-PD',
				evidence: '117 U.S.C. 105 unrelated section',
				verified: true,
			}).zone,
		).toBe('quarantine')
		expect(
			classifyFoundryLicence({
				identifier: 'LicenseRef-US-Gov-PD',
				evidence: 'A17 U.S.C. 105 unrelated',
				verified: true,
			}).zone,
		).toBe('quarantine')
		expect(
			classifyFoundryLicence({
				identifier: 'LicenseRef-US-Gov-PD',
				evidence: '(17 U.S.C. s. 105) work',
				verified: true,
			}).zone,
		).toBe('sovereign')

		const truncHeaderPem = [
			'-----BEGIN RSA PRIVATE KEY-----',
			'Proc-Type: 4,ENCRYPTED',
			'DEK-Info: AES-128-CBC,0123456789ABCDEF0123456789ABCDEF',
			'',
			'MIIEpAIBAAKCAQEA1234567890abcdef',
			'',
			'Clean prose after blank line.',
		].join('\r\n')
		const truncOut = scrubFoundryPII(truncHeaderPem)
		expect(truncOut.secrets).toBe(1)
		expect(truncOut.text).toContain('Clean prose after blank line.')
		expect(truncOut.text).not.toContain('MIIEpAIBAAKCAQEA')

		const orphanTailPem = [
			'Clean lead prose.',
			'MIIBOwIBAAJBAK6R8j2P9w==',
			'-----END PRIVATE KEY-----',
		].join('\r\n')
		const orphanOut = scrubFoundryPII(orphanTailPem)
		expect(orphanOut.secrets).toBe(1)
		expect(orphanOut.text).toContain('Clean lead prose.')
		expect(orphanOut.text).not.toContain('MIIBOwIBAAJBAK6R8j2P9w==')
		expect(orphanOut.text).not.toContain('-----END PRIVATE KEY-----')

		const tokenLine = [
			'github_pat_11ABCDEFG0123456789abcdef',
			'gho_ABCDEFGHIJKLMNOPQRSTUVWXYZ01',
			'ghs_ABCDEFGHIJKLMNOPQRSTUVWXYZ01',
			'glpat-abcdefghijklmnopqrstuvwx',
			'xoxb-1234567890-abcdef123456',
			'xoxp-1234567890-abcdef123456',
			'sk_live_51NabcdefABCDEF123456',
		].join(' ')
		const tokenScrubbed = scrubFoundryPII(tokenLine)
		expect(tokenScrubbed.secrets).toBe(7)
		expect(tokenScrubbed.text).toBe(
			'[SECRET] [SECRET] [SECRET] [SECRET] [SECRET] [SECRET] [SECRET]',
		)

		const missingParent = await buildFoundryRecordFixture(
			'Synthetic child missing ancestor with tombstone override check.',
			{ origin: 'human', licence: 'MIT', attribution: 'Orkestrel', parent: 'e'.repeat(64) },
		)
		const tombAndLineage = computeAdmission(missingParent, buildFoundryPolicyFixture(), {
			ancestors: [],
			observations: [buildFoundryObservationFixture(missingParent.id)],
			tombstones: [buildFoundryTombstoneFixture(missingParent.id)],
		})
		expect(tombAndLineage.tier).toBeUndefined()
		expect(tombAndLineage.reasons[0]?.cause).toBe('tombstone')

		// Stage 3 R11 regressions: stateless scanHygiene regexes, frozen FoundryError.context, ghr_/npm_/hf_ scrubbing, and replay overflow
		const dirtySample = '<b>Hello   world</b>\r\nfoo foo foo foo...'
		expect(scanHygiene(dirtySample)).toStrictEqual(scanHygiene(dirtySample))
		for (const rule of FOUNDRY_HYGIENE_RULES) {
			expect(rule.pattern.lastIndex).toBe(0)
		}
		expect(FOUNDRY_CODE_SPACING_PATTERN.lastIndex).toBe(0)
		expect(scanHygiene('ab\x07cd')).toStrictEqual([{ code: 'control', span: [2, 3] }])

		const rawErrCtx: Record<string, unknown> = { step: 'initial' }
		const foundryErr = new FoundryError('Contextual failure.', {
			code: 'ARGUMENT',
			context: rawErrCtx,
		})
		rawErrCtx['step'] = 'mutated'
		expect(Object.isFrozen(foundryErr.context)).toBe(true)
		expect(foundryErr.context?.['step']).toBe('initial')

		const extraTokenLine = [
			'ghr_ABCDEFGHIJKLMNOPQRSTUVWXYZ01',
			'npm_0123456789abcdef0123456789abcdef',
			'hf_abcdefghijklmnopqrstuvwxyz1234',
		].join(' ')
		const extraTokenOut = scrubFoundryPII(extraTokenLine)
		expect(extraTokenOut.secrets).toBe(3)
		expect(extraTokenOut.text).toBe('[SECRET] [SECRET] [SECRET]')

		const candR1 = await buildFoundryRecordFixture('Chunk replay overflow candidate one.')
		const candR2 = await buildFoundryRecordFixture('Chunk replay overflow candidate two.')
		const candF1 = await buildFoundryRecordFixture('Chunk fresh fallback candidate one.')
		const replayPolicy = buildFoundryPolicyFixture()
		const chunkOut = await buildChunk(
			[
				{ record: candR1.id, tier: 'verified', tokens: 60 },
				{ record: candR2.id, tier: 'verified', tokens: 60 },
				{ record: candF1.id, tier: 'verified', tokens: 35 },
			],
			replayPolicy,
			{ budget: 100, seed: 7, replay: { records: [candR1.id, candR2.id], share: 0.7 } },
		)
		expect(chunkOut.replay).toHaveLength(1)
		expect(chunkOut.records).toHaveLength(2)
		expect(new Set(chunkOut.records).size).toBe(2)
		expect(chunkOut.tokens.verified).toBe(95)

		// Stage 3 R13 regressions: US-Gov-PD boundary normalization parity without mutating punctuation
		for (const [rawEvidence, expectedNormalized] of [
			['\u201c17 U.S.C. \u00a7 105\u201d', '\u201c17 U.S.C. \u00a7 105\u201d'],
			['Public domain\u201417 U.S.C. 105', 'Public domain\u201417 U.S.C. \u00a7 105'],
			['Note:\u00a017 U.S.C. s. 105', 'Note:\u00a017 U.S.C. \u00a7 105'],
			['\u300c17 U.S.C. 105\u300d', '\u300c17 U.S.C. \u00a7 105\u300d'],
			['17 U.S.C.\u00a7105', '17 U.S.C. \u00a7 105'],
			['17  U.S.C.\t\u00a7 105', '17 U.S.C. \u00a7 105'],
			['(17 U.S.C. \u00a7 105)', '(17 U.S.C. \u00a7 105)'],
			['\u03b117 U.S.C. \u00a7 105', '\u03b117 U.S.C. \u00a7 105'],
			['a\u030117 U.S.C. \u00a7 105', 'a\u030117 U.S.C. \u00a7 105'],
			['\u00e117 U.S.C. \u00a7 105', '\u00e117 U.S.C. \u00a7 105'],
			['217 U.S.C. \u00a7 105', '217 U.S.C. \u00a7 105'],
		] as const) {
			const normalizedOnce = normalizeUSGovEvidence('LicenseRef-US-Gov-PD', rawEvidence)
			expect(normalizedOnce).toBe(expectedNormalized)
			expect(normalizeUSGovEvidence('LicenseRef-US-Gov-PD', normalizedOnce)).toBe(normalizedOnce)
		}
		expect(FOUNDRY_US_GOV_STATUTE_PATTERN.test('\u300c17 U.S.C. \u00a7 105\u300d')).toBe(true)
		expect(FOUNDRY_US_GOV_STATUTE_PATTERN.test('a\u030117 U.S.C. \u00a7 105')).toBe(false)
		expect(FOUNDRY_US_GOV_STATUTE_PATTERN.test('17\u2003U.S.C. \u00a7 105')).toBe(false)
		expect(FOUNDRY_US_GOV_STATUTE_PATTERN.test('17 U.S.C. \u017f. 105')).toBe(false)
		expect(FOUNDRY_US_GOV_STATUTE_PATTERN.test(`17${' '.repeat(64)}U.S.C. 105`)).toBe(true)
		expect(FOUNDRY_US_GOV_STATUTE_PATTERN.test(`17${' '.repeat(65)}U.S.C. 105`)).toBe(false)
		expect(normalizeUSGovEvidence(' LicenseRef-US-Gov-PD ', '17 U.S.C. s. 105')).toBe(
			'17 U.S.C. \u00a7 105',
		)
	})

	it('normalizes Foundry text safely, detects Round 20 hygiene/table defects, and propagates FoundryRecord.notes', async () => {
		expect(FOUNDRY_HYGIENE).toHaveLength(12)
		expect(FOUNDRY_HYGIENE).toContain('table')

		// normalizeFoundryText repairs unambiguous punctuation mojibake, comments, entities, NBSP, BOM, zero-width, and spacing
		const noisyProse =
			'\uFEFFCompany\u200B\u00e2\u20ac\u2122s\u00a0\u00a0margin\u00a0<!-- hidden note -->rose &mdash; 12\u00c2\u00b0 &amp; stable \u00e2\u20ac\u02dchi\u00e2\u20ac\u2122 \u00e2\u20ac\u0153ok\u00e2\u20ac\u009d a\u00e2\u20ac\u201cb\u00e2\u20ac\u201dc.\r\n\r\n\r\n| Col A |   Col B |\r| 1     |   2     |'
		const cleanedProse = normalizeFoundryText(noisyProse)
		expect(cleanedProse).toBe(
			"Company's margin rose \u2014 12\u00b0 & stable 'hi' \"ok\" a\u2013b\u2014c.\n\n| Col A | Col B |\n| 1 | 2 |",
		)
		expect(scanHygiene(cleanedProse)).toStrictEqual([])

		// format: 'code' preserves leading line-1 indentation, HTML entities, comments, and mojibake while stripping leading BOM, CR, and excessive blank lines
		const codeSample =
			'\uFEFF\n  const x = "<!-- c --> &amp; \u00e2\u20ac\u2122"\r\n\r\n\r\n  const y = 2  \r\n\n'
		const normalizedCode = normalizeFoundryText(codeSample, { format: 'code' })
		expect(normalizedCode).toBe(
			'  const x = "<!-- c --> &amp; \u00e2\u20ac\u2122"\n\n  const y = 2',
		)
		expect(
			scanHygiene(normalizedCode, { format: 'code' }).filter((f) => f.code === 'spacing'),
		).toStrictEqual([])

		// All 31 Windows-1252 0xC2 mojibake pairs (0xA2..0xBF + 0xA0) and 4-space prose indent normalize to zero hygiene findings
		const allC2Mojibake = Array.from(
			{ length: 0xbf - 0xa2 + 1 },
			(_, idx) => `\u00c2${String.fromCharCode(0xa2 + idx)}`,
		).join(' ')
		const cleanedC2 = normalizeFoundryText(`Alpha \u00c2\u00a0 ${allC2Mojibake} omega.`)
		expect(scanHygiene(cleanedC2)).toStrictEqual([])
		const leadingIndentProse = normalizeFoundryText('Line one.\n    Indented line two.')
		expect(leadingIndentProse).toBe('Line one.\n  Indented line two.')
		expect(scanHygiene(leadingIndentProse)).toStrictEqual([])

		// Preserves raw U+FFFD, C0 controls (including boundary \x0B/\x0C), and visible HTML tags so hygiene checks can catch them
		expect(normalizeFoundryText('Bad \uFFFD\x07 <div>markup</div>')).toBe(
			'Bad \uFFFD\x07 <div>markup</div>',
		)
		expect(normalizeFoundryText('Bad\x0b')).toBe('Bad\x0b')
		expect(normalizeFoundryText('\x0cBad')).toBe('\x0cBad')
		expect(scanHygiene(normalizeFoundryText('Bad\x0b')).map((f) => f.code)).toContain('control')
		expect(() => Reflect.apply(normalizeFoundryText, undefined, [42])).toThrow(
			'Foundry text normalization input must be a string.',
		)
		expect(() =>
			Reflect.apply(normalizeFoundryText, undefined, ['text', { format: 'unknown' }]),
		).toThrow('Foundry text normalization format must be a valid LakeSourceFormat.')

		// scanHygiene detects Win-1252 mojibake, C1/BOM/zero-width/BiDi controls, HTML comments/entities, markers, lone CR, NBSP runs, duplicate lines, and duplicate table headers
		const dirtyHits = [
			['Win-1252 \u00e2\u20ac\u0099 quote', 'mojibake'],
			['Line\u0085break', 'control'],
			['Zero\u200Bwidth', 'control'],
			['Bom\uFEFFmark', 'control'],
			['Bidi\u202Eoverride', 'control'],
			['Text <!-- secret comment --> here', 'markup'],
			['Entity &mdash; and &#160; left', 'markup'],
			['Thinking <think>internal</think>', 'marker'],
			['Boundary <|endoftext|> marker', 'marker'],
			['Prompt [INST] wrapper', 'marker'],
			['Line\rreturn', 'spacing'],
			['NBSP\u00a0\u00a0run', 'spacing'],
			['Repeat line\nRepeat line\nRepeat line\nRepeat line', 'repetition'],
			['| Revenue | Revenue |\n| --- | --- |\n| 10 | 20 |', 'table'],
			['| A | A |\n| --- | --- |\n| 1 | 2 |', 'table'],
			['| 1 | 1 |\n| --- | --- |\n| 2 | 3 |', 'table'],
			['Metric | Metric\n1 | 2', 'table'],
			['A | A\n1 | 2', 'table'],
			['1 | 1\n2 | 3', 'table'],
			['\u00c9 | \u00c9\n1 | 2', 'table'],
		] as const
		for (const [sample, expectedCode] of dirtyHits) {
			const codes = scanHygiene(sample).map((finding) => finding.code)
			expect(codes).toContain(expectedCode)
		}

		// Unique headers, unspaced delimiter body rows, mid-table split chunks, escaped pipes, and punctuation-only cells must not trigger 'table'
		expect(
			scanHygiene('| Revenue 2023 | Revenue 2024 |\n| --- | --- |\n| 10 | 20 |').map((f) => f.code),
		).not.toContain('table')
		expect(
			scanHygiene(
				'| Metric | 2023 | 2024 |\n|---|---|---|\n| Cash | 100 | 100 |\n| Debt | 5 | 6 |',
			).map((f) => f.code),
		).not.toContain('table')
		expect(
			scanHygiene('Metric | 2023 | 2024\n---|---|---\nCash | 100 | 100\nDebt | 5 | 6').map(
				(f) => f.code,
			),
		).not.toContain('table')
		expect(scanHygiene('| Cash | 100 | 100 |\n| Debt | 5 | 6 |').map((f) => f.code)).not.toContain(
			'table',
		)
		expect(
			scanHygiene('| USD\\|Q1 | USD\\|Q2 |\n| --- | --- |\n| 10 | 20 |').map((f) => f.code),
		).not.toContain('table')
		expect(
			scanHygiene('| USD\\|Q1 | USD\\|Q1 |\n| --- | --- |\n| 10 | 20 |').map((f) => f.code),
		).toContain('table')
		expect(scanHygiene('| Revenue | Revenue |\n|-|-|\n| 10 | 20 |').map((f) => f.code)).toContain(
			'table',
		)
		expect(scanHygiene('| - | - |\n| --- | --- |\n| 1 | 2 |').map((f) => f.code)).not.toContain(
			'table',
		)
		expect(
			scanHygiene('/* Copyright 2026 Foo. All rights reserved. */\nexport const x = 1\n', {
				format: 'code',
			}).map((f) => f.code),
		).not.toContain('boilerplate')
		expect(scanHygiene('All rights reserved.').map((f) => f.code)).toContain('boilerplate')
		expect(
			scanHygiene('// Confidential notice\nexport const x = 1', { format: 'code' }).map(
				(f) => f.code,
			),
		).toContain('boilerplate')

		// CRLF lineOffsets stay exact without off-by-one shift
		const crlfRepeat = 'Header\r\nRepeat line\r\nRepeat line\r\nRepeat line\r\nRepeat line'
		const crlfRep = scanHygiene(crlfRepeat).find((finding) => finding.code === 'repetition')
		expect(crlfRep).toBeDefined()
		expect(crlfRepeat.slice(crlfRep?.span[0], crlfRep?.span[1])).toBe(
			'Repeat line\r\nRepeat line\r\nRepeat line\r\nRepeat line',
		)

		// Hygiene 1.4.0: indented block closers in code profile, hex escapes, mathematical inequalities, ReDoS guard, and non-commercial boilerplate
		expect(
			scanHygiene('function test()\n    end\n  end\nend\nend\n', { format: 'code' }),
		).toStrictEqual([])
		expect(
			scanHygiene('WARNING WARNING WARNING WARNING\n', { format: 'code' }).map((f) => f.code),
		).toStrictEqual(['repetition'])
		expect(scanHygiene('end\nend\nend\nend').map((f) => f.code)).toContain('repetition')
		expect(
			scanHygiene(
				'const quotes = "\\u201c\\u201d"; const hex = [0x201C, 0x201d]; const code = "U+201D 16#201C# &#x201c;";',
				{ format: 'code' },
			),
		).toStrictEqual([])
		expect(scanHygiene('Escape codes: \\u201c and \\u201d and U+201C.')).toStrictEqual([])
		expect(scanHygiene('word 201cif and 201d. and word201cword').map((f) => f.code)).toStrictEqual([
			'mojibake',
			'mojibake',
			'mojibake',
		])
		expect(
			scanHygiene(
				'Levels: low (<USD 200), high (>USD 200). Events were <Grade 3) and >0.\n| <T WALL <=10.5 in. | >20 |\nIf <max (LCL 2, 0.95), >1\n<field_name> -> 42 and HashSet<ns::Id>',
			),
		).toStrictEqual([])
		expect(
			scanHygiene(
				'<div>\n</div>\n<p/>\n<br/>\n<a href="https://example.org" rel="nofollow">\n<span data-id=42 disabled>\n<DW36>\n<!-- note -->',
			).filter((f) => f.code === 'markup').length,
		).toBe(8)
		const redosStart = performance.now()
		const redosAttrs = Array.from({ length: 2000 }, (_, idx) => ` attr${String(idx)}`).join('')
		const redosFindings = scanHygiene(`<div${redosAttrs}`)
		expect(redosFindings).toStrictEqual([])
		expect(performance.now() - redosStart).toBeLessThan(50)
		expect(
			scanHygiene('May not be distributed commercially; for personal use only.').map((f) => f.code),
		).toStrictEqual(['boilerplate', 'boilerplate'])

		// FoundryRecord.notes support across freeze, guard, hygiene scan, metrics, and overlap
		const baseRec = await buildFoundryRecordFixture('Audited debt fell 5 percent.')
		const recWithNotes = freezeFoundryRecord({
			...baseRec,
			prompt: 'Compute change.',
			notes: [
				'External footnote with \u200B hidden control and overlapping uniquephraseone phrasetwo phrasethree phrasefour phrasefive.',
			],
		})
		expect(isFoundryRecord(recWithNotes)).toBe(true)
		expect(Object.isFrozen(recWithNotes.notes)).toBe(true)
		expect(
			isFoundryRecord({
				...recWithNotes,
				notes: [123],
			}),
		).toBe(false)
		expect(scanFoundryRecordHygiene(recWithNotes).some((f) => f.code === 'control')).toBe(true)

		const emptyCompNotes = freezeFoundryRecord({
			...baseRec,
			notes: ['Footnote present'],
			completion: '   ',
		})
		expect(scanFoundryRecordHygiene(emptyCompNotes).some((f) => f.code === 'empty')).toBe(true)

		// Empty-string notes match computeHygieneMetrics and never emit offset newline spans
		const blankNotesRec = freezeFoundryRecord({
			...baseRec,
			notes: [''],
			completion: '   ',
		})
		expect(scanFoundryRecordHygiene(blankNotesRec)).toStrictEqual([{ code: 'empty', span: [0, 3] }])
		expect(
			computeHygieneMetrics({
				...baseRec,
				notes: ['| Year | Year |\n| --- | --- |\n| 1 | 2 |'],
			})['hygiene.table'],
		).toBeGreaterThanOrEqual(1)

		const noteOverlap = scanFoundryOverlap(
			[recWithNotes],
			{ sealed: ['uniquephraseone phrasetwo phrasethree phrasefour phrasefive'] },
			{ windows: [5] },
		)
		expect(noteOverlap.clean).toBe(false)
		expect(FoundryError).toBeTypeOf('function')
	})

	it('decodes nested entities to a bounded fixed point and preserves form-feed, vertical-tab, and u2028', () => {
		expect(normalizeFoundryText('&amp;amp;')).toBe('&')
		expect(normalizeFoundryText('a&amp;nbsp;b')).toBe('a b')
		expect(normalizeFoundryText('a&amp;amp;nbsp;b')).toBe('a b')
		expect(normalizeFoundryText('&amp;amp;amp;amp;')).toBe('&amp;')

		expect(normalizeFoundryText('\fhello\f')).toBe('\fhello\f')
		expect(normalizeFoundryText('\vhello\v')).toBe('\vhello\v')
		expect(normalizeFoundryText('\u2028hello\u2028')).toBe('\u2028hello\u2028')
	})

	it('scans long whitespace inputs fast and computes exact hygiene metrics', async () => {
		const spacesStart = performance.now()
		const longSpacesFindings = scanHygiene(`${' '.repeat(20_000)}x`)
		expect(performance.now() - spacesStart).toBeLessThan(100)
		expect(longSpacesFindings.map((finding) => finding.code)).not.toContain('table')

		const delimStart = performance.now()
		const longDelimFindings = scanHygiene(`${' '.repeat(10_000)}|${' '.repeat(10_000)}:---x`)
		expect(performance.now() - delimStart).toBeLessThan(100)
		expect(longDelimFindings.map((finding) => finding.code)).not.toContain('table')

		const cleanFindings = scanHygiene('Clean plain sentence.')
		expect(cleanFindings).toBe(FOUNDRY_EMPTY_FINDINGS)
		expect(cleanFindings).toStrictEqual([])
		expect(Object.isFrozen(FOUNDRY_EMPTY_FINDINGS)).toBe(true)

		const baseRec = await buildFoundryRecordFixture('Bad\x07 text   here', {
			prompt: 'Read note',
		})
		const metricsRec = freezeFoundryRecord({
			...baseRec,
			notes: ['First \u200B note', '', '<b>Second</b>'],
		})
		const metrics = computeHygieneMetrics(metricsRec)
		expect(Object.keys(metrics)).toHaveLength(15)
		expect(metrics).toStrictEqual({
			'hygiene.empty': 0,
			'hygiene.mojibake': 0,
			'hygiene.control': 2,
			'hygiene.markup': 2,
			'hygiene.boilerplate': 0,
			'hygiene.repetition': 0,
			'hygiene.truncation': 0,
			'hygiene.spacing': 1,
			'hygiene.foreign': 0,
			'hygiene.marker': 0,
			'hygiene.leak': 0,
			'hygiene.table': 0,
			'hygiene.total': 5,
			'length.chars': 53,
			'length.completion': 16,
		})
	})

	it('scrubs secrets, emails, ssns, phones, and ips in one pass while normalizing crlf', () => {
		const cleanCrlf = scrubFoundryPII('Line one\r\nLine two\r\nLine three')
		expect(cleanCrlf).toStrictEqual({
			text: 'Line one\nLine two\nLine three',
			replacements: 0,
			emails: 0,
			ssns: 0,
			phones: 0,
			ips: 0,
			secrets: 0,
		})

		const piiParity = [
			'Email bob@example.org with SSN 987-65-4321 and key sk_test_1234567890abcdef.',
			'Call: 415-555-0100 or dial 415-555-0123 from 10.0.0.7 running v1.2.3.4.',
			'| node | addr | phone |',
			'| app1 | 10.0.0.9 | 415-555-0199 |',
		].join('\r\n')
		const parityOut = scrubFoundryPII(piiParity)
		const expectedText = [
			'Email [EMAIL] with SSN [SSN] and key [SECRET].',
			'[PHONE] or dial [PHONE] from [IP] running v1.2.3.4.',
			'| node | addr | phone |',
			'| app1 | 10.0.0.9 | 415-555-0199 |',
		].join('\n')
		expect(parityOut).toStrictEqual({
			text: expectedText,
			replacements: 6,
			emails: 1,
			ssns: 1,
			phones: 2,
			ips: 1,
			secrets: 1,
		})
		expect(scrubFoundryPII(parityOut.text)).toStrictEqual({
			text: expectedText,
			replacements: 0,
			emails: 0,
			ssns: 0,
			phones: 0,
			ips: 0,
			secrets: 0,
		})
	})

	it('converges scrubFoundryPII to a fixed point on chained phone cascades and adjacent PII', () => {
		const pubmedChainOne = '++[PHONE][PHONE]+12.3456.789012.34+12.345.6789.01+12.3456abcdefg'
		const firstOne = scrubFoundryPII(pubmedChainOne)
		expect(firstOne.phones).toBe(2)
		expect(firstOne.text).toBe('++[PHONE][PHONE][PHONE][PHONE]+12.3456abcdefg')
		expect(scrubFoundryPII(firstOne.text).replacements).toBe(0)

		const pubmedChainTwo = 'a)[PHONE][PHONE]+1.234.56.789Δ text 123/alpha'
		const firstTwo = scrubFoundryPII(pubmedChainTwo)
		expect(firstTwo.phones).toBe(1)
		expect(firstTwo.text).toBe('a)[PHONE][PHONE][PHONE]Δ text 123/alpha')
		expect(scrubFoundryPII(firstTwo.text).replacements).toBe(0)

		const chainedMulti =
			'+44 20 7946 0958+44 20 7946 0959+49 30 1234567+33 1 42 68 55 00 alice@example.com+14155550199'
		const multiOut = scrubFoundryPII(chainedMulti)
		expect(multiOut.emails).toBe(1)
		expect(multiOut.phones).toBe(5)
		expect(scrubFoundryPII(multiOut.text).replacements).toBe(0)

		const excessChain = Array.from({ length: 18 }, () => '+12.3456.789012.34').join('')
		expect(() => scrubFoundryPII(excessChain)).toThrow(/failed to converge within 16 passes/i)
	})

	it('scrubs every secret prefix family and keeps case or prefix near misses intact', () => {
		const body = 'a1B2'.repeat(9)
		for (const secret of [
			`sk-${body}`,
			`sk_live_${body}`,
			`sk_test_${body}`,
			...['gho_', 'ghp_', 'ghr_', 'ghs_', 'ghu_'].map((prefix) => `${prefix}${body}`),
			`github_pat_${body}`,
			`glpat-${body}`,
			...['xoxb-', 'xoxa-', 'xoxp-', 'xoxr-', 'xoxs-'].map((prefix) => `${prefix}${body}`),
			`npm_${body}`,
			`hf_${body}`,
			`AKIA${'A1B2'.repeat(4)}`,
			`AIza${body}`,
			`-----BEGIN PRIVATE KEY-----\n${body}\n-----END PRIVATE KEY-----`,
			`-----BEGIN PRIVATE KEY-----\n${body}`,
			`-----BEGIN RSA PRIVATE KEY-----\n${body}\n-----END RSA PRIVATE KEY-----`,
			`-----BEGIN PGP PRIVATE KEY BLOCK-----\n${body}\n-----END PGP PRIVATE KEY BLOCK-----`,
			`${body}\n-----END PRIVATE KEY-----`,
			'-----END PRIVATE KEY-----',
			'-----END PGP PRIVATE KEY BLOCK-----',
		]) {
			expect(scrubFoundryPII(secret)).toStrictEqual({
				text: '[SECRET]',
				replacements: 1,
				emails: 0,
				ssns: 0,
				phones: 0,
				ips: 0,
				secrets: 1,
			})
		}

		for (const clean of [
			'Operating margin widened across regulated segments.',
			`SK-${body}`,
			`SK_LIVE_${body}`,
			`sk_prod_${body}`,
			`GHP_${body}`,
			`gha_${body}`,
			`GITHUB_PAT_${body}`,
			`GLPAT-${body}`,
			`XOXB-${body}`,
			`xoxz-${body}`,
			`NPM_${body}`,
			`HF_${body}`,
			`akia${'A1B2'.repeat(4)}`,
			`aiza${body}`,
			'sk-short',
			'AKIA1234',
			'-----',
			'-----begin private key-----',
			'-----BEGIN PUBLIC KEY-----',
			'-----END PUBLIC KEY-----',
		]) {
			expect(scrubFoundryPII(clean)).toStrictEqual({
				text: clean,
				replacements: 0,
				emails: 0,
				ssns: 0,
				phones: 0,
				ips: 0,
				secrets: 0,
			})
		}
	})

	it('scrubs line PII exactly at each digit, dot, hyphen, and at-sign boundary', () => {
		for (const [input, expected] of [
			['Host 1.2.3.4 replied', 'Host [IP] replied'],
			['Section 1.2.3. follows', 'Section 1.2.3. follows'],
			['Build v1.2.3.4 shipped', 'Build v1.2.3.4 shipped'],
			['Desk tel: +44 12345', 'Desk [PHONE]'],
			['Desk tel: +44 1234', 'Desk tel: +44 1234'],
			['Dial +12345678 today', 'Dial [PHONE] today'],
			['Dial +1234567 today', 'Dial +1234567 today'],
			['Case 123-45-6789 filed', 'Case [SSN] filed'],
			['Case 123-45-678 filed', 'Case 123-45-678 filed'],
			['Case 123456789 filed', 'Case 123456789 filed'],
			['Write to ops@example.org now', 'Write to [EMAIL] now'],
			['Write to ops at example.org now', 'Write to ops at example.org now'],
			['Write to ops@localhost now', 'Write to ops@localhost now'],
		] as const) {
			const out = scrubFoundryPII(input)
			expect(out.text).toBe(expected)
			expect(out.replacements).toBe(input === expected ? 0 : 1)
		}

		const mixed = 'Mail ops@example.org, 123-45-6789, tel: 415-555-2671, host 10.0.0.7'
		expect(scrubFoundryPII(mixed)).toStrictEqual({
			text: 'Mail [EMAIL], [SSN], [PHONE], host [IP]',
			replacements: 4,
			emails: 1,
			ssns: 1,
			phones: 1,
			ips: 1,
			secrets: 0,
		})
		expect(scrubFoundryPII(mixed, { modality: 'tabular' })).toStrictEqual({
			text: 'Mail [EMAIL], [SSN], [PHONE], host 10.0.0.7',
			replacements: 3,
			emails: 1,
			ssns: 1,
			phones: 1,
			ips: 0,
			secrets: 0,
		})
	})

	it('leaks no regex position between repeated scrubFoundryPII calls', () => {
		const trailing = `Padding prose first, then ops@example.org 123-45-6789 tel: 415-555-2671 +12345678 10.0.0.7 sk-${'a1B2'.repeat(9)}`
		const leading = [
			'ops@example.org',
			'123-45-6789',
			'tel: 415-555-2671',
			'+12345678',
			'10.0.0.7',
			`sk-${'a1B2'.repeat(9)}`,
		]
		const expectedTrailing = 'Padding prose first, then [EMAIL] [SSN] [PHONE] [PHONE] [IP] [SECRET]'
		for (let round = 0; round < 3; round += 1) {
			expect(scrubFoundryPII(trailing).text).toBe(expectedTrailing)
			expect(leading.map((entry) => scrubFoundryPII(entry).text)).toStrictEqual([
				'[EMAIL]',
				'[SSN]',
				'[PHONE]',
				'[PHONE]',
				'[IP]',
				'[SECRET]',
			])
		}
		for (const pattern of [
			FOUNDRY_SECRET_PII_PATTERN,
			FOUNDRY_EMAIL_PII_PATTERN,
			FOUNDRY_SSN_PII_PATTERN,
			FOUNDRY_LABELED_PHONE_PII_PATTERN,
			FOUNDRY_PROSE_PHONE_PII_PATTERN,
			FOUNDRY_PROSE_IP_PII_PATTERN,
		]) {
			expect(pattern.lastIndex).toBe(0)
		}
	})

	it('strips prose S1-S7 artifacts, structured labels, escaped apostrophes, and spaced cites while preserving code, math, and years', () => {
		const s123 = stripProseArtifacts(
			[
				'Title - 360',
				'Published on March 4, 2026',
				'EMBED START chart-123',
				'Editors Note: Minor update.',
				'2.3. Overview of urban heat',
				'Abstract: Urban trees cool streets during summer [1,2].',
				'Shade lowers surface heat by measurable margins in dense districts.',
				'References',
				'Smith 2020.',
			].join('\n'),
		)
		expect(s123.strips).toContain('lead_header')
		expect(s123.strips).toContain('embed_marker')
		expect(s123.strips).toContain('editorial_note')
		expect(s123.strips).toContain('numbered_subhead')
		expect(s123.strips).toContain('lead_label')
		expect(s123.strips).toContain('inline_cite')
		expect(s123.strips).toContain('back_matter')
		expect(s123.text).not.toContain('Smith 2020')

		const s1 = stripProseArtifacts(
			'Public transit lowers emissions.\nOriginally published under Creative Commons by 360info™.\nFooter text.',
		)
		expect(s1.strips).toContain('cc_footer')
		expect(s1.text).not.toContain('Footer text')
		expect(
			stripProseArtifacts('Clean sentence with no artifacts. Another clear sentence follows.')
				.strips,
		).toStrictEqual([])

		const escPos = stripProseArtifacts(
			'An error in affiliation \\[3\\]. Reported trends \\[12, 14\\] match spaced cites \\[ 1 , 2 \\] after polymerization.\\[ 8 , 9 , 10 \\] and Virginia)\\[ 31 \\].',
		)
		expect(escPos.strips).toContain('inline_cite')
		expect(escPos.text).not.toContain('\\[3\\]')
		expect(escPos.text).toContain('affiliation.')
		expect(escPos.text).toContain('polymerization.')
		expect(escPos.text).toContain('Virginia).')

		const escNeg: readonly string[] = [
			'Code indexes arr\\[0\\] and arr\\[3\\] in sequence.',
			'Call func()\\[3\\] returns the element.',
			'Macrocycles such as calix\\[4\\]pyrroles and bis\\[1,2\\]oxaphosphe remain intact.',
			'Math exponent *k*^-*θ*^\\[15\\] stays intact.',
			'Equation x = \\[ 1 \\] + 2 keeps its bracketed term.',
			'Display math line:\n\\[ 1 + 2 = 3 \\]\nremains unchanged.',
			'Variable \\[x = 1\\] stays intact.',
		]
		for (const sample of escNeg) {
			expect(stripProseArtifacts(sample).text).toBe(sample)
		}

		expect(PROSE_ARTIFACT_VERSION).toBe('2.1.0')
		expect(PROSE_MODIFICATION_DETERMINISTIC_STRIP).toBe('deterministic-strip:v2.1')

		const labelOut = stripProseArtifacts(
			'Introduction: Urban cooling matters. Methods: We sampled ten parks. Results: Shade lowered heat. Discussion: Trees helped cities. Materials and Methods: Sensors ran daily. Conclusion: Expand canopy.',
		)
		expect(labelOut.strips).toContain('lead_label')
		expect(labelOut.text).not.toContain('Introduction:')
		expect(labelOut.text).not.toContain('Materials and Methods:')
		const labelNeg =
			'We analyzed the methods: each run lasted ten days and table notes list the results: steady heat.'
		expect(stripProseArtifacts(labelNeg).text).toBe(labelNeg)

		const unescOut = stripProseArtifacts("Whiskers don\\'t fossilize, so it\\'s hard to date them.")
		expect(unescOut.strips).toContain('escaped_quote')
		expect(unescOut.text).toBe("Whiskers don't fossilize, so it's hard to date them.")

		const cite0013 = stripProseArtifacts(
			'Continue therapy with LMWH ( Zakaryan, 2014 ; Douketis et al., 2022 ; Shah et al., 2023 ).',
		)
		expect(cite0013.strips).toContain('inline_cite')
		expect(cite0013.text).toBe('Continue therapy with LMWH.')
		const cite0043 =
			'The Moveable School (1890s–1915) and the Commission (RSC, 1909–1914) operated regionally.'
		expect(stripProseArtifacts(cite0043).text).toBe(cite0043)
	})

	it('scans prose X1-X6 defects, strips leading salutations fail-closed, and evaluates verdicts and stability', () => {
		const defText =
			'Correction: study *fi* rst seen in Fig. 2 using Sigma-Aldrich reagents.\n\n3.2 Interior Heading\n\nSee this chart for values.'
		const codes = new Set(scanProseDefects(defText, undefined, true).map((entry) => entry.code))
		expect(codes.has('ocr_ligature')).toBe(true)
		expect(codes.has('xref_absent')).toBe(true)
		expect(codes.has('wetlab_stats')).toBe(true)
		expect(codes.has('interior_subhead')).toBe(true)
		expect(codes.has('embed_visual_ref')).toBe(true)
		expect(codes.has('notice_or_frontmatter')).toBe(true)
		expect(scanProseDefects('See this chart for clear trends.', undefined, false)).toStrictEqual([])

		const noticeSamples: readonly string[] = [
			'This is a correction to our earlier report.',
			'In the published article, there was an error in table headers.',
			'Dear Editor , we report a burn wound observation.',
			'Dear Valued Readers, this issue reviews policy.',
			'The Research Topic aims to gather manuscripts on coastal ecology.',
		]
		for (const sample of noticeSamples) {
			expect(scanProseDefects(sample).some((hit) => hit.code === 'notice_or_frontmatter')).toBe(
				true,
			)
		}

		expect(stripHeadSalutation('Dear Editor,\n\nBody paragraph.')).toStrictEqual({
			text: 'Body paragraph.',
			stripped: true,
			blocked: false,
		})
		expect(stripHeadSalutation('Dear Editor ,\n\nBody paragraph.')).toStrictEqual({
			text: 'Body paragraph.',
			stripped: true,
			blocked: false,
		})
		expect(stripHeadSalutation('Dear Editor, single line with no break.')).toStrictEqual({
			text: 'Dear Editor, single line with no break.',
			stripped: false,
			blocked: true,
		})
		expect(stripHeadSalutation('Regular article opening without salutation.')).toStrictEqual({
			text: 'Regular article opening without salutation.',
			stripped: false,
			blocked: false,
		})

		const validWire = {
			verdict: 'KEEP_AS_IS',
			scores: {
				clarity: 3,
				self_contained: 3,
				neutrality: 2,
				factual_hygiene: 3,
				structure: 2,
				prompt_fit: 2,
			},
			repair_tags: [],
			blockers: [],
			draft_prompt: 'How do urban trees reduce street surface heat during summer?',
			drop_reason: '',
		}
		const parsed = parseProseRubricScore(validWire)
		if (parsed === undefined) throw new Error('Expected parsed prose rubric score.')
		expect(
			computeProseVerdict(parsed, {
				keep: { floor: 2, sum: 16 },
				repair: { floor: 2, tags: 2, sum: 12 },
			}).verdict,
		).toBe('DROP')
		expect(
			computeProseVerdict(parsed, {
				keep: { floor: 2, sum: 15 },
				repair: { floor: 2, tags: 2, sum: 12 },
			}).verdict,
		).toBe('KEEP_AS_IS')
		const blocked = parseProseRubricScore({ ...validWire, blockers: ['truncated'] })
		expect(
			blocked !== undefined &&
				computeProseVerdict(blocked, {
					keep: { floor: 2, sum: 15 },
					repair: { floor: 2, tags: 2, sum: 12 },
				}).verdict,
		).toBe('DROP')
		expect(
			computeContextVerdict(
				{
					verdict: 'CONTEXT_OK',
					axes: { coherent: 3, complete: 2, answerable: 2, english: 2 },
					question: 'Explain why trees lower summer surface heat.',
					absent: '',
					reason: '',
				},
				{ floor: 2, sum: 9 },
			).verdict,
		).toBe('CONTEXT_OK')

		expect(
			computeDuplicateStability([
				{ id: 'd1', primary: parsed, repeat: parsed, first: 'KEEP_AS_IS', second: 'KEEP_AS_IS' },
				{
					id: 'd2',
					primary: parsed,
					repeat: { ...parsed, axes: { ...parsed.axes, clarity: 1 } },
					first: 'KEEP_AS_IS',
					second: 'DROP',
				},
			]),
		).toStrictEqual({
			pairs: 2,
			agreed: 1,
			severe: 1,
			mismatched: 1,
			deltas: { clarity: 1, self: 0, neutrality: 0, hygiene: 0, structure: 0, fit: 0 },
		})

		const attr = buildAttributionRecord({
			source: 'pmcoa',
			record: 'rec-1',
			content: 'a'.repeat(64),
			parent: 'b'.repeat(64),
			licence: { identifier: 'CC-BY-4.0', evidence: 'pmcoa-oa' },
			author: 'Alice',
			modification: PROSE_MODIFICATION_DETERMINISTIC_STRIP,
			revision: 'r1',
			edit: 'strip',
			strips: ['cc_footer'],
			scores: { clarity: 3 },
		})
		expect(attr.modification).toBe('deterministic-strip:v2.1')
		expect(attr.edit).toBe('strip')
	})

	it('matches frozen @orkestrel/cortex numeric extraction golden vectors and linear digit+letter timing', () => {
		expect(normalizeProseNumber('-0')).toBe('0')
		expect(normalizeProseNumber('$1,234.50')).toBe('1234.5')
		expect(normalizeProseNumber('\u221242')).toBe('-42')

		// Frozen @orkestrel/cortex golden vectors verified against extractNumberMatches with space-thousands normalization.
		const vectors: ReadonlyArray<readonly [string, ReadonlyArray<readonly [string, number]>]> = [
			['10\u00a0967 samples', [['10967', 1]]],
			['1.5e6 bytes', [['1.5e6', 1]]],
			['.5 -.5', []],
			[
				'1.2.3 2.1.0',
				[
					['1.2', 1],
					['2.1', 1],
				],
			],
			['10kg 25MB', []],
			[
				'2010 -2015',
				[
					['-2015', 1],
					['2010', 1],
				],
			],
			[
				'2010\u20132015',
				[
					['2010', 1],
					['2015', 1],
				],
			],
			[
				'-0 and $1,234.50 and \u221242',
				[
					['-42', 1],
					['0', 1],
					['1234.5', 1],
				],
			],
			[
				'Studies ran in 2020 300 patients with 1 234 567 reads.',
				[
					['1234567', 1],
					['2020', 1],
					['300', 1],
				],
			],
			[`${'9'.repeat(1600)}a`, []],
		]
		for (const [sample, expected] of vectors) {
			const actual = [...extractNumberMultiset(sample).entries()].sort((left, right) =>
				left[0].localeCompare(right[0]),
			)
			expect(actual).toStrictEqual(expected)
		}

		const years = normalizeSpaceThousands('Studies ran in 2020 300 patients with 1 234 567 reads.')
		expect(years).toContain('2020 300')
		expect(years).toContain('1234567')
		expect(matchesTokenBoundaryTerm('N -acetyl cysteine', 'N-acetyl')).toBe(true)
		expect(matchesTokenBoundaryTerm('A direct comparison', 'Paris')).toBe(false)

		const start400 = performance.now()
		expect(extractNumberMultiset(`${'9'.repeat(400)}a`).size).toBe(0)
		const ms400 = Math.max(0.001, performance.now() - start400)
		const start1600 = performance.now()
		expect(extractNumberMultiset(`${'9'.repeat(1600)}a`).size).toBe(0)
		const ms1600 = performance.now() - start1600
		expect(ms1600).toBeLessThan(Math.max(25, ms400 * 30))
	})

	it('splices structured headings, checks relative slop, and classifies unchanged repairs fail-closed', () => {
		const headingAud = createHeadingEditAuditor()
		const copyAud = createCopyEditAuditor()
		const emptyEvalSet: ReadonlySet<string> = new Set()
		const spliceSrc = [
			'Water moves through the soil layers during the spring runoff season, carrying sediment into clay horizons below the surface.',
			'These clay layers hold onto moisture so that plant roots survive when summer weeks are warm and dry.',
			'Later in the year, deep channels along the ridge carry surplus flow down toward the coastal river valleys.',
			'Winter storms refill the upper watershed basins and reset the annual balance across the forest floor.',
		].join(' ')
		const splicedOk = spliceStructuredHeadings(spliceSrc, [
			{ sentence: 0, title: 'Spring Soil Layers' },
			{ sentence: 2, title: 'Deep Ridge Channels' },
		])
		expect(splicedOk.clean).toBe(true)
		expect(
			headingAud.audit({
				source: spliceSrc,
				candidate: splicedOk.text,
				tags: ['insert_headings'],
			}).clean,
		).toBe(true)
		expect(
			spliceStructuredHeadings(spliceSrc, [
				{ sentence: 2, title: 'Deep Ridge Channels' },
				{ sentence: 1, title: 'Clay Moisture Layers' },
			]).clean,
		).toBe(false)
		expect(
			spliceStructuredHeadings(spliceSrc, [
				{ sentence: 0, title: 'Spring Soil Layers' },
				{ sentence: 9, title: 'Deep Ridge Channels' },
			]).clean,
		).toBe(false)
		expect(
			spliceStructuredHeadings(spliceSrc, [
				{ sentence: 0, title: 'Spring Soil Layers' },
				{ sentence: 2, title: 'Spring Runoff' },
			]).clean,
		).toBe(false)
		expect(
			scanHeadingViolations(['Pivotal Water Layers'], spliceSrc, 1, 4).some(
				(entry) => entry.code === 'heading_style_or_slop',
			),
		).toBe(true)

		const twoSlopSrc =
			'The team ran two pivotal trials and compared crucial baseline metrics across the study sites to evaluate steady recovery rates in patients over time.'
		const threeSlopCand =
			'The team ran two pivotal trials and compared crucial baseline metrics across a comprehensive set of study sites to evaluate steady recovery rates in patients over time.'
		expect(
			scanSharedBodyFindings(
				twoSlopSrc,
				twoSlopSrc,
				twoSlopSrc,
				emptyEvalSet,
				undefined,
			).findings.some((entry) => entry.code.includes('style_or_slop')),
		).toBe(false)
		expect(
			scanSharedBodyFindings(
				twoSlopSrc,
				threeSlopCand,
				threeSlopCand,
				emptyEvalSet,
				undefined,
			).findings.some((entry) => entry.code === 'new_style_or_slop_hit'),
		).toBe(true)

		const cleanRepairSrc =
			'Coastal marshes trap fine sediment carried downstream by tidal currents during seasonal storms along the shore.'
		const admitted = classifyUnchangedRepair(
			{ source: cleanRepairSrc, candidate: cleanRepairSrc, tags: ['trim_dateline'] },
			copyAud,
		)
		expect(admitted).toStrictEqual({
			unchanged: true,
			verdict: 'KEEP_AS_IS',
			reason: PROSE_UNCHANGED_REPAIR_ADMITTED,
			findings: [],
		})
		const rejected = classifyUnchangedRepair(
			{
				source:
					'As shown in Fig. 2, coastal marshes trap fine sediment carried downstream by tidal currents.',
				candidate:
					'As shown in Fig. 2, coastal marshes trap fine sediment carried downstream by tidal currents.',
				tags: ['trim_dateline'],
			},
			copyAud,
		)
		expect(rejected.unchanged).toBe(true)
		expect(rejected.verdict).toBe('DROP')
		const modified = classifyUnchangedRepair(
			{
				source: cleanRepairSrc,
				candidate: `${cleanRepairSrc} Extra.`,
				tags: ['trim_dateline'],
			},
			copyAud,
		)
		expect(modified.unchanged).toBe(false)
		expect(modified.verdict).toBe('DROP')
	})
})
