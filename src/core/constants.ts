import type { FoundryFinding, FoundryHygieneRule, FoundryScope } from './types.js'

/** Lists supported Foundry curation tracks (`symbolic` vs `language`). */
export const FOUNDRY_TRACKS = Object.freeze(['symbolic', 'language'] as const)

/** Lists supported dataset admission scopes (`sovereign`, `adapter`, `evaluation`). */
export const FOUNDRY_SCOPES = Object.freeze(['sovereign', 'adapter', 'evaluation'] as const)

/** Lists physical lake storage zones matching the isolated SQLite catalogs. */
export const FOUNDRY_ZONES = Object.freeze(['sovereign', 'adapter', 'stress'] as const)

/** Lists supported provenance origins (`symbolic`, `human`, `model`). */
export const FOUNDRY_ORIGINS = Object.freeze(['symbolic', 'human', 'model'] as const)

/** Lists deterministic verifier classes that can back a record's correctness claim. */
export const FOUNDRY_VERIFIER_CLASSES = Object.freeze([
	'none',
	'compiler',
	'executor',
	'validator',
	'replay',
] as const)

/** Lists supported chunk signal extraction modes (`full` vs `fast`). */
export const FOUNDRY_SIGNAL_MODES = Object.freeze(['full', 'fast'] as const)

/** Holds the active Foundry text normalizer version. */
export const FOUNDRY_NORMALIZER_VERSION = '2.0.0'

/** Lists teacher model identifiers approved to generate `model`-origin records. */
export const FOUNDRY_APPROVED_TEACHERS: readonly string[] = Object.freeze([
	'google/gemma-4-26b-a4b-it',
	'google/gemma-4-31b-it',
	'Qwen/Qwen3-32B',
	'Qwen/Qwen3-Coder-30B-A3B-Instruct',
	'Qwen/Qwen2.5-Coder-32B-Instruct',
	'Qwen/Qwen3-14B',
	'teacher:ollama-gemma4:26b-a4b-it-q4_K_M',
])

/** Lists supported curation transform operations (`import`, `clean`, `rewrite`, `paraphrase`). */
export const FOUNDRY_OPERATIONS = Object.freeze([
	'import',
	'clean',
	'rewrite',
	'paraphrase',
] as const)

/** Lists single-word structural text formats shared with `@orkestrel/brief`. */
export const FOUNDRY_FORMATS = Object.freeze([
	'prose',
	'brief',
	'list',
	'table',
	'record',
	'dialogue',
] as const)

/** Lists supported ingested content modalities. */
export const LAKE_MODALITIES = Object.freeze([
	'text',
	'code',
	'tabular',
	'symbolic',
	'mixed',
] as const)

/** Lists supported structural document shapes in the catalog. */
export const LAKE_STRUCTURES = Object.freeze([
	'prose',
	'brief',
	'list',
	'table',
	'record',
	'dialogue',
	'source',
	'commit',
] as const)

/** Lists supported upstream file/format identifiers ingested into the lake. */
export const FOUNDRY_SOURCE_FORMATS = Object.freeze([
	'html',
	'csv',
	'tsv',
	'markdown',
	'text',
	'pdf',
	'msg',
	'eml',
	'parquet',
	'code',
	'ndjson',
] as const)

/** Lists structural density labels assigned during lake extraction and cleaning. */
export const FOUNDRY_DENSITY_CLASSES = Object.freeze([
	'dense-table',
	'rule-threshold',
	'worked-math',
	'prose-clean',
] as const)

/** Lists deterministic token length buckets (`xs` <= 512 through `xl` > 32768). */
export const FOUNDRY_TOKEN_BUCKETS = Object.freeze(['xs', 's', 'm', 'l', 'xl'] as const)

/** Lists quality admission tiers ordered highest-to-lowest precedence. */
export const FOUNDRY_TIERS = Object.freeze(['verified', 'audited', 'synthetic'] as const)

/** Lists deterministic hygiene defect dimensions scanned during ingest and admission. */
export const FOUNDRY_HYGIENE = Object.freeze([
	'empty',
	'mojibake',
	'control',
	'markup',
	'boilerplate',
	'repetition',
	'truncation',
	'spacing',
	'foreign',
	'marker',
	'leak',
	'table',
] as const)

/** Lists supported deterministic hygiene rule profiles (`default`, `code`, or `tabular`). */
export const FOUNDRY_HYGIENE_PROFILES = Object.freeze(['default', 'code', 'tabular'] as const)

/** Lists append-only tombstone revocation reasons. */
export const FOUNDRY_REVOCATIONS = Object.freeze([
	'takedown',
	'licence',
	'burned',
	'defect',
] as const)

/** Lists structured admission cause codes. */
export const FOUNDRY_CAUSES = Object.freeze([
	'licence',
	'lineage',
	'tombstone',
	'origin',
	'unread',
	'bar',
] as const)

/** Lists structured `FoundryError` codes. */
export const FOUNDRY_ERROR_CODES = Object.freeze([
	'ARGUMENT',
	'DIGEST',
	'LINEAGE',
	'QUOTA',
	'LEAK',
	'LOOK',
	'CATALOG',
	'SEAL',
	'ARCHIVE',
	'PUBLISH',
] as const)

/** Assigns distinct SQLite `PRAGMA application_id` signatures per trust zone. */
export const FOUNDRY_APPLICATION_IDS = Object.freeze({
	sovereign: 1_330_336_561,
	adapter: 1_330_336_562,
	stress: 1_330_336_563,
	seal: 1_330_336_564,
})

/** Holds the maximum sealed looks permitted per Foundry evaluation suite. */
export const FOUNDRY_LOOK_LIMIT = 2

/** Holds the short hexadecimal width used when rendering stable Foundry record identifiers. */
export const FOUNDRY_ID_WIDTH = 16

/** Holds the uncompressed shard size target (`256 MiB`) for immutable `v1` `.jsonl.zst` releases. */
export const FOUNDRY_SHARD_RAW_BYTES = 256 * 1024 * 1024

/** Holds the maximum character length per split chunk (`58,000` characters). */
export const FOUNDRY_CHUNK_CHAR_LIMIT = 58_000

/** Lists permissive SPDX identifiers (plus SPDX Annex D `LicenseRef-US-Gov-PD`) eligible for `sovereign` scratch training. */
export const FOUNDRY_SOVEREIGN_LICENCES: readonly string[] = Object.freeze([
	'Apache-2.0',
	'BSD-2-Clause',
	'BSD-3-Clause',
	'CC-BY-4.0',
	'CC0-1.0',
	'CDLA-Permissive-1.0',
	'CDLA-Permissive-2.0',
	'ISC',
	'LicenseRef-US-Gov-PD',
	'MIT',
	'Unlicense',
])

/** Lists copyleft SPDX identifiers restricted to local `adapter` scope (excluded from `sovereign`). */
export const FOUNDRY_ADAPTER_LICENCES: readonly string[] = Object.freeze([
	'CC-BY-SA-4.0',
	'GPL-3.0-only',
	'LGPL-3.0-only',
	'MPL-2.0',
])

/** Lists SPDX licences restricted to local evaluation and stress scope. */
export const FOUNDRY_EVALUATION_LICENCES: readonly string[] = Object.freeze([
	'CC-BY-NC-4.0',
	'CC-BY-NC-SA-4.0',
	'CC-BY-ND-4.0',
])

/** Matches required statutory citation (`17 U.S.C. § 105`) for `LicenseRef-US-Gov-PD` works. */
export const FOUNDRY_US_GOV_STATUTE_PATTERN =
	/(?<=^|[\t\n\r !-/:-@[\\\]^_`{-~\u00a0\u00ab\u00bb\u2000-\u200a\u2010-\u2027\u202f-\u205f\u3000-\u3003\u3008-\u3011\u3014-\u301f\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65])17[ \t\n\r\u00a0]{1,64}[Uu]\.[Ss]\.[Cc]\.(?:[ \t\n\r\u00a0]{0,64}(?:§|[Ss]\.)[ \t\n\r\u00a0]{0,64}|[ \t\n\r\u00a0]{0,64})105(?!\d)/u

/** Maps each known Foundry licence scope to its precedence rank (`evaluation < adapter < sovereign`). */
export const FOUNDRY_SCOPE_RANKS: Readonly<Record<FoundryScope, number>> = Object.freeze({
	evaluation: 0,
	adapter: 1,
	sovereign: 2,
})

/** Matches lowercase 64-character hexadecimal SHA-256 Foundry digests. */
export const FOUNDRY_DIGEST_PATTERN = /^[0-9a-f]{64}$/

/** Matches `YYYY-MM-DD` ISO calendar dates recorded in Foundry metadata. */
export const FOUNDRY_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

/** Identifies branded `FoundryError` instances across module boundaries. */
export const FOUNDRY_ERROR_BRAND: unique symbol = Symbol.for('@orkestrel/foundry.FoundryError')

/** Holds the zero-filled 64-hex SHA-256 placeholder digest used when no policy digest is precomputed. */
export const FOUNDRY_ZERO_DIGEST = '0'.repeat(64)

/** Holds the active version string reported by `HygieneScorer`. */
export const FOUNDRY_HYGIENE_VERSION = '1.4.0'

/** Holds the versioned tabular hygiene profile identifier permitting multi-space alignment while enforcing CRLF, repetition, table, and marker rules. */
export const FOUNDRY_HYGIENE_TABULAR_VERSION = '1.4.0-tabular'

/** Holds the SHA-256 digest of `{"name":"hygiene","version":"1.4.0"}`. */
export const FOUNDRY_HYGIENE_CONFIG =
	'f000327128523690059f2ba6a7c07d2680a92d16d77aa7382e5e3c93b59dfb96'

/** Holds the active context-safe PII scrubber version. */
export const FOUNDRY_PII_VERSION = '1.2.1'

/** Lists the four orthogonal diagnostic buckets crossing text hygiene with structural `interpret` coverage. */
export const FOUNDRY_DIAGNOSTIC_BUCKETS = Object.freeze([
	'clean_high',
	'clean_low',
	'dirty_high',
	'dirty_low',
] as const)

/** Holds the default version string reported by `TokenScorer`. */
export const FOUNDRY_TOKEN_VERSION = '1.0.0'

/** Holds the SHA-256 digest of `{"name":"token","version":"1.0.0"}`. */
export const FOUNDRY_TOKEN_CONFIG =
	'2c162ad05a33e316411d141a9e337168b0ea668bafd9c0d519c8088e358c5990'

/** Matches email addresses during context-safe PII scrubbing. */
export const FOUNDRY_EMAIL_PII_PATTERN = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/gu

/** Matches United States SSN triplets during context-safe PII scrubbing. */
export const FOUNDRY_SSN_PII_PATTERN = /\b\d{3}-\d{2}-\d{4}\b/gu

/** Matches North American and international contact-labeled phone numbers inside both prose and tabular text. */
export const FOUNDRY_LABELED_PHONE_PII_PATTERN =
	/\b(?:tel|telephone|phone|fax|mobile|cell|call)\s*[:#-]?\s*(?:(?:\+|00)[1-9]\d{0,2}(?:[-.\s]?(?:\(\d{1,5}\)|\d{1,8})){1,6}|(?:\+?1[-.\s]?)?(?:\(\d{3}\)|\d{3})[-.\s]?\d{3}[-.\s]?\d{4})\b/giu

/** Matches standalone North American and international `+`-prefixed prose phone numbers outside tables. */
export const FOUNDRY_PROSE_PHONE_PII_PATTERN =
	/(?<!\d\.)(?<![\d\w-])(?:\+[1-9]\d{0,2}(?:[-.\s](?:\(\d{1,5}\)|\d{1,8})){2,6}|\+[1-9]\d{0,2}[-.\s]\d{6,12}|\+[1-9]\d{7,14}|\+?1[-.\s]?(?:\(\d{3}\)[-.\s]?|[2-9]\d{2}[-.\s]?)\d{3}[-.\s]?\d{4}|\(\d{3}\)[-.\s]?\d{3}[-.\s]\d{4}|[2-9]\d{2}[-.\s]\d{3}[-.\s]\d{4})(?![\d\w%-])(?!(?:\.\d))/gu

/** Matches dotted IPv4 addresses outside tables and semantic version tokens. */
export const FOUNDRY_PROSE_IP_PII_PATTERN =
	/\b(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}\b/gu

/** Matches common developer API tokens and private-key headers during PII scrubbing. */
export const FOUNDRY_SECRET_PII_PATTERN =
	/\b(?:sk-[A-Za-z0-9_-]{20,}|sk_(?:live|test)_[A-Za-z0-9]{16,}|gh[oprsu]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|npm_[A-Za-z0-9]{30,}|hf_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,})\b|-----BEGIN (?:RSA |DSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY-----(?:[\s\S]*?-----END (?:RSA |DSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY-----|(?:\r?\n[A-Za-z0-9-]+:[^\r\n]*)*(?:\r?\n\r?\n[A-Za-z0-9+/=]{8,}(?=\r?\n|$)(?:\r?\n(?!\r?\n)[^\r\n]+)*|[^\r\n]*(?:\r?\n(?!\r?\n)[^\r\n]+)*))|-----BEGIN PGP PRIVATE KEY BLOCK-----(?:[\s\S]*?-----END PGP PRIVATE KEY BLOCK-----|(?:\r?\n[A-Za-z0-9-]+:[^\r\n]*)*(?:\r?\n\r?\n[A-Za-z0-9+/=]{8,}(?=\r?\n|$)(?:\r?\n(?!\r?\n)[^\r\n]+)*|[^\r\n]*(?:\r?\n(?!\r?\n)[^\r\n]+)*))|(?<![^\r\n])[A-Za-z0-9+/=]{8,}(?:\r?\n[A-Za-z0-9+/=]+)*\r?\n-----END (?:(?:RSA |DSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY|PGP PRIVATE KEY BLOCK)-----|-----END (?:(?:RSA |DSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY|PGP PRIVATE KEY BLOCK)-----/gu

/** Matches leading version labels preceding semantic version numbers. */
export const FOUNDRY_VERSION_PREFIX_PATTERN =
	/(?:^|[\s([{"',:-])(?:v\.?|ver\.?|version|release|rev\.?|build)\s*$/iu

/** Matches horizontal same-line repeated word runs inside code-formatted hygiene scans without flagging indented block closers. */
export const FOUNDRY_CODE_REPETITION_PATTERN = /\b([A-Za-z0-9]{2,})(?:[ \t]+\1){3,}\b/gu

/** Matches CRLF/lone-CR line endings and excessive blank lines inside code-formatted hygiene scans. */
export const FOUNDRY_CODE_SPACING_PATTERN = /\r\n|\r|\n{3,}/gu

/** Matches CRLF/lone-CR, excessive blank lines, and multi-NBSP runs inside tabular hygiene scans while permitting space alignment. */
export const FOUNDRY_TABULAR_SPACING_PATTERN = /\r\n|\r|\n{3,}|\u00a0{2,}/gu

/** Lists regular-expression hygiene rules evaluated by `scanHygiene`. */
export const FOUNDRY_HYGIENE_RULES: readonly FoundryHygieneRule[] = Object.freeze([
	Object.freeze({ code: 'mojibake', pattern: /\uFFFD|Ã[\u0080-\u00BF]/gu }),
	Object.freeze({
		code: 'mojibake',
		pattern:
			/\u00e2\u20ac[\u0093\u0094\u0098\u0099\u009c\u009d\u00a2\u00a6\u0153\u02dc\u2013\u2014\u201c\u201d\u2022\u2122]|\u00e2\u0080[\u0093\u0094\u0098\u0099\u009c\u009d\u00a2\u00a6]|\u00c2[\u00a0\u00a2-\u00bf]|\u00ef\u00bb\u00bf/gu,
	}),
	Object.freeze({
		code: 'mojibake',
		pattern: /(?<![\d.,])(?<!\\u)(?<!0[xX])(?<![uU]\+)(?<!16#)(?<!#[xX])201[cd]/giu,
	}),
	Object.freeze({ code: 'mojibake', pattern: /(?<![\w.])20ac\s?(?=\d)/giu }),
	Object.freeze({
		code: 'mojibake',
		pattern: /(?<![a-z])a0(?=(?:million|billion|thousand|percent)\b)/giu,
	}),
	Object.freeze({
		code: 'markup',
		pattern:
			/<!--[\s\S]*?-->|<\/[a-z][a-z0-9]*[ \t]*>|<[a-z][a-z0-9]*(?:[ \t]+[a-z_:@][a-z0-9_.:-]*(?:[ \t]*=[ \t]*(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s"'=<>`|\r\n]+))?)*[ \t]*\/?>/giu,
	}),
	Object.freeze({
		code: 'markup',
		pattern:
			/&(?:nbsp|amp|lt|gt|quot|apos|mdash|ndash|rsquo|lsquo|rdquo|ldquo|hellip|#\d{2,5}|#x[0-9a-f]{2,4});/giu,
	}),
	Object.freeze({
		code: 'boilerplate',
		pattern:
			/\b(?:all rights reserved|confidential(?:ity)? notice|do not distribute|not (?:be )?(?:distributed|used) commercially|personal use only|page \d+ of \d+|generated automatically)\b/giu,
	}),
	Object.freeze({ code: 'repetition', pattern: /\b([A-Za-z0-9]{2,})(?:\s+\1){3,}\b/gu }),
	Object.freeze({ code: 'truncation', pattern: /(?:\.\.\.|\[\.\.\.\]|\u2026)\s*$/gu }),
	Object.freeze({ code: 'spacing', pattern: /[ \t]{3,}|\r\n|\r|\n{3,}|\u00a0{2,}/gu }),
	Object.freeze({
		code: 'foreign',
		pattern: /[\u0400-\u04FF\u0600-\u06FF\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF]+/gu,
	}),
	Object.freeze({
		code: 'marker',
		pattern:
			/<\|(?:bos|eos|eot|eot_id|im_start|im_end|pad|endoftext|end_of_text|begin_of_text|start_header_id|end_header_id|assistant|user|system|fim_prefix|fim_middle|fim_suffix|tool_call|tool_response)\|>|<\/?think>|\[\/?INST\]|<<\/?SYS>>/gu,
	}),
	Object.freeze({ code: 'leak', pattern: /\b(?:sealed-l\d+(?:-l\d+)?|looks\.json)\b/giu }),
])

/** Holds an immutable empty finding list reused by clean hygiene scans. */
export const FOUNDRY_EMPTY_FINDINGS: readonly FoundryFinding[] = Object.freeze([])

/** Matches Markdown table delimiter lines containing only pipes, whitespace, colons, and hyphens. */
export const FOUNDRY_DELIM_LINE_PATTERN = /^[|\s:-]+$/u

/** Matches single-line Markdown table header separator rows without adjacent ambiguous whitespace. */
export const FOUNDRY_MD_HEADER_DELIM_PATTERN =
	/^[^\S\r\n]*(?:\|[^\S\r\n]*)?:?-+:?(?:[^\S\r\n]*\|[^\S\r\n]*:?-+:?)+[^\S\r\n]*(?:\|[^\S\r\n]*)?$/u

/** Matches any Unicode letter or numeric character inside normalized table header cells. */
export const FOUNDRY_LETTER_OR_NUM_PATTERN = /[\p{L}\p{N}]/u

/** Matches any non-whitespace character without allocating a trimmed copy. */
export const FOUNDRY_NON_WHITESPACE_PATTERN = /\S/u
