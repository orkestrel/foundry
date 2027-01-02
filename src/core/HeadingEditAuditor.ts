import type {
	EditAuditFinding,
	EditAuditInput,
	EditAuditorInterface,
	EditAuditorOptions,
	EditAuditResult,
} from './types.js'
import { collapseWhitespace } from '@orkestrel/interpret'
import {
	extractMarkdownHeadings,
	filterUniqueFindings,
	matchesSentenceBoundaryBreaks,
	resolveEditAuditorOptions,
	scanHeadingViolations,
	scanSharedBodyFindings,
	splitProseSentences,
} from './helpers.js'

/** Audits heading-insertion edits verifying whitespace-collapsed body equality and sentence-boundary breaks. */
export class HeadingEditAuditor implements EditAuditorInterface {
	readonly name = 'heading-edit'
	readonly version: string
	readonly #eval: ReadonlySet<string>

	/** Creates a `HeadingEditAuditor` with resolved overlap and version options. */
	constructor(options?: EditAuditorOptions) {
		const resolved = resolveEditAuditorOptions(options)
		this.version = resolved.version
		this.#eval = resolved.eval
	}

	/** Audits one source and candidate heading-insertion pair. */
	audit(input: EditAuditInput): EditAuditResult {
		const findings: EditAuditFinding[] = []
		const sourceTrimmed = input.source.trim()
		const candTrimmed = input.candidate.trim()
		const ratio = sourceTrimmed.length > 0 ? candTrimmed.length / sourceTrimmed.length : 0
		if (ratio < 1) {
			findings.push({ code: 'length_ratio_heading', detail: ratio.toFixed(4) })
		}

		const sourceMeta = extractMarkdownHeadings(sourceTrimmed)
		const candMeta = extractMarkdownHeadings(candTrimmed)
		const collapsedSource = collapseWhitespace(sourceMeta.body)
		const collapsedCand = collapseWhitespace(candMeta.body)
		const exact = collapsedSource === collapsedCand ? 100 : 0
		if (exact !== 100) {
			findings.push({ code: 'body_modified', detail: 'collapsed_mismatch' })
		}

		const breakCheck = matchesSentenceBoundaryBreaks(sourceMeta.body, candMeta.body)
		if (!breakCheck.clean) {
			findings.push({ code: 'mid_sentence_break', detail: String(breakCheck.added) })
		}

		for (const violation of scanHeadingViolations(candMeta.headings, sourceMeta.body, 2, 4)) {
			findings.push(violation)
		}

		const shared = scanSharedBodyFindings(
			sourceMeta.body,
			candTrimmed,
			candMeta.body,
			this.#eval,
			input.prompt,
		)
		const unique = filterUniqueFindings([...findings, ...shared.findings])
		return {
			clean: unique.length === 0,
			findings: unique,
			metrics: {
				exact,
				retention: exact === 100 ? 1 : 0,
				jaccard: exact === 100 ? 1 : 0,
				novel: shared.novel,
				drift: shared.drift,
				residual: shared.residual,
				ratio: Number(ratio.toFixed(4)),
				headings: candMeta.headings.length,
				rewritten: 0,
				sentences: splitProseSentences(candMeta.body).length,
				breaks: breakCheck.added,
			},
		}
	}
}
