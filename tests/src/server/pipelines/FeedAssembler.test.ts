import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createScratch } from '@orkestrel/test/server'
import { describe, expect, it } from 'vitest'
import { isFoundryError } from '@src/core'
import {
	FeedAssembler,
	PROSE_FEED_MANIFEST_SCHEMA,
	createFeedAssembler,
	hasGroundedNumbers,
	matchesPlainText,
	readProseEditClass,
} from '@src/server'

describe('FeedAssembler', () => {
	it('counts space-thousands as one token, excludes flagged rows, rejects mixed from headed pool, and emits v2.1 manifest', async () => {
		const scratch = createScratch({ prefix: 'foundry-feed-' })
		try {
			const outDir = join(scratch.path, 'feed-out')
			mkdirSync(outDir, { recursive: true })
			const prosePath = join(scratch.path, 'feed-prose.jsonl')
			const basePath = join(scratch.path, 'feed-base.jsonl')

			// RED -> GREEN: 10\u00a0967 + 42 counts as 2 numeric tokens (not 3), routing into direct under ceiling 2.
			const proseRows = [
				{
					row_id: 'p-direct',
					band: 'b_100_240',
					source_key: 'pmcoa',
					publisher: 'ncbi-pmcoa',
					edit: 'verbatim',
					excluded: false,
					native: false,
					text: 'Field teams inspected 10\u00a0967 plots over 42 days.',
					context: '',
					prompt: 'Report plot counts.',
				},
				{
					row_id: 'p-excluded',
					band: 'b_100_240',
					source_key: 'pmcoa',
					publisher: 'ncbi-pmcoa',
					edit: 'verbatim',
					excluded: true,
					native: false,
					text: 'Excluded row should never be selected.',
					context: '',
					prompt: 'Skip.',
				},
				{
					row_id: 'p-cont',
					band: 'b_100_240',
					source_key: 'pmcoa',
					publisher: 'ncbi-pmcoa',
					edit: 'verbatim',
					excluded: false,
					native: false,
					text: 'A study measured 10 meters, 20 meters, and 30 meters of shoreline retreat.',
					context: '',
					prompt: 'Report measurements.',
				},
				{
					row_id: 'p-grounded',
					band: 'b_100_240',
					source_key: 'pmcoa',
					publisher: 'ncbi-pmcoa',
					edit: 'verbatim',
					excluded: false,
					native: false,
					text: 'A study measured 15 meters, 25 meters, and 35 meters of shoreline retreat.',
					context:
						'Coastal monitoring tracked 15 meters, 25 meters, and 35 meters of shoreline retreat across three seasonal surveys conducted along the southern delta barrier.',
					prompt: 'Summarize measurements.',
				},
				{
					row_id: 'p-mixed',
					band: 'b_320_520_headed',
					source_key: 'doab',
					publisher: 'doab',
					edit: 'mixed',
					excluded: false,
					native: false,
					text: '## Heading One\n\nMixed edit must never enter headed pool.',
					context: '',
					prompt: 'Prompt.',
				},
			]
			writeFileSync(
				prosePath,
				`${proseRows.map((row) => JSON.stringify(row)).join('\n')}\n`,
				'utf8',
			)
			writeFileSync(basePath, '', 'utf8')

			const assembler = createFeedAssembler({
				policy: {
					total: 3,
					framed: 3,
					raw: 0,
					abstain: 0,
					slots: [
						{
							pool: 'P8_prime_plain_exp',
							prefix: 'p8p',
							family: 0,
							level: 1,
							eos: 1,
							framed: true,
							quota: 3,
							bands: ['b_100_240'],
							edits: ['verbatim', 'strip'],
							plain: true,
							context: { floor: 100 },
							numbers: { ceiling: 2 },
							submix: { direct: 1, grounded: 1, continuation: 1 },
							relax: true,
						},
						{
							pool: 'P9_prime_sect_exp',
							prefix: 'p9p',
							family: 0,
							level: 1,
							eos: 1,
							framed: true,
							quota: 0,
							bands: ['b_320_520_headed'],
							edits: ['verbatim', 'strip', 'heading'],
							plain: false,
							headed: { ceiling: 1 },
						},
					],
				},
			})
			expect(assembler).toBeInstanceOf(FeedAssembler)
			const res = await assembler.execute({ prose: prosePath, base: basePath, output: outDir })
			expect(res.clean).toBe(true)
			expect(res.submix['P8_prime_plain_exp']).toStrictEqual({
				direct: 1,
				grounded: 1,
				continuation: 1,
			})
			expect(res.pools['P9_prime_sect_exp']).toBe(0)
			expect(readFileSync(res.manifest, 'utf8')).toContain(PROSE_FEED_MANIFEST_SCHEMA)
			expect(readFileSync(res.dataset, 'utf8')).not.toContain('Excluded row')

			expect(matchesPlainText('Clean plain sentence.')).toBe(true)
			expect(matchesPlainText('## Heading\n\nBody')).toBe(false)
			expect(
				hasGroundedNumbers(
					'10967 samples reported.',
					'Monitoring recorded 10\u00a0967 samples during the full coastal survey conducted across every station.',
					50,
				),
			).toBe(true)
			expect(readProseEditClass({ edit: 'heading' })).toBe('heading')

			// Unknown edit throws FoundryError('ARGUMENT') rather than falling back to verbatim.
			const badProsePath = join(scratch.path, 'bad-edit.jsonl')
			writeFileSync(
				badProsePath,
				`${JSON.stringify({ row_id: 'bad-1', band: 'b_100_240', edit: 'unknown_edit', text: 'Body.' })}\n`,
				'utf8',
			)
			const caught = await assembler
				.execute({ prose: badProsePath, base: basePath, output: outDir })
				.catch((error: unknown) => error)
			expect(isFoundryError(caught)).toBe(true)
			expect(caught).toMatchObject({ code: 'ARGUMENT' })
		} finally {
			scratch.destroy()
		}
	})
})
