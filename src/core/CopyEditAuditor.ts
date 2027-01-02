import type {
	EditAuditFinding,
	EditAuditInput,
	EditAuditorInterface,
	EditAuditorOptions,
	EditAuditResult,
} from './types.js'
import { extractNormalizedWords } from '@orkestrel/train'
import { PROSE_REWRITE_TAGS } from './constants.js'
import {
	computeTokenJaccard,
	computeWordLcsLength,
	extractMarkdownHeadings,
	filterInsertedHeadings,
	filterUniqueFindings,
	matchesWordSubsequence,
	resolveEditAuditorOptions,
	scanSharedBodyFindings,
	splitProseSentences,
} from './helpers.js'

/** Audits copyedits (`trim_*` and `rewrite_*`) against fidelity, order, rewrite budget, and hygiene bounds. */
export class CopyEditAuditor implements EditAuditorInterface {
	readonly name = 'copy-edit'
	readonly version: string
	readonly #overlap: number
	readonly #exact: number
	readonly #sentences: number
	readonly #eval: ReadonlySet<string>

	/** Creates a `CopyEditAuditor` with resolved fidelity options. */
	constructor(options?: EditAuditorOptions) {
		const resolved = resolveEditAuditorOptions(options)
		this.version = resolved.version
		this.#overlap = resolved.overlap
		this.#exact = resolved.exact
		this.#sentences = resolved.sentences
		this.#eval = resolved.eval
	}

	/** Audits one source and candidate copyedit pair and returns row-level findings and metrics. */
	audit(input: EditAuditInput): EditAuditResult {
		const sourceMeta = extractMarkdownHeadings(input.source.trim())
		const candMeta = extractMarkdownHeadings(input.candidate.trim())
		const addedHeadings = filterInsertedHeadings(sourceMeta.headings, candMeta.headings)
		const initialFindings: EditAuditFinding[] =
			addedHeadings.length > 0
				? [{ code: 'unexpected_h2', detail: String(addedHeadings.length) }]
				: []

		const sourceBody = sourceMeta.body
		const candBody = candMeta.body
		const ratio = sourceBody.length > 0 ? candBody.length / sourceBody.length : 0
		if (ratio < 0.75 || ratio > 1.05) {
			initialFindings.push({ code: 'length_ratio_copy', detail: ratio.toFixed(4) })
		}

		const sourceSentences = splitProseSentences(sourceBody)
		const candSentences = splitProseSentences(candBody)
		const sourceWordLists = sourceSentences.map((sentence) => extractNormalizedWords(sentence))
		const rewriteBudget = input.tags.filter((tag) => PROSE_REWRITE_TAGS.includes(tag)).length

		const emptyDeletions: readonly string[] = []
		const walk = candSentences.reduce(
			(acc, sentence) => {
				const exactIndex = sourceSentences.indexOf(sentence)
				if (exactIndex >= 0) {
					return {
						lastIndex: Math.max(acc.lastIndex, exactIndex),
						exactCount: acc.exactCount + 1,
						rewrittenCount: acc.rewrittenCount,
						minJaccard: acc.minJaccard,
						orderBroken: acc.orderBroken || exactIndex < acc.lastIndex,
						deletions: acc.deletions,
					}
				}
				const candWords = extractNormalizedWords(sentence)
				const bestSubseq = sourceWordLists.reduce(
					(best, sourceWords, j) => {
						if (sourceWords.length === 0 || !matchesWordSubsequence(candWords, sourceWords)) {
							return best
						}
						const keptRatio = candWords.length / sourceWords.length
						return keptRatio > best.ratio ? { index: j, ratio: keptRatio } : best
					},
					{ index: -1, ratio: 0 },
				)
				if (bestSubseq.index >= 0) {
					return {
						lastIndex: Math.max(acc.lastIndex, bestSubseq.index),
						exactCount: acc.exactCount,
						rewrittenCount: acc.rewrittenCount,
						minJaccard: acc.minJaccard,
						orderBroken: acc.orderBroken || bestSubseq.index < acc.lastIndex,
						deletions:
							bestSubseq.ratio < 0.5
								? [...acc.deletions, bestSubseq.ratio.toFixed(3)]
								: acc.deletions,
					}
				}
				const bestMatch = sourceSentences.reduce(
					(best, sourceSentence, j) => {
						const score = computeTokenJaccard(sentence, sourceSentence)
						return score > best.score ? { index: j, score } : best
					},
					{ index: -1, score: 0 },
				)
				return {
					lastIndex:
						bestMatch.index >= 0 ? Math.max(acc.lastIndex, bestMatch.index) : acc.lastIndex,
					exactCount: acc.exactCount,
					rewrittenCount: acc.rewrittenCount + 1,
					minJaccard: bestMatch.score < acc.minJaccard ? bestMatch.score : acc.minJaccard,
					orderBroken: acc.orderBroken || (bestMatch.index >= 0 && bestMatch.index < acc.lastIndex),
					deletions: acc.deletions,
				}
			},
			{
				lastIndex: -1,
				exactCount: 0,
				rewrittenCount: 0,
				minJaccard: 1,
				orderBroken: false,
				deletions: emptyDeletions,
			},
		)

		const findings: EditAuditFinding[] = [
			...initialFindings,
			...walk.deletions.map((detail) => ({ code: 'deletion_below_50pct', detail })),
		]
		if (walk.orderBroken) findings.push({ code: 'sentence_order_violated', detail: 'order' })
		if (walk.rewrittenCount > rewriteBudget) {
			findings.push({
				code: 'rewrite_budget_exceeded',
				detail: `${String(walk.rewrittenCount)}>${String(rewriteBudget)}`,
			})
		}
		if (walk.minJaccard < 0.6) {
			findings.push({ code: 'edited_jaccard_below_060', detail: walk.minJaccard.toFixed(3) })
		}

		const exactShare = candSentences.length > 0 ? walk.exactCount / candSentences.length : 0
		if (candSentences.length >= this.#sentences && exactShare < this.#exact) {
			findings.push({ code: 'exact_sentence_below_70pct', detail: (exactShare * 100).toFixed(2) })
		}

		const sourceAllWords = extractNormalizedWords(sourceBody)
		const candAllWords = extractNormalizedWords(candBody)
		const lcsLength = computeWordLcsLength(sourceAllWords, candAllWords)
		const retention = candAllWords.length > 0 ? lcsLength / candAllWords.length : 0
		if (retention < this.#overlap) {
			findings.push({ code: 'word_lcs_below_floor', detail: retention.toFixed(4) })
		}

		const shared = scanSharedBodyFindings(
			sourceBody,
			input.candidate.trim(),
			candBody,
			this.#eval,
			input.prompt,
		)
		const unique = filterUniqueFindings([...findings, ...shared.findings])
		return {
			clean: unique.length === 0,
			findings: unique,
			metrics: {
				exact: Number((exactShare * 100).toFixed(2)),
				retention: Number(retention.toFixed(4)),
				jaccard: Number(walk.minJaccard.toFixed(4)),
				novel: shared.novel,
				drift: shared.drift,
				residual: shared.residual,
				ratio: Number(ratio.toFixed(4)),
				headings: candMeta.headings.length,
				rewritten: walk.rewrittenCount,
				sentences: candSentences.length,
				breaks: 0,
			},
		}
	}
}
