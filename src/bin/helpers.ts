import type { OptionFault } from '@orkestrel/contract'
import type {
	FoundryErrorCode,
	FoundryZone,
	LakeLicenceProof,
	LakeReleaseManifest,
} from '@src/core'
import type {
	DriveClientInterface,
	DriveRemoteEntry,
	LakeRawInput,
	SealSnapshot,
} from '@src/server'
import type { FoundryAuditResult } from './types.js'
import {
	attempt,
	isArray,
	isNonEmptyString,
	isRecord,
	isString,
	parseJSON,
	pickDefined,
	settle,
} from '@orkestrel/contract'
import { extractNDJSONLines } from '@orkestrel/ndjson'
import { createSQLiteDatabase } from '@orkestrel/sqlite'
import {
	cpSync,
	createReadStream,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import {
	classifyFoundryLicence,
	computeCanonicalDigest,
	FOUNDRY_APPLICATION_IDS,
	FoundryError,
	isFoundryError,
	isLakeSourceFormat,
	isLakeStructure,
	scrubFoundryPII,
} from '@src/core'
import {
	createArchiveReader,
	createCatalogStore,
	createDrivePublisher,
	createLakeExporter,
	createLakePipeline,
	createLakeRecleaner,
	createSealGuard,
	readReleaseManifestFile,
	resolveSovereignCatalogPath,
	resolveZonePaths,
	verifyReleaseManifestChecksums,
} from '@src/server'
import { FOUNDRY_EXIT_REFUSAL, FOUNDRY_EXIT_USAGE, FOUNDRY_USAGE_LINES } from './constants.js'
import { isUsageError } from './errors.js'

/** Writes one line to standard output. */
export function writeOutput(line: string): void {
	process.stdout.write(`${line}\n`)
}

/** Writes one line to standard error. */
export function writeDiagnostic(line: string): void {
	process.stderr.write(`${line}\n`)
}

/** Returns the static CLI usage lines for `--help`. */
export function renderFoundryUsage(): readonly string[] {
	return FOUNDRY_USAGE_LINES
}

/** Formats a command result payload as JSON or concise human-readable lines. */
export function formatCLIOutput(payload: unknown, json: boolean): readonly string[] {
	if (json) {
		return Object.freeze([JSON.stringify(payload, null, 2)])
	}
	if (!isRecord(payload)) {
		return Object.freeze([String(payload)])
	}
	const lines: string[] = []
	for (const [key, value] of Object.entries(payload)) {
		if (value === undefined) continue
		const rendered =
			typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
				? String(value)
				: JSON.stringify(value)
		lines.push(`${key}: ${rendered}`)
	}
	return Object.freeze(lines)
}

/** Extracts a concise diagnostic message from any thrown error value. */
export function formatCLIError(error: unknown): string {
	return error instanceof Error ? error.message : String(error)
}

/** Maps a thrown usage or domain error to its canonical process exit code. */
export function errorToExitCode(error: unknown): number {
	return isUsageError(error) ? FOUNDRY_EXIT_USAGE : FOUNDRY_EXIT_REFUSAL
}

/** Converts an `@orkestrel/contract` option fault into a structured `FoundryError`. */
export function refuseBinOptionFault(fault: OptionFault): FoundryError {
	const pathLabel = Array.isArray(fault.path) ? fault.path.join('.') : fault.path
	const target = pathLabel.length > 0 ? pathLabel : (fault.key ?? 'options')
	return new FoundryError(`Invalid option "${target}": ${fault.reason}.`, {
		code: 'ARGUMENT',
		context: { reason: fault.reason, key: fault.key, path: fault.path },
	})
}

/** Collects sorted sealed file paths, expanding any directory targets recursively. */
export function collectSealedInputFiles(targets: readonly string[]): readonly string[] {
	const files: string[] = []
	for (const target of targets) {
		const resolved = resolve(target)
		if (existsSync(resolved) && statSync(resolved).isDirectory()) {
			const entries = readdirSync(resolved, { withFileTypes: true }).sort((a, b) =>
				a.name.localeCompare(b.name),
			)
			for (const entry of entries) {
				const child = join(resolved, entry.name)
				if (entry.isDirectory()) {
					files.push(...collectSealedInputFiles([child]))
				} else if (entry.isFile()) {
					files.push(child)
				}
			}
			continue
		}
		files.push(resolved)
	}
	return Object.freeze(files)
}

/** Parses one licence proof string into a strict `LakeLicenceProof` or throws `FoundryError`. */
export function parseLicenceProofField(
	value: unknown,
	sourceLabel: string,
	lineNumber: number,
): LakeLicenceProof | undefined {
	if (value === undefined) return undefined
	if (
		value === 'file_header' ||
		value === 'repository_file' ||
		value === 'row_metadata' ||
		value === 'article_xml' ||
		value === 'statute' ||
		value === 'publisher_statement' ||
		value === 'generated'
	) {
		return value
	}
	throw new FoundryError(
		`Invalid licence.proof "${String(value)}" at ${sourceLabel}:${String(lineNumber)}.`,
		{ code: 'ARGUMENT' },
	)
}

/** Validates one decoded NDJSON object into a frozen `LakeRawInput` record. */
export function parseLakeRawInputRecord(
	value: unknown,
	sourceLabel: string,
	lineNumber: number,
): LakeRawInput {
	if (!isRecord(value)) {
		throw new FoundryError(`Expected JSON object at ${sourceLabel}:${String(lineNumber)}.`, {
			code: 'ARGUMENT',
		})
	}
	const key = value.key
	const sourceRaw = value.source
	const licenceRaw = value.licence
	const payload = value.payload
	if (
		!isNonEmptyString(key) ||
		!isRecord(sourceRaw) ||
		!isNonEmptyString(sourceRaw.name) ||
		!isNonEmptyString(sourceRaw.locator) ||
		!isRecord(licenceRaw) ||
		!isNonEmptyString(licenceRaw.identifier) ||
		!isNonEmptyString(licenceRaw.evidence) ||
		(!isString(payload) && !(payload instanceof Uint8Array))
	) {
		throw new FoundryError(
			`Malformed LakeRawInput fields at ${sourceLabel}:${String(lineNumber)}.`,
			{ code: 'ARGUMENT', context: { source: sourceLabel, line: lineNumber } },
		)
	}

	const formatRaw = value.format
	if (formatRaw !== undefined && !isLakeSourceFormat(formatRaw)) {
		throw new FoundryError(
			`Unsupported format "${String(formatRaw)}" at ${sourceLabel}:${String(lineNumber)}.`,
			{ code: 'ARGUMENT' },
		)
	}
	const encodingRaw = value.encoding
	if (encodingRaw !== undefined && encodingRaw !== 'utf8' && encodingRaw !== 'windows-1252') {
		throw new FoundryError(
			`Unsupported encoding "${String(encodingRaw)}" at ${sourceLabel}:${String(lineNumber)}.`,
			{ code: 'ARGUMENT' },
		)
	}
	const structureRaw = value.structure
	if (structureRaw !== undefined && !isLakeStructure(structureRaw)) {
		throw new FoundryError(
			`Unsupported structure "${String(structureRaw)}" at ${sourceLabel}:${String(lineNumber)}.`,
			{ code: 'ARGUMENT' },
		)
	}
	const originRaw = value.origin
	if (originRaw !== undefined && originRaw !== 'human' && originRaw !== 'symbolic') {
		throw new FoundryError(
			`Unsupported origin "${String(originRaw)}" at ${sourceLabel}:${String(lineNumber)}.`,
			{ code: 'ARGUMENT' },
		)
	}
	const canonicalRaw = value.canonical
	if (canonicalRaw !== undefined && typeof canonicalRaw !== 'boolean') {
		throw new FoundryError(`Invalid canonical flag at ${sourceLabel}:${String(lineNumber)}.`, {
			code: 'ARGUMENT',
		})
	}
	const verifiedRaw = licenceRaw.verified
	if (verifiedRaw !== undefined && typeof verifiedRaw !== 'boolean') {
		throw new FoundryError(
			`Invalid licence.verified flag at ${sourceLabel}:${String(lineNumber)}.`,
			{ code: 'ARGUMENT' },
		)
	}

	const source = Object.freeze({
		name: sourceRaw.name,
		locator: sourceRaw.locator,
		...pickDefined({
			publisher: isString(sourceRaw.publisher) ? sourceRaw.publisher : undefined,
			date: isString(sourceRaw.date) ? sourceRaw.date : undefined,
		}),
	})
	const proof = parseLicenceProofField(licenceRaw.proof, sourceLabel, lineNumber)
	const licence = Object.freeze({
		identifier: licenceRaw.identifier,
		evidence: licenceRaw.evidence,
		...pickDefined({
			proof,
			attribution: isString(licenceRaw.attribution) ? licenceRaw.attribution : undefined,
			compilation: isString(licenceRaw.compilation) ? licenceRaw.compilation : undefined,
			verified: verifiedRaw,
		}),
	})

	return Object.freeze({
		key,
		source,
		payload,
		licence,
		...(formatRaw === undefined ? {} : { format: formatRaw }),
		...(encodingRaw === undefined ? {} : { encoding: encodingRaw }),
		...(structureRaw === undefined ? {} : { structure: structureRaw }),
		...(originRaw === undefined ? {} : { origin: originRaw }),
		...(canonicalRaw === undefined ? {} : { canonical: canonicalRaw }),
		...pickDefined({
			domain: isString(value.domain) ? value.domain : undefined,
			subdomain: isString(value.subdomain) ? value.subdomain : undefined,
			language: isString(value.language) ? value.language : undefined,
			generator: isString(value.generator) ? value.generator : undefined,
		}),
	})
}

/** Parses one complete NDJSON line into a validated `LakeRawInput` record. */
export function parseLakeRawInputLine(
	line: string,
	sourceLabel: string,
	lineNumber: number,
): LakeRawInput {
	const decoded = attempt(() => parseJSON(line))
	if (!decoded.success) {
		throw new FoundryError(`Invalid JSON line at ${sourceLabel}:${String(lineNumber)}.`, {
			code: 'ARGUMENT',
			cause: decoded.error,
		})
	}
	return parseLakeRawInputRecord(decoded.value, sourceLabel, lineNumber)
}

/** Streams validated `LakeRawInput` records from `.ndjson`, `.jsonl`, `.zip`, and `.tar.gz` paths. */
export async function* streamFoundryInputs(
	inputPaths: readonly string[],
): AsyncGenerator<LakeRawInput> {
	for (const rawPath of inputPaths) {
		const fullPath = resolve(rawPath)
		if (!existsSync(fullPath)) {
			throw new FoundryError(`Missing input file "${rawPath}".`, {
				code: 'ARCHIVE',
				context: { path: rawPath },
			})
		}
		const lower = fullPath.toLowerCase()
		if (lower.endsWith('.zip') || lower.endsWith('.tar.gz') || lower.endsWith('.tgz')) {
			const reader = createArchiveReader()
			for await (const entry of reader.extract(fullPath)) {
				if (entry.bytes.length === 0) continue
				const decoded = attempt(() => new TextDecoder('utf-8', { fatal: true }).decode(entry.bytes))
				if (!decoded.success) {
					throw new FoundryError(
						`Archive entry "${entry.path}" in "${rawPath}" is not valid UTF-8 NDJSON.`,
						{ code: 'ARCHIVE', cause: decoded.error },
					)
				}
				const lines = extractNDJSONLines(decoded.value)
				for (let index = 0; index < lines.length; index += 1) {
					const line = lines[index]
					if (line === undefined) continue
					yield parseLakeRawInputLine(line, `${rawPath}:${entry.path}`, index + 1)
				}
			}
			continue
		}

		if (!lower.endsWith('.ndjson') && !lower.endsWith('.jsonl')) {
			throw new FoundryError(
				`Unsupported input file "${rawPath}"; expected .ndjson, .jsonl, .zip, or .tar.gz.`,
				{ code: 'ARCHIVE', context: { path: rawPath } },
			)
		}

		const stream = createReadStream(fullPath, { encoding: 'utf8', highWaterMark: 64 * 1024 })
		const state = { remainder: '', lineNumber: 0 }
		try {
			for await (const chunk of stream) {
				const combined = state.remainder + String(chunk)
				const lastNewline = combined.lastIndexOf('\n')
				if (lastNewline === -1) {
					state.remainder = combined
					continue
				}
				const complete = combined.slice(0, lastNewline + 1)
				state.remainder = combined.slice(lastNewline + 1)
				for (const line of extractNDJSONLines(complete)) {
					state.lineNumber += 1
					yield parseLakeRawInputLine(line, rawPath, state.lineNumber)
				}
			}
			if (state.remainder.length > 0) {
				for (const line of extractNDJSONLines(state.remainder)) {
					state.lineNumber += 1
					yield parseLakeRawInputLine(line, rawPath, state.lineNumber)
				}
			}
		} finally {
			stream.destroy()
		}
	}
}

/** Audits release manifest checksums, isolated SQLite catalog stats, and optional seal vault parity. */
export function runFoundryAudit(input: {
	readonly root: string
	readonly release: string
	readonly zone: FoundryZone
	readonly database?: string
	readonly key?: string
	readonly ledgers?: readonly string[]
}): FoundryAuditResult {
	const paths = resolveZonePaths(input.root, input.release)
	const sealState: { snapshot?: SealSnapshot; digest?: string } = {}
	if (input.database !== undefined) {
		const guard = createSealGuard({
			database: input.database,
			...pickDefined({ key: input.key }),
		})
		try {
			guard.ledgers(input.ledgers)
			const snapshot = guard.snapshot()
			if (input.zone === 'sovereign') {
				guard.guard(paths.sovereignDir)
			}
			sealState.snapshot = snapshot
			sealState.digest = snapshot.digest
		} finally {
			guard.close()
		}
	}

	const manifestState: { manifest?: LakeReleaseManifest; verified: boolean } = { verified: false }
	if (input.zone === 'sovereign') {
		const manifest = readReleaseManifestFile(paths.sovereignDir)
		if (manifest.release !== input.release) {
			throw new FoundryError(
				`Manifest release "${manifest.release}" does not match "${input.release}".`,
				{ code: 'PUBLISH' },
			)
		}
		if (manifest.zone !== 'sovereign' || !manifest.eligible) {
			throw new FoundryError(`Refusing non-sovereign release "${input.release}".`, {
				code: 'SEAL',
			})
		}
		verifyReleaseManifestChecksums(paths.sovereignDir, manifest)
		if (sealState.digest !== undefined && manifest.seal !== sealState.digest) {
			throw new FoundryError(
				`Manifest seal digest mismatch: expected ${sealState.digest}, found ${manifest.seal}.`,
				{ code: 'SEAL' },
			)
		}
		manifestState.manifest = manifest
		manifestState.verified = true
	}

	const catalogPath =
		input.zone === 'sovereign'
			? resolveSovereignCatalogPath(paths.sovereignDir)
			: input.zone === 'adapter'
				? paths.adapterCatalogPath
				: paths.stressCatalogPath
	const catalog = createCatalogStore({ zone: input.zone, path: catalogPath, readonly: true })
	try {
		catalog.open()
		const stats = catalog.stats()
		if (stats.zone !== input.zone) {
			throw new FoundryError(`Catalog zone "${stats.zone}" does not match "${input.zone}".`, {
				code: 'CATALOG',
			})
		}
		if (
			manifestState.manifest !== undefined &&
			(stats.rows !== manifestState.manifest.totals.rows ||
				stats.tokens !== manifestState.manifest.totals.tokens)
		) {
			throw new FoundryError(
				`Catalog totals (${String(stats.rows)} rows / ${String(stats.tokens)} tokens) mismatch manifest.`,
				{ code: 'CATALOG' },
			)
		}
		if (sealState.digest !== undefined && stats.seal !== sealState.digest) {
			throw new FoundryError(
				`Catalog seal digest mismatch: expected ${sealState.digest}, found ${stats.seal}.`,
				{ code: 'SEAL' },
			)
		}
		return Object.freeze({
			release: input.release,
			zone: input.zone,
			rows: stats.rows,
			tokens: stats.tokens,
			verified: Object.freeze({
				manifest: manifestState.verified,
				seal: sealState.digest !== undefined,
			}),
			...pickDefined({
				snapshot: sealState.snapshot,
				manifest: manifestState.manifest,
			}),
		})
	} finally {
		catalog.close()
	}
}

/** Creates a minimal in-memory `DriveClientInterface` recording folders and upload order. */
export function createMemoryDriveClient(): DriveClientInterface & {
	readonly uploads: ReadonlyArray<{
		readonly folderId: string
		readonly name: string
		readonly bytes: number
	}>
	readonly folders: ReadonlyMap<string, string>
} {
	const folders = new Map<string, string>()
	const filesByFolder = new Map<string, DriveRemoteEntry[]>()
	const uploads: Array<{
		readonly folderId: string
		readonly name: string
		readonly bytes: number
	}> = []

	return {
		uploads,
		folders,
		async mkdir(folderPath: string): Promise<string> {
			const existing = folders.get(folderPath)
			if (existing !== undefined) return existing
			const id = `folder-${String(folders.size + 1)}`
			folders.set(folderPath, id)
			filesByFolder.set(id, [])
			return id
		},
		async upload(localPath: string, folderId: string, name: string): Promise<DriveRemoteEntry> {
			const bytes = statSync(localPath).size
			const entry: DriveRemoteEntry = Object.freeze({
				id: `file-${String(uploads.length + 1)}`,
				name,
				bytes,
			})
			const bucket = filesByFolder.get(folderId)
			if (bucket !== undefined) {
				bucket.push(entry)
			} else {
				filesByFolder.set(folderId, [entry])
			}
			uploads.push(Object.freeze({ folderId, name, bytes }))
			return entry
		},
		async list(folderId: string): Promise<readonly DriveRemoteEntry[]> {
			return Object.freeze([...(filesByFolder.get(folderId) ?? [])])
		},
	}
}

/** Asserts that a synchronous callback throws a `FoundryError` with the expected code. */
export function expectFoundryRefusal(
	fn: () => unknown,
	code: FoundryErrorCode,
	label: string,
): void {
	const outcome = attempt(fn)
	if (outcome.success) {
		throw new FoundryError(`Verification failure: ${label} did not refuse.`, { code })
	}
	if (!isFoundryError(outcome.error) || outcome.error.code !== code) {
		const actual = isFoundryError(outcome.error) ? outcome.error.code : String(outcome.error)
		throw new FoundryError(`Verification failure: ${label} threw ${actual} instead of ${code}.`, {
			code,
			cause: outcome.error,
		})
	}
}

/** Asserts that an asynchronous callback rejects with an error. */
export async function expectAsyncRefusal(
	fn: () => Promise<unknown>,
	label: string,
	expectedCode?: FoundryErrorCode,
): Promise<void> {
	const outcome = await settle(fn)
	if (outcome.success) {
		throw new FoundryError(`Verification failure: ${label} did not reject.`, {
			code: expectedCode ?? 'SEAL',
		})
	}
	if (
		expectedCode !== undefined &&
		(!isFoundryError(outcome.error) || outcome.error.code !== expectedCode)
	) {
		const actual = isFoundryError(outcome.error) ? outcome.error.code : String(outcome.error)
		throw new FoundryError(
			`Verification failure: ${label} rejected with ${actual} instead of ${expectedCode}.`,
			{ code: expectedCode, cause: outcome.error },
		)
	}
}

/** Runs the adversarial seal verification check inside `dir`. */
export function verifySealCheck(dir: string, verbose: boolean): string {
	mkdirSync(dir, { recursive: true })
	const sealedFile = join(dir, 'sealed-eval.jsonl')
	const sealedSentence =
		'alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike november oscar'
	writeFileSync(
		sealedFile,
		`${JSON.stringify({ prompt: sealedSentence, completion: 'quantum fiscal attestation period' })}\n`,
		'utf8',
	)
	const sealDb = join(dir, 'seal-exclusions.sqlite')
	const keyPath = join(dir, 'seal.key')
	const guard = createSealGuard({ database: sealDb, key: keyPath })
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

		const safeDir = join(dir, 'zone2a-sovereign', 'v1')
		mkdirSync(safeDir, { recursive: true })
		guard.guard(safeDir)
		expectFoundryRefusal(
			() => guard.guard(join(dir, 'zone2b-adapter', 'leak.jsonl')),
			'SEAL',
			'adapter directory pattern guard',
		)
		expectFoundryRefusal(
			() => guard.guard(join(dir, 'looks.json')),
			'SEAL',
			'looks.json path guard',
		)
	} finally {
		guard.close()
	}

	const rawDb = createSQLiteDatabase({ path: sealDb })
	rawDb.connect()
	try {
		rawDb.execute('UPDATE seal_snapshot SET bloom = zeroblob(16) WHERE id = 1;')
	} finally {
		rawDb.close()
	}
	const corruptGuard = createSealGuard({ database: sealDb, key: keyPath })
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

/** Runs the adversarial multi-line secret and GitTables pipe-table PII scrub check. */
export function verifyScrubCheck(verbose: boolean): string {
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
		throw new FoundryError('Prose PII counts did not match expected redactions.', { code: 'LEAK' })
	}

	return verbose
		? 'multi-line PEM secret scrub, GitTables numeric preservation, and prose PII verified'
		: 'scrub check passed'
}

/** Runs the cross-zone licence refusal and SQLite isolation verification check inside `dir`. */
export function verifyIsolationCheck(dir: string, verbose: boolean): string {
	mkdirSync(dir, { recursive: true })
	const missingAttr = classifyFoundryLicence({
		identifier: 'MIT',
		evidence: 'Repository root LICENSE',
	})
	if (missingAttr.zone !== 'quarantine' || missingAttr.eligible) {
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
		if (sovId !== FOUNDRY_APPLICATION_IDS.sovereign || adpId !== FOUNDRY_APPLICATION_IDS.adapter) {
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

/** Runs end-to-end ingest/reclean/export/publish determinism and refusal checks inside `dir`. */
export async function verifyReleaseCheck(dir: string, verbose: boolean): Promise<string> {
	mkdirSync(dir, { recursive: true })
	const sealedFile = join(dir, 'sealed.jsonl')
	const sealedText =
		'confidential sealed benchmark sequence delta echo foxtrot golf hotel india juliet kilo'
	writeFileSync(sealedFile, `${JSON.stringify({ text: sealedText })}\n`, 'utf8')

	const sealDb = join(dir, 'seal-exclusions.sqlite')
	const keyPath = join(dir, 'seal.key')
	const guard = createSealGuard({ database: sealDb, key: keyPath })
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

		const drive = createMemoryDriveClient()
		const publisher = createDrivePublisher({ client: drive })

		const tamperedRoot = join(dir, 'tampered-lake')
		const tamperedRelease = join(tamperedRoot, 'zone2a-sovereign', 'v2')
		mkdirSync(dirname(tamperedRelease), { recursive: true })
		cpSync(join(root, 'zone2a-sovereign', 'v2'), tamperedRelease, { recursive: true })
		const rawManifest = parseJSON(readFileSync(join(tamperedRelease, 'manifest.json'), 'utf8'))
		if (isRecord(rawManifest) && isArray(rawManifest.shards) && isRecord(rawManifest.shards[0])) {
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
			)
		}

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

/** Inspects an optional workspace or data root passed to `verify --root` non-destructively. */
export function verifyWorkspaceRootCheck(rootPath: string, verbose: boolean): string {
	const resolved = resolve(rootPath)
	if (!existsSync(resolved) || !statSync(resolved).isDirectory()) {
		throw new FoundryError(`Verification root "${rootPath}" does not exist as a directory.`, {
			code: 'ARGUMENT',
			context: { root: rootPath },
		})
	}
	const sovereignRoot = join(resolved, 'zone2a-sovereign')
	const checkedReleases: string[] = []
	if (existsSync(sovereignRoot) && statSync(sovereignRoot).isDirectory()) {
		const entries = readdirSync(sovereignRoot, { withFileTypes: true }).sort((a, b) =>
			a.name.localeCompare(b.name),
		)
		for (const entry of entries) {
			if (!entry.isDirectory()) continue
			const relDir = join(sovereignRoot, entry.name)
			if (existsSync(join(relDir, 'manifest.json'))) {
				const manifest = readReleaseManifestFile(relDir)
				verifyReleaseManifestChecksums(relDir, manifest)
				checkedReleases.push(manifest.release)
			}
		}
	}
	return verbose
		? `inspected "${resolved}" (${String(checkedReleases.length)} sovereign releases verified)`
		: 'workspace root check passed'
}
