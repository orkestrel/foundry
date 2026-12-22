import type { TokenizerInterface } from '@orkestrel/infer'
import type {
	FoundryChunk,
	FoundryManifest,
	FoundryObservation,
	FoundryPolicy,
	FoundryReceipt,
	FoundryRecord,
	FoundryScore,
	FoundryScorerInterface,
	FoundryTombstone,
	LakeFeedRow,
	LakeReleaseManifest,
	LakeShard,
	LakeSource,
} from '@src/core'
import {
	computeCanonicalDigest,
	FOUNDRY_HYGIENE_CONFIG,
	FOUNDRY_HYGIENE_VERSION,
	FOUNDRY_ZERO_DIGEST,
	FoundryError,
} from '@src/core'

/** Subclasses `FoundryError` to prove cross-hierarchy error recognition. */
export class FoundryTestSubError extends FoundryError {
	readonly detail = 'subclass'
}

/** Builds one content-addressed `FoundryRecord` test fixture. */
export async function buildFoundryRecordFixture(
	completion: string,
	overrides?: {
		readonly licence?: string
		readonly evidence?: string
		readonly attribution?: string
		readonly origin?: 'human' | 'symbolic' | 'model'
		readonly prompt?: string
		readonly group?: string
		readonly parent?: string
	},
): Promise<FoundryRecord> {
	const licence = overrides?.licence ?? 'MIT'
	const evidence = overrides?.evidence ?? 'Repository root LICENSE'
	const needsAttribution =
		licence !== 'CC0-1.0' && licence !== 'Unlicense' && licence !== 'LicenseRef-US-Gov-PD'
	const attribution =
		overrides?.attribution !== undefined
			? overrides.attribution
			: needsAttribution
				? 'Orkestrel Corpus Contributors'
				: undefined
	const input = {
		...(overrides?.parent === undefined ? {} : { parent: overrides.parent }),
		transform: {
			operation: 'clean' as const,
			generator: 'foundry-cleaner',
			version: '1.2.0',
			date: '2026-12-16',
		},
		origin: overrides?.origin ?? ('human' as const),
		source: {
			name: 'sample-corpus',
			locator: 'local://sample',
			digest: 'a'.repeat(64),
			date: '2026-12-16',
			licence: {
				identifier: licence,
				evidence,
				...(attribution === undefined ? {} : { attribution }),
			},
		},
		format: 'prose' as const,
		...(overrides?.prompt === undefined ? {} : { prompt: overrides.prompt }),
		completion,
		...(overrides?.group === undefined ? {} : { group: overrides.group }),
	}
	const id = await computeCanonicalDigest(input)
	return Object.freeze({ id, ...input })
}

/** Builds a valid sovereign `FoundryPolicy` fixture enforcing zero hygiene defects. */
export function buildFoundryPolicyFixture(): FoundryPolicy {
	return {
		name: 'sovereign-v1',
		version: 1,
		track: 'language',
		scope: 'sovereign',
		bars: [
			{
				scorer: 'hygiene',
				version: FOUNDRY_HYGIENE_VERSION,
				config: FOUNDRY_HYGIENE_CONFIG,
				metric: 'hygiene.total',
				ceiling: 0,
			},
		],
		grades: [
			{
				tier: 'verified',
				origins: ['human', 'symbolic'],
				bars: [],
				share: [0.3, 1],
			},
			{
				tier: 'synthetic',
				origins: ['model'],
				bars: [],
				share: [0, 0.5],
			},
		],
	}
}

/** Builds a hostile proxy whose property traps throw unconditionally to test guard safety. */
export function buildFoundryThrowingProxy(message = 'Trap fired.'): object {
	return new Proxy(
		{},
		{
			get() {
				throw new Error(message)
			},
			has() {
				throw new Error(message)
			},
			ownKeys() {
				throw new Error(message)
			},
			getOwnPropertyDescriptor() {
				throw new Error(message)
			},
		},
	)
}

/** Builds a minimal `TokenizerInterface` boundary implementation for core token tests. */
export function buildFoundryTokenizer(overrides?: {
	readonly span?: number
	readonly ends?: readonly number[]
	readonly specials?: ReadonlySet<number>
}): TokenizerInterface {
	const encoder = new TextEncoder()
	return {
		span: overrides?.span ?? 4,
		ends: overrides?.ends ?? [2],
		specials: overrides?.specials ?? new Set([0, 1, 2]),
		encode(text: string) {
			return text.length === 0
				? []
				: text
						.trim()
						.split(/\s+/u)
						.map((_word, index) => index + 10)
		},
		decode(tokens: readonly number[]) {
			return tokens.map((token) => String(token)).join(' ')
		},
		bytes(token: number) {
			return encoder.encode(String(token))
		},
	}
}

/** Builds a valid `FoundryObservation` fixture for a given record digest. */
export function buildFoundryObservationFixture(
	recordId: string,
	overrides?: {
		readonly scorer?: string
		readonly version?: string
		readonly config?: string
		readonly date?: string
		readonly metrics?: Readonly<Record<string, number>>
	},
): FoundryObservation {
	return Object.freeze({
		record: recordId,
		scorer: overrides?.scorer ?? 'hygiene',
		version: overrides?.version ?? FOUNDRY_HYGIENE_VERSION,
		config: overrides?.config ?? FOUNDRY_HYGIENE_CONFIG,
		date: overrides?.date ?? '2026-12-16',
		metrics: Object.freeze(overrides?.metrics ?? { 'hygiene.total': 0 }),
		findings: Object.freeze([]),
	})
}

/** Builds a valid `FoundryTombstone` fixture for a given record digest. */
export function buildFoundryTombstoneFixture(
	recordId: string,
	overrides?: {
		readonly revocation?: 'takedown' | 'licence' | 'burned' | 'defect'
		readonly evidence?: string
		readonly date?: string
	},
): FoundryTombstone {
	return Object.freeze({
		record: recordId,
		revocation: overrides?.revocation ?? 'takedown',
		evidence: overrides?.evidence ?? 'Ticket #404',
		date: overrides?.date ?? '2026-12-16',
	})
}

/** Builds a valid content-addressed `FoundryChunk` fixture. */
export async function buildFoundryChunkFixture(
	records: readonly string[] = ['a'.repeat(64)],
): Promise<FoundryChunk> {
	const input = {
		records: Object.freeze([...records]),
		replay: Object.freeze([]),
		tokens: Object.freeze({ verified: 16, audited: 0, synthetic: 0 }),
		groups: 1,
	}
	const digest = await computeCanonicalDigest(input)
	return Object.freeze({ digest, ...input })
}

/** Builds a valid content-addressed `FoundryManifest` fixture. */
export async function buildFoundryManifestFixture(): Promise<FoundryManifest> {
	const chunk = await buildFoundryChunkFixture()
	const input = {
		policy: 'b'.repeat(64),
		tokenizer: 'c'.repeat(64),
		seed: 42,
		chunks: Object.freeze([chunk]),
		overlaps: Object.freeze([
			Object.freeze({
				split: 'seen',
				exact: 0,
				windows: Object.freeze({ 8: 0, 13: 0 }),
			}),
		]),
	}
	const digest = await computeCanonicalDigest(input)
	return Object.freeze({ digest, ...input })
}

/** Builds a valid content-addressed `FoundryReceipt` fixture. */
export async function buildFoundryReceiptFixture(looks = 1): Promise<FoundryReceipt> {
	const input = {
		manifests: Object.freeze(['d'.repeat(64)]),
		base: FOUNDRY_ZERO_DIGEST,
		checkpoint: 'e'.repeat(64),
		config: 'f'.repeat(64),
		seed: 7,
		dev: Object.freeze({ suite: '1'.repeat(64), rows: 10, score: 0.9, unsafe: 0 }),
		keep: Object.freeze({ suite: '2'.repeat(64), rows: 10, score: 0.9, unsafe: 0 }),
		looks,
		traces: Object.freeze([Object.freeze({ chunk: '3'.repeat(64), delta: 0.05, alignment: 0.9 })]),
	}
	const digest = await computeCanonicalDigest(input)
	return Object.freeze({ digest, ...input })
}

/** Builds a valid `LakeShard` fixture for core validator and contract tests. */
export function buildFoundryShardCoreFixture(overrides?: {
	readonly zone?: 'sovereign' | 'adapter' | 'stress'
	readonly path?: string
}): LakeShard {
	const zone = overrides?.zone ?? 'sovereign'
	return Object.freeze({
		id: `${zone}-00000`,
		release: 'v1',
		zone,
		path: overrides?.path ?? `shards/${zone}-00000.jsonl.zst`,
		compression: 'zstd',
		rows: 1,
		bytes: Object.freeze({ raw: 120, compressed: 64 }),
		digest: Object.freeze({ raw: 'b'.repeat(64), compressed: 'c'.repeat(64) }),
		created: '2026-12-16T00:00:00.000Z',
	})
}

/** Builds a valid `LakeSource` fixture for core validator and contract tests. */
export function buildFoundrySourceCoreFixture(): LakeSource {
	return Object.freeze({
		id: 'a'.repeat(64),
		name: 'sample-source',
		locator: 'local://sample',
		digest: 'b'.repeat(64),
		date: '2026-12-16',
		publisher: 'Orkestrel',
		licence: 'MIT',
		evidence: 'LICENSE',
		attribution: 'Orkestrel Corpus Contributors',
		verified: true,
	})
}

/** Builds a valid `LakeReleaseManifest` fixture for core validator and contract tests. */
export function buildFoundryReleaseManifestFixture(overrides?: {
	readonly zone?: 'sovereign' | 'adapter' | 'stress'
	readonly shards?: readonly LakeShard[]
	readonly catalogPath?: string
	readonly sums?: string
	readonly attribution?: string
}): LakeReleaseManifest {
	const zone = overrides?.zone ?? 'sovereign'
	const shard = buildFoundryShardCoreFixture({ zone })
	return Object.freeze({
		version: 1,
		release: 'v1',
		zone,
		eligible: zone === 'sovereign',
		seal: 'a'.repeat(64),
		versions: Object.freeze({ pii: '1.2.0', hygiene: '1.2.0', signals: '1.0.0' }),
		signals: 'full',
		created: '2026-12-16T00:00:00.000Z',
		totals: Object.freeze({ rows: 1, tokens: 12, raw: 120, compressed: 64 }),
		shards: overrides?.shards ?? Object.freeze([shard]),
		catalog: Object.freeze({
			path: overrides?.catalogPath ?? 'catalog/sovereign-lake.sqlite',
			digest: 'd'.repeat(64),
		}),
		sums: overrides?.sums ?? 'SHA256SUMS',
		attribution: overrides?.attribution ?? 'attribution.csv',
	})
}

/** Builds a valid `LakeFeedRow` fixture for core parser and validator tests. */
export function buildFoundryFeedRowCoreFixture(): LakeFeedRow {
	return Object.freeze({
		text: 'Net revenue reached 42 million dollars.',
		group: 'finance',
		record: 'a'.repeat(64),
		seal: 'b'.repeat(64),
		provenance: Object.freeze({
			source: 'sample-corpus',
			licence: 'MIT',
			generator: 'foundry-cleaner',
			date: '2026-12-16',
			digest: 'c'.repeat(64),
		}),
	})
}

/** Builds a deterministic `FoundryScorerInterface` collaborator for `Foundry` orchestration tests. */
export function buildFoundryScorerStub(
	name: string,
	version: string,
	config: string,
	evaluate: (record: FoundryRecord) => FoundryScore | Promise<FoundryScore>,
): FoundryScorerInterface {
	return {
		name,
		version,
		config,
		score(record: FoundryRecord) {
			return evaluate(record)
		},
	}
}
