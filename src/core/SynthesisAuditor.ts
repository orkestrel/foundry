import type {
	EditAuditFinding,
	EditAuditResult,
	SynthesisAuditInput,
	SynthesisAuditorInterface,
	SynthesisAuditorOptions,
} from './types.js'
import { extractNormalizedWords } from '@orkestrel/train'
import {
	ALPHA_WORD_PATTERN,
	PROSE_ABSENCE_PATTERN,
	PROSE_ASSISTANT_OPENER_PATTERN,
	PROSE_BACKTICK_PATTERN,
	PROSE_CAP_NON_INITIAL_PATTERN,
	PROSE_ECHO_PATTERN,
	PROSE_H2_LINE_PATTERN,
	PROSE_H3_PLUS_PATTERN,
	PROSE_HTTP_ROUTE_PATTERN,
	PROSE_THINK_PATTERN,
} from './constants.js'
import {
	countStyleTerms,
	extractNumberMultiset,
	filterUniqueFindingDetails,
	hasLoopDefect,
	hasSixGramOverlap,
	matchesTokenBoundaryTerm,
	resolveSynthesisAuditorOptions,
	splitProseSentences,
} from './helpers.js'

/** Audits synthesized long-context answers against source grounding, bounds, absence cues, and hygiene. */
export class SynthesisAuditor implements SynthesisAuditorInterface {
	readonly name = 'synthesis'
	readonly version: string
	readonly #floor: number
	readonly #ceiling: number
	readonly #residual: number
	readonly #eval: ReadonlySet<string>

	/** Creates a `SynthesisAuditor` with resolved length, residual, and overlap bounds. */
	constructor(options?: SynthesisAuditorOptions) {
		const resolved = resolveSynthesisAuditorOptions(options)
		this.version = resolved.version
		this.#floor = resolved.floor
		this.#ceiling = resolved.ceiling
		this.#residual = resolved.residual
		this.#eval = resolved.eval
	}

	/** Audits one synthesized answer against one or more source context passages. */
	audit(input: SynthesisAuditInput): EditAuditResult {
		const findings: EditAuditFinding[] = []
		const context = input.sources.join('\n\n').trim()
		const absentExtra = input.absent !== undefined ? input.absent.trim() : ''
		const groundingContext = absentExtra.length > 0 ? `${context}\n\n${absentExtra}` : context
		const candidate = input.candidate.trim()
		if (context.length === 0) findings.push({ code: 'empty_context', detail: 'sources' })
		if (PROSE_THINK_PATTERN.test(candidate)) {
			findings.push({ code: 'contains_think_tag', detail: 'think' })
		}
		if (
			PROSE_H3_PLUS_PATTERN.test(candidate) ||
			candidate.split('\n').some((line) => PROSE_H2_LINE_PATTERN.test(line))
		) {
			findings.push({ code: 'contains_heading', detail: 'heading' })
		}
		if (PROSE_BACKTICK_PATTERN.test(candidate)) {
			findings.push({ code: 'contains_backtick_or_fence', detail: 'backtick' })
		}
		if (PROSE_HTTP_ROUTE_PATTERN.test(candidate)) {
			findings.push({ code: 'contains_http_route', detail: 'route' })
		}
		if (PROSE_ASSISTANT_OPENER_PATTERN.test(candidate)) {
			findings.push({ code: 'assistant_opener', detail: 'opener' })
		}
		if (PROSE_ECHO_PATTERN.test(candidate)) {
			findings.push({ code: 'prompt_echo_leak', detail: 'echo' })
		}
		if (hasSixGramOverlap(candidate, this.#eval)) {
			findings.push({ code: 'six_gram_overlap', detail: 'eval' })
		}
		if (hasLoopDefect(candidate)) findings.push({ code: 'loop_repeat', detail: 'loop' })

		const words = extractNormalizedWords(candidate)
		if (words.length < this.#floor || words.length > this.#ceiling) {
			findings.push({ code: 'synthesis_length_bounds', detail: String(words.length) })
		}

		const sourceNumbers = extractNumberMultiset(groundingContext)
		const candidateNumbers = extractNumberMultiset(candidate)
		for (const key of candidateNumbers.keys()) {
			if (!sourceNumbers.has(key)) {
				findings.push({ code: 'novel_or_excess_number', detail: key })
			}
		}

		const sourceCapitals = new Set(groundingContext.match(ALPHA_WORD_PATTERN) ?? [])
		for (const hit of candidate.matchAll(PROSE_CAP_NON_INITIAL_PATTERN)) {
			const token = hit[1] ?? ''
			if (
				token.length > 0 &&
				!sourceCapitals.has(token) &&
				!matchesTokenBoundaryTerm(groundingContext, token)
			) {
				findings.push({ code: 'novel_capitalized_name', detail: token })
			}
		}

		const styleHits = countStyleTerms(candidate)
		if (styleHits > this.#residual) {
			findings.push({ code: 'residual_style_or_slop_gt_limit', detail: String(styleHits) })
		}

		if (input.absent !== undefined && !PROSE_ABSENCE_PATTERN.test(candidate)) {
			findings.push({ code: 'absence_statement_absent', detail: 'absence' })
		}

		const unique = filterUniqueFindingDetails(findings)
		return {
			clean: unique.length === 0,
			findings: unique,
			metrics: {
				exact: 0,
				retention: 0,
				jaccard: 0,
				novel: 0,
				drift: styleHits,
				residual: styleHits,
				ratio: context.length > 0 ? Number((candidate.length / context.length).toFixed(4)) : 0,
				headings: 0,
				rewritten: 0,
				sentences: splitProseSentences(candidate).length,
				breaks: 0,
			},
		}
	}
}
