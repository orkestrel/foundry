# Reclean

How does `LakeRecleaner` classify source release documents when producing a target release?

## Reading

Each row specifies target release existence, revocation tombstone state, source format preservation,
seal screening, duplicate digest detection, and hygiene transition outcome (`state = holds`, `today`
optional).

## Axes

| column       | part      | from                                                                                                      |
| ------------ | --------- | --------------------------------------------------------------------------------------------------------- |
| targetExists | condition | Target release collision flag (`true`, `false`)                                                           |
| revoked      | condition | Source record revocation status (`true`, `false`)                                                         |
| format       | condition | Preserved original `LakeSourceFormat` token across all 11 supported formats                               |
| sealHit      | condition | Seal guard screening trigger (`true`, `false`)                                                            |
| duplicate    | condition | Exact canonical digest duplicate status (`true`, `false`)                                                 |
| hygiene      | condition | Hygiene and source comparison outcome (`unchanged`, `scrubbed`, `absent_prior`, `quarantined`)            |
| verdict      | outcome   | Release document action (`admit`, `quarantine`, `drop`, `refuse`)                                         |
| bucket       | outcome   | Diff bucket reported by recleaner (`retained`, `updated`, `promoted`, `quarantined`, `dropped`, `refuse`) |

## Reclean rules

| id        | targetExists | revoked | format                                                                                   | sealHit | duplicate | hygiene      | verdict    | bucket      | why                                                                                                                                                       | state | today |
| --------- | ------------ | ------- | ---------------------------------------------------------------------------------------- | ------- | --------- | ------------ | ---------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ----- |
| reclean-1 | true         |         |                                                                                          |         |           |              | refuse     | refuse      | An existing target release refuses recleaning immediately.                                                                                                | holds |       |
| reclean-2 | false        | true    |                                                                                          |         |           |              | drop       | dropped     | With an absent target release, a revoked source record is dropped.                                                                                        | holds |       |
| reclean-3 | false        | false   |                                                                                          | true    |           |              | drop       | dropped     | With an absent target release and non-revoked record, a seal hit is dropped.                                                                              | holds |       |
| reclean-4 | false        | false   |                                                                                          | false   | true      |              | drop       | dropped     | With an absent target release, non-revoked record, and clear seal, a duplicate is dropped.                                                                | holds |       |
| reclean-5 | false        | false   |                                                                                          | false   | false     | quarantined  | quarantine | quarantined | With an absent target release, non-revoked record, clear seal, and unique digest, quarantined hygiene holds.                                              | holds |       |
| reclean-6 | false        | false   | html \| csv \| tsv \| markdown \| text \| pdf \| msg \| eml \| parquet \| code \| ndjson | false   | false     | unchanged    | admit      | retained    | With an absent target release, non-revoked record, clear seal, unique digest, supported format, and unchanged hygiene, the document is retained.          | holds |       |
| reclean-7 | false        | false   | html \| csv \| tsv \| markdown \| text \| pdf \| msg \| eml \| parquet \| code \| ndjson | false   | false     | scrubbed     | admit      | updated     | With an absent target release, non-revoked record, clear seal, unique digest, supported format, and scrubbed hygiene, the document is updated.            | holds |       |
| reclean-8 | false        | false   | html \| csv \| tsv \| markdown \| text \| pdf \| msg \| eml \| parquet \| code \| ndjson | false   | false     | absent_prior | admit      | promoted    | With an absent target release, non-revoked record, clear seal, unique digest, supported format, and absent-prior hygiene re-id, the document is promoted. | holds |       |
