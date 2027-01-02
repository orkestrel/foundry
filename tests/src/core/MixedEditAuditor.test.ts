import { describe, expect, it } from 'vitest'
import { MixedEditAuditor, createMixedEditAuditor } from '@src/core'

describe('MixedEditAuditor', () => {
	it('accepts combined trim and heading edits and rejects missing heading tags', () => {
		const auditor = createMixedEditAuditor()
		expect(auditor).toBeInstanceOf(MixedEditAuditor)
		expect(auditor.name).toBe('mixed-edit')

		const mixedOk = auditor.audit({
			source:
				'Yesterday the team noted sensor drift. The sensor tracks the pressure inside the lower bay tank every hour during the work week so that the staff can see any change before it becomes a problem. Operators on the floor verify the reading at the start of the shift and log the value in the main book for the next crew to review.',
			candidate:
				'## Tank Pressure\n\nThe sensor tracks the pressure inside the lower bay tank every hour during the work week so that the staff can see any change before it becomes a problem. Operators on the floor verify the reading at the start of the shift and log the value in the main book for the next crew to review.',
			tags: ['trim_dateline', 'insert_headings'],
		})
		expect(mixedOk.clean).toBe(true)

		const invalidTags = auditor.audit({
			source: 'The sensor tracks pressure inside the tank.',
			candidate: '## Tank Pressure\n\nThe sensor tracks pressure inside the tank.',
			tags: ['trim_dateline'],
		})
		expect(invalidTags.clean).toBe(false)
		expect(invalidTags.findings.some((entry) => entry.code === 'mixed_tags_invalid')).toBe(true)
	})
})
