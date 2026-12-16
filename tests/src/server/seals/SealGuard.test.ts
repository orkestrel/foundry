import { randomBytes } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { FoundryError } from '@src/core'
import { SealGuard } from '@src/server'
import { createServerScratchDir, executeRawSQLite } from '../../../setupServer.js'

const disposers: Array<() => void> = []

describe('SealGuard exclusion vault and leak screening', () => {
	afterEach(() => {
		while (disposers.length > 0) {
			disposers.pop()?.()
		}
	})

	it('detects exact docs, 8/13-word shingles, nested JSON, BRK.A tickers, and CIKs cleanly', () => {
		const tmp = createServerScratchDir('foundry-seal-')
		disposers.push(() => tmp.dispose())

		const sealedPath = join(tmp.path, 'sealed-l1-l2.ndjson')
		const nestedJsonPath = join(tmp.path, 'sealed-nested.json')
		const looksPath = join(tmp.path, 'looks.json')
		writeFileSync(looksPath, JSON.stringify([{ suite: 'a'.repeat(64), date: '2026-12-16' }]))
		writeFileSync(
			sealedPath,
			[
				JSON.stringify({ prompt: 'Short sealed alpha prompt.', completion: 'Short answer.' }),
				JSON.stringify({
					text: 'Consolidated revenue for ticker ACMEX across quarter three rose fourteen percent year over year in audited tables.',
				}),
			].join('\n'),
		)
		writeFileSync(
			nestedJsonPath,
			JSON.stringify({
				rows: [
					{ details: { summary: 'Proprietary deep nested footnote wording preserved here.' } },
				],
			}),
		)

		const guard = new SealGuard({
			database: join(tmp.path, 'seal-exclusions.sqlite'),
		})
		disposers.push(() => guard.close())

		const snapshot = guard.build({
			sealed: [sealedPath, nestedJsonPath],
			ledgers: [looksPath],
			tickers: ['ACMEX', 'BRK.A', '0000320193'],
		})
		expect(snapshot.files).toBe(2)
		expect(snapshot.records).toBe(3)
		expect(snapshot.entities).toBe(3)
		expect(guard.digest).toBe(snapshot.digest)
		expect(() => Reflect.construct(SealGuard, [{ windows: [] }])).toThrow(FoundryError)

		const beforeLedgers = guard.ledgers([looksPath])
		expect(beforeLedgers[looksPath]).toHaveLength(64)
		expect(guard.ledgers([])).toHaveProperty(looksPath)
		expect(() => guard.ledgers([join(tmp.path, 'missing-looks.json')])).toThrow(
			/Sealed look ledger missing/i,
		)

		expect(guard.scan('Short sealed alpha prompt. Short answer.').clean).toBe(false)
		expect(guard.scan('Proprietary deep nested footnote wording preserved here.').clean).toBe(false)
		expect(
			guard.scan(
				'Unrelated lead before consolidated revenue for ticker ACMEX across quarter three rose fourteen percent and more.',
			).clean,
		).toBe(false)
		expect(guard.scan('What was ACMEX cash flow?').clean).toBe(false)
		expect(guard.scan('Share class brk.a dividend outlook').clean).toBe(false)
		expect(guard.scan('EDGAR filing CIK 0000320193 analysis').clean).toBe(false)
		expect(guard.scan('Municipal water revenue rose steadily in fiscal 2024.').clean).toBe(true)

		expect(() => guard.guard(looksPath)).toThrow(/Refused restricted path/i)
		expect(() => guard.guard(sealedPath)).toThrow(/Refused restricted path/i)

		writeFileSync(looksPath, JSON.stringify([{ suite: 'a' }, { suite: 'b' }]))
		expect(() => guard.ledgers([looksPath])).toThrow(/drifted from seal snapshot hash/i)

		writeFileSync(looksPath, JSON.stringify([{ suite: 'a' }, { suite: 'b' }, { suite: 'c' }]))
		expect(() => guard.ledgers([looksPath], beforeLedgers)).toThrow(/exceeded limit/i)
	})

	it('inspects directories without EISDIR crash and refuses forbidden zone paths', () => {
		const tmp = createServerScratchDir('foundry-seal-dir-')
		disposers.push(() => tmp.dispose())

		const safeDir = join(tmp.path, 'sovereign-release')
		mkdirSync(safeDir, { recursive: true })
		const sealedPath = join(tmp.path, 'raw-corpus.txt')
		writeFileSync(
			sealedPath,
			'Some benchmark evaluation paragraph with twelve normalized tokens total here.',
		)

		const guard = new SealGuard({ database: join(tmp.path, 'seal.sqlite') })
		disposers.push(() => guard.close())
		guard.build({ sealed: [sealedPath], ledgers: [] })

		expect(() => guard.guard(safeDir)).not.toThrow()
		expect(() => guard.guard(sealedPath)).toThrow(/SHA-256 digest matches/i)
		expect(() => guard.guard(join(tmp.path, 'zone2b-adapter', 'rows.jsonl'))).toThrow(
			/Refused restricted path/i,
		)
		expect(() => guard.guard(join(tmp.path, 'zone1-parser-stress', 's.jsonl'))).toThrow(
			/Refused restricted path/i,
		)
		expect(() => guard.guard(join(tmp.path, 'holdout', 'test.jsonl'))).toThrow(
			/Refused restricted path/i,
		)
		expect(() => guard.guard(join(tmp.path, 'wave4-raw', 'a.zip'))).toThrow(
			/Refused restricted path/i,
		)
	})

	it('fails closed on wrong key, changed window widths, corrupt bloom filter, or unbuilt vault', () => {
		const tmp = createServerScratchDir('foundry-seal-fail-')
		disposers.push(() => tmp.dispose())

		const dbPath = join(tmp.path, 'seal.sqlite')
		const keyPath = join(tmp.path, 'seal.key')
		const sealedPath = join(tmp.path, 'suite.txt')
		writeFileSync(sealedPath, 'Audited covenant text exceeding eight sequential words for testing.')

		const writer = new SealGuard({ database: dbPath, key: keyPath, windows: [8, 13] })
		writer.build({ sealed: [sealedPath], ledgers: [] })
		writer.close()

		const wrongKeyPath = join(tmp.path, 'wrong.key')
		writeFileSync(wrongKeyPath, randomBytes(32))
		const wrongKeyGuard = new SealGuard({ database: dbPath, key: wrongKeyPath, windows: [8, 13] })
		disposers.push(() => wrongKeyGuard.close())
		expect(() => wrongKeyGuard.scan('Any candidate text.')).toThrow(/key verification failed/i)

		const wrongWindowsGuard = new SealGuard({ database: dbPath, key: keyPath, windows: [5] })
		disposers.push(() => wrongWindowsGuard.close())
		expect(() => wrongWindowsGuard.scan('Any candidate text.')).toThrow(/window widths differ/i)

		executeRawSQLite(dbPath, "UPDATE seal_snapshot SET bloom = X'000102' WHERE id = 1")
		const corruptBloomGuard = new SealGuard({ database: dbPath, key: keyPath, windows: [8, 13] })
		disposers.push(() => corruptBloomGuard.close())
		expect(() => corruptBloomGuard.scan('Any candidate text.')).toThrow(/Bloom filter is corrupt/i)
	})
})
