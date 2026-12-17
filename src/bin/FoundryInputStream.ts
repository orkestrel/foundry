import type { LakeRawInput } from '@src/server'
import type { FoundryInputStreamInterface, FoundryInputStreamOptions } from './types.js'
import { attempt, defaultOption, optionFaultToError, resolveOptions } from '@orkestrel/contract'
import { createNDJSONParser } from '@orkestrel/ndjson'
import { createReadStream, existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { FoundryError, isFoundryNonEmptyText } from '@src/core'
import { createArchiveReader } from '@src/server'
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
		if (!isFoundryNonEmptyText(path)) {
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
		if (!existsSync(this.#fullPath)) {
			throw new FoundryError(`Missing input file "${this.#rawPath}".`, {
				code: 'ARCHIVE',
				context: { path: this.#rawPath },
			})
		}

		const lower = this.#fullPath.toLowerCase()
		if (lower.endsWith('.zip') || lower.endsWith('.tar.gz') || lower.endsWith('.tgz')) {
			const reader = createArchiveReader()
			for await (const entry of reader.extract(this.#fullPath)) {
				if (entry.bytes.length === 0) continue
				const label = `${this.#rawPath}:${entry.path}`
				const decoder = new TextDecoder('utf-8', { fatal: true })
				const parser = createNDJSONParser({ strict: true })
				let entryLine = 0
				for (let offset = 0; offset < entry.bytes.length; offset += this.#chunk) {
					const slice = entry.bytes.subarray(
						offset,
						Math.min(entry.bytes.length, offset + this.#chunk),
					)
					const decodedSlice = attempt(() => decoder.decode(slice, { stream: true }))
					if (!decodedSlice.success) {
						throw new FoundryError(
							`Archive entry "${entry.path}" in "${this.#rawPath}" is not valid UTF-8 NDJSON.`,
							{ code: 'ARCHIVE', cause: decodedSlice.error },
						)
					}
					const parsedSlice = attempt(() => parser.parse(decodedSlice.value))
					if (!parsedSlice.success) {
						throw new FoundryError(
							`Archive entry "${entry.path}" in "${this.#rawPath}" contains malformed NDJSON.`,
							{ code: 'ARCHIVE', cause: parsedSlice.error },
						)
					}
					for (const record of parsedSlice.value) {
						entryLine += 1
						yield requireLakeRawInputRecord(record, label, entryLine)
					}
				}
				const tailDecode = attempt(() => decoder.decode())
				if (!tailDecode.success) {
					throw new FoundryError(
						`Archive entry "${entry.path}" in "${this.#rawPath}" is not valid UTF-8 NDJSON.`,
						{ code: 'ARCHIVE', cause: tailDecode.error },
					)
				}
				const tailParsed = attempt(() => [...parser.parse(tailDecode.value), ...parser.flush()])
				if (!tailParsed.success) {
					throw new FoundryError(
						`Archive entry "${entry.path}" in "${this.#rawPath}" contains malformed NDJSON.`,
						{ code: 'ARCHIVE', cause: tailParsed.error },
					)
				}
				for (const [idx, record] of tailParsed.value.entries()) {
					yield requireLakeRawInputRecord(record, label, entryLine + idx + 1)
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
		try {
			for await (const rawChunk of stream) {
				const bytes =
					rawChunk instanceof Uint8Array ? rawChunk : Buffer.from(String(rawChunk), 'utf8')
				const decodedOutcome = attempt(() => decoder.decode(bytes, { stream: true }))
				if (!decodedOutcome.success) {
					throw new FoundryError(`Input file "${this.#rawPath}" contains invalid UTF-8 bytes.`, {
						code: 'ARCHIVE',
						cause: decodedOutcome.error,
					})
				}
				const parsedOutcome = attempt(() => parser.parse(decodedOutcome.value))
				if (!parsedOutcome.success) {
					throw new FoundryError(`Input file "${this.#rawPath}" contains malformed NDJSON.`, {
						code: 'ARCHIVE',
						cause: parsedOutcome.error,
					})
				}
				for (const entry of parsedOutcome.value) {
					this.#line += 1
					yield requireLakeRawInputRecord(entry, this.#rawPath, this.#line)
				}
			}
			const tailDecode = attempt(() => decoder.decode())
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
			for (const entry of tailParsed.value) {
				this.#line += 1
				yield requireLakeRawInputRecord(entry, this.#rawPath, this.#line)
			}
		} finally {
			stream.destroy()
		}
	}
}
