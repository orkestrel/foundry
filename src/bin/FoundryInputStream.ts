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
import { createReadStream, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { createZstdDecompress } from 'node:zlib'
import { FoundryError, isFoundryError, parseFoundryValue } from '@src/core'
import {
	assertNoSymlinkPath,
	assertZstdFrames,
	createArchiveReader,
	drainByteQueueLines,
	FOUNDRY_EMPTY_BUFFER,
	TarByteQueue,
} from '@src/server'
import { requireLakeRawInputRecord } from './helpers.js'
import { isStreamChunkBytes } from './validators.js'

/**
 * Streams validated `LakeRawInput` records in O(1) memory from a `.ndjson`, `.jsonl`, `.ndjson.zst`, `.jsonl.zst`, `.zip`, or `.tar.gz` file.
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
		const statOutcome = attempt(() => statSync(this.#fullPath))
		if (!statOutcome.success) {
			const error = statOutcome.error
			if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
				throw new FoundryError(`Missing input file "${this.#rawPath}".`, {
					code: 'ARCHIVE',
					cause: error,
					context: { path: this.#rawPath },
				})
			}
			throw new FoundryError(error instanceof Error ? error.message : String(error), {
				code: 'ARCHIVE',
				cause: error,
				context: { path: this.#rawPath },
			})
		}
		if (!statOutcome.value.isFile()) {
			throw new FoundryError(`Input file "${this.#rawPath}" is not a regular file.`, {
				code: 'ARCHIVE',
				context: { path: this.#rawPath },
			})
		}

		const lower = this.#fullPath.toLowerCase()
		if (lower.endsWith('.zip') || lower.endsWith('.tar.gz') || lower.endsWith('.tgz')) {
			const reader = createArchiveReader()
			const activeEntries = new Map<
				string,
				{
					readonly label: string
					readonly decoder: TextDecoder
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
						pendingBytes: new TarByteQueue(),
					})
				if (existingState === undefined) {
					activeEntries.set(item.path, state)
				}
				if (item.bytes.byteLength > 0) {
					const chunkBuf = Buffer.isBuffer(item.bytes)
						? item.bytes
						: Buffer.from(item.bytes.buffer, item.bytes.byteOffset, item.bytes.byteLength)
					for (const lineBuf of drainByteQueueLines(state.pendingBytes, chunkBuf)) {
						const decodedLine = attempt(() => state.decoder.decode(lineBuf))
						if (!decodedLine.success) {
							throw new FoundryError(
								`Archive entry "${item.path}" in "${this.#rawPath}" is not valid UTF-8 NDJSON.`,
								{ code: 'ARCHIVE', cause: decodedLine.error },
							)
						}
						const trimmed = decodedLine.value.trim()
						if (trimmed.length === 0) {
							continue
						}
						const parsed = parseFoundryValue(trimmed, isRecord)
						if (parsed === undefined) {
							throw new FoundryError(
								`Archive entry "${item.path}" in "${this.#rawPath}" contains malformed NDJSON.`,
								{ code: 'ARCHIVE' },
							)
						}
						this.#line += 1
						yield requireLakeRawInputRecord(parsed, state.label, this.#line)
					}
				}
				if (item.done) {
					const trailingBytes =
						state.pendingBytes.length > 0
							? (state.pendingBytes.take(state.pendingBytes.length) ?? FOUNDRY_EMPTY_BUFFER)
							: FOUNDRY_EMPTY_BUFFER
					const tailDecode = attempt(() => state.decoder.decode(trailingBytes))
					if (!tailDecode.success) {
						throw new FoundryError(
							`Archive entry "${item.path}" in "${this.#rawPath}" is not valid UTF-8 NDJSON.`,
							{ code: 'ARCHIVE', cause: tailDecode.error },
						)
					}
					const trimmed = tailDecode.value.trim()
					if (trimmed.length > 0) {
						const parsed = parseFoundryValue(trimmed, isRecord)
						if (parsed === undefined) {
							throw new FoundryError(
								`Archive entry "${item.path}" in "${this.#rawPath}" contains malformed NDJSON.`,
								{ code: 'ARCHIVE' },
							)
						}
						this.#line += 1
						yield requireLakeRawInputRecord(parsed, state.label, this.#line)
					}
					activeEntries.delete(item.path)
				}
			}
			return
		}

		const compressed = lower.endsWith('.ndjson.zst') || lower.endsWith('.jsonl.zst')
		if (!compressed && !lower.endsWith('.ndjson') && !lower.endsWith('.jsonl')) {
			throw new FoundryError(
				`Unsupported input file "${this.#rawPath}"; expected .ndjson, .jsonl, .ndjson.zst, .jsonl.zst, .zip, or .tar.gz.`,
				{ code: 'ARCHIVE', context: { path: this.#rawPath } },
			)
		}

		if (compressed) assertZstdFrames('FoundryInputStream.iterate')
		const fileStream = createReadStream(this.#fullPath, { highWaterMark: this.#chunk })
		const zstdStream = compressed ? createZstdDecompress() : undefined
		if (zstdStream !== undefined) {
			// `pipe` forwards no errors, so a failed file read must end the decompressor itself.
			fileStream.on('error', (error) => {
				zstdStream.destroy(error)
			})
			fileStream.pipe(zstdStream)
		}
		const decoder = new TextDecoder('utf-8', { fatal: true })
		const pendingBytes = new TarByteQueue()
		try {
			for await (const rawChunk of zstdStream ?? fileStream) {
				const buf = Buffer.isBuffer(rawChunk)
					? rawChunk
					: rawChunk instanceof Uint8Array
						? Buffer.from(rawChunk.buffer, rawChunk.byteOffset, rawChunk.byteLength)
						: Buffer.from(String(rawChunk))
				for (const lineBuf of drainByteQueueLines(pendingBytes, buf)) {
					const decodedOutcome = attempt(() => decoder.decode(lineBuf))
					if (!decodedOutcome.success) {
						throw new FoundryError(`Input file "${this.#rawPath}" contains invalid UTF-8 bytes.`, {
							code: 'ARCHIVE',
							cause: decodedOutcome.error,
						})
					}
					const trimmed = decodedOutcome.value.trim()
					if (trimmed.length === 0) {
						continue
					}
					const parsed = parseFoundryValue(trimmed, isRecord)
					if (parsed === undefined) {
						throw new FoundryError(`Input file "${this.#rawPath}" contains malformed NDJSON.`, {
							code: 'ARCHIVE',
						})
					}
					this.#line += 1
					yield requireLakeRawInputRecord(parsed, this.#rawPath, this.#line)
				}
			}
			const trailingBytes =
				pendingBytes.length > 0
					? (pendingBytes.take(pendingBytes.length) ?? FOUNDRY_EMPTY_BUFFER)
					: FOUNDRY_EMPTY_BUFFER
			const tailDecode = attempt(() => decoder.decode(trailingBytes))
			if (!tailDecode.success) {
				throw new FoundryError(
					`Input file "${this.#rawPath}" contains invalid trailing UTF-8 bytes.`,
					{ code: 'ARCHIVE', cause: tailDecode.error },
				)
			}
			const trimmed = tailDecode.value.trim()
			if (trimmed.length > 0) {
				const parsed = parseFoundryValue(trimmed, isRecord)
				if (parsed === undefined) {
					throw new FoundryError(
						`Input file "${this.#rawPath}" contains malformed trailing NDJSON.`,
						{ code: 'ARCHIVE' },
					)
				}
				this.#line += 1
				yield requireLakeRawInputRecord(parsed, this.#rawPath, this.#line)
			}
		} catch (error) {
			if (isFoundryError(error)) throw error
			throw new FoundryError(
				`Failed streaming input file "${this.#rawPath}": ${error instanceof Error ? error.message : String(error)}`,
				{ code: 'ARCHIVE', cause: error, context: { path: this.#rawPath } },
			)
		} finally {
			fileStream.destroy()
			zstdStream?.destroy()
		}
	}
}
