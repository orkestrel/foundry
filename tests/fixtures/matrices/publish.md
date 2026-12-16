# Publish

When does `DrivePublisher` allow remote sovereign publishing, complete a dry run, or refuse?

## Reading

Each row specifies the 4 publishing gates evaluated in sequence: argument/zone validation, seal
and containment checks, checksum/parity integrity, provenance scan, dry-run exit, and remote
upload verification (`state = holds`, `today` optional).

## Axes

| column      | part      | from                                                                                           |
| ----------- | --------- | ---------------------------------------------------------------------------------------------- |
| release     | condition | Release label and manifest readability (`valid`, `invalid`)                                    |
| zone        | condition | Requested target zone across `FOUNDRY_ZONES` (`sovereign`, `adapter`, `stress`)                |
| seal        | condition | Seal guard and look-ledger integrity (`intact`, `failed`)                                      |
| containment | condition | Manifest path traversal and sovereign-only checks (`intact`, `breached`)                       |
| checksums   | condition | File `SHA256SUMS` validation (`valid`, `mismatch`)                                             |
| parity      | condition | Shard-to-catalog digest and count parity (`matched`, `mismatch`)                               |
| scan        | condition | Row-level provenance and attribution gate (`clean`, `failed`)                                  |
| remote      | condition | Existing remote release folder state (`absent`, `exists`)                                      |
| dry         | condition | Dry-run mode flag (`true`, `false`)                                                            |
| verified    | condition | Post-upload remote listing verification (`matched`, `mismatch`)                                |
| verdict     | outcome   | Publisher decision (`allow`, `dry`, `refuse`)                                                  |
| gate        | outcome   | Gate enforcing outcome (`allow`, `dry`, `argument`, `seal`, `digest`, `provenance`, `publish`) |

## Publishing gates

| id         | release | zone              | seal   | containment | checksums | parity   | scan   | remote | dry   | verified | verdict | gate       | why                                                                                                                                                                                                                  | state | today |
| ---------- | ------- | ----------------- | ------ | ----------- | --------- | -------- | ------ | ------ | ----- | -------- | ------- | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ----- |
| publish-1  | invalid |                   |        |             |           |          |        |        |       |          | refuse  | argument   | An invalid release argument refuses publishing immediately.                                                                                                                                                          | holds |       |
| publish-2  | valid   | adapter \| stress |        |             |           |          |        |        |       |          | refuse  | argument   | A valid release outside the sovereign zone is refused at the zone gate.                                                                                                                                              | holds |       |
| publish-3  | valid   | sovereign         | failed |             |           |          |        |        |       |          | refuse  | seal       | A valid sovereign release with a failed seal refuses at the seal gate.                                                                                                                                               | holds |       |
| publish-4  | valid   | sovereign         | intact | breached    |           |          |        |        |       |          | refuse  | seal       | A valid sovereign release with an intact seal and breached containment refuses at the seal gate.                                                                                                                     | holds |       |
| publish-5  | valid   | sovereign         | intact | intact      | mismatch  |          |        |        |       |          | refuse  | digest     | With intact seal and containment on a sovereign release, mismatched checksums refuse at the digest gate.                                                                                                             | holds |       |
| publish-6  | valid   | sovereign         | intact | intact      | valid     | mismatch |        |        |       |          | refuse  | digest     | With intact seal, intact containment, and valid checksums on a sovereign release, mismatched parity refuses at the digest gate.                                                                                      | holds |       |
| publish-7  | valid   | sovereign         | intact | intact      | valid     | matched  | failed |        |       |          | refuse  | provenance | With intact seal, containment, checksums, and parity on a sovereign release, a failed provenance scan refuses at Gate 3.                                                                                             | holds |       |
| publish-8  | valid   | sovereign         | intact | intact      | valid     | matched  | clean  |        | true  |          | dry     | dry        | With valid sovereign release, intact seal and containment, valid checksums, matched parity, clean provenance scan, and true dry flag, publishing halts cleanly without uploads.                                      | holds |       |
| publish-9  | valid   | sovereign         | intact | intact      | valid     | matched  | clean  | exists | false |          | refuse  | publish    | With valid sovereign release, intact seal and containment, valid checksums, matched parity, clean provenance scan, and dry mode off, an existing remote folder refuses overwriting.                                  | holds |       |
| publish-10 | valid   | sovereign         | intact | intact      | valid     | matched  | clean  | absent | false | mismatch | refuse  | publish    | With valid sovereign release, intact seal and containment, valid checksums, matched parity, clean provenance scan, dry mode off, and absent remote folder, mismatched remote verification refuses at Gate 4.         | holds |       |
| publish-11 | valid   | sovereign         | intact | intact      | valid     | matched  | clean  | absent | false | matched  | allow   | allow      | With valid sovereign release, intact seal and containment, valid checksums, matched parity, clean provenance scan, dry mode off, absent remote folder, and matched remote verification, publishing succeeds cleanly. | holds |       |
