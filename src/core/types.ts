import type { Digest } from '@orkestrel/infer'
import type { CorpusOverlap, MinHashOptions, RowProvenance } from '@orkestrel/train'
import type {
	FOUNDRY_CAUSES,
	FOUNDRY_DENSITY_CLASSES,
	FOUNDRY_DIAGNOSTIC_BUCKETS,
	FOUNDRY_ERROR_CODES,
	FOUNDRY_FORMATS,
	FOUNDRY_HYGIENE,
	FOUNDRY_HYGIENE_PROFILES,
	FOUNDRY_OPERATIONS,
	FOUNDRY_ORIGINS,
	FOUNDRY_REVOCATIONS,
	FOUNDRY_SCOPES,
	FOUNDRY_SIGNAL_MODES,
	FOUNDRY_SOURCE_FORMATS,
	FOUNDRY_TIERS,
	FOUNDRY_TOKEN_BUCKETS,
	FOUNDRY_TRACKS,
	FOUNDRY_VERIFIER_CLASSES,
	FOUNDRY_ZONES,
	LAKE_MODALITIES,
	LAKE_STRUCTURES,
} from './constants.js'

/** Configures optional version and digest metadata for a Foundry quality scorer. */
export interface FoundryScorerOptions {
	readonly version?: string
	readonly config?: Digest
}

/** Pairs a Foundry hygiene defect dimension with the pattern that locates spans in text. */
export interface FoundryHygieneRule {
	readonly code: FoundryHygiene
	readonly pattern: RegExp
}

/** Names one Foundry curation track (`symbolic` or `language`). */
export type FoundryTrack = (typeof FOUNDRY_TRACKS)[number]

/** Names one admission licence scope (`sovereign`, `adapter`, or `evaluation`). */
export type FoundryScope = (typeof FOUNDRY_SCOPES)[number]

/** Names the provenance origin of a curated training record. */
export type FoundryOrigin = (typeof FOUNDRY_ORIGINS)[number]

/** Names the deterministic verifier class backing a record's correctness claim. */
export type FoundryVerifierClass = (typeof FOUNDRY_VERIFIER_CLASSES)[number]

/** Names the curation operation that produced a Foundry record. */
export type FoundryOperation = (typeof FOUNDRY_OPERATIONS)[number]

/** Names the structural text shape of a curated record. */
export type FoundryFormat = (typeof FOUNDRY_FORMATS)[number]

/** Names the quality tier assigned after gate admission. */
export type FoundryTier = (typeof FOUNDRY_TIERS)[number]

/** Names one deterministic hygiene finding dimension scanned by Foundry. */
export type FoundryHygiene = (typeof FOUNDRY_HYGIENE)[number]

/** Names one supported Foundry hygiene rule profile. */
export type FoundryHygieneProfile = (typeof FOUNDRY_HYGIENE_PROFILES)[number]

/** Configures source format and rule profile overrides for deterministic `scanHygiene` evaluation. */
export interface FoundryHygieneOptions {
	readonly format?: LakeSourceFormat
	readonly profile?: FoundryHygieneProfile
}

/** Names one append-only revocation cause recorded on a tombstone. */
export type FoundryRevocation = (typeof FOUNDRY_REVOCATIONS)[number]

/** Names one admission acceptance or refusal reason code. */
export type FoundryCause = (typeof FOUNDRY_CAUSES)[number]

/** Names one structured `FoundryError` failure code. */
export type FoundryErrorCode = (typeof FOUNDRY_ERROR_CODES)[number]

/** Names one physical storage zone across the isolated SQLite catalogs. */
export type FoundryZone = (typeof FOUNDRY_ZONES)[number]

/** Names one content modality stored on a cataloged lake document. */
export type LakeModality = (typeof LAKE_MODALITIES)[number]

/** Names one document structure stored on a cataloged lake document. */
export type LakeStructure = (typeof LAKE_STRUCTURES)[number]

/** Names one supported source format ingested by the lake pipeline. */
export type LakeSourceFormat = (typeof FOUNDRY_SOURCE_FORMATS)[number]

/** Names one structural density classification assigned during curation. */
export type LakeDensityClass = (typeof FOUNDRY_DENSITY_CLASSES)[number]

/** Names the signal extraction mode applied while cleaning lake chunks. */
export type LakeSignalMode = (typeof FOUNDRY_SIGNAL_MODES)[number]

/** Names one token-length bucket used for curriculum balance. */
export type LakeTokenBucket = (typeof FOUNDRY_TOKEN_BUCKETS)[number]

/** Describes the SPDX licence metadata and evidence attached to a source dataset. */
export interface FoundryLicence {
	readonly identifier: string
	readonly evidence: string
	readonly attribution?: string
}

/** Describes one upstream dataset source ingested by Foundry. */
export interface FoundrySource {
	readonly name: string
	readonly locator: string
	readonly digest: Digest
	readonly date: string
	readonly licence: FoundryLicence
}

/** Describes the deterministic or model transform step that produced a record. */
export interface FoundryTransform {
	readonly operation: FoundryOperation
	readonly generator: string
	readonly version: string
	readonly date: string
}

/** Records one immutable, content-addressed Foundry corpus example. */
export interface FoundryRecord {
	readonly id: Digest
	readonly parent?: Digest
	readonly transform: FoundryTransform
	readonly origin: FoundryOrigin
	readonly source: FoundrySource
	readonly format: FoundryFormat
	readonly prompt?: string
	/** Optional external notes or addendum lines kept strictly separate from authoritative `prompt`. */
	readonly notes?: readonly string[]
	readonly completion: string
	readonly group?: string
}

/** Carries the unhashed payload used to compute a content-addressed `FoundryRecord`. */
export type FoundryRecordInput = Omit<FoundryRecord, 'id'>

/** Locates one scanned hygiene defect span inside a record text. */
export interface FoundryFinding {
	readonly code: string
	readonly span: readonly [start: number, end: number]
}

/** Carries continuous metric readings and defect spans emitted by one scorer. */
export interface FoundryScore {
	readonly metrics: Readonly<Record<string, number>>
	readonly findings: readonly FoundryFinding[]
}

/** Binds one `FoundryScore` observation to its immutable record, scorer config, and date. */
export interface FoundryObservation extends FoundryScore {
	readonly record: Digest
	readonly scorer: string
	readonly version: string
	readonly config: Digest
	readonly date: string
}

/** Computes deterministic or model-based quality metrics over a single `FoundryRecord`. */
export interface FoundryScorerInterface {
	readonly name: string
	readonly version: string
	readonly config: Digest
	/** Evaluates quality or token metrics over one foundry record. */
	score(record: FoundryRecord): FoundryScore | Promise<FoundryScore>
}

/** Records an immutable append-only revocation against a record digest. */
export interface FoundryTombstone {
	readonly record: Digest
	readonly revocation: FoundryRevocation
	readonly evidence: string
	readonly date: string
}

/** Defines one numeric floor or ceiling requirement bound to a named scorer configuration. */
export interface FoundryBar {
	readonly scorer: string
	readonly version: string
	readonly config: Digest
	readonly metric: string
	readonly floor?: number
	readonly ceiling?: number
}

/** Defines one admission tier's eligible origins, quality bars, and target mix bounds. */
export interface FoundryGrade {
	readonly tier: FoundryTier
	readonly origins: readonly FoundryOrigin[]
	readonly bars: readonly FoundryBar[]
	readonly share: readonly [floor: number, ceiling: number]
}

/** Defines the declarative, content-addressed curation policy governing one Foundry run. */
export interface FoundryPolicy {
	readonly name: string
	readonly version: number
	readonly track: FoundryTrack
	readonly scope: FoundryScope
	readonly bars: readonly FoundryBar[]
	readonly grades: readonly FoundryGrade[]
}

/** Bundles lineage ancestors, recorded observations, and active tombstones for admission. */
export interface FoundryEvidence {
	readonly ancestors: readonly FoundryRecord[]
	readonly observations: readonly FoundryObservation[]
	readonly tombstones: readonly FoundryTombstone[]
}

/** Records one structured admission cause alongside the triggering scorer metric value. */
export interface FoundryReason {
	readonly cause: FoundryCause
	readonly scorer?: string
	readonly metric?: string
	readonly value?: number
}

/** Captures the deterministic admission decision (`tier !== undefined` implies admitted) for one record. */
export interface FoundryAdmission {
	readonly record: Digest
	readonly policy: Digest
	readonly tier?: FoundryTier
	readonly reasons: readonly FoundryReason[]
}

/** Represents one admitted record candidate available for chunk assembly. */
export interface FoundryCandidate {
	readonly record: Digest
	readonly tier: FoundryTier
	readonly tokens: number
	readonly group?: string
}

/** Configures deterministic mix-quota assembly for a single training chunk. */
export interface FoundryChunkOptions {
	readonly budget: number
	readonly seed: number
	readonly spent?: readonly Digest[]
	readonly replay?: { readonly records: readonly Digest[]; readonly share: number }
}

/** Records one assembled training chunk, its tier token tally, and distinct group count. */
export interface FoundryChunk {
	readonly digest: Digest
	readonly records: readonly Digest[]
	readonly replay: readonly Digest[]
	readonly tokens: Readonly<Record<FoundryTier, number>>
	readonly groups: number
}

/** Carries the unhashed payload used to compute a content-addressed `FoundryChunk`. */
export type FoundryChunkInput = Omit<FoundryChunk, 'digest'>

/** Records the complete deterministic dataset manifest produced from a policy, tokenizer, and seed. */
export interface FoundryManifest {
	readonly digest: Digest
	readonly policy: Digest
	readonly tokenizer: Digest
	readonly seed: number
	readonly chunks: readonly FoundryChunk[]
	readonly overlaps: readonly CorpusOverlap[]
}

/** Carries the unhashed payload used to compute a content-addressed `FoundryManifest`. */
export type FoundryManifestInput = Omit<FoundryManifest, 'digest'>

/** Summarizes evaluation exactness and unsafe commit share on one pinned suite. */
export interface FoundryEvaluation {
	readonly suite: Digest
	readonly rows: number
	readonly score: number
	readonly unsafe: number
}

/** Records per-chunk causal traceback influence delta and gradient alignment. */
export interface FoundryTrace {
	readonly chunk: Digest
	readonly delta: number
	readonly alignment: number
}

/** Records end-to-end training, evaluation, and causal chunk traceback provenance for one run. */
export interface FoundryReceipt {
	readonly digest: Digest
	readonly manifests: readonly Digest[]
	readonly base: Digest
	readonly parent?: Digest
	readonly checkpoint: Digest
	readonly config: Digest
	readonly seed: number
	readonly dev: FoundryEvaluation
	readonly keep: FoundryEvaluation
	readonly looks: number
	readonly traces: readonly FoundryTrace[]
}

/** Carries the unhashed payload used to compute a content-addressed `FoundryReceipt`. */
export type FoundryReceiptInput = Omit<FoundryReceipt, 'digest'>

/** Configures a structured `FoundryError` with code, optional context, and underlying cause. */
export interface FoundryErrorOptions {
	readonly code: FoundryErrorCode
	readonly context?: Readonly<Record<string, unknown>>
	readonly cause?: unknown
}

/** Configures a `Foundry` controller instance with policy, stamp date, and injected domain scorers. */
export interface FoundryOptions {
	readonly policy: FoundryPolicy
	readonly date: string
	readonly scorers?: readonly FoundryScorerInterface[]
}

/** Exposes the stateful curation store, admission engine, and seeded chunk assembler. */
export interface FoundryInterface {
	readonly policy: FoundryPolicy
	/** Retrieves one registered curation record by digest, if stored. */
	record(id: Digest): FoundryRecord | undefined
	/** Lists every registered curation record in deterministic digest order. */
	records(): readonly FoundryRecord[]
	/** Validates and registers one entry in the curation store. */
	add(record: FoundryRecord): Promise<boolean>
	/** Attaches one scorer observation to an existing curation record. */
	observe(observation: FoundryObservation): boolean
	/** Applies an immutable revocation tombstone to a registered record. */
	revoke(tombstone: FoundryTombstone): boolean
	/** Runs every configured scorer against a registered record. */
	score(id: Digest): Promise<readonly FoundryObservation[]>
	/** Computes and returns the deterministic admission decision for a record. */
	admit(id: Digest): Promise<FoundryAdmission>
	/** Builds a deterministic quota-checked chunk from admitted entries. */
	assemble(options: FoundryChunkOptions): Promise<FoundryChunk>
	/** Resets all stored records, observations, and tombstones. */
	clear(): void
}

/** Configures contiguous word-window overlap scanning across Foundry records and held splits. */
export interface FoundryOverlapGateOptions {
	readonly windows?: readonly number[]
}

/** Records one per-row loss event consumed by causal traceback scoring. */
export interface FoundryRowEvent {
	readonly step: number
	readonly loss: number
	readonly count: number
	readonly group?: string
}

/** Captures one contiguous normalized word-window overlap witness across splits. */
export interface FoundryOverlapWitness {
	readonly split: string
	readonly window: number
	readonly position: number
	readonly shingle: string
}

/** Configures signature-backed LSH near-duplicate detection using `@orkestrel/train`. */
export interface FoundryMinHashOptions extends MinHashOptions {
	readonly bands?: number
	readonly threshold?: number
}

/** Summarizes exact and windowed overlap findings between Foundry records and reference splits. */
export interface FoundryOverlapGateResult {
	readonly overlaps: readonly CorpusOverlap[]
	readonly witnesses: readonly FoundryOverlapWitness[]
	readonly clean: boolean
}

/** Records one near-duplicate Foundry record dropped during MinHash deduplication. */
export interface FoundryDedupDrop {
	readonly record: Digest
	readonly match: Digest
	readonly similarity: number
}

/** Captures deterministic kept records and near-duplicate drop witnesses from `deduplicateFoundryRecords`. */
export interface FoundryDedupResult {
	readonly kept: readonly FoundryRecord[]
	readonly dropped: readonly FoundryDedupDrop[]
}

/** Names why a candidate paraphrase failed deterministic Foundry semantic-drift checks. */
export type FoundrySemanticDriftReason = 'hygiene' | 'number_multiset' | 'polarity' | 'enum'

/** Configures optional token and numeric tolerance checks for `checkFoundrySemanticDrift`. */
export interface FoundryDriftOptions {
	readonly required?: readonly string[]
	readonly forbidden?: readonly string[]
	readonly tolerance?: number
}

/** Captures deterministic hygiene, numeric multiset, and token invariance checks between texts. */
export interface FoundrySemanticDriftResult {
	readonly clean: boolean
	readonly reason?: FoundrySemanticDriftReason
	readonly numbers: {
		readonly expected: readonly number[]
		readonly actual: readonly number[]
	}
}

/** Configures chunk-level causal traceback computation over per-row loss streams. */
export interface FoundryTracebackInput {
	readonly events: readonly FoundryRowEvent[]
	readonly chunks: readonly FoundryChunk[]
	readonly score: {
		readonly before: number
		readonly after: number
	}
}

/** Names one orthogonal diagnostic bucket pairing text hygiene with structural `interpret` coverage. */
export type FoundryDiagnosticBucket = (typeof FOUNDRY_DIAGNOSTIC_BUCKETS)[number]

/**
 * Configures context-safe PII scrubbing.
 *
 * @remarks
 * Setting `tables` to `false` or passing `modality: 'tabular'` disables bare numeric `[IP]` and
 * `[PHONE]` matching inside table rows and dotted semantic version strings.
 */
export interface PIIScrubOptions {
	readonly modality?: LakeModality
	readonly tables?: boolean
}

/** Captures scrubbed text plus redaction telemetry counts. */
export interface PIIScrubResult {
	readonly text: string
	readonly replacements: number
	readonly emails: number
	readonly ssns: number
	readonly phones: number
	readonly ips: number
	readonly secrets: number
}

/** Records one physical source registration in a zone catalog. */
export interface LakeSource {
	readonly id: Digest
	readonly name: string
	readonly locator: string
	readonly digest: Digest
	readonly date: string
	readonly publisher: string
	readonly licence: string
	readonly evidence: string
	readonly attribution?: string
	readonly compilation?: string
	readonly verified: boolean
}

/** Names the proof basis backing a dataset or record SPDX licence claim. */
export type LakeLicenceProof =
	| 'file_header'
	| 'repository_file'
	| 'row_metadata'
	| 'article_xml'
	| 'statute'
	| 'publisher_statement'
	| 'generated'

/** Records a verified licence classification decision. */
export interface LakeLicenceClassification {
	readonly zone: FoundryZone | 'quarantine'
	readonly eligible: boolean
	readonly reason?: string
}

/** Records one immutable physical shard file (`jsonl` or `jsonl.zst`). */
export interface LakeShard {
	readonly id: string
	readonly release: string
	readonly zone: FoundryZone
	readonly path: string
	readonly compression: 'zstd' | 'none'
	readonly rows: number
	readonly bytes: {
		readonly raw: number
		readonly compressed: number
	}
	readonly digest: {
		readonly raw: Digest
		readonly compressed?: Digest
	}
	readonly created: string
}

/** Carries full multi-axis metadata for one cataloged lake document chunk. */
export interface LakeDocument {
	readonly id: Digest
	readonly parent?: Digest
	readonly source: Digest
	readonly key: string
	readonly cluster: string
	readonly licence: string
	readonly evidence: string
	readonly proof: LakeLicenceProof
	readonly attribution?: string
	readonly zone: FoundryZone
	readonly eligible: boolean
	readonly tier: FoundryTier
	readonly revoked: boolean
	readonly seal: {
		readonly verified: boolean
		readonly digest: Digest
		readonly date: string
	}
	readonly taxonomy: {
		readonly category: string
		readonly domain: string
		readonly subdomain: string
		readonly language: string
		readonly modality: LakeModality
		readonly structure: LakeStructure
		readonly format: LakeSourceFormat
		readonly origin: FoundryOrigin
		readonly verifier?: FoundryVerifierClass
		readonly generator: string
	}
	readonly hygiene: {
		readonly status: 'clean' | 'flagged' | 'quarantined'
		readonly total: number
		readonly score: number
	}
	readonly pii: {
		readonly scrubbed: boolean
		readonly replacements: number
	}
	readonly metrics: {
		readonly declarations: number
		readonly tables: number
		readonly grouped: number
		readonly unreadable: number
		readonly foreign: number
		readonly coverage?: number
	}
	readonly signals: {
		readonly numeric: boolean
		readonly threshold: boolean
		readonly worked: boolean
		readonly density: LakeDensityClass
	}
	readonly digests: {
		readonly content: Digest
		readonly parent: Digest
		readonly signature: string
	}
	readonly location: {
		readonly shard: string
		readonly line: number
		readonly offset: number
		readonly length: number
		readonly characters: number
	}
	readonly chunk: {
		readonly index: number
		readonly count: number
	}
	readonly tokens: {
		readonly count: number
		readonly mode: 'exact' | 'estimated'
		readonly tokenizer?: Digest
		readonly bucket: LakeTokenBucket
	}
	readonly sample: number
}

/** Records one tokenized document entry keyed by `(record, tokenizer)`. */
export interface LakeTokenCount {
	readonly record: Digest
	readonly tokenizer: Digest
	readonly tokens: number
	readonly date: string
}

/** Carries one materialized shard JSONL record written into `.jsonl` or `.jsonl.zst` files. */
export interface LakeShardRow {
	readonly record: Digest
	readonly text: string
	readonly source: string
	readonly key: string
	readonly domain: string
	readonly category: string
	readonly language: string
	readonly modality: LakeModality
	readonly structure: LakeStructure
	readonly format: LakeSourceFormat
	readonly origin: FoundryOrigin
	readonly verifier?: FoundryVerifierClass
	readonly generator: string
	readonly date: string
	readonly licence: string
	readonly evidence: string
	readonly attribution?: string
	readonly digest: Digest
	readonly content: Digest
	readonly parent: Digest
	readonly chunk: {
		readonly index: number
		readonly count: number
	}
	readonly seal: Digest
	readonly characters: number
	readonly tokens: number
}

/**
 * Carries one `kiln`-compatible exported scratch feed row.
 *
 * @remarks
 * Satisfies `@orkestrel/kiln` `FeedRow` (`text`) while attaching `RowProvenance` and seal digest.
 */
export interface LakeFeedRow {
	readonly text: string
	readonly group: string
	readonly record: Digest
	readonly seal: Digest
	readonly provenance: RowProvenance
}

/** Records an immutable `v1`+ sovereign release manifest stored on disk and Drive.
 * @remarks `versions` names the cleaner code that produced the release: `pii` holds
 * `FOUNDRY_PII_VERSION`, `hygiene` holds `FOUNDRY_HYGIENE_VERSION`, and `versions.signals` holds
 * the server `FOUNDRY_SIGNALS_VERSION`. `signals` is the signal mode every row of the release was
 * cleaned in. `versions.signals` and `signals` form an optional matched pair: current releases
 * emit both, pre-`signals` legacy `v1` manifests omit both, and half-stamped manifests are refused. */
export interface LakeReleaseManifest {
	readonly version: number
	readonly release: string
	readonly zone: FoundryZone
	readonly eligible: boolean
	readonly seal: Digest
	readonly versions: {
		readonly pii: string
		readonly hygiene: string
		readonly signals?: string
	}
	readonly signals?: LakeSignalMode
	readonly created: string
	readonly totals: {
		readonly rows: number
		readonly tokens: number
		readonly raw: number
		readonly compressed: number
	}
	readonly shards: readonly LakeShard[]
	readonly catalog: {
		readonly path: string
		readonly digest: Digest
	}
	readonly sums: string
	readonly attribution: string
}

/** Summarizes before/after statistics emitted by a versioned lake re-clean run. */
export interface LakeRecleanDiff {
	readonly scanned: number
	readonly retained: number
	readonly promoted: number
	readonly updated: number
	readonly quarantined: number
	readonly dropped: {
		readonly seal: number
		readonly duplicate: number
		readonly revoked: number
	}
	readonly changes: {
		readonly pii: number
		readonly tables: number
	}
	readonly tokens: {
		readonly before: number
		readonly after: number
	}
}

/** Names one canonical prose repair tag matching the external teacher JSONL contract (`rewrite_dangling_opener` mirrors wire format). */
export type ProseRepairTag =
	| 'trim_dateline'
	| 'trim_quote_attribution'
	| 'trim_residual_cite_or_header'
	| 'rewrite_dangling_opener'
	| 'rewrite_person_to_impersonal'
	| 'insert_headings'

/** Names one teacher-reported blocker code from the external grading wire format. */
export type ProseBlockerCode =
	| 'truncated'
	| 'markup_or_math'
	| 'unresolved_xref'
	| 'non_expository'
	| 'corrupt_or_non_english'
	| 'needs_rewrite'

/** Names one deterministic prose artifact strip rule identifier. */
export type ProseArtifactCode =
	| 'cc_footer'
	| 'editorial_note'
	| 'embed_marker'
	| 'lead_header'
	| 'numbered_subhead'
	| 'lead_label'
	| 'inline_cite'
	| 'back_matter'
	| 'boilerplate_line'
	| 'escaped_quote'

/** Names one deterministic prose defect code scanned prior to teacher grading. */
export type ProseDefectCode =
	| 'ocr_ligature'
	| 'xref_absent'
	| 'wetlab_stats'
	| 'interior_subhead'
	| 'embed_visual_ref'
	| 'notice_or_frontmatter'

/** Names the provenance edit class recorded on a frozen prose entry. */
export type ProseEditClass =
	| 'verbatim'
	| 'strip'
	| 'trim'
	| 'rewrite'
	| 'heading'
	| 'mixed'
	| 'synthesized'

/** Names a three-way prose curation verdict matching external teacher wire labels. */
export type ProseVerdict = 'KEEP_AS_IS' | 'REPAIR_LIGHT' | 'DROP'

/** Names a two-way long-context eligibility verdict matching external teacher wire labels. */
export type ContextVerdict = 'CONTEXT_OK' | 'DROP'

/** Pairs one deterministic artifact strip code with its regular expression and scope. */
export interface ProseArtifactRule {
	readonly code: ProseArtifactCode
	readonly pattern: RegExp
	readonly scope: 'head' | 'tail' | 'line' | 'inline' | 'truncate'
}

/** Pairs one deterministic defect code with its regular expression and scan scope. */
export interface ProseDefectRule {
	readonly code: ProseDefectCode
	readonly pattern: RegExp
	readonly scope: 'full' | 'head' | 'title' | 'interior'
}

/** Holds cleaned text and ordered deterministic strip codes emitted by `stripProseArtifacts`. */
export interface ArtifactStripResult {
	readonly text: string
	readonly strips: readonly ProseArtifactCode[]
}

/** Mirrors the external teacher JSONL score map for prose passages. */
export interface ProseRubricAxesWire {
	readonly clarity: number
	readonly self_contained: number
	readonly neutrality: number
	readonly factual_hygiene: number
	readonly structure: number
	readonly prompt_fit: number
}

/** Mirrors the external teacher JSONL grading response payload verbatim. */
export interface ProseRubricWire {
	readonly verdict: string
	readonly scores: ProseRubricAxesWire
	readonly repair_tags: readonly string[]
	readonly blockers?: readonly string[]
	readonly draft_prompt?: string
	readonly drop_reason?: string
}

/** Mirrors the external teacher JSONL context-eligibility response payload verbatim. */
export interface ContextRubricWire {
	readonly context_verdict: string
	readonly scores: {
		readonly coherent: number
		readonly complete: number
		readonly answerable: number
		readonly english_clean: number
	}
	readonly question?: string
	readonly absent_detail?: string
	readonly drop_reason?: string
}

/** Holds validated domain integer scores (0..3) projected from `ProseRubricWire`. */
export interface ProseRubricAxes {
	readonly clarity: number
	readonly self: number
	readonly neutrality: number
	readonly hygiene: number
	readonly structure: number
	readonly fit: number
}

/** Holds a validated domain prose rubric evaluation projected from `ProseRubricWire`. */
export interface ProseRubricScore {
	readonly verdict: ProseVerdict
	readonly axes: ProseRubricAxes
	readonly tags: readonly ProseRepairTag[]
	readonly blockers: readonly ProseBlockerCode[]
	readonly prompt: string
	readonly reason: string
}

/** Holds validated domain integer scores (0..3) projected from `ContextRubricWire`. */
export interface ContextRubricAxes {
	readonly coherent: number
	readonly complete: number
	readonly answerable: number
	readonly english: number
}

/** Holds a validated domain long-context evaluation projected from `ContextRubricWire`. */
export interface ContextRubricScore {
	readonly verdict: ContextVerdict
	readonly axes: ContextRubricAxes
	readonly question: string
	readonly absent: string
	readonly reason: string
}

/** Declares required threshold constraints for `computeProseVerdict`. */
export interface ProseVerdictProfile {
	readonly keep: {
		readonly floor: number
		readonly sum: number
		readonly clarity?: number
		readonly self?: number
		readonly neutrality?: number
		readonly hygiene?: number
		readonly structure?: number
		readonly fit?: number
	}
	readonly repair: {
		readonly floor: number
		readonly tags: number
		readonly sum?: number
		readonly self?: number
		readonly neutrality?: number
		readonly hygiene?: number
	}
	readonly blocked?: readonly ProseRepairTag[]
}

/** Declares required threshold constraints for `computeContextVerdict`. */
export interface ContextVerdictProfile {
	readonly floor: number
	readonly sum: number
}

/** Carries the deterministic verdict and refusal reasons from `computeProseVerdict`. */
export interface ProseVerdictResult {
	readonly verdict: ProseVerdict
	readonly reasons: readonly string[]
}

/** Carries the deterministic eligibility verdict and refusal reasons from `computeContextVerdict`. */
export interface ContextVerdictResult {
	readonly verdict: ContextVerdict
	readonly reasons: readonly string[]
}

/** Pairs one primary prose evaluation with its duplicate repeat evaluation. */
export interface DuplicateScorePair {
	readonly id: string
	readonly primary: ProseRubricScore
	readonly repeat: ProseRubricScore
	readonly first: ProseVerdict
	readonly second: ProseVerdict
}

/** Summarizes duplicate stability measurements with per-axis mean absolute deltas. */
export interface DuplicateStabilityResult {
	readonly pairs: number
	readonly agreed: number
	readonly severe: number
	readonly mismatched: number
	readonly deltas: Readonly<Record<keyof ProseRubricAxes, number>>
}

/** Carries one row-level edit or synthesis audit finding with no character span. */
export interface EditAuditFinding {
	readonly code: string
	readonly detail: string
}

/** Carries numeric diagnostics reported alongside `EditAuditResult`. */
export interface EditAuditMetrics {
	readonly exact: number
	readonly retention: number
	readonly jaccard: number
	readonly novel: number
	readonly drift: number
	readonly residual: number
	readonly ratio: number
	readonly headings: number
	readonly rewritten: number
	readonly sentences: number
	readonly breaks: number
}

/** Reports deterministic edit or synthesis audit status where `clean` equals zero findings. */
export interface EditAuditResult {
	readonly clean: boolean
	readonly findings: readonly EditAuditFinding[]
	readonly metrics: EditAuditMetrics
}

/** Configures numeric fidelity bounds shared across copy, heading, and mixed edit auditors. */
export interface EditAuditorOptions {
	readonly overlap?: number
	readonly exact?: number
	readonly sentences?: number
	readonly version?: string
	readonly eval?: ReadonlySet<string>
}

/** Configures bounds for `SynthesisAuditor`. */
export interface SynthesisAuditorOptions {
	readonly version?: string
	readonly floor?: number
	readonly ceiling?: number
	readonly residual?: number
	readonly eval?: ReadonlySet<string>
}

/** Supplies one source and candidate edit pair to an `EditAuditorInterface`. */
export interface EditAuditInput {
	readonly source: string
	readonly candidate: string
	readonly tags: readonly ProseRepairTag[]
	readonly prompt?: string
}

/** Carries the result of stripping a leading salutation before long-context packing. */
export interface HeadSalutationStripResult {
	readonly text: string
	readonly stripped: boolean
	readonly blocked: boolean
}

/** Mirrors the external JSONL wire shape of one structured heading placement. */
export interface StructuredHeadingWire {
	readonly before_sentence: number
	readonly title: string
}

/** Declares one domain structured heading insertion point validated before deterministic splicing. */
export interface StructuredHeadingPlacement {
	readonly sentence: number
	readonly title: string
}

/** Carries the deterministically spliced output or refusal findings from `spliceStructuredHeadings`. */
export interface StructuredHeadingSpliceResult {
	readonly clean: boolean
	readonly text: string
	readonly findings: readonly EditAuditFinding[]
}

/** Classifies a whitespace-identical repair output as admitted `KEEP_AS_IS` or `DROP`. */
export interface UnchangedRepairDisposition {
	readonly unchanged: boolean
	readonly verdict: 'KEEP_AS_IS' | 'DROP'
	readonly reason: string
	readonly findings: readonly EditAuditFinding[]
}

/** Supplies context passages and a synthesized answer to `SynthesisAuditorInterface`, with `absent` selecting absence mode and carrying its detail string. */
export interface SynthesisAuditInput {
	readonly sources: readonly string[]
	readonly candidate: string
	readonly absent?: string
}

/** Exposes `audit` evaluation over a single source and candidate edit pair. */
export interface EditAuditorInterface {
	readonly name: string
	readonly version: string
	/** Evaluates deterministic edit fidelity for one source and candidate pair. */
	audit(input: EditAuditInput): EditAuditResult
}

/** Exposes `audit` evaluation over synthesized answers grounded in source passages. */
export interface SynthesisAuditorInterface {
	readonly name: string
	readonly version: string
	/** Evaluates grounding and absence fidelity for one synthesized answer. */
	audit(input: SynthesisAuditInput): EditAuditResult
}

/** Supplies attribution metadata fields for `buildAttributionRecord`. */
export interface AttributionInput {
	readonly source: string
	readonly record: string
	readonly content: Digest
	readonly parent: Digest
	readonly licence: FoundryLicence
	readonly author: string
	readonly modification: string
	readonly revision: string
	readonly edit: ProseEditClass
	readonly strips: readonly ProseArtifactCode[]
	readonly scores: Readonly<Record<string, number>>
}

/** Carries a portable attribution record aligned with external licence manifests. */
export interface AttributionRecord {
	readonly source: string
	readonly record: string
	readonly content: Digest
	readonly parent: Digest
	readonly licence: string
	readonly evidence: string
	readonly author: string
	readonly modification: string
	readonly revision: string
	readonly edit: ProseEditClass
	readonly strips: readonly ProseArtifactCode[]
	readonly scores: Readonly<Record<string, number>>
}

/** Aliases `FoundryFinding` for callers inspecting deterministic prose defect spans. */
export type ProseDefectFinding = FoundryFinding
