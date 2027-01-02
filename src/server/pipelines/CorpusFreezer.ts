import type {
	AttributionRecord,
	DuplicateScorePair,
	EditAuditorInterface,
	ProseRubricScore,
	SynthesisAuditorInterface,
} from '@src/core'
import type {
	CorpusFreezeInput,
	CorpusFreezePolicy,
	CorpusFreezeResult,
	CorpusFreezerInterface,
	CorpusFreezerOptions,
	FreezeBandPolicy,
	FrozenProseWire,
	ProseCandidateWire,
} from '../types.js'
import { isRecord } from '@orkestrel/contract'
import { createTokenizer, readGGUF } from '@orkestrel/infer'
import { createFileSource } from '@orkestrel/infer/server'
import {
	buildAttributionRecord,
	computeContextVerdict,
	computeDuplicateStability,
	computeProseVerdict,
	createCopyEditAuditor,
	createHeadingEditAuditor,
	createMixedEditAuditor,
	createSynthesisAuditor,
	hasSixGramOverlap,
	parseContextRubricScore,
	parseProseRubricScore,
	PROSE_THINK_PATTERN,
} from '@src/core'
import { mkdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { PROSE_FREEZE_MANIFEST_SCHEMA, PROSE_SERVER_DEFAULT_FILENAMES } from '../constants.js'
import {
	assertUnsealedPath,
	bumpCounter,
	checkModelUniformity,
	collectDuplicateShardRows,
	computeFileDigestSync,
	countGGUFTokens,
	readJsonlRecords,
	readShardPrefix,
	readSixGramIndex,
	readStressHashes,
	readTextArrayField,
	readTextField,
	resolveFreezeCandidate,
	validateProseCandidateWire,
	writeAtomicText,
} from '../helpers.js'

/** Freezes graded and audited prose shards into a deterministic, attributed Phase 2 JSONL release. */
export class CorpusFreezer implements CorpusFreezerInterface {
	readonly policy: CorpusFreezePolicy
	readonly #copy: EditAuditorInterface
	readonly #heading: EditAuditorInterface
	readonly #mixed: EditAuditorInterface
	readonly #synthesis: SynthesisAuditorInterface

	/** Creates a `CorpusFreezer` configured strictly by declarative `policy` and auditor bounds. */
	constructor(options: CorpusFreezerOptions) {
		this.policy = options.policy
		const auditorOptions = {
			...(options.version !== undefined ? { version: options.version } : {}),
			...(options.overlap !== undefined ? { overlap: options.overlap } : {}),
			...(options.exact !== undefined ? { exact: options.exact } : {}),
			...(options.sentences !== undefined ? { sentences: options.sentences } : {}),
		}
		this.#copy = createCopyEditAuditor(auditorOptions)
		this.#heading = createHeadingEditAuditor(auditorOptions)
		this.#mixed = createMixedEditAuditor(auditorOptions)
		this.#synthesis = createSynthesisAuditor(
			options.version !== undefined ? { version: options.version } : undefined,
		)
	}

	/** Executes deterministic gate verification, auditing, and atomic dataset freeze. */
	async execute(input: CorpusFreezeInput): Promise<CorpusFreezeResult> {
		assertUnsealedPath(input.shards)
		assertUnsealedPath(input.output)
		assertUnsealedPath(input.candidates)
		assertUnsealedPath(input.controls)
		mkdirSync(input.output, { recursive: true })

		const errors: string[] = []
		const gramsIndex = readSixGramIndex(input.grams)
		const stress = readStressHashes(input.stress)
		const source = await createFileSource(input.tokenizer)
		const header = await readGGUF(source)
		const tokenizer = createTokenizer(header.metadata)
		const rawBosId = header.metadata.get('tokenizer.ggml.bos_token_id')
		const rawAddBos = header.metadata.get('tokenizer.ggml.add_bos_token')
		const bos = {
			...(rawBosId !== undefined && typeof rawBosId.value === 'number'
				? { id: rawBosId.value }
				: {}),
			prepend: rawAddBos?.encoding === 'bool' && rawAddBos.value,
		}

		const candidates: readonly ProseCandidateWire[] = readJsonlRecords(input.candidates).map(
			(row) => validateProseCandidateWire(row),
		)
		const candidateById = new Map<string, ProseCandidateWire>()
		for (const candidate of candidates) {
			candidateById.set(candidate.row_id, candidate)
		}

		const controls = readJsonlRecords(input.controls)
		const negativeIds = new Set<string>()
		const dupMap = new Map<string, string>()
		for (const control of controls) {
			const controlId = readTextField(control, 'row_id')
			const controlType = readTextField(control, 'controlType')
			if (controlType === 'planted_negative') {
				negativeIds.add(controlId)
			} else if (controlType === 'duplicate_pair') {
				dupMap.set(controlId, readTextField(control, 'pairOfRowId'))
			}
		}

		const negRows = readShardPrefix(input.shards, this.policy.prefixes.negatives)
		errors.push(...collectDuplicateShardRows(negRows))
		const dupRows = readShardPrefix(input.shards, this.policy.prefixes.duplicates)
		errors.push(...collectDuplicateShardRows(dupRows))
		const gradedRows = this.policy.prefixes.graded.flatMap((prefix) => {
			const prefixRows = readShardPrefix(input.shards, prefix)
			errors.push(...collectDuplicateShardRows(prefixRows))
			return prefixRows
		})
		const headingRows = readShardPrefix(input.shards, this.policy.prefixes.headings)
		errors.push(...collectDuplicateShardRows(headingRows))
		const repairRows = readShardPrefix(input.shards, this.policy.prefixes.repairs)
		errors.push(...collectDuplicateShardRows(repairRows))
		const synthRows =
			this.policy.prefixes.synthesis !== undefined
				? readShardPrefix(input.shards, this.policy.prefixes.synthesis)
				: []
		errors.push(...collectDuplicateShardRows(synthRows))

		const allRows = [
			...negRows,
			...dupRows,
			...gradedRows,
			...headingRows,
			...repairRows,
			...synthRows,
		]
		const { model, revision } = checkModelUniformity(allRows, this.policy.teachers, errors)

		const parseTotals = allRows.reduce<{ readonly attempted: number; readonly valid: number }>(
			(acc, row) => {
				const rid = readTextField(row, 'row_id')
				if (row['void_think'] === true) errors.push(`void_think:${rid}`)
				const isExemptInvalidJson =
					row['json_attempted'] === true &&
					row['json_ok'] === false &&
					!isRecord(row['teacher']) &&
					!negativeIds.has(rid) &&
					!dupMap.has(rid)
				if (readTextField(row, 'status') === 'graded' && !isRecord(row['teacher'])) {
					if (isExemptInvalidJson) {
						const localVerdict = readTextField(row, 'local_verdict')
						if (localVerdict.length > 0 && localVerdict !== 'DROP') {
							errors.push(`unparseable_teacher_non_drop:${rid}`)
						}
					} else {
						errors.push(`absent_teacher:${rid}`)
					}
				}
				const checkText = [
					readTextField(row, 'repaired_text'),
					readTextField(row, 'spliced_text'),
					readTextField(row, 'synth_text'),
					JSON.stringify(row['teacher'] ?? ''),
				]
				if (checkText.some((slice) => PROSE_THINK_PATTERN.test(slice))) {
					errors.push(`think_leak:${rid}`)
				}
				if (row['json_attempted'] === true) {
					return {
						attempted: acc.attempted + 1,
						valid: acc.valid + (row['json_ok'] === true ? 1 : 0),
					}
				}
				return acc
			},
			{ attempted: 0, valid: 0 },
		)
		const parseRate = parseTotals.attempted > 0 ? parseTotals.valid / parseTotals.attempted : 0
		if (parseTotals.attempted === 0 || parseRate < this.policy.parse.floor) {
			errors.push(`parse_rate_below_floor:${parseRate.toFixed(4)}`)
		}

		const negTotals = negRows.reduce<{ readonly seen: number; readonly dropped: number }>(
			(acc, row) => {
				const rid = readTextField(row, 'row_id')
				if (!negativeIds.has(rid)) return acc
				const parsed = parseProseRubricScore(row['teacher'])
				if (parsed === undefined) {
					errors.push(`unparseable_negative:${rid}`)
					return { seen: acc.seen + 1, dropped: acc.dropped }
				}
				const outcome = computeProseVerdict(parsed, this.policy.verdict)
				if (this.policy.verify === true) {
					const stored = readTextField(row, 'local_verdict')
					if (stored.length > 0 && stored !== outcome.verdict) {
						errors.push(`verdict_mismatch:${rid}:${stored}!=${outcome.verdict}`)
					}
				}
				return {
					seen: acc.seen + 1,
					dropped: acc.dropped + (outcome.verdict === 'DROP' ? 1 : 0),
				}
			},
			{ seen: 0, dropped: 0 },
		)
		const negRecall = negTotals.seen > 0 ? negTotals.dropped / negTotals.seen : 0
		if (negTotals.seen === 0 || negRecall < this.policy.negative.floor) {
			errors.push(`negative_recall_below_floor:${negRecall.toFixed(4)}`)
		}

		const gradedScoreMap = new Map<string, ProseRubricScore>()
		const gradedVerdictMap = new Map<string, 'KEEP_AS_IS' | 'REPAIR_LIGHT' | 'DROP'>()
		const contextOkSet = new Set<string>()
		const contextAbsentMap = new Map<string, string>()
		for (const row of gradedRows) {
			const rid = readTextField(row, 'row_id')
			const teacher = row['teacher']
			if (isRecord(teacher) && 'context_verdict' in teacher && this.policy.context !== undefined) {
				const ctxScore = parseContextRubricScore(teacher)
				if (ctxScore === undefined) {
					errors.push(`unparseable_context:${rid}`)
					continue
				}
				contextAbsentMap.set(rid, ctxScore.absent)
				if (computeContextVerdict(ctxScore, this.policy.context).verdict === 'CONTEXT_OK') {
					contextOkSet.add(rid)
				}
				continue
			}
			if (
				row['json_attempted'] === true &&
				row['json_ok'] === false &&
				!isRecord(teacher) &&
				!negativeIds.has(rid) &&
				!dupMap.has(rid)
			) {
				continue
			}
			const score = parseProseRubricScore(teacher)
			if (score === undefined) {
				errors.push(`unparseable_teacher:${rid}`)
				continue
			}
			const outcome = computeProseVerdict(score, this.policy.verdict)
			if (this.policy.verify === true) {
				const stored = readTextField(row, 'local_verdict')
				if (stored.length > 0 && stored !== outcome.verdict) {
					errors.push(`verdict_mismatch:${rid}:${stored}!=${outcome.verdict}`)
				}
			}
			gradedScoreMap.set(rid, score)
			gradedVerdictMap.set(rid, outcome.verdict)
		}

		const dupPairs: DuplicateScorePair[] = []
		for (const row of dupRows) {
			const cid = readTextField(row, 'row_id')
			const targetId = dupMap.get(cid) ?? readTextField(row, 'pair_of_row_id')
			const primary = gradedScoreMap.get(targetId)
			const primaryVerdict = gradedVerdictMap.get(targetId)
			const repeat = parseProseRubricScore(row['teacher'])
			if (repeat === undefined) {
				errors.push(`unparseable_duplicate:${cid}`)
				continue
			}
			if (primary === undefined || primaryVerdict === undefined) continue
			const repeatVerdict = computeProseVerdict(repeat, this.policy.verdict).verdict
			dupPairs.push({ id: cid, primary, repeat, first: primaryVerdict, second: repeatVerdict })
		}
		const stability = computeDuplicateStability(dupPairs)
		if (stability.pairs < this.policy.duplicate.floor) {
			errors.push(`duplicate_pairs_below_floor:${String(stability.pairs)}`)
		} else {
			const agreement = stability.agreed / stability.pairs
			const severeShare = stability.severe / stability.pairs
			if (agreement < this.policy.duplicate.agreement) {
				errors.push(`duplicate_agreement_below_floor:${agreement.toFixed(4)}`)
			}
			if (severeShare > this.policy.duplicate.severe) {
				errors.push(`duplicate_severe_above_ceiling:${severeShare.toFixed(4)}`)
			}
		}

		const headingMap = new Map<string, Readonly<Record<string, unknown>>>()
		for (const row of headingRows) headingMap.set(readTextField(row, 'row_id'), row)
		const repairMap = new Map<string, Readonly<Record<string, unknown>>>()
		for (const row of repairRows) repairMap.set(readTextField(row, 'row_id'), row)

		const bandPolicyMap = new Map<string, FreezeBandPolicy>()
		const counts: Record<string, number> = {}
		for (const band of this.policy.bands) {
			bandPolicyMap.set(band.source, band)
			counts[band.plain] = 0
			if (band.headed !== undefined) counts[band.headed.label] = 0
		}

		const usedParents = new Set<string>()
		const selected: FrozenProseWire[] = []
		const attributions: AttributionRecord[] = []
		const bucketCounts: Record<string, number> = {}
		const tallies = { human: 0, synth: 0 }

		const orderedCandidates = [...candidates].sort((left, right) => {
			const lv = gradedVerdictMap.get(left.row_id) === 'KEEP_AS_IS' ? 0 : 1
			const rv = gradedVerdictMap.get(right.row_id) === 'KEEP_AS_IS' ? 0 : 1
			const ln = left.hasNativeH2 ? 0 : 1
			const rn = right.hasNativeH2 ? 0 : 1
			return ln - rn || lv - rv || left.row_id.localeCompare(right.row_id)
		})

		for (const candidate of orderedCandidates) {
			const rid = candidate.row_id
			const policy = bandPolicyMap.get(candidate.band)
			if (policy === undefined) continue
			const parentHash = candidate.parent_sha256
			const contentHash = candidate.content_sha256
			if (parentHash.length > 0 && usedParents.has(parentHash)) continue
			if (stress.content.has(contentHash) || stress.parent.has(parentHash)) continue

			const score = gradedScoreMap.get(rid)
			const verdict = gradedVerdictMap.get(rid)
			const stripped = candidate.strips.length > 0
			const chosen = resolveFreezeCandidate({
				candidate,
				policy,
				score,
				verdict,
				contextOk: contextOkSet.has(rid),
				humanUsed: tallies.human,
				humanCeiling: this.policy.human?.ceiling,
				counts,
				bucketCounts,
				tokenizer,
				bos,
				headingReply: headingMap.get(rid),
				repairReply: repairMap.get(rid),
				headingAuditor: this.#heading,
				copyAuditor: this.#copy,
				mixedAuditor: this.#mixed,
				model,
				revision,
			})
			if (chosen === undefined) continue
			if (hasSixGramOverlap(chosen.finalText, gramsIndex.grams)) continue
			const limit =
				policy.headed !== undefined && chosen.targetKey === policy.headed.label
					? policy.headed.quota
					: policy.quota
			if ((counts[chosen.targetKey] ?? 0) >= limit) continue

			if (chosen.bucket !== undefined) bumpCounter(bucketCounts, chosen.bucket)
			if (chosen.isHuman) tallies.human += 1
			const tokenTotal = countGGUFTokens(tokenizer, chosen.finalText, bos)
			const scoreMap: Readonly<Record<string, number>> =
				score === undefined
					? {}
					: {
							clarity: score.axes.clarity,
							self_contained: score.axes.self,
							neutrality: score.axes.neutrality,
							factual_hygiene: score.axes.hygiene,
							structure: score.axes.structure,
							prompt_fit: score.axes.fit,
						}
			if (parentHash.length > 0) usedParents.add(parentHash)
			bumpCounter(counts, chosen.targetKey)
			selected.push({
				row_id: rid,
				band: chosen.targetKey,
				source_key: candidate.source_key,
				record_id: candidate.record_id,
				content_sha256: contentHash,
				parent_sha256: parentHash,
				licence: candidate.licence,
				evidence: candidate.evidence,
				author: candidate.author,
				publisher: candidate.publisher,
				excluded: false,
				native: candidate.hasNativeH2,
				stripped,
				strips: candidate.strips,
				edit: chosen.edit,
				modification: chosen.modification,
				tags: chosen.tags,
				prompt: chosen.finalPrompt,
				text: chosen.finalText,
				...(candidate.context.length > 0 ? { context: candidate.context } : {}),
				tokens: tokenTotal,
			})
			attributions.push(
				buildAttributionRecord({
					source: candidate.source_key,
					record: candidate.record_id,
					content: contentHash,
					parent: parentHash,
					licence: { identifier: candidate.licence, evidence: candidate.evidence },
					author: candidate.author,
					modification: chosen.modification,
					revision,
					edit: chosen.edit,
					strips: candidate.strips,
					scores: scoreMap,
				}),
			)
		}

		const synthCeiling = this.policy.synthesis?.ceiling ?? 0
		const synthBand = this.policy.bands.find((entry) => entry.synthesis === true)
		if (
			synthBand !== undefined &&
			synthBand.edits.includes('synthesized') &&
			synthRows.length > 0
		) {
			for (const row of synthRows) {
				if (synthCeiling > 0 && tallies.synth >= synthCeiling) break
				if ((counts[synthBand.plain] ?? 0) >= synthBand.quota) break
				if (readTextField(row, 'status') !== 'synthesized') continue
				const sourceIds = readTextArrayField(row, 'source_row_ids')
				const contextDirect = readTextField(row, 'context')
				const contextParts =
					contextDirect.length > 0
						? [contextDirect]
						: sourceIds
								.map((sid) => candidateById.get(sid)?.text ?? '')
								.filter((slice) => slice.length > 0)
				if (contextParts.length === 0) continue
				const synthText = readTextField(row, 'synth_text')
				if (hasSixGramOverlap(synthText, gramsIndex.grams)) continue
				const parentHashes = readTextArrayField(row, 'parent_sha256s')
				if (parentHashes.length === 0) continue
				if (parentHashes.some((hash) => stress.parent.has(hash))) continue
				if (
					sourceIds.some((sid) => {
						const parentHash = candidateById.get(sid)?.parent_sha256 ?? ''
						return parentHash.length > 0 && stress.parent.has(parentHash)
					})
				) {
					continue
				}
				const synthForm = readTextField(row, 'synth_kind')
				const isAbsence = synthForm === 'partial_absence'
				const directAbsent = isAbsence ? readTextField(row, 'absent_detail').trim() : ''
				const mapDetails = isAbsence
					? [
							...new Set(
								sourceIds
									.map((sid) => (contextAbsentMap.get(sid) ?? '').trim())
									.filter((detail) => detail.length > 0),
							),
						]
					: []
				const joinedMap = mapDetails.join('; ')
				const rid = readTextField(row, 'row_id')
				if (
					isAbsence &&
					directAbsent.length > 0 &&
					joinedMap.length > 0 &&
					directAbsent !== joinedMap &&
					!mapDetails.includes(directAbsent)
				) {
					errors.push(`absent_detail_mismatch:${rid}`)
					continue
				}
				const joinedAbsent = isAbsence
					? directAbsent.length > 0
						? directAbsent
						: joinedMap
					: undefined
				const audit = this.#synthesis.audit({
					sources: contextParts,
					candidate: synthText,
					...(joinedAbsent !== undefined ? { absent: joinedAbsent } : {}),
				})
				if (!audit.clean) continue
				const question = readTextField(row, 'question')
				tallies.synth += 1
				bumpCounter(counts, synthBand.plain)
				selected.push({
					row_id: rid,
					band: synthBand.plain,
					source_key: readTextField(row, 'source_key') || 'synthesized',
					record_id: rid,
					content_sha256: '',
					parent_sha256: '',
					licence: this.policy.licence.identifier,
					evidence: this.policy.licence.evidence,
					author: model,
					publisher: model,
					excluded: false,
					native: false,
					stripped: false,
					strips: [],
					edit: 'synthesized',
					modification: `synthesized:${model}@${revision}`,
					tags: [],
					prompt: question,
					text: synthText,
					context: contextParts.join('\n\n'),
					source_row_ids: sourceIds,
					synth_kind: synthForm,
					tokens: countGGUFTokens(tokenizer, synthText, bos),
				})
			}
		}

		if (this.policy.shortfall !== true) {
			for (const band of this.policy.bands) {
				if (band.headed !== undefined) {
					const total = (counts[band.plain] ?? 0) + (counts[band.headed.label] ?? 0)
					if (total < band.quota) {
						errors.push(`band_shortfall:${band.source}:${String(total)}<${String(band.quota)}`)
					}
				} else if ((counts[band.plain] ?? 0) < band.quota) {
					errors.push(
						`band_shortfall:${band.plain}:${String(counts[band.plain] ?? 0)}<${String(band.quota)}`,
					)
				}
			}
		}

		const datasetPath = join(input.output, PROSE_SERVER_DEFAULT_FILENAMES.dataset)
		const attributionPath = join(input.output, PROSE_SERVER_DEFAULT_FILENAMES.attribution)
		const manifestPath = join(input.output, PROSE_SERVER_DEFAULT_FILENAMES.manifest)
		writeAtomicText(
			datasetPath,
			`${selected.map((entry) => JSON.stringify(entry)).join('\n')}${selected.length > 0 ? '\n' : ''}`,
		)
		writeAtomicText(
			attributionPath,
			`${attributions.map((entry) => JSON.stringify(entry)).join('\n')}${attributions.length > 0 ? '\n' : ''}`,
		)

		const manifest = {
			schema: PROSE_FREEZE_MANIFEST_SCHEMA,
			rubric: this.policy.rubric,
			clean: errors.length === 0,
			errors,
			model,
			revision,
			parseRate: Number(parseRate.toFixed(4)),
			negativeRecall: Number(negRecall.toFixed(4)),
			duplicateStability: stability,
			gramsDigest: gramsIndex.digest,
			counts,
			buckets: bucketCounts,
			synthesized: tallies.synth,
			human: tallies.human,
			dataset: {
				path: datasetPath,
				bytes: statSync(datasetPath).size,
				sha256: computeFileDigestSync(datasetPath),
				rows: selected.length,
			},
			attribution: {
				path: attributionPath,
				bytes: statSync(attributionPath).size,
				sha256: computeFileDigestSync(attributionPath),
				rows: attributions.length,
			},
		}
		writeAtomicText(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
		return {
			clean: errors.length === 0,
			errors,
			model,
			revision,
			total: selected.length,
			counts,
			dataset: datasetPath,
			attribution: attributionPath,
			manifest: manifestPath,
		}
	}
}
