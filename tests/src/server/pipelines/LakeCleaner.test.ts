import type { LakeSignalMode } from '@src/core'
import type { LakeCleanPrior, LakeRawInput } from '@src/server'
import { createScratch } from '@orkestrel/test/server'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { FoundryError, isFoundryOrigin, isLakeSourceFormat, isLakeStructure } from '@src/core'
import {
	buildFoundryIntake,
	buildLakeCleanPrior,
	createLakeCleaner,
	createSealGuard,
	LakeCleaner,
} from '@src/server'
import hygieneCorpus from '../../../fixtures/hygiene.json' with { type: 'json' }
import signalsCorpus from '../../../fixtures/signals.json' with { type: 'json' }
import { buildLakeCleanPriorFixture, buildRawLakeInputFixture } from '../../../setupServer.js'

const disposers: Array<() => void> = []
const REUSE_TEXT =
	'Orchard revenue reached 42 million dollars while harbor tonnage held at 18 percent.'
const REUSE_PRIOR = buildLakeCleanPriorFixture(REUSE_TEXT)
const REUSE_KEY: LakeCleanPrior = {
	content: REUSE_PRIOR.content,
	format: REUSE_PRIOR.format,
	origin: REUSE_PRIOR.origin,
	structure: REUSE_PRIOR.structure,
}
const REUSE_INPUT: LakeRawInput = {
	...buildRawLakeInputFixture({ payload: REUSE_TEXT, format: 'text' }),
	structure: 'prose',
}
const SEALED_TEXT = 'Confidential proprietary evaluation sentence spanning more than eight tokens.'

describe('LakeCleaner single-record worker cleaner', () => {
	afterEach(() => {
		while (disposers.length > 0) {
			disposers.pop()?.()
		}
	})

	it('validates constructor options, cleans permitted records, and quarantines sealed or unlicensed inputs', async () => {
		const tmp = createScratch({ prefix: 'foundry-cleaner-' })
		disposers.push(() => tmp.destroy())

		const sealedFile = join(tmp.path, 'sealed.txt')
		writeFileSync(
			sealedFile,
			'Confidential proprietary evaluation sentence spanning more than eight tokens.',
			'utf8',
		)
		const seal = createSealGuard({ database: join(tmp.path, 'seal.sqlite'), windows: [8] })
		disposers.push(() => seal.close())
		const snap = seal.build({ sealed: [sealedFile], ledgers: [] })

		expect(() =>
			Reflect.construct(LakeCleaner, [{ seal, digest: 'bad', now: '2026-12-17T00:00:00.000Z' }]),
		).toThrow(FoundryError)

		const defaultCleaner = createLakeCleaner({
			seal,
			digest: snap.digest,
			now: '2026-12-17T00:00:00.000Z',
		})
		expect(defaultCleaner).toBeInstanceOf(LakeCleaner)

		const customIntake = buildFoundryIntake()
		disposers.push(() => customIntake.destroy())
		const customCleaner = new LakeCleaner({
			seal,
			digest: snap.digest,
			now: '2026-12-17T00:00:00.000Z',
			intake: customIntake,
		})

		const cleanRes = await customCleaner.clean(
			buildRawLakeInputFixture({
				key: 'cleaner-ok',
				payload: 'Operating income for contact alice@example.org rose cleanly by ten percent.',
			}),
		)
		expect(cleanRes.seal).toBe(0)
		expect(cleanRes.pii).toBe(1)
		expect(cleanRes.quarantines).toHaveLength(0)
		expect(cleanRes.chunks).toHaveLength(1)
		expect(cleanRes.chunks[0]?.signature).toBeInstanceOf(Uint32Array)
		expect(cleanRes.chunks[0]?.row.text).toContain('[EMAIL]')

		const sealedRes = await defaultCleaner.clean(
			buildRawLakeInputFixture({
				key: 'cleaner-sealed',
				payload: 'Confidential proprietary evaluation sentence spanning more than eight tokens.',
			}),
		)
		expect(sealedRes.chunks).toHaveLength(0)
		expect(sealedRes.seal).toBe(1)
		expect(sealedRes.quarantines[0]?.stage).toBe('seal')
	})

	// Every marked value differs from the value the evaluators compute for `REUSE_TEXT`.
	it.each<{
		readonly label: string
		readonly options: { readonly reuse?: boolean; readonly signals?: LakeSignalMode }
		readonly input: LakeRawInput
		readonly hygiene: 'carried' | 'computed'
		readonly signals: 'carried' | 'computed'
	}>([
		{
			label: 'every key member matches',
			options: { reuse: true },
			input: { ...REUSE_INPUT, prior: REUSE_PRIOR },
			hygiene: 'carried',
			signals: 'carried',
		},
		{
			label: 'the content digest differs',
			options: { reuse: true },
			input: { ...REUSE_INPUT, prior: { ...REUSE_PRIOR, content: 'a'.repeat(64) } },
			hygiene: 'computed',
			signals: 'computed',
		},
		{
			label: 'this pass changes the text',
			options: { reuse: true },
			input: { ...REUSE_INPUT, payload: `${REUSE_TEXT}\r\n\r\n`, prior: REUSE_PRIOR },
			hygiene: 'computed',
			signals: 'computed',
		},
		{
			label: 'the payload arrives as bytes',
			options: { reuse: true },
			input: { ...REUSE_INPUT, payload: Buffer.from(REUSE_TEXT, 'utf8'), prior: REUSE_PRIOR },
			hygiene: 'computed',
			signals: 'computed',
		},
		{
			label: 'the format differs',
			options: { reuse: true },
			input: { ...REUSE_INPUT, prior: { ...REUSE_PRIOR, format: 'markdown' } },
			hygiene: 'computed',
			signals: 'computed',
		},
		{
			label: 'the origin differs',
			options: { reuse: true },
			input: { ...REUSE_INPUT, prior: { ...REUSE_PRIOR, origin: 'model' } },
			hygiene: 'carried',
			signals: 'computed',
		},
		{
			label: 'the structure hint differs',
			options: { reuse: true },
			input: { ...REUSE_INPUT, prior: { ...REUSE_PRIOR, structure: 'dialogue' } },
			hygiene: 'carried',
			signals: 'computed',
		},
		{
			label: 'the input holds no structure hint',
			options: { reuse: true },
			input: {
				...buildRawLakeInputFixture({ payload: REUSE_TEXT, format: 'text' }),
				prior: REUSE_PRIOR,
			},
			hygiene: 'carried',
			signals: 'computed',
		},
		{
			label: 'the cleaner runs in fast mode',
			options: { reuse: true, signals: 'fast' },
			input: { ...REUSE_INPUT, prior: REUSE_PRIOR },
			hygiene: 'carried',
			signals: 'computed',
		},
		{
			label: 'the prior offers no hygiene',
			options: { reuse: true },
			input: { ...REUSE_INPUT, prior: { ...REUSE_KEY, signals: REUSE_PRIOR.signals } },
			hygiene: 'computed',
			signals: 'carried',
		},
		{
			label: 'the prior offers no signals',
			options: { reuse: true },
			input: { ...REUSE_INPUT, prior: { ...REUSE_KEY, hygiene: REUSE_PRIOR.hygiene } },
			hygiene: 'carried',
			signals: 'computed',
		},
		{
			label: 'the input holds no prior',
			options: { reuse: true },
			input: REUSE_INPUT,
			hygiene: 'computed',
			signals: 'computed',
		},
		{
			label: 'reuse is absent',
			options: {},
			input: { ...REUSE_INPUT, prior: REUSE_PRIOR },
			hygiene: 'computed',
			signals: 'computed',
		},
		{
			label: 'reuse is false',
			options: { reuse: false },
			input: { ...REUSE_INPUT, prior: REUSE_PRIOR },
			hygiene: 'computed',
			signals: 'computed',
		},
	])(
		'reads $hygiene hygiene and $signals signals when $label',
		async ({ options, input, hygiene, signals }) => {
			const tmp = createScratch({ prefix: 'foundry-cleaner-reuse-' })
			disposers.push(() => tmp.destroy())
			const sealedFile = join(tmp.path, 'sealed.txt')
			writeFileSync(sealedFile, SEALED_TEXT, 'utf8')
			const seal = createSealGuard({ database: join(tmp.path, 'seal.sqlite'), windows: [8] })
			disposers.push(() => seal.close())
			const { digest } = seal.build({ sealed: [sealedFile], ledgers: [] })
			const settings = { seal, digest, now: '2026-12-17T00:00:00.000Z' }
			const plain = await new LakeCleaner({
				...settings,
				...(options.signals === undefined ? {} : { signals: options.signals }),
			}).clean(input)
			const truth = plain.chunks[0]?.document
			expect(truth?.digests.content).toBe(REUSE_PRIOR.content)
			expect(truth?.hygiene.score).toBe(1)

			const cleaned = await new LakeCleaner({ ...settings, ...options }).clean(input)
			expect(cleaned.chunks).toHaveLength(1)
			const document = cleaned.chunks[0]?.document
			expect(document?.hygiene).toStrictEqual(
				{ carried: REUSE_PRIOR.hygiene, computed: truth?.hygiene }[hygiene],
			)
			expect({
				modality: document?.taxonomy.modality,
				metrics: document?.metrics,
				signals: document?.signals,
				signature: document?.digests.signature,
			}).toStrictEqual(
				{
					carried: REUSE_PRIOR.signals,
					computed: {
						modality: truth?.taxonomy.modality,
						metrics: truth?.metrics,
						signals: truth?.signals,
						signature: truth?.digests.signature,
					},
				}[signals],
			)
			expect(document?.taxonomy.structure).toBe('prose')
			expect(document?.taxonomy.category).toBe(document?.signals.density)
			expect(document?.tokens).toStrictEqual(truth?.tokens)
			expect(cleaned.chunks[0]?.signature).toStrictEqual(plain.chunks[0]?.signature)
		},
	)

	it('throws ARGUMENT for a malformed prior only under a reuse grant', async () => {
		const tmp = createScratch({ prefix: 'foundry-cleaner-malformed-' })
		disposers.push(() => tmp.destroy())
		const sealedFile = join(tmp.path, 'sealed.txt')
		writeFileSync(sealedFile, SEALED_TEXT, 'utf8')
		const seal = createSealGuard({ database: join(tmp.path, 'seal.sqlite'), windows: [8] })
		disposers.push(() => seal.close())
		const { digest } = seal.build({ sealed: [sealedFile], ledgers: [] })
		const settings = { seal, digest, now: '2026-12-17T00:00:00.000Z' }
		const raw: LakeRawInput = {
			...REUSE_INPUT,
			prior: Object({ ...REUSE_PRIOR, hygiene: { status: 'spotless', total: 0, score: 1 } }),
		}
		await expect(new LakeCleaner({ ...settings, reuse: true }).clean(raw)).rejects.toMatchObject({
			code: 'ARGUMENT',
			context: { key: 'prior' },
		})
		const ignored = await new LakeCleaner(settings).clean(raw)
		expect(ignored.chunks[0]?.document.hygiene.score).toBe(1)
		expect(() => Reflect.construct(LakeCleaner, [{ ...settings, reuse: 'yes' }])).toThrow(
			FoundryError,
		)
	})

	it('scans the seal on every chunk a prior matches', async () => {
		const tmp = createScratch({ prefix: 'foundry-cleaner-reuse-seal-' })
		disposers.push(() => tmp.destroy())
		const sealedFile = join(tmp.path, 'sealed.txt')
		writeFileSync(sealedFile, REUSE_TEXT, 'utf8')
		const seal = createSealGuard({ database: join(tmp.path, 'seal.sqlite'), windows: [8] })
		disposers.push(() => seal.close())
		const { digest } = seal.build({ sealed: [sealedFile], ledgers: [] })
		const cleaned = await new LakeCleaner({
			seal,
			digest,
			now: '2026-12-17T00:00:00.000Z',
			reuse: true,
		}).clean({ ...REUSE_INPUT, prior: REUSE_PRIOR })
		expect(cleaned.seal).toBe(1)
		expect(cleaned.chunks).toHaveLength(0)
	})

	it('cleans the readings corpora to the same result with a true prior as without one', async () => {
		const tmp = createScratch({ prefix: 'foundry-cleaner-corpus-' })
		disposers.push(() => tmp.destroy())
		const sealedFile = join(tmp.path, 'sealed.txt')
		writeFileSync(sealedFile, SEALED_TEXT, 'utf8')
		const seal = createSealGuard({ database: join(tmp.path, 'seal.sqlite'), windows: [8] })
		disposers.push(() => seal.close())
		const { digest } = seal.build({ sealed: [sealedFile], ledgers: [] })
		const settings = { seal, digest, now: '2026-12-17T00:00:00.000Z' }
		const plain = new LakeCleaner(settings)
		const reusing = new LakeCleaner({ ...settings, reuse: true })
		// The adapter zone keeps flagged and quarantined rows, so every hygiene status is carried.
		const inputs: readonly LakeRawInput[] = [
			...signalsCorpus.cases.map((entry) => ({
				text: `${entry.head ?? ''}${entry.body.repeat(entry.repeat ?? 1)}${entry.tail ?? ''}`.slice(
					0,
					entry.limit,
				),
				format: entry.format,
				origin: entry.origin,
				structure: entry.structure,
			})),
			...hygieneCorpus.cases.flatMap((entry) =>
				['text', 'code', 'csv'].map((format) => ({
					text: entry.text,
					format,
					origin: undefined,
					structure: undefined,
				})),
			),
		].map((entry, index) => ({
			...buildRawLakeInputFixture({
				key: `corpus-${String(index)}`,
				payload: entry.text,
				canonical: true,
				identifier: 'GPL-3.0-only',
				evidence: 'COPYING',
			}),
			...(isLakeSourceFormat(entry.format) ? { format: entry.format } : {}),
			...(isFoundryOrigin(entry.origin) ? { origin: entry.origin } : {}),
			...(isLakeStructure(entry.structure) ? { structure: entry.structure } : {}),
		}))
		const stored = (await Promise.all(inputs.map((raw) => plain.clean(raw)))).flatMap(
			(result, index) =>
				result.chunks.map(({ row, document }) => ({
					raw: {
						...inputs[index],
						...buildRawLakeInputFixture({
							key: row.key,
							payload: row.text,
							format: row.format,
							canonical: true,
							identifier: 'GPL-3.0-only',
							evidence: 'COPYING',
						}),
						origin: row.origin,
						structure: row.structure,
					},
					prior: buildLakeCleanPrior(
						{
							...document,
							location: { shard: 's', line: 1, offset: 0, length: 1, characters: 1 },
						},
						{ hygiene: true, signals: true },
					),
				})),
		)
		expect(stored.length).toBeGreaterThan(signalsCorpus.cases.length)
		expect(new Set(stored.map(({ prior }) => prior?.hygiene?.status))).toStrictEqual(
			new Set(['clean', 'flagged', 'quarantined']),
		)
		const computed = await Promise.all(stored.map(({ raw }) => plain.clean(raw)))
		const carried = await Promise.all(
			stored.map(({ raw, prior }) =>
				reusing.clean({ ...raw, ...(prior === undefined ? {} : { prior }) }),
			),
		)
		expect(carried).toStrictEqual(computed)

		// Control: a marked prior shows through for each row whose text this pass keeps.
		const marked = await Promise.all(
			stored.map(({ raw, prior }) =>
				reusing.clean({
					...raw,
					prior: { ...REUSE_PRIOR, ...prior, signals: REUSE_PRIOR.signals },
				}),
			),
		)
		const kept = stored.map(({ raw }, index) =>
			computed[index]?.chunks.some(({ row }) => row.text === raw.payload),
		)
		expect(
			marked.map((result) =>
				result.chunks.some(
					({ document }) =>
						document.metrics.declarations === REUSE_PRIOR.signals.metrics.declarations,
				),
			),
		).toStrictEqual(kept)
		expect(kept.filter(Boolean).length).toBeGreaterThan(signalsCorpus.cases.length)
	})
})
