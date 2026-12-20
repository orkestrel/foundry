import { createScratch } from '@orkestrel/test/server'
import { randomBytes } from 'node:crypto'
import { chmodSync, mkdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { FoundryError } from '@src/core'
import {
	DEFAULT_SEAL_MAX_ENTITY_WORDS,
	matchesSealBoilerplateLine,
	SealGuard,
	stripSealBoilerplate,
} from '@src/server'
import { executeRawSQLite } from '../../../setupServer.js'

const disposers: Array<() => void> = []
const SYMLINK_DIR_TYPE: 'junction' | 'dir' = process.platform === 'win32' ? 'junction' : 'dir'

describe('SealGuard exclusion vault and leak screening', () => {
	afterEach(() => {
		while (disposers.length > 0) {
			disposers.pop()?.()
		}
	})

	it('detects exact docs, 8/13-word shingles, nested JSON, BRK.A tickers, and CIKs cleanly', () => {
		const tmp = createScratch({ prefix: 'foundry-seal-' })
		disposers.push(() => tmp.destroy())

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
		expect(snapshot.entities).toBe(7)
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
		const tmp = createScratch({ prefix: 'foundry-seal-dir-' })
		disposers.push(() => tmp.destroy())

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
		expect(() => guard.guard(join(tmp.path, 'qwen35-4b-adapter-v7-train.jsonl'))).not.toThrow()
		expect(() => guard.guard(sealedPath)).toThrow(/SHA-256 digest matches/i)
		expect(() => guard.guard(join(tmp.path, 'adapter-lake', 'rows.jsonl'))).toThrow(
			/Refused restricted path/i,
		)
		expect(() => guard.guard(join(tmp.path, 'stress-lake', 's.jsonl'))).toThrow(
			/Refused restricted path/i,
		)
		expect(() => guard.guard(join(tmp.path, 'stress', 's.jsonl'))).toThrow(
			/Refused restricted path/i,
		)
		expect(() => guard.guard(join(tmp.path, 'stress-lake.sqlite'))).toThrow(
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
		const tmp = createScratch({ prefix: 'foundry-seal-fail-' })
		disposers.push(() => tmp.destroy())

		const dbPath = join(tmp.path, 'seal.sqlite')
		const keyPath = join(tmp.path, 'seal.key')
		const sealedPath = join(tmp.path, 'suite.txt')
		writeFileSync(sealedPath, 'Audited covenant text exceeding eight sequential words for testing.')

		const writer = new SealGuard({ database: dbPath, key: keyPath, windows: [8, 13] })
		writer.build({ sealed: [sealedPath], ledgers: [] })
		writer.close()

		const wrongKeyPath = join(tmp.path, 'wrong.key')
		writeFileSync(wrongKeyPath, randomBytes(32), { mode: 0o600 })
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
		const tmp = createScratch({ prefix: 'foundry-seal-hmac-' })
		disposers.push(() => tmp.destroy())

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

		const digestDbPath = join(tmp.path, 'seal-bad-digest.sqlite')
		const digestWriter = new SealGuard({ database: digestDbPath, key: keyPath, windows: [8] })
		digestWriter.build({ sealed: [sealedPath], ledgers: [], tickers: ['ORCL'] })
		digestWriter.close()
		executeRawSQLite(
			digestDbPath,
			`UPDATE seal_snapshot SET digest = '${'e'.repeat(64)}' WHERE id = 1`,
		)
		const badDigestGuard = new SealGuard({ database: digestDbPath, key: keyPath, windows: [8] })
		disposers.push(() => badDigestGuard.close())
		expect(() => badDigestGuard.snapshot()).toThrow(/integrity|digest|HMAC/i)

		executeRawSQLite(dbPath, 'DELETE FROM sealed_record_hmacs')
		const deletedRowGuard = new SealGuard({ database: dbPath, key: keyPath, windows: [8] })
		disposers.push(() => deletedRowGuard.close())
		expect(() => deletedRowGuard.scan('benign candidate')).toThrow(/integrity|digest|count/i)
		expect(() => deletedRowGuard.snapshot()).toThrow(/integrity|digest|count/i)
		expect(() => deletedRowGuard.guard(sealedPath)).toThrow(/integrity|digest|count/i)

		// Failed #ensureCache() clears #key so subsequent calls cannot reuse stale key material
		const failKeyPath = join(tmp.path, 'fail-cache.key')
		const failDbPath = join(tmp.path, 'fail-cache.sqlite')
		const prepGuard = new SealGuard({ database: failDbPath, key: failKeyPath, windows: [8] })
		prepGuard.build({ sealed: [sealedPath], ledgers: [] })
		prepGuard.close()
		executeRawSQLite(failDbPath, 'DELETE FROM sealed_shingle_hmacs;')
		const failReadGuard = new SealGuard({ database: failDbPath, key: failKeyPath, windows: [8] })
		disposers.push(() => failReadGuard.close())
		expect(() => failReadGuard.snapshot()).toThrow(/mismatch|incomplete/i)
		rmSync(failKeyPath, { force: true })
		expect(() => failReadGuard.snapshot()).toThrow(/Seal HMAC key missing/i)

		// Failed build() also clears #key
		const failBuildKey = join(tmp.path, 'fail-build.key')
		const failBuildGuard = new SealGuard({
			database: join(tmp.path, 'fail-build.sqlite'),
			key: failBuildKey,
			windows: [8],
		})
		disposers.push(() => failBuildGuard.close())
		expect(() =>
			failBuildGuard.build({ sealed: [join(tmp.path, 'does-not-exist.txt')], ledgers: [] }),
		).toThrow(/Sealed file missing/i)
		rmSync(failBuildKey, { force: true })
		expect(() => failBuildGuard.snapshot()).toThrow(/Seal HMAC key missing|missing/i)

		const dupDbPath = join(tmp.path, 'seal-dup.sqlite')
		const dupGuard = new SealGuard({ database: dupDbPath, key: keyPath, windows: [8] })
		disposers.push(() => dupGuard.close())
		const dupSnap = dupGuard.build({ sealed: [sealedPath, sealedPath], ledgers: [] })
		expect(dupSnap.files).toBe(1)
		expect(dupGuard.snapshot().files).toBe(1)
	})

	it.skipIf(process.platform === 'win32')(
		'enforces 0o600 permissions on pre-existing key files on POSIX hosts',
		() => {
			const tmp = createScratch({ prefix: 'foundry-seal-posix-' })
			disposers.push(() => tmp.destroy())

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
			expect(statSync(preexistingKey).mode & 0o777).toBe(0o600)
		},
	)

	it('checks realpathSync against restricted targets and dangling symlink ancestors', () => {
		const tmp = createScratch({ prefix: 'foundry-seal-perm-' })
		disposers.push(() => tmp.destroy())

		const sealedPath = join(tmp.path, 'sealed.txt')
		writeFileSync(
			sealedPath,
			'Confidential benchmark verification sentence with nine distinct words.',
			'utf8',
		)
		const guard = new SealGuard({
			database: join(tmp.path, 'seal.sqlite'),
			key: join(tmp.path, 'perm.key'),
			windows: [8],
		})
		disposers.push(() => guard.close())
		guard.build({ sealed: [sealedPath], ledgers: [] })

		const realRestricted = join(tmp.path, 'adapter-lake')
		mkdirSync(realRestricted, { recursive: true })
		writeFileSync(join(realRestricted, 'secret.jsonl'), 'benign content', 'utf8')
		const innocentLink = join(tmp.path, 'innocent-looking-dir')
		symlinkSync(realRestricted, innocentLink, SYMLINK_DIR_TYPE)
		expect(() => guard.guard(join(innocentLink, 'secret.jsonl'))).toThrow(
			/Refused restricted path/i,
		)
		rmSync(realRestricted, { recursive: true, force: true })
		expect(() => guard.guard(join(innocentLink, 'nested', 'missing.jsonl'))).toThrow(
			/Refused restricted path|Dangling symlink/i,
		)
	})

	it('covers multi-line plain text shingles, unicode/entity matching, multi-hop dangling symlinks, and key zeroing on close', () => {
		const tmp = createScratch({ prefix: 'foundry-seal-r5-' })
		disposers.push(() => tmp.destroy())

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

		expect(() =>
			guard.build({
				sealed: [multiLineTxt],
				ledgers: [],
				tickers: [
					Array.from(
						{ length: DEFAULT_SEAL_MAX_ENTITY_WORDS + 8 },
						(_, idx) => `w${String(idx)}`,
					).join(' '),
				],
			}),
		).toThrow(/cannot be matched under scan entity bounds/i)

		guard.build({
			sealed: [multiLineTxt],
			ledgers: [],
			tickers: [
				'AAPL',
				'BRK/B',
				'Acme Financial Holdings',
				'Bank of New York Mellon',
				'AT&T',
				'Nestlé',
			],
		})
		expect(guard.scan('alpha bravo charlie delta echo foxtrot golf hotel').clean).toBe(false)
		expect(guard.scan('Trading $AAPL options today.').match).toBe('entity_hmac')
		expect(guard.scan('Reporting BRK.B class shares.').match).toBe('entity_hmac')
		expect(guard.scan('Notes on Acme Financial Holdings division.').match).toBe('entity_hmac')
		expect(guard.scan('Custody held by Bank of New York Mellon yesterday.').match).toBe(
			'entity_hmac',
		)
		expect(guard.scan('Quarterly dividend from AT&T Corporation.').match).toBe('entity_hmac')
		expect(guard.scan('Swiss filing referencing Nestle\u0301 holdings.').match).toBe('entity_hmac')

		const junctionTarget = join(tmp.path, 'sealed-folder')
		const junctionPath = join(tmp.path, 'sealed-junction')
		const hopTwo = join(tmp.path, 'sealed-target-dir')
		const hopOne = join(tmp.path, 'hop-one-dir')
		mkdirSync(junctionTarget, { recursive: true })
		symlinkSync(junctionTarget, junctionPath, SYMLINK_DIR_TYPE)
		expect(() => guard.guard(junctionPath)).toThrow(/Refused restricted path/i)
		rmSync(junctionTarget, { recursive: true, force: true })
		expect(() => guard.guard(junctionPath)).toThrow(/Refused restricted path/i)

		mkdirSync(hopTwo, { recursive: true })
		symlinkSync(hopTwo, hopOne, SYMLINK_DIR_TYPE)
		rmSync(hopTwo, { recursive: true, force: true })
		const missingLeaf = join(tmp.path, 'sealed-leaf-dir')
		const hopA = join(tmp.path, 'hop-a')
		const hopB = join(tmp.path, 'hop-b')
		mkdirSync(missingLeaf, { recursive: true })
		symlinkSync(missingLeaf, hopB, SYMLINK_DIR_TYPE)
		symlinkSync(hopB, hopA, SYMLINK_DIR_TYPE)
		rmSync(missingLeaf, { recursive: true, force: true })
		expect(() => guard.guard(hopOne)).toThrow(/Refused restricted path/i)
		expect(() => guard.guard(hopA)).toThrow(/Refused restricted path/i)

		guard.close()
		expect(guard.scan('Trading $AAPL options today.').clean).toBe(false)
	})

	it('catches possessive, curly-apostrophe, non-breaking-hyphen entities, short JSON records, and fails closed on unindexable suites', () => {
		const tmp = createScratch({ prefix: 'foundry-seal-r7-' })
		disposers.push(() => tmp.destroy())

		const shortJson = join(tmp.path, 'sealed-short.json')
		writeFileSync(
			shortJson,
			JSON.stringify({
				rows: [
					{ prompt: 'what is revenue growth rate', answer: 'twelve percent fiscal gain' },
					{ prompt: 'audited EBITDA margin target', answer: 'twenty four percent' },
				],
			}),
			'utf8',
		)
		const tooShortJson = join(tmp.path, 'too-short.json')
		writeFileSync(
			tooShortJson,
			JSON.stringify([
				{ a: 'alpha beta' },
				{ b: 'gamma delta' },
				{ c: 'epsilon zeta' },
				{ d: 'eta theta' },
				{ e: 'iota kappa' },
			]),
			'utf8',
		)

		const tooShortGuard = new SealGuard({
			database: join(tmp.path, 'too-short-seal.sqlite'),
			key: join(tmp.path, 'seal.key'),
			windows: [8],
		})
		disposers.push(() => tooShortGuard.close())
		expect(() => tooShortGuard.build({ sealed: [tooShortJson], ledgers: [] })).toThrow(
			/zero extractable shingles or phrases/i,
		)

		const guard = new SealGuard({
			database: join(tmp.path, 'seal-r7.sqlite'),
			key: join(tmp.path, 'seal.key'),
			windows: [8],
		})
		disposers.push(() => guard.close())
		const snap = guard.build({
			sealed: [shortJson],
			ledgers: [],
			tickers: [
				'NVDA',
				'AT&T',
				'Jones',
				"Moody's",
				'Coca-Cola',
				'Berkshire Hathaway',
				'Bank of New York Mellon',
			],
		})
		expect(snap.entities).toBeGreaterThanOrEqual(7)

		expect(guard.scan("Analyst commentary on NVDA's quarterly margin.").match).toBe('entity_hmac')
		expect(guard.scan('Analyst commentary on NVDA’s curly apostrophe report.').match).toBe(
			'entity_hmac',
		)
		expect(guard.scan("Commentary on AT&T's wireless subscriber base.").match).toBe('entity_hmac')
		expect(guard.scan("Quarterly results for Jones' family trust.").match).toBe('entity_hmac')
		expect(guard.scan('Credit outlook from Moody\u2019s rating agency.').match).toBe('entity_hmac')
		expect(guard.scan('Bottling volume at Coca\u2011Cola Europacific Partners.').match).toBe(
			'entity_hmac',
		)
		expect(guard.scan("Letter referencing Berkshire Hathaway's insurance float.").match).toBe(
			'entity_hmac',
		)
		expect(guard.scan('Custody held by Bank of New York Mellon\u2019s unit.').match).toBe(
			'entity_hmac',
		)

		expect(
			guard.scan(
				'Extended paragraph containing what is revenue growth rate inside unrelated sovereign commentary.',
			).match,
		).toBe('entity_hmac')
		expect(
			guard.scan('Another sentence reporting audited EBITDA margin target without full pair.')
				.match,
		).toBe('entity_hmac')
		expect(
			guard.scan('Unrelated benign ticker NVDAX and MoodysCorp financials remain clean.').clean,
		).toBe(true)
	})

	it('catches hyphenated/dash-joined multi-word entities, Unicode obfuscation, ampersands, partly protected suites, and empty guards', () => {
		const tmp = createScratch({ prefix: 'foundry-seal-r8-' })
		disposers.push(() => tmp.destroy())

		const partlyProtectedJson = join(tmp.path, 'partly-protected.json')
		writeFileSync(
			partlyProtectedJson,
			JSON.stringify([
				{ text: 'Ten normalized words total exceeding the minimum eight-word shingle window.' },
				{ short: 'alpha beta' },
			]),
			'utf8',
		)
		const partialGuard = new SealGuard({
			database: join(tmp.path, 'partial-seal.sqlite'),
			key: join(tmp.path, 'seal.key'),
			windows: [8],
		})
		disposers.push(() => partialGuard.close())
		expect(() => partialGuard.build({ sealed: [partlyProtectedJson], ledgers: [] })).toThrow(
			/zero extractable shingles or phrases/i,
		)

		const validSealed = join(tmp.path, 'valid-sealed.txt')
		writeFileSync(
			validSealed,
			'Consolidated covenant compliance disclosure exceeding eight words for seal validation.',
			'utf8',
		)
		const guard = new SealGuard({
			database: join(tmp.path, 'seal-r8.sqlite'),
			key: join(tmp.path, 'seal.key'),
			windows: [8],
		})
		disposers.push(() => guard.close())
		guard.build({
			sealed: [validSealed],
			ledgers: [],
			tickers: ['AAPL', 'AT&T', "Moody's", 'BRK.A', 'Coca-Cola', 'Berkshire Hathaway', 'S&P 500'],
		})

		for (const leakSample of [
			'Berkshire Hathaway-owned railroad subsidiary',
			'Berkshire Hathaway\u2014whose float grew',
			'Berkshire-Hathaway shareholder letter',
			'non-Berkshire Hathaway reinsurance unit',
			'Coca-Cola-branded beverage bottle',
			'Coca Cola bottlers reported steady margin',
			'non-Coca-Cola soft drink revenue',
			'AT&T-branded wireless promotion',
			"Moody's-rated municipal tranche",
			'AAPL&MSFT technology weighting comparison',
			'BRK.A-linked derivative contract',
			'BRK A class shares outperformed',
			'S&P 500-linked index fund note',
			'Quarterly \uFB01nance from \uFF21\uFF21\uFF30\uFF2C desk',
			'\uFF22\uFF45\uFF52\uFF4B\uFF53\uFF48\uFF49\uFF52\uFF45 \uFF28\uFF41\uFF54\uFF48\uFF41\uFF57\uFF41\uFF59 report',
			'Be\u00ADrkshire Hathaway insurance subsidiary',
			'Co\u200Bca-Cola bottler filing',
			'AA\u200BPL revenue note',
		]) {
			expect(guard.scan(leakSample).clean, `expected leak hit for "${leakSample}"`).toBe(false)
		}

		expect(
			guard.scan('Consider mathematical relation at t = 0 and moodysCorp metrics.').clean,
		).toBe(true)
		expect(() => guard.guard('')).toThrow(/non-empty target path/i)
		expect(() => guard.guard('   ')).toThrow(/non-empty target path/i)

		// Turkish dotted capital 'İ' folds consistently across tickers, sealed corpus, and lowercase candidates
		const turkishSealed = join(tmp.path, 'turkish-sealed.txt')
		writeFileSync(
			turkishSealed,
			'Confidential memorandum regarding İzmir harbor logistics and shipping covenants.',
			'utf8',
		)
		const shortSealed = join(tmp.path, 'short-phrase.txt')
		writeFileSync(shortSealed, 'Project Phoenix', 'utf8')
		const trGuard = new SealGuard({
			database: join(tmp.path, 'seal-tr.sqlite'),
			key: join(tmp.path, 'seal-tr.key'),
			windows: [8],
		})
		disposers.push(() => trGuard.close())
		trGuard.build({
			sealed: [turkishSealed, shortSealed],
			ledgers: [],
			tickers: ['İZMİR', 'İSTANBUL CAPITAL CORP'],
		})
		expect(trGuard.scan('Shipping update discussing izmir port operations.').clean).toBe(false)
		expect(trGuard.scan('Report on istanbul capital corp bond issuance.').clean).toBe(false)
		expect(trGuard.scan('This mentions Project Phoenix in prose.').clean).toBe(false)

		// Multi-record short suites and <3-char isolated files refuse fail-closed
		for (const badContent of [
			'{"a":"FOOBAR"}\n{"a":"BAZQUX"}\n',
			'{"text":"Acme Holdings"}\n{"text":"Zeta Energy"}\n',
			'ab',
		]) {
			const badFile = join(tmp.path, `bad-${String(badContent.length)}.jsonl`)
			writeFileSync(badFile, badContent, 'utf8')
			const strictGuard = new SealGuard({
				database: join(tmp.path, `bad-seal-${String(badContent.length)}.sqlite`),
				key: join(tmp.path, 'seal.key'),
				windows: [8],
			})
			disposers.push(() => strictGuard.close())
			expect(() => strictGuard.build({ sealed: [badFile], ledgers: [] })).toThrow(
				/zero extractable shingles or phrases/i,
			)
		}

		// Words exceeding entity limit (12) yet shorter than wide minWindow (16) still index phrase protection
		const wideGapFile = join(tmp.path, 'wide-gap.txt')
		const thirteenWords = 'Alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu'
		writeFileSync(wideGapFile, thirteenWords, 'utf8')
		const wideGuard = new SealGuard({
			database: join(tmp.path, 'wide-seal.sqlite'),
			key: join(tmp.path, 'seal.key'),
			windows: [16],
		})
		disposers.push(() => wideGuard.close())
		const wideSnap = wideGuard.build({ sealed: [wideGapFile], ledgers: [] })
		expect(wideSnap.entities).toBeGreaterThanOrEqual(2)
		expect(wideGuard.scan(`Prose excerpt containing ${thirteenWords} verbatim.`).match).toBe(
			'entity_hmac',
		)

		// Frozen global custom guard patterns refuse without mutating caller regex objects
		const frozenPattern = Object.freeze(/secret-export/gu)
		const frozenGuard = new SealGuard({
			database: join(tmp.path, 'wide-seal.sqlite'),
			key: join(tmp.path, 'seal.key'),
			windows: [16],
			patterns: [frozenPattern],
		})
		disposers.push(() => frozenGuard.close())
		expect(() => frozenGuard.guard(join(tmp.path, 'secret-export', 'out.jsonl'))).toThrow(
			/Refused restricted path/i,
		)
		frozenGuard.guard(join(tmp.path, 'safe-export', 'out.jsonl'))
		expect(frozenPattern.lastIndex).toBe(0)

		// SealGuard.digest reloads transparently when another process rebuilds the vault on disk
		const extraSealedFile = join(tmp.path, 'extra-sealed.txt')
		writeFileSync(
			extraSealedFile,
			'Additional sealed benchmark phrase appended by external rebuild process.',
			'utf8',
		)
		const sharedDbPath = join(tmp.path, 'shared-vault.sqlite')
		const sharedKeyPath = join(tmp.path, 'shared-vault.key')
		const observerGuard = new SealGuard({
			database: sharedDbPath,
			key: sharedKeyPath,
			windows: [8],
		})
		const writerGuard = new SealGuard({
			database: sharedDbPath,
			key: sharedKeyPath,
			windows: [8],
		})
		disposers.push(() => observerGuard.close())
		disposers.push(() => writerGuard.close())
		const initialDigest = writerGuard.build({ sealed: [wideGapFile], ledgers: [] }).digest
		expect(observerGuard.digest).toBe(initialDigest)
		const rebuiltDigest = writerGuard.build({
			sealed: [wideGapFile, extraSealedFile],
			ledgers: [],
		}).digest
		expect(rebuiltDigest).not.toBe(initialDigest)
		expect(observerGuard.digest).toBe(rebuiltDigest)

		// Stage 3 R13 regressions: warmed SealGuard detects vault rebuilds directly on snapshot/guard/scan/ledgers
		const warmedScanGuard = new SealGuard({
			database: sharedDbPath,
			key: sharedKeyPath,
			windows: [8],
		})
		const warmedSnapGuard = new SealGuard({
			database: sharedDbPath,
			key: sharedKeyPath,
			windows: [8],
		})
		const warmedGuardCall = new SealGuard({
			database: sharedDbPath,
			key: sharedKeyPath,
			windows: [8],
		})
		const warmedLedgersGuard = new SealGuard({
			database: sharedDbPath,
			key: sharedKeyPath,
			windows: [8],
		})
		disposers.push(
			() => warmedScanGuard.close(),
			() => warmedSnapGuard.close(),
			() => warmedGuardCall.close(),
			() => warmedLedgersGuard.close(),
		)
		expect(warmedScanGuard.scan('unsealed phrase before rebuild').clean).toBe(true)
		expect(warmedSnapGuard.snapshot().digest).toBe(rebuiltDigest)
		warmedGuardCall.guard(join(tmp.path, 'benign.txt'))
		warmedLedgersGuard.ledgers([])

		const thirdSealedFile = join(tmp.path, 'third-sealed.txt')
		const thirdPhrase = 'Newly injected third confidential phrase enforced on warmed guards.'
		writeFileSync(thirdSealedFile, thirdPhrase, 'utf8')
		const thirdDigest = writerGuard.build({
			sealed: [wideGapFile, extraSealedFile, thirdSealedFile],
			ledgers: [],
		}).digest
		expect(thirdDigest).not.toBe(rebuiltDigest)

		expect(warmedScanGuard.scan(thirdPhrase).clean).toBe(false)
		expect(warmedSnapGuard.snapshot().digest).toBe(thirdDigest)
		expect(() => warmedGuardCall.guard(thirdSealedFile)).toThrow(/Refused sealed file/i)
		expect(() => warmedLedgersGuard.ledgers([], { nonexistent: thirdDigest })).not.toThrow()
		expect(warmedLedgersGuard.snapshot().digest).toBe(thirdDigest)
	})

	it('fails closed when a warmed guard loses or replaces its key, resets digest on close, and rejects duplicate sealed JSON keys', () => {
		const tmp = createScratch({ prefix: 'foundry-seal-r14-' })
		disposers.push(() => tmp.destroy())

		const sealedPath = join(tmp.path, 'sealed.txt')
		const benignPath = join(tmp.path, 'benign.txt')
		writeFileSync(
			sealedPath,
			'Confidential proprietary benchmark record exceeding eight normalized words cleanly.',
			'utf8',
		)
		writeFileSync(
			benignPath,
			'Standard benign financial filing paragraph without sealed overlap.',
			'utf8',
		)

		const dbPath = join(tmp.path, 'vault.sqlite')
		const keyPath = join(tmp.path, 'vault.key')
		const builder = new SealGuard({ database: dbPath, key: keyPath, windows: [8] })
		disposers.push(() => builder.close())
		const built = builder.build({ sealed: [sealedPath], ledgers: [] })

		const warmed = new SealGuard({ database: dbPath, key: keyPath, windows: [8] })
		disposers.push(() => warmed.close())
		expect(warmed.snapshot().digest).toBe(built.digest)
		expect(warmed.digest).toBe(built.digest)

		rmSync(keyPath, { force: true })
		expect(() => warmed.snapshot()).toThrow(/Seal HMAC key missing/i)
		expect(() => warmed.scan('Standard benign phrase.')).toThrow(/Seal HMAC key missing/i)
		expect(() => warmed.guard(benignPath)).toThrow(/Seal HMAC key missing/i)
		expect(() => warmed.ledgers([])).toThrow(/Seal HMAC key missing/i)
		expect(() => warmed.digest).toThrow(/Seal HMAC key missing/i)

		writeFileSync(keyPath, randomBytes(32), { mode: 0o600 })
		expect(() => warmed.snapshot()).toThrow(/key does not match snapshot/i)
		expect(() => warmed.scan('Standard benign phrase.')).toThrow(/key does not match snapshot/i)
		expect(() => warmed.guard(benignPath)).toThrow(/key does not match snapshot/i)
		expect(() => warmed.ledgers([])).toThrow(/key does not match snapshot/i)
		expect(() => warmed.digest).toThrow(/key does not match snapshot/i)

		const closeDb = join(tmp.path, 'close.sqlite')
		const closeKey = join(tmp.path, 'close.key')
		const closingGuard = new SealGuard({ database: closeDb, key: closeKey, windows: [8] })
		const closeBuilt = closingGuard.build({ sealed: [sealedPath], ledgers: [] })
		expect(closingGuard.digest).toBe(closeBuilt.digest)
		closingGuard.close()
		rmSync(closeDb, { force: true })
		rmSync(closeKey, { force: true })
		expect(() => closingGuard.digest).toThrow(/Seal vault not found/i)

		const dupJson = join(tmp.path, 'dup.json')
		const dupNdjson = join(tmp.path, 'dup.ndjson')
		writeFileSync(
			dupJson,
			'{"text":"Confidential alpha sealed record one two three four.","text":"Confidential beta sealed record five six seven eight."}',
			'utf8',
		)
		writeFileSync(
			dupNdjson,
			'{"text":"Confidential alpha sealed record one two three four.","text":"Beta"}\n',
			'utf8',
		)
		const dupGuard = new SealGuard({
			database: join(tmp.path, 'dup.sqlite'),
			key: join(tmp.path, 'dup.key'),
			windows: [8],
		})
		disposers.push(() => dupGuard.close())
		expect(() => dupGuard.build({ sealed: [dupJson], ledgers: [] })).toThrow(FoundryError)
		expect(() => dupGuard.build({ sealed: [dupNdjson], ledgers: [] })).toThrow(FoundryError)
	})

	it('refuses symlinked ancestor directories on vault database, HMAC key, sealed inputs, and live vault swapping', () => {
		const tmp = createScratch({ prefix: 'foundry-seal-r15-' })
		disposers.push(() => tmp.destroy())

		const realDir = join(tmp.path, 'real-dir')
		const realInputDir = join(tmp.path, 'real-inputs')
		mkdirSync(realDir, { recursive: true })
		mkdirSync(realInputDir, { recursive: true })

		const symVaultDir = join(tmp.path, 'sym-vault-dir')
		symlinkSync(realDir, symVaultDir, SYMLINK_DIR_TYPE)

		const sealedTextFile = join(realInputDir, 'sealed.txt')
		writeFileSync(
			sealedTextFile,
			'Confidential proprietary quarterly covenant compliance record exceeding eight words.',
			'utf8',
		)
		const symInputDir = join(tmp.path, 'sym-input-dir')
		symlinkSync(realInputDir, symInputDir, SYMLINK_DIR_TYPE)

		const symDbGuard = new SealGuard({
			database: join(symVaultDir, 'seal.sqlite'),
			key: join(tmp.path, 'direct-key.key'),
			windows: [8],
		})
		disposers.push(() => symDbGuard.close())
		expect(() => symDbGuard.build({ sealed: [sealedTextFile], ledgers: [] })).toThrow(
			/Refused symlinked seal vault database path/i,
		)
		expect(() => symDbGuard.snapshot()).toThrow(/Refused symlinked seal vault database path/i)

		const symKeyGuard = new SealGuard({
			database: join(tmp.path, 'direct-db.sqlite'),
			key: join(symVaultDir, 'seal.key'),
			windows: [8],
		})
		disposers.push(() => symKeyGuard.close())
		expect(() => symKeyGuard.build({ sealed: [sealedTextFile], ledgers: [] })).toThrow(
			/Refused symlinked seal HMAC key path/i,
		)

		const symInputGuard = new SealGuard({
			database: join(tmp.path, 'input-test.sqlite'),
			key: join(tmp.path, 'input-test.key'),
			windows: [8],
		})
		disposers.push(() => symInputGuard.close())
		expect(() =>
			symInputGuard.build({ sealed: [join(symInputDir, 'sealed.txt')], ledgers: [] }),
		).toThrow(/Refused symlinked sealed input file/i)

		// Live key ancestor replacement on warmed guard fails closed
		const liveKeyParent = join(tmp.path, 'live-key-parent')
		mkdirSync(liveKeyParent, { recursive: true })
		const warmedDb = join(tmp.path, 'warm.sqlite')
		const warmedKey = join(liveKeyParent, 'warm.key')
		const warmedBuilder = new SealGuard({ database: warmedDb, key: warmedKey, windows: [8] })
		disposers.push(() => warmedBuilder.close())
		const builtSnap = warmedBuilder.build({ sealed: [sealedTextFile], ledgers: [] })

		const directWarmed = new SealGuard({ database: warmedDb, key: warmedKey, windows: [8] })
		disposers.push(() => directWarmed.close())
		expect(directWarmed.snapshot().digest).toBe(builtSnap.digest)

		const swapTarget = join(tmp.path, 'swapped-vault-dir')
		mkdirSync(swapTarget, { recursive: true })
		const aliasGuard = new SealGuard({
			database: join(symVaultDir, 'alias.sqlite'),
			key: warmedKey,
			windows: [8],
		})
		disposers.push(() => aliasGuard.close())
		expect(() => aliasGuard.scan('Any benign financial sentence.')).toThrow(
			/Refused symlinked seal vault database path/i,
		)
		expect(() => aliasGuard.guard(join(realInputDir, 'benign.txt'))).toThrow(
			/Refused symlinked seal vault database path/i,
		)
		expect(() => aliasGuard.ledgers([join(symVaultDir, 'looks.json')])).toThrow(
			/Refused symlinked seal vault database path/i,
		)
		expect(() => directWarmed.ledgers([join(symVaultDir, 'looks.json')])).toThrow(
			/Refused symlinked sealed look ledger/i,
		)
		expect(() => aliasGuard.digest).toThrow(/Refused symlinked seal vault database path/i)

		// Replace liveKeyParent with a symlink on an actively warmed guard; #refreshIfVaultStale closes & refuses
		rmSync(liveKeyParent, { recursive: true, force: true })
		symlinkSync(swapTarget, liveKeyParent, SYMLINK_DIR_TYPE)
		expect(() => directWarmed.snapshot()).toThrow(/Refused symlinked seal HMAC key path/i)
		expect(() => directWarmed.scan('Any benign financial sentence.')).toThrow(
			/Refused symlinked seal HMAC key path/i,
		)
		expect(() => directWarmed.digest).toThrow(/Refused symlinked seal HMAC key path/i)

		// Immediate post-build() key-ancestor replacement on the building instance fails closed before any warm read
		const immKeyParent = join(tmp.path, 'imm-key-parent')
		mkdirSync(immKeyParent, { recursive: true })
		const immBuilder = new SealGuard({
			database: join(tmp.path, 'imm.sqlite'),
			key: join(immKeyParent, 'imm.key'),
			windows: [8],
		})
		disposers.push(() => immBuilder.close())
		immBuilder.build({ sealed: [sealedTextFile], ledgers: [] })
		rmSync(immKeyParent, { recursive: true, force: true })
		symlinkSync(swapTarget, immKeyParent, SYMLINK_DIR_TYPE)
		expect(() => immBuilder.snapshot()).toThrow(/Refused symlinked seal HMAC key path/i)
		expect(() => immBuilder.scan('Any benign financial sentence.')).toThrow(
			/Refused symlinked seal HMAC key path/i,
		)
		expect(() => immBuilder.guard(join(realInputDir, 'benign.txt'))).toThrow(
			/Refused symlinked seal HMAC key path/i,
		)
		expect(() => immBuilder.digest).toThrow(/Refused symlinked seal HMAC key path/i)

		// Passing a directory in input.sealed refuses with FoundryError SEAL rather than raw EISDIR
		const dirAsSealed = join(tmp.path, 'dir-as-sealed')
		mkdirSync(dirAsSealed, { recursive: true })
		const dirGuard = new SealGuard({
			database: join(tmp.path, 'dir-input.sqlite'),
			key: join(tmp.path, 'dir-input.key'),
			windows: [8],
		})
		disposers.push(() => dirGuard.close())
		expect(() => dirGuard.build({ sealed: [dirAsSealed], ledgers: [] })).toThrow(
			/Refused symlinked or non-file sealed input/i,
		)

		// Stage 3 R18 regression: live and dangling SQLite -wal / -shm leaf symlinks fail closed across build, read, and warmed guards
		const sidecarDir = join(tmp.path, 'sidecar-dir')
		const sidecarTarget = join(tmp.path, 'sidecar-target')
		mkdirSync(sidecarDir, { recursive: true })
		mkdirSync(sidecarTarget, { recursive: true })
		for (const suffix of ['-wal', '-shm']) {
			const sideDb = join(sidecarDir, `vault${suffix}.sqlite`)
			const sideKey = join(sidecarDir, `vault${suffix}.key`)
			const sideGuard = new SealGuard({ database: sideDb, key: sideKey, windows: [8] })
			disposers.push(() => sideGuard.close())
			sideGuard.build({ sealed: [sealedTextFile], ledgers: [] })

			const readerGuard = new SealGuard({ database: sideDb, key: sideKey, windows: [8] })
			disposers.push(() => readerGuard.close())
			expect(readerGuard.snapshot().records).toBeGreaterThan(0)
			readerGuard.close()

			rmSync(`${sideDb}${suffix}`, { recursive: true, force: true })
			symlinkSync(sidecarTarget, `${sideDb}${suffix}`, SYMLINK_DIR_TYPE)
			expect(() => readerGuard.snapshot()).toThrow(/Refused symlinked/i)
			expect(() => readerGuard.scan('benign phrase')).toThrow(/Refused symlinked/i)
			expect(() => readerGuard.guard(join(realInputDir, 'benign.txt'))).toThrow(
				/Refused symlinked/i,
			)
			expect(() => readerGuard.ledgers([])).toThrow(/Refused symlinked/i)
			expect(() => readerGuard.digest).toThrow(/Refused symlinked/i)
			expect(() => sideGuard.build({ sealed: [sealedTextFile], ledgers: [] })).toThrow(
				/Refused symlinked/i,
			)

			// Dangling leaf sidecar symlink when target directory is removed
			rmSync(sidecarTarget, { recursive: true, force: true })
			expect(() => readerGuard.snapshot()).toThrow(/Refused symlinked/i)
			expect(() => readerGuard.ledgers([])).toThrow(/Refused symlinked/i)
			expect(() => sideGuard.build({ sealed: [sealedTextFile], ledgers: [] })).toThrow(
				/Refused symlinked/i,
			)
			mkdirSync(sidecarTarget, { recursive: true })
		}
	})

	it('refuses dangling symlinks and closed-vault key loss on SealGuard.ledgers()', () => {
		const tmp = createScratch({ prefix: 'foundry-seal-r19-ledgers-' })
		disposers.push(() => tmp.destroy())

		const sealedPath = join(tmp.path, 'sealed.txt')
		writeFileSync(
			sealedPath,
			'Confidential proprietary benchmark record spanning eight words cleanly.',
			'utf8',
		)
		const scratchTarget = join(tmp.path, 'dangling-target')
		mkdirSync(scratchTarget, { recursive: true })

		// Uncached SealGuard.ledgers([]) refuses dangling symlinks at dbPath, -wal, and keyPath
		const symDbPath = join(tmp.path, 'sym-db.sqlite')
		symlinkSync(scratchTarget, symDbPath, SYMLINK_DIR_TYPE)
		rmSync(scratchTarget, { recursive: true, force: true })
		const uncachedDbGuard = new SealGuard({
			database: symDbPath,
			key: join(tmp.path, 'sym-db.key'),
			windows: [8],
		})
		disposers.push(() => uncachedDbGuard.close())
		expect(() => uncachedDbGuard.ledgers([])).toThrow(/Refused symlinked/i)

		mkdirSync(scratchTarget, { recursive: true })
		const symWalBase = join(tmp.path, 'sym-wal.sqlite')
		symlinkSync(scratchTarget, `${symWalBase}-wal`, SYMLINK_DIR_TYPE)
		rmSync(scratchTarget, { recursive: true, force: true })
		const uncachedWalGuard = new SealGuard({
			database: symWalBase,
			key: join(tmp.path, 'sym-wal.key'),
			windows: [8],
		})
		disposers.push(() => uncachedWalGuard.close())
		expect(() => uncachedWalGuard.ledgers([])).toThrow(/Refused symlinked/i)

		mkdirSync(scratchTarget, { recursive: true })
		const symKeyPath = join(tmp.path, 'sym-key.key')
		symlinkSync(scratchTarget, symKeyPath, SYMLINK_DIR_TYPE)
		rmSync(scratchTarget, { recursive: true, force: true })
		const uncachedKeyGuard = new SealGuard({
			database: join(tmp.path, 'sym-key.sqlite'),
			key: symKeyPath,
			windows: [8],
		})
		disposers.push(() => uncachedKeyGuard.close())
		expect(() => uncachedKeyGuard.ledgers([])).toThrow(/Refused symlinked/i)

		// Warmed SealGuard.ledgers([]) fails closed on dangling or missing keyPath
		const warmDb = join(tmp.path, 'warm.sqlite')
		const warmKey = join(tmp.path, 'warm.key')
		const warmGuard = new SealGuard({ database: warmDb, key: warmKey, windows: [8] })
		disposers.push(() => warmGuard.close())
		warmGuard.build({ sealed: [sealedPath], ledgers: [] })
		expect(warmGuard.snapshot().records).toBeGreaterThan(0)
		expect(() => warmGuard.ledgers([])).not.toThrow()

		mkdirSync(scratchTarget, { recursive: true })
		rmSync(warmKey, { force: true })
		symlinkSync(scratchTarget, warmKey, SYMLINK_DIR_TYPE)
		rmSync(scratchTarget, { recursive: true, force: true })
		expect(() => warmGuard.ledgers([])).toThrow(/Refused symlinked/i)
		rmSync(warmKey, { recursive: true, force: true })
		expect(() => warmGuard.ledgers([])).toThrow(/Seal HMAC key missing/i)

		// Stage 3 R20: blank and control-char paths reject as ARGUMENT across SealGuard paths
		for (const invalidPath of ['', '   ', `bad\0db`, 'bad\ndb', 'bad\u0085db']) {
			expect(() => new SealGuard({ database: invalidPath })).toThrow(
				/resolveOptions:.*must be a valid option|non-empty|control characters|Invalid/i,
			)
			expect(
				() => new SealGuard({ database: join(tmp.path, 'ok-seal.sqlite'), key: invalidPath }),
			).toThrow(/resolveOptions:.*must be a valid option|non-empty|control characters|Invalid/i)
			expect(() => warmGuard.build({ sealed: [invalidPath] })).toThrow(
				/non-empty|control characters|Invalid/i,
			)
			expect(() => warmGuard.guard(invalidPath)).toThrow(/non-empty|control characters|Invalid/i)
		}

		// Namespaced 4-word Bloom prefixing detects 8-word shingles, 4-7 word entities, multi-tickers, and short windows: [3]
		const shortWinFile = join(tmp.path, 'short-window-sealed.json')
		writeFileSync(
			shortWinFile,
			JSON.stringify([
				{ text: 'alpha beta gamma delta epsilon zeta eta theta iota' },
				{ text: 'short four word phrase' },
			]),
			'utf8',
		)
		const shortWinGuard = new SealGuard({
			database: join(tmp.path, 'short-win.sqlite'),
			key: join(tmp.path, 'short-win.key'),
			windows: [3, 8],
		})
		disposers.push(() => shortWinGuard.close())
		shortWinGuard.build({
			sealed: [shortWinFile],
			tickers: ['Booking Holdings'],
			ledgers: [],
		})
		expect(
			shortWinGuard.scan('prefix alpha beta gamma delta epsilon zeta eta theta suffix').match,
		).toBe('shingle_hmac')
		expect(shortWinGuard.scan('unrelated alpha beta gamma tail').match).toBe('shingle_hmac')
		expect(shortWinGuard.scan('Mentions Booking Holdings revenue').match).toBe('entity_hmac')
		expect(shortWinGuard.scan('completely disjoint fiscal prose without matches').clean).toBe(true)

		const defaultWinGuard = new SealGuard({
			database: join(tmp.path, 'default-win.sqlite'),
			key: join(tmp.path, 'default-win.key'),
		})
		disposers.push(() => defaultWinGuard.close())
		defaultWinGuard.build({
			sealed: [shortWinFile],
			tickers: ['Booking Holdings'],
			ledgers: [],
		})
		expect(defaultWinGuard.scan('prefix short four word phrase suffix').match).toBe('entity_hmac')
		expect(defaultWinGuard.scan('completely disjoint fiscal prose without matches').clean).toBe(
			true,
		)

		// Throttled recheck skips per-scan stat churn while snapshot/guard still verify immediately
		expect(
			() => new SealGuard({ database: join(tmp.path, 'bad-recheck.sqlite'), recheck: -1 }),
		).toThrow(/resolveOptions:.*recheck/i)
		const cachedGuard = new SealGuard({
			database: join(tmp.path, 'default-win.sqlite'),
			key: join(tmp.path, 'default-win.key'),
			recheck: 60_000,
		})
		disposers.push(() => cachedGuard.close())
		expect(cachedGuard.snapshot().records).toBeGreaterThan(0)
		expect(cachedGuard.scan('prefix short four word phrase suffix').match).toBe('entity_hmac')
		expect(cachedGuard.scan('completely disjoint fiscal prose without matches').clean).toBe(true)
	})

	it('strips closed-domain protocol boilerplate without weakening real leak, open-schema, or ticker detection', () => {
		const tmp = createScratch({ prefix: 'foundry-seal-boilerplate-' })
		disposers.push(() => tmp.destroy())

		const schemaLine =
			'Schema: {"abstain":boolean,"serial":number|null,"score":number|null,"collateral":boolean|null}'
		const fieldsLine =
			'Fields: score=Credit score (points), collateral=Verified collateral (true if present/confirmed, false if absent/negated)'
		const closedPrompt = [
			'<|bos|>' + schemaLine,
			fieldsLine,
			'Document 1: Quarterly credit inspection log.',
			'Reviewed at the counter on 2026-10-17.',
			'Record:',
		].join('\n')
		const closedAbstainComp =
			'Check: score 650 700 differ\n{"abstain":true,"reason":"conflict"}<|eos|>'
		const programAbstainComp =
			'{"op":"divide","operands":[100,25],"answer":4,"abstain":true,"reason":"conflict"}<|eos|>'
		const commitComp = '{"abstain":false,"serial":7250043}<|eos|>'
		const openSchemaLine =
			'Schema: zorquix_flow=num, lieheek_scale=num, vonoul_state=enum(east|west|polar)'
		const heldPassage = 'Alpha beta gamma delta epsilon zeta eta theta secret holdout window'

		// 1. Newly built vault skips closed-domain boilerplate while indexing held passages & open-schema lines
		const sealedNew = join(tmp.path, 'sealed-new.ndjson')
		writeFileSync(
			sealedNew,
			[
				JSON.stringify({ prompt: closedPrompt, completion: closedAbstainComp }),
				JSON.stringify({ text: `${openSchemaLine}\n${heldPassage}` }),
			].join('\n') + '\n',
			'utf8',
		)
		const newGuard = new SealGuard({
			database: join(tmp.path, 'seal-new.sqlite'),
			key: join(tmp.path, 'seal-new.key'),
			windows: [8],
		})
		disposers.push(() => newGuard.close())
		newGuard.build({ sealed: [sealedNew], tickers: ['NVDA'], ledgers: [] })

		const freshClosedPrompt = [
			'<|bos|>' + schemaLine,
			fieldsLine,
			'Document 1: Fresh sovereign loan schedule notice.',
			'Stamped by intake counter on 2026-11-04.',
			'Record:',
		].join('\n')
		expect(newGuard.scan(freshClosedPrompt).clean).toBe(true)
		expect(newGuard.scan(closedAbstainComp).clean).toBe(true)
		expect(newGuard.scan(programAbstainComp).clean).toBe(true)
		expect(newGuard.scan(`${freshClosedPrompt}\n${commitComp}`).clean).toBe(true)

		expect(newGuard.scan(`Document 1: ${heldPassage}`).clean).toBe(false)
		expect(newGuard.scan(openSchemaLine).clean).toBe(false)
		expect(
			newGuard.scan(`Fields: secret ${heldPassage} inside malformed glossary header`).clean,
		).toBe(false)
		expect(newGuard.scan(`Schema: {"secret":"${heldPassage}"}`).clean).toBe(false)
		expect(newGuard.scan(`Check: ${heldPassage}`).clean).toBe(false)
		expect(newGuard.scan('{"abstain":true,"reason":"NVDA"}').clean).toBe(false)
		expect(
			newGuard.scan(`{"note":"${heldPassage}","abstain":true,"reason":"conflict"}`).clean,
		).toBe(false)
		expect(newGuard.scan(stripSealBoilerplate(`${closedPrompt}\n${commitComp}`)).clean).toBe(false)
		expect(newGuard.scan(stripSealBoilerplate(`${freshClosedPrompt}\n${commitComp}`)).clean).toBe(
			true,
		)

		// 2. Simulated legacy vault containing indexed boilerplate words passes closed-domain boilerplate cleanly while still catching split leaks
		const legacyFile = join(tmp.path, 'legacy-vault.txt')
		const legacySafeWords = [
			'schema abstain boolean serial number null collateral',
			'fields score credit score points verified collateral true if present',
			'abstain true reason conflict',
			'on 2026 10 17 record abstain false serial',
		]
		writeFileSync(legacyFile, [...legacySafeWords, heldPassage].join('\n') + '\n', 'utf8')
		const legacyGuard = new SealGuard({
			database: join(tmp.path, 'legacy-seal.sqlite'),
			key: join(tmp.path, 'legacy.key'),
			windows: [8],
		})
		disposers.push(() => legacyGuard.close())
		// Build vault directly without pre-stripping only applies when plain tokens don't match stripSealBoilerplate
		legacyGuard.build({ sealed: [legacyFile], tickers: ['NVDA'], ledgers: [] })
		expect(legacyGuard.scan(freshClosedPrompt).clean).toBe(true)
		expect(legacyGuard.scan(closedAbstainComp).clean).toBe(true)
		expect(legacyGuard.scan(programAbstainComp).clean).toBe(true)
		expect(
			legacyGuard.scan(
				'Reviewed at the counter on 2026-10-17.\nRecord:\n{"abstain":false,"serial":7250043}',
			).clean,
		).toBe(true)
		expect(
			legacyGuard.scan(
				'Alpha beta gamma delta\nRecord:\nepsilon zeta eta theta secret holdout window',
			).clean,
		).toBe(false)
		expect(matchesSealBoilerplateLine(schemaLine)).toBe(true)
		expect(matchesSealBoilerplateLine(openSchemaLine)).toBe(false)

		// Closed-domain all-null abstain JSON (>96 chars) and Verdict lines strip cleanly without allowing smuggling
		const wideNullAbstain =
			'Check: area 2774 2274 differ\n{"abstain":true,"serial":null,"reference":null,"area":null,"noise":null,"hours":null,"district":null,"bonded":null}\nVerdict: abstain<|eos|>'
		expect(matchesSealBoilerplateLine('Verdict: met')).toBe(true)
		expect(matchesSealBoilerplateLine('Verdict: unmet')).toBe(true)
		expect(matchesSealBoilerplateLine('Verdict: abstain')).toBe(true)
		expect(matchesSealBoilerplateLine(`Verdict: ${heldPassage}`)).toBe(false)
		expect(stripSealBoilerplate(wideNullAbstain)).toBe('')
		expect(newGuard.scan(wideNullAbstain).clean).toBe(true)
		expect(legacyGuard.scan(wideNullAbstain).clean).toBe(true)
		expect(legacyGuard.scan(`${commitComp}\nVerdict: met<|eos|>`).clean).toBe(true)
		expect(newGuard.scan('{"abstain":true,"NVDA":null}').clean).toBe(false)
		expect(matchesSealBoilerplateLine('{"abstain":true,"serial":7250043}')).toBe(false)
		expect(matchesSealBoilerplateLine('{"abstain":true,"bonded":true}')).toBe(false)
		expect(matchesSealBoilerplateLine(`{"abstain":true,"note":"${heldPassage}"}`)).toBe(false)
	})
})
