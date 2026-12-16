import type { Digest } from '@orkestrel/infer'
import type { SQLiteDatabaseInterface } from '@orkestrel/sqlite'
import type {
	SealBuildInput,
	SealCheckResult,
	SealGuardInterface,
	SealGuardOptions,
	SealSnapshot,
} from '../types.js'
import {
	arrayOf,
	defaultOption,
	isArray,
	isRecord,
	isRegExp,
	isString,
	optionalOption,
	optionFaultToError,
	parseJSON,
	requiredOption,
	resolveOptions,
} from '@orkestrel/contract'
import { createSQLiteDatabase } from '@orkestrel/sqlite'
import { extractNormalizedWords } from '@orkestrel/train'
import { createHash, randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, resolve } from 'node:path'
import { FOUNDRY_LOOK_LIMIT, FOUNDRY_ZERO_DIGEST, FoundryError } from '@src/core'
import { DEFAULT_FORBIDDEN_EXPORT_PATTERNS } from '../constants.js'
import {
	collectSealedFileTexts,
	computeFileDigestSync,
	computeKeyedHmac,
	createEmptySealBloom,
	initializeSealVaultSchema,
	matchesSealBloomBit,
	readSQLiteNumber,
	readSQLiteString,
	setSealBloomBit,
} from '../helpers.js'
import { isSealWindowWidth } from '../validators.js'

/**
 * Maintains the local cryptographic `seal-exclusions.sqlite` vault and enforces zero-export guards.
 */
export class SealGuard implements SealGuardInterface {
	readonly #dbPath: string
	readonly #keyPath: string
	readonly #patterns: readonly RegExp[]
	readonly #windows: readonly number[]
	readonly #state: {
		db: SQLiteDatabaseInterface | undefined
		key: Uint8Array | undefined
		digest: Digest
		cache:
			| {
					readonly key: Uint8Array
					readonly bloom: Uint8Array
					readonly minWindow: number
					readonly exactHmacs: ReadonlySet<string>
					readonly shingleHmacs: ReadonlyMap<number, ReadonlySet<string>>
					readonly entityHmacs: ReadonlySet<string>
			  }
			| undefined
	} = { db: undefined, key: undefined, digest: FOUNDRY_ZERO_DIGEST, cache: undefined }

	/** Creates a local cryptographic `SealGuard` backed by `seal-exclusions.sqlite` and a secret HMAC key. */
	constructor(options: SealGuardOptions) {
		const resolved = resolveOptions(
			options,
			{
				database: requiredOption(isString),
				key: optionalOption(isString),
				patterns: defaultOption(arrayOf(isRegExp), DEFAULT_FORBIDDEN_EXPORT_PATTERNS),
				windows: defaultOption(arrayOf(isSealWindowWidth), [8, 13]),
			},
			{
				door: 'SealGuard',
				refuse: (fault) =>
					new FoundryError(optionFaultToError(fault).message, {
						code: 'SEAL',
						context: { key: fault.key, reason: fault.reason },
					}),
			},
		)
		this.#dbPath = resolve(resolved.database)
		this.#keyPath =
			resolved.key !== undefined
				? resolve(resolved.key)
				: resolve(dirname(this.#dbPath), 'seal.key')
		this.#patterns = resolved.patterns
		this.#windows = resolved.windows
	}

	/** Returns the active seal index digest computed across all registered sealed suites and ledgers. */
	get digest(): Digest {
		const snap = this.snapshot()
		return snap.digest
	}

	/** Hashes sealed suites, word windows, FinQA entities, and look ledgers into `seal-exclusions.sqlite`. */
	build(input: SealBuildInput): SealSnapshot {
		if (!isArray(input.sealed) || input.sealed.length === 0) {
			throw new FoundryError('SealGuard.build() requires at least one sealed file.', {
				code: 'SEAL',
			})
		}
		const dbDir = dirname(this.#dbPath)
		if (!existsSync(dbDir)) mkdirSync(dbDir, { recursive: true })
		const keyDir = dirname(this.#keyPath)
		if (!existsSync(keyDir)) mkdirSync(keyDir, { recursive: true })

		if (!existsSync(this.#keyPath)) {
			const secret = randomBytes(32)
			writeFileSync(this.#keyPath, secret)
			try {
				chmodSync(this.#keyPath, 0o600)
			} catch {
				// Ignore platform chmod limitations
			}
		}
		const keyBytes = new Uint8Array(readFileSync(this.#keyPath))
		if (keyBytes.length < 16) {
			throw new FoundryError(`Seal HMAC key at "${this.#keyPath}" is shorter than 16 bytes.`, {
				code: 'SEAL',
			})
		}
		this.#state.key = keyBytes
		this.#state.cache = undefined

		this.close()
		const db = createSQLiteDatabase({ path: this.#dbPath, timeout: 5000, foreignKeys: true })
		db.connect()
		db.pragma('journal_mode', 'WAL')
		initializeSealVaultSchema(db)

		const ledgerMap = this.ledgers(input.ledgers ?? [])
		const sortedSealed = [...input.sealed].map((p) => resolve(p)).sort()
		const fileDigestPairs: string[] = []
		const recordHmacSet = new Set<string>()
		const shingleHmacs = new Map<number, Set<string>>()
		for (const width of this.#windows) {
			shingleHmacs.set(width, new Set())
		}
		const entityHmacSet = new Set<string>()
		const bloom = createEmptySealBloom()

		for (const filePath of sortedSealed) {
			if (!existsSync(filePath)) {
				throw new FoundryError(`Sealed file missing at "${filePath}".`, {
					code: 'SEAL',
					context: { path: filePath },
				})
			}
			const fileDigest = computeFileDigestSync(filePath)
			fileDigestPairs.push(fileDigest)
			const texts = collectSealedFileTexts(filePath)
			for (const entryText of texts) {
				const words = extractNormalizedWords(entryText)
				if (words.length === 0) continue
				recordHmacSet.add(computeKeyedHmac(keyBytes, words.join(' ')))
				for (const width of this.#windows) {
					const targetSet = shingleHmacs.get(width)
					if (targetSet === undefined || words.length < width) continue
					for (let offset = 0; offset <= words.length - width; offset += 1) {
						const first = words[offset] ?? ''
						const second = words[offset + 1] ?? ''
						setSealBloomBit(bloom, keyBytes, first, second)
						targetSet.add(computeKeyedHmac(keyBytes, words.slice(offset, offset + width).join(' ')))
					}
				}
			}
		}

		for (const rawTicker of input.tickers ?? []) {
			const cleanTicker = rawTicker.trim().toUpperCase()
			if (cleanTicker.length >= 2) {
				entityHmacSet.add(computeKeyedHmac(keyBytes, `entity:${cleanTicker}`))
			}
		}

		const indexHasher = createHash('sha256')
		indexHasher.update(`files:${fileDigestPairs.join(',')}\n`)
		for (const [k, v] of Object.entries(ledgerMap).sort(([a], [b]) => a.localeCompare(b))) {
			indexHasher.update(`ledger:${k}=${v ?? ''}\n`)
		}
		indexHasher.update(
			`windows:${this.#windows.join(',')}\nentities:${String(entityHmacSet.size)}\n`,
		)
		const sealDigest = indexHasher.digest('hex')
		const created = new Date().toISOString()

		const counts = {
			files: fileDigestPairs.length,
			records: recordHmacSet.size,
			shingles: 0,
			entities: entityHmacSet.size,
		}
		for (const s of shingleHmacs.values()) counts.shingles += s.size

		db.transact(() => {
			db.execute('DELETE FROM sealed_file_digests;')
			db.execute('DELETE FROM sealed_record_hmacs;')
			db.execute('DELETE FROM sealed_shingle_hmacs;')
			db.execute('DELETE FROM sealed_entity_hmacs;')
			db.execute('DELETE FROM seal_snapshot;')

			const insFile = db.prepare('INSERT OR IGNORE INTO sealed_file_digests (sha256) VALUES (?)')
			for (const sha of fileDigestPairs) insFile.execute([sha])

			const insRec = db.prepare('INSERT OR IGNORE INTO sealed_record_hmacs (hmac) VALUES (?)')
			for (const h of recordHmacSet) insRec.execute([h])

			const insShingle = db.prepare(
				'INSERT OR IGNORE INTO sealed_shingle_hmacs (window_size, hmac) VALUES (?, ?)',
			)
			for (const [width, set] of shingleHmacs.entries()) {
				for (const h of set) insShingle.execute([width, h])
			}

			const insEnt = db.prepare('INSERT OR IGNORE INTO sealed_entity_hmacs (hmac) VALUES (?)')
			for (const h of entityHmacSet) insEnt.execute([h])

			db.prepare(
				'INSERT INTO seal_snapshot (id, digest, created, files, records, shingles, entities, ledgers_json, bloom) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?)',
			).execute([
				sealDigest,
				created,
				counts.files,
				counts.records,
				counts.shingles,
				counts.entities,
				JSON.stringify(ledgerMap),
				bloom,
			])
		})

		this.#state.db = db
		this.#state.digest = sealDigest
		return Object.freeze({
			digest: sealDigest,
			created,
			files: counts.files,
			records: counts.records,
			shingles: counts.shingles,
			entities: counts.entities,
			ledgers: ledgerMap,
		})
	}

	/** Reads the persisted local exclusion snapshot summary without exposing sealed content. */
	snapshot(): SealSnapshot {
		const db = this.#ensureReadDb()
		const row = db
			.prepare(
				'SELECT digest, created, files, records, shingles, entities, ledgers_json FROM seal_snapshot WHERE id = 1',
			)
			.get()
		if (row === undefined) {
			throw new FoundryError(
				`Seal vault "${this.#dbPath}" has not been built; run foundry seal first.`,
				{ code: 'SEAL' },
			)
		}
		const ledgersParsed = parseJSON(readSQLiteString(row, 'ledgers_json'))
		const ledgersOut: Record<string, string | undefined> = {}
		if (isRecord(ledgersParsed)) {
			for (const [k, v] of Object.entries(ledgersParsed)) {
				if (isString(v)) ledgersOut[k] = v
			}
		}
		const digest = readSQLiteString(row, 'digest')
		this.#state.digest = digest
		return Object.freeze({
			digest,
			created: readSQLiteString(row, 'created'),
			files: readSQLiteNumber(row, 'files'),
			records: readSQLiteNumber(row, 'records'),
			shingles: readSQLiteNumber(row, 'shingles'),
			entities: readSQLiteNumber(row, 'entities'),
			ledgers: Object.freeze(ledgersOut),
		})
	}

	/** Refuses sealed file paths, look ledgers, and any file matching a registered sealed SHA-256 digest. */
	guard(targetPath: string): void {
		const resolved = resolve(targetPath)
		const base = basename(resolved)
		const normalized = resolved.replaceAll('\\', '/')
		for (const pattern of this.#patterns) {
			pattern.lastIndex = 0
			if (pattern.test(base) || pattern.test(normalized)) {
				throw new FoundryError(
					`Refused restricted path "${targetPath}": non-sovereign or sealed paths cannot leave local storage.`,
					{ code: 'SEAL', context: { path: targetPath, reason: 'path' } },
				)
			}
		}
		if (existsSync(resolved)) {
			const db = this.#ensureReadDb()
			const digest = computeFileDigestSync(resolved)
			const hit = db
				.prepare('SELECT 1 AS hit FROM sealed_file_digests WHERE sha256 = ?')
				.get([digest])
			if (hit !== undefined) {
				throw new FoundryError(
					`Refused sealed file "${targetPath}" whose SHA-256 digest matches the local seal vault.`,
					{ code: 'SEAL', context: { path: targetPath, digest, reason: 'file_digest' } },
				)
			}
		}
	}

	/** Scans candidate text using the 2-stage keyed prefix Bloom filter and in-memory HMAC sets. */
	scan(candidate: string): SealCheckResult {
		const cache = this.#ensureCache()
		const words = extractNormalizedWords(candidate)
		if (words.length > 0) {
			const exactHmac = computeKeyedHmac(cache.key, words.join(' '))
			if (cache.exactHmacs.has(exactHmac)) {
				return Object.freeze({
					clean: false,
					match: 'exact_hmac',
					detail: 'exact normalized match',
				})
			}

			for (let offset = 0; offset <= words.length - cache.minWindow; offset += 1) {
				const first = words[offset] ?? ''
				const second = words[offset + 1] ?? ''
				if (!matchesSealBloomBit(cache.bloom, cache.key, first, second)) {
					continue
				}
				for (const width of this.#windows) {
					if (offset + width > words.length) continue
					const widthSet = cache.shingleHmacs.get(width)
					if (widthSet === undefined || widthSet.size === 0) continue
					const wHmac = computeKeyedHmac(cache.key, words.slice(offset, offset + width).join(' '))
					if (widthSet.has(wHmac)) {
						return Object.freeze({
							clean: false,
							match: 'shingle_hmac',
							detail: `${String(width)}-word window match`,
						})
					}
				}
			}
		}

		if (cache.entityHmacs.size > 0) {
			const tokens = candidate.match(/\b[A-Z]{2,6}\b/gu) ?? []
			const seenTickers = new Set<string>()
			for (const token of tokens) {
				if (seenTickers.has(token)) continue
				seenTickers.add(token)
				const entHmac = computeKeyedHmac(cache.key, `entity:${token}`)
				if (cache.entityHmacs.has(entHmac)) {
					return Object.freeze({
						clean: false,
						match: 'entity_hmac',
						detail: 'sealed entity match',
					})
				}
			}
		}

		return Object.freeze({ clean: true })
	}

	/** Validates sealed look ledgers and asserts hash stability against an earlier snapshot. */
	ledgers(
		paths: readonly string[] = [],
		before?: Readonly<Record<string, string | undefined>>,
	): Readonly<Record<string, string | undefined>> {
		const out: Record<string, string | undefined> = {}
		for (const itemPath of paths) {
			const full = resolve(itemPath)
			if (!existsSync(full)) {
				if (before !== undefined && before[itemPath] !== undefined) {
					throw new FoundryError(`Sealed look ledger disappeared during run at "${itemPath}".`, {
						code: 'LOOK',
						context: { ledger: itemPath },
					})
				}
				out[itemPath] = undefined
				continue
			}
			const raw = readFileSync(full, 'utf8')
			const parsed = parseJSON(raw)
			if (!isArray(parsed) || parsed.length > FOUNDRY_LOOK_LIMIT) {
				throw new FoundryError(
					`Sealed look ledger exceeded limit ${FOUNDRY_LOOK_LIMIT} or is malformed at "${itemPath}".`,
					{ code: 'LOOK', context: { ledger: itemPath, limit: FOUNDRY_LOOK_LIMIT } },
				)
			}
			const hash = createHash('sha256').update(raw, 'utf8').digest('hex')
			if (before !== undefined && before[itemPath] !== hash) {
				throw new FoundryError(`Sealed look ledger mutated during run at "${itemPath}".`, {
					code: 'LOOK',
					context: { ledger: itemPath },
				})
			}
			out[itemPath] = hash
		}
		return Object.freeze(out)
	}

	/** Releases open SQLite handles and in-memory seal caches. */
	close(): void {
		if (this.#state.db !== undefined) {
			this.#state.db.close()
			this.#state.db = undefined
		}
		this.#state.cache = undefined
	}

	#ensureReadDb(): SQLiteDatabaseInterface {
		if (this.#state.db !== undefined) return this.#state.db
		if (!existsSync(this.#dbPath)) {
			throw new FoundryError(`Seal vault not found at "${this.#dbPath}".`, { code: 'SEAL' })
		}
		const db = createSQLiteDatabase({ path: this.#dbPath, readonly: true, timeout: 5000 })
		db.connect()
		initializeSealVaultSchema(db)
		this.#state.db = db
		return db
	}

	#ensureKey(): Uint8Array {
		if (this.#state.key !== undefined) return this.#state.key
		if (!existsSync(this.#keyPath)) {
			throw new FoundryError(`Seal HMAC key missing at "${this.#keyPath}".`, { code: 'SEAL' })
		}
		const key = new Uint8Array(readFileSync(this.#keyPath))
		if (key.length < 16) {
			throw new FoundryError(`Seal HMAC key invalid at "${this.#keyPath}".`, { code: 'SEAL' })
		}
		this.#state.key = key
		return key
	}

	#ensureCache(): {
		readonly key: Uint8Array
		readonly bloom: Uint8Array
		readonly minWindow: number
		readonly exactHmacs: ReadonlySet<string>
		readonly shingleHmacs: ReadonlyMap<number, ReadonlySet<string>>
		readonly entityHmacs: ReadonlySet<string>
	} {
		if (this.#state.cache !== undefined) return this.#state.cache
		const db = this.#ensureReadDb()
		const key = this.#ensureKey()
		const snapRow = db.prepare('SELECT records, bloom FROM seal_snapshot WHERE id = 1').get()
		if (snapRow === undefined || readSQLiteNumber(snapRow, 'records') === 0) {
			throw new FoundryError('Seal vault has zero registered records; refusing fail-open scan.', {
				code: 'SEAL',
			})
		}
		const bloomRaw = snapRow['bloom']
		const bloom =
			bloomRaw instanceof Uint8Array && bloomRaw.length > 1 ? bloomRaw : createEmptySealBloom()

		const exactHmacs = new Set<string>()
		for (const row of db.prepare('SELECT hmac FROM sealed_record_hmacs').iterate()) {
			const h = readSQLiteString(row, 'hmac')
			if (h.length === 64) exactHmacs.add(h)
		}

		const shingleHmacs = new Map<number, Set<string>>()
		for (const w of this.#windows) shingleHmacs.set(w, new Set())
		for (const row of db.prepare('SELECT window_size, hmac FROM sealed_shingle_hmacs').iterate()) {
			const w = readSQLiteNumber(row, 'window_size')
			const h = readSQLiteString(row, 'hmac')
			const target = shingleHmacs.get(w)
			if (target !== undefined && h.length === 64) target.add(h)
		}

		const entityHmacs = new Set<string>()
		for (const row of db.prepare('SELECT hmac FROM sealed_entity_hmacs').iterate()) {
			const h = readSQLiteString(row, 'hmac')
			if (h.length === 64) entityHmacs.add(h)
		}

		const minWindow = Math.min(...this.#windows)
		const cache = {
			key,
			bloom,
			minWindow,
			exactHmacs,
			shingleHmacs,
			entityHmacs,
		}
		this.#state.cache = cache
		return cache
	}
}
