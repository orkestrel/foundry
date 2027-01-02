import { describe, expect, it } from 'vitest'
import {
	buildChunk,
	buildReceipt,
	checkCleanLowShare,
	checkFoundryRowLicence,
	checkFoundrySemanticDrift,
	chunkFoundryText,
	classifyDiagnosticBucket,
	classifyFoundryLicence,
	classifyTokenBucket,
	computeCanonicalDigest,
	computeSampleKey,
	countDiagnosticBuckets,
	createFoundry,
	createHygieneScorer,
	deduplicateFoundryRecords,
	FOUNDRY_LOOK_LIMIT,
	FOUNDRY_SOVEREIGN_LICENCES,
	FOUNDRY_ZERO_DIGEST,
	FoundryError,
	HeadingEditAuditor,
	MixedEditAuditor,
	SynthesisAuditor,
	CopyEditAuditor,
	createCopyEditAuditor,
	createHeadingEditAuditor,
	createMixedEditAuditor,
	createSynthesisAuditor,
	extractNumberMultiset,
	isFoundryError,
	normalizeCanonicalText,
	renderAttribution,
	scanFoundryOverlap,
	scanHygiene,
	scrubFoundryPII,
	stripLatexPreamble,
} from '@src/core'
import {
	buildFoundryPolicyFixture,
	buildFoundryRecordFixture,
	buildFoundryThrowingProxy,
	FoundryTestSubError,
} from '../../setup.js'

describe('foundry core surface', () => {
	it('exports branded FoundryError, validates constructor options, and rejects non-instances', () => {
		const err = new FoundryError('Bad digest.', {
			code: 'DIGEST',
			context: { key: 'id' },
			cause: new Error('root'),
		})
		expect(isFoundryError(err)).toBe(true)
		expect(err.code).toBe('DIGEST')
		expect(err.context).toStrictEqual({ key: 'id' })
		expect(isFoundryError(new FoundryTestSubError('Sub.', { code: 'ARGUMENT' }))).toBe(true)
		expect(isFoundryError(new Error('Plain'))).toBe(false)
		expect(isFoundryError(buildFoundryThrowingProxy())).toBe(false)
		expect(() => Reflect.construct(FoundryError, ['Bad', undefined])).toThrow(/FoundryError/)
		expect(() => Reflect.construct(FoundryError, ['Bad', {}])).toThrow(/FoundryError: code/)
		expect(() => Reflect.construct(FoundryError, ['Bad', { code: 'NOPE' }])).toThrow(
			/FoundryError: code/,
		)
		expect(() =>
			Reflect.construct(FoundryError, ['Bad', { code: 'ARGUMENT', context: 'bad' }]),
		).toThrow(/FoundryError: context/)
		expect(FOUNDRY_LOOK_LIMIT).toBe(2)
		expect(FOUNDRY_SOVEREIGN_LICENCES.includes('LicenseRef-US-Gov-PD')).toBe(true)
		expect(typeof CopyEditAuditor).toBe('function')
		expect(typeof HeadingEditAuditor).toBe('function')
		expect(typeof MixedEditAuditor).toBe('function')
		expect(typeof SynthesisAuditor).toBe('function')
		expect(createCopyEditAuditor().name).toBe('copy-edit')
		expect(createHeadingEditAuditor().name).toBe('heading-edit')
		expect(createMixedEditAuditor().name).toBe('mixed-edit')
		expect(createSynthesisAuditor().name).toBe('synthesis')
		expect(extractNumberMultiset('10\u00a0967').get('10967')).toBe(1)
	})

	it('preserves numeric GitTables cells while scrubbing real PII and secret tokens', () => {
		const tableRow =
			'| row_id | version | ipv4_col | metric |\n| 1001 | v1.2.3.4 | 10.20.30.40 | 555-0192 |'
		const tableSafe = scrubFoundryPII(tableRow)
		expect(tableSafe.text).toContain('10.20.30.40')
		expect(tableSafe.text).toContain('555-0192')
		expect(tableSafe.text).toContain('v1.2.3.4')
		expect(tableSafe.replacements).toBe(0)

		const tabularMode = scrubFoundryPII('10.20.30.40\t(415) 555-0199', {
			modality: 'tabular',
			tables: false,
		})
		expect(tabularMode.text).toBe('10.20.30.40\t(415) 555-0199')
		expect(tabularMode.replacements).toBe(0)

		const prosePII = scrubFoundryPII(
			'Contact alice@example.com or tel: 415-555-0199 from host 192.168.10.20 running v2.3.4.5 with SSN 123-45-6789.',
		)
		expect(prosePII.text).toContain('[EMAIL]')
		expect(prosePII.text).toContain('[PHONE]')
		expect(prosePII.text).toContain('[IP]')
		expect(prosePII.text).toContain('[SSN]')
		expect(prosePII.text).toContain('v2.3.4.5')
		expect(prosePII.replacements).toBe(4)
	})

	it('computes distinct per-chunk SHA-256 digests and strips LaTeX preambles', async () => {
		const cleaned = normalizeCanonicalText(
			stripLatexPreamble(
				'\\documentclass{article}\\usepackage{amsmath}\\begin{document}\nRevenue rose 14%.\n\\end{document}',
			),
		)
		expect(cleaned).toBe('Revenue rose 14%.')

		const paragraphs = Array.from(
			{ length: 8 },
			(_unused, i) =>
				`Paragraph ${String(i)}: clause ${String(100 + i)} dollars payable net thirty days.`,
		)
		const chunks = await chunkFoundryText(paragraphs.join('\n\n'), 160)
		expect(chunks.length).toBeGreaterThan(1)
		expect(new Set(chunks.map((c) => c.digest)).size).toBe(chunks.length)
		expect(chunks[0]?.count).toBe(chunks.length)
	})

	it('classifies licences across sovereign, adapter, stress, and quarantine boundaries', () => {
		expect(
			classifyFoundryLicence({
				identifier: 'LicenseRef-US-Gov-PD',
				evidence: '17 U.S.C. s.105 federal work',
				verified: true,
			}),
		).toStrictEqual({ zone: 'sovereign', eligible: true })

		expect(
			classifyFoundryLicence({
				identifier: 'US-Gov-PD',
				evidence: '17 U.S.C. § 105',
				verified: true,
			}).zone,
		).toBe('quarantine')

		expect(
			classifyFoundryLicence({
				identifier: 'GPL-3.0-only',
				evidence: 'COPYING file',
				attribution: 'Free Software Contributors',
				verified: true,
			}).zone,
		).toBe('adapter')

		expect(
			classifyFoundryLicence({
				identifier: 'CC-BY-NC-4.0',
				evidence: 'Non-commercial evaluation corpus',
				verified: true,
			}).zone,
		).toBe('stress')

		expect(
			classifyFoundryLicence({
				identifier: 'GPL-3.0-only',
				evidence: 'COPYING file',
				attribution: 'Free Software Contributors',
			}),
		).toStrictEqual({
			zone: 'quarantine',
			eligible: false,
			reason: 'licence_unverified_wrapper',
		})

		expect(() =>
			checkFoundryRowLicence({
				source: 'bad-row',
				licence: 'GPL-3.0-only',
				generator: 'local-script',
				date: '2026-12-16',
				digest: 'b'.repeat(64),
			}),
		).toThrow(/is not permitted in target admission scope/i)
	})

	it('enforces admission, lineage, overlap gates, MinHash dedup, receipts, and sampling keys', async () => {
		const policy = buildFoundryPolicyFixture()
		const scorer = createHygieneScorer()
		const foundry = createFoundry({ policy, date: '2026-12-16', scorers: [scorer] })

		const verified = await buildFoundryRecordFixture('Net income reached 42 million dollars.')
		const gpl = await buildFoundryRecordFixture('Copyleft snippet.', {
			licence: 'GPL-3.0-only',
			attribution: 'Author',
		})
		await foundry.add(verified)
		await foundry.add(gpl)
		await foundry.score(verified.id)
		await foundry.score(gpl.id)

		const verifiedDecision = await foundry.admit(verified.id)
		const gplDecision = await foundry.admit(gpl.id)
		expect(verifiedDecision.tier).toBe('verified')
		expect(gplDecision.tier).toBeUndefined()
		expect(gplDecision.reasons.some((r) => r.cause === 'licence')).toBe(true)

		foundry.revoke({
			record: verified.id,
			revocation: 'takedown',
			evidence: 'Ticket #101',
			date: '2026-12-16',
		})
		const revokedDecision = await foundry.admit(verified.id)
		expect(revokedDecision.tier).toBeUndefined()
		expect(revokedDecision.reasons.some((r) => r.cause === 'tombstone')).toBe(true)

		const dupA = await buildFoundryRecordFixture(
			'Contract section four governs quarterly revenue targets.',
		)
		const dupB = await buildFoundryRecordFixture(
			'Contract section four governs quarterly revenue targets!',
		)
		const uniqueC = await buildFoundryRecordFixture(
			'Municipal water bond covenant schedule B applies.',
		)
		const dedup = deduplicateFoundryRecords([dupA, dupB, uniqueC])
		expect(dedup.kept).toHaveLength(2)
		expect(dedup.dropped[0]?.match).toBe(dupA.id)

		const overlap = scanFoundryOverlap(
			[dupA],
			{
				sealed: ['Contract section four governs quarterly revenue targets today'],
			},
			{ windows: [6, 8] },
		)
		expect(overlap.clean).toBe(false)

		const k1 = computeSampleKey('finance', 'table', verified.id)
		const k2 = computeSampleKey('finance', 'table', verified.id)
		expect(k1).toBe(k2)
		expect(classifyTokenBucket(256)).toBe('xs')
		expect(classifyDiagnosticBucket(true, false)).toBe('clean_low')
		expect(countDiagnosticBuckets([{ clean: true, high: true }]).clean_high).toBe(1)
		expect(checkCleanLowShare(10, 100, 9, 100)).toBe(true)
		expect(checkCleanLowShare(10, 100, 8, 100)).toBe(false)
		expect(scanHygiene('Clean text line.').length).toBe(0)
		expect(renderAttribution([verified])).toContain('sample-corpus')

		const drift = checkFoundrySemanticDrift('Fee is 100 USD', 'Fee equals 100 USD', (text) =>
			(text.match(/\d+/gu) ?? []).map(Number),
		)
		expect(drift.clean).toBe(true)
		expect(drift.numbers.expected).toStrictEqual([100])

		const chunk = await buildChunk(
			[{ record: verified.id, tier: 'verified', tokens: 12 }],
			policy,
			{
				budget: 100,
				seed: 7,
			},
		)
		expect(chunk.tokens.verified).toBe(12)

		await expect(
			buildReceipt({
				manifests: [await computeCanonicalDigest(policy)],
				base: FOUNDRY_ZERO_DIGEST,
				checkpoint: FOUNDRY_ZERO_DIGEST,
				config: FOUNDRY_ZERO_DIGEST,
				seed: 1,
				dev: { suite: FOUNDRY_ZERO_DIGEST, rows: 10, score: 0.9, unsafe: 0 },
				keep: { suite: FOUNDRY_ZERO_DIGEST, rows: 10, score: 0.9, unsafe: 0 },
				looks: 3,
				traces: [],
			}),
		).rejects.toThrow(/Receipt look count 3 exceeds limit 2/i)
	})
})
