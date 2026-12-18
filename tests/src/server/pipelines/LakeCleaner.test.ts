import { createScratch } from '@orkestrel/test/server'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { FoundryError } from '@src/core'
import { buildFoundryIntake, createLakeCleaner, createSealGuard, LakeCleaner } from '@src/server'
import { buildRawLakeInputFixture } from '../../../setupServer.js'

const disposers: Array<() => void> = []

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
})
