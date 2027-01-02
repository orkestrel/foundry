import type {
	FoundryFinding,
	FoundryHygieneRule,
	FoundryScope,
	ProseArtifactCode,
	ProseArtifactRule,
	ProseBlockerCode,
	ProseDefectCode,
	ProseDefectRule,
	ProseEditClass,
	ProseRepairTag,
} from './types.js'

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

/** Holds the version string bound to `PROSE_MODIFICATION_DETERMINISTIC_STRIP`. */
export const PROSE_ARTIFACT_VERSION = '2.1.0'

/** Holds the modification tag bound strictly to `PROSE_ARTIFACT_VERSION`. */
export const PROSE_MODIFICATION_DETERMINISTIC_STRIP = 'deterministic-strip:v2.1'

/** Labels a clean whitespace-identical repair output admitted as `KEEP_AS_IS`. */
export const PROSE_UNCHANGED_REPAIR_ADMITTED = 'unchanged-repair-admitted'

/** Lists all six canonical teacher repair tags (`rewrite_dangling_opener` mirrors external wire format). */
export const PROSE_REPAIR_TAGS: readonly ProseRepairTag[] = Object.freeze([
	'trim_dateline',
	'trim_quote_attribution',
	'trim_residual_cite_or_header',
	'rewrite_dangling_opener',
	'rewrite_person_to_impersonal',
	'insert_headings',
])

/** Lists the four trim and rewrite tags disallowed in pure verbatim checks. */
export const PROSE_REWRITE_TRIM_TAGS: readonly ProseRepairTag[] = Object.freeze([
	'trim_dateline',
	'trim_quote_attribution',
	'rewrite_dangling_opener',
	'rewrite_person_to_impersonal',
])

/** Lists the three deletion-only trim tags eligible under fallback policy. */
export const PROSE_TRIM_TAGS: readonly ProseRepairTag[] = Object.freeze([
	'trim_dateline',
	'trim_quote_attribution',
	'trim_residual_cite_or_header',
])

/** Lists the two sentence-rewrite tags. */
export const PROSE_REWRITE_TAGS: readonly ProseRepairTag[] = Object.freeze([
	'rewrite_dangling_opener',
	'rewrite_person_to_impersonal',
])

/** Lists the six canonical teacher blocker codes from the external grading wire format. */
export const PROSE_BLOCKER_CODES: readonly ProseBlockerCode[] = Object.freeze([
	'truncated',
	'markup_or_math',
	'unresolved_xref',
	'non_expository',
	'corrupt_or_non_english',
	'needs_rewrite',
])

/** Lists all ten deterministic prose artifact strip codes. */
export const PROSE_ARTIFACT_CODES: readonly ProseArtifactCode[] = Object.freeze([
	'cc_footer',
	'editorial_note',
	'embed_marker',
	'lead_header',
	'numbered_subhead',
	'lead_label',
	'inline_cite',
	'back_matter',
	'boilerplate_line',
	'escaped_quote',
])

/** Lists all seven provenance edit classes representable across auditors. */
export const PROSE_EDIT_CLASSES: readonly ProseEditClass[] = Object.freeze([
	'verbatim',
	'strip',
	'trim',
	'rewrite',
	'heading',
	'mixed',
	'synthesized',
])

/** Lists the six deterministic defect codes scanned independently of teacher blocker codes. */
export const PROSE_DEFECT_CODES: readonly ProseDefectCode[] = Object.freeze([
	'ocr_ligature',
	'xref_absent',
	'wetlab_stats',
	'interior_subhead',
	'embed_visual_ref',
	'notice_or_frontmatter',
])

/** Lists deterministic artifact strip rules (`S1`–`S7` plus back-matter and boilerplate). */
export const PROSE_ARTIFACT_RULES: readonly ProseArtifactRule[] = Object.freeze([
	Object.freeze({
		code: 'cc_footer',
		pattern:
			/^(?:Originally published under Creative Commons\b.*|This (?:article|story) (?:was )?(?:originally )?(?:published|appeared) (?:in|on|under|by)\b.*|Republished (?:from|under)\b.*|Read the (?:full|original) (?:article|story|version)\b.*|Licensed under CC\b.*)$/iu,
		scope: 'tail',
	}),
	Object.freeze({
		code: 'editorial_note',
		pattern:
			/^(?:Editors['’]?\s*Note:?.*|This is a corrected repeat\..*|Correction:.*|Minor fix to.*|Update\s*\([^)]*\):.*)$/iu,
		scope: 'line',
	}),
	Object.freeze({
		code: 'embed_marker',
		pattern: /^EMBED (?:START|END)\b.*$/iu,
		scope: 'line',
	}),
	Object.freeze({
		code: 'lead_header',
		pattern:
			/^(?:Published(?:\s+on)?|Updated(?:\s+on)?|Posted(?:\s+on)?|Written\s+by|By)\s+|^#\s+\S.{0,160}$| - (?:360|The Conversation)$/iu,
		scope: 'head',
	}),
	Object.freeze({
		code: 'boilerplate_line',
		pattern:
			/^(?:This article is republished from|Read the original article|Sign up for our|Follow us on|Share this article|Click here|All rights reserved|Copyright\s|Photo:|Image:|Credit:|Source:|Creative Commons|Licensed under|Tags:|Categories:)/iu,
		scope: 'line',
	}),
	Object.freeze({
		code: 'back_matter',
		pattern:
			/^(?:#{1,6}\s*)?(?:References|Bibliography|Works Cited|Literature Cited|Acknowledgments?|Acknowledgements?|Funding|Author Contributions?|Conflict of Interest|Data Availability|Publisher['’]s Note)\b/iu,
		scope: 'truncate',
	}),
	Object.freeze({
		code: 'numbered_subhead',
		pattern: /^[*#_\s]*\d+(?:\.\d+){0,2}\.?\s+\S.{0,120}$/u,
		scope: 'head',
	}),
	Object.freeze({
		code: 'lead_label',
		pattern: /^(?:ABSTRACT|Abstract|Key Points|Simple Summary)[:\s]+/u,
		scope: 'head',
	}),
	Object.freeze({
		code: 'lead_label',
		pattern:
			/(?:^|(?<=[.!?]["”’')\]]?[ \t])|(?<=\n))[ \t]*(?:Introduction|Background|Objectives?|Methods?|Materials and Methods|Results|Discussion|Conclusions?):[ \t]+/gu,
		scope: 'inline',
	}),
	Object.freeze({
		code: 'inline_cite',
		pattern:
			/(?:[ \t]+|(?<=[A-Za-z][.)]))\\\[\s*[1-9]\d{0,3}(?:\s*[,–-]\s*[1-9]\d{0,3})*\s*\\\](?![A-Za-z0-9_[/=+\-*^]|[ \t]*[=+\-*/^])|\s*(?:\[?\[@[A-Za-z0-9_.:-]+\]\]?(?:\s*,\s*\[?\[@[A-Za-z0-9_.:-]+\]\]?)*|\[\s*\d{1,4}(?:\s*[,–-]\s*\d{1,4})*\s*\]|\(\s*[A-Z][A-Za-z\s.&]+,\s*\d{4}[a-z]?(?:\s*;\s*[A-Z][A-Za-z\s.&]+,\s*\d{4}[a-z]?)*\s*\)|\{ref-type="[^"]+"\}|\(#(?:tbl|fig|sec|Sec|Tab|Fig)[A-Za-z0-9_-]*\))/gu,
		scope: 'inline',
	}),
])

/** Lists deterministic defect rules (`X1`–`X6`) evaluated by `scanProseDefects`. */
export const PROSE_DEFECT_RULES: readonly ProseDefectRule[] = Object.freeze([
	Object.freeze({
		code: 'ocr_ligature',
		pattern: /(?:\*{1,2}|_)(?:ff|fi|fl|ffi|ffl)(?:\*{1,2}|_)/gu,
		scope: 'full',
	}),
	Object.freeze({
		code: 'xref_absent',
		pattern:
			/\b(?:Fig(?:ure)?s?\.?\s*\d|Table\s*S?\d|Appendix\s+[A-Z0-9]|Section\s+\d+(?:\.\d+)?|Supplementary\s+(?:Table|Fig|Material|File|Data|Information)|as shown in|described (?:elsewhere|above|below)|see\s+(?:Fig|Table|Section|above|below))/giu,
		scope: 'full',
	}),
	Object.freeze({
		code: 'wetlab_stats',
		pattern:
			/\b(?:Sigma[- ]Aldrich|Thermo\s*Fisher|Qiagen|Invitrogen|Bio-Rad|purchased from|ANOVA|q?RT-?PCR|ELISA|Western blot|centrifuged at|\d+\s*rpm|\bmM\b|μ[LMg]|mg\/mL)\b|p\s*[<>=]\s*0\.\d+/giu,
		scope: 'full',
	}),
	Object.freeze({
		code: 'interior_subhead',
		pattern: /(?:^|\n)\s*[*#]*\s*\d+\.\d+(?:\.\d+)?\.?\s+[A-Z][^\n]{0,120}/gu,
		scope: 'interior',
	}),
	Object.freeze({
		code: 'embed_visual_ref',
		pattern: /\b(?:this|the)\s+(?:chart|map|graph|graphic|interactive)\b/giu,
		scope: 'full',
	}),
	Object.freeze({
		code: 'notice_or_frontmatter',
		pattern:
			/^(?:#\s*)?(?:Correction|Erratum|Corrigendum|Retraction|Author Correction|Publisher Correction|Expression of Concern|Complete genome sequence of|Draft genome sequence of)\b|\b(?:Edited by|ISBN\s*[\d-]+|Table of Contents|Preface|Reprinted from|This is a correction to|In the published article,\s+there was an error|Dear Editor|The Research Topic aims to gather)\b|\bDear\s+[^\n]{1,60}\s+Readers,/gimu,
		scope: 'head',
	}),
])

/** Matches decorative style adverbs penalized by edit auditors. */
export const PROSE_STYLE_WORDS_PATTERN =
	/\b(?:gently|softly|smoothly|calmly|quietly|evenly|steadily|lightly|cleanly|crisp|blistering|sluggish|fluffy|unhurried|spotless|lingering|delicate|fragile|silently|neatly)\b/giu

/** Matches synthetic cliché terms penalized by edit auditors. */
export const PROSE_SLOP_PATTERN =
	/\b(?:adhering|refrain|comprehensive|key elements|strict compliance|delve|tapestry|crucial|landscape|underscores|pivotal|nuanced|multifaceted)\b/giu

/** Lists generic headings barred from heading-insertion outputs. */
export const PROSE_BANNED_HEADINGS: ReadonlySet<string> = new Set([
	'introduction',
	'methods',
	'results',
	'discussion',
	'references',
	'contract',
	'types',
	'purpose',
])

/** Matches prompt-echo markers leaked into model repair outputs. */
export const PROSE_ECHO_PATTERN = /\*\*Original text:\*\*|Allowed edit tags:/iu

/** Matches meta-references and harness metadata nouns disallowed in standalone `draft_prompt` values. */
export const PROSE_DRAFT_META_PATTERN =
	/\bthe\s+(?:passage|article|text)\b|\b(?:(?:band|source)\s+(?:and\s+(?:band|source)\s+)?(?:identifiers?|labels?|tags?|headers?|metadata)|metadata\s+lines?)\b/iu

/** Matches edit-instruction imperative openers disallowed in standalone `draft_prompt` values. */
export const PROSE_DRAFT_EDIT_OPENER_PATTERN =
	/^(?:rewrite|remove|delete|fix|revise|replace|strip|clean\s+up|add|insert|edit|rephrase)\b/iu

/** Matches reasoning tags that must never survive in curated outputs. */
export const PROSE_THINK_PATTERN = /<\s*\/?\s*think\b/iu

/** Matches level-3 or deeper markdown headings. */
export const PROSE_H3_PLUS_PATTERN = /(?:^|\n)\s*#{3,}\s+\S/u

/** Matches level-2 markdown heading lines. */
export const PROSE_H2_LINE_PATTERN = /^\s*##\s+(.+)$/u

/** Matches backticks or fenced code delimiters. */
export const PROSE_BACKTICK_PATTERN = /`/u

/** Matches HTTP route signatures leaked into prose. */
export const PROSE_HTTP_ROUTE_PATTERN = /\b(?:GET|POST|PUT|DELETE|PATCH)\s+\/[A-Za-z0-9_./:-]+/u

/** Matches conversational assistant opener framing. */
export const PROSE_ASSISTANT_OPENER_PATTERN =
	/^\s*(?:sure,|certainly,|here is\b|here are\b|below is\b|i'd be happy\b|of course,|as requested\b|let me\b)/iu

/** Matches explicit absence phrasing required for partial-absence syntheses. */
export const PROSE_ABSENCE_PATTERN =
	/\b(?:not\s+(?:stated|mentioned|specified|provided|reported|included|available|covered)|does\s+not\s+(?:mention|state|specify|provide|report|include)|no\s+(?:mention|information|detail|data|record)|cannot\s+be\s+determined|absent\s+from|omits?)\b/iu

/** Lists high-frequency English function words for language checks. */
export const PROSE_ENGLISH_STOP_PATTERN =
	/\b(?:the|a|an|and|or|but|if|of|in|to|for|with|on|at|from|by|about|as|into|through|during|before|after|between|under|over|while|is|am|are|was|were|be|been|being|have|has|had|do|does|did|will|would|should|could|can|may|might|that|this|these|those|it|its|they|them|their|we|our|you|your|which|who|not|no|so|than|too|very|also|more|most|some|such)\b/giu

/** Lists Indonesian and Malay function words rejecting mislabeled non-English rows. */
export const PROSE_INDONESIAN_STOP_PATTERN =
	/\b(?:laporan|khusus|yang|dengan|tidak|untuk|dari|pada|dalam|adalah|oleh)\b/giu

/** Lists high-frequency English stopwords excluded from novel content word tallies. */
export const PROSE_STOPWORDS: ReadonlySet<string> = new Set([
	'the',
	'and',
	'for',
	'that',
	'with',
	'this',
	'from',
	'have',
	'has',
	'were',
	'was',
	'are',
	'been',
	'will',
	'would',
	'could',
	'should',
	'into',
	'about',
	'after',
	'before',
	'over',
	'under',
	'also',
	'more',
	'most',
	'some',
	'such',
	'than',
	'then',
	'when',
	'where',
	'which',
	'while',
	'they',
	'them',
	'their',
	'there',
	'these',
	'those',
	'only',
	'both',
	'each',
	'very',
	'just',
	'like',
	'because',
	'between',
	'through',
	'during',
	'without',
	'within',
	'against',
	'among',
	'many',
	'much',
	'other',
])

/** Matches non-sentence-initial capitalized tokens checked for source grounding. */
export const PROSE_CAP_NON_INITIAL_PATTERN =
	/(?<![.!?]["”’']?\s+)(?<!^)(?<!\n)\b([A-Z][a-zA-Z0-9-]{2,})\b/gu

/** Matches a leading correspondence salutation block strippable before long-context packing. */
export const PROSE_HEAD_SALUTATION_STRIP_PATTERN =
	/^\s*Dear\s+(?:Editor|[^\n]{1,60}Readers)\s*[,:]?\s*\n+/iu

/** Detects residual correspondence salutations at the start of a long-context document. */
export const PROSE_HEAD_SALUTATION_DETECT_PATTERN = /^\s*Dear\s+(?:Editor|[^\n]{1,60}Readers)\b/iu

/** Matches space, NBSP, or thin-space grouped thousands digits without merging adjacent years. */
export const PROSE_SPACE_THOUSANDS_PATTERN =
	/(?<![\d.,])(\d{1,3})([\u00A0\u2009\u202F ](\d{3})(?:[\u00A0\u2009\u202F ]\d{3})*)(?!\d)/gu

/** Matches standalone numeric tokens with optional currency signs, commas, decimals, and exponents. */
export const PROSE_NUMBER_TOKEN_PATTERN =
	/(?<![A-Za-z0-9_.])(?:[-−][$€£¥]?|[$€£¥][-−]?)?\d+(?:,\d{3})*(?:\.\d+)?(?:[eE][+-]?\d+)?(?![A-Za-z0-9_])/gu

/** Matches canonical unsigned or signed decimal number text after symbol stripping. */
export const PROSE_NUMERIC_PATTERN = /^-?\d+(?:\.\d+)?$/u

/** Lists currency symbols removed while normalizing extracted numeric tokens. */
export const PROSE_CURRENCY_SYMBOLS: readonly string[] = Object.freeze(['$', '€', '£', '¥'])

/** Matches ASCII alphabetic word runs during prose grounding scans. */
export const ALPHA_WORD_PATTERN = /[A-Za-z]+/gu

/** Matches lowercase ASCII alphanumeric word runs during loop detection. */
export const NORM_WORD_PATTERN = /[a-z0-9]+/gu

/** Matches backslash-escaped apostrophes stripped by artifact normalization. */
export const ESCAPED_APOSTROPHE_PATTERN = /\\'/gu

/** Splits tokens on whitespace and Unicode dash separators during boundary matching. */
export const TOKEN_BOUNDARY_SPLIT_PATTERN = /[\s\u2010-\u2015\u2212-]+/u

/** Extracts contiguous letter or digit runs from split boundary tokens. */
export const TOKEN_SCRIPT_RUN_PATTERN = /[A-Za-z]+|\d+/gu

/** Matches regular-expression metacharacters requiring literal escaping. */
export const REGEX_ESCAPE_PATTERN = /[.*+?^${}()|[\]\\]/gu

/** Matches terminal sentence punctuation with optional closing quotes or brackets. */
export const TERMINAL_PUNCT_PATTERN = /[.!?]["”’')\]]*$/u

/** Matches common abbreviation endings that do not terminate prose sentences. */
export const ABBREV_END_PATTERN =
	/\b(?:Mr|Mrs|Ms|Dr|Prof|St|vs|etc|e\.g|i\.e|al|Fig|Eq|No|Sec|Vol)\.$/u

/** Matches numbered section prefixes such as `2.3.` that do not end sentences. */
export const SECTION_NUM_PREFIX_PATTERN = /^\*?(\d+(?:\.\d+)*)\.$/u

/** Holds an immutable empty string set shared by option resolvers. */
export const EMPTY_STRING_SET: ReadonlySet<string> = new Set()

/** Maps canonical teacher repair tag names for `O(1)` parser lookup. */
export const REPAIR_TAG_MAP: ReadonlyMap<string, ProseRepairTag> = new Map(
	PROSE_REPAIR_TAGS.map((tag) => [tag, tag]),
)

/** Maps canonical teacher blocker code names for `O(1)` parser lookup. */
export const BLOCKER_CODE_MAP: ReadonlyMap<string, ProseBlockerCode> = new Map(
	PROSE_BLOCKER_CODES.map((code) => [code, code]),
)

/** Holds default fidelity bounds for copy, heading, and mixed edit auditors. */
export const PROSE_DEFAULT_AUDITOR_BOUNDS = Object.freeze({
	overlap: 0.9,
	exact: 0.7,
	sentences: 10,
	version: '2.1.0',
})

/** Holds default bounds for `SynthesisAuditor`. */
export const PROSE_DEFAULT_SYNTHESIS_BOUNDS = Object.freeze({
	floor: 120,
	ceiling: 450,
	residual: 1,
	version: '2.1.0',
})
