import type { NumberUnreadable } from '@orkestrel/interpret'

/** Holds the default maximum character length accepted before `InterpretScorer` fails closed. */
export const FOUNDRY_INTERPRET_LENGTH = 32_768

/** Holds the default minimum declaration-to-eligible-number coverage required for `interpret.high`. */
export const FOUNDRY_INTERPRET_COVERAGE = 0.5

/** Lists intentional `NumberUnreadable` codes treated as expected non-errors by `InterpretScorer`. */
export const FOUNDRY_INTERPRET_EXPECTED_UNREADABLE: readonly NumberUnreadable[] = Object.freeze([
	'undeclared',
	'grouping',
	'range',
])

/** Holds the default version string reported by `InterpretScorer`. */
export const FOUNDRY_INTERPRET_VERSION = '1.0.0'

/** Holds the SHA-256 digest of `{ coverage: 0.5, length: 32768, name: "interpret", version: "1.0.0" }`. */
export const FOUNDRY_INTERPRET_CONFIG =
	'aab9273ef216a7790d7c6e11330e9f48c58b7a959bd23d8afb5fbb0e60a43ce7'

/** Holds the current SQLite catalog schema version. */
export const DEFAULT_CATALOG_SCHEMA_VERSION = 1

/** Holds the 1 MiB byte size (`8,388,608` bits) of the keyed sealed-shingle prefix bloom filter. */
export const DEFAULT_SEAL_BLOOM_BYTES = 1024 * 1024

/** Holds the default uncompressed byte limit before rotating an archive stream read. */
export const DEFAULT_ARCHIVE_ENTRY_BYTES = 512 * 1024 * 1024

/** Holds the default archive compression-ratio guard (`200x`) against zip bombs. */
export const DEFAULT_ARCHIVE_RATIO_LIMIT = 200

/** Holds the default archive entry limit per container extraction run. */
export const DEFAULT_ARCHIVE_ENTRIES = 500_000

/** Holds the default zstd compression level (`6`) balancing ratio and speed. */
export const DEFAULT_ZSTD_LEVEL = 6

/** Holds the default SQLite busy timeout in milliseconds. */
export const DEFAULT_CATALOG_TIMEOUT = 5_000

/** Holds the default SQLite transaction batch size during ingestion and re-cleaning. */
export const DEFAULT_CATALOG_BATCH = 5_000

/** Holds the default look ledger relative paths verified across every guard snapshot. */
export const DEFAULT_SEAL_LEDGERS: readonly string[] = Object.freeze([
	'tmp/scratch-tier1/looks.json',
	'tmp/scratch-rung1/looks.json',
	'tmp/foundry/looks.json',
])

/** Lists path patterns strictly prohibited from entering cloud releases or exports. */
export const DEFAULT_FORBIDDEN_EXPORT_PATTERNS: readonly RegExp[] = Object.freeze([
	/(?:^|[\\/])looks\.json$/iu,
	/(?:^|[\\/])seal(?:-exclusions\.sqlite|\.key|\.json)$/iu,
	/(?:^|[\\/])sealed[-_.]/iu,
	/(?:^|[\\/])holdout(?:[\\/]|$)/iu,
	/(?:^|[\\/])adapter(?:-lake\.sqlite|[\\/]|$)/iu,
	/(?:^|[\\/])parser-stress(?:\.sqlite|[\\/]|$)/iu,
	/(?:^|[\\/])wave4-raw(?:[\\/]|$)/iu,
])

/** Holds the canonical Google Drive root prefix for immutable sovereign releases. */
export const DEFAULT_DRIVE_RELEASE_PREFIX = 'foundry/v1/sovereign'

/** Holds the PDF binary magic prefix `%PDF-`. */
export const PDF_MAGIC_PREFIX: readonly number[] = Object.freeze([0x25, 0x50, 0x44, 0x46, 0x2d])

/** Holds the OLE2/CFB binary magic prefix used by legacy Outlook `.msg` containers. */
export const CFB_MAGIC_PREFIX: readonly number[] = Object.freeze([
	0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1,
])
