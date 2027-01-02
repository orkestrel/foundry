import type { MessagePort } from 'node:worker_threads'
import type { LakeCleanResult } from './types.js'
import { attempt, isArray, isBoolean, isRecord, isSafeInteger } from '@orkestrel/contract'
import { createTokenizer, tokenizerToMetadata } from '@orkestrel/infer'
import { createSQLiteDatabase } from '@orkestrel/sqlite'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import {
	FOUNDRY_SOVEREIGN_LICENCES,
	FoundryError,
	isFoundryDigestString,
	isFoundryError,
	isLakeShard,
	isLakeSignalMode,
	parseFoundryValue,
} from '@src/core'
import { CatalogStore } from './catalogs/CatalogStore.js'
import { createFoundryStopwatch, createLakeCleaner, createSealGuard } from './factories.js'
import {
	decodeStrictUTF8,
	measurePayloadBytes,
	readProcessorTime,
	resolveContainedReleasePath,
	verifyPublishShard,
} from './helpers.js'
import {
	isLakeRawInputRecord,
	isLakeTokenizerDescriptor,
	isLakeWorkerTelemetry,
	isNonEmptyInputString,
	isSealWindowWidth,
} from './validators.js'

/** Services incoming record-cleaning batches over a `worker_threads` message port. */
export async function serveLakeCleanWorker(
	port: MessagePort | null,
	setup: unknown,
): Promise<void> {
	if (port === null || !isRecord(setup)) {
		throw new FoundryError('serveLakeCleanWorker requires an active worker port and setup.', {
			code: 'ARCHIVE',
		})
	}
	const database = setup['database']
	const key = setup['key']
	const digest = setup['digest']
	const now = setup['now']
	const recheck = setup['recheck']
	const signals = setup['signals'] === undefined ? 'full' : setup['signals']
	const reuse = setup['reuse'] === undefined ? false : setup['reuse']
	const tokenizer = setup['tokenizer']
	if (
		!isNonEmptyInputString(database) ||
		(key !== undefined && !isNonEmptyInputString(key)) ||
		!isFoundryDigestString(digest) ||
		!isNonEmptyInputString(now) ||
		!isLakeSignalMode(signals) ||
		!isBoolean(reuse) ||
		(tokenizer !== undefined && !isLakeTokenizerDescriptor(tokenizer))
	) {
		throw new FoundryError('serveLakeCleanWorker received invalid setup configuration.', {
			code: 'ARGUMENT',
		})
	}
	const windowsProbe = attempt(() => {
		const probeDb = createSQLiteDatabase({ path: database, readonly: true, timeout: 5000 })
		try {
			probeDb.connect()
			const row = probeDb.prepare('SELECT windows_json FROM seal_snapshot WHERE id = 1').get()
			const rawWindows = row !== undefined ? row['windows_json'] : undefined
			const parsed = parseFoundryValue(rawWindows, isArray)
			return parsed !== undefined && parsed.length > 0 && parsed.every(isSealWindowWidth)
				? parsed
				: undefined
		} finally {
			attempt(() => probeDb.close())
		}
	})
	const windows = windowsProbe.success ? windowsProbe.value : undefined
	const seal = createSealGuard({
		database,
		...(key === undefined ? {} : { key }),
		...(windows === undefined ? {} : { windows }),
		recheck: isSafeInteger(recheck) && recheck >= 0 ? recheck : 5_000,
	})
	const initOutcome = attempt(() => {
		const snap = seal.snapshot()
		if (snap.digest !== digest) {
			throw new FoundryError('Worker seal snapshot digest drifted from pipeline digest.', {
				code: 'SEAL',
			})
		}
		if (tokenizer === undefined) return createLakeCleaner({ seal, digest, now, signals, reuse })
		const tokenizerBytes = readFileSync(tokenizer.path)
		if (createHash('sha256').update(tokenizerBytes).digest('hex') !== tokenizer.digest) {
			throw new FoundryError(`Tokenizer SHA-256 mismatch for "${tokenizer.path}".`, {
				code: 'DIGEST',
				context: { path: tokenizer.path },
			})
		}
		const tokenizerText = decodeStrictUTF8(tokenizerBytes)
		if (tokenizerText === undefined) {
			throw new FoundryError(`Tokenizer "${tokenizer.path}" is not valid UTF-8.`, {
				code: 'ARGUMENT',
				context: { path: tokenizer.path },
			})
		}
		return createLakeCleaner({
			seal,
			digest,
			now,
			signals,
			reuse,
			tokenizer: {
				instance: createTokenizer(tokenizerToMetadata(tokenizerText)),
				digest: tokenizer.digest,
			},
		})
	})
	if (!initOutcome.success) {
		seal.close()
		throw initOutcome.error
	}
	const cleaner = initOutcome.value
	const telemetry = setup['telemetry']
	const stopwatch = isLakeWorkerTelemetry(telemetry)
		? createFoundryStopwatch({
				metric: (metric, value, reading) => port.postMessage({ metric, value, reading }),
				worker: telemetry.worker,
			})
		: undefined
	// Precedes `ready`, so the pool holds every worker's `spawn` before it dispatches the first batch.
	if (isLakeWorkerTelemetry(telemetry)) {
		const usage = process.memoryUsage()
		port.postMessage({
			metric: 'spawn',
			value: Number(process.hrtime.bigint() - telemetry.spawned) / 1_000_000,
			reading: {
				worker: telemetry.worker,
				cpu: readProcessorTime(),
				memory: { resident: usage.rss - telemetry.resident, heap: usage.heapUsed },
			},
		})
	}
	port.postMessage({ ready: true })

	await new Promise<void>((resolveLoop) => {
		port.on('message', async (message: unknown) => {
			if (!isRecord(message)) return
			if (message['shutdown'] === true) {
				stopwatch?.stop()
				const verifyOutcome = attempt(() => seal.digest)
				seal.close()
				port.postMessage(
					verifyOutcome.success
						? { shutdownAck: true, digest: verifyOutcome.value }
						: {
								shutdownAck: true,
								error:
									verifyOutcome.error instanceof Error
										? verifyOutcome.error.message
										: String(verifyOutcome.error),
							},
				)
				port.close()
				resolveLoop()
				return
			}
			const batchId = message['batchId']
			const rows = message['rows']
			if (!isSafeInteger(batchId) || !isArray(rows)) {
				port.postMessage({
					batchId: isSafeInteger(batchId) ? batchId : -1,
					error: 'Malformed worker batch payload.',
				})
				return
			}
			try {
				const results: LakeCleanResult[] = []
				stopwatch?.start('clean')
				try {
					for (const entry of rows) {
						if (!isLakeRawInputRecord(entry)) {
							throw new FoundryError('Worker received malformed LakeRawInput entry.', {
								code: 'ARGUMENT',
							})
						}
						results.push(await cleaner.clean(entry))
					}
				} finally {
					stopwatch?.stop('clean')
					stopwatch?.tally('clean', {
						rows: results.length,
						bytes: rows
							.slice(0, results.length)
							.reduce<number>(
								(sum, entry) => sum + (isRecord(entry) ? measurePayloadBytes(entry['payload']) : 0),
								0,
							),
					})
				}
				port.postMessage({ batchId, results })
			} catch (error) {
				port.postMessage({
					batchId,
					error: error instanceof Error ? (error.stack ?? error.message) : String(error),
				})
			}
		})
	})
}

/** Services Gate 3 sovereign shard verification jobs over a `worker_threads` message port. */
export async function servePublishGateWorker(
	port: MessagePort | null,
	setup: unknown,
): Promise<void> {
	if (port === null || !isRecord(setup)) {
		throw new FoundryError('servePublishGateWorker requires an active worker port and setup.', {
			code: 'ARCHIVE',
		})
	}
	const database = setup['database']
	const key = setup['key']
	const digest = setup['digest']
	const catalogPath = setup['catalogPath']
	const releaseDir = setup['releaseDir']
	const recheck = setup['recheck']
	if (
		!isNonEmptyInputString(database) ||
		(key !== undefined && !isNonEmptyInputString(key)) ||
		!isFoundryDigestString(digest) ||
		!isNonEmptyInputString(catalogPath) ||
		!isNonEmptyInputString(releaseDir)
	) {
		throw new FoundryError('servePublishGateWorker received invalid setup configuration.', {
			code: 'ARGUMENT',
		})
	}
	const windowsProbe = attempt(() => {
		const probeDb = createSQLiteDatabase({ path: database, readonly: true, timeout: 5000 })
		try {
			probeDb.connect()
			const row = probeDb.prepare('SELECT windows_json FROM seal_snapshot WHERE id = 1').get()
			const rawWindows = row !== undefined ? row['windows_json'] : undefined
			const parsed = parseFoundryValue(rawWindows, isArray)
			return parsed !== undefined && parsed.length > 0 && parsed.every(isSealWindowWidth)
				? parsed
				: undefined
		} finally {
			attempt(() => probeDb.close())
		}
	})
	const windows = windowsProbe.success ? windowsProbe.value : undefined
	const seal = createSealGuard({
		database,
		...(key === undefined ? {} : { key }),
		...(windows === undefined ? {} : { windows }),
		recheck: isSafeInteger(recheck) && recheck >= 0 ? recheck : 5_000,
	})
	const catalog = new CatalogStore({
		zone: 'sovereign',
		path: catalogPath,
		readonly: true,
	})
	const initOutcome = attempt(() => {
		const snap = seal.snapshot()
		if (snap.digest !== digest) {
			throw new FoundryError('Publish worker seal snapshot digest drifted from publisher digest.', {
				code: 'SEAL',
				context: { gate: 'seal' },
			})
		}
		catalog.open()
		const meta = catalog.meta()
		if (meta === undefined || meta.seal !== digest) {
			throw new FoundryError('Publish worker catalog seal digest mismatches publisher digest.', {
				code: 'SEAL',
				context: { gate: 'seal' },
			})
		}
	})
	if (!initOutcome.success) {
		attempt(() => catalog.close())
		seal.close()
		throw initOutcome.error
	}

	const sovereignSet = new Set<string>(FOUNDRY_SOVEREIGN_LICENCES)
	const sourceNameCache = new Map<string, string | undefined>()
	const cleanMetaSeal = new Set<string>()
	const cleanPlainPii = new Set<string>()
	const cleanTabularPii = new Set<string>()
	port.postMessage({ ready: true })

	await new Promise<void>((resolveLoop) => {
		port.on('message', async (message: unknown) => {
			if (!isRecord(message)) return
			if (message['shutdown'] === true) {
				const verifyOutcome = attempt(() => seal.digest)
				attempt(() => catalog.close())
				seal.close()
				port.postMessage(
					verifyOutcome.success
						? { shutdownAck: true, digest: verifyOutcome.value }
						: {
								shutdownAck: true,
								error:
									verifyOutcome.error instanceof Error
										? verifyOutcome.error.message
										: String(verifyOutcome.error),
							},
				)
				port.close()
				resolveLoop()
				return
			}
			const jobId = message['jobId']
			const shard = message['shard']
			if (!isSafeInteger(jobId) || !isLakeShard(shard)) {
				port.postMessage({
					jobId: isSafeInteger(jobId) ? jobId : -1,
					error: 'Malformed publish worker shard job payload.',
					code: 'ARGUMENT',
					gate: 'argument',
				})
				return
			}
			try {
				if (shard.zone !== 'sovereign') {
					throw new FoundryError(
						`Manifest shard "${shard.id}" zone "${shard.zone}" is not sovereign.`,
						{ code: 'SEAL', context: { gate: 'argument' } },
					)
				}
				const shardPath = resolveContainedReleasePath(releaseDir, shard.path)
				seal.guard(shardPath)
				const result = await verifyPublishShard({
					shard,
					shardPath,
					seal,
					sealDigest: digest,
					catalog,
					sovereignSet,
					sourceNameCache,
					cleanMetaSeal,
					cleanPlainPii,
					cleanTabularPii,
					collectRows: true,
				})
				const recordBytes = result.recordBytes ?? new Uint8Array(0)
				const rowTokens = result.rowTokens ?? new Float64Array(0)
				const transferList: ArrayBuffer[] = []
				if (recordBytes.buffer instanceof ArrayBuffer && recordBytes.byteLength > 0) {
					transferList.push(recordBytes.buffer)
				}
				if (rowTokens.buffer instanceof ArrayBuffer && rowTokens.byteLength > 0) {
					transferList.push(rowTokens.buffer)
				}
				port.postMessage(
					{
						jobId,
						rows: result.rows,
						tokens: result.tokens,
						bytes: result.bytes,
						recordBytes,
						rowTokens,
					},
					transferList,
				)
			} catch (error) {
				if (isFoundryError(error)) {
					port.postMessage({
						jobId,
						error: error.message,
						code: error.code,
						gate: error.context?.['gate'],
						...(error.context?.['match'] === undefined ? {} : { match: error.context['match'] }),
					})
					return
				}
				port.postMessage({
					jobId,
					error: error instanceof Error ? error.message : String(error),
					code: 'ARCHIVE',
					gate: 'digest',
				})
			}
		})
	})
}
