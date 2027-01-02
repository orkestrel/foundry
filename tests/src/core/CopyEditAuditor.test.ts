import { describe, expect, it } from 'vitest'
import { CopyEditAuditor, createCopyEditAuditor } from '@src/core'

describe('CopyEditAuditor', () => {
	it('flags prompt echo leaks and unauthorized headings while admitting clean copyedits', () => {
		const auditor = createCopyEditAuditor()
		expect(auditor).toBeInstanceOf(CopyEditAuditor)
		expect(auditor.name).toBe('copy-edit')
		expect(auditor.version).toBe('2.1.0')

		const echoBad = auditor.audit({
			source: 'The sensor records pressure every hour in the storage chamber.',
			candidate:
				'**Original text:** The sensor records pressure every hour in the storage chamber.',
			tags: ['trim_dateline'],
		})
		expect(echoBad.clean).toBe(false)
		expect(echoBad.findings.some((entry) => entry.code === 'prompt_echo_leak')).toBe(true)

		const quoteCapOk = auditor.audit({
			source:
				'The crew checked the valve carefully." This check prevented further pressure loss across the line.',
			candidate:
				'The crew checked the valve." This check prevented further pressure loss across the line.',
			tags: ['trim_residual_cite_or_header'],
		})
		expect(quoteCapOk.findings.some((entry) => entry.code === 'novel_capitalized_name')).toBe(false)

		const unauthH2Bad = auditor.audit({
			source:
				'The crew checked the valve. Pressure remained steady for twelve hours inside the main chamber.',
			candidate:
				'## Valve Check\n\nThe crew checked the valve. Pressure remained steady for twelve hours inside the main chamber.',
			tags: ['trim_dateline'],
		})
		expect(unauthH2Bad.clean).toBe(false)
		expect(unauthH2Bad.findings.some((entry) => entry.code === 'unexpected_h2')).toBe(true)
	})
})
