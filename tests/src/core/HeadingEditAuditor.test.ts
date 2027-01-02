import { describe, expect, it } from 'vitest'
import { HeadingEditAuditor, createHeadingEditAuditor } from '@src/core'

describe('HeadingEditAuditor', () => {
	it('allows paragraph splits without upper growth caps and rejects altered body words', () => {
		const auditor = createHeadingEditAuditor()
		expect(auditor).toBeInstanceOf(HeadingEditAuditor)
		expect(auditor.name).toBe('heading-edit')

		const headOk = auditor.audit({
			source:
				'Water moves through the soil layers during the spring runoff season, and it is carried down into the clay horizons below the surface. These clay layers hold onto the moisture so that the roots of the plants can draw on it when the summer weeks are dry and warm. Later in the year, the deep channels along the ridge carry the surplus flow down toward the river valleys that lie below the forest.',
			candidate:
				'## Soil Layers\n\nWater moves through the soil layers during the spring runoff season, and it is carried down into the clay horizons below the surface. These clay layers hold onto the moisture so that the roots of the plants can draw on it when the summer weeks are dry and warm.\n\n## Deep Channels\n\nLater in the year, the deep channels along the ridge carry the surplus flow down toward the river valleys that lie below the forest.',
			tags: ['insert_headings'],
		})
		expect(headOk.clean).toBe(true)
		expect(headOk.metrics.breaks).toBeGreaterThan(0)

		const longHead = auditor.audit({
			source: 'Water moves through soil layers in spring. Clay horizons store moisture for roots.',
			candidate:
				'## Water Moves Through Soil Layers\n\nWater moves through soil layers in spring.\n\n## Clay Horizons Store Moisture\n\nClay horizons store moisture for roots.',
			tags: ['insert_headings'],
		})
		expect(longHead.clean).toBe(true)
		expect(longHead.metrics.ratio).toBeGreaterThan(1.1)

		const altered = auditor.audit({
			source:
				'Water moves through soil layers slowly. Clay horizons store moisture for roots across summer.',
			candidate:
				'## Soil Flow\n\nWater moves through soil layers rapidly.\n\n## Clay Storage\n\nClay horizons store moisture for roots across summer.',
			tags: ['insert_headings'],
		})
		expect(altered.clean).toBe(false)
		expect(altered.findings.some((entry) => entry.code === 'body_modified')).toBe(true)
	})
})
