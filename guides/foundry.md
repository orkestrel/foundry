# Foundry

> Sovereign corpus curation, isolated multi-zone SQLite lake, and zero-leak release publisher for `@orkestrel/train` and `@orkestrel/kiln`.

`@orkestrel/foundry` separates host-independent curation contracts and deterministic scoring (`@orkestrel/foundry` / `src/core`) from Node streaming storage, SQLite zone catalogs, cryptographic seal guards, and Google Drive release publishing (`@orkestrel/foundry/server` / `src/server`), fronted by the `foundry` executable (`src/bin/main.ts`).

## Architecture & Four-Database Isolation

Every local workspace enforces strict physical isolation across four separate SQLite databases with distinct `PRAGMA application_id` signatures (`FOUNDRY_APPLICATION_IDS`) and a mandatory single-attached-database check (`PRAGMA database_list` length `=== 1` on every open):

| Zone / Purpose | Physical Path                                              | `PRAGMA application_id` | Eligible for Sovereign Export / Drive                                                             |
| -------------- | ---------------------------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------- |
| `sovereign`    | `zone2a-sovereign/<release>/catalog/sovereign-lake.sqlite` | `1330336561`            | Yes (permissive SPDX + verified attribution / `17 U.S.C. § 105`)                                  |
| `adapter`      | `zone2b-adapter/adapter-lake.sqlite`                       | `1330336562`            | No (copyleft `CC-BY-SA-4.0`, `GPL-3.0-only`, `LGPL-3.0-only`, `MPL-2.0`; local adapter runs only) |
| `stress`       | `zone1-parser-stress/parser-stress.sqlite`                 | `1330336563`            | No (evaluation-only licences, flagged hygiene, and append-only `quarantines`)                     |
| `seal`         | `seal-exclusions.sqlite` (paired with `seal.key`)          | `1330336564`            | Never leaves local workstation (`SealGuard` blocks paths, digests, and shingles)                  |

Cross-zone opens and non-sovereign inserts fail closed with `FoundryError` (`CATALOG` or `SEAL`).

## Core API (`@orkestrel/foundry`)

Source root: [`src/core`](../src/core)

### Classes & Factories

| Symbol                                                   | Kind            | Summary                                                                                                                                                                                                                |
| -------------------------------------------------------- | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Foundry` / `createFoundry(options)`                     | class / factory | Manages stateful curation records, scorer observations, tombstones, admission decisions, and deterministic quota-checked chunk assembly (`FoundryInterface`).                                                          |
| `HygieneScorer` / `createHygieneScorer(options?)`        | class / factory | Evaluates deterministic hygiene defect dimensions (`empty`, `mojibake`, `control`, `markup`, `boilerplate`, `repetition`, `truncation`, `spacing`, `foreign`, `marker`, `leak`) implementing `FoundryScorerInterface`. |
| `TokenScorer` / `createTokenScorer(tokenizer, options?)` | class / factory | Computes exact token counts and density metrics using an injected `@orkestrel/infer` `TokenizerInterface`.                                                                                                             |
| `FoundryError` / `isFoundryError(value)`                 | class / guard   | Reports structured domain failures carrying `FoundryErrorCode` (`ARGUMENT`, `DIGEST`, `LINEAGE`, `QUOTA`, `LEAK`, `LOOK`, `CATALOG`, `SEAL`, `ARCHIVE`, `PUBLISH`).                                                    |

### Pure Helpers, Contracts, Parsers & Validators

- **Licence & PII safety:** `classifyFoundryLicence` enforces explicit SPDX allowlists (`FOUNDRY_SOVEREIGN_LICENCES`, `FOUNDRY_ADAPTER_LICENCES`, `FOUNDRY_EVALUATION_LICENCES`), mandatory attribution on non-waived licences, and `17 U.S.C. § 105` proof on `LicenseRef-US-Gov-PD`. `scrubFoundryPII` strips multi-line PEM private keys and API secrets over full text before line-level email/SSN/phone/IP scrubbing while preserving numeric cells inside Markdown pipe-tables and `tabular` modality inputs.
- **Admission & assembly:** `collectLineage`, `computeAdmission`, `filterAdmitted`, `buildChunk`, `buildFoundryManifest`, `buildReceipt` (`FOUNDRY_LOOK_LIMIT = 2`), and `computeCausalTraceback`.
- **Hygiene, deduplication & overlap:** `scanHygiene`, `scanFoundryRecordHygiene`, `computeHygieneMetrics`, `deduplicateFoundryRecords`, `evaluateFoundryOverlapGate`, `checkFoundrySemanticDrift`, `chunkFoundryText`, `normalizeCanonicalText`, `stripLatexPreamble`, `renderAttribution`.
- **Contracts & decoders:** `FOUNDRY_CONTRACTS`, `foundry*Shape` builders, `parseFoundry*` / `parseLake*` decoders, and `isFoundry*` / `isLake*` runtime guards.

## Server API (`@orkestrel/foundry/server`)

Source root: [`src/server`](../src/server)

| Class / Factory                                       | Interface                 | Responsibility                                                                                                                                                                                                                  |
| ----------------------------------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SealGuard` / `createSealGuard(options)`              | `SealGuardInterface`      | Builds and queries `seal-exclusions.sqlite` (`seal.key` HMAC-SHA256 exact, windowed shingle, Bloom prefilter, and ticker/entity matches) and enforces `guard(targetPath)` path/digest prohibitions.                             |
| `CatalogStore` / `createCatalogStore(options)`        | `CatalogStoreInterface`   | Provides zero-raw-SQL, zone-isolated SQLite persistence, deterministic `query`/`iterate`, atomic `insert` batches, `quarantine`, `revoke`, `compact`, and `stats`.                                                              |
| `ArchiveReader` / `createArchiveReader(options?)`     | `ArchiveReaderInterface`  | Streams ZIP/ZIP64 and gzipped TAR archives with entry count, uncompressed byte, compression ratio (`200x`), and traversal guards.                                                                                               |
| `ShardStore` / `createShardStore(options?)`           | `ShardStoreInterface`     | Writes and reads deterministic `.jsonl` / `.jsonl.zst` shards (`FOUNDRY_SHARD_RAW_BYTES = 256 MiB`) with SHA-256 tallies and exact byte offsets.                                                                                |
| `LakePipeline` / `createLakePipeline(options?)`       | `LakePipelineInterface`   | Streams raw inputs through licence routing, pre-scrub/post-scrub seal screening, format extraction (`@orkestrel/intake`), context-safe PII scrub, `InterpretScorer`, hygiene, MinHash dedup, and zone-isolated catalogs/shards. |
| `LakeRecleaner` / `createLakeRecleaner(options?)`     | `LakeRecleanerInterface`  | Re-cleans an immutable source release (`vN`) into a new immutable target release (`vN+1`), skipping revoked tombstones and emitting `LakeRecleanDiff`.                                                                          |
| `LakeExporter` / `createLakeExporter(options?)`       | `LakeExporterInterface`   | Exports deterministic seeded `kiln`-compatible JSONL slices (`LakeFeedRow`) from `sovereign-lake.sqlite` within a token budget and `CatalogQuery` filter.                                                                       |
| `DrivePublisher` / `createDrivePublisher(options?)`   | `DrivePublisherInterface` | Executes the 4-gate zero-leak verification chokepoint before mirroring immutable sovereign releases to Google Drive.                                                                                                            |
| `GdriveClient` / `createGdriveClient()`               | `DriveClientInterface`    | Invokes the local `gdrive` executable directly (`execFile`, timeout/buffer capped) without spawning a shell.                                                                                                                    |
| `InterpretScorer` / `createInterpretScorer(options?)` | `FoundryScorerInterface`  | Scores structural numeric declaration coverage using `@orkestrel/interpret`.                                                                                                                                                    |

## Four-Gate Zero-Leak Drive Workflow

`DrivePublisher.publish` enforces four sequential gates before any remote byte leaves the local machine:

1. **Gate 1 — Seal freshness & path prohibition:** Refreshes look ledgers (`DEFAULT_SEAL_LEDGERS`), reads `SealGuard.snapshot()`, and checks `SealGuard.guard(releaseDir)` against forbidden local patterns (`looks.json`, `seal*`, `zone2b-adapter/`, `zone1-parser-stress/`, `adapter-*`, `sealed-*`, `holdout/`).
2. **Gate 2 — Manifest, zone, licence allowlist & checksums:** Reads and validates `manifest.json`, confirms `zone === 'sovereign'`, `eligible === true`, `manifest.seal === sealDigest`, verifies every SHA-256 checksum across catalog and shards (`verifyReleaseManifestChecksums`), and confirms catalog row totals and licence allowlist parity inside `sovereign-lake.sqlite`.
3. **Gate 3 — Full artifact & shard scan:** Re-scans `manifest.json`, `SHA256SUMS`, `attribution.csv`, and every row of every shard against `SealGuard.scan`.
4. **Gate 4 — Staged upload & remote verification:** Refuses existing remote release folders, creates `shards/` and `catalog/` folders, uploads shards, catalog, `SHA256SUMS`, and `attribution.csv`, uploads `manifest.json` **strictly last**, verifies remote directory listings and byte sizes match local artifacts, and re-checks look ledgers for zero concurrent modification.

## CLI Reference (`foundry`)

Executable entry: [`src/bin/main.ts`](../src/bin/main.ts) (`FoundryCLI` / `FoundryVerifier`).

- Exit code `0` (`FOUNDRY_EXIT_CLEAN`): command succeeded or `--help` / `-h` printed.
- Exit code `1` (`FOUNDRY_EXIT_REFUSAL`): domain refusal, seal hit, checksum mismatch, or failed `verify` gate.
- Exit code `2` (`FOUNDRY_EXIT_USAGE`): unknown verb, unknown flag, forbidden verb flag, missing operand, or invalid integer/enum value (`UsageError`).

Pass `--json` to emit a single structured JSON object on `stdout`; diagnostics write separately to `stderr`. Repeatable flags (`--inputs`, `--sealed`, `--ledger`, `--tickers`) accept both multiple occurrences and comma-separated entries.

| Verb      | Required Flags                                           | Optional Flags                                                                                                                      | Behavior                                                                                                                                         |
| --------- | -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `seal`    | `--database`, `--sealed`                                 | `--key`, `--ledger`, `--tickers`, `--json`                                                                                          | Builds `seal-exclusions.sqlite` and `seal.key` from sealed suites, ledgers, and ticker entities.                                                 |
| `ingest`  | `--root`, `--release`, `--inputs`, `--database`          | `--key`, `--ledger`, `--compress`, `--json`                                                                                         | Streams `.ndjson`, `.jsonl`, `.zip`, and `.tar.gz` inputs into isolated zone DBs and shards.                                                     |
| `reclean` | `--root`, `--source`, `--release`, `--database`          | `--key`, `--ledger`, `--compress`, `--json`                                                                                         | Upgrades an existing sovereign release into a new immutable release (`release !== source`).                                                      |
| `audit`   | `--root`, `--release`                                    | `--zone`, `--database`, `--key`, `--ledger`, `--json`                                                                               | Verifies release manifest checksums, SQLite catalog stats, and optional `SealGuard` parity.                                                      |
| `export`  | `--root`, `--release`, `--out`, `--database`, `--budget` | `--key`, `--ledger`, `--seed`, `--domain`, `--category`, `--language`, `--modality`, `--licence`, `--bucket`, `--density`, `--json` | Samples a deterministic seeded `kiln` JSONL feed from `sovereign-lake.sqlite`.                                                                   |
| `publish` | `--root`, `--release`, `--database`                      | `--key`, `--ledger`, `--prefix`, `--dry`, `--json`                                                                                  | Runs the 4-gate zero-leak check and mirrors (or `--dry` verifies) a sovereign release to Drive.                                                  |
| `verify`  | _(none)_                                                 | `--root`, `--verbose`, `--json`                                                                                                     | Runs adversarial self-checks over seals, multi-line PEM & pipe-table PII scrubbing, 4-DB isolation, and end-to-end release determinism/refusals. |
