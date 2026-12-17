import type { Digest } from '@orkestrel/infer'
import type { SQLiteDatabaseInterface } from '@orkestrel/sqlite'
import type {
	SealBuildInput,
	SealCheckResult,
	SealGuardCache,
	SealGuardInterface,
	SealGuardOptions,
	SealSnapshot,
} from '../types.js'
import {
	attempt,
	arrayOf,
	defaultOption,
	isArray,
	isRecord,
	isRegExp,
	isString,
	isSuccess,
	optionalOption,
	optionFaultToError,
	parseJSON,
	requiredOption,
	resolveOptions,
} from '@orkestrel/contract'
import { createSQLiteDatabase } from '@orkestrel/sqlite'
import { extractNormalizedWords } from '@orkestrel/train'
import { createHash, createHmac, randomBytes } from 'node:crypto'
import {
	chmodSync,
	existsSync,
	lstatSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	statSync,
	writeFileSync,
} from 'node:fs'
import { basename, dirname, parse, relative, resolve } from 'node:path'
import { FOUNDRY_LOOK_LIMIT, FOUNDRY_ZERO_DIGEST, FoundryError } from '@src/core'
import {
	DEFAULT_FORBIDDEN_EXPORT_PATTERNS,
	DEFAULT_SEAL_BLOOM_BYTES,
	DEFAULT_SEAL_KEY_CHECK_LABEL,
	DEFAULT_SEAL_LEDGERS,
	DEFAULT_SEAL_MAX_ENTITY_WORDS,
	DEFAULT_SEAL_NORMALIZER_VERSION,
} from '../constants.js'
import {
	buildEmptySealBloom,
	collectSealedFileTexts,
	computeFileDigestSync,
	computeKeyedBufferHmac,
	computeKeyedHmac,
	deriveSealBloomSeeds,
	extractSealEntityCandidates,
	findNearestExistingAncestor,
	foldSealTypography,
	initializeSealVaultSchema,
	matchesSealBloomBit,
	normalizeSealEntity,
	readSQLiteNumber,
	readSQLiteString,
	resolveSymlinkChain,
	setSealBloomBit,
	verifySealVaultSchema,
} from '../helpers.js'
import { isSealWindowWidth } from '../validators.js'

/**
 * Maintains the local cryptographic `seal-exclusions.sqlite` vault and enforces zero-export guards.
 *
 * @example
 * ```ts
 * import { SealGuard } from './SealGuard.js'
 *
 * const guard = new SealGuard({ database: '/tmp/seal-exclusions.sqlite' })
 * guard.close()
 * ```
 */
export class SealGuard implements SealGuardInterface {
	readonly #dbPath: string
	readonly #keyPath: string
	readonly #patterns: readonly RegExp[]
	readonly #windows: readonly number[]
	#db: SQLiteDatabaseInterface | undefined = undefined
	#key: Uint8Array | undefined = undefined
	#digest: Digest = FOUNDRY_ZERO_DIGEST
	#cache: SealGuardCache | undefined = undefined

	/** Creates a local cryptographic guard backed by an exclusion SQLite vault and secret key. */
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
		if (resolved.windows.length === 0) {
			throw new FoundryError('SealGuard requires at least one positive shingle window width.', {
				code: 'SEAL',
			})
		}
		this.#dbPath = resolve(resolved.database)
		this.#keyPath =
			resolved.key !== undefined
				? resolve(resolved.key)
				: resolve(dirname(this.#dbPath), 'seal.key')
		this.#patterns = resolved.patterns
		this.#windows = Object.freeze([...new Set(resolved.windows)].sort((a, b) => a - b))
	}

	/** Exposes the active cryptographic seal index digest computed over suites, entities, and ledgers. */
	get digest(): Digest {
		const snap = this.snapshot()
		return snap.digest || this.#digest
	}

	/** Hashes sealed suites, word windows, entities, and look ledgers into the SQLite exclusion vault. */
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
			writeFileSync(this.#keyPath, secret, { mode: 0o600 })
		}
		const chmodOutcome = attempt(() => chmodSync(this.#keyPath, 0o600))
		if (!chmodOutcome.success) {
			const message =
				chmodOutcome.error instanceof Error
					? chmodOutcome.error.message
					: String(chmodOutcome.error)
			if (process.platform !== 'win32') {
				throw new FoundryError(
					`Unable to enforce 0600 permissions on seal HMAC key "${this.#keyPath}": ${message}`,
					{ code: 'SEAL', cause: chmodOutcome.error },
				)
			}
			process.stderr.write(
				`Foundry warning: unable to restrict permissions on "${this.#keyPath}": ${message}\n`,
			)
		}
		const keyBytes = new Uint8Array(readFileSync(this.#keyPath))
		if (keyBytes.length < 16) {
			throw new FoundryError(`Seal HMAC key at "${this.#keyPath}" is shorter than 16 bytes.`, {
				code: 'SEAL',
			})
		}
		this.close()
		this.#key = keyBytes
		this.#cache = undefined
		const db = createSQLiteDatabase({ path: this.#dbPath, timeout: 5000, foreignKeys: true })
		try {
			db.connect()
			db.pragma('journal_mode', 'WAL')
			initializeSealVaultSchema(db)

			const explicitLedgers =
				input.ledgers === undefined ? new Set<string>() : new Set(input.ledgers)
			const ledgerMap = this.#hashLedgers(
				input.ledgers ?? DEFAULT_SEAL_LEDGERS,
				undefined,
				explicitLedgers,
			)
			const sortedSealed = [...input.sealed].map((p) => resolve(p)).sort()
			const fileDigestPairs: string[] = []
			const recordHmacSet = new Set<string>()
			const shingleHmacs = new Map<number, Set<string>>()
			for (const width of this.#windows) {
				shingleHmacs.set(width, new Set())
			}
			const entityHmacSet = new Set<string>()
			const bloom = buildEmptySealBloom()
			const bloomSeeds = deriveSealBloomSeeds(keyBytes)

			const minWindow = Math.min(...this.#windows)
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
				const rawText = new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(filePath))
				const rawWords = extractNormalizedWords(foldSealTypography(rawText))
				const wordLists = texts
					.map((entryText) => extractNormalizedWords(foldSealTypography(entryText)))
					.filter((words) => words.length > 0)
				const hasSubstringProtection = wordLists.some(
					(words) =>
						words.length >= minWindow ||
						(words.length >= 4 && words.length <= DEFAULT_SEAL_MAX_ENTITY_WORDS),
				)
				if (wordLists.length === 0 || (rawWords.length >= minWindow && !hasSubstringProtection)) {
					throw new FoundryError(
						`Sealed file "${filePath}" produced zero extractable shingles or phrases despite having ${String(rawWords.length)} words.`,
						{ code: 'SEAL', context: { path: filePath } },
					)
				}
				for (const words of wordLists) {
					recordHmacSet.add(computeKeyedHmac(keyBytes, words.join(' ')))
					if (
						words.length >= 4 &&
						words.length < minWindow &&
						words.length <= DEFAULT_SEAL_MAX_ENTITY_WORDS
					) {
						setSealBloomBit(bloom, bloomSeeds, words[0] ?? '', words[1] ?? '')
						entityHmacSet.add(computeKeyedHmac(keyBytes, `entity:${words.join(' ')}`))
					}
					for (const width of this.#windows) {
						const targetSet = shingleHmacs.get(width)
						if (targetSet === undefined || words.length < width) continue
						for (let offset = 0; offset <= words.length - width; offset += 1) {
							const first = words[offset] ?? ''
							const second = words[offset + 1] ?? ''
							setSealBloomBit(bloom, bloomSeeds, first, second)
							targetSet.add(
								computeKeyedHmac(keyBytes, words.slice(offset, offset + width).join(' ')),
							)
						}
					}
				}
			}

			for (const rawTicker of input.tickers ?? []) {
				const normalizedEntity = normalizeSealEntity(rawTicker)
				if (normalizedEntity.length === 0) continue
				if (
					!extractSealEntityCandidates(rawTicker, DEFAULT_SEAL_MAX_ENTITY_WORDS).includes(
						normalizedEntity,
					)
				) {
					throw new FoundryError(
						`Sealed ticker/entity "${rawTicker}" cannot be matched under scan entity bounds.`,
						{ code: 'SEAL', context: { entity: rawTicker } },
					)
				}
				const entityWords = normalizedEntity.split(' ')
				if (entityWords.length >= 2) {
					setSealBloomBit(bloom, bloomSeeds, entityWords[0] ?? '', entityWords[1] ?? '')
					setSealBloomBit(bloom, bloomSeeds, '__mode__', 'multi_ticker')
				} else {
					setSealBloomBit(bloom, bloomSeeds, '__ent__', normalizedEntity)
					setSealBloomBit(bloom, bloomSeeds, '__mode__', 'single_entity')
				}
				entityHmacSet.add(computeKeyedHmac(keyBytes, `entity:${normalizedEntity}`))
			}

			const keyCheckHmac = computeKeyedHmac(keyBytes, DEFAULT_SEAL_KEY_CHECK_LABEL)
			const bloomHmac = computeKeyedBufferHmac(keyBytes, bloom)
			const sortedFileDigests = [...new Set(fileDigestPairs)].sort()
			const sortedRecordHmacs = [...recordHmacSet].sort()
			const sortedEntityHmacs = [...entityHmacSet].sort()
			const indexHasher = createHmac('sha256', keyBytes)
			indexHasher.update(`normalizer:${String(DEFAULT_SEAL_NORMALIZER_VERSION)}\n`)
			indexHasher.update(`bloom_bytes:${String(bloom.length)}\n`)
			indexHasher.update(`bloom_hmac:${bloomHmac}\n`)
			indexHasher.update(`key_check:${keyCheckHmac}\n`)
			indexHasher.update(`windows:${this.#windows.join(',')}\n`)
			indexHasher.update(`files:${sortedFileDigests.join(',')}\n`)
			for (const recHmac of sortedRecordHmacs) {
				indexHasher.update(`record:${recHmac}\n`)
			}
			for (const width of this.#windows) {
				const sortedShingles = [...(shingleHmacs.get(width) ?? [])].sort()
				for (const shHmac of sortedShingles) {
					indexHasher.update(`shingle:${String(width)}:${shHmac}\n`)
				}
			}
			for (const entHmac of sortedEntityHmacs) {
				indexHasher.update(`entity:${entHmac}\n`)
			}
			for (const [k, v] of Object.entries(ledgerMap).sort(([a], [b]) =>
				a < b ? -1 : a > b ? 1 : 0,
			)) {
				indexHasher.update(`ledger:${k}=${v ?? ''}\n`)
			}
			const sealDigest = indexHasher.digest('hex')
			const created = new Date().toISOString()

			const counts = {
				files: sortedFileDigests.length,
				records: recordHmacSet.size,
				shingles: [...shingleHmacs.values()].reduce((acc, set) => acc + set.size, 0),
				entities: entityHmacSet.size,
			}

			const serializedLedgers = JSON.stringify(ledgerMap, (_key, val) =>
				val === undefined ? null : val,
			)
			const serializedWindows = JSON.stringify(this.#windows)

			db.transact(() => {
				db.execute('DELETE FROM sealed_file_digests;')
				db.execute('DELETE FROM sealed_record_hmacs;')
				db.execute('DELETE FROM sealed_shingle_hmacs;')
				db.execute('DELETE FROM sealed_entity_hmacs;')
				db.execute('DELETE FROM seal_snapshot;')

				const insFile = db.prepare('INSERT OR IGNORE INTO sealed_file_digests (sha256) VALUES (?)')
				for (const sha of sortedFileDigests) insFile.execute([sha])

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
					'INSERT INTO seal_snapshot (id, digest, created, files, records, shingles, entities, ledgers_json, windows_json, bloom_bytes, normalizer_version, key_check_hmac, bloom_hmac, bloom) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
				).execute([
					sealDigest,
					created,
					counts.files,
					counts.records,
					counts.shingles,
					counts.entities,
					serializedLedgers,
					serializedWindows,
					bloom.length,
					DEFAULT_SEAL_NORMALIZER_VERSION,
					keyCheckHmac,
					bloomHmac,
					bloom,
				])
			})

			this.#db = db
			this.#digest = sealDigest
			return Object.freeze({
				digest: sealDigest,
				created,
				files: counts.files,
				records: counts.records,
				shingles: counts.shingles,
				entities: counts.entities,
				ledgers: ledgerMap,
			})
		} catch (error) {
			db.close()
			throw error
		}
	}

	/** Verifies the persisted local exclusion vault cryptographically and returns its snapshot summary. */
	snapshot(): SealSnapshot {
		const cache = this.#ensureCache()
		this.#digest = cache.snapshot.digest
		return cache.snapshot
	}

	/** Refuses forbidden paths and regular files whose SHA-256 digest matches the sealed vault. */
	guard(targetPath: string): void {
		const cache = this.#ensureCache()
		const resolved = resolve(targetPath)
		const fsRoot = parse(resolved).root
		const relSegments = relative(fsRoot, resolved)
			.split(/[\\/]+/u)
			.filter((seg) => seg.length > 0)
		const candidates = new Set<string>([resolved])
		if (existsSync(resolved)) {
			candidates.add(realpathSync(resolved))
		}
		const ancestor = findNearestExistingAncestor(resolved, fsRoot)
		if (existsSync(ancestor)) {
			const realAncestor = realpathSync(ancestor)
			if (realAncestor !== ancestor) {
				candidates.add(resolve(realAncestor, relative(ancestor, resolved)))
			}
		}
		for (const candidate of this.#collectSegmentCandidates([fsRoot], relSegments, 0)) {
			candidates.add(candidate)
		}
		for (const candidate of candidates) {
			const base = basename(candidate)
			const normalized = candidate.replaceAll('\\', '/')
			for (const pattern of this.#patterns) {
				pattern.lastIndex = 0
				if (pattern.test(base) || pattern.test(normalized)) {
					throw new FoundryError(
						`Refused restricted path "${targetPath}": non-sovereign or sealed paths cannot leave local storage.`,
						{ code: 'SEAL', context: { path: targetPath, reason: 'path' } },
					)
				}
			}
		}
		if (resolved !== undefined && existsSync(resolved)) {
			const digestTarget = existsSync(resolved) ? realpathSync(resolved) : resolved
			const stats = statSync(digestTarget)
			if (!stats.isFile()) return
			const digest = computeFileDigestSync(digestTarget)
			if (cache.files.has(digest)) {
				throw new FoundryError(
					`Refused sealed file "${targetPath}" whose SHA-256 digest matches the local seal vault.`,
					{ code: 'SEAL', context: { path: targetPath, digest, reason: 'file_digest' } },
				)
			}
		}
	}

	/** Scans candidate text using the keyed Bloom prefilter, exact/shingle HMAC sets, and normalized entities. */
	scan(candidate: string): SealCheckResult {
		const cache = this.#ensureCache()
		const normalizedCandidate = foldSealTypography(candidate)
		const words = extractNormalizedWords(normalizedCandidate)
		if (words.length > 0) {
			const exactHmac = computeKeyedHmac(cache.key, words.join(' '))
			if (cache.records.has(exactHmac)) {
				return Object.freeze({
					clean: false,
					match: 'exact_hmac',
					detail: 'exact normalized match',
				})
			}

			const scanFloor = cache.entities.size > 0 ? Math.min(4, cache.minimum) : cache.minimum
			for (let offset = 0; offset <= words.length - scanFloor; offset += 1) {
				const first = words[offset] ?? ''
				const second = words[offset + 1] ?? ''
				if (matchesSealBloomBit(cache.bloom.bytes, cache.bloom.seeds, first, second)) {
					for (const width of this.#windows) {
						if (offset + width > words.length) continue
						const widthSet = cache.shingles.get(width)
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
					if (cache.entities.size > 0) {
						const shortMax = Math.min(
							cache.minimum - 1,
							DEFAULT_SEAL_MAX_ENTITY_WORDS,
							words.length - offset,
						)
						for (let width = 4; width <= shortMax; width += 1) {
							const phraseHmac = computeKeyedHmac(
								cache.key,
								`entity:${words.slice(offset, offset + width).join(' ')}`,
							)
							if (cache.entities.has(phraseHmac)) {
								return Object.freeze({
									clean: false,
									match: 'entity_hmac',
									detail: 'sealed entity match',
								})
							}
						}
					}
				}
			}
		}

		if (cache.entities.size > 0) {
			const hasSingleEntity = matchesSealBloomBit(
				cache.bloom.bytes,
				cache.bloom.seeds,
				'__mode__',
				'single_entity',
			)
			const hasMultiTicker = matchesSealBloomBit(
				cache.bloom.bytes,
				cache.bloom.seeds,
				'__mode__',
				'multi_ticker',
			)
			if (hasSingleEntity || hasMultiTicker) {
				const entityHit = this.#scanEntities(
					normalizedCandidate,
					cache,
					hasSingleEntity,
					hasMultiTicker,
				)
				if (entityHit !== undefined) return entityHit
			}
		}

		return Object.freeze({ clean: true })
	}

	/** Validates sealed look ledgers against look limits, `before` baseline, and persisted snapshot hashes. */
	ledgers(
		paths?: readonly string[],
		before?: Readonly<Record<string, string | undefined>>,
	): Readonly<Record<string, string | undefined>> {
		const explicitPaths = paths === undefined ? new Set<string>() : new Set(paths)
		const basePaths = paths ?? DEFAULT_SEAL_LEDGERS
		const snapshotLedgers = existsSync(this.#dbPath) ? this.snapshot().ledgers : undefined
		const targetPaths =
			snapshotLedgers === undefined
				? [...new Set(basePaths)]
				: [...new Set([...basePaths, ...Object.keys(snapshotLedgers)])]
		const current = this.#hashLedgers(targetPaths, before, explicitPaths)

		if (snapshotLedgers !== undefined) {
			for (const [ledgerPath, snapHash] of Object.entries(snapshotLedgers)) {
				const liveHash = current[ledgerPath]
				if (snapHash !== liveHash) {
					throw new FoundryError(
						`Sealed look ledger "${ledgerPath}" drifted from seal snapshot hash.`,
						{ code: 'LOOK', context: { ledger: ledgerPath } },
					)
				}
			}
		}
		return current
	}

	/** Releases open SQLite handles, cached HMAC sets, and zeroed in-memory key material. */
	close(): void {
		if (this.#db !== undefined) {
			this.#db.close()
			this.#db = undefined
		}
		if (this.#key !== undefined) {
			this.#key.fill(0)
			this.#key = undefined
		}
		this.#cache = undefined
	}

	#hashLedgers(
		paths: readonly string[],
		before?: Readonly<Record<string, string | undefined>>,
		required: ReadonlySet<string> = new Set(),
	): Readonly<Record<string, string | undefined>> {
		const entries = paths.map((itemPath): readonly [string, string | undefined] => {
			const full = resolve(itemPath)
			if (!existsSync(full)) {
				if (before !== undefined && before[itemPath] !== undefined) {
					throw new FoundryError(`Sealed look ledger disappeared during run at "${itemPath}".`, {
						code: 'LOOK',
						context: { ledger: itemPath },
					})
				}
				if (required.has(itemPath)) {
					throw new FoundryError(`Sealed look ledger missing at "${itemPath}".`, {
						code: 'SEAL',
						context: { ledger: itemPath },
					})
				}
				return [itemPath, undefined]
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
			return [itemPath, hash]
		})
		return Object.freeze(Object.fromEntries(entries))
	}

	#ensureReadDb(): SQLiteDatabaseInterface {
		if (this.#db !== undefined) return this.#db
		if (!existsSync(this.#dbPath)) {
			throw new FoundryError(`Seal vault not found at "${this.#dbPath}".`, { code: 'SEAL' })
		}
		const db = createSQLiteDatabase({ path: this.#dbPath, readonly: true, timeout: 5000 })
		try {
			db.connect()
			verifySealVaultSchema(db)
			this.#db = db
			return db
		} catch (error) {
			db.close()
			throw error
		}
	}

	#ensureKey(): Uint8Array {
		if (this.#key !== undefined) return this.#key
		if (!existsSync(this.#keyPath)) {
			throw new FoundryError(`Seal HMAC key missing at "${this.#keyPath}".`, { code: 'SEAL' })
		}
		if (process.platform !== 'win32' && (statSync(this.#keyPath).mode & 0o077) !== 0) {
			throw new FoundryError(
				`Seal HMAC key "${this.#keyPath}" has overly permissive mode; expected 0600.`,
				{ code: 'SEAL' },
			)
		}
		const key = new Uint8Array(readFileSync(this.#keyPath))
		if (key.length < 16) {
			throw new FoundryError(`Seal HMAC key invalid at "${this.#keyPath}".`, { code: 'SEAL' })
		}
		this.#key = key
		return key
	}

	#ensureCache(): SealGuardCache {
		if (this.#cache !== undefined) return this.#cache
		const db = this.#ensureReadDb()
		const key = this.#ensureKey()
		const snapRow = db
			.prepare(
				'SELECT digest, created, files, records, shingles, entities, ledgers_json, windows_json, bloom_bytes, normalizer_version, key_check_hmac, bloom_hmac, bloom FROM seal_snapshot WHERE id = 1',
			)
			.get()
		if (snapRow === undefined || readSQLiteNumber(snapRow, 'records') <= 0) {
			throw new FoundryError('Seal vault has zero registered records; refusing fail-open scan.', {
				code: 'SEAL',
			})
		}
		const normalizerVersion = readSQLiteNumber(snapRow, 'normalizer_version', -1)
		if (normalizerVersion !== DEFAULT_SEAL_NORMALIZER_VERSION) {
			throw new FoundryError(
				`Seal vault normalizer version mismatch: expected ${DEFAULT_SEAL_NORMALIZER_VERSION}, got ${normalizerVersion}.`,
				{ code: 'SEAL' },
			)
		}
		const expectedKeyCheck = computeKeyedHmac(key, DEFAULT_SEAL_KEY_CHECK_LABEL)
		const storedKeyCheck = readSQLiteString(snapRow, 'key_check_hmac')
		if (storedKeyCheck !== expectedKeyCheck) {
			throw new FoundryError('Seal vault key verification failed: key does not match snapshot.', {
				code: 'SEAL',
			})
		}

		const windowsParsed = parseJSON(readSQLiteString(snapRow, 'windows_json'))
		if (
			!isArray(windowsParsed) ||
			windowsParsed.length !== this.#windows.length ||
			windowsParsed.some((val, idx) => val !== this.#windows[idx])
		) {
			throw new FoundryError('Seal vault window widths differ from active guard configuration.', {
				code: 'SEAL',
			})
		}

		const bloomBytes = readSQLiteNumber(snapRow, 'bloom_bytes', -1)
		const bloomRaw = snapRow['bloom']
		if (
			!(bloomRaw instanceof Uint8Array) ||
			bloomBytes !== DEFAULT_SEAL_BLOOM_BYTES ||
			bloomRaw.length !== bloomBytes
		) {
			throw new FoundryError('Seal vault prefix Bloom filter is corrupt or truncated.', {
				code: 'SEAL',
			})
		}
		const shinglesCount = readSQLiteNumber(snapRow, 'shingles')
		if (shinglesCount > 0 && bloomRaw.every((byte) => byte === 0)) {
			throw new FoundryError('Seal vault prefix Bloom filter is unexpectedly zeroed.', {
				code: 'SEAL',
			})
		}
		const storedBloomHmac = readSQLiteString(snapRow, 'bloom_hmac')
		const actualBloomHmac = computeKeyedBufferHmac(key, bloomRaw)
		if (storedBloomHmac !== actualBloomHmac) {
			throw new FoundryError(
				'Seal vault prefix Bloom filter HMAC verification failed; vault may be tampered or damaged.',
				{ code: 'SEAL' },
			)
		}

		const createdAt = readSQLiteString(snapRow, 'created')
		const expectedFiles = readSQLiteNumber(snapRow, 'files', -1)
		const expectedRecords = readSQLiteNumber(snapRow, 'records', -1)
		const expectedEntities = readSQLiteNumber(snapRow, 'entities', -1)
		const storedDigest = readSQLiteString(snapRow, 'digest')
		const ledgersParsed = parseJSON(readSQLiteString(snapRow, 'ledgers_json'))
		if (!isRecord(ledgersParsed)) {
			throw new FoundryError('Seal vault snapshot contains corrupt ledgers metadata.', {
				code: 'SEAL',
			})
		}
		const ledgerEntries = Object.entries(ledgersParsed).map(
			([k, v]): readonly [string, string | undefined] => {
				if (isString(v)) return [k, v]
				if (v === null) return [k, undefined]
				throw new FoundryError(`Invalid ledger snapshot value for "${k}".`, { code: 'SEAL' })
			},
		)
		const ledgersOut = Object.freeze(Object.fromEntries(ledgerEntries))

		const loadedFileDigests = new Set<string>()
		for (const row of db.prepare('SELECT sha256 FROM sealed_file_digests').iterate()) {
			const sha = readSQLiteString(row, 'sha256')
			if (sha.length !== 64) {
				throw new FoundryError('Seal vault contains corrupt file digest entry.', { code: 'SEAL' })
			}
			loadedFileDigests.add(sha)
		}

		const exactHmacs = new Set<string>()
		for (const row of db.prepare('SELECT hmac FROM sealed_record_hmacs').iterate()) {
			const h = readSQLiteString(row, 'hmac')
			if (h.length !== 64) {
				throw new FoundryError('Seal vault contains corrupt record HMAC entry.', { code: 'SEAL' })
			}
			exactHmacs.add(h)
		}

		const shingleHmacs = new Map<number, Set<string>>()
		for (const w of this.#windows) shingleHmacs.set(w, new Set())
		for (const row of db.prepare('SELECT window_size, hmac FROM sealed_shingle_hmacs').iterate()) {
			const w = readSQLiteNumber(row, 'window_size', -1)
			const h = readSQLiteString(row, 'hmac')
			const target = shingleHmacs.get(w)
			if (target === undefined || h.length !== 64) {
				throw new FoundryError(
					`Seal vault contains invalid shingle entry for window ${String(w)}.`,
					{ code: 'SEAL' },
				)
			}
			target.add(h)
		}
		const totalShingles = [...shingleHmacs.values()].reduce((acc, set) => acc + set.size, 0)

		const entityHmacs = new Set<string>()
		for (const row of db.prepare('SELECT hmac FROM sealed_entity_hmacs').iterate()) {
			const h = readSQLiteString(row, 'hmac')
			if (h.length !== 64) {
				throw new FoundryError('Seal vault contains corrupt entity HMAC entry.', { code: 'SEAL' })
			}
			entityHmacs.add(h)
		}

		if (
			loadedFileDigests.size !== expectedFiles ||
			exactHmacs.size !== expectedRecords ||
			totalShingles !== shinglesCount ||
			entityHmacs.size !== expectedEntities
		) {
			throw new FoundryError(
				'Seal vault row counts mismatch snapshot totals; refusing incomplete vault.',
				{ code: 'SEAL' },
			)
		}

		const verifyHasher = createHmac('sha256', key)
		verifyHasher.update(`normalizer:${String(DEFAULT_SEAL_NORMALIZER_VERSION)}\n`)
		verifyHasher.update(`bloom_bytes:${String(bloomBytes)}\n`)
		verifyHasher.update(`bloom_hmac:${actualBloomHmac}\n`)
		verifyHasher.update(`key_check:${storedKeyCheck}\n`)
		verifyHasher.update(`windows:${this.#windows.join(',')}\n`)
		verifyHasher.update(`files:${[...loadedFileDigests].sort().join(',')}\n`)
		for (const recHmac of [...exactHmacs].sort()) {
			verifyHasher.update(`record:${recHmac}\n`)
		}
		for (const width of this.#windows) {
			for (const shHmac of [...(shingleHmacs.get(width) ?? [])].sort()) {
				verifyHasher.update(`shingle:${String(width)}:${shHmac}\n`)
			}
		}
		for (const entHmac of [...entityHmacs].sort()) {
			verifyHasher.update(`entity:${entHmac}\n`)
		}
		for (const [k, v] of Object.entries(ledgersOut).sort(([a], [b]) =>
			a < b ? -1 : a > b ? 1 : 0,
		)) {
			verifyHasher.update(`ledger:${k}=${v ?? ''}\n`)
		}
		if (verifyHasher.digest('hex') !== storedDigest) {
			throw new FoundryError('Seal vault full index digest verification failed.', {
				code: 'SEAL',
			})
		}

		const snapshot: SealSnapshot = Object.freeze({
			digest: storedDigest,
			created: createdAt,
			files: loadedFileDigests.size,
			records: exactHmacs.size,
			shingles: totalShingles,
			entities: entityHmacs.size,
			ledgers: Object.freeze(ledgersOut),
		})
		const minWindow = Math.min(...this.#windows)
		const bloomSeeds = deriveSealBloomSeeds(key)
		const cache: SealGuardCache = Object.freeze({
			key,
			bloom: Object.freeze({
				bytes: bloomRaw,
				seeds: bloomSeeds,
			}),
			minimum: minWindow,
			records: exactHmacs,
			shingles: shingleHmacs,
			entities: entityHmacs,
			files: loadedFileDigests,
			snapshot,
		})
		this.#cache = cache
		this.#digest = storedDigest
		return cache
	}

	#collectSegmentCandidates(
		bases: readonly string[],
		segments: readonly string[],
		index: number,
	): readonly string[] {
		if (index >= segments.length) return []
		const seg = segments[index] ?? ''
		const tail = segments.slice(index + 1)
		const collected = bases.flatMap((base) => {
			const prefixPath = resolve(base, seg)
			const fullDirect = tail.length > 0 ? resolve(prefixPath, ...tail) : prefixPath
			const linkStat = attempt(() => lstatSync(prefixPath))
			if (isSuccess(linkStat) && linkStat.value.isSymbolicLink()) {
				const chain = resolveSymlinkChain(prefixPath)
				const hopPaths = chain.visited.map((hop) => (tail.length > 0 ? resolve(hop, ...tail) : hop))
				const nextBases = [
					...new Set([
						chain.terminal,
						...(!chain.dangling && existsSync(chain.terminal)
							? [realpathSync(chain.terminal)]
							: []),
					]),
				]
				return [
					fullDirect,
					...hopPaths,
					...this.#collectSegmentCandidates(nextBases, segments, index + 1),
				]
			}
			return [fullDirect, ...this.#collectSegmentCandidates([prefixPath], segments, index + 1)]
		})
		return Object.freeze([...new Set(collected)])
	}

	#matchesSingleEntity(token: string, cache: SealGuardCache): boolean {
		if (!matchesSealBloomBit(cache.bloom.bytes, cache.bloom.seeds, '__ent__', token)) {
			return false
		}
		return cache.entities.has(computeKeyedHmac(cache.key, `entity:${token}`))
	}

	#scanEntities(
		normalizedText: string,
		cache: SealGuardCache,
		hasSingleEntity: boolean,
		hasMultiTicker: boolean,
	): SealCheckResult | undefined {
		const lowerText = normalizedText.toLowerCase()
		const tokenPattern = /\$?[\p{L}\p{N}]+(?:[&'/._-][\p{L}\p{N}]+)*'?|&/gu
		const tokenWords: string[] = []
		const baseTokenWords: string[] = []
		for (const match of lowerText.matchAll(tokenPattern)) {
			const rawToken = match[0]
			const token = rawToken.charCodeAt(0) === 36 ? rawToken.slice(1) : rawToken
			if (token.length === 0) continue
			const hasApostrophe = token.includes("'")
			const baseToken = !hasApostrophe
				? token
				: token.endsWith("'s") && token.length > 2
					? token.slice(0, -2)
					: token.endsWith("'") && token.length > 1
						? token.slice(0, -1)
						: token
			if (hasMultiTicker) {
				tokenWords.push(token)
				baseTokenWords.push(baseToken)
			}
			if (hasSingleEntity) {
				for (const variant of baseToken === token ? [token] : [token, baseToken]) {
					if (this.#matchesSingleEntity(variant, cache)) {
						return Object.freeze({
							clean: false,
							match: 'entity_hmac',
							detail: 'sealed entity match',
						})
					}
					if (/[/._-]/u.test(variant)) {
						const dotted = variant.replace(/[/._-]+/gu, '.')
						if (dotted !== variant && this.#matchesSingleEntity(dotted, cache)) {
							return Object.freeze({
								clean: false,
								match: 'entity_hmac',
								detail: 'sealed entity match',
							})
						}
						for (const part of variant.split(/[/._-]+/u)) {
							if (part.length === 0) continue
							const firstCode = part.charCodeAt(0)
							const digits =
								firstCode >= 48 && firstCode <= 57 && /^\d{4,10}$/u.test(part)
									? part.replace(/^0+/u, '')
									: undefined
							if (
								this.#matchesSingleEntity(part, cache) ||
								(digits !== undefined &&
									this.#matchesSingleEntity(`cik:${digits.length === 0 ? '0' : digits}`, cache))
							) {
								return Object.freeze({
									clean: false,
									match: 'entity_hmac',
									detail: 'sealed entity match',
								})
							}
						}
					} else {
						const firstCode = variant.charCodeAt(0)
						if (firstCode >= 48 && firstCode <= 57 && /^\d{4,10}$/u.test(variant)) {
							const digits = variant.replace(/^0+/u, '')
							if (this.#matchesSingleEntity(`cik:${digits.length === 0 ? '0' : digits}`, cache)) {
								return Object.freeze({
									clean: false,
									match: 'entity_hmac',
									detail: 'sealed entity match',
								})
							}
						}
					}
				}
			}
		}

		if (hasSingleEntity && lowerText.includes('cik')) {
			const cikPattern = /\bcik[-_:\s]*0*(\d{1,10})\b/gu
			for (const match of lowerText.matchAll(cikPattern)) {
				const digits = (match[1] ?? '').replace(/^0+/u, '')
				if (this.#matchesSingleEntity(`cik:${digits.length === 0 ? '0' : digits}`, cache)) {
					return Object.freeze({
						clean: false,
						match: 'entity_hmac',
						detail: 'sealed entity match',
					})
				}
			}
		}

		if (hasMultiTicker) {
			const sequences = lowerText.includes("'") ? [tokenWords, baseTokenWords] : [tokenWords]
			for (const sequence of sequences) {
				for (let i = 0; i < sequence.length - 1; i += 1) {
					if (
						!matchesSealBloomBit(
							cache.bloom.bytes,
							cache.bloom.seeds,
							sequence[i] ?? '',
							sequence[i + 1] ?? '',
						)
					) {
						continue
					}
					const limit = Math.min(DEFAULT_SEAL_MAX_ENTITY_WORDS, sequence.length - i)
					for (let width = 2; width <= limit; width += 1) {
						const entHmac = computeKeyedHmac(
							cache.key,
							`entity:${sequence.slice(i, i + width).join(' ')}`,
						)
						if (cache.entities.has(entHmac)) {
							return Object.freeze({
								clean: false,
								match: 'entity_hmac',
								detail: 'sealed entity match',
							})
						}
					}
				}
			}
		}
		return undefined
	}
}
