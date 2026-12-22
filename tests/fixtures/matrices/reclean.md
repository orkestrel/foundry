# Reclean

How does `LakeRecleaner` classify source release documents when producing a target release, and which stored readings does it carry forward?

## Reading

Each row specifies target release existence, revocation tombstone state, source format preservation,
seal screening, duplicate digest detection, and hygiene transition outcome (`state = holds`, `today`
optional). The release reuse rules decide one time per reclean which stored readings every row is
offered, and the chunk reuse rules decide per chunk whether an offered reading is carried.

## Axes

| column         | part      | from                                                                                                      |
| -------------- | --------- | --------------------------------------------------------------------------------------------------------- |
| targetExists   | condition | Target release collision flag (`true`, `false`)                                                           |
| revoked        | condition | Source record revocation status (`true`, `false`)                                                         |
| format         | condition | Preserved original `LakeSourceFormat` token across all 11 supported formats                               |
| sealHit        | condition | Seal guard screening trigger (`true`, `false`)                                                            |
| duplicate      | condition | Exact canonical digest duplicate status (`true`, `false`)                                                 |
| hygiene        | condition | Hygiene and source comparison outcome (`unchanged`, `scrubbed`, `absent_prior`, `quarantined`)            |
| verdict        | outcome   | Release document action (`admit`, `quarantine`, `drop`, `refuse`)                                         |
| bucket         | outcome   | Diff bucket reported by recleaner (`retained`, `updated`, `promoted`, `quarantined`, `dropped`, `refuse`) |
| reuse          | condition | The `reuse` grant of the recleaner or the cleaner (`true`, `false`)                                       |
| catalogMatch   | condition | On-disk catalog digest equals `manifest.catalog.digest` (`true`, `false`)                                 |
| hygieneMatch   | condition | `manifest.versions.hygiene` equals `FOUNDRY_HYGIENE_VERSION` (`true`, `false`)                            |
| signalsMatch   | condition | `manifest.versions.signals` equals `FOUNDRY_SIGNALS_VERSION` (`true`, `false`)                            |
| storedMode     | condition | `manifest.signals`, the mode that wrote the stored release (`full`, `fast`)                               |
| activeMode     | condition | The `signals` option of the recleaner or the cleaner (`full`, `fast`)                                     |
| hygieneOffer   | outcome   | Whether rows are offered their stored hygiene (`offered`, `withheld`)                                     |
| signalsOffer   | outcome   | Whether rows are offered their stored signals (`offered`, `withheld`)                                     |
| prior          | condition | The `LakeRawInput.prior` a cleaner receives (`absent`, `malformed`, `valid`)                              |
| hygienePart    | condition | The prior holds a hygiene part (`true`, `false`)                                                          |
| signalsPart    | condition | The prior holds a signals part (`true`, `false`)                                                          |
| contentMatch   | condition | `prior.content` equals the digest of the cleaned chunk (`true`, `false`)                                  |
| textMatch      | condition | The input payload equals the cleaned chunk text (`true`, `false`)                                         |
| formatMatch    | condition | `prior.format` equals the extracted format (`true`, `false`)                                              |
| originMatch    | condition | `prior.origin` equals the input origin (`true`, `false`)                                                  |
| structureMatch | condition | `prior.structure` equals the input structure hint (`true`, `false`)                                       |
| hygieneValue   | outcome   | Where the hygiene of a chunk comes from (`carried`, `computed`, `refused`)                                |
| signalsValue   | outcome   | Where the signals of a chunk come from (`carried`, `computed`, `refused`)                                 |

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

## Release reuse rules

| id         | reuse | catalogMatch | hygieneMatch | signalsMatch | storedMode | activeMode | hygieneOffer | signalsOffer | why                                                                                                                    | state | today |
| ---------- | ----- | ------------ | ------------ | ------------ | ---------- | ---------- | ------------ | ------------ | ---------------------------------------------------------------------------------------------------------------------- | ----- | ----- |
| reclean-9  | false |              |              |              |            |            | withheld     | withheld     | Without a reuse grant, no reading is offered.                                                                          | holds |       |
| reclean-10 | true  | false        |              |              |            |            | withheld     | withheld     | Under a reuse grant, a catalog that differs from its manifest is not verified, so no reading is offered.               | holds |       |
| reclean-11 | true  | true         | true         |              |            |            | offered      |              | Under a reuse grant with a verified catalog, a matching hygiene version offers the hygiene.                            | holds |       |
| reclean-12 | true  | true         | false        |              |            |            | withheld     |              | Under a reuse grant with a verified catalog, another hygiene version withholds the hygiene.                            | holds |       |
| reclean-13 | true  | true         |              | false        |            |            |              | withheld     | Under a reuse grant with a verified catalog, another signals version withholds the signals.                            | holds |       |
| reclean-14 | true  | true         |              |              | fast       |            |              | withheld     | Under a reuse grant with a verified catalog, a stored fast mode withholds the signals.                                 | holds |       |
| reclean-15 | true  | true         |              |              |            | fast       |              | withheld     | Under a reuse grant with a verified catalog, an active fast mode withholds the signals.                                | holds |       |
| reclean-16 | true  | true         |              | true         | full       | full       |              | offered      | Under a reuse grant with a verified catalog, a matching signals version and full mode on both sides offer the signals. | holds |       |

## Chunk reuse rules

| id         | reuse | prior     | contentMatch | textMatch | formatMatch | hygienePart | signalsPart | originMatch | structureMatch | activeMode | hygieneValue | signalsValue | why                                                                                                                  | state | today |
| ---------- | ----- | --------- | ------------ | --------- | ----------- | ----------- | ----------- | ----------- | -------------- | ---------- | ------------ | ------------ | -------------------------------------------------------------------------------------------------------------------- | ----- | ----- |
| reclean-17 | false |           |              |           |             |             |             |             |                |            | computed     | computed     | Without a reuse grant, the cleaner ignores every prior.                                                              | holds |       |
| reclean-18 | true  | absent    |              |           |             |             |             |             |                |            | computed     | computed     | Under a reuse grant, an absent prior computes both readings.                                                         | holds |       |
| reclean-19 | true  | malformed |              |           |             |             |             |             |                |            | refused      | refused      | Under a reuse grant, a malformed prior throws `ARGUMENT`.                                                            | holds |       |
| reclean-20 | true  | valid     | false        |           |             |             |             |             |                |            | computed     | computed     | A valid prior of another content digest computes both readings.                                                      | holds |       |
| reclean-21 | true  | valid     |              | false     |             |             |             |             |                |            | computed     | computed     | A valid prior computes both readings for a chunk text this pass changed.                                             | holds |       |
| reclean-22 | true  | valid     |              |           | false       |             |             |             |                |            | computed     | computed     | A valid prior of another format computes both readings.                                                              | holds |       |
| reclean-23 | true  | valid     |              |           |             | false       |             |             |                |            | computed     |              | A valid prior that holds no hygiene part computes the hygiene.                                                       | holds |       |
| reclean-24 | true  | valid     | true         | true      | true        | true        |             |             |                |            | carried      |              | A valid prior carries its hygiene when content digest, chunk text, and format match.                                 | holds |       |
| reclean-25 | true  | valid     |              |           |             |             | false       |             |                |            |              | computed     | A valid prior that holds no signals part computes the signals.                                                       | holds |       |
| reclean-26 | true  | valid     |              |           |             |             |             | false       |                |            |              | computed     | A valid prior of another origin computes the signals.                                                                | holds |       |
| reclean-27 | true  | valid     |              |           |             |             |             |             | false          |            |              | computed     | A valid prior of another structure computes the signals.                                                             | holds |       |
| reclean-28 | true  | valid     |              |           |             |             |             |             |                | fast       |              | computed     | A cleaner in fast mode computes the signals beside a valid prior.                                                    | holds |       |
| reclean-29 | true  | valid     | true         | true      | true        |             | true        | true        | true           | full       |              | carried      | A valid prior carries its signals in full mode when content digest, chunk text, format, origin, and structure match. | holds |       |
