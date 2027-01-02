import type { CorpusFreezePolicy } from '@src/server'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createScratch } from '@orkestrel/test/server'
import { describe, expect, it } from 'vitest'
import { FoundryError, PROSE_MODIFICATION_DETERMINISTIC_STRIP, isFoundryError } from '@src/core'
import {
	CorpusFreezer,
	PROSE_FREEZE_MANIFEST_SCHEMA,
	createCorpusFreezer,
	readShardPrefix,
	isProseCandidateWire,
} from '@src/server'
import {
	buildProseCandidateRow,
	buildStressDatabase,
	buildSyntheticTokenizerGGUF,
	executeRawSQLite,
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
				buildProseCandidateRow(`May 12, 2026 — ${BASE_TEXT}`, {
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
						parent_sha256s: ['6'.repeat(64)],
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
						parent_sha256s: ['8'.repeat(64)],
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
						parent_sha256s: ['6'.repeat(64), '8'.repeat(64)],
						synth_kind: 'partial_absence',
						absent_detail: 'Calgary 88 km snowfall',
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

	it('deduplicates consolidated vs chunk shards, checks parity, and sorts chunk-only shards numerically', () => {
		const scratch = createScratch({ prefix: 'foundry-shard-prefix-' })
		try {
			const dirParity = join(scratch.path, 'parity')
			const dirMismatch = join(scratch.path, 'mismatch')
			const dirNumeric = join(scratch.path, 'numeric')
			mkdirSync(dirParity, { recursive: true })
			mkdirSync(dirMismatch, { recursive: true })
			mkdirSync(dirNumeric, { recursive: true })

			writeFileSync(
				join(dirParity, 'pass1-b.jsonl'),
				`${JSON.stringify({ row_id: 'r1' })}\n${JSON.stringify({ row_id: 'r2' })}\n`,
				'utf8',
			)
			writeFileSync(
				join(dirParity, 'pass1-b-chunk-0.jsonl'),
				`${JSON.stringify({ row_id: 'r1' })}\n`,
				'utf8',
			)
			writeFileSync(
				join(dirParity, 'pass1-b-chunk-1.jsonl'),
				`${JSON.stringify({ row_id: 'r2' })}\n`,
				'utf8',
			)
			expect(readShardPrefix(dirParity, 'pass1-b')).toHaveLength(2)
			expect(readShardPrefix(dirParity, 'pass1-')).toHaveLength(2)

			writeFileSync(
				join(dirMismatch, 'pass1-b.jsonl'),
				`${JSON.stringify({ row_id: 'r1' })}\n`,
				'utf8',
			)
			writeFileSync(
				join(dirMismatch, 'pass1-b-chunk-0.jsonl'),
				`${JSON.stringify({ row_id: 'r1' })}\n${JSON.stringify({ row_id: 'r2' })}\n`,
				'utf8',
			)
			expect(() => readShardPrefix(dirMismatch, 'pass1-b')).toThrow(FoundryError)
			expect(() => readShardPrefix(dirMismatch, 'pass1-b')).toThrow(/Shard row count mismatch/u)
			expect(() => readShardPrefix(dirMismatch, 'pass1-b')).toThrow(
				expect.objectContaining({ code: 'ARGUMENT' }),
			)

			writeFileSync(
				join(dirNumeric, 'pass1-c-chunk-10.jsonl'),
				`${JSON.stringify({ row_id: 'ten' })}\n`,
				'utf8',
			)
			writeFileSync(
				join(dirNumeric, 'pass1-c-chunk-2.jsonl'),
				`${JSON.stringify({ row_id: 'two' })}\n`,
				'utf8',
			)
			expect(readShardPrefix(dirNumeric, 'pass1-c').map((row) => row['row_id'])).toStrictEqual([
				'two',
				'ten',
			])
		} finally {
			scratch.destroy()
		}
	})

	it('enforces R2.1-R2.6 synth guards, heading fallthrough, invalid_json scoping, absent_detail checks, prompt hygiene, and noop repairs', async () => {
		const scratch = createScratch({ prefix: 'foundry-freezer-r2-' })
		try {
			const tokenizerPath = join(scratch.path, 'tok.gguf')
			const stressPath = join(scratch.path, 'stress.sqlite')
			const gramsPath = join(scratch.path, 'grams.json')
			const candsPath = join(scratch.path, 'cands.jsonl')
			const ctrlsPath = join(scratch.path, 'ctrls.jsonl')
			buildSyntheticTokenizerGGUF(tokenizerPath)
			buildStressDatabase(stressPath)
			executeRawSQLite(
				stressPath,
				`INSERT INTO records (content_sha256, parent_sha256) VALUES ('${'0'.repeat(64)}', '${'e'.repeat(64)}');`,
			)
			writeFileSync(
				gramsPath,
				JSON.stringify({ sixGrams: ['due to the limited number of'] }),
				'utf8',
			)

			const candRows = [
				buildProseCandidateRow(BASE_TEXT, {
					row_id: 'p-ok',
					band: 'b_100_240',
					record_id: 'r-ok',
					content_sha256: '1'.repeat(64),
					parent_sha256: '2'.repeat(64),
				}),
				buildProseCandidateRow(BASE_TEXT, {
					row_id: 'p-head-fail',
					band: 'b_320_520',
					record_id: 'r-hf',
					content_sha256: '3'.repeat(64),
					parent_sha256: '4'.repeat(64),
					tokens: 390,
				}),
				buildProseCandidateRow(BASE_TEXT, {
					row_id: 'p-head-empty',
					band: 'b_320_520',
					record_id: 'r-he',
					content_sha256: '5'.repeat(64),
					parent_sha256: '6'.repeat(64),
					tokens: 390,
				}),
				buildProseCandidateRow(`## Native\n\n${BASE_TEXT}`, {
					row_id: 'p-native-bad-prompt',
					band: 'b_320_520',
					record_id: 'r-nbp',
					content_sha256: '7'.repeat(64),
					parent_sha256: '8'.repeat(64),
					hasNativeH2: true,
					tokens: 390,
				}),
				buildProseCandidateRow(BASE_TEXT, {
					row_id: 'p-empty-prompt',
					band: 'b_100_240',
					record_id: 'r-ep',
					content_sha256: '9'.repeat(64),
					parent_sha256: 'a'.repeat(64),
				}),
				buildProseCandidateRow(BASE_TEXT, {
					row_id: 'p-edit-prompt',
					band: 'b_100_240',
					record_id: 'r-edp',
					content_sha256: 'b'.repeat(64),
					parent_sha256: 'c'.repeat(64),
				}),
				buildProseCandidateRow(BASE_TEXT, {
					row_id: 'p-noop-rep',
					band: 'b_100_240',
					record_id: 'r-nr',
					content_sha256: 'd'.repeat(64),
					parent_sha256: 'f'.repeat(64),
				}),
				buildProseCandidateRow(LONG_SYNTH_TEXT, {
					row_id: 'ctx-ok',
					band: 'b_2000_7500',
					record_id: 'r-ctx-ok',
					content_sha256: '1'.repeat(63) + 'a',
					parent_sha256: '2'.repeat(63) + 'a',
					tokens: 2500,
				}),
				buildProseCandidateRow(LONG_SYNTH_TEXT, {
					row_id: 'ctx-stress',
					band: 'b_2000_7500',
					record_id: 'r-ctx-s',
					content_sha256: '1'.repeat(63) + 'b',
					parent_sha256: 'e'.repeat(64),
					tokens: 2500,
				}),
				buildProseCandidateRow(BASE_TEXT, {
					row_id: 'p-invalid-json',
					band: 'b_600_1500',
					record_id: 'r-ij',
					content_sha256: '1'.repeat(63) + 'c',
					parent_sha256: '2'.repeat(63) + 'c',
					tokens: 700,
				}),
			]
			writeFileSync(candsPath, `${candRows.map((row) => JSON.stringify(row)).join('\n')}\n`, 'utf8')
			writeFileSync(
				ctrlsPath,
				`${[
					{ row_id: 'neg-1', controlType: 'planted_negative' },
					{ row_id: 'dup-1', controlType: 'duplicate_pair', pairOfRowId: 'p-ok' },
				]
					.map((row) => JSON.stringify(row))
					.join('\n')}\n`,
				'utf8',
			)

			const meta = {
				model_id: TEACHER_MODEL,
				revision: TEACHER_REV,
				status: 'graded',
				json_attempted: true,
				json_ok: true,
				void_think: false,
			}
			const cleanKeep = {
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
			const cleanDrop = {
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
			const basePolicy: CorpusFreezePolicy = {
				rubric: 'unit-r2',
				verdict: VERDICT_PROFILE,
				context: CONTEXT_PROFILE,
				bands: [
					{
						source: 'b_100_240',
						plain: 'b_100_240',
						quota: 10,
						edits: ['verbatim', 'strip', 'trim'],
					},
					{
						source: 'b_320_520',
						plain: 'b_320_520_plain',
						headed: { label: 'b_320_520_headed', quota: 10 },
						quota: 10,
						edits: ['verbatim', 'heading'],
					},
					{
						source: 'b_600_1500',
						plain: 'b_600_1500',
						quota: 10,
						edits: ['verbatim'],
					},
					{
						source: 'b_2000_7500',
						plain: 'b_2000_7500',
						quota: 10,
						edits: ['verbatim', 'synthesized'],
						synthesis: true,
					},
				],
				prefixes: {
					negatives: 'pass1-neg',
					duplicates: 'pass1-dup',
					graded: ['pass1-b_100_240', 'pass1-b_320_520', 'pass1-b_600_1500', 'pass1-ctx'],
					headings: 'pass2-head',
					repairs: 'pass2-rep',
					synthesis: 'pass3-synth',
				},
				parse: { floor: 0.8 },
				negative: { floor: 0.95 },
				duplicate: { floor: 1, agreement: 0.85, severe: 0.02 },
				teachers: [TEACHER_MODEL],
				licence: { identifier: 'Apache-2.0', evidence: 'policy-synth-licence' },
				verify: true,
				shortfall: true,
				synthesis: { ceiling: 10 },
				human: { ceiling: 0 },
			}
			const freezer = createCorpusFreezer({ policy: basePolicy })

			const shardsOk = join(scratch.path, 'shards-ok')
			mkdirSync(shardsOk, { recursive: true })
			writeFileSync(
				join(shardsOk, 'pass1-neg.jsonl'),
				`${JSON.stringify({ ...meta, row_id: 'neg-1', local_verdict: 'DROP', teacher: cleanDrop })}\n`,
				'utf8',
			)
			writeFileSync(
				join(shardsOk, 'pass1-dup.jsonl'),
				`${JSON.stringify({ ...meta, row_id: 'dup-1', pair_of_row_id: 'p-ok', local_verdict: 'KEEP_AS_IS', teacher: cleanKeep })}\n`,
				'utf8',
			)
			writeFileSync(
				join(shardsOk, 'pass1-b_100_240.jsonl'),
				`${[
					{ ...meta, row_id: 'p-ok', local_verdict: 'KEEP_AS_IS', teacher: cleanKeep },
					{
						...meta,
						row_id: 'p-empty-prompt',
						local_verdict: 'KEEP_AS_IS',
						teacher: { ...cleanKeep, draft_prompt: '' },
					},
					{
						...meta,
						row_id: 'p-edit-prompt',
						local_verdict: 'KEEP_AS_IS',
						teacher: {
							...cleanKeep,
							draft_prompt:
								'Remove the leading band and source identifiers before returning this prose.',
						},
					},
					{
						...meta,
						row_id: 'p-noop-rep',
						local_verdict: 'REPAIR_LIGHT',
						teacher: {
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
						},
					},
				]
					.map((row) => JSON.stringify(row))
					.join('\n')}\n`,
				'utf8',
			)
			writeFileSync(
				join(shardsOk, 'pass1-b_320_520.jsonl'),
				`${[
					{ ...meta, row_id: 'p-head-fail', local_verdict: 'KEEP_AS_IS', teacher: cleanKeep },
					{ ...meta, row_id: 'p-head-empty', local_verdict: 'KEEP_AS_IS', teacher: cleanKeep },
					{
						...meta,
						row_id: 'p-native-bad-prompt',
						local_verdict: 'KEEP_AS_IS',
						teacher: {
							...cleanKeep,
							draft_prompt: 'Rewrite the header carefully so this paragraph reads cleanly.',
						},
					},
				]
					.map((row) => JSON.stringify(row))
					.join('\n')}\n`,
				'utf8',
			)
			writeFileSync(
				join(shardsOk, 'pass1-b_600_1500.jsonl'),
				`${JSON.stringify({
					...meta,
					row_id: 'p-invalid-json',
					local_verdict: 'DROP',
					teacher: null,
					json_ok: false,
				})}\n`,
				'utf8',
			)
			writeFileSync(
				join(shardsOk, 'pass1-ctx.jsonl'),
				`${[
					{
						...meta,
						row_id: 'ctx-ok',
						local_verdict: 'CONTEXT_OK',
						teacher: {
							context_verdict: 'CONTEXT_OK',
							scores: { coherent: 3, complete: 2, answerable: 2, english_clean: 2 },
							question: 'Explain marsh protection.',
							absent_detail: 'Calgary 88 km snowfall',
						},
					},
					{
						...meta,
						row_id: 'ctx-stress',
						local_verdict: 'CONTEXT_OK',
						teacher: {
							context_verdict: 'CONTEXT_OK',
							scores: { coherent: 3, complete: 2, answerable: 2, english_clean: 2 },
							question: 'Explain marsh protection.',
							absent_detail: '',
						},
					},
				]
					.map((row) => JSON.stringify(row))
					.join('\n')}\n`,
				'utf8',
			)
			writeFileSync(
				join(shardsOk, 'pass2-head.jsonl'),
				`${[
					{
						...meta,
						status: 'headed',
						json_attempted: false,
						json_ok: false,
						row_id: 'p-head-fail',
						spliced_text: 'BAD HEADING ONLY',
					},
					{
						...meta,
						status: 'headed',
						json_attempted: false,
						json_ok: false,
						row_id: 'p-head-empty',
						spliced_text: '',
					},
				]
					.map((row) => JSON.stringify(row))
					.join('\n')}\n`,
				'utf8',
			)
			writeFileSync(
				join(shardsOk, 'pass2-rep.jsonl'),
				`${JSON.stringify({
					...meta,
					status: 'repaired',
					json_attempted: false,
					json_ok: false,
					row_id: 'p-noop-rep',
					repaired_text: BASE_TEXT,
				})}\n`,
				'utf8',
			)
			writeFileSync(
				join(shardsOk, 'pass3-synth.jsonl'),
				`${[
					{
						...meta,
						status: 'synthesized',
						json_attempted: false,
						json_ok: false,
						row_id: 's-ok',
						source_row_ids: ['ctx-ok'],
						parent_sha256s: ['2'.repeat(63) + 'a'],
						synth_kind: 'single_doc',
						question: 'Summarize marsh protection.',
						synth_text: LONG_SYNTH_TEXT,
						context: LONG_SYNTH_TEXT,
					},
					{
						...meta,
						status: 'synthesized',
						json_attempted: false,
						json_ok: false,
						row_id: 's-6g',
						source_row_ids: ['ctx-ok'],
						parent_sha256s: ['2'.repeat(63) + 'a'],
						synth_kind: 'single_doc',
						question: 'Summarize marsh protection.',
						synth_text: `${LONG_SYNTH_TEXT} Work slowed due to the limited number of boats.`,
						context: `${LONG_SYNTH_TEXT} Work slowed due to the limited number of boats.`,
					},
					{
						...meta,
						status: 'synthesized',
						json_attempted: false,
						json_ok: false,
						row_id: 's-empty-parents',
						source_row_ids: ['ctx-ok'],
						parent_sha256s: [],
						synth_kind: 'single_doc',
						question: 'Summarize marsh protection.',
						synth_text: LONG_SYNTH_TEXT,
						context: LONG_SYNTH_TEXT,
					},
					{
						...meta,
						status: 'synthesized',
						json_attempted: false,
						json_ok: false,
						row_id: 's-stress-field',
						source_row_ids: ['ctx-ok'],
						parent_sha256s: ['e'.repeat(64)],
						synth_kind: 'single_doc',
						question: 'Summarize marsh protection.',
						synth_text: LONG_SYNTH_TEXT,
						context: LONG_SYNTH_TEXT,
					},
					{
						...meta,
						status: 'synthesized',
						json_attempted: false,
						json_ok: false,
						row_id: 's-stress-source',
						source_row_ids: ['ctx-stress'],
						parent_sha256s: ['2'.repeat(63) + 'a'],
						synth_kind: 'single_doc',
						question: 'Summarize marsh protection.',
						synth_text: LONG_SYNTH_TEXT,
						context: LONG_SYNTH_TEXT,
					},
				]
					.map((row) => JSON.stringify(row))
					.join('\n')}\n`,
				'utf8',
			)

			const okRes = await freezer.execute({
				shards: shardsOk,
				output: join(scratch.path, 'out-ok'),
				candidates: candsPath,
				controls: ctrlsPath,
				grams: gramsPath,
				stress: stressPath,
				tokenizer: tokenizerPath,
			})
			expect(okRes.clean).toBe(true)
			const okIds = readFileSync(okRes.dataset, 'utf8')
				.trim()
				.split('\n')
				.map((line) => JSON.parse(line)['row_id'])
			expect(okIds).toContain('p-ok')
			expect(okIds).toContain('p-head-fail')
			expect(okIds).toContain('p-head-empty')
			expect(okIds).not.toContain('p-native-bad-prompt')
			expect(okIds).not.toContain('p-empty-prompt')
			expect(okIds).not.toContain('p-edit-prompt')
			expect(okIds).not.toContain('p-noop-rep')
			expect(okIds).toContain('s-ok')
			expect(okIds).not.toContain('s-6g')
			expect(okIds).not.toContain('s-empty-parents')
			expect(okIds).not.toContain('s-stress-field')
			expect(okIds).not.toContain('s-stress-source')

			// Negative controls: duplicate_row, spliced_text think leak, non-DROP invalid_json, unparseable_duplicate, absent_detail_mismatch
			const shardsBad = join(scratch.path, 'shards-bad')
			mkdirSync(shardsBad, { recursive: true })
			writeFileSync(
				join(shardsBad, 'pass1-neg.jsonl'),
				`${JSON.stringify({ ...meta, row_id: 'neg-1', local_verdict: 'DROP', teacher: cleanDrop })}\n`,
				'utf8',
			)
			writeFileSync(
				join(shardsBad, 'pass1-dup.jsonl'),
				`${JSON.stringify({ ...meta, row_id: 'dup-1', pair_of_row_id: 'p-ok', local_verdict: 'DROP', teacher: null, json_ok: false })}\n`,
				'utf8',
			)
			writeFileSync(
				join(shardsBad, 'pass1-b_100_240.jsonl'),
				`${[
					{ ...meta, row_id: 'p-ok', local_verdict: 'KEEP_AS_IS', teacher: cleanKeep },
					{ ...meta, row_id: 'p-ok', local_verdict: 'KEEP_AS_IS', teacher: cleanKeep },
				]
					.map((row) => JSON.stringify(row))
					.join('\n')}\n`,
				'utf8',
			)
			writeFileSync(
				join(shardsBad, 'pass1-b_600_1500.jsonl'),
				`${JSON.stringify({
					...meta,
					row_id: 'p-invalid-json',
					local_verdict: 'KEEP_AS_IS',
					teacher: null,
					json_ok: false,
				})}\n`,
				'utf8',
			)
			writeFileSync(
				join(shardsBad, 'pass1-ctx.jsonl'),
				`${JSON.stringify({
					...meta,
					row_id: 'ctx-ok',
					local_verdict: 'CONTEXT_OK',
					teacher: {
						context_verdict: 'CONTEXT_OK',
						scores: { coherent: 3, complete: 2, answerable: 2, english_clean: 2 },
						question: 'Explain marsh protection.',
						absent_detail: 'Calgary 88 km snowfall',
					},
				})}\n`,
				'utf8',
			)
			writeFileSync(
				join(shardsBad, 'pass2-head.jsonl'),
				`${JSON.stringify({
					...meta,
					status: 'headed',
					json_attempted: false,
					json_ok: false,
					row_id: 'p-head-fail',
					spliced_text: '<think>leak</think>\n\n## Title\n\nBody',
				})}\n`,
				'utf8',
			)
			writeFileSync(
				join(shardsBad, 'pass3-synth.jsonl'),
				`${JSON.stringify({
					...meta,
					status: 'synthesized',
					json_attempted: false,
					json_ok: false,
					row_id: 's-mismatch',
					source_row_ids: ['ctx-ok'],
					parent_sha256s: ['2'.repeat(63) + 'a'],
					synth_kind: 'partial_absence',
					absent_detail: 'Different unrecorded detail',
					question: 'What winter weather is noted?',
					synth_text: ABSENCE_SYNTH_TEXT,
					context: LONG_SYNTH_TEXT,
				})}\n`,
				'utf8',
			)

			const badRes = await freezer.execute({
				shards: shardsBad,
				output: join(scratch.path, 'out-bad'),
				candidates: candsPath,
				controls: ctrlsPath,
				grams: gramsPath,
				stress: stressPath,
				tokenizer: tokenizerPath,
			})
			expect(badRes.clean).toBe(false)
			expect(badRes.errors).toContain('duplicate_row:p-ok')
			expect(badRes.errors).toContain('think_leak:p-head-fail')
			expect(badRes.errors).toContain('unparseable_teacher_non_drop:p-invalid-json')
			expect(badRes.errors).toContain('absent_teacher:dup-1')
			expect(badRes.errors).toContain('unparseable_duplicate:dup-1')
			expect(badRes.errors).toContain('absent_detail_mismatch:s-mismatch')
		} finally {
			scratch.destroy()
		}
	})
})
