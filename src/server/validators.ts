import type { Digest, TokenizerInterface } from '@orkestrel/infer'
import type { IntakeInterface } from '@orkestrel/intake'
import type {
	ArchiveReaderOptions,
	DriveClientInterface,
	ExternalCommandFunction,
	FoundryMetricHandler,
	FoundryReading,
	FoundryStopwatchInterface,
	LakeCleanCacheOptions,
	LakeCleanChunk,
	LakeCleanPrior,
	LakeCleanResult,
	LakeParquetFunction,
	LakeRawInput,
	LakeTokenizerDescriptor,
	LakeWorkerTelemetry,
	ProseCandidateWire,
	SealGuardInterface,
	ShardStoreOptions,
	TarByteQueueInterface,
} from './types.js'
import type { LakeLicenceProof } from '@src/core'
import {
	holds,
	isArray,
	isBoolean,
	isFiniteNumber,
	isFunction,
	isNonNegativeInteger,
	isNonNegativeNumber,
	isObject,
	isRecord,
	isSafeInteger,
	isString,
	literalOf,
} from '@orkestrel/contract'
import {
	isFoundryDigestString,
	isFoundryOrigin,
	isFoundryTokenizer,
	isFoundryZone,
	isLakeDensityClass,
	isLakeModality,
	isLakeSourceFormat,
	isLakeStructure,
	isProseArtifactCode,
} from '@src/core'
import {
	DEFAULT_CATALOG_BATCH_LIMIT,
	FOUNDRY_DEDUP_MODES,
	FOUNDRY_INTERPRET_LENGTH,
	FOUNDRY_METRICS,
} from './constants.js'

/** Checks whether an unknown value is a declared `LakeDedupMode` literal. */
export const isLakeDedupMode = literalOf(FOUNDRY_DEDUP_MODES)

/**
 * Checks whether an unknown value names a measured lake stage.
 *
 * @example
 * ```ts
 * isFoundryMetricName('clean') // true
 * isFoundryMetricName('sweep') // false
 * ```
 */
export const isFoundryMetricName = literalOf(FOUNDRY_METRICS)

/**
 * Checks whether an unknown value is a stage reading callback.
 *
 * @example
 * ```ts
 * isFoundryMetricHandler(() => undefined) // true
 * isFoundryMetricHandler('clean') // false
 * ```
 */
export function isFoundryMetricHandler(value: unknown): value is FoundryMetricHandler {
	return isFunction(value)
}

/**
 * Checks whether an unknown value is a stage reading whose every present figure is a finite number.
 *
 * @remarks Only the `memory` figures can be negative, because only they are signed changes.
 * @example
 * ```ts
 * isFoundryReading({ rows: 2, memory: { resident: -4096, heap: 0 } }) // true
 * isFoundryReading({ rows: -2 }) // false
 * ```
 */
export function isFoundryReading(value: unknown): value is FoundryReading {
	return holds(() => {
		if (!isRecord(value)) return false
		const { worker, rows, bytes, cpu, cache, memory, queue } = value
		return (
			(worker === undefined || isNonNegativeInteger(worker)) &&
			[rows, bytes, cpu].every((figure) => figure === undefined || isNonNegativeNumber(figure)) &&
			(cache === undefined ||
				(isRecord(cache) &&
					isNonNegativeNumber(cache['hits']) &&
					isNonNegativeNumber(cache['misses']))) &&
			(memory === undefined ||
				(isRecord(memory) &&
					isFiniteNumber(memory['resident']) &&
					isFiniteNumber(memory['heap']))) &&
			(queue === undefined ||
				(isRecord(queue) &&
					isNonNegativeNumber(queue['peak']) &&
					isNonNegativeNumber(queue['wait'])))
		)
	})
}

/**
 * Checks whether an unknown value is the start telemetry a metered pool hands a worker thread.
 *
 * @example
 * ```ts
 * isLakeWorkerTelemetry({ worker: 0, spawned: process.hrtime.bigint(), resident: 4096 }) // true
 * isLakeWorkerTelemetry({ worker: 0 }) // false
 * ```
 */
export function isLakeWorkerTelemetry(value: unknown): value is LakeWorkerTelemetry {
	return holds(
		() =>
			isRecord(value) &&
			isNonNegativeInteger(value['worker']) &&
			typeof value['spawned'] === 'bigint' &&
			isNonNegativeInteger(value['resident']),
	)
}

/**
 * Checks whether an unknown value satisfies the stage stopwatch interface contract.
 *
 * @example
 * ```ts
 * isFoundryStopwatchInterface(createFoundryStopwatch({ metric: () => undefined })) // true
 * isFoundryStopwatchInterface({ start: () => true }) // false
 * ```
 */
export function isFoundryStopwatchInterface(value: unknown): value is FoundryStopwatchInterface {
	return holds(
		() =>
			isObject(value) &&
			isFunction(Reflect.get(value, 'start')) &&
			isFunction(Reflect.get(value, 'stop')) &&
			isFunction(Reflect.get(value, 'tally')),
	)
}

/** Checks whether an unknown value is a valid bounded worker-thread pool size (`1..64`). */
export function isPipelineWorkerCount(value: unknown): value is number {
	return isSafeInteger(value) && value >= 1 && value <= 64
}

/** Checks whether an unknown value is a non-empty string without ASCII or Unicode control characters. */
export function isNonEmptyInputString(value: unknown): value is string {
	return isString(value) && value.trim().length > 0 && !/\p{Cc}/u.test(value)
}

/** Checks whether an unknown value satisfies the `IntakeInterface` admission gate contract. */
export function isIntakeObject(value: unknown): value is IntakeInterface {
	return holds(
		() =>
			isObject(value) &&
			isFunction(Reflect.get(value, 'admit')) &&
			isFunction(Reflect.get(value, 'destroy')),
	)
}

/** Checks whether an unknown value binds a valid Foundry tokenizer instance with its 64-hex digest. */
export function isTokenizerBinding(
	value: unknown,
): value is { readonly instance: TokenizerInterface; readonly digest: Digest } {
	return (
		isRecord(value) &&
		isFoundryTokenizer(value['instance']) &&
		isFoundryDigestString(value['digest'])
	)
}

/** Checks whether an unknown value is a path-and-digest tokenizer descriptor without a live instance. */
export function isLakeTokenizerDescriptor(value: unknown): value is LakeTokenizerDescriptor {
	return (
		isRecord(value) &&
		!('instance' in value) &&
		isNonEmptyInputString(value['path']) &&
		isFoundryDigestString(value['digest'])
	)
}

/** Checks whether an unknown value configures a resumable clean-result cache. */
export function isLakeCleanCacheOptions(value: unknown): value is LakeCleanCacheOptions {
	return (
		isRecord(value) &&
		isNonEmptyInputString(value['directory']) &&
		isNonEmptyInputString(value['key']) &&
		isFoundryDigestString(value['sourceDigest'])
	)
}

/** Checks whether an unknown value matches the structural shape of a `LakeRawInput` record. */
export function isLakeRawInputRecord(value: unknown): value is LakeRawInput {
	return (
		isRecord(value) &&
		isString(value['key']) &&
		isRecord(value['source']) &&
		isRecord(value['licence'])
	)
}

/**
 * Checks whether an unknown value is a well-formed `LakeCleanPrior`.
 *
 * @remarks Every count must be a non-negative integer, `hygiene.score` and `metrics.coverage` must
 * lie in `[0, 1]`, and `signals.signature` must be empty or a 64-hex digest. An absent `hygiene`,
 * `signals`, or `metrics.coverage` member is well-formed.
 * @example
 * ```ts
 * const content = 'a'.repeat(64)
 *
 * isLakeCleanPrior({ content, format: 'text', origin: 'human', structure: 'prose' }) // true
 * isLakeCleanPrior({ content, format: 'text', origin: 'human' }) // false
 * ```
 */
export function isLakeCleanPrior(value: unknown): value is LakeCleanPrior {
	return holds(() => {
		if (!isRecord(value)) return false
		const { content, format, origin, structure, hygiene, signals } = value
		if (
			!isFoundryDigestString(content) ||
			!isLakeSourceFormat(format) ||
			!isFoundryOrigin(origin) ||
			!isLakeStructure(structure)
		) {
			return false
		}
		if (
			hygiene !== undefined &&
			!(
				isRecord(hygiene) &&
				(hygiene['status'] === 'clean' ||
					hygiene['status'] === 'flagged' ||
					hygiene['status'] === 'quarantined') &&
				isNonNegativeInteger(hygiene['total']) &&
				isValidInterpretCoverage(hygiene['score'])
			)
		) {
			return false
		}
		if (signals === undefined) return true
		if (!isRecord(signals)) return false
		const { modality, metrics, signals: flags, signature } = signals
		return (
			isLakeModality(modality) &&
			isRecord(metrics) &&
			isNonNegativeInteger(metrics['declarations']) &&
			isNonNegativeInteger(metrics['tables']) &&
			isNonNegativeInteger(metrics['grouped']) &&
			isNonNegativeInteger(metrics['unreadable']) &&
			isNonNegativeInteger(metrics['foreign']) &&
			(metrics['coverage'] === undefined || isValidInterpretCoverage(metrics['coverage'])) &&
			isRecord(flags) &&
			isBoolean(flags['numeric']) &&
			isBoolean(flags['threshold']) &&
			isBoolean(flags['worked']) &&
			isLakeDensityClass(flags['density']) &&
			(signature === '' || isFoundryDigestString(signature))
		)
	})
}

/** Checks whether an unknown value conforms to one serialized `LakeCleanChunk` emitted by `LakeCleaner`. */
export function isLakeCleanChunkRecord(value: unknown): value is LakeCleanChunk {
	return (
		isRecord(value) &&
		isFoundryZone(value['zone']) &&
		isBoolean(value['canonical']) &&
		isBoolean(value['deferred']) &&
		isRecord(value['source']) &&
		isString(value['key']) &&
		isSafeInteger(value['origin']) &&
		value['origin'] >= 0 &&
		isSafeInteger(value['subchunk']) &&
		value['subchunk'] >= 0 &&
		isFoundryDigestString(value['digest']) &&
		value['signature'] instanceof Uint32Array &&
		isSafeInteger(value['tokens']) &&
		value['tokens'] >= 0 &&
		isRecord(value['row']) &&
		isRecord(value['document']) &&
		isSafeInteger(value['characters']) &&
		value['characters'] >= 0
	)
}

/** Checks whether an unknown value conforms to one `LakeCleanResult` payload returned across worker threads. */
export function isLakeCleanResultRecord(value: unknown): value is LakeCleanResult {
	const chunks = isRecord(value) ? value['chunks'] : undefined
	const quarantines = isRecord(value) ? value['quarantines'] : undefined
	return (
		isRecord(value) &&
		Array.isArray(chunks) &&
		chunks.every(isLakeCleanChunkRecord) &&
		Array.isArray(quarantines) &&
		quarantines.every(
			(item) => isRecord(item) && isString(item['key']) && isString(item['stage']),
		) &&
		isSafeInteger(value['seal']) &&
		value['seal'] >= 0 &&
		isSafeInteger(value['pii']) &&
		value['pii'] >= 0
	)
}

/** Checks whether an unknown value is a non-negative integer busy timeout. */
export function isCatalogTimeout(value: unknown): value is number {
	return isSafeInteger(value) && value >= 0
}

/** Checks whether an unknown value is a valid bounded catalog batch size. */
export function isCatalogBatchSize(value: unknown): value is number {
	return isSafeInteger(value) && value >= 1 && value <= DEFAULT_CATALOG_BATCH_LIMIT
}

/** Checks whether an unknown value is a valid normalized coverage ratio in `[0, 1]`. */
export function isValidInterpretCoverage(value: unknown): value is number {
	return isFiniteNumber(value) && value >= 0 && value <= 1
}

/** Checks whether an unknown value is a valid bounded character threshold. */
export function isValidInterpretLength(value: unknown): value is number {
	return isSafeInteger(value) && value >= 1 && value <= FOUNDRY_INTERPRET_LENGTH
}

/** Checks whether an unknown value is a safe release identifier without traversal tokens. */
export function isSafeReleaseName(value: unknown): value is string {
	return isString(value) && value.length <= 54 && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,53}$/u.test(value)
}

/** Checks whether an unknown value is a traversal-free archive member path. */
export function isSafeArchiveMember(value: unknown): value is string {
	if (!isString(value) || value.length === 0 || /\p{Cc}/u.test(value)) return false
	if (value.startsWith('/') || value.startsWith('\\') || value.includes(':')) return false
	return !value
		.replaceAll('\\', '/')
		.split('/')
		.some((seg) => seg === '..')
}

/** Checks whether an unknown value is a valid word-window width (`3..64`). */
export function isSealWindowWidth(value: unknown): value is number {
	return isSafeInteger(value) && value >= 3 && value <= 64
}

/** Checks whether an unknown value is a positive integer archive limit threshold. */
export function isArchiveLimitCount(value: unknown): value is number {
	return isSafeInteger(value) && value >= 1
}

/** Checks whether an unknown value is a valid archive compression-ratio limit (`>= 1`). */
export function isArchiveRatioLimit(value: unknown): value is number {
	return isFiniteNumber(value) && value >= 1
}

/** Checks whether an unknown value matches the bounded archive limits configuration shape. */
export function isArchiveReaderLimits(
	value: unknown,
): value is NonNullable<ArchiveReaderOptions['limits']> {
	if (!isRecord(value)) return false
	const entries = value['entries']
	const entry = value['entry']
	const total = value['total']
	const ratio = value['ratio']
	return (
		(entries === undefined || isArchiveLimitCount(entries)) &&
		(entry === undefined || isArchiveLimitCount(entry)) &&
		(total === undefined || isArchiveLimitCount(total)) &&
		(ratio === undefined || isArchiveRatioLimit(ratio))
	)
}

/** Checks whether an unknown value is a positive byte shard rotation ceiling. */
export function isShardLimit(value: unknown): value is number {
	return isSafeInteger(value) && value >= 1
}

/**
 * Checks whether an unknown value is a valid zero-based shard segment index.
 *
 * @example
 * ```ts
 * import { isShardIndex } from '@orkestrel/foundry/server'
 *
 * isShardIndex(0) // true
 * ```
 */
export function isShardIndex(value: unknown): value is number {
	return isSafeInteger(value) && value >= 0
}

/** Checks whether an unknown value is a valid Zstandard compression level (`1..22`). */
export function isZstdLevel(value: unknown): value is number {
	return isSafeInteger(value) && value >= 1 && value <= 22
}

/** Checks whether an unknown value satisfies the sharded reader/writer options contract. */
export function isShardStoreOptions(value: unknown): value is ShardStoreOptions {
	if (!isRecord(value)) return false
	const limit = value['limit']
	const compress = value['compress']
	const level = value['level']
	return (
		(limit === undefined || isShardLimit(limit)) &&
		(compress === undefined || isBoolean(compress)) &&
		(level === undefined || isZstdLevel(level))
	)
}

/** Checks whether an unknown value is a valid Google Drive CLI timeout in milliseconds. */
export function isGDriveTimeout(value: unknown): value is number {
	return isSafeInteger(value) && value >= 1 && value <= 3_600_000
}

/** Checks whether an unknown value is a valid Google Drive subprocess output ceiling in bytes. */
export function isGDriveBufferLimit(value: unknown): value is number {
	return isSafeInteger(value) && value >= 1024 && value <= 256 * 1024 * 1024
}

/** Checks whether an unknown value is a valid Google Cloud quota project identifier. */
export function isGDriveProject(value: unknown): value is string {
	return isString(value) && /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/u.test(value)
}

/** Checks whether an unknown value is a valid bounded retry count (`0..10`) for transient Google Drive CLI errors. */
export function isGDriveRetries(value: unknown): value is number {
	return isSafeInteger(value) && value >= 0 && value <= 10
}

/** Checks whether an unknown value is a valid base retry backoff delay (`0..60_000 ms`) for Google Drive CLI calls. */
export function isGDriveRetryDelay(value: unknown): value is number {
	return isSafeInteger(value) && value >= 0 && value <= 60_000
}

/** Checks whether an unknown value is an external command runner callback. */
export function isExternalCommandFunction(value: unknown): value is ExternalCommandFunction {
	return isFunction(value)
}

/** Checks whether an unknown value is a streaming Parquet ingestion adapter callback. */
export function isLakeParquetFunction(value: unknown): value is LakeParquetFunction {
	return isFunction(value)
}

/** Checks whether an unknown value is one of the enumerated licence proof basis literals. */
export function isLakeLicenceProof(value: unknown): value is LakeLicenceProof {
	return (
		value === 'file_header' ||
		value === 'repository_file' ||
		value === 'row_metadata' ||
		value === 'article_xml' ||
		value === 'statute' ||
		value === 'publisher_statement' ||
		value === 'generated'
	)
}

/** Checks whether an unknown value satisfies the exclusion guard interface contract. */
export function isSealGuardInterface(value: unknown): value is SealGuardInterface {
	return holds(() => {
		if (!isObject(value) || !('digest' in value)) return false
		const proto: unknown = Object.getPrototypeOf(value)
		const ownDesc = Object.getOwnPropertyDescriptor(value, 'digest')
		const protoDesc = isObject(proto) ? Object.getOwnPropertyDescriptor(proto, 'digest') : undefined
		const desc = ownDesc ?? protoDesc
		const hasValidDigest =
			desc !== undefined
				? 'value' in desc
					? isFoundryDigestString(desc.value)
					: typeof desc.get === 'function'
				: true
		return (
			hasValidDigest &&
			isFunction(Reflect.get(value, 'build')) &&
			isFunction(Reflect.get(value, 'snapshot')) &&
			isFunction(Reflect.get(value, 'guard')) &&
			isFunction(Reflect.get(value, 'scan')) &&
			isFunction(Reflect.get(value, 'ledgers')) &&
			isFunction(Reflect.get(value, 'close'))
		)
	})
}

/** Checks whether an unknown value satisfies the remote Drive transport interface contract. */
export function isDriveClientInterface(value: unknown): value is DriveClientInterface {
	return holds(
		() =>
			isObject(value) &&
			isFunction(Reflect.get(value, 'mkdir')) &&
			isFunction(Reflect.get(value, 'upload')) &&
			isFunction(Reflect.get(value, 'list')) &&
			isFunction(Reflect.get(value, 'read')) &&
			isFunction(Reflect.get(value, 'digest')),
	)
}

/** Checks whether an unknown value implements the `TarByteQueueInterface` streaming buffer contract. */
export function isTarByteQueue(value: unknown): value is TarByteQueueInterface {
	return holds(
		() =>
			isObject(value) &&
			isFunction(Reflect.get(value, 'push')) &&
			isFunction(Reflect.get(value, 'take')) &&
			isFunction(Reflect.get(value, 'skip')),
	)
}

/** Checks whether an unknown value conforms strictly to `ProseCandidateWire`. */
export function isProseCandidateWire(value: unknown): value is ProseCandidateWire {
	return holds(() => {
		if (!isRecord(value)) return false
		const stringKeys: readonly string[] = [
			'row_id',
			'band',
			'source_key',
			'record_id',
			'content_sha256',
			'parent_sha256',
			'licence',
			'evidence',
			'author',
			'publisher',
			'outlet',
			'source_group',
			'modification',
			'context',
			'text',
		]
		if (!stringKeys.every((key) => isString(value[key]))) return false
		if (!isBoolean(value['hasNativeH2'])) return false
		const strips = value['strips']
		if (!isArray(strips) || !strips.every(isProseArtifactCode)) return false
		if (!isNonNegativeInteger(value['paraCount']) || !isNonNegativeInteger(value['tokens'])) {
			return false
		}
		const ctxBucket = value['ctx_bucket']
		if (ctxBucket !== undefined && !isString(ctxBucket)) return false
		const isSeedV1 = value['isSeedV1']
		if (isSeedV1 !== undefined && !isBoolean(isSeedV1)) return false
		const seedV1Origin = value['seedV1Origin']
		return seedV1Origin === undefined || isString(seedV1Origin)
	})
}
