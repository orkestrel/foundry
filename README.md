# @orkestrel/foundry

> Sovereign corpus curation, isolated multi-zone SQLite lake, and zero-leak release publisher for `@orkestrel/train` and `@orkestrel/kiln`.

`@orkestrel/foundry` builds deterministic, licence-verified, PII-scrubbed training releases from raw corpus archives and streams deterministic seeded JSONL slices to `@orkestrel/kiln` without leaking sealed evaluation suites or non-sovereign licences.

## Layout

| Path                                     | Purpose                                                                                                                                                                                                                              |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [`src/core/`](src/core)                  | Host-independent contracts, licence classification, context-safe PII scrubbing, hygiene/token scorers, lineage admission, and deterministic chunk assembly (`@orkestrel/foundry`).                                                   |
| [`src/server/`](src/server)              | Node streaming archive/shard stores, 4-DB isolated SQLite catalogs (`CatalogStore`), cryptographic `SealGuard`, `LakePipeline`, `LakeRecleaner`, `LakeExporter`, `DrivePublisher`, and `GDriveClient` (`@orkestrel/foundry/server`). |
| [`src/bin/`](src/bin)                    | Strict CLI runner (`FoundryCLI`) and independent self-verification suite (`FoundryVerifier`) behind the `foundry` executable (`dist/bin/main.js`).                                                                                   |
| [`guides/foundry.md`](guides/foundry.md) | Full reference for core and server APIs, 4-DB zone isolation, 4-gate Drive publishing, and CLI flags.                                                                                                                                |

## CLI Quickstart

Build the package and run the built-in independent verification suite:

```powershell
npm run build
node dist/bin/main.js verify --verbose
```

Run a complete local curation and release workflow:

```powershell
node dist/bin/main.js seal --database tmp/seal/seal-exclusions.sqlite --sealed path/to/sealed.jsonl --tickers NVDA,AAPL
node dist/bin/main.js ingest --root tmp/lake --release v1 --inputs path/to/corpus.ndjson --inputs path/to/archive.zip --database tmp/seal/seal-exclusions.sqlite --workers 4
node dist/bin/main.js audit --root tmp/lake --release v1 --database tmp/seal/seal-exclusions.sqlite
node dist/bin/main.js reclean --root tmp/lake --source v1 --release v2 --database tmp/seal/seal-exclusions.sqlite --workers 4
node dist/bin/main.js export --root tmp/lake --release v2 --out tmp/feeds/kiln-v2.jsonl --database tmp/seal/seal-exclusions.sqlite --budget 500000 --seed 42 --context 2048
node dist/bin/main.js audit --feed tmp/feeds/kiln-v2.jsonl --database tmp/seal/seal-exclusions.sqlite --profile tabular --strip --json
node dist/bin/main.js publish --root tmp/lake --release v2 --database tmp/seal/seal-exclusions.sqlite --timeout 900000 --dry
```

## Development

```powershell
npm install
npm run check
npm run lint:check
npm test
npm run test:guides
```
