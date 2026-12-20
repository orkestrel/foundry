import type { MessagePort } from 'node:worker_threads'
import type { LakeCleanResult } from './types.js'
import { attempt, isArray, isRecord, isSafeInteger } from '@orkestrel/contract'
import { createSQLiteDatabase } from '@orkestrel/sqlite'
import { FoundryError, isFoundryDigestString, parseFoundryValue } from '@src/core'
import { createLakeCleaner, createSealGuard } from './factories.js'
import { isLakeRawInputRecord, isNonEmptyInputString, isSealWindowWidth } from './validators.js'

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
	if (
		!isNonEmptyInputString(database) ||
		(key !== undefined && !isNonEmptyInputString(key)) ||
		!isFoundryDigestString(digest) ||
		!isNonEmptyInputString(now)
	) {
		throw new FoundryError('serveLakeCleanWorker received invalid setup configuration.', {
			code: 'ARGUMENT',
		})
	}
	const windowsProbe = attempt(() => {
		const probeDb = createSQLiteDatabase({ path: database, readonly: true })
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
		return createLakeCleaner({ seal, digest, now })
	})
	if (!initOutcome.success) {
		seal.close()
		throw initOutcome.error
	}
	const cleaner = initOutcome.value
	port.postMessage({ ready: true })

	await new Promise<void>((resolveLoop) => {
		port.on('message', async (message: unknown) => {
			if (!isRecord(message)) return
			if (message['shutdown'] === true) {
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
				for (const entry of rows) {
					if (!isLakeRawInputRecord(entry)) {
						throw new FoundryError('Worker received malformed LakeRawInput entry.', {
							code: 'ARGUMENT',
						})
					}
					results.push(await cleaner.clean(entry))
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
