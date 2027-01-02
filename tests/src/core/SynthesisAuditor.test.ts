import { describe, expect, it } from 'vitest'
import { SynthesisAuditor, createSynthesisAuditor } from '@src/core'

describe('SynthesisAuditor', () => {
	it('enforces token-boundary grounding, space-thousands numbers, and fail-closed absent mode', () => {
		const auditor = createSynthesisAuditor({ floor: 20, ceiling: 120 })
		expect(auditor).toBeInstanceOf(SynthesisAuditor)
		expect(auditor.name).toBe('synthesis')

		const ctx = [
			'A direct comparison showed similar baseline trends across sites.',
			'Researchers measured 10\u00a0967 samples, 10 units, 21 units, and 42 mm of rainfall.',
			'Treatments included NEC associated protocols, N -acetyl cysteine, IC 50 assays, Siglec\u201015 markers, and antigen screening.',
		].join(' ')
		const passCand =
			'A direct comparison showed similar baseline trends while 10967 samples and 42 mm of rainfall were reported twice, with 42 mm noted again. Findings cover NEC-associated care, N-acetyl dosing, IC50 curves, Siglec-15 status, and Antigen detection.'
		expect(auditor.audit({ sources: [ctx], candidate: passCand }).clean).toBe(true)

		const failCand =
			'Observations mention Paris, Thymine, and a combined sum of 31 units alongside 10967 samples.'
		const failDetails = new Set(
			auditor
				.audit({ sources: [ctx], candidate: failCand })
				.findings.map((entry) => `${entry.code}:${entry.detail}`),
		)
		expect(failDetails.has('novel_capitalized_name:Paris')).toBe(true)
		expect(failDetails.has('novel_capitalized_name:Thymine')).toBe(true)
		expect(failDetails.has('novel_or_excess_number:31')).toBe(true)

		const withAbsentDetail = auditor.audit({
			sources: ['Station Alpha recorded 42 mm of rainfall during April in the basin.'],
			candidate:
				'Station Alpha recorded 42 mm of rainfall. The report does not mention snowfall in Calgary or the 88 km sensor.',
			absent: 'Calgary 88 km snowfall record',
		})
		expect(withAbsentDetail.clean).toBe(true)

		// Empty-detail partial_absence fixture modeled on ctx_2000_7500-0031: absent='' still enforces absence phrasing.
		const emptyDetailMissingCue = auditor.audit({
			sources: ['Station Alpha recorded 42 mm of rainfall during April in the basin.'],
			candidate:
				'Station Alpha recorded 42 mm of rainfall during April in the coastal basin while river gauges stayed steady throughout the month.',
			absent: '',
		})
		expect(emptyDetailMissingCue.clean).toBe(false)
		expect(
			emptyDetailMissingCue.findings.some((entry) => entry.code === 'absence_statement_absent'),
		).toBe(true)

		const emptyDetailWithCue = auditor.audit({
			sources: ['Station Alpha recorded 42 mm of rainfall during April in the basin.'],
			candidate:
				'Station Alpha recorded 42 mm of rainfall during April in the basin. The source does not mention snowfall or wind speeds for that period.',
			absent: '',
		})
		expect(emptyDetailWithCue.clean).toBe(true)
	})
})
