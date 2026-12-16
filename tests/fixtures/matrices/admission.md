# Admission

When does Foundry admit a record to a training chunk, assign its tier, or refuse it?

## Reading

Each row matches a live admission subject when every populated condition cell matches the
subject. Blank cells impose no check. Active rows (`state` is `holds`) conclude `outcome` and
`cause` (`today` optional).

## Axes

| column     | part      | from                                                                                          |
| ---------- | --------- | --------------------------------------------------------------------------------------------- |
| tombstone  | condition | Revocation ledger status (`clear`, `revoked`)                                                 |
| lineage    | condition | Provenance chain validity (`valid`, `missing`, `mismatch`)                                    |
| licence    | condition | Lineage licence scope compatibility (`sovereign`, `adapter`, `barred`)                        |
| origin     | condition | Record authorship origin (`symbolic`, `human`, `model`)                                       |
| policyBars | condition | Policy-level bars and allowed origins (`met`, `origin_barred`, `unmet`)                       |
| gradeBars  | condition | Grade-level bar observations (`met`, `unread`, `unmet`)                                       |
| outcome    | outcome   | Settled admission result (`verified`, `audited`, `synthetic`, `refused`)                      |
| cause      | outcome   | Clean marker or cause (`clear`, `tombstone`, `lineage`, `licence`, `origin`, `unread`, `bar`) |

## Refusal gates

| id          | tombstone | lineage  | licence              | origin                     | policyBars    | gradeBars | outcome | cause     | why                                                                                                              | state | today |
| ----------- | --------- | -------- | -------------------- | -------------------------- | ------------- | --------- | ------- | --------- | ---------------------------------------------------------------------------------------------------------------- | ----- | ----- |
| admission-1 | revoked   |          |                      |                            |               |           | refused | tombstone | A revoked tombstone refuses admission.                                                                           | holds |       |
| admission-2 | clear     | missing  |                      |                            |               |           | refused | lineage   | With clear tombstone status, missing lineage refuses admission.                                                  | holds |       |
| admission-3 | clear     | mismatch |                      |                            |               |           | refused | lineage   | With clear tombstone status, a lineage mismatch refuses admission.                                               | holds |       |
| admission-4 | clear     | valid    | barred               |                            |               |           | refused | licence   | With clear tombstone status and valid lineage, a barred licence refuses admission.                               | holds |       |
| admission-5 | clear     | valid    | sovereign \| adapter |                            | unmet         |           | refused | bar       | With clear tombstone status, valid lineage, and permitted licence, unmet policy bars refuse admission.           | holds |       |
| admission-6 | clear     | valid    | sovereign \| adapter | symbolic \| human \| model | origin_barred |           | refused | origin    | With clear tombstone, valid lineage, and permitted licence, an origin excluded by policy bars refuses admission. | holds |       |
| admission-7 | clear     | valid    | sovereign \| adapter |                            | met           | unread    | refused | unread    | With clear tombstone, valid lineage, permitted licence, and met policy bars, unread grade bars refuse admission. | holds |       |
| admission-8 | clear     | valid    | sovereign \| adapter |                            | met           | unmet     | refused | bar       | With clear tombstone, valid lineage, permitted licence, and met policy bars, unmet grade bars refuse admission.  | holds |       |

## Tier admission

| id           | tombstone | lineage | licence              | origin   | policyBars | gradeBars | outcome   | cause | why                                                                                                                       | state | today |
| ------------ | --------- | ------- | -------------------- | -------- | ---------- | --------- | --------- | ----- | ------------------------------------------------------------------------------------------------------------------------- | ----- | ----- |
| admission-9  | clear     | valid   | sovereign \| adapter | symbolic | met        | met       | verified  | clear | With clear tombstone, valid lineage, permitted licence, met policy bars, and met grade bars, symbolic origin is verified. | holds |       |
| admission-10 | clear     | valid   | sovereign \| adapter | human    | met        | met       | audited   | clear | With clear tombstone, valid lineage, permitted licence, met policy bars, and met grade bars, human origin is audited.     | holds |       |
| admission-11 | clear     | valid   | sovereign \| adapter | model    | met        | met       | synthetic | clear | With clear tombstone, valid lineage, permitted licence, met policy bars, and met grade bars, model origin is synthetic.   | holds |       |
