# Seal

When does `SealGuard` accept a target directory, file, or text content versus fail closed?

## Reading

Each row tests integrity prerequisites on the seal vault, HMAC key, shingle windows, Bloom
filter index, and look ledger before evaluating target path rules and digest/HMAC matches
(`state = holds`, `today` optional).

## Axes

| column  | part      | from                                                                                                                    |
| ------- | --------- | ----------------------------------------------------------------------------------------------------------------------- |
| vault   | condition | Seal SQLite vault population (`intact`, `empty`)                                                                        |
| key     | condition | HMAC verification against stored key digest (`valid`, `mismatch`)                                                       |
| windows | condition | Required shingle window configuration (`complete`, `incomplete`)                                                        |
| bloom   | condition | Bloom filter SQLite blob integrity (`intact`, `corrupt`)                                                                |
| ledger  | condition | Look-ledger availability and count bound (`valid`, `missing`, `exceeds_look`)                                           |
| target  | condition | Guard or scan target shape (`dir`, `file`, `text`, `forbidden_path`)                                                    |
| match   | condition | Matched digest or HMAC tier (`clear`, `file_digest`, `exact_hmac`, `shingle_hmac`, `entity_hmac`)                       |
| verdict | outcome   | Settled seal verdict (`clean`, `refuse`)                                                                                |
| reason  | outcome   | Clean or failure category (`clean`, `seal`, `look`, `path`, `file_digest`, `exact_hmac`, `shingle_hmac`, `entity_hmac`) |

## Integrity prerequisites

| id     | vault  | key      | windows    | bloom   | ledger       | target | match | verdict | reason | why                                                                                                          | state | today |
| ------ | ------ | -------- | ---------- | ------- | ------------ | ------ | ----- | ------- | ------ | ------------------------------------------------------------------------------------------------------------ | ----- | ----- |
| seal-1 | empty  |          |            |         |              |        |       | refuse  | seal   | An empty seal vault fails closed before scanning.                                                            | holds |       |
| seal-2 | intact | mismatch |            |         |              |        |       | refuse  | seal   | With an intact vault, a mismatched HMAC key fails closed.                                                    | holds |       |
| seal-3 | intact | valid    | incomplete |         |              |        |       | refuse  | seal   | With an intact vault and valid key, incomplete window hashes fail closed.                                    | holds |       |
| seal-4 | intact | valid    | complete   | corrupt |              |        |       | refuse  | seal   | With an intact vault, valid key, and complete windows, a corrupt Bloom index fails closed.                   | holds |       |
| seal-5 | intact | valid    | complete   | intact  | missing      |        |       | refuse  | seal   | With an intact vault, valid key, complete windows, and intact Bloom index, a missing ledger fails closed.    | holds |       |
| seal-6 | intact | valid    | complete   | intact  | exceeds_look |        |       | refuse  | look   | With an intact vault, valid key, complete windows, and intact Bloom index, an exhausted look ledger refuses. | holds |       |

## Target and match guards

| id      | vault  | key   | windows  | bloom  | ledger | target              | match        | verdict | reason       | why                                                                                                                            | state | today |
| ------- | ------ | ----- | -------- | ------ | ------ | ------------------- | ------------ | ------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------ | ----- | ----- |
| seal-7  | intact | valid | complete | intact | valid  | forbidden_path      |              | refuse  | path         | With intact vault, valid key, complete windows, intact Bloom index, and valid ledger, a forbidden target fails.                | holds |       |
| seal-8  | intact | valid | complete | intact | valid  | file                | file_digest  | refuse  | file_digest  | With intact vault, valid key, complete windows, intact Bloom index, and valid ledger, a file digest match refuses cleanly.     | holds |       |
| seal-9  | intact | valid | complete | intact | valid  | file \| text        | exact_hmac   | refuse  | exact_hmac   | With intact vault, valid key, complete windows, intact Bloom index, and valid ledger, an exact HMAC match refuses cleanly.     | holds |       |
| seal-10 | intact | valid | complete | intact | valid  | file \| text        | shingle_hmac | refuse  | shingle_hmac | With intact vault, valid key, complete windows, intact Bloom index, and valid ledger, a shingle HMAC match refuses cleanly.    | holds |       |
| seal-11 | intact | valid | complete | intact | valid  | file \| text        | entity_hmac  | refuse  | entity_hmac  | With intact vault, valid key, complete windows, intact Bloom index, and valid ledger, an entity HMAC match refuses cleanly.    | holds |       |
| seal-12 | intact | valid | complete | intact | valid  | dir \| file \| text | clear        | clean   | clean        | With intact vault, valid key, complete windows, intact Bloom index, and valid ledger, a clear directory, file, or text passes. | holds |       |
