import type { Digest } from '@orkestrel/infer'
import type { SQLiteDatabaseInterface, SQLiteStatementInterface } from '@orkestrel/sqlite'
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
	canonicalStringify,
	defaultOption,
	isArray,
	isRecord,
	isRegExp,
	isSafeInteger,
	isString,
	isSuccess,
	optionalOption,
	optionFaultToError,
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
import { FOUNDRY_LOOK_LIMIT, FOUNDRY_ZERO_DIGEST, FoundryError, parseFoundryValue } from '@src/core'
import {
	DEFAULT_FORBIDDEN_EXPORT_PATTERNS,
	DEFAULT_SEAL_BLOOM_BYTES,
	DEFAULT_SEAL_KEY_CHECK_LABEL,
	DEFAULT_SEAL_LEDGERS,
	DEFAULT_SEAL_MAX_ENTITY_WORDS,
	DEFAULT_SEAL_NORMALIZER_VERSION,
	SEAL_BOILERPLATE_HINT_PATTERN,
} from '../constants.js'
import { createFoundryStopwatch } from '../factories.js'
import {
	assertNoSymlinkPath,
	buildEmptySealBloom,
	collectSealedFileGroups,
	computeFileDigestSync,
	computeKeyedBufferHMAC,
	computeKeyedHMAC,
	deriveSealBloomSeeds,
	extractCachedNormalizedWords,
	extractSealEntityCandidates,
	findNearestExistingAncestor,
	foldSealTypography,
	initializeSealVaultSchema,
	matchesSealBloomBit,
	matchesSealEntityText,
	normalizeSealEntity,
	readSQLiteNumber,
	readSQLiteString,
	resolveSymlinkChain,
	setSealBloomBit,
	stripSealBoilerplate,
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
	static readonly #UTF8_DECODER = new TextDecoder('utf-8', { fatal: true })
	static readonly #LEDGER_HMAC_LABEL = 'foundry-seal-ledgers-v2'
	static readonly #LEDGER_DECOUPLED_LINE = 'ledgers:decoupled-v2\n'
	static readonly #HEX_DIGEST_PATTERN = /^[0-9a-f]{64}$/u
	readonly #entity4Widths: readonly number[] = Object.freeze(
		Array.from({ length: Math.max(0, DEFAULT_SEAL_MAX_ENTITY_WORDS - 3) }, (_, idx) => idx + 4),
	)
	readonly #dbPath: string
	readonly #keyPath: string
	readonly #patterns: readonly RegExp[]
	readonly #windows: readonly number[]
	readonly #recheck: number
	#db: SQLiteDatabaseInterface | undefined = undefined
	#dataVersionStmt: SQLiteStatementInterface | undefined = undefined
	#key: Uint8Array | undefined = undefined
	#digest: Digest = FOUNDRY_ZERO_DIGEST
	#cache: SealGuardCache | undefined = undefined
	#baselines: Readonly<Record<string, readonly string[] | undefined>> | undefined = undefined
	#lastChecked = 0
	#ent1PrefixH1 = 0
	#ent1PrefixH2 = 0
	#ent2PrefixH1 = 0
	#ent2PrefixH2 = 0
	#bloomMask = 0
	#hasEntity4 = false
	#hasShortWindow = false
	#hasSingleEntity = false
	#hasMultiTicker = false
	#vaultState:
		| {
				readonly mtimeMs: number
				readonly size: number
				readonly ino: number
				readonly dataVersion: number
				readonly keyMtimeMs: number
				readonly keySize: number
				readonly keyIno: number
				readonly keyMode: number
				readonly keyDigest: Digest
		  }
		| undefined = undefined
	#wordH1: Uint32Array | undefined = new Uint32Array(4096)
	#wordH2: Uint32Array | undefined = new Uint32Array(4096)

	/** Creates a local cryptographic guard backed by an exclusion SQLite vault and secret key. */
	constructor(options: SealGuardOptions) {
		const resolved = resolveOptions(
			options,
			{
				database: requiredOption(
					(value): value is string =>
						isString(value) && value.trim().length > 0 && !/\p{Cc}/u.test(value),
				),
				key: optionalOption(
					(value): value is string =>
						isString(value) && value.trim().length > 0 && !/\p{Cc}/u.test(value),
				),
				patterns: defaultOption(arrayOf(isRegExp), DEFAULT_FORBIDDEN_EXPORT_PATTERNS),
				windows: defaultOption(arrayOf(isSealWindowWidth), [8, 13]),
				recheck: defaultOption((value): value is number => isSafeInteger(value) && value >= 0, 0),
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
		this.#patterns = Object.freeze(
			resolved.patterns.map(
				(pattern) => new RegExp(pattern.source, pattern.flags.replace(/g/gu, '')),
			),
		)
		this.#windows = Object.freeze([...new Set(resolved.windows)].sort((a, b) => a - b))
		this.#recheck = resolved.recheck
		const hasCustomPatterns =
			this.#patterns.length !== DEFAULT_FORBIDDEN_EXPORT_PATTERNS.length ||
			this.#patterns.some((pattern, idx) => {
				const def = DEFAULT_FORBIDDEN_EXPORT_PATTERNS[idx]
				return (
					def === undefined ||
					pattern.source !== def.source ||
					pattern.flags !== def.flags.replace(/g/gu, '')
				)
			})
		Reflect.defineProperty(this, Symbol.for('@orkestrel/foundry:sealCustomPatterns'), {
			value: hasCustomPatterns,
			enumerable: false,
			writable: false,
			configurable: false,
		})
		Reflect.defineProperty(this, Symbol.for('@orkestrel/foundry:sealWindows'), {
			value: this.#windows,
			enumerable: false,
			writable: false,
			configurable: false,
		})
	}

	/** Exposes the normalized SQLite exclusion vault path backing this guard. */
	get database(): string {
		return this.#dbPath
	}

	/** Exposes the normalized HMAC key file path backing this guard. */
	get key(): string {
		return this.#keyPath
	}

	/** Exposes the active cryptographic seal index digest computed over sealed suites and entities. */
	get digest(): Digest {
		this.#refreshIfVaultStale()
		const snap = this.snapshot()
		return snap.digest || this.#digest
	}

	#refreshIfVaultStale(throttle = false): void {
		if (this.#cache === undefined) return
		const now = Date.now()
		if (throttle && this.#recheck > 0 && now - this.#lastChecked < this.#recheck) return
		const dbDir = dirname(this.#dbPath)
		const keyDir = dirname(this.#keyPath)
		if (!attempt(() => assertNoSymlinkPath(dbDir)).success) {
			this.close()
			return
		}
		if (keyDir !== dbDir && !attempt(() => assertNoSymlinkPath(keyDir)).success) {
			this.close()
			return
		}
		for (const suffix of ['-wal', '-shm']) {
			const sidecarPath = `${this.#dbPath}${suffix}`
			const sidecarStat = attempt(() => lstatSync(sidecarPath))
			if (
				sidecarStat.success &&
				(sidecarStat.value.isSymbolicLink() || !sidecarStat.value.isFile())
			) {
				this.close()
				return
			}
		}
		const dbStatOutcome = attempt(() => lstatSync(this.#dbPath))
		if (
			!dbStatOutcome.success ||
			dbStatOutcome.value.isSymbolicLink() ||
			!dbStatOutcome.value.isFile() ||
			this.#vaultState === undefined ||
			dbStatOutcome.value.mtimeMs !== this.#vaultState.mtimeMs ||
			dbStatOutcome.value.size !== this.#vaultState.size ||
			dbStatOutcome.value.ino !== this.#vaultState.ino
		) {
			this.close()
			return
		}
		const db = this.#db
		const verOutcome =
			db !== undefined
				? attempt(() => {
						const stmt = this.#dataVersionStmt ?? db.prepare('PRAGMA data_version')
						this.#dataVersionStmt = stmt
						return readSQLiteNumber(stmt.get(), 'data_version', -1)
					})
				: undefined
		const dataVersion = verOutcome?.success === true ? verOutcome.value : -1
		if (dataVersion !== this.#vaultState.dataVersion) {
			this.close()
			return
		}
		const keyStatOutcome = attempt(() => lstatSync(this.#keyPath))
		if (
			!keyStatOutcome.success ||
			keyStatOutcome.value.isSymbolicLink() ||
			!keyStatOutcome.value.isFile() ||
			keyStatOutcome.value.size > 1_048_576 ||
			(process.platform !== 'win32' && (keyStatOutcome.value.mode & 0o077) !== 0) ||
			keyStatOutcome.value.mtimeMs !== this.#vaultState.keyMtimeMs ||
			keyStatOutcome.value.size !== this.#vaultState.keySize ||
			keyStatOutcome.value.ino !== this.#vaultState.keyIno ||
			keyStatOutcome.value.mode !== this.#vaultState.keyMode
		) {
			this.close()
			return
		}
		if (Math.abs(now - keyStatOutcome.value.mtimeMs) < 2_000) {
			const keyDigestOutcome = attempt(() => {
				const keyBuf = readFileSync(this.#keyPath)
				try {
					return createHash('sha256').update(keyBuf).digest('hex')
				} finally {
					keyBuf.fill(0)
				}
			})
			if (!keyDigestOutcome.success || keyDigestOutcome.value !== this.#vaultState.keyDigest) {
				this.close()
				return
			}
		}
		this.#lastChecked = now
	}

	/** Hashes sealed suites, word windows, entities, and look ledgers into the SQLite exclusion vault. */
	build(input: SealBuildInput): SealSnapshot {
		const metric = input.metric
		if (metric === undefined) return this.#buildSnapshot(input)
		const stopwatch = createFoundryStopwatch({ metric })
		stopwatch.start('seal')
		try {
			const snapshot = this.#buildSnapshot(input)
			const files = new Set(input.sealed.map((sealedPath) => resolve(sealedPath)))
			const sizes = attempt(() => [...files].map((file) => statSync(file).size))
			stopwatch.tally('seal', {
				rows: snapshot.records,
				...(sizes.success ? { bytes: sizes.value.reduce((sum, size) => sum + size, 0) } : {}),
			})
			return snapshot
		} finally {
			stopwatch.stop()
		}
	}

	#buildSnapshot(input: SealBuildInput): SealSnapshot {
		if (!isArray(input.sealed) || input.sealed.length === 0) {
			throw new FoundryError('SealGuard.build() requires at least one sealed file.', {
				code: 'SEAL',
			})
		}
		this.#assertVaultDatabaseSafe()
		this.#assertVaultPathSafe(this.#keyPath, 'seal HMAC key path')
		const existingKeyStat = attempt(() => lstatSync(this.#keyPath))
		if (
			existingKeyStat.success &&
			(existingKeyStat.value.isSymbolicLink() || !existingKeyStat.value.isFile())
		) {
			throw new FoundryError(`Refused symlinked or non-file seal HMAC key "${this.#keyPath}".`, {
				code: 'SEAL',
			})
		}
		const dbDir = dirname(this.#dbPath)
		if (!existsSync(dbDir)) mkdirSync(dbDir, { recursive: true })
		const keyDir = dirname(this.#keyPath)
		if (!existsSync(keyDir)) mkdirSync(keyDir, { recursive: true })

		if (!existsSync(this.#keyPath)) {
			const secret = randomBytes(32)
			try {
				writeFileSync(this.#keyPath, secret, { mode: 0o600 })
			} finally {
				secret.fill(0)
			}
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
		const rawKey = readFileSync(this.#keyPath)
		const keyBytes = new Uint8Array(rawKey)
		rawKey.fill(0)
		if (keyBytes.length < 16) {
			keyBytes.fill(0)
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
			const inspectedLedgers = this.#inspectLedgers(
				input.ledgers ?? DEFAULT_SEAL_LEDGERS,
				undefined,
				explicitLedgers,
			)
			const ledgerMap = inspectedLedgers.hashes
			const ledgerEntriesMap = inspectedLedgers.entries
			for (const entry of input.sealed) {
				if (!isString(entry) || entry.trim().length === 0 || /\p{Cc}/u.test(entry)) {
					throw new FoundryError(`Invalid sealed input file path "${String(entry)}".`, {
						code: 'SEAL',
					})
				}
			}
			const sortedSealed = [...input.sealed].map((p) => resolve(p)).sort()
			const fileDigestPairs: string[] = []
			const recordHMACSet = new Set<string>()
			const shingleHMACs = new Map<number, Set<string>>(
				this.#windows.map((width) => [width, new Set<string>()] as const),
			)
			const entityHMACSet = new Set<string>()
			const bloom = buildEmptySealBloom()
			const bloomSeeds = deriveSealBloomSeeds(keyBytes)

			const minWindow = Math.min(...this.#windows)
			for (const filePath of sortedSealed) {
				this.#assertVaultPathSafe(filePath, 'sealed input file')
				const fileStat = attempt(() => lstatSync(filePath))
				if (!fileStat.success) {
					throw new FoundryError(`Sealed file missing at "${filePath}".`, {
						code: 'SEAL',
						context: { path: filePath },
					})
				}
				if (fileStat.value.isSymbolicLink() || !fileStat.value.isFile()) {
					throw new FoundryError(`Refused symlinked or non-file sealed input "${filePath}".`, {
						code: 'SEAL',
						context: { path: filePath },
					})
				}
				const fileDigest = computeFileDigestSync(filePath)
				fileDigestPairs.push(fileDigest)
				const recordGroups = collectSealedFileGroups(filePath)
				const rawText = SealGuard.#UTF8_DECODER.decode(readFileSync(filePath))
				const rawWords = extractNormalizedWords(
					foldSealTypography(
						SEAL_BOILERPLATE_HINT_PATTERN.test(rawText) ? stripSealBoilerplate(rawText) : rawText,
					),
				)
				const groupWordLists = recordGroups
					.map((group) =>
						group
							.map((entryText) =>
								extractNormalizedWords(
									foldSealTypography(
										SEAL_BOILERPLATE_HINT_PATTERN.test(entryText)
											? stripSealBoilerplate(entryText)
											: entryText,
									),
								),
							)
							.filter((words) => words.length > 0),
					)
					.filter((group) => group.length > 0)
				const isIsolatedShortFile = rawWords.length < minWindow && groupWordLists.length === 1
				const allRecordsProtected =
					groupWordLists.length > 0 &&
					groupWordLists.every((group) =>
						group.some(
							(words) =>
								words.length >= 4 ||
								(isIsolatedShortFile &&
									(words.length >= 2 || (words.length === 1 && (words[0]?.length ?? 0) >= 3))),
						),
					)
				if (!allRecordsProtected) {
					throw new FoundryError(
						`Sealed file "${filePath}" produced zero extractable shingles or phrases despite having ${String(rawWords.length)} words.`,
						{ code: 'SEAL', context: { path: filePath } },
					)
				}
				const wordLists = groupWordLists.flat()
				for (const words of wordLists) {
					recordHMACSet.add(computeKeyedHMAC(keyBytes, words.join(' ')))
					const [wordH1, wordH2] =
						words.length >= 4
							? this.#hashWords(words, bloomSeeds)
							: ([new Uint32Array(0), new Uint32Array(0)] as const)
					if (
						words.length >= 4 &&
						words.length < minWindow &&
						words.length <= DEFAULT_SEAL_MAX_ENTITY_WORDS
					) {
						this.#setQuadBit(bloom, 0x45344534, wordH1, wordH2, 0)
						setSealBloomBit(bloom, bloomSeeds, '__mode__', 'entity4')
						entityHMACSet.add(computeKeyedHMAC(keyBytes, `entity:${words.join(' ')}`))
					} else if (words.length > DEFAULT_SEAL_MAX_ENTITY_WORDS && words.length < minWindow) {
						setSealBloomBit(bloom, bloomSeeds, '__mode__', 'entity4')
						for (
							let offset = 0;
							offset <= words.length - DEFAULT_SEAL_MAX_ENTITY_WORDS;
							offset += 1
						) {
							this.#setQuadBit(bloom, 0x45344534, wordH1, wordH2, offset)
							entityHMACSet.add(
								computeKeyedHMAC(
									keyBytes,
									`entity:${words.slice(offset, offset + DEFAULT_SEAL_MAX_ENTITY_WORDS).join(' ')}`,
								),
							)
						}
					} else if (isIsolatedShortFile && words.length >= 2 && words.length < 4) {
						setSealBloomBit(bloom, bloomSeeds, `__ent2__:${words[0] ?? ''}`, words[1] ?? '')
						setSealBloomBit(bloom, bloomSeeds, '__mode__', 'multi_ticker')
						entityHMACSet.add(computeKeyedHMAC(keyBytes, `entity:${words.join(' ')}`))
					} else if (isIsolatedShortFile && words.length === 1 && (words[0]?.length ?? 0) >= 3) {
						setSealBloomBit(bloom, bloomSeeds, '__ent__', words[0] ?? '')
						setSealBloomBit(bloom, bloomSeeds, '__mode__', 'single_entity')
						entityHMACSet.add(computeKeyedHMAC(keyBytes, `entity:${words[0] ?? ''}`))
					}
					for (const width of this.#windows) {
						const targetSet = shingleHMACs.get(width)
						if (targetSet === undefined || words.length < width) continue
						for (let offset = 0; offset <= words.length - width; offset += 1) {
							const first = words[offset] ?? ''
							const second = words[offset + 1] ?? ''
							if (width >= 4) {
								this.#setQuadBit(bloom, 0x53345334, wordH1, wordH2, offset)
							} else if (width >= 2) {
								setSealBloomBit(bloom, bloomSeeds, `__s2__:${first}`, second)
								setSealBloomBit(bloom, bloomSeeds, '__mode__', 'short_window')
							} else {
								setSealBloomBit(bloom, bloomSeeds, '__s1__', first)
								setSealBloomBit(bloom, bloomSeeds, '__mode__', 'short_window')
							}
							targetSet.add(
								computeKeyedHMAC(keyBytes, words.slice(offset, offset + width).join(' ')),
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
					setSealBloomBit(
						bloom,
						bloomSeeds,
						`__ent2__:${entityWords[0] ?? ''}`,
						entityWords[1] ?? '',
					)
					setSealBloomBit(bloom, bloomSeeds, '__mode__', 'multi_ticker')
				} else {
					setSealBloomBit(bloom, bloomSeeds, '__ent__', normalizedEntity)
					setSealBloomBit(bloom, bloomSeeds, '__mode__', 'single_entity')
				}
				entityHMACSet.add(computeKeyedHMAC(keyBytes, `entity:${normalizedEntity}`))
				if (/[/._-]/u.test(normalizedEntity)) {
					const expanded = normalizedEntity
						.replace(/[/._-]+/gu, ' ')
						.replace(/\s+/gu, ' ')
						.trim()
					const expandedWords = expanded.split(' ').filter((word) => word.length > 0)
					if (
						expanded !== normalizedEntity &&
						expandedWords.length >= 2 &&
						expandedWords.length <= DEFAULT_SEAL_MAX_ENTITY_WORDS
					) {
						setSealBloomBit(
							bloom,
							bloomSeeds,
							`__ent2__:${expandedWords[0] ?? ''}`,
							expandedWords[1] ?? '',
						)
						setSealBloomBit(bloom, bloomSeeds, '__mode__', 'multi_ticker')
						entityHMACSet.add(computeKeyedHMAC(keyBytes, `entity:${expanded}`))
					}
				}
			}

			const keyCheckHMAC = computeKeyedHMAC(keyBytes, DEFAULT_SEAL_KEY_CHECK_LABEL)
			const bloomHMAC = computeKeyedBufferHMAC(keyBytes, bloom)
			const sortedFileDigests = [...new Set(fileDigestPairs)].sort()
			const sortedRecordHMACs = [...recordHMACSet].sort()
			const sortedEntityHMACs = [...entityHMACSet].sort()
			const indexHasher = createHmac('sha256', keyBytes)
			indexHasher.update(`normalizer:${String(DEFAULT_SEAL_NORMALIZER_VERSION)}\n`)
			indexHasher.update(`bloom_bytes:${String(bloom.length)}\n`)
			indexHasher.update(`bloom_hmac:${bloomHMAC}\n`)
			indexHasher.update(`key_check:${keyCheckHMAC}\n`)
			indexHasher.update(`windows:${this.#windows.join(',')}\n`)
			indexHasher.update(`files:${sortedFileDigests.join(',')}\n`)
			for (const recHMAC of sortedRecordHMACs) {
				indexHasher.update(`record:${recHMAC}\n`)
			}
			for (const width of this.#windows) {
				const sortedShingles = [...(shingleHMACs.get(width) ?? [])].sort()
				for (const shHMAC of sortedShingles) {
					indexHasher.update(`shingle:${String(width)}:${shHMAC}\n`)
				}
			}
			for (const entHMAC of sortedEntityHMACs) {
				indexHasher.update(`entity:${entHMAC}\n`)
			}
			indexHasher.update(SealGuard.#LEDGER_DECOUPLED_LINE)
			const sealDigest = indexHasher.digest('hex')
			const created = new Date().toISOString()

			const counts = {
				files: sortedFileDigests.length,
				records: recordHMACSet.size,
				shingles: [...shingleHMACs.values()].reduce((acc, set) => acc + set.size, 0),
				entities: entityHMACSet.size,
			}

			const serializedLedgers = JSON.stringify(ledgerMap, (_key, val) =>
				val === undefined ? null : val,
			)
			const serializedLedgerEntries = JSON.stringify(ledgerEntriesMap, (_key, val) =>
				val === undefined ? null : val,
			)
			const ledgersHMAC = this.#computeLedgersHMAC(keyBytes, ledgerMap, ledgerEntriesMap)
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
				for (const h of recordHMACSet) insRec.execute([h])

				const insShingle = db.prepare(
					'INSERT OR IGNORE INTO sealed_shingle_hmacs (window_size, hmac) VALUES (?, ?)',
				)
				for (const [width, set] of shingleHMACs.entries()) {
					for (const h of set) insShingle.execute([width, h])
				}

				const insEnt = db.prepare('INSERT OR IGNORE INTO sealed_entity_hmacs (hmac) VALUES (?)')
				for (const h of entityHMACSet) insEnt.execute([h])

				db.prepare(
					'INSERT INTO seal_snapshot (id, digest, created, files, records, shingles, entities, ledgers_json, ledger_entries_json, ledgers_hmac, windows_json, bloom_bytes, normalizer_version, key_check_hmac, bloom_hmac, bloom) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
				).execute([
					sealDigest,
					created,
					counts.files,
					counts.records,
					counts.shingles,
					counts.entities,
					serializedLedgers,
					serializedLedgerEntries,
					ledgersHMAC,
					serializedWindows,
					bloom.length,
					DEFAULT_SEAL_NORMALIZER_VERSION,
					keyCheckHMAC,
					bloomHMAC,
					bloom,
				])
			})

			return Object.freeze({
				digest: sealDigest,
				created,
				files: counts.files,
				records: counts.records,
				shingles: counts.shingles,
				entities: counts.entities,
				ledgers: ledgerMap,
			})
		} finally {
			attempt(() => db.close())
			this.close()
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
		if (!isString(targetPath) || targetPath.trim().length === 0 || /\p{Cc}/u.test(targetPath)) {
			throw new FoundryError('SealGuard.guard() requires a non-empty target path.', {
				code: 'SEAL',
				context: { path: targetPath, reason: 'path' },
			})
		}
		const cache = this.#ensureCache()
		const resolved = resolve(targetPath)
		const fsRoot = parse(resolved).root
		const relSegments = relative(fsRoot, resolved)
			.split(/[\\/]+/u)
			.filter((seg) => seg.length > 0)
		const ancestor = findNearestExistingAncestor(resolved, fsRoot)
		const realAncestor = existsSync(ancestor) ? realpathSync(ancestor) : undefined
		const candidates = new Set<string>([
			resolved,
			...(existsSync(resolved) ? [realpathSync(resolved)] : []),
			...(realAncestor !== undefined && realAncestor !== ancestor
				? [resolve(realAncestor, relative(ancestor, resolved))]
				: []),
			...this.#collectSegmentCandidates([fsRoot], relSegments, 0),
		])
		for (const candidate of candidates) {
			const base = basename(candidate)
			const normalized = candidate.replaceAll('\\', '/')
			for (const pattern of this.#patterns) {
				const tester = pattern.sticky ? new RegExp(pattern.source, pattern.flags) : pattern
				if (tester.test(base) || tester.test(normalized)) {
					throw new FoundryError(
						`Refused restricted path "${targetPath}": non-sovereign or sealed paths cannot leave local storage.`,
						{ code: 'SEAL', context: { path: targetPath, reason: 'path' } },
					)
				}
			}
		}
		if (existsSync(resolved)) {
			const digestTarget = realpathSync(resolved)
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
		const cache = this.#ensureCache(true)
		const normalizedCandidate = foldSealTypography(
			SEAL_BOILERPLATE_HINT_PATTERN.test(candidate) ? stripSealBoilerplate(candidate) : candidate,
		)
		const { words, isAscii } = extractCachedNormalizedWords(normalizedCandidate)
		if (words.length > 0) {
			if (
				cache.records.size > 0 &&
				cache.records.has(computeKeyedHMAC(cache.key, words.join(' ')))
			) {
				return Object.freeze({
					clean: false,
					match: 'exact_hmac',
					detail: 'exact normalized match',
				})
			}

			const hasEntity4 = this.#hasEntity4
			const hasShortWindow = this.#hasShortWindow
			if (words.length >= 4) {
				const [wordH1, wordH2] = this.#hashWords(words, cache.bloom.seeds)
				const bloomBytes = cache.bloom.bytes
				const bitCount = bloomBytes.length * 8
				const bloomMask = this.#bloomMask
				for (let offset = 0; offset <= words.length - 4; offset += 1) {
					// Inline the first shingle bit of #matchesQuadBit, which refuses most offsets.
					const raw =
						(Math.imul(
							Math.imul(
								Math.imul((0x53345334 ^ (wordH1[offset] ?? 0)) >>> 0, 0x01000193) ^
									(wordH1[offset + 1] ?? 0),
								0x85ebca6b,
							) ^ (wordH1[offset + 2] ?? 0),
							0xc2b2ae35,
						) ^
							(wordH1[offset + 3] ?? 0)) >>>
						0
					const mixed = raw ^ (raw >>> 16)
					const bit = bloomMask !== 0 ? mixed & bloomMask : (mixed >>> 0) % bitCount
					if (
						((bloomBytes[bit >>> 3] ?? 0) & (1 << (bit & 7))) !== 0 &&
						this.#matchesQuadBit(bloomBytes, 0x53345334, wordH1, wordH2, offset)
					) {
						for (const width of this.#windows) {
							if (width < 4 || offset + width > words.length) continue
							const widthSet = cache.shingles.get(width)
							if (widthSet === undefined || widthSet.size === 0) continue
							const windowHMAC = computeKeyedHMAC(
								cache.key,
								words.slice(offset, offset + width).join(' '),
							)
							if (widthSet.has(windowHMAC)) {
								return Object.freeze({
									clean: false,
									match: 'shingle_hmac',
									detail: `${String(width)}-word window match`,
								})
							}
						}
					}
					if (hasEntity4 && this.#matchesQuadBit(bloomBytes, 0x45344534, wordH1, wordH2, offset)) {
						const shortMax = Math.min(
							cache.minimum - 1,
							DEFAULT_SEAL_MAX_ENTITY_WORDS,
							words.length - offset,
						)
						for (const width of this.#entity4Widths) {
							if (width > shortMax) break
							const phraseHMAC = computeKeyedHMAC(
								cache.key,
								`entity:${words.slice(offset, offset + width).join(' ')}`,
							)
							if (cache.entities.has(phraseHMAC)) {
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
			if (hasShortWindow) {
				for (const width of this.#windows) {
					if (width >= 4 || words.length < width) continue
					const widthSet = cache.shingles.get(width)
					if (widthSet === undefined || widthSet.size === 0) continue
					for (let offset = 0; offset <= words.length - width; offset += 1) {
						const hit =
							width === 1
								? matchesSealBloomBit(
										cache.bloom.bytes,
										cache.bloom.seeds,
										'__s1__',
										words[offset] ?? '',
									)
								: matchesSealBloomBit(
										cache.bloom.bytes,
										cache.bloom.seeds,
										`__s2__:${words[offset] ?? ''}`,
										words[offset + 1] ?? '',
									)
						if (!hit) continue
						const windowHMAC = computeKeyedHMAC(
							cache.key,
							words.slice(offset, offset + width).join(' '),
						)
						if (widthSet.has(windowHMAC)) {
							return Object.freeze({
								clean: false,
								match: 'shingle_hmac',
								detail: `${String(width)}-word window match`,
							})
						}
					}
				}
			}
		}

		if (cache.entities.size > 0) {
			const hasSingleEntity = this.#hasSingleEntity
			const hasMultiTicker = this.#hasMultiTicker
			if (hasSingleEntity || hasMultiTicker) {
				const entityHit = this.#scanEntities(
					normalizedCandidate,
					words,
					isAscii,
					cache,
					hasSingleEntity,
					hasMultiTicker,
				)
				if (entityHit !== undefined) return entityHit
			}
		}

		return Object.freeze({ clean: true })
	}

	/** Validates sealed look ledgers against look limits, append-only snapshot baselines, and `before` mid-run invariance. */
	ledgers(
		paths?: readonly string[],
		before?: Readonly<Record<string, string | undefined>>,
	): Readonly<Record<string, string | undefined>> {
		const explicitPaths = paths === undefined ? new Set<string>() : new Set(paths)
		const basePaths = paths ?? DEFAULT_SEAL_LEDGERS
		const wasWarm = this.#cache !== undefined || this.#db !== undefined
		this.#assertVaultDatabaseSafe()
		this.#assertVaultPathSafe(this.#keyPath, 'seal HMAC key path')
		if (wasWarm) {
			this.#refreshIfVaultStale()
		}
		const snapshotLedgers =
			wasWarm || existsSync(this.#dbPath) ? this.snapshot().ledgers : undefined
		const baselines = snapshotLedgers === undefined ? undefined : this.#baselines
		const targetPaths =
			snapshotLedgers === undefined
				? [...new Set(basePaths)]
				: [...new Set([...basePaths, ...Object.keys(snapshotLedgers)])]
		const inspected = this.#inspectLedgers(targetPaths, before, explicitPaths, snapshotLedgers)
		const current = inspected.hashes
		const liveEntries = inspected.entries

		if (snapshotLedgers !== undefined) {
			for (const [ledgerPath, snapHash] of Object.entries(snapshotLedgers)) {
				const liveHash = current[ledgerPath]
				const liveList = liveEntries[ledgerPath]
				if (snapHash !== undefined && liveHash === undefined) {
					throw new FoundryError(
						`Sealed look ledger "${ledgerPath}" disappeared after seal snapshot.`,
						{ code: 'LOOK', context: { ledger: ledgerPath } },
					)
				}
				if (baselines !== undefined) {
					const baseList = baselines[ledgerPath]
					if (
						baseList !== undefined &&
						(liveList === undefined ||
							liveList.length < baseList.length ||
							baseList.some((digest, idx) => liveList[idx] !== digest))
					) {
						throw new FoundryError(
							`Sealed look ledger "${ledgerPath}" was truncated or rolled back after seal snapshot.`,
							{ code: 'LOOK', context: { ledger: ledgerPath } },
						)
					}
				} else if (
					snapHash !== undefined &&
					liveHash !== snapHash &&
					(liveList?.length ?? 0) === 0
				) {
					throw new FoundryError(
						`Sealed look ledger "${ledgerPath}" was truncated after seal snapshot.`,
						{ code: 'LOOK', context: { ledger: ledgerPath } },
					)
				}
			}
		}
		return current
	}

	/** Releases open SQLite handles, cached HMAC sets, and zeroed in-memory key material. */
	close(): void {
		this.#dataVersionStmt = undefined
		this.#wordH1 = undefined
		this.#wordH2 = undefined
		if (this.#db !== undefined) {
			this.#db.close()
			this.#db = undefined
		}
		if (this.#key !== undefined) {
			this.#key.fill(0)
			this.#key = undefined
		}
		this.#cache = undefined
		this.#baselines = undefined
		this.#lastChecked = 0
		this.#ent1PrefixH1 = 0
		this.#ent1PrefixH2 = 0
		this.#ent2PrefixH1 = 0
		this.#ent2PrefixH2 = 0
		this.#bloomMask = 0
		this.#hasEntity4 = false
		this.#hasShortWindow = false
		this.#hasSingleEntity = false
		this.#hasMultiTicker = false
		this.#vaultState = undefined
		this.#digest = FOUNDRY_ZERO_DIGEST
	}

	#inspectLedgers(
		paths: readonly string[],
		before?: Readonly<Record<string, string | undefined>>,
		required: ReadonlySet<string> = new Set(),
		snapshotLedgers?: Readonly<Record<string, string | undefined>>,
	): {
		readonly hashes: Readonly<Record<string, string | undefined>>
		readonly entries: Readonly<Record<string, readonly string[] | undefined>>
	} {
		const hashPairs: Array<readonly [string, string | undefined]> = []
		const entryPairs: Array<readonly [string, readonly string[] | undefined]> = []
		for (const itemPath of paths) {
			if (!isString(itemPath) || itemPath.trim().length === 0 || /\p{Cc}/u.test(itemPath)) {
				throw new FoundryError(`Invalid sealed look ledger path "${String(itemPath)}".`, {
					code: 'SEAL',
					context: { ledger: String(itemPath) },
				})
			}
			const full = resolve(itemPath)
			this.#assertVaultPathSafe(full, 'sealed look ledger')
			if (!existsSync(full)) {
				if (before !== undefined && before[itemPath] !== undefined) {
					throw new FoundryError(`Sealed look ledger disappeared during run at "${itemPath}".`, {
						code: 'LOOK',
						context: { ledger: itemPath },
					})
				}
				if (snapshotLedgers !== undefined && snapshotLedgers[itemPath] !== undefined) {
					throw new FoundryError(
						`Sealed look ledger "${itemPath}" disappeared after seal snapshot.`,
						{ code: 'LOOK', context: { ledger: itemPath } },
					)
				}
				if (required.has(itemPath)) {
					throw new FoundryError(`Sealed look ledger missing at "${itemPath}".`, {
						code: 'SEAL',
						context: { ledger: itemPath },
					})
				}
				hashPairs.push([itemPath, undefined])
				entryPairs.push([itemPath, undefined])
				continue
			}
			const ledgerStat = attempt(() => lstatSync(full))
			if (!ledgerStat.success || ledgerStat.value.isSymbolicLink() || !ledgerStat.value.isFile()) {
				throw new FoundryError(`Refused symlinked or non-file sealed look ledger "${itemPath}".`, {
					code: 'SEAL',
					context: { ledger: itemPath },
				})
			}
			const raw = readFileSync(full, 'utf8')
			const parsed = parseFoundryValue(raw, isArray)
			if (parsed === undefined || parsed.length > FOUNDRY_LOOK_LIMIT) {
				throw new FoundryError(
					`Sealed look ledger exceeded limit ${FOUNDRY_LOOK_LIMIT} or is malformed at "${itemPath}".`,
					{ code: 'LOOK', context: { ledger: itemPath, limit: FOUNDRY_LOOK_LIMIT } },
				)
			}
			const hash = createHash('sha256').update(raw, 'utf8').digest('hex')
			const entryDigests = Object.freeze(
				parsed.map((entry) => {
					const canonical = canonicalStringify(entry)
					if (canonical === undefined) {
						throw new FoundryError(
							`Sealed look ledger contains non-canonical entry at "${itemPath}".`,
							{ code: 'LOOK', context: { ledger: itemPath } },
						)
					}
					return createHash('sha256').update(canonical, 'utf8').digest('hex')
				}),
			)
			if (before !== undefined && before[itemPath] !== hash) {
				throw new FoundryError(`Sealed look ledger mutated during run at "${itemPath}".`, {
					code: 'LOOK',
					context: { ledger: itemPath },
				})
			}
			hashPairs.push([itemPath, hash])
			entryPairs.push([itemPath, entryDigests])
		}
		return Object.freeze({
			hashes: Object.freeze(Object.fromEntries(hashPairs)),
			entries: Object.freeze(Object.fromEntries(entryPairs)),
		})
	}

	#computeLedgersHMAC(
		key: Uint8Array,
		hashes: Readonly<Record<string, string | undefined>>,
		entries: Readonly<Record<string, readonly string[] | undefined>>,
	): string {
		const hasher = createHmac('sha256', key)
		hasher.update(`${SealGuard.#LEDGER_HMAC_LABEL}\n`)
		const allKeys = [...new Set([...Object.keys(hashes), ...Object.keys(entries)])].sort((a, b) =>
			a < b ? -1 : a > b ? 1 : 0,
		)
		for (const ledgerPath of allKeys) {
			const hashVal = hashes[ledgerPath]
			const entryList = entries[ledgerPath]
			hasher.update(`path:${ledgerPath}\0`)
			hasher.update(`hash:${hashVal ?? 'MISSING'}\0`)
			hasher.update(`entries:${entryList === undefined ? 'MISSING' : entryList.join(',')}\n`)
		}
		return hasher.digest('hex')
	}

	#verifyLedgerBaselines(
		key: Uint8Array,
		ledgersOut: Readonly<Record<string, string | undefined>>,
		rawLedgerEntries: unknown,
		rawLedgersHMAC: string,
	): Readonly<Record<string, readonly string[] | undefined>> {
		if (!isString(rawLedgerEntries)) {
			throw new FoundryError('Seal vault snapshot contains corrupt look-ledger entries metadata.', {
				code: 'SEAL',
			})
		}
		const ledgerEntriesParsed = parseFoundryValue(rawLedgerEntries, isRecord)
		if (ledgerEntriesParsed === undefined) {
			throw new FoundryError('Seal vault snapshot contains corrupt look-ledger entries metadata.', {
				code: 'SEAL',
			})
		}
		const baselinePairs = Object.entries(ledgerEntriesParsed).map(
			([k, v]): readonly [string, readonly string[] | undefined] => {
				if (v === null) return [k, undefined]
				if (isArray(v)) {
					const digests: string[] = []
					for (const el of v) {
						if (!isString(el) || !SealGuard.#HEX_DIGEST_PATTERN.test(el)) {
							throw new FoundryError(`Invalid look-ledger entry baseline for "${k}".`, {
								code: 'SEAL',
							})
						}
						digests.push(el)
					}
					return [k, Object.freeze(digests)]
				}
				throw new FoundryError(`Invalid look-ledger entry baseline for "${k}".`, {
					code: 'SEAL',
				})
			},
		)
		const entriesOut = Object.freeze(Object.fromEntries(baselinePairs))
		const ledgerKeys = Object.keys(ledgersOut)
		const entryKeys = Object.keys(entriesOut)
		if (
			ledgerKeys.length !== entryKeys.length ||
			ledgerKeys.some(
				(k) =>
					!Object.hasOwn(entriesOut, k) ||
					(ledgersOut[k] === undefined) !== (entriesOut[k] === undefined),
			)
		) {
			throw new FoundryError('Seal vault look-ledger metadata keys do not match entry baselines.', {
				code: 'SEAL',
			})
		}
		if (rawLedgersHMAC !== this.#computeLedgersHMAC(key, ledgersOut, entriesOut)) {
			throw new FoundryError(
				'Seal vault look-ledger HMAC verification failed; vault may be tampered or damaged.',
				{ code: 'SEAL' },
			)
		}
		return entriesOut
	}

	#ensureReadDB(): SQLiteDatabaseInterface {
		if (this.#db !== undefined) return this.#db
		this.#assertVaultDatabaseSafe()
		if (!existsSync(this.#dbPath)) {
			throw new FoundryError(`Seal vault not found at "${this.#dbPath}".`, { code: 'SEAL' })
		}
		const db = createSQLiteDatabase({ path: this.#dbPath, readonly: true, timeout: 5000 })
		try {
			db.connect()
			verifySealVaultSchema(db)
			const dataVersionStmt = db.prepare('PRAGMA data_version')
			this.#db = db
			this.#dataVersionStmt = dataVersionStmt
			return db
		} catch (error) {
			this.#dataVersionStmt = undefined
			db.close()
			this.close()
			throw error
		}
	}

	#ensureKey(): Uint8Array {
		if (this.#key !== undefined) return this.#key
		this.#assertVaultPathSafe(this.#keyPath, 'seal HMAC key path')
		const keyStatOutcome = attempt(() => lstatSync(this.#keyPath))
		if (!keyStatOutcome.success) {
			throw new FoundryError(`Seal HMAC key missing at "${this.#keyPath}".`, { code: 'SEAL' })
		}
		if (keyStatOutcome.value.isSymbolicLink() || !keyStatOutcome.value.isFile()) {
			throw new FoundryError(`Refused symlinked or non-file seal HMAC key "${this.#keyPath}".`, {
				code: 'SEAL',
			})
		}
		if (process.platform !== 'win32' && (keyStatOutcome.value.mode & 0o077) !== 0) {
			throw new FoundryError(
				`Seal HMAC key "${this.#keyPath}" has overly permissive mode; expected 0600.`,
				{ code: 'SEAL' },
			)
		}
		const rawKey = readFileSync(this.#keyPath)
		const key = new Uint8Array(rawKey)
		rawKey.fill(0)
		if (key.length < 16) {
			key.fill(0)
			throw new FoundryError(`Seal HMAC key invalid at "${this.#keyPath}".`, { code: 'SEAL' })
		}
		this.#key = key
		return key
	}

	#ensureCache(throttle = false): SealGuardCache {
		this.#refreshIfVaultStale(throttle)
		if (this.#cache !== undefined) return this.#cache
		try {
			const db = this.#ensureReadDB()
			const key = this.#ensureKey()
			const snapRow = db.prepare('SELECT * FROM seal_snapshot WHERE id = 1').get()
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
			const expectedKeyCheck = computeKeyedHMAC(key, DEFAULT_SEAL_KEY_CHECK_LABEL)
			const storedKeyCheck = readSQLiteString(snapRow, 'key_check_hmac')
			if (storedKeyCheck !== expectedKeyCheck) {
				throw new FoundryError('Seal vault key verification failed: key does not match snapshot.', {
					code: 'SEAL',
				})
			}

			const windowsParsed = parseFoundryValue(readSQLiteString(snapRow, 'windows_json'), isArray)
			if (
				windowsParsed === undefined ||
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
			const storedBloomHMAC = readSQLiteString(snapRow, 'bloom_hmac')
			const actualBloomHMAC = computeKeyedBufferHMAC(key, bloomRaw)
			if (storedBloomHMAC !== actualBloomHMAC) {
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
			const ledgersParsed = parseFoundryValue(readSQLiteString(snapRow, 'ledgers_json'), isRecord)
			if (ledgersParsed === undefined) {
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
			const rawLedgersHMAC = snapRow['ledgers_hmac']
			const rawLedgerEntries = snapRow['ledger_entries_json']
			const hasV2Columns = rawLedgersHMAC !== undefined || rawLedgerEntries !== undefined
			const isV2Ledgers = isString(rawLedgersHMAC) && rawLedgersHMAC.length > 0
			if (hasV2Columns && !isV2Ledgers && (rawLedgersHMAC !== '' || rawLedgerEntries !== '{}')) {
				throw new FoundryError(
					'Seal vault snapshot contains inconsistent look-ledger integrity columns.',
					{ code: 'SEAL' },
				)
			}
			const loadedBaselines = isV2Ledgers
				? this.#verifyLedgerBaselines(key, ledgersOut, rawLedgerEntries, rawLedgersHMAC)
				: undefined

			const loadedFileDigests = new Set<string>()
			for (const row of db.prepare('SELECT sha256 FROM sealed_file_digests').iterate()) {
				const sha = readSQLiteString(row, 'sha256')
				if (sha.length !== 64) {
					throw new FoundryError('Seal vault contains corrupt file digest entry.', { code: 'SEAL' })
				}
				loadedFileDigests.add(sha)
			}

			const exactHMACs = new Set<string>()
			for (const row of db.prepare('SELECT hmac FROM sealed_record_hmacs').iterate()) {
				const h = readSQLiteString(row, 'hmac')
				if (h.length !== 64) {
					throw new FoundryError('Seal vault contains corrupt record HMAC entry.', { code: 'SEAL' })
				}
				exactHMACs.add(h)
			}

			const shingleHMACs = new Map<number, Set<string>>(
				this.#windows.map((w) => [w, new Set<string>()] as const),
			)
			for (const row of db
				.prepare('SELECT window_size, hmac FROM sealed_shingle_hmacs')
				.iterate()) {
				const w = readSQLiteNumber(row, 'window_size', -1)
				const h = readSQLiteString(row, 'hmac')
				const target = shingleHMACs.get(w)
				if (target === undefined || h.length !== 64) {
					throw new FoundryError(
						`Seal vault contains invalid shingle entry for window ${String(w)}.`,
						{ code: 'SEAL' },
					)
				}
				target.add(h)
			}
			const totalShingles = [...shingleHMACs.values()].reduce((acc, set) => acc + set.size, 0)

			const entityHMACs = new Set<string>()
			for (const row of db.prepare('SELECT hmac FROM sealed_entity_hmacs').iterate()) {
				const h = readSQLiteString(row, 'hmac')
				if (h.length !== 64) {
					throw new FoundryError('Seal vault contains corrupt entity HMAC entry.', { code: 'SEAL' })
				}
				entityHMACs.add(h)
			}

			if (
				loadedFileDigests.size !== expectedFiles ||
				exactHMACs.size !== expectedRecords ||
				totalShingles !== shinglesCount ||
				entityHMACs.size !== expectedEntities
			) {
				throw new FoundryError(
					'Seal vault row counts mismatch snapshot totals; refusing incomplete vault.',
					{ code: 'SEAL' },
				)
			}

			const verifyHasher = createHmac('sha256', key)
			verifyHasher.update(`normalizer:${String(DEFAULT_SEAL_NORMALIZER_VERSION)}\n`)
			verifyHasher.update(`bloom_bytes:${String(bloomBytes)}\n`)
			verifyHasher.update(`bloom_hmac:${actualBloomHMAC}\n`)
			verifyHasher.update(`key_check:${storedKeyCheck}\n`)
			verifyHasher.update(`windows:${this.#windows.join(',')}\n`)
			verifyHasher.update(`files:${[...loadedFileDigests].sort().join(',')}\n`)
			for (const recHMAC of [...exactHMACs].sort()) {
				verifyHasher.update(`record:${recHMAC}\n`)
			}
			for (const width of this.#windows) {
				for (const shHMAC of [...(shingleHMACs.get(width) ?? [])].sort()) {
					verifyHasher.update(`shingle:${String(width)}:${shHMAC}\n`)
				}
			}
			for (const entHMAC of [...entityHMACs].sort()) {
				verifyHasher.update(`entity:${entHMAC}\n`)
			}
			if (isV2Ledgers) {
				verifyHasher.update(SealGuard.#LEDGER_DECOUPLED_LINE)
			} else {
				for (const [k, v] of Object.entries(ledgersOut).sort(([a], [b]) =>
					a < b ? -1 : a > b ? 1 : 0,
				)) {
					verifyHasher.update(`ledger:${k}=${v ?? ''}\n`)
				}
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
				records: exactHMACs.size,
				shingles: totalShingles,
				entities: entityHMACs.size,
				ledgers: Object.freeze(ledgersOut),
			})
			const minWindow = Math.min(...this.#windows)
			const bloomSeeds = deriveSealBloomSeeds(key)
			let e1 = bloomSeeds[0] ^ 0x9e3779b9
			let e2 = bloomSeeds[1] ^ 0x85ebca6b
			const entPfx = '__ent__'
			for (let idx = 0; idx < entPfx.length; idx += 1) {
				const code = entPfx.charCodeAt(idx)
				e1 = Math.imul(e1 ^ code, 0x01000193) >>> 0
				e2 = Math.imul(e2 ^ (code + bloomSeeds[2]), 0x85ebca6b) >>> 0
			}
			this.#ent1PrefixH1 = Math.imul(e1 ^ 0xff, 0x01000193) >>> 0
			this.#ent1PrefixH2 = Math.imul(e2 ^ 0x55, 0xc2b2ae35) >>> 0
			let p1 = bloomSeeds[0] ^ 0x9e3779b9
			let p2 = bloomSeeds[1] ^ 0x85ebca6b
			const pfx = '__ent2__:'
			for (let idx = 0; idx < pfx.length; idx += 1) {
				const code = pfx.charCodeAt(idx)
				p1 = Math.imul(p1 ^ code, 0x01000193) >>> 0
				p2 = Math.imul(p2 ^ (code + bloomSeeds[2]), 0x85ebca6b) >>> 0
			}
			this.#ent2PrefixH1 = p1
			this.#ent2PrefixH2 = p2
			this.#hasEntity4 =
				entityHMACs.size > 0 && matchesSealBloomBit(bloomRaw, bloomSeeds, '__mode__', 'entity4')
			this.#hasShortWindow = matchesSealBloomBit(bloomRaw, bloomSeeds, '__mode__', 'short_window')
			this.#hasSingleEntity =
				entityHMACs.size > 0 &&
				matchesSealBloomBit(bloomRaw, bloomSeeds, '__mode__', 'single_entity')
			this.#hasMultiTicker =
				entityHMACs.size > 0 &&
				matchesSealBloomBit(bloomRaw, bloomSeeds, '__mode__', 'multi_ticker')
			const cache: SealGuardCache = Object.freeze({
				key,
				bloom: Object.freeze({
					bytes: bloomRaw,
					seeds: bloomSeeds,
				}),
				minimum: minWindow,
				records: exactHMACs,
				shingles: shingleHMACs,
				entities: entityHMACs,
				files: loadedFileDigests,
				snapshot,
			})
			const dbStatOutcome = attempt(() => lstatSync(this.#dbPath))
			if (
				!dbStatOutcome.success ||
				dbStatOutcome.value.isSymbolicLink() ||
				!dbStatOutcome.value.isFile()
			) {
				throw new FoundryError(`Refused symlinked or non-file seal vault "${this.#dbPath}".`, {
					code: 'SEAL',
				})
			}
			const keyStatOutcome = attempt(() => lstatSync(this.#keyPath))
			if (
				!keyStatOutcome.success ||
				keyStatOutcome.value.isSymbolicLink() ||
				!keyStatOutcome.value.isFile() ||
				(process.platform !== 'win32' && (keyStatOutcome.value.mode & 0o077) !== 0)
			) {
				throw new FoundryError(`Refused symlinked or non-file seal HMAC key "${this.#keyPath}".`, {
					code: 'SEAL',
				})
			}
			const dbStat = dbStatOutcome.value
			const keyStat = keyStatOutcome.value
			const keyDigest = createHash('sha256').update(key).digest('hex')
			const dataVersionStmt = this.#dataVersionStmt ?? db.prepare('PRAGMA data_version')
			this.#dataVersionStmt = dataVersionStmt
			const dataVersion = readSQLiteNumber(dataVersionStmt.get(), 'data_version', -1)
			this.#cache = cache
			this.#baselines = loadedBaselines
			const bloomBitCount = bloomRaw.length * 8
			this.#bloomMask = (bloomBitCount & (bloomBitCount - 1)) === 0 ? bloomBitCount - 1 : 0
			this.#digest = storedDigest
			this.#lastChecked = Date.now()
			this.#vaultState = Object.freeze({
				mtimeMs: dbStat.mtimeMs,
				size: dbStat.size,
				ino: dbStat.ino,
				dataVersion,
				keyMtimeMs: keyStat.mtimeMs,
				keySize: keyStat.size,
				keyIno: keyStat.ino,
				keyMode: keyStat.mode,
				keyDigest,
			})
			return cache
		} catch (error) {
			this.close()
			throw error
		}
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
		if (!this.#matchesEnt1BloomBit(cache, token)) {
			return false
		}
		return cache.entities.has(computeKeyedHMAC(cache.key, `entity:${token}`))
	}

	#matchesEnt1BloomBit(cache: SealGuardCache, token: string): boolean {
		const bloom = cache.bloom.bytes
		const s3 = cache.bloom.seeds[3]
		let rawH1 = this.#ent1PrefixH1
		for (let idx = 0; idx < token.length; idx += 1) {
			rawH1 = Math.imul(rawH1 ^ (token.charCodeAt(idx) + s3), 0x01000193) >>> 0
		}
		const bitCount = bloom.length * 8
		const h1Mixed = rawH1 ^ (rawH1 >>> 16)
		const h1 = this.#bloomMask !== 0 ? h1Mixed & this.#bloomMask : (h1Mixed >>> 0) % bitCount
		if (((bloom[h1 >>> 3] ?? 0) & (1 << (h1 & 7))) === 0) return false
		let rawH2 = this.#ent1PrefixH2
		for (let idx = 0; idx < token.length; idx += 1) {
			rawH2 = Math.imul(rawH2 ^ token.charCodeAt(idx), 0x27d4eb2f) >>> 0
		}
		const h2Mixed = rawH2 ^ (rawH2 >>> 15)
		const h2 = this.#bloomMask !== 0 ? h2Mixed & this.#bloomMask : (h2Mixed >>> 0) % bitCount
		return ((bloom[h2 >>> 3] ?? 0) & (1 << (h2 & 7))) !== 0
	}

	#matchesEnt1BloomSlice(cache: SealGuardCache, text: string, start: number, end: number): boolean {
		const bloom = cache.bloom.bytes
		const s3 = cache.bloom.seeds[3]
		let rawH1 = this.#ent1PrefixH1
		for (let idx = start; idx < end; idx += 1) {
			const raw = text.charCodeAt(idx)
			const code = raw >= 65 && raw <= 90 ? raw + 32 : raw
			rawH1 = Math.imul(rawH1 ^ (code + s3), 0x01000193) >>> 0
		}
		const bitCount = bloom.length * 8
		const h1Mixed = rawH1 ^ (rawH1 >>> 16)
		const h1 = this.#bloomMask !== 0 ? h1Mixed & this.#bloomMask : (h1Mixed >>> 0) % bitCount
		if (((bloom[h1 >>> 3] ?? 0) & (1 << (h1 & 7))) === 0) return false
		let rawH2 = this.#ent1PrefixH2
		for (let idx = start; idx < end; idx += 1) {
			const raw = text.charCodeAt(idx)
			const code = raw >= 65 && raw <= 90 ? raw + 32 : raw
			rawH2 = Math.imul(rawH2 ^ code, 0x27d4eb2f) >>> 0
		}
		const h2Mixed = rawH2 ^ (rawH2 >>> 15)
		const h2 = this.#bloomMask !== 0 ? h2Mixed & this.#bloomMask : (h2Mixed >>> 0) % bitCount
		return ((bloom[h2 >>> 3] ?? 0) & (1 << (h2 & 7))) !== 0
	}

	#stripPossessive(token: string): string {
		if (token.endsWith("'s") && token.length > 2) return token.slice(0, -2)
		if (token.endsWith("'") && token.length > 1) return token.slice(0, -1)
		return token
	}

	#matchesPunctSingleEntity(
		token: string,
		hasApos: boolean,
		hasSplit: boolean,
		hasAmp: boolean,
		cache: SealGuardCache,
		seenSingles: Set<string>,
	): boolean {
		const baseToken = hasApos ? this.#stripPossessive(token) : token
		for (const variant of baseToken === token ? [token] : [token, baseToken]) {
			if (!seenSingles.has(variant)) {
				seenSingles.add(variant)
				if (this.#matchesSingleEntity(variant, cache)) return true
			}
			if (hasSplit || hasAmp) {
				if (hasSplit) {
					const dotted = variant.replace(/[/._-]+/gu, '.')
					if (dotted !== variant && !seenSingles.has(dotted)) {
						seenSingles.add(dotted)
						if (this.#matchesSingleEntity(dotted, cache)) return true
					}
					for (const seg of variant.split(/[/._-]+/u)) {
						if (seg.length === 0) continue
						const baseSeg = this.#stripPossessive(seg)
						if (!seenSingles.has(seg)) {
							seenSingles.add(seg)
							if (this.#matchesSingleEntity(seg, cache)) return true
						}
						if (baseSeg !== seg && !seenSingles.has(baseSeg)) {
							seenSingles.add(baseSeg)
							if (this.#matchesSingleEntity(baseSeg, cache)) return true
						}
						if (!hasAmp) {
							const firstCode = seg.charCodeAt(0)
							if (
								seg.length >= 4 &&
								seg.length <= 10 &&
								firstCode >= 48 &&
								firstCode <= 57 &&
								/^\d{4,10}$/u.test(seg)
							) {
								const digits = seg.replace(/^0+/u, '')
								const cik = `cik:${digits.length === 0 ? '0' : digits}`
								if (!seenSingles.has(cik)) {
									seenSingles.add(cik)
									if (this.#matchesSingleEntity(cik, cache)) return true
								}
							}
						}
					}
				}
				if (hasAmp) {
					for (const part of variant.split(/[&/._-]+/u)) {
						if (part.length === 0) continue
						const basePart = this.#stripPossessive(part)
						if (!seenSingles.has(part)) {
							seenSingles.add(part)
							if (this.#matchesSingleEntity(part, cache)) return true
						}
						if (basePart !== part && !seenSingles.has(basePart)) {
							seenSingles.add(basePart)
							if (this.#matchesSingleEntity(basePart, cache)) return true
						}
						const firstCode = part.charCodeAt(0)
						if (
							part.length >= 4 &&
							part.length <= 10 &&
							firstCode >= 48 &&
							firstCode <= 57 &&
							/^\d{4,10}$/u.test(part)
						) {
							const digits = part.replace(/^0+/u, '')
							const cik = `cik:${digits.length === 0 ? '0' : digits}`
							if (!seenSingles.has(cik)) {
								seenSingles.add(cik)
								if (this.#matchesSingleEntity(cik, cache)) return true
							}
						}
					}
				}
			} else {
				const firstCode = variant.charCodeAt(0)
				if (
					variant.length >= 4 &&
					variant.length <= 10 &&
					firstCode >= 48 &&
					firstCode <= 57 &&
					/^\d{4,10}$/u.test(variant)
				) {
					const digits = variant.replace(/^0+/u, '')
					const cik = `cik:${digits.length === 0 ? '0' : digits}`
					if (!seenSingles.has(cik)) {
						seenSingles.add(cik)
						if (this.#matchesSingleEntity(cik, cache)) return true
					}
				}
			}
		}
		return false
	}

	#scanAsciiSingleEntities(normalizedText: string, cache: SealGuardCache): boolean {
		const len = normalizedText.length
		const state: {
			i: number
			allDigits: boolean
			hasApos: boolean
			hasSplit: boolean
			hasAmp: boolean
			seenSingles: Set<string> | undefined
		} = {
			i: 0,
			allDigits: false,
			hasApos: false,
			hasSplit: false,
			hasAmp: false,
			seenSingles: undefined,
		}
		while (state.i < len) {
			const r0 = normalizedText.charCodeAt(state.i)
			const c0 = r0 >= 65 && r0 <= 90 ? r0 + 32 : r0
			if (c0 === 38) {
				if (this.#matchesSingleEntity('&', cache)) return true
				state.i += 1
				continue
			}
			const isStartAlnum = (c0 >= 97 && c0 <= 122) || (c0 >= 48 && c0 <= 57)
			const isDollarStart =
				c0 === 36 &&
				state.i + 1 < len &&
				(((normalizedText.charCodeAt(state.i + 1) | 32) >= 97 &&
					(normalizedText.charCodeAt(state.i + 1) | 32) <= 122) ||
					(normalizedText.charCodeAt(state.i + 1) >= 48 &&
						normalizedText.charCodeAt(state.i + 1) <= 57))
			if (!isStartAlnum && !isDollarStart) {
				state.i += 1
				continue
			}
			const tokenStart = isDollarStart ? state.i + 1 : state.i
			const firstCode = isDollarStart ? normalizedText.charCodeAt(tokenStart) : r0
			state.allDigits = firstCode >= 48 && firstCode <= 57
			state.hasApos = false
			state.hasSplit = false
			state.hasAmp = false
			state.i = tokenStart + 1
			while (state.i < len) {
				const ri = normalizedText.charCodeAt(state.i)
				const ci = ri >= 65 && ri <= 90 ? ri + 32 : ri
				if (ci >= 48 && ci <= 57) {
					state.i += 1
					continue
				}
				if (ci >= 97 && ci <= 122) {
					state.allDigits = false
					state.i += 1
					continue
				}
				if (
					state.i + 1 < len &&
					(ci === 38 || ci === 39 || ci === 47 || ci === 46 || ci === 95 || ci === 45)
				) {
					const rn = normalizedText.charCodeAt(state.i + 1)
					const cn = rn >= 65 && rn <= 90 ? rn + 32 : rn
					if ((cn >= 97 && cn <= 122) || (cn >= 48 && cn <= 57)) {
						state.allDigits = false
						if (ci === 39) state.hasApos = true
						else if (ci === 38) state.hasAmp = true
						else state.hasSplit = true
						state.i += 2
						continue
					}
				}
				break
			}
			if (state.i < len && normalizedText.charCodeAt(state.i) === 39) {
				state.allDigits = false
				state.hasApos = true
				state.i += 1
			}
			const end = state.i
			if (end <= tokenStart) continue
			if (!state.hasApos && !state.hasSplit && !state.hasAmp) {
				if (this.#matchesEnt1BloomSlice(cache, normalizedText, tokenStart, end)) {
					const token = normalizedText.slice(tokenStart, end).toLowerCase()
					if (cache.entities.has(computeKeyedHMAC(cache.key, `entity:${token}`))) return true
				}
				const tokenLen = end - tokenStart
				if (state.allDigits && tokenLen >= 4 && tokenLen <= 10) {
					const digits = normalizedText.slice(tokenStart, end).replace(/^0+/u, '')
					if (this.#matchesSingleEntity(`cik:${digits.length === 0 ? '0' : digits}`, cache)) {
						return true
					}
				}
			} else {
				const token = normalizedText.slice(tokenStart, end).toLowerCase()
				if (state.seenSingles === undefined) state.seenSingles = new Set<string>()
				if (
					this.#matchesPunctSingleEntity(
						token,
						state.hasApos,
						state.hasSplit,
						state.hasAmp,
						cache,
						state.seenSingles,
					)
				) {
					return true
				}
			}
		}
		return false
	}

	#scanEntities(
		normalizedText: string,
		words: readonly string[],
		isAscii: boolean,
		cache: SealGuardCache,
		hasSingleEntity: boolean,
		hasMultiTicker: boolean,
	): SealCheckResult | undefined {
		const matched =
			hasSingleEntity && !hasMultiTicker && isAscii && !words.some((word) => word.startsWith('cik'))
				? this.#scanAsciiSingleEntities(normalizedText, cache)
				: matchesSealEntityText(normalizedText, {
						singles: hasSingleEntity,
						phrases: hasMultiTicker,
						limit: DEFAULT_SEAL_MAX_ENTITY_WORDS,
						words,
						single: (candidate) => this.#matchesSingleEntity(candidate, cache),
						pair: (first, second) => this.#matchesEnt2BloomBit(cache, first, second),
						phrase: (phrase) => cache.entities.has(computeKeyedHMAC(cache.key, `entity:${phrase}`)),
					})
		return matched
			? Object.freeze({
					clean: false,
					match: 'entity_hmac',
					detail: 'sealed entity match',
				})
			: undefined
	}

	#assertVaultDatabaseSafe(): void {
		for (const suffix of ['', '-wal', '-shm']) {
			const filePath = `${this.#dbPath}${suffix}`
			this.#assertVaultPathSafe(filePath, 'seal vault database path')
			const stat = attempt(() => lstatSync(filePath))
			if (stat.success && (stat.value.isSymbolicLink() || !stat.value.isFile())) {
				throw new FoundryError(`Refused symlinked or non-file seal vault "${filePath}".`, {
					code: 'SEAL',
				})
			}
		}
	}

	#assertVaultPathSafe(targetPath: string, label: string): void {
		if (!isString(targetPath) || targetPath.trim().length === 0 || /\p{Cc}/u.test(targetPath)) {
			throw new FoundryError(`Invalid ${label} "${String(targetPath)}".`, {
				code: 'SEAL',
			})
		}
		const outcome = attempt(() => assertNoSymlinkPath(targetPath))
		if (!outcome.success) {
			throw new FoundryError(`Refused symlinked ${label} "${targetPath}".`, {
				code: 'SEAL',
				cause: outcome.error,
			})
		}
	}

	#hashWords(
		words: readonly string[],
		seeds: readonly [number, number, number, number],
	): readonly [Uint32Array, Uint32Array] {
		const count = words.length
		const heldH1 = this.#wordH1
		const heldH2 = this.#wordH2
		const capacity =
			count > 32_768 ? count : Math.max(4096, 2 ** Math.ceil(Math.log2(Math.max(1, count))))
		const fits =
			count <= 32_768 &&
			heldH1 !== undefined &&
			heldH2 !== undefined &&
			heldH1.length >= count &&
			heldH2.length >= count
		const h1 = fits ? heldH1 : new Uint32Array(capacity)
		const h2 = fits ? heldH2 : new Uint32Array(capacity)
		if (!fits && count <= 32_768) {
			this.#wordH1 = h1
			this.#wordH2 = h2
		}
		const s2 = seeds[2]
		const s3 = seeds[3]
		for (let idx = 0; idx < words.length; idx += 1) {
			const word = words[idx] ?? ''
			let w1 = (seeds[0] ^ 0x9e3779b9) >>> 0
			let w2 = (seeds[1] ^ 0x85ebca6b) >>> 0
			for (let c = 0; c < word.length; c += 1) {
				const code = word.charCodeAt(c)
				w1 = Math.imul(w1 ^ code, 0x01000193) >>> 0
				w2 = Math.imul(w2 ^ (code + s2), 0x85ebca6b) >>> 0
			}
			h1[idx] = (w1 ^ s3) >>> 0
			h2[idx] = w2
		}
		return [h1, h2]
	}

	#setQuadBit(
		bloom: Uint8Array,
		tag: number,
		h1Arr: Uint32Array,
		h2Arr: Uint32Array,
		offset: number,
	): void {
		const bitCount = bloom.length * 8
		const raw1 =
			(Math.imul(
				Math.imul(
					Math.imul((tag ^ (h1Arr[offset] ?? 0)) >>> 0, 0x01000193) ^ (h1Arr[offset + 1] ?? 0),
					0x85ebca6b,
				) ^ (h1Arr[offset + 2] ?? 0),
				0xc2b2ae35,
			) ^
				(h1Arr[offset + 3] ?? 0)) >>>
			0
		const raw2 =
			(Math.imul(
				Math.imul(
					Math.imul((tag ^ 0x55aa55aa ^ (h2Arr[offset] ?? 0)) >>> 0, 0x27d4eb2f) ^
						(h2Arr[offset + 1] ?? 0),
					0x165667b1,
				) ^ (h2Arr[offset + 2] ?? 0),
				0x9e3779b1,
			) ^
				(h2Arr[offset + 3] ?? 0)) >>>
			0
		const b1 = ((raw1 ^ (raw1 >>> 16)) >>> 0) % bitCount
		const b2 = ((raw2 ^ (raw2 >>> 15)) >>> 0) % bitCount
		bloom[b1 >>> 3] = (bloom[b1 >>> 3] ?? 0) | (1 << (b1 & 7))
		bloom[b2 >>> 3] = (bloom[b2 >>> 3] ?? 0) | (1 << (b2 & 7))
	}

	#matchesEnt2BloomBit(cache: SealGuardCache, firstWord: string, secondWord: string): boolean {
		const bloom = cache.bloom.bytes
		const seeds = cache.bloom.seeds
		const s2 = seeds[2]
		const s3 = seeds[3]
		let midH1 = this.#ent2PrefixH1
		for (let idx = 0; idx < firstWord.length; idx += 1) {
			midH1 = Math.imul(midH1 ^ firstWord.charCodeAt(idx), 0x01000193) >>> 0
		}
		let rawH1 = Math.imul(midH1 ^ 0xff, 0x01000193) >>> 0
		for (let idx = 0; idx < secondWord.length; idx += 1) {
			rawH1 = Math.imul(rawH1 ^ (secondWord.charCodeAt(idx) + s3), 0x01000193) >>> 0
		}
		const bitCount = bloom.length * 8
		const b1Mixed = rawH1 ^ (rawH1 >>> 16)
		const b1 = this.#bloomMask !== 0 ? b1Mixed & this.#bloomMask : (b1Mixed >>> 0) % bitCount
		if (((bloom[b1 >>> 3] ?? 0) & (1 << (b1 & 7))) === 0) return false
		let midH2 = this.#ent2PrefixH2
		for (let idx = 0; idx < firstWord.length; idx += 1) {
			midH2 = Math.imul(midH2 ^ (firstWord.charCodeAt(idx) + s2), 0x85ebca6b) >>> 0
		}
		let rawH2 = Math.imul(midH2 ^ 0x55, 0xc2b2ae35) >>> 0
		for (let idx = 0; idx < secondWord.length; idx += 1) {
			rawH2 = Math.imul(rawH2 ^ secondWord.charCodeAt(idx), 0x27d4eb2f) >>> 0
		}
		const b2Mixed = rawH2 ^ (rawH2 >>> 15)
		const b2 = this.#bloomMask !== 0 ? b2Mixed & this.#bloomMask : (b2Mixed >>> 0) % bitCount
		return ((bloom[b2 >>> 3] ?? 0) & (1 << (b2 & 7))) !== 0
	}

	#matchesQuadBit(
		bloom: Uint8Array,
		tag: number,
		h1Arr: Uint32Array,
		h2Arr: Uint32Array,
		offset: number,
	): boolean {
		const raw1 =
			(Math.imul(
				Math.imul(
					Math.imul((tag ^ (h1Arr[offset] ?? 0)) >>> 0, 0x01000193) ^ (h1Arr[offset + 1] ?? 0),
					0x85ebca6b,
				) ^ (h1Arr[offset + 2] ?? 0),
				0xc2b2ae35,
			) ^
				(h1Arr[offset + 3] ?? 0)) >>>
			0
		const bitCount = bloom.length * 8
		const b1Mixed = raw1 ^ (raw1 >>> 16)
		const b1 = this.#bloomMask !== 0 ? b1Mixed & this.#bloomMask : (b1Mixed >>> 0) % bitCount
		if (((bloom[b1 >>> 3] ?? 0) & (1 << (b1 & 7))) === 0) return false
		const raw2 =
			(Math.imul(
				Math.imul(
					Math.imul((tag ^ 0x55aa55aa ^ (h2Arr[offset] ?? 0)) >>> 0, 0x27d4eb2f) ^
						(h2Arr[offset + 1] ?? 0),
					0x165667b1,
				) ^ (h2Arr[offset + 2] ?? 0),
				0x9e3779b1,
			) ^
				(h2Arr[offset + 3] ?? 0)) >>>
			0
		const b2Mixed = raw2 ^ (raw2 >>> 15)
		const b2 = this.#bloomMask !== 0 ? b2Mixed & this.#bloomMask : (b2Mixed >>> 0) % bitCount
		return ((bloom[b2 >>> 3] ?? 0) & (1 << (b2 & 7))) !== 0
	}
}
