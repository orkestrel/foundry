import {
	arrayShape,
	booleanShape,
	createContract,
	integerShape,
	literalShape,
	numberShape,
	objectShape,
	optionalShape,
	recordShape,
	stringShape,
	unionShape,
} from '@orkestrel/contract'
import {
	FOUNDRY_FORMATS,
	FOUNDRY_ORIGINS,
	FOUNDRY_REVOCATIONS,
	FOUNDRY_SCOPES,
	FOUNDRY_SIGNAL_MODES,
	FOUNDRY_TRACKS,
	FOUNDRY_ZONES,
} from './constants.js'
import {
	foundryBarShape,
	foundryDateShape,
	foundryDigestShape,
	foundryEvaluationShape,
	foundryFindingShape,
	foundryGradeShape,
	foundryManifestPathShape,
	foundryNonEmptyTextShape,
	foundrySourceShape,
	foundryTraceShape,
	foundryTransformShape,
	lakeShardShape,
	lakeSourceShape,
} from './shapers.js'

/** Validates a single Foundry quality bar descriptor. */
export const FOUNDRY_BAR_CONTRACT = createContract(foundryBarShape)

/** Validates a single Foundry admission grade rule. */
export const FOUNDRY_GRADE_CONTRACT = createContract(foundryGradeShape)

/** Validates declarative `FoundryPolicy` definitions. */
export const FOUNDRY_POLICY_CONTRACT = createContract(
	objectShape({
		name: foundryNonEmptyTextShape,
		version: integerShape({ min: 1 }),
		track: literalShape(FOUNDRY_TRACKS),
		scope: literalShape(FOUNDRY_SCOPES),
		bars: arrayShape(foundryBarShape),
		grades: arrayShape(foundryGradeShape, { min: 1 }),
	}),
)

/** Validates immutable `FoundryRecord` entries. */
export const FOUNDRY_RECORD_CONTRACT = createContract(
	objectShape({
		id: foundryDigestShape,
		parent: optionalShape(foundryDigestShape),
		transform: foundryTransformShape,
		origin: literalShape(FOUNDRY_ORIGINS),
		source: foundrySourceShape,
		format: literalShape(FOUNDRY_FORMATS),
		prompt: optionalShape(stringShape()),
		notes: optionalShape(arrayShape(stringShape())),
		completion: stringShape(),
		group: optionalShape(stringShape()),
	}),
)

/** Validates `FoundryObservation` scorer records. */
export const FOUNDRY_OBSERVATION_CONTRACT = createContract(
	objectShape({
		metrics: recordShape(numberShape()),
		findings: arrayShape(foundryFindingShape),
		record: foundryDigestShape,
		scorer: foundryNonEmptyTextShape,
		version: foundryNonEmptyTextShape,
		config: foundryDigestShape,
		date: foundryDateShape,
	}),
)

/** Validates append-only `FoundryTombstone` revocations. */
export const FOUNDRY_TOMBSTONE_CONTRACT = createContract(
	objectShape({
		record: foundryDigestShape,
		revocation: literalShape(FOUNDRY_REVOCATIONS),
		evidence: foundryNonEmptyTextShape,
		date: foundryDateShape,
	}),
)

/** Validates assembled `FoundryChunk` records. */
export const FOUNDRY_CHUNK_CONTRACT = createContract(
	objectShape({
		digest: foundryDigestShape,
		records: arrayShape(foundryDigestShape),
		replay: arrayShape(foundryDigestShape),
		tokens: objectShape({
			verified: integerShape({ min: 0 }),
			audited: integerShape({ min: 0 }),
			synthetic: integerShape({ min: 0 }),
		}),
		groups: integerShape({ min: 0 }),
	}),
)

/** Validates end-to-end `FoundryReceipt` provenance records. */
export const FOUNDRY_RECEIPT_CONTRACT = createContract(
	objectShape({
		digest: foundryDigestShape,
		manifests: arrayShape(foundryDigestShape, { min: 1 }),
		base: foundryDigestShape,
		parent: optionalShape(foundryDigestShape),
		checkpoint: foundryDigestShape,
		config: foundryDigestShape,
		seed: integerShape({ min: 0 }),
		dev: foundryEvaluationShape,
		keep: foundryEvaluationShape,
		looks: integerShape({ min: 0 }),
		traces: arrayShape(foundryTraceShape),
	}),
)

/** Validates persisted `LakeShard` metadata entries. */
export const FOUNDRY_SHARD_CONTRACT = createContract(lakeShardShape)

/** Validates persisted `LakeSource` entries. */
export const FOUNDRY_SOURCE_CONTRACT = createContract(lakeSourceShape)

/** Validates immutable `LakeReleaseManifest` release payloads with matched-pair `signals`. */
export const FOUNDRY_RELEASE_MANIFEST_CONTRACT = createContract(
	unionShape(
		objectShape({
			version: integerShape({ min: 1 }),
			release: foundryNonEmptyTextShape,
			zone: literalShape(FOUNDRY_ZONES),
			eligible: booleanShape(),
			seal: foundryDigestShape,
			versions: objectShape({
				pii: foundryNonEmptyTextShape,
				hygiene: foundryNonEmptyTextShape,
				signals: foundryNonEmptyTextShape,
			}),
			signals: literalShape(FOUNDRY_SIGNAL_MODES),
			created: foundryNonEmptyTextShape,
			totals: objectShape({
				rows: integerShape({ min: 0 }),
				tokens: integerShape({ min: 0 }),
				raw: integerShape({ min: 0 }),
				compressed: integerShape({ min: 0 }),
			}),
			shards: arrayShape(lakeShardShape),
			catalog: objectShape({
				path: foundryManifestPathShape,
				digest: foundryDigestShape,
			}),
			sums: foundryManifestPathShape,
			attribution: foundryManifestPathShape,
		}),
		objectShape({
			version: integerShape({ min: 1 }),
			release: foundryNonEmptyTextShape,
			zone: literalShape(FOUNDRY_ZONES),
			eligible: booleanShape(),
			seal: foundryDigestShape,
			versions: objectShape({
				pii: foundryNonEmptyTextShape,
				hygiene: foundryNonEmptyTextShape,
			}),
			created: foundryNonEmptyTextShape,
			totals: objectShape({
				rows: integerShape({ min: 0 }),
				tokens: integerShape({ min: 0 }),
				raw: integerShape({ min: 0 }),
				compressed: integerShape({ min: 0 }),
			}),
			shards: arrayShape(lakeShardShape),
			catalog: objectShape({
				path: foundryManifestPathShape,
				digest: foundryDigestShape,
			}),
			sums: foundryManifestPathShape,
			attribution: foundryManifestPathShape,
		}),
	),
)

/** Groups all schema contracts for Foundry data structures. */
export const FOUNDRY_CONTRACTS = Object.freeze({
	policy: FOUNDRY_POLICY_CONTRACT,
	record: FOUNDRY_RECORD_CONTRACT,
	observation: FOUNDRY_OBSERVATION_CONTRACT,
	tombstone: FOUNDRY_TOMBSTONE_CONTRACT,
	chunk: FOUNDRY_CHUNK_CONTRACT,
	receipt: FOUNDRY_RECEIPT_CONTRACT,
	shard: FOUNDRY_SHARD_CONTRACT,
	source: FOUNDRY_SOURCE_CONTRACT,
	release: FOUNDRY_RELEASE_MANIFEST_CONTRACT,
})
