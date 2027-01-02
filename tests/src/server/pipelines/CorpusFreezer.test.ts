import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createScratch } from '@orkestrel/test/server'
import { describe, expect, it } from 'vitest'
import { PROSE_MODIFICATION_DETERMINISTIC_STRIP, isFoundryError } from '@src/core'
import {
	CorpusFreezer,
	PROSE_FREEZE_MANIFEST_SCHEMA,
	createCorpusFreezer,
	isProseCandidateWire,
} from '@src/server'
import {
	buildProseCandidateRow,
	buildStressDatabase,
	buildSyntheticTokenizerGGUF,
} from '../../../setupServer.js'

const VERDICT_PROFILE = {
	keep: { floor: 2, sum: 15 },
	repair: { floor: 2, tags: 2, sum: 12 },
}

const CONTEXT_PROFILE = {
	floor: 2,
	sum: 9,
}

const TEACHER_MODEL = 'vendor/test-teacher-v1'
const TEACHER_REV = '9'.repeat(40)
const BASE_TEXT =
	'Coastal marshes trap the fine sediment that is carried downstream by the tidal currents during seasonal storms along the shore. Dense grass stems slow the flow of the water across the broad shallow flats so that the soil can settle in place. Healthy wetlands protect the inland roads and the nearby towns from high wave energy and heavy flooding when the winter winds push the sea up over the low banks.'
const LONG_SYNTH_TEXT =
	'Coastal marshes trap the fine sediment that is carried downstream by the tidal currents during seasonal storms along the shore, and field crews measured 42 meters of marsh width at the survey site. Dense grass stems slow the flow of the water across the broad shallow flats so that the soil can settle in place over the course of the year. Healthy wetlands protect the inland roads and the nearby towns from high wave energy and heavy flooding when the winter winds push the sea up over the low banks. The survey records confirm that these seasonal buffers keep the tide water from reaching the paved highway that runs behind the outer ridge, while the grass beds remain stable in the shallow water throughout both the spring runoff and the dry summer months.'
const ABSENCE_SYNTH_TEXT =
	'Coastal marshes trap the fine sediment that is carried downstream by the tidal currents during seasonal storms along the shore, and field crews measured 42 meters of marsh width at the survey site. Dense grass stems slow the flow of the water across the broad shallow flats so that the soil can settle in place over the course of the year. The record does not mention snowfall or wind speeds for the winter survey period, and healthy wetlands protect the inland roads and the nearby towns from high wave energy and heavy flooding when the winter winds push the sea up over the low banks. The survey records confirm that these seasonal buffers keep the tide water from reaching the paved highway that runs behind the outer ridge, while the grass beds remain stable in the shallow water throughout spring runoff and dry summer months.'
const NO_CUE_SYNTH_TEXT =
	'Coastal marshes trap the fine sediment that is carried downstream by the tidal currents during seasonal storms along the shore, and field crews measured 42 meters of marsh width at the survey site. Dense grass stems slow the flow of the water across the broad shallow flats so that the soil can settle in place over the course of the year. Healthy wetlands protect the inland roads and the nearby towns from high wave energy and heavy flooding when the winter winds push the sea up over the low banks. The survey records confirm that these seasonal buffers keep the tide water from reaching the paved highway that runs behind the outer ridge, while the grass beds remain stable in the shallow water throughout both the spring runoff and the dry summer months across the outer coastal flats.'

describe('CorpusFreezer', () => {
	it('freezes ProseCandidateWire strips and native flags, joins absent details, uses policy licence, and emits v2.1 manifest', async () => {
		const scratch = createScratch({ prefix: 'foundry-freezer-' })
		try {
			const shardsDir = join(scratch.path, 'shards')
			const outGood = join(scratch.path, 'out-good')
			const outBadTeacher = join(scratch.path, 'out-bad-teacher')
			const outBadModel = join(scratch.path, 'out-bad-model')
			const shardsBadTeacher = join(scratch.path, 'shards-bad-teacher')
			const shardsBadModel = join(scratch.path, 'shards-bad-model')
			mkdirSync(shardsDir, { recursive: true })
			mkdirSync(shardsBadTeacher, { recursive: true })
			mkdirSync(shardsBadModel, { recursive: true })

			const tokenizerPath = join(scratch.path, 'tok.gguf')
			const stressPath = join(scratch.path, 'stress.sqlite')
			const gramsPath = join(scratch.path, 'grams.json')
			const candsPath = join(scratch.path, 'cands.jsonl')
			const ctrlsPath = join(scratch.path, 'ctrls.jsonl')
			buildSyntheticTokenizerGGUF(tokenizerPath)
			buildStressDatabase(stressPath)
			writeFileSync(gramsPath, JSON.stringify({ sixGrams: [] }), 'utf8')

			const candRows = [
				buildProseCandidateRow(BASE_TEXT, {
					row_id: 'b100-1',
					band: 'b_100_240',
					content_sha256: '1'.repeat(64),
					parent_sha256: '2'.repeat(64),
					strips: ['cc_footer'],
					modification: PROSE_MODIFICATION_DETERMINISTIC_STRIP,
					context: 'Line\u2028separator safe.',
				}),
				buildProseCandidateRow(BASE_TEXT, {
					row_id: 'b100-native',
					band: 'b_100_240',
					record_id: 'r1n',
					content_sha256: 'a'.repeat(64),
					parent_sha256: 'b'.repeat(64),
					hasNativeH2: true,
					strips: ['inline_cite'],
					modification: PROSE_MODIFICATION_DETERMINISTIC_STRIP,
					text: `## Marsh Protection\n\n${BASE_TEXT}`,
				}),
				buildProseCandidateRow(BASE_TEXT, {
					row_id: 'b320-1',
					band: 'b_320_520',
					source_key: 'doab',
					record_id: 'r2',
					content_sha256: '3'.repeat(64),
					parent_sha256: '4'.repeat(64),
					publisher: 'doab',
					outlet: 'doab',
					source_group: 'doab',
					tokens: 340,
				}),
				buildProseCandidateRow(BASE_TEXT, {
					row_id: 'b2k-1',
					band: 'b_2000_7500',
					source_key: 'pubmed',
					record_id: 'r3',
					content_sha256: '5'.repeat(64),
					parent_sha256: '6'.repeat(64),
					publisher: 'pubmed',
					outlet: 'pubmed',
					source_group: 'pubmed',
					tokens: 2500,
					text: `${BASE_TEXT} Additional measurement details record 42 meters of marsh width.`,
				}),
				buildProseCandidateRow(BASE_TEXT, {
					row_id: 'b2k-2',
					band: 'b_2000_7500',
					source_key: 'pubmed',
					record_id: 'r4',
					content_sha256: '7'.repeat(64),
					parent_sha256: '8'.repeat(64),
					publisher: 'pubmed',
					outlet: 'pubmed',
					source_group: 'pubmed',
					tokens: 2500,
					text: `${BASE_TEXT} Additional survey records stay consistent across coastal banks.`,
				}),
			]
			expect(candRows.every((row) => isProseCandidateWire(row))).toBe(true)
			writeFileSync(candsPath, `${candRows.map((row) => JSON.stringify(row)).join('\n')}\n`, 'utf8')

			const ctrlRows = [
				{ row_id: 'neg-1', controlType: 'planted_negative' },
				{ row_id: 'pos-1', controlType: 'positive_keep' },
				{ row_id: 'reg-1', controlType: 'strip_regression' },
				{ row_id: 'dup-1', controlType: 'duplicate_pair', pairOfRowId: 'b100-1' },
			]
			writeFileSync(ctrlsPath, `${ctrlRows.map((row) => JSON.stringify(row)).join('\n')}\n`, 'utf8')

			const meta = {
				model_id: TEACHER_MODEL,
				revision: TEACHER_REV,
				status: 'graded',
				json_attempted: true,
				json_ok: true,
				void_think: false,
			}
			const keepTeacher = {
				verdict: 'KEEP_AS_IS',
				scores: {
					clarity: 3,
					self_contained: 3,
					neutrality: 2,
					factual_hygiene: 3,
					structure: 2,
					prompt_fit: 2,
				},
				repair_tags: [],
				blockers: [],
				draft_prompt: 'How do coastal marshes protect inland roads during storms?',
			}
			const negTeacher = {
				verdict: 'DROP',
				scores: {
					clarity: 1,
					self_contained: 0,
					neutrality: 1,
					factual_hygiene: 1,
					structure: 1,
					prompt_fit: 1,
				},
				repair_tags: [],
				blockers: ['truncated'],
				drop_reason: 'cut',
			}
			const repTeacher = {
				verdict: 'REPAIR_LIGHT',
				scores: {
					clarity: 2,
					self_contained: 2,
					neutrality: 2,
					factual_hygiene: 2,
					structure: 2,
					prompt_fit: 2,
				},
				repair_tags: ['trim_dateline'],
				blockers: [],
				draft_prompt: 'Explain how coastal marshes protect inland roads during storms.',
			}
			const ctxWithDetail = {
				context_verdict: 'CONTEXT_OK',
				scores: { coherent: 3, complete: 2, answerable: 2, english_clean: 2 },
				question: 'Explain marsh protection.',
				absent_detail: 'Calgary 88 km snowfall',
			}
			const ctxEmptyDetail = {
				context_verdict: 'CONTEXT_OK',
				scores: { coherent: 3, complete: 2, answerable: 2, english_clean: 2 },
				question: 'Explain marsh protection.',
				absent_detail: '',
			}

			writeFileSync(
				join(shardsDir, 'pass1-neg-00000.jsonl'),
				`${JSON.stringify({ ...meta, row_id: 'neg-1', local_verdict: 'DROP', teacher: negTeacher })}\n`,
				'utf8',
			)
			writeFileSync(
				join(shardsDir, 'pass1-dup-00000.jsonl'),
				`${JSON.stringify({ ...meta, row_id: 'dup-1', pair_of_row_id: 'b100-1', local_verdict: 'KEEP_AS_IS', teacher: keepTeacher })}\n`,
				'utf8',
			)
			writeFileSync(
				join(shardsDir, 'pass1-b_100_240-00000.jsonl'),
				`${[
					{ ...meta, row_id: 'b100-1', local_verdict: 'KEEP_AS_IS', teacher: keepTeacher },
					{ ...meta, row_id: 'b100-native', local_verdict: 'KEEP_AS_IS', teacher: keepTeacher },
				]
					.map((row) => JSON.stringify(row))
					.join('\n')}\n`,
				'utf8',
			)
			writeFileSync(
				join(shardsDir, 'pass1-b_320_520-00000.jsonl'),
				`${JSON.stringify({ ...meta, row_id: 'b320-1', local_verdict: 'REPAIR_LIGHT', teacher: repTeacher })}\n`,
				'utf8',
			)
			writeFileSync(
				join(shardsDir, 'pass1-b_2000_7500-00000.jsonl'),
				`${[
					{ ...meta, row_id: 'b2k-1', local_verdict: 'CONTEXT_OK', teacher: ctxWithDetail },
					{ ...meta, row_id: 'b2k-2', local_verdict: 'CONTEXT_OK', teacher: ctxEmptyDetail },
				]
					.map((row) => JSON.stringify(row))
					.join('\n')}\n`,
				'utf8',
			)
			writeFileSync(
				join(shardsDir, 'pass2-layer2-repairs-00000.jsonl'),
				`${JSON.stringify({ ...meta, status: 'repaired', json_attempted: false, json_ok: false, row_id: 'b320-1', repaired_text: BASE_TEXT })}\n`,
				'utf8',
			)
			writeFileSync(
				join(shardsDir, 'pass3-longctx-synth-00000.jsonl'),
				`${[
					{
						...meta,
						status: 'synthesized',
						json_attempted: false,
						json_ok: false,
						row_id: 'synth-single-1',
						source_row_ids: ['b2k-1'],
						synth_kind: 'single_doc',
						question: 'How do coastal marshes protect inland roads?',
						synth_text: LONG_SYNTH_TEXT,
						context: LONG_SYNTH_TEXT,
					},
					{
						...meta,
						status: 'synthesized',
						json_attempted: false,
						json_ok: false,
						row_id: 'synth-absent-reject-empty-cue',
						source_row_ids: ['b2k-2'],
						synth_kind: 'partial_absence',
						question: 'What winter weather is noted?',
						synth_text: NO_CUE_SYNTH_TEXT,
						context: NO_CUE_SYNTH_TEXT,
					},
					{
						...meta,
						status: 'synthesized',
						json_attempted: false,
						json_ok: false,
						row_id: 'synth-absent-join',
						source_row_ids: ['b2k-1', 'b2k-2'],
						synth_kind: 'partial_absence',
						question: 'What winter weather is noted?',
						synth_text: ABSENCE_SYNTH_TEXT,
						context: LONG_SYNTH_TEXT,
					},
				]
					.map((row) => JSON.stringify(row))
					.join('\n')}\n`,
				'utf8',
			)

			const freezer = createCorpusFreezer({
				policy: {
					rubric: 'unit-test',
					verdict: VERDICT_PROFILE,
					context: CONTEXT_PROFILE,
					bands: [
						{
							source: 'b_100_240',
							plain: 'b_100_240',
							headed: { label: 'b_100_240_headed', quota: 10 },
							quota: 10,
							edits: ['verbatim', 'strip'],
						},
						{
							source: 'b_320_520',
							plain: 'b_320_520_plain',
							headed: { label: 'b_320_520_headed', quota: 10 },
							quota: 10,
							edits: ['trim'],
						},
						{
							source: 'b_2000_7500',
							plain: 'b_2000_7500',
							quota: 10,
							edits: ['verbatim', 'strip', 'synthesized'],
							synthesis: true,
						},
					],
					prefixes: {
						negatives: 'pass1-neg',
						duplicates: 'pass1-dup',
						graded: ['pass1-b_100_240', 'pass1-b_320_520', 'pass1-b_2000_7500'],
						headings: 'pass2-p9-headings',
						repairs: 'pass2-layer2-repairs',
						synthesis: 'pass3-longctx-synth',
					},
					parse: { floor: 0.99 },
					negative: { floor: 0.95 },
					duplicate: { floor: 1, agreement: 0.85, severe: 0.02 },
					teachers: [TEACHER_MODEL],
					licence: { identifier: 'Apache-2.0', evidence: 'policy-synth-licence' },
					verify: true,
					shortfall: true,
					synthesis: { ceiling: 4 },
					human: { ceiling: 1 },
				},
			})
			expect(freezer).toBeInstanceOf(CorpusFreezer)
			const goodRes = await freezer.execute({
				shards: shardsDir,
				output: outGood,
				candidates: candsPath,
				controls: ctrlsPath,
				grams: gramsPath,
				stress: stressPath,
				tokenizer: tokenizerPath,
			})
			expect(goodRes.clean).toBe(true)
			const manifestText = readFileSync(goodRes.manifest, 'utf8')
			expect(manifestText).toContain(PROSE_FREEZE_MANIFEST_SCHEMA)
			const frozenRows: ReadonlyArray<Record<string, unknown>> = readFileSync(
				goodRes.dataset,
				'utf8',
			)
				.trim()
				.split('\n')
				.map((line) => JSON.parse(line))
			const b100Frozen = frozenRows.find((row) => row['row_id'] === 'b100-1')
			const nativeFrozen = frozenRows.find((row) => row['row_id'] === 'b100-native')
			const b320Frozen = frozenRows.find((row) => row['row_id'] === 'b320-1')
			const synthSingle = frozenRows.find((row) => row['row_id'] === 'synth-single-1')
			const synthAbsentOk = frozenRows.find((row) => row['row_id'] === 'synth-absent-join')
			const synthAbsentBad = frozenRows.find(
				(row) => row['row_id'] === 'synth-absent-reject-empty-cue',
			)

			// RED -> GREEN: candidate strips + hasNativeH2 are read directly rather than reverting to verbatim.
			expect(b100Frozen?.['stripped']).toBe(true)
			expect(b100Frozen?.['edit']).toBe('strip')
			expect(b100Frozen?.['modification']).toBe(PROSE_MODIFICATION_DETERMINISTIC_STRIP)
			expect(b100Frozen?.['excluded']).toBe(false)
			expect(nativeFrozen?.['native']).toBe(true)
			expect(nativeFrozen?.['stripped']).toBe(true)
			expect(nativeFrozen?.['edit']).toBe('strip')
			expect(nativeFrozen?.['strips']).toStrictEqual(['inline_cite'])
			expect(b320Frozen?.['edit']).toBe('trim')
			expect(synthSingle?.['licence']).toBe('Apache-2.0')
			expect(synthSingle?.['evidence']).toBe('policy-synth-licence')
			expect(synthSingle?.['synth_kind']).toBe('single_doc')
			expect(synthAbsentOk?.['synth_kind']).toBe('partial_absence')
			expect(synthAbsentBad).toBeUndefined()

			// Missing teacher fails closed.
			writeFileSync(
				join(shardsBadTeacher, 'pass1-neg-00000.jsonl'),
				`${JSON.stringify({ ...meta, row_id: 'neg-1', local_verdict: 'DROP' })}\n`,
				'utf8',
			)
			const badTeacherRes = await freezer.execute({
				shards: shardsBadTeacher,
				output: outBadTeacher,
				candidates: candsPath,
				controls: ctrlsPath,
				grams: gramsPath,
				stress: stressPath,
				tokenizer: tokenizerPath,
			})
			expect(badTeacherRes.clean).toBe(false)
			expect(badTeacherRes.errors.some((entry) => entry.startsWith('absent_teacher:'))).toBe(true)

			// Teacher outside policy.teachers fails closed with zero FOUNDRY_APPROVED_TEACHERS fallback.
			writeFileSync(
				join(shardsBadModel, 'pass1-neg-00000.jsonl'),
				`${JSON.stringify({ ...meta, model_id: 'google/gemma-4-31b-it', row_id: 'neg-1', local_verdict: 'DROP', teacher: negTeacher })}\n`,
				'utf8',
			)
			const badModelRes = await freezer.execute({
				shards: shardsBadModel,
				output: outBadModel,
				candidates: candsPath,
				controls: ctrlsPath,
				grams: gramsPath,
				stress: stressPath,
				tokenizer: tokenizerPath,
			})
			expect(badModelRes.clean).toBe(false)
			expect(
				badModelRes.errors.some((entry) =>
					entry.startsWith('unauthorized_teacher:google/gemma-4-31b-it'),
				),
			).toBe(true)

			// Refusal fixtures for absent/invalid ProseCandidateWire fields throw FoundryError('ARGUMENT').
			const badCandidates: ReadonlyArray<Record<string, unknown>> = [
				{ ...buildProseCandidateRow(BASE_TEXT, {}), hasNativeH2: undefined },
				{ ...buildProseCandidateRow(BASE_TEXT, {}), strips: 'cc_footer' },
				{ ...buildProseCandidateRow(BASE_TEXT, {}), strips: ['not_a_strip_code'] },
				{ ...buildProseCandidateRow(BASE_TEXT, {}), context: 42 },
			]
			for (const badRow of badCandidates) {
				expect(isProseCandidateWire(badRow)).toBe(false)
				const badCandsPath = join(scratch.path, 'bad-cands.jsonl')
				writeFileSync(badCandsPath, `${JSON.stringify(badRow)}\n`, 'utf8')
				const caught = await freezer
					.execute({
						shards: shardsDir,
						output: join(scratch.path, 'out-bad-cand'),
						candidates: badCandsPath,
						controls: ctrlsPath,
						grams: gramsPath,
						stress: stressPath,
						tokenizer: tokenizerPath,
					})
					.catch((error: unknown) => error)
				expect(isFoundryError(caught)).toBe(true)
				expect(caught).toMatchObject({ code: 'ARGUMENT' })
			}
		} finally {
			scratch.destroy()
		}
	})
})
