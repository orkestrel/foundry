import type {
	EditAuditFinding,
	EditAuditInput,
	EditAuditorInterface,
	EditAuditorOptions,
	EditAuditResult,
} from './types.js'
import { PROSE_H3_PLUS_PATTERN } from './constants.js'
import { CopyEditAuditor } from './CopyEditAuditor.js'
import {
	extractMarkdownHeadings,
	filterInsertedHeadings,
	filterUniqueFindings,
	resolveEditAuditorOptions,
	scanHeadingViolations,
} from './helpers.js'

/** Audits combined heading-insertion and copyedit outputs (`edit: 'mixed'`). */
export class MixedEditAuditor implements EditAuditorInterface {
	readonly name = 'mixed-edit'
	readonly version: string
	readonly #copy: CopyEditAuditor

	/** Creates a `MixedEditAuditor` delegating body verification to `CopyEditAuditor`. */
	constructor(options?: EditAuditorOptions) {
		const resolved = resolveEditAuditorOptions(options)
		this.version = resolved.version
		this.#copy = new CopyEditAuditor(options)
	}

	/** Audits inserted headings separately and runs `CopyEditAuditor` on the stripped body. */
	audit(input: EditAuditInput): EditAuditResult {
		const findings: EditAuditFinding[] = []
		const hasHeadingTag = input.tags.includes('insert_headings')
		const bodyTags = input.tags.filter((tag) => tag !== 'insert_headings')
		if (!hasHeadingTag || bodyTags.length === 0) {
			findings.push({ code: 'mixed_tags_invalid', detail: input.tags.join(',') })
		}
		if (PROSE_H3_PLUS_PATTERN.test(input.candidate)) {
			findings.push({ code: 'contains_h3_or_h4', detail: 'h3+' })
		}

		const sourceMeta = extractMarkdownHeadings(input.source.trim())
		const candMeta = extractMarkdownHeadings(input.candidate.trim())
		const inserted = filterInsertedHeadings(sourceMeta.headings, candMeta.headings)
		for (const violation of scanHeadingViolations(inserted, sourceMeta.body, 1, 4)) {
			findings.push(violation)
		}

		const bodyResult = this.#copy.audit({
			source: sourceMeta.body,
			candidate: candMeta.body,
			tags: bodyTags,
			...(input.prompt !== undefined ? { prompt: input.prompt } : {}),
		})
		const unique = filterUniqueFindings([...findings, ...bodyResult.findings])
		return {
			clean: unique.length === 0,
			findings: unique,
			metrics: {
				...bodyResult.metrics,
				headings: candMeta.headings.length,
			},
		}
	}
}
