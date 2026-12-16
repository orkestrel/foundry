# Foundry Campaign Plan

Goal: Extract private `@orkestrel/foundry` under `@orkestrel/scaffold@0.0.167`, build an enterprise multi-zone curation, isolated SQLite catalog, re-clean, export, and zero-leak Google Drive publishing pipeline, re-clean the full ~10B-token corpus into `C:\Users\mikes\OrkestrelData\`, mirror `v1` sovereign shards to Google Drive, prune raw dumps post-verification, and push private `orkestrel/foundry`.

Exit criteria: All Checkpoint A, independent `orkestrel-falsify` audit, and `T3` gates (`format:check`, `lint:check`, `check`, `build`, `test`, `verify`, `scaffold audit --offline`, `scaffold surface --offline`) pass with zero defects; 4 physically isolated SQLite DBs + `.jsonl.zst` `v1` sovereign shards built and audited with `0` sealed overlaps and `looks.json` hashes unchanged; `v1` mirrored and checksum-verified on Google Drive; `wave4-raw/` reclaimed; private `orkestrel/foundry` pushed cleanly to GitHub `origin/main`.

Repos: `foundry` (`curation`, `sqlite` catalogs, `seal` guard, `cli`), `train` (`OverlapIndex`, `MinHashIndex`, `RowProvenance`, legacy `studies/foundry/` parity source).
Skills: `orkestrel-harden`, `orkestrel-parallel`, `orkestrel-matrix`, `orkestrel-falsify`.

## State

- `2026-12-16`: Posted board handoff (`seq 1118`) and received `@prism` ACK (`seq 1119`) and `foundry-20b-and-hold` directive (`seq 1120`: private `orkestrel/kiln` pushed; autonomous private `orkestrel/foundry` push authorized; hold Colab `CG-2a`; queue `10B -> 20B` acquisition post-`OrkestrelData` parity).
- `2026-12-16`: Ratified **Checkpoint A** via independent reviewer (`b6c098db`): `npm run format`, `npm run lint:check` (0/0), `npm run check` (core + server + bin 0), `scaffold surface . --offline` (`0` collisions).
- Next action: Execute parallel disjoint implementation units W1 (`src/core/`), W2 (`src/server/{catalogs,seals,archives}/`), W3 (`src/server/{scorers,pipelines,publishers}/`), and W4 (`src/bin/`, `tests/`, `guides/`).

## Decisions

- **DAG:** `contract/leaf -> infer -> train -> foundry (private) -> kiln (private)`; `src/core/` stays host-independent (zero `node:*`, zero `@orkestrel/interpret`, zero `@orkestrel/reason`, zero `@orkestrel/sqlite`, zero `Finetuner`).
- **Four isolated SQLite DBs (`STRICT`, `application_id`, single-DB `PRAGMA database_list`):** `sovereign-lake.sqlite` (Zone 2A, Drive-mirrored), `adapter-lake.sqlite` (Zone 2B, strictly local), `parser-stress.sqlite` (Zone 1 / quarantine, strictly local), `seal-exclusions.sqlite` (Zone 0 HMAC key + hashes, strictly local).
- **Context-safe PII (`1.2.0`):** Never apply bare numeric `[IP]`/`[PHONE]` regexes inside `tabular` modality / Markdown pipe-table cells or version strings unless contact-labeled; compute per-chunk `contentSha256` separately from `parentDocSha256`; run full `SealGuard` check on every admitted row.
- **No Parquet runtime dependency in `foundry`:** Keep `foundry` free of `hyparquet`; support optional external subprocess hook when ingesting `.parquet` inputs.

## Seam Stops

- **Surface collision stop:** If `scaffold surface --offline` reports an unresolvable collision against published `@orkestrel/train@0.0.10`, qualify the `@orkestrel/foundry` export rather than mutating `train` mid-campaign.
- **Drive upload failure stop:** If `foundry publish` fails OAuth write scope or remote checksum mismatch, stop before pruning `wave4-raw/` and escalate with exact `gdrive` error output.

## Deferrals

| Id | Subject | Opened | Trigger | Reviewed | Disposition | Evidence |
| --- | --- | --- | --- | --- | --- | --- |

## Release Bar

- Zero `lint:check`, `format:check`, `check`, or `scaffold surface --offline` failures.
- `tests/src` (`core`, `server`, `bin`), `tests/policy`, `tests/config`, `tests/tree` (decision matrices), `tests/integration`, and `node ./dist/bin/main.js verify` all pass with `0` skipped tests.
- Non-author `orkestrel-falsify` audit confirms Claims `C0–C5`.
- Exact K-1 / canonical digest parity against legacy `studies/foundry` fixtures (`train`).

## Sequence

1. **Step 1 — Checkpoint A:** Author types, constants, contracts, and errors; run `npm run check` and `scaffold surface --offline`; ratify independently; commit Checkpoint A.
2. **Step 2 — Parallel Implementation:** Unit W1 (`src/core/`), Unit W2 (`src/server/{catalogs,seals,archives}/`), Unit W3 (`src/server/{scorers,pipelines,publishers}/`), Unit W4 (`src/bin/`, decision matrices, integration tests, `guides/foundry.md`, `README.md`, `tests/setup.test.ts`).
3. **Step 3 — Audit & `T3` Verification:** Run `orkestrel-falsify` (`C0–C5`), fix findings, mutation probe, closure check, full `T3` gates, commit.
4. **Step 4 — Production Clean Pass:** Build `seal-exclusions.sqlite`, re-clean raw Wave 4–8 (`wave4-raw/`) + clean Zone 2A/2B + Zone 1 into 4 isolated SQLite DBs & `256 MiB` `.jsonl.zst` shards under `C:\Users\mikes\OrkestrelData\`, audit & sample-export check.
5. **Step 5 — Drive Mirror, Raw Prune, Private GitHub Push:** `publish --dry-run`, live `publish` (`manifest.json` last), verify Drive inventory, delete `wave4-raw/`, push `orkestrel/foundry` private repo, post board handoff & report.
