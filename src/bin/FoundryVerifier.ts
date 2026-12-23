import type { LakeRawInput } from '@src/server'
import type {
	FoundryVerifierInput,
	FoundryVerifierInterface,
	FoundryVerifierOptions,
	FoundryVerifierResult,
} from './types.js'
import {
	attempt,
	defaultOption,
	isArray,
	isBoolean,
	isRecord,
	isString,
	optionalOption,
	resolveOptions,
	settle,
} from '@orkestrel/contract'
import { createSQLiteDatabase } from '@orkestrel/sqlite'
import { createHash } from 'node:crypto'
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import {
	classifyFoundryLicence,
	computeCanonicalDigest,
	FOUNDRY_APPLICATION_IDS,
	FOUNDRY_SOVEREIGN_LICENCES,
	FoundryError,
	parseFoundryValue,
	scrubFoundryPII,
} from '@src/core'
import {
	assertNoSymlinkPath,
	createCatalogStore,
	createDrivePublisher,
	createLakeExporter,
	createLakePipeline,
	createLakeRecleaner,
	createSealGuard,
	readReleaseManifestFile,
	readSQLiteNumber,
	resolveContainedReleasePath,
	ShardStore,
	verifyReleaseManifestChecksums,
	verifyReleaseSumsLedger,
} from '@src/server'
import { createLocalDriveClient } from './factories.js'
import {
	expectAsyncRefusal,
	expectFoundryRefusal,
	formatCLIError,
	refuseBinOptionFault,
} from './helpers.js'

/**
 * Executes independent seal, PII, zone isolation, and release verification checks.
 *
 * @example
 * ```ts
 * import { FoundryVerifier } from './FoundryVerifier.js'
 *
 * const verifier = new FoundryVerifier({ verbose: true })
 * const result = await verifier.execute()
 * ```
 */
export class FoundryVerifier implements FoundryVerifierInterface {
	readonly #verbose: boolean

	/**
	 * Creates an independent verifier configured with default verbosity.
	 *
	 * @param options - Optional default verbosity configuration
	 */
	constructor(options: FoundryVerifierOptions = {}) {
		const resolved = resolveOptions(
			options,
			{
				verbose: defaultOption(isBoolean, false),
			},
			{ door: 'FoundryVerifier', refuse: refuseBinOptionFault },
		)
		this.#verbose = resolved.verbose
	}

	/**
	 * Runs seal, scrub, isolation, release, and optional root checks inside a temporary workspace.
	 *
	 * @param input - Optional non-destructive target root and per-run verbosity override
	 * @returns Verification pass status, per-check boolean map, and detail lines
	 */
	async execute(input: FoundryVerifierInput = {}): Promise<FoundryVerifierResult> {
		const resolved = resolveOptions(
			input,
			{
				root: optionalOption(
					(value): value is string =>
						isString(value) && value.trim().length > 0 && !/\p{Cc}/u.test(value),
				),
				verbose: defaultOption(isBoolean, this.#verbose),
			},
			{ door: 'FoundryVerifier.execute', refuse: refuseBinOptionFault },
		)

		const workDir = mkdtempSync(join(tmpdir(), 'foundry-verify-'))
		try {
			const results = [
				await this.#executeCheck('seal', () =>
					this.#checkSeal(join(workDir, 'seal'), resolved.verbose),
				),
				await this.#executeCheck('scrub', () => this.#checkScrub(resolved.verbose)),
				await this.#executeCheck('isolation', () =>
					this.#checkIsolation(join(workDir, 'isolation'), resolved.verbose),
				),
				await this.#executeCheck('release', () =>
					this.#checkRelease(join(workDir, 'release'), resolved.verbose),
				),
				...(resolved.root === undefined
					? []
					: [
							await this.#executeCheck('root', () =>
								this.#checkWorkspaceRoot(resolved.root ?? '', resolved.verbose),
							),
						]),
			]
			const checks = Object.freeze(
				Object.fromEntries(results.map(([name, ok]) => [name, ok] as const)),
			)
			const details = Object.freeze(
				Object.fromEntries(results.map(([name, , detail]) => [name, detail] as const)),
			)
			return Object.freeze({
				passed: results.every(([, ok]) => ok),
				checks,
				details,
			})
		} finally {
			rmSync(workDir, { recursive: true, force: true })
		}
	}

	async #executeCheck(
		name: string,
		step: () => Promise<string> | string,
	): Promise<readonly [string, boolean, string]> {
		const outcome = await settle(() => Promise.resolve().then(step))
		if (!outcome.success) {
			return Object.freeze([name, false, formatCLIError(outcome.error)] as const)
		}
		return Object.freeze([name, true, outcome.value] as const)
	}

	#checkSeal(dir: string, verbose: boolean): string {
		mkdirSync(dir, { recursive: true })
		const sealedFile = join(dir, 'sealed-eval.jsonl')
		const sealedSentence =
			'alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike november oscar'
		writeFileSync(
			sealedFile,
			`${JSON.stringify({ prompt: sealedSentence, completion: 'quantum fiscal attestation period' })}\n`,
			'utf8',
		)
		const sealDB = join(dir, 'seal-exclusions.sqlite')
		const keyPath = join(dir, 'seal.key')
		const guard = createSealGuard({ database: sealDB, key: keyPath })
		try {
			guard.build({ sealed: [sealedFile], tickers: ['NVDA', 'AAPL'] })
			const exact = guard.scan(`${sealedSentence}\nquantum fiscal attestation period`)
			if (exact.clean || exact.match !== 'exact_hmac') {
				throw new FoundryError('Exact sealed match was not caught.', { code: 'SEAL' })
			}
			const shingle = guard.scan(
				'leading context alpha bravo charlie delta echo foxtrot golf hotel trailing context',
			)
			if (shingle.clean || shingle.match !== 'shingle_hmac') {
				throw new FoundryError('Shingle sealed match was not caught.', { code: 'SEAL' })
			}
			const entity = guard.scan('Quarterly NVDA operating margin commentary.')
			if (entity.clean || entity.match !== 'entity_hmac') {
				throw new FoundryError('Entity ticker match was not caught.', { code: 'SEAL' })
			}
			const benign = guard.scan('Completely unrelated benign sovereign finance narrative.')
			if (!benign.clean) {
				throw new FoundryError('Benign text falsely triggered SealGuard.', { code: 'SEAL' })
			}

			const safeDir = join(dir, 'sovereign-lake', 'v1')
			mkdirSync(safeDir, { recursive: true })
			guard.guard(safeDir)
			expectFoundryRefusal(
				() => guard.guard(join(dir, 'adapter-lake', 'leak.jsonl')),
				'SEAL',
				'adapter directory pattern guard',
			)
			expectFoundryRefusal(
				() => guard.guard(join(dir, 'stress-lake', 'leak.jsonl')),
				'SEAL',
				'stress directory pattern guard',
			)
			expectFoundryRefusal(
				() => guard.guard(join(dir, 'looks.json')),
				'SEAL',
				'looks.json path guard',
			)
		} finally {
			guard.close()
		}

		const rawDB = createSQLiteDatabase({ path: sealDB })
		rawDB.connect()
		try {
			rawDB.execute('UPDATE seal_snapshot SET bloom = zeroblob(16) WHERE id = 1;')
		} finally {
			rawDB.close()
		}
		const corruptGuard = createSealGuard({ database: sealDB, key: keyPath })
		try {
			expectFoundryRefusal(
				() => corruptGuard.scan('Any candidate text'),
				'SEAL',
				'corrupt Bloom filter fail-closed guard',
			)
		} finally {
			corruptGuard.close()
		}

		return verbose
			? 'exact/shingle/entity hits, EISDIR-safe dir guard, pattern refusal, and corrupt-Bloom fail-closed verified'
			: 'seal check passed'
	}

	#checkScrub(verbose: boolean): string {
		const pem = [
			'Header line',
			'-----BEGIN PRIVATE KEY-----',
			'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7',
			'-----END PRIVATE KEY-----',
			'Footer line',
		].join('\n')
		const pemResult = scrubFoundryPII(pem)
		if (
			pemResult.secrets < 1 ||
			pemResult.text.includes('BEGIN PRIVATE KEY') ||
			pemResult.text.includes('MIIEvQIB') ||
			!pemResult.text.includes('[SECRET]')
		) {
			throw new FoundryError('Multi-line PEM private key was not scrubbed.', { code: 'LEAK' })
		}

		const pipeTable = [
			'| Metric | Value |',
			'| --- | --- |',
			'| Address | 10.0.0.1 |',
			'| Release | v1.2.3.4 |',
		].join('\n')
		const tableResult = scrubFoundryPII(pipeTable)
		if (
			!tableResult.text.includes('10.0.0.1') ||
			!tableResult.text.includes('v1.2.3.4') ||
			tableResult.text.includes('[IP]') ||
			tableResult.ips !== 0
		) {
			throw new FoundryError('GitTables pipe-table numeric cell was corrupted by PII scrub.', {
				code: 'ARGUMENT',
			})
		}

		const proseResult = scrubFoundryPII(
			'Contact alice@example.com from 192.168.10.25 ref 123-45-6789.',
		)
		if (proseResult.emails !== 1 || proseResult.ips !== 1 || proseResult.ssns !== 1) {
			throw new FoundryError('Prose PII counts did not match expected redactions.', {
				code: 'LEAK',
			})
		}

		return verbose
			? 'multi-line PEM secret scrub, GitTables numeric preservation, and prose PII verified'
			: 'scrub check passed'
	}

	#checkIsolation(dir: string, verbose: boolean): string {
		mkdirSync(dir, { recursive: true })
		const missingAttr = classifyFoundryLicence({
			identifier: 'MIT',
			evidence: 'Repository root LICENSE',
			verified: true,
		})
		if (
			missingAttr.zone !== 'quarantine' ||
			missingAttr.eligible ||
			missingAttr.reason !== 'licence_missing_attribution'
		) {
			throw new FoundryError('MIT licence without attribution must be quarantined.', {
				code: 'CATALOG',
			})
		}
		const validMit = classifyFoundryLicence({
			identifier: 'MIT',
			evidence: 'Repository root LICENSE',
			attribution: 'Orkestrel',
			verified: true,
		})
		if (validMit.zone !== 'sovereign' || !validMit.eligible) {
			throw new FoundryError('MIT licence with attribution must admit to sovereign.', {
				code: 'CATALOG',
			})
		}
		const missingStatute = classifyFoundryLicence({
			identifier: 'LicenseRef-US-Gov-PD',
			evidence: 'Government release memo',
			verified: true,
		})
		if (missingStatute.zone !== 'quarantine' || missingStatute.eligible) {
			throw new FoundryError('LicenseRef-US-Gov-PD without 17 USC 105 must be quarantined.', {
				code: 'CATALOG',
			})
		}
		const validStatute = classifyFoundryLicence({
			identifier: 'LicenseRef-US-Gov-PD',
			evidence: '17 U.S.C. § 105 public domain work',
			verified: true,
		})
		if (validStatute.zone !== 'sovereign' || !validStatute.eligible) {
			throw new FoundryError('LicenseRef-US-Gov-PD with 17 USC 105 must admit to sovereign.', {
				code: 'CATALOG',
			})
		}

		const sovPath = join(dir, 'sovereign-lake.sqlite')
		const adpPath = join(dir, 'adapter-lake.sqlite')
		const sovStore = createCatalogStore({ zone: 'sovereign', path: sovPath })
		const adpStore = createCatalogStore({ zone: 'adapter', path: adpPath })
		try {
			sovStore.open()
			adpStore.open()
		} finally {
			sovStore.close()
			adpStore.close()
		}

		const sovRaw = createSQLiteDatabase({ path: sovPath, readonly: true })
		const adpRaw = createSQLiteDatabase({ path: adpPath, readonly: true })
		try {
			sovRaw.connect()
			adpRaw.connect()
			const sovDbs = sovRaw.prepare('PRAGMA database_list').all()
			if (sovDbs.length !== 1) {
				throw new FoundryError('Sovereign catalog PRAGMA database_list count !== 1.', {
					code: 'CATALOG',
				})
			}
			const sovAppRow = sovRaw.prepare('PRAGMA application_id').get()
			const adpAppRow = adpRaw.prepare('PRAGMA application_id').get()
			const sovId = isRecord(sovAppRow) ? Number(sovAppRow.application_id ?? 0) : 0
			const adpId = isRecord(adpAppRow) ? Number(adpAppRow.application_id ?? 0) : 0
			if (
				sovId !== FOUNDRY_APPLICATION_IDS.sovereign ||
				adpId !== FOUNDRY_APPLICATION_IDS.adapter
			) {
				throw new FoundryError('Zone SQLite application_id isolation check failed.', {
					code: 'CATALOG',
				})
			}
		} finally {
			sovRaw.close()
			adpRaw.close()
		}

		const mismatched = createCatalogStore({ zone: 'adapter', path: sovPath, readonly: true })
		try {
			expectFoundryRefusal(
				() => mismatched.open(),
				'CATALOG',
				'cross-zone application_id mismatch open',
			)
		} finally {
			mismatched.close()
		}

		return verbose
			? 'MIT attribution & US-Gov-PD statute checks, distinct application_id, and single-DB PRAGMA database_list verified'
			: 'isolation check passed'
	}

	async #checkRelease(dir: string, verbose: boolean): Promise<string> {
		mkdirSync(dir, { recursive: true })
		const sealedFile = join(dir, 'sealed.jsonl')
		const sealedText =
			'confidential sealed benchmark sequence delta echo foxtrot golf hotel india juliet kilo'
		writeFileSync(sealedFile, `${JSON.stringify({ text: sealedText })}\n`, 'utf8')

		const sealDB = join(dir, 'seal-exclusions.sqlite')
		const keyPath = join(dir, 'seal.key')
		const guard = createSealGuard({ database: sealDB, key: keyPath })
		const root = join(dir, 'lake')

		try {
			guard.build({ sealed: [sealedFile] })
			const inputs: readonly LakeRawInput[] = [
				{
					key: 'doc-1',
					source: { name: 'verify-corpus', locator: 'local://doc-1', date: '2026-12-16' },
					format: 'markdown',
					domain: 'finance',
					language: 'en',
					origin: 'human',
					payload:
						'The operating margin expanded by 120 basis points during fiscal year 2026 across all divisions.',
					licence: {
						identifier: 'CC0-1.0',
						evidence: 'Public domain dedication',
						proof: 'repository_file',
						verified: true,
					},
				},
				{
					key: 'doc-2',
					source: { name: 'verify-corpus', locator: 'local://doc-2', date: '2026-12-16' },
					format: 'markdown',
					domain: 'finance',
					language: 'en',
					origin: 'human',
					payload:
						'Free cash flow reached 420 million dollars with zero net leverage on the balance sheet.',
					licence: {
						identifier: 'MIT',
						evidence: 'Repository root LICENSE',
						proof: 'repository_file',
						attribution: 'Orkestrel',
						verified: true,
					},
				},
				{
					key: 'doc-sealed',
					source: { name: 'verify-corpus', locator: 'local://doc-sealed', date: '2026-12-16' },
					format: 'markdown',
					domain: 'finance',
					language: 'en',
					origin: 'human',
					payload: `Embedded contamination: ${sealedText} inside sovereign training candidate.`,
					licence: {
						identifier: 'CC0-1.0',
						evidence: 'Public domain dedication',
						proof: 'repository_file',
						verified: true,
					},
				},
			]

			const pipeline = createLakePipeline({ shards: { compress: false } })
			const ingestRes = await pipeline.ingest({
				release: 'v1',
				root,
				inputs,
				seal: guard,
				compress: false,
			})
			if (
				ingestRes.sovereign === undefined ||
				ingestRes.counts.sovereign < 2 ||
				ingestRes.counts.seal < 1
			) {
				throw new FoundryError('Release ingest failed expected sovereign/seal routing.', {
					code: 'ARCHIVE',
				})
			}

			const recleaner = createLakeRecleaner({ shards: { compress: false } })
			const recleanRes = await recleaner.reclean({
				source: 'v1',
				release: 'v2',
				root,
				seal: guard,
				compress: false,
			})
			if (recleanRes.manifest.release !== 'v2') {
				throw new FoundryError('Reclean did not produce release v2.', { code: 'ARCHIVE' })
			}

			const exporter = createLakeExporter()
			const exportA = await exporter.export({
				root,
				release: 'v2',
				out: join(dir, 'export-a.jsonl'),
				seal: guard,
				budget: 10_000,
				seed: 42,
			})
			const exportB = await exporter.export({
				root,
				release: 'v2',
				out: join(dir, 'export-b.jsonl'),
				seal: guard,
				budget: 10_000,
				seed: 42,
			})
			if (exportA.digest !== exportB.digest || exportA.rows !== exportB.rows || exportA.rows < 2) {
				throw new FoundryError('Seeded release export was not deterministic.', { code: 'DIGEST' })
			}

			const staleSealFile = join(dir, 'sealed-v2.jsonl')
			writeFileSync(
				staleSealFile,
				`${JSON.stringify({ text: 'extra stale seal benchmark record' })}\n`,
				'utf8',
			)
			const staleGuard = createSealGuard({
				database: join(dir, 'stale-seal.sqlite'),
				key: join(dir, 'stale-seal.key'),
			})
			try {
				staleGuard.build({ sealed: [sealedFile, staleSealFile] })
				await expectAsyncRefusal(
					() =>
						exporter.export({
							root,
							release: 'v2',
							out: join(dir, 'stale-export.jsonl'),
							seal: staleGuard,
							budget: 10_000,
						}),
					'stale seal export',
					'SEAL',
				)
			} finally {
				staleGuard.close()
			}

			const drive = createLocalDriveClient(join(dir, 'drive-mirror'))
			const publisher = createDrivePublisher({ client: drive })

			const tamperedRoot = join(dir, 'tampered-lake')
			const tamperedRelease = join(tamperedRoot, 'sovereign-lake', 'v2')
			mkdirSync(dirname(tamperedRelease), { recursive: true })
			cpSync(join(root, 'sovereign-lake', 'v2'), tamperedRelease, { recursive: true })
			const rawManifest = parseFoundryValue(
				readFileSync(join(tamperedRelease, 'manifest.json'), 'utf8'),
				isRecord,
			)
			if (
				!isRecord(rawManifest) ||
				!isArray(rawManifest.shards) ||
				!isRecord(rawManifest.shards[0])
			) {
				throw new FoundryError('Tampered manifest fixture missing shard entry.', {
					code: 'PUBLISH',
				})
			}
			const traversalManifest = {
				...rawManifest,
				shards: [
					{ ...rawManifest.shards[0], path: '../escape.jsonl' },
					...rawManifest.shards.slice(1),
				],
			}
			writeFileSync(
				join(tamperedRelease, 'manifest.json'),
				JSON.stringify(traversalManifest, null, 2),
				'utf8',
			)
			await expectAsyncRefusal(
				() =>
					publisher.publish({
						root: tamperedRoot,
						release: 'v2',
						seal: guard,
						dry: true,
					}),
				'manifest path traversal',
				'PUBLISH',
			)

			const publishRes = await publisher.publish({
				root,
				release: 'v2',
				seal: guard,
				dry: false,
			})
			const lastUpload = drive.uploads.at(-1)
			if (
				publishRes.dry ||
				publishRes.matched !== true ||
				drive.uploads.length !== publishRes.files ||
				lastUpload?.name !== 'manifest.json'
			) {
				throw new FoundryError('Publish did not upload manifest.json strictly last with parity.', {
					code: 'PUBLISH',
				})
			}
		} finally {
			guard.close()
		}

		const digestProof = await computeCanonicalDigest({ release: 'v2', deterministic: true })
		return verbose
			? `ingest->reclean->export determinism, stale seal & traversal refusals, and manifest-last Drive publish (${digestProof.slice(0, 12)}) verified`
			: 'release check passed'
	}

	async #checkWorkspaceRoot(rootPath: string, verbose: boolean): Promise<string> {
		if (!isString(rootPath) || rootPath.trim().length === 0 || /\p{Cc}/u.test(rootPath)) {
			throw new FoundryError(
				'FoundryVerifier requires a non-empty root directory without control characters.',
				{ code: 'ARGUMENT' },
			)
		}
		const resolved = resolve(rootPath)
		assertNoSymlinkPath(resolved)
		if (!existsSync(resolved) || !statSync(resolved).isDirectory()) {
			throw new FoundryError(`Verification root "${rootPath}" does not exist as a directory.`, {
				code: 'ARGUMENT',
				context: { root: rootPath },
			})
		}
		const sovereignRoot = join(resolved, 'sovereign-lake')
		assertNoSymlinkPath(sovereignRoot, resolved)
		if (!existsSync(sovereignRoot) || !statSync(sovereignRoot).isDirectory()) {
			throw new FoundryError(
				`Verification root "${rootPath}" is missing sovereign directory "sovereign-lake".`,
				{ code: 'PUBLISH', context: { root: rootPath } },
			)
		}
		const entries = readdirSync(sovereignRoot, { withFileTypes: true }).toSorted((a, b) =>
			a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
		)
		const sovereignSet = new Set<string>(FOUNDRY_SOVEREIGN_LICENCES)
		const shardReader = new ShardStore()
		const checkedReleases: string[] = []
		for (const entry of entries) {
			if (entry.isSymbolicLink()) {
				throw new FoundryError(
					`Refused symlinked release entry "${entry.name}" inside sovereign-lake.`,
					{ code: 'SEAL', context: { release: entry.name } },
				)
			}
			if (!entry.isDirectory()) {
				throw new FoundryError(
					`Unexpected non-directory entry "${entry.name}" inside sovereign-lake.`,
					{ code: 'PUBLISH', context: { release: entry.name } },
				)
			}
			const relDir = join(sovereignRoot, entry.name)
			assertNoSymlinkPath(relDir, resolved)
			const manifest = readReleaseManifestFile(relDir)
			if (
				manifest.release !== entry.name ||
				manifest.zone !== 'sovereign' ||
				!manifest.eligible ||
				manifest.shards.length === 0 ||
				manifest.totals.rows <= 0
			) {
				throw new FoundryError(
					`Release directory "${entry.name}" manifest mismatches sovereign release metadata or is empty.`,
					{ code: 'PUBLISH', context: { release: entry.name } },
				)
			}
			verifyReleaseManifestChecksums(relDir, manifest)
			verifyReleaseSumsLedger(relDir, manifest)
			const catalogPath = resolveContainedReleasePath(relDir, manifest.catalog.path)
			const catalog = createCatalogStore({ zone: 'sovereign', path: catalogPath, readonly: true })
			const rawDB = createSQLiteDatabase({ path: catalogPath, readonly: true })
			try {
				catalog.open()
				rawDB.connect()
				const stats = catalog.stats()
				if (
					stats.rows !== manifest.totals.rows ||
					stats.tokens !== manifest.totals.tokens ||
					stats.shards !== manifest.shards.length ||
					stats.revoked !== 0
				) {
					throw new FoundryError(
						`Release "${entry.name}" catalog tallies mismatch manifest totals or contain revoked rows.`,
						{ code: 'PUBLISH', context: { release: entry.name } },
					)
				}
				const meta = catalog.meta()
				const agreement = {
					zone: meta?.zone === 'sovereign',
					seal: meta?.seal === manifest.seal,
					'versions.pii': meta?.versions.pii === manifest.versions.pii,
					'versions.hygiene': meta?.versions.hygiene === manifest.versions.hygiene,
					// Legacy manifests omit both signals fields; both-absent compares undefined === undefined as equal.
					'versions.signals': meta?.versions.signals === manifest.versions.signals,
					signals: meta?.signals === manifest.signals,
				}
				const members = Object.entries(agreement)
					.filter(([, agrees]) => !agrees)
					.map(([member]) => member)
				if (members.length > 0) {
					throw new FoundryError(
						`Release "${entry.name}" catalog_meta must equal the sovereign manifest; disagreeing members: ${members.join(', ')}.`,
						{ code: 'SEAL', context: { release: entry.name, members } },
					)
				}
				const integrityRow = rawDB
					.prepare(
						'SELECT (SELECT COUNT(*) FROM quarantine_events) AS quarantine_cnt, (SELECT COUNT(*) FROM tombstones) AS tombstone_cnt, (SELECT COUNT(*) FROM sources) AS source_cnt, (SELECT COUNT(*) FROM sources WHERE verified != 1) AS invalid_source_cnt',
					)
					.get()
				const quarantineCount = readSQLiteNumber(integrityRow, 'quarantine_cnt')
				const tombstoneCount = readSQLiteNumber(integrityRow, 'tombstone_cnt')
				const sourceCount = readSQLiteNumber(integrityRow, 'source_cnt')
				const invalidSourceCount = readSQLiteNumber(integrityRow, 'invalid_source_cnt')
				if (
					quarantineCount !== 0 ||
					tombstoneCount !== 0 ||
					sourceCount === 0 ||
					invalidSourceCount !== 0
				) {
					throw new FoundryError(
						`Release "${entry.name}" catalog failed quarantine, tombstone, or source integrity checks.`,
						{ code: 'SEAL', context: { release: entry.name } },
					)
				}
				const violation = rawDB
					.prepare(
						"SELECT COUNT(*) AS cnt FROM records WHERE zone != 'sovereign' OR eligible != 1 OR revoked != 0 OR seal_verified != 1 OR seal_digest != ?",
					)
					.get([manifest.seal])
				if (readSQLiteNumber(violation, 'cnt', 1) !== 0) {
					throw new FoundryError(
						`Release "${entry.name}" catalog contains non-sovereign, revoked, or unsealed records.`,
						{ code: 'SEAL', context: { release: entry.name } },
					)
				}
				const rowCounters = { shard: 0, total: 0 }
				for (const shard of manifest.shards) {
					const shardPath = resolveContainedReleasePath(relDir, shard.path)
					assertNoSymlinkPath(shardPath, relDir)
					rowCounters.shard = 0
					const summaryIter = catalog.scan(shard.id)
					try {
						for await (const row of shardReader.read(shardPath)) {
							const contentDigest = createHash('sha256').update(row.text, 'utf8').digest('hex')
							const licenceClass = classifyFoundryLicence({
								identifier: row.licence,
								evidence: row.evidence,
								...(row.attribution === undefined ? {} : { attribution: row.attribution }),
								verified: true,
							})
							const nextStep = summaryIter.next()
							const catalogMatched =
								!nextStep.done &&
								nextStep.value.line === rowCounters.shard + 1 &&
								nextStep.value.id === row.record &&
								nextStep.value.content === row.content &&
								nextStep.value.parent === row.parent &&
								nextStep.value.licence === row.licence
							if (
								row.seal !== manifest.seal ||
								!sovereignSet.has(row.licence) ||
								licenceClass.zone !== 'sovereign' ||
								contentDigest !== row.content ||
								!catalogMatched
							) {
								throw new FoundryError(
									`Release "${entry.name}" shard row "${row.record}" failed sovereign or catalog parity.`,
									{ code: 'SEAL', context: { release: entry.name, record: row.record } },
								)
							}
							rowCounters.shard += 1
						}
						if (!summaryIter.next().done) {
							throw new FoundryError(
								`Release "${entry.name}" shard "${shard.id}" catalog reconciliation found extra unreferenced catalog rows.`,
								{ code: 'PUBLISH', context: { release: entry.name, shard: shard.id } },
							)
						}
						if (rowCounters.shard !== shard.rows) {
							throw new FoundryError(
								`Release "${entry.name}" shard "${shard.id}" row count mismatches manifest declaration.`,
								{ code: 'PUBLISH', context: { release: entry.name, shard: shard.id } },
							)
						}
						rowCounters.total += rowCounters.shard
					} finally {
						summaryIter.return?.()
					}
				}
				if (rowCounters.total !== manifest.totals.rows) {
					throw new FoundryError(
						`Release "${entry.name}" streamed shard row total mismatches manifest totals.`,
						{ code: 'PUBLISH', context: { release: entry.name } },
					)
				}
			} finally {
				attempt(() => rawDB.close())
				attempt(() => catalog.close())
			}
			checkedReleases.push(manifest.release)
		}
		if (checkedReleases.length === 0) {
			throw new FoundryError(
				`Verification root "${rootPath}" contains zero sovereign releases under sovereign-lake.`,
				{ code: 'PUBLISH', context: { root: rootPath } },
			)
		}
		return verbose
			? `inspected "${resolved}" (${String(checkedReleases.length)} sovereign releases verified)`
			: 'workspace root check passed'
	}
}
