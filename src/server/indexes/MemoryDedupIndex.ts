import type { Digest } from '@orkestrel/infer'
import type { MemoryDedupIndexOptions, StreamingDedupIndexInterface } from '../types.js'
import {
	attempt,
	defaultOption,
	isFiniteNumber,
	isSafeInteger,
	optionFaultToError,
	resolveOptions,
} from '@orkestrel/contract'
import { computeMinHashSignature } from '@orkestrel/train'
import { FoundryError } from '@src/core'
import { DEFAULT_MINHASH_BAND_WIDTH, DEFAULT_MINHASH_THRESHOLD } from '../constants.js'

/**
 * Classifies exact and LSH near-duplicate documents against an in-memory index.
 *
 * @remarks
 * Classification matches `StreamingDedupIndex` for signatures of one width. Digests, signatures, and
 * band buckets live in flat typed arrays that double on demand, so `capacity` sizes the first
 * allocation and never limits the row count. The first indexed signature fixes the signature width.
 * `transact` runs its callback directly and restores nothing when the callback throws.
 *
 * @example
 * ```ts
 * import { MemoryDedupIndex } from './MemoryDedupIndex.js'
 *
 * const index = new MemoryDedupIndex({ capacity: 1_000_000, threshold: 0.85 })
 * index.classify('1'.repeat(64), 'Sample document body text') // { duplicate: false }
 * index.close()
 * ```
 */
export class MemoryDedupIndex implements StreamingDedupIndexInterface {
	// Table indexes shared by `#keys`, `#values`, and `#tallies`; band `b` lives at `#BANDS + b`.
	static readonly #CLAIMED = 0
	static readonly #EXACT = 1
	static readonly #BANDS = 2
	static readonly #DIGEST_WORDS = 8
	static readonly #SLOT_LIMIT = 2 ** 31

	readonly #capacity: number
	readonly #threshold: number
	readonly #bandWidth: number
	readonly #maxBucketEntries: number
	readonly #digest = new Uint32Array(MemoryDedupIndex.#DIGEST_WORDS)
	readonly #nonHexClaimed = new Set<string>()
	readonly #nonHexExact = new Set<string>()
	// Open-addressed tables: exact key words, plus one non-zero value per occupied slot.
	readonly #keys: Uint32Array[] = []
	readonly #values: Uint32Array[] = []
	readonly #tallies: number[] = []
	readonly #candidates: number[] = []
	#sigs = new Uint32Array(0)
	#seen = new Uint32Array(0)
	#entryRowId = new Uint32Array(0)
	#entryNext = new Uint32Array(0)
	#sigWords = 0
	#bandCount = 0
	#rowCapacity = 0
	#poolCount = 0
	#stamp = 0
	#exactCount = 0
	#nearCount = 0
	#closed = false

	/** Creates an in-memory dedup index from validated capacity, threshold, and banding limits. */
	constructor(options?: MemoryDedupIndexOptions) {
		const resolved = resolveOptions(
			options ?? {},
			{
				capacity: defaultOption(
					(value): value is number => isSafeInteger(value) && value >= 1,
					16_384,
				),
				threshold: defaultOption(
					(value): value is number => isFiniteNumber(value) && value >= 0 && value <= 1,
					DEFAULT_MINHASH_THRESHOLD,
				),
				bandWidth: defaultOption(
					(value): value is number => isSafeInteger(value) && value >= 1,
					DEFAULT_MINHASH_BAND_WIDTH,
				),
				maxBucketEntries: defaultOption(
					(value): value is number => isSafeInteger(value) && value >= 1,
					32,
				),
			},
			{
				door: 'MemoryDedupIndex',
				refuse: (fault) =>
					new FoundryError(optionFaultToError(fault).message, {
						code: 'ARGUMENT',
						context: { key: fault.key, reason: fault.reason },
					}),
			},
		)
		this.#capacity = resolved.capacity
		this.#threshold = resolved.threshold
		this.#bandWidth = resolved.bandWidth
		this.#maxBucketEntries = resolved.maxBucketEntries
		this.#createTable(MemoryDedupIndex.#CLAIMED, MemoryDedupIndex.#DIGEST_WORDS)
		this.#createTable(MemoryDedupIndex.#EXACT, MemoryDedupIndex.#DIGEST_WORDS)
	}

	/** Returns the count of distinct exact content digests recorded in the index. */
	get exact(): number {
		this.#assertOpen()
		return this.#exactCount
	}

	/** Returns the count of MinHash LSH signatures indexed for near-duplicate screening. */
	get near(): number {
		this.#assertOpen()
		return this.#nearCount
	}

	/** Checks content digest and text shingles against the in-memory dedup index. */
	classify(
		contentDigestHex: string,
		text: string,
		signature?: Uint32Array,
		threshold?: number,
	): {
		readonly duplicate: boolean
		readonly cause?: 'exact' | 'near'
		readonly detail?: string
	} {
		this.#assertOpen()
		if (threshold !== undefined && (!isFiniteNumber(threshold) || threshold < 0 || threshold > 1)) {
			throw new FoundryError('MinHash threshold must be a finite number in [0, 1].', {
				code: 'ARGUMENT',
			})
		}
		if (this.#hasExact(contentDigestHex)) {
			return { duplicate: true, cause: 'exact', detail: contentDigestHex }
		}
		const sig = signature ?? computeMinHashSignature(text)
		this.#assertWidth(sig)
		const matchedId = this.#findNear(sig, threshold ?? this.#threshold)
		if (matchedId > 0) {
			return { duplicate: true, cause: 'near', detail: `row=${String(matchedId)}` }
		}
		this.#insertDocument(contentDigestHex, sig)
		return { duplicate: false }
	}

	/** Records a document digest if unseen and returns whether it was newly stored. */
	claim(id: Digest): boolean {
		this.#assertOpen()
		return this.#addDigest(MemoryDedupIndex.#CLAIMED, id, this.#nonHexClaimed)
	}

	/** Runs a synchronous callback as one index write unit. */
	transact<T>(fn: () => T): T {
		this.#assertOpen()
		return fn()
	}

	/** Releases the in-memory deduplication state. */
	close(): void {
		if (this.#closed) return
		this.#closed = true
		this.#keys.length = 0
		this.#values.length = 0
		this.#tallies.length = 0
		this.#candidates.length = 0
		this.#nonHexClaimed.clear()
		this.#nonHexExact.clear()
		this.#sigs = new Uint32Array(0)
		this.#seen = new Uint32Array(0)
		this.#entryRowId = new Uint32Array(0)
		this.#entryNext = new Uint32Array(0)
	}

	#assertOpen(): void {
		if (this.#closed) {
			throw new FoundryError('MemoryDedupIndex is closed.', { code: 'CATALOG' })
		}
	}

	#assertWidth(sig: Uint32Array): void {
		if (sig.length < this.#bandWidth || (this.#sigWords !== 0 && sig.length !== this.#sigWords)) {
			throw new FoundryError(
				'MinHash signature must fill at least one band and match the indexed signature width.',
				{
					code: 'ARGUMENT',
					context: {
						words: sig.length,
						expected: this.#sigWords === 0 ? undefined : this.#sigWords,
						bandWidth: this.#bandWidth,
					},
				},
			)
		}
	}

	// Decodes a lowercase 64-hex digest into the `#digest` scratch words; false for any other string.
	#decodeDigest(digest: string): boolean {
		if (digest.length !== 64) return false
		for (let word = 0; word < MemoryDedupIndex.#DIGEST_WORDS; word += 1) {
			let bits = 0
			for (let index = word * 8; index < word * 8 + 8; index += 1) {
				const code = digest.charCodeAt(index)
				const nibble =
					code >= 48 && code <= 57 ? code - 48 : code >= 97 && code <= 102 ? code - 87 : -1
				if (nibble < 0) return false
				bits = (bits << 4) | nibble
			}
			this.#digest[word] = bits
		}
		return true
	}

	#hasExact(digest: string): boolean {
		if (!this.#decodeDigest(digest)) return this.#nonHexExact.has(digest)
		const table = MemoryDedupIndex.#EXACT
		const slot = this.#locateSlot(table, MemoryDedupIndex.#DIGEST_WORDS, this.#digest, 0)
		return this.#requireTable(this.#values, table)[slot] !== 0
	}

	#addDigest(table: number, digest: string, fallback: Set<string>): boolean {
		if (!this.#decodeDigest(digest)) {
			if (fallback.has(digest)) return false
			fallback.add(digest)
			return true
		}
		return this.#exchangeValue(table, MemoryDedupIndex.#DIGEST_WORDS, this.#digest, 0, 1) === 0
	}

	// Returns the first row at or above the threshold, visiting bands in order and rows newest first.
	#findNear(sig: Uint32Array, threshold: number): number {
		if (this.#nearCount === 0) return 0
		if (this.#stamp === 0xffffffff) {
			this.#seen.fill(0)
			this.#stamp = 0
		}
		this.#stamp += 1
		this.#candidates.length = 0
		for (let band = 0; band < this.#bandCount; band += 1) {
			const table = MemoryDedupIndex.#BANDS + band
			const slot = this.#locateSlot(table, this.#bandWidth, sig, band * this.#bandWidth)
			let entry = this.#requireTable(this.#values, table)[slot] ?? 0
			for (let step = 0; step < this.#maxBucketEntries && entry !== 0; step += 1) {
				const rowId = this.#entryRowId[entry] ?? 0
				if (this.#seen[rowId] !== this.#stamp) {
					this.#seen[rowId] = this.#stamp
					this.#candidates.push(rowId)
				}
				entry = this.#entryNext[entry] ?? 0
			}
		}
		for (const candidateId of this.#candidates) {
			if (this.#measureRow(sig, candidateId) >= threshold) return candidateId
		}
		return 0
	}

	#measureRow(sig: Uint32Array, rowId: number): number {
		const offset = (rowId - 1) * this.#sigWords
		let matched = 0
		for (let word = 0; word < this.#sigWords; word += 1) {
			if (sig[word] === this.#sigs[offset + word]) matched += 1
		}
		return matched / this.#sigWords
	}

	// Reserves every allocation before the first write, so a refused allocation leaves the index intact.
	#insertDocument(digest: string, sig: Uint32Array): void {
		if (this.#sigWords === 0) this.#learnWidth(sig.length)
		if (this.#nearCount >= this.#rowCapacity) this.#growRows()
		this.#reserveSlot(MemoryDedupIndex.#EXACT, MemoryDedupIndex.#DIGEST_WORDS)
		for (let band = 0; band < this.#bandCount; band += 1) {
			this.#reserveSlot(MemoryDedupIndex.#BANDS + band, this.#bandWidth)
		}
		this.#addDigest(MemoryDedupIndex.#EXACT, digest, this.#nonHexExact)
		this.#exactCount += 1
		this.#nearCount += 1
		const rowId = this.#nearCount
		this.#sigs.set(sig, (rowId - 1) * this.#sigWords)
		for (let band = 0; band < this.#bandCount; band += 1) {
			this.#poolCount += 1
			const entry = this.#poolCount
			this.#entryRowId[entry] = rowId
			this.#entryNext[entry] = this.#exchangeValue(
				MemoryDedupIndex.#BANDS + band,
				this.#bandWidth,
				sig,
				band * this.#bandWidth,
				entry,
			)
		}
	}

	#learnWidth(sigWords: number): void {
		const bandCount = Math.floor(sigWords / this.#bandWidth)
		for (let band = 0; band < bandCount; band += 1) {
			this.#createTable(MemoryDedupIndex.#BANDS + band, this.#bandWidth)
		}
		// Row 0 and entry 0 stay unused because zero marks an empty slot and the end of a chain.
		this.#sigs = this.#allocateWords(this.#capacity, sigWords)
		this.#seen = this.#allocateWords(this.#capacity + 1, 1)
		this.#entryRowId = this.#allocateWords(this.#capacity * bandCount + 1, 1)
		this.#entryNext = this.#allocateWords(this.#capacity * bandCount + 1, 1)
		this.#rowCapacity = this.#capacity
		this.#bandCount = bandCount
		this.#sigWords = sigWords
	}

	#growRows(): void {
		const rows = this.#rowCapacity * 2
		const entries = rows * this.#bandCount + 1
		this.#sigs = this.#extendWords(this.#sigs, rows, this.#sigWords)
		this.#seen = this.#extendWords(this.#seen, rows + 1, 1)
		this.#entryRowId = this.#extendWords(this.#entryRowId, entries, 1)
		this.#entryNext = this.#extendWords(this.#entryNext, entries, 1)
		this.#rowCapacity = rows
	}

	#extendWords(source: Uint32Array, slots: number, width: number): Uint32Array<ArrayBuffer> {
		const extended = this.#allocateWords(slots, width)
		extended.set(source)
		return extended
	}

	#allocateWords(slots: number, width: number): Uint32Array<ArrayBuffer> {
		const outcome =
			slots <= MemoryDedupIndex.#SLOT_LIMIT
				? attempt(() => new Uint32Array(slots * width))
				: undefined
		if (outcome === undefined || !outcome.success) {
			throw new FoundryError('MemoryDedupIndex cannot allocate the requested capacity.', {
				code: 'CATALOG',
				context: { slots, width },
				...(outcome === undefined ? {} : { cause: outcome.error }),
			})
		}
		return outcome.value
	}

	// Sizes a power-of-two table that holds `capacity` keys at a load factor of 0.65 or less.
	#createTable(table: number, width: number): void {
		const slots = 2 ** Math.max(4, Math.ceil(Math.log2(this.#capacity / 0.65 + 1)))
		const keys = this.#allocateWords(slots, width)
		const values = this.#allocateWords(slots, 1)
		this.#keys[table] = keys
		this.#values[table] = values
		this.#tallies[table] = 0
	}

	#requireTable(tables: readonly Uint32Array[], table: number): Uint32Array {
		const words = tables[table]
		if (words === undefined) {
			throw new FoundryError('MemoryDedupIndex table is missing.', {
				code: 'CATALOG',
				context: { table },
			})
		}
		return words
	}

	// Doubles a table when one more key would reach the 0.65 load factor.
	#reserveSlot(table: number, width: number): void {
		const values = this.#requireTable(this.#values, table)
		if (((this.#tallies[table] ?? 0) + 1) * 10 < values.length * 6.5) return
		const keys = this.#requireTable(this.#keys, table)
		const nextKeys = this.#allocateWords(values.length * 2, width)
		const nextValues = this.#allocateWords(values.length * 2, 1)
		this.#keys[table] = nextKeys
		this.#values[table] = nextValues
		for (let slot = 0; slot < values.length; slot += 1) {
			const value = values[slot] ?? 0
			if (value === 0) continue
			const target = this.#locateSlot(table, width, keys, slot * width)
			for (let word = 0; word < width; word += 1) {
				nextKeys[target * width + word] = keys[slot * width + word] ?? 0
			}
			nextValues[target] = value
		}
	}

	// Stores a non-zero value under a key and returns the value it replaced, or 0 for an added key.
	#exchangeValue(
		table: number,
		width: number,
		words: Uint32Array,
		offset: number,
		value: number,
	): number {
		this.#reserveSlot(table, width)
		const values = this.#requireTable(this.#values, table)
		const slot = this.#locateSlot(table, width, words, offset)
		const previous = values[slot] ?? 0
		if (previous === 0) {
			const keys = this.#requireTable(this.#keys, table)
			for (let word = 0; word < width; word += 1) {
				keys[slot * width + word] = words[offset + word] ?? 0
			}
			this.#tallies[table] = (this.#tallies[table] ?? 0) + 1
		}
		values[slot] = value
		return previous
	}

	// Returns the slot holding the exact key words, or the empty slot where they belong.
	#locateSlot(table: number, width: number, words: Uint32Array, offset: number): number {
		const keys = this.#requireTable(this.#keys, table)
		const values = this.#requireTable(this.#values, table)
		const mask = values.length - 1
		const start = this.#hashWords(table, width, words, offset) & mask
		for (let probe = 0; probe < values.length; probe += 1) {
			const slot = (start + probe) & mask
			if (values[slot] === 0 || this.#matchesKey(keys, slot * width, words, offset, width)) {
				return slot
			}
		}
		throw new FoundryError('MemoryDedupIndex table has no free slot.', {
			code: 'CATALOG',
			context: { table },
		})
	}

	#matchesKey(
		keys: Uint32Array,
		base: number,
		words: Uint32Array,
		offset: number,
		width: number,
	): boolean {
		for (let word = 0; word < width; word += 1) {
			if (keys[base + word] !== words[offset + word]) return false
		}
		return true
	}

	// Mixes the table index and key words with 32-bit FNV-1a steps and a Murmur-style finish.
	#hashWords(table: number, width: number, words: Uint32Array, offset: number): number {
		let hash = 0x811c9dc5 ^ table
		for (let word = 0; word < width; word += 1) {
			hash = Math.imul(hash ^ (words[offset + word] ?? 0), 0x01000193)
			hash ^= hash >>> 15
		}
		const mixed = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b)
		return mixed ^ (mixed >>> 13)
	}
}
