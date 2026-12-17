import type { LakeRawInput } from '@src/server'
import type { FoundryInputStreamInterface, FoundryInputStreamOptions } from './types.js'
import {
	attempt,
	defaultOption,
	isRecord,
	isString,
	optionFaultToError,
	resolveOptions,
} from '@orkestrel/contract'
import { createNDJSONParser } from '@orkestrel/ndjson'
import { createReadStream, existsSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { FoundryError, isFoundryError, parseFoundryValue } from '@src/core'
import {
	assertNoSymlinkPath,
	createArchiveReader,
	drainByteQueueLines,
	TarByteQueue,
} from '@src/server'
import { requireLakeRawInputRecord } from './helpers.js'
import { isStreamChunkBytes } from './validators.js'

/**
 * Streams validated `LakeRawInput` records in O(1) memory from a `.ndjson`, `.jsonl`, `.zip`, or `.tar.gz` file.
 *
 * @example
 * ```ts
 * import { FoundryInputStream } from './FoundryInputStream.js'
 *
 * const stream = new FoundryInputStream('/tmp/sample.jsonl', { chunk: 65536 })
 * typeof stream.iterate // 'function'
 * ```
 */
export class FoundryInputStream implements FoundryInputStreamInterface {
	readonly #rawPath: string
	readonly #fullPath: string
	readonly #chunk: number
	#started = false
	#line = 0

	/** Creates a single-use streaming file input decoder for `path` with optional `chunk` sizing. */
	constructor(path: string, options?: FoundryInputStreamOptions) {
		if (!isString(path) || path.trim().length === 0 || /\p{Cc}/u.test(path)) {
			throw new FoundryError('Foundry input stream requires a non-empty path.', {
				code: 'ARCHIVE',
			})
		}
		const resolved = resolveOptions(
			options ?? {},
			{
				chunk: defaultOption(isStreamChunkBytes, 64 * 1024),
			},
			{
				door: 'FoundryInputStream',
				refuse: (fault) =>
					new FoundryError(optionFaultToError(fault).message, {
						code: 'ARCHIVE',
						context: { key: fault.key, reason: fault.reason },
					}),
			},
		)
		this.#rawPath = path
		this.#fullPath = resolve(path)
		this.#chunk = resolved.chunk
	}

	/** Iterates validated `LakeRawInput` records sequentially in O(1) streaming memory. */
	async *iterate(): AsyncGenerator<LakeRawInput> {
		if (this.#started) {
			throw new FoundryError(
				`FoundryInputStream for "${this.#rawPath}" cannot be iterated twice.`,
				{
					code: 'ARCHIVE',
				},
			)
		}
		this.#started = true
		const symlinkOutcome = attempt(() => {
			assertNoSymlinkPath(this.#fullPath)
		})
		if (!symlinkOutcome.success) {
			throw new FoundryError(
				symlinkOutcome.error instanceof Error
					? symlinkOutcome.error.message
					: String(symlinkOutcome.error),
				{ code: 'ARCHIVE', cause: symlinkOutcome.error, context: { path: this.#rawPath } },
			)
		}
		if (!existsSync(this.#fullPath)) {
			throw new FoundryError(`Missing input file "${this.#rawPath}".`, {
				code: 'ARCHIVE',
				context: { path: this.#rawPath },
			})
		}
		const checkOutcome = attempt(() => {
			if (!statSync(this.#fullPath).isFile()) {
				throw new FoundryError(`Input file "${this.#rawPath}" is not a regular file.`, {
					code: 'ARCHIVE',
					context: { path: this.#rawPath },
				})
			}
		})
		if (!checkOutcome.success) {
			throw new FoundryError(
				checkOutcome.error instanceof Error
					? checkOutcome.error.message
					: String(checkOutcome.error),
				{ code: 'ARCHIVE', cause: checkOutcome.error, context: { path: this.#rawPath } },
			)
		}

		const lower = this.#fullPath.toLowerCase()
		if (lower.endsWith('.zip') || lower.endsWith('.tar.gz') || lower.endsWith('.tgz')) {
			const reader = createArchiveReader()
			const activeEntries = new Map<
				string,
				{
					readonly label: string
					readonly decoder: TextDecoder
					readonly parser: ReturnType<typeof createNDJSONParser>
					readonly pendingBytes: TarByteQueue
				}
			>()
			for await (const item of reader.stream(this.#fullPath, { chunk: this.#chunk })) {
				const existingState = activeEntries.get(item.path)
				const state =
					existingState ??
					Object.freeze({
						label: `${this.#rawPath}:${item.path}`,
						decoder: new TextDecoder('utf-8', { fatal: true }),
						parser: createNDJSONParser({ strict: true }),
						pendingBytes: new TarByteQueue(),
					})
				if (existingState === undefined) {
					activeEntries.set(item.path, state)
				}
				if (item.bytes.byteLength > 0) {
					const chunkBuf = Buffer.isBuffer(item.bytes) ? item.bytes : Buffer.from(item.bytes)
					for (const lineBuf of drainByteQueueLines(state.pendingBytes, chunkBuf)) {
						const decodedLine = attempt(() => state.decoder.decode(lineBuf))
						if (!decodedLine.success) {
							throw new FoundryError(
								`Archive entry "${item.path}" in "${this.#rawPath}" is not valid UTF-8 NDJSON.`,
								{ code: 'ARCHIVE', cause: decodedLine.error },
							)
						}
						const parsedLine = attempt(() => state.parser.parse(`${decodedLine.value}\n`))
						if (!parsedLine.success) {
							throw new FoundryError(
								`Archive entry "${item.path}" in "${this.#rawPath}" contains malformed NDJSON.`,
								{ code: 'ARCHIVE', cause: parsedLine.error },
							)
						}
						if (
							decodedLine.value.trim().length > 0 &&
							parseFoundryValue(decodedLine.value.trim(), isRecord) === undefined
						) {
							throw new FoundryError(
								`Archive entry "${item.path}" in "${this.#rawPath}" contains malformed NDJSON.`,
								{ code: 'ARCHIVE' },
							)
						}
						for (const record of parsedLine.value) {
							this.#line += 1
							yield requireLakeRawInputRecord(record, state.label, this.#line)
						}
					}
				}
				if (item.done) {
					const trailingBytes =
						state.pendingBytes.length > 0
							? (state.pendingBytes.take(state.pendingBytes.length) ?? Buffer.alloc(0))
							: Buffer.alloc(0)
					const tailDecode = attempt(() => state.decoder.decode(trailingBytes))
					if (!tailDecode.success) {
						throw new FoundryError(
							`Archive entry "${item.path}" in "${this.#rawPath}" is not valid UTF-8 NDJSON.`,
							{ code: 'ARCHIVE', cause: tailDecode.error },
						)
					}
					const tailParsed = attempt(() => [
						...state.parser.parse(tailDecode.value),
						...state.parser.flush(),
					])
					if (!tailParsed.success) {
						throw new FoundryError(
							`Archive entry "${item.path}" in "${this.#rawPath}" contains malformed NDJSON.`,
							{ code: 'ARCHIVE', cause: tailParsed.error },
						)
					}
					if (
						tailDecode.value.trim().length > 0 &&
						parseFoundryValue(tailDecode.value.trim(), isRecord) === undefined
					) {
						throw new FoundryError(
							`Archive entry "${item.path}" in "${this.#rawPath}" contains malformed NDJSON.`,
							{ code: 'ARCHIVE' },
						)
					}
					for (const record of tailParsed.value) {
						this.#line += 1
						yield requireLakeRawInputRecord(record, state.label, this.#line)
					}
					activeEntries.delete(item.path)
				}
			}
			return
		}

		if (!lower.endsWith('.ndjson') && !lower.endsWith('.jsonl')) {
			throw new FoundryError(
				`Unsupported input file "${this.#rawPath}"; expected .ndjson, .jsonl, .zip, or .tar.gz.`,
				{ code: 'ARCHIVE', context: { path: this.#rawPath } },
			)
		}

		const stream = createReadStream(this.#fullPath, { highWaterMark: this.#chunk })
		const decoder = new TextDecoder('utf-8', { fatal: true })
		const parser = createNDJSONParser({ strict: true })
		const pendingBytes = new TarByteQueue()
		try {
			for await (const rawChunk of stream) {
				const buf = Buffer.isBuffer(rawChunk)
					? rawChunk
					: Buffer.from(rawChunk instanceof Uint8Array ? rawChunk : String(rawChunk))
				for (const lineBuf of drainByteQueueLines(pendingBytes, buf)) {
					const decodedOutcome = attempt(() => decoder.decode(lineBuf))
					if (!decodedOutcome.success) {
						throw new FoundryError(`Input file "${this.#rawPath}" contains invalid UTF-8 bytes.`, {
							code: 'ARCHIVE',
							cause: decodedOutcome.error,
						})
					}
					const parsedOutcome = attempt(() => parser.parse(`${decodedOutcome.value}\n`))
					if (!parsedOutcome.success) {
						throw new FoundryError(`Input file "${this.#rawPath}" contains malformed NDJSON.`, {
							code: 'ARCHIVE',
							cause: parsedOutcome.error,
						})
					}
					if (
						decodedOutcome.value.trim().length > 0 &&
						parseFoundryValue(decodedOutcome.value.trim(), isRecord) === undefined
					) {
						throw new FoundryError(`Input file "${this.#rawPath}" contains malformed NDJSON.`, {
							code: 'ARCHIVE',
						})
					}
					for (const entry of parsedOutcome.value) {
						this.#line += 1
						yield requireLakeRawInputRecord(entry, this.#rawPath, this.#line)
					}
				}
			}
			const trailingBytes =
				pendingBytes.length > 0
					? (pendingBytes.take(pendingBytes.length) ?? Buffer.alloc(0))
					: Buffer.alloc(0)
			const tailDecode = attempt(() => decoder.decode(trailingBytes))
			if (!tailDecode.success) {
				throw new FoundryError(
					`Input file "${this.#rawPath}" contains invalid trailing UTF-8 bytes.`,
					{ code: 'ARCHIVE', cause: tailDecode.error },
				)
			}
			const tailParsed = attempt(() => [...parser.parse(tailDecode.value), ...parser.flush()])
			if (!tailParsed.success) {
				throw new FoundryError(
					`Input file "${this.#rawPath}" contains malformed trailing NDJSON.`,
					{
						code: 'ARCHIVE',
						cause: tailParsed.error,
					},
				)
			}
			if (
				tailDecode.value.trim().length > 0 &&
				parseFoundryValue(tailDecode.value.trim(), isRecord) === undefined
			) {
				throw new FoundryError(
					`Input file "${this.#rawPath}" contains malformed trailing NDJSON.`,
					{ code: 'ARCHIVE' },
				)
			}
			for (const entry of tailParsed.value) {
				this.#line += 1
				yield requireLakeRawInputRecord(entry, this.#rawPath, this.#line)
			}
		} catch (error) {
			if (isFoundryError(error)) throw error
			throw new FoundryError(
				`Failed streaming input file "${this.#rawPath}": ${error instanceof Error ? error.message : String(error)}`,
				{ code: 'ARCHIVE', cause: error, context: { path: this.#rawPath } },
			)
		} finally {
			stream.destroy()
		}
	}
}
