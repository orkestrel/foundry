import { randomBytes } from 'node:crypto'
import { chmodSync, mkdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { attempt } from '@orkestrel/contract'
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
		expect(snapshot.records).toBe(5)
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

	it('verifies bloom_hmac, table row integrity on reopen, non-primary string fields, and seal file paths', () => {
		const tmp = createServerScratchDir('foundry-seal-hmac-')
		disposers.push(() => tmp.dispose())

		const dbPath = join(tmp.path, 'seal.sqlite')
		const keyPath = join(tmp.path, 'seal.key')
		const sealedPath = join(tmp.path, 'sealed.jsonl')
		writeFileSync(
			sealedPath,
			`${JSON.stringify({
				prompt: 'Primary prompt text kept completely disjoint from distractors.',
				distractor: 'Unlisted secret distractor clause alpha bravo charlie delta echo foxtrot.',
			})}\n`,
		)

		const writer = new SealGuard({ database: dbPath, key: keyPath, windows: [8] })
		writer.build({ sealed: [sealedPath], ledgers: [], tickers: ['ORCL'] })
		expect(
			writer.scan('Candidate contains unlisted secret distractor clause alpha bravo charlie delta.')
				.clean,
		).toBe(false)
		for (const blocked of [
			join(tmp.path, 'seal.sqlite'),
			join(tmp.path, 'seal-exclusions.sqlite-wal'),
			join(tmp.path, 'seal.key'),
			join(tmp.path, 'seal.json'),
		]) {
			expect(() => writer.guard(blocked)).toThrow(/Refused restricted path/i)
		}
		writer.close()

		const hmacDbPath = join(tmp.path, 'seal-bad-hmac.sqlite')
		const hmacWriter = new SealGuard({ database: hmacDbPath, key: keyPath, windows: [8] })
		hmacWriter.build({ sealed: [sealedPath], ledgers: [], tickers: ['ORCL'] })
		hmacWriter.close()
		executeRawSQLite(hmacDbPath, "UPDATE seal_snapshot SET bloom_hmac = 'ff' WHERE id = 1")
		const badHmacGuard = new SealGuard({ database: hmacDbPath, key: keyPath, windows: [8] })
		disposers.push(() => badHmacGuard.close())
		expect(() => badHmacGuard.scan('benign candidate')).toThrow(/Bloom|integrity|HMAC/i)

		executeRawSQLite(dbPath, 'DELETE FROM sealed_record_hmacs')
		const deletedRowGuard = new SealGuard({ database: dbPath, key: keyPath, windows: [8] })
		disposers.push(() => deletedRowGuard.close())
		expect(() => deletedRowGuard.scan('benign candidate')).toThrow(/integrity|digest|count/i)
		expect(() => deletedRowGuard.snapshot()).toThrow(/integrity|digest|count/i)
		expect(() => deletedRowGuard.guard(sealedPath)).toThrow(/integrity|digest|count/i)

		const dupDbPath = join(tmp.path, 'seal-dup.sqlite')
		const dupGuard = new SealGuard({ database: dupDbPath, key: keyPath, windows: [8] })
		disposers.push(() => dupGuard.close())
		const dupSnap = dupGuard.build({ sealed: [sealedPath, sealedPath], ledgers: [] })
		expect(dupSnap.files).toBe(1)
		expect(dupGuard.snapshot().files).toBe(1)
	})

	it('enforces 0o600 permissions on pre-existing key files and checks realpathSync against restricted targets', () => {
		const tmp = createServerScratchDir('foundry-seal-perm-')
		disposers.push(() => tmp.dispose())

		const preexistingKey = join(tmp.path, 'preexisting.key')
		writeFileSync(preexistingKey, randomBytes(32).toString('hex'), { mode: 0o644 })
		chmodSync(preexistingKey, 0o644)
		const sealedPath = join(tmp.path, 'sealed.txt')
		writeFileSync(
			sealedPath,
			'Confidential benchmark verification sentence with nine distinct words.',
			'utf8',
		)
		const guard = new SealGuard({
			database: join(tmp.path, 'seal.sqlite'),
			key: preexistingKey,
			windows: [8],
		})
		disposers.push(() => guard.close())
		guard.build({ sealed: [sealedPath], ledgers: [] })
		const modeMatches =
			process.platform === 'win32' || (statSync(preexistingKey).mode & 0o777) === 0o600
		expect(modeMatches).toBe(true)

		const realRestricted = join(tmp.path, 'zone2b-adapter', 'secret.jsonl')
		mkdirSync(join(tmp.path, 'zone2b-adapter'), { recursive: true })
		writeFileSync(realRestricted, 'benign content', 'utf8')
		const innocentLink = join(tmp.path, 'innocent-looking.txt')
		const linkAttempt = attempt(() => symlinkSync(realRestricted, innocentLink))
		const guardOutcome = linkAttempt.success
			? attempt(() => guard.guard(innocentLink))
			: Object.freeze({
					success: false,
					error: new Error('symlink creation not permitted on host'),
				})
		const errorMessage = guardOutcome.success ? 'unexpected' : String(guardOutcome.error)
		expect(guardOutcome.success).toBe(false)
		expect(errorMessage).toMatch(/Refused restricted path|symlink creation not permitted/i)
	})

	it('covers multi-line plain text shingles, $ticker and share-class phrases, dangling junctions, and key zeroing on close', () => {
		const tmp = createServerScratchDir('foundry-seal-r5-')
		disposers.push(() => tmp.dispose())

		const multiLineTxt = join(tmp.path, 'multiline-short.txt')
		writeFileSync(
			multiLineTxt,
			['alpha bravo charlie', 'delta echo foxtrot', 'golf hotel india juliet'].join('\n'),
			'utf8',
		)
		const nulTxt = join(tmp.path, 'binary-nul.txt')
		writeFileSync(nulTxt, Buffer.from([0x61, 0x00, 0x62]))
		const badUtf8 = join(tmp.path, 'bad-utf8.txt')
		writeFileSync(badUtf8, Buffer.from([0xff, 0xfe, 0xfd]))

		const guard = new SealGuard({
			database: join(tmp.path, 'seal.sqlite'),
			key: join(tmp.path, 'seal.key'),
			windows: [8],
		})
		disposers.push(() => guard.close())
		expect(() => guard.build({ sealed: [nulTxt], ledgers: [] })).toThrow(/NUL bytes/i)
		expect(() => guard.build({ sealed: [badUtf8], ledgers: [] })).toThrow(/not valid UTF-8/i)

		guard.build({
			sealed: [multiLineTxt],
			ledgers: [],
			tickers: ['AAPL', 'BRK/B', 'Acme Financial Holdings'],
		})
		expect(guard.scan('alpha bravo charlie delta echo foxtrot golf hotel').clean).toBe(false)
		expect(guard.scan('Trading $AAPL options today.').match).toBe('entity_hmac')
		expect(guard.scan('Reporting BRK.B class shares.').match).toBe('entity_hmac')
		expect(guard.scan('Notes on Acme Financial Holdings division.').match).toBe('entity_hmac')

		const junctionTarget = join(tmp.path, 'sealed-folder')
		const junctionPath = join(tmp.path, 'sealed-junction')
		mkdirSync(junctionTarget, { recursive: true })
		const linkType = process.platform === 'win32' ? 'junction' : 'dir'
		symlinkSync(junctionTarget, junctionPath, linkType)
		expect(() => guard.guard(junctionPath)).toThrow(/Refused restricted path/i)
		rmSync(junctionTarget, { recursive: true, force: true })
		expect(() => guard.guard(junctionPath)).toThrow(/Refused restricted path/i)

		guard.close()
		expect(guard.scan('Trading $AAPL options today.').clean).toBe(false)
	})
})
