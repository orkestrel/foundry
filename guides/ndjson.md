# NDJSON

> A stateful newline-delimited-JSON (NDJSON) stream parser: a self-contained handle
> that turns string chunks into the complete records decoded so far, skips a blank
> line, and refuses a malformed or non-record line unless `strict: false` skips it.

`parse(chunk)` scans `chunk` linearly using `indexOf('\n')` and buffers incomplete line
fragments across chunk boundaries without rescanning earlier text: every line terminated by
`\n` is parsed to a record, while any trailing partial segment stays buffered until its
closing `\n` arrives or `flush()` finishes the stream. Each complete line is trimmed with
`String.prototype.trim`, then filtered — a blank or whitespace-only line (including one whose
only content was a CRLF's trailing `\r`) is skipped — so only plain records come back. By
default the parser throws `NDJSONError` on invalid input: constructor and `createNDJSONParser`
calls throw `'OPTION'` when options fail validation; `parse` throws `'SYNTAX'` for non-string
chunks or malformed JSON, `'RECORD'` for valid JSON that is not a plain object, and `'LIMIT'`
when a line exceeds a configured `limit` in UTF-16 code units; `flush` throws `'SYNTAX'` or
`'RECORD'` (never `'LIMIT'` or `'OPTION'`). With `strict: false`, malformed or non-record lines
(including an unterminated line at `flush()`) increment `skipped` instead of throwing, while
non-string chunks and lines exceeding `limit` still throw. Only an unterminated line
exceeding `limit` enters discard state and drops input through the next `\n`, `flush()`, or
`clear()`. Every throwing `parse` call returns no records, drops any unread remainder of that
chunk while advancing the line counter for dropped `\n` separators, resets partial fragments
and discard state (entering discard state only when an unterminated line exceeds `limit`),
and preserves `skipped` and line numbers. `clear()` resets fragments, discard state, line counter, and
`skipped` so the handle can serve a fresh stream. Nothing else is wired in: no Emitter, no
server, HTTP, or agent coupling. Pair it with a streaming `TextDecoder` when reading a byte
stream — the decoder handles partial characters, the parser handles partial lines. Source:
[`src/core`](../src/core). Surfaced through the `@src/core` barrel.

## Surface

Create a parser and feed it chunks as they arrive; each `parse(chunk)`
returns the records completed so far, and a trailing partial line is held
for the next call:

```ts
import { createNDJSONParser } from '@orkestrel/ndjson'

const parser = createNDJSONParser()
parser.parse('{"a":1}\n{"b"') // [{ a: 1 }] - the second line is still partial
parser.parse(':2}\n') // [{ b: 2 }] - the split line reassembled
parser.clear() // drop any buffered partial - ready for a fresh stream
```

### Types

The exported type contracts, declared in [`types.ts`](../src/core/types.ts), follow:

| Name                    | Kind      | Signature                                     | Summary                                                                                                                                                                                                                                                                                                                                     |
| ----------------------- | --------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NDJSONParserInterface` | interface | `{ skipped, parse(), flush(), clear() }`      | Represents the stateful NDJSON (newline-delimited JSON) stream-parser contract a consumer holds — a `parse` that turns each string chunk into the complete records decoded so far, a `flush` that completes any held partial line at stream end, a `clear` that resets the parser for a fresh stream, and `skipped` tracking lenient drops. |
| `NDJSONParserOptions`   | interface | `{ strict?, limit? }`                         | Configures the parser `createNDJSONParser` builds and the `NDJSONParser` constructor accepts — `strict` selects refusal versus skipping of invalid lines, and `limit` caps buffered partial line length in UTF-16 code units.                                                                                                               |
| `NDJSONErrorCode`       | type      | `'SYNTAX' \| 'RECORD' \| 'LIMIT' \| 'OPTION'` | Names the machine-readable code an `NDJSONError` carries — `'SYNTAX'` for non-string chunks or malformed JSON, `'RECORD'` for non-record values, `'LIMIT'` for a line exceeding the configured `limit`, and `'OPTION'` for invalid parser options.                                                                                          |
| `NDJSONErrorOptions`    | interface | `{ code, context?, cause? }`                  | Carries structured metadata passed when constructing an `NDJSONError`.                                                                                                                                                                                                                                                                      |

Types a helper's parameter as `NDJSONParserInterface` and returns the records
its `parse` call completes:

```ts
import type { NDJSONParserInterface } from '@orkestrel/ndjson'

function feed(parser: NDJSONParserInterface, chunk: string): readonly Record<string, unknown>[] {
	return parser.parse(chunk)
}
```

### Constants

The frozen error constants from [`constants.ts`](../src/core/constants.ts) are listed in the table that follows:

| Name                 | Kind  | Signature                    | Summary                                                                              |
| -------------------- | ----- | ---------------------------- | ------------------------------------------------------------------------------------ |
| `NDJSON_ERROR_BRAND` | const | `unique symbol`              | Identifies branded `NDJSONError` instances across module formats and package copies. |
| `NDJSON_ERROR_CODES` | const | `readonly NDJSONErrorCode[]` | Lists the declared `NDJSONErrorCode` literals, frozen.                               |

### Validators

The runtime type guard from [`validators.ts`](../src/core/validators.ts) is summarized here:

| Name                | Kind  | Signature                | Summary                                                          |
| ------------------- | ----- | ------------------------ | ---------------------------------------------------------------- |
| `isNDJSONErrorCode` | const | `Guard<NDJSONErrorCode>` | Checks whether an unknown value is a declared `NDJSONErrorCode`. |

Checks whether a candidate code belongs to the declared error code union:

```ts
import { isNDJSONErrorCode } from '@orkestrel/ndjson'

isNDJSONErrorCode('LIMIT') // true
isNDJSONErrorCode('UNKNOWN') // false
```

### Errors

A parser or serializer throws an `NDJSONError` on refusal, and
`isNDJSONError` narrows a caught value to one:

| Name            | Kind     | Signature                                                           | Summary                                                                                                                  |
| --------------- | -------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `NDJSONError`   | class    | `new (message: string, options: NDJSONErrorOptions) => NDJSONError` | Represents a parser or serializer refusal carrying a machine-readable `NDJSONErrorCode` and optional structured context. |
| `isNDJSONError` | function | `(value: unknown) => value is NDJSONError`                          | Narrows an unknown caught value to an `NDJSONError`.                                                                     |

Catches the refusal of a truncated line and branches on its code:

```ts
import { createNDJSONParser, isNDJSONError } from '@orkestrel/ndjson'

const parser = createNDJSONParser()
try {
	parser.parse('{"a":\n')
} catch (error) {
	if (isNDJSONError(error)) error.code // 'SYNTAX'
}
```

`isNDJSONError` recognizes the own identity brand, declared `NDJSONErrorCode`, and
optional `context` across package copies and module formats. It accepts subclass instances
without requiring their name and refuses unbranded look-alikes, transparent proxies, objects
carrying only the brand, unknown codes, and non-object context values. The constructor stores
the error itself under `NDJSON_ERROR_BRAND` (`Symbol.for('@orkestrel/ndjson.NDJSONError')`) as
a non-enumerable, non-writable own property. Error messages are fixed per failure and quote
no text from the refused stream.

### Factories

The parser factory from [`factories.ts`](../src/core/factories.ts) is described next:

| Name                 | Kind     | Signature                                                  | Summary                                                                                                                                                                                                                                 |
| -------------------- | -------- | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `createNDJSONParser` | function | `(options?: NDJSONParserOptions) => NDJSONParserInterface` | Creates an NDJSON (newline-delimited JSON) stream parser and returns it as an `NDJSONParserInterface` — a fresh `NDJSONParser` holding isolated buffer state, so a caller holds the published interface contract rather than the class. |

#### Create a parser

Creates a parser through the factory and feeds it two complete lines, then a
line that completes only after its own newline arrives:

```ts
import { createNDJSONParser } from '@orkestrel/ndjson'

const parser = createNDJSONParser()
parser.parse('{"a":1}\n{"b":2}\n') // [{ a: 1 }, { b: 2 }]
parser.parse('{"c":3}') // [] — buffered until its trailing newline arrives
parser.parse('\n') // [{ c: 3 }]
```

#### Refuse a line

Refuses a non-record line by default, then shows that the refusal dropped the partial
line the same call carried:

```ts
import { createNDJSONParser, isNDJSONError } from '@orkestrel/ndjson'

const parser = createNDJSONParser()
parser.parse('{"a":1}\n\n') // [{ a: 1 }] - a blank line is skipped
try {
	parser.parse('[1,2]\n{"b"')
} catch (error) {
	if (isNDJSONError(error)) error.code // 'RECORD'
}
parser.parse('\n') // [] - the refusal dropped the partial line
parser.parse('{"b":2}\n') // [{ b: 2 }]
```

#### Create a lenient parser

Creates a parser that skips what the default refuses:

```ts
import { createNDJSONParser } from '@orkestrel/ndjson'

const parser = createNDJSONParser({ strict: false })
parser.parse('not json\n\n{"a":1}\n[1,2]\n') // [{ a: 1 }] - malformed, blank, and non-record lines skipped
```

### Parsers

The whole-string decoder from [`parsers.ts`](../src/core/parsers.ts) is documented here:

| Name          | Kind     | Signature                                                               | Summary                                                                                                                                                                            |
| ------------- | -------- | ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `parseNDJSON` | function | `(text: string) => ReadonlyArray<Record<string, unknown>> \| undefined` | Parses a complete NDJSON (newline-delimited JSON) string into an array of plain records, returning `undefined` when the input is empty or any non-blank line is not a JSON object. |

#### Parse whole NDJSON text

Parses a complete NDJSON string into plain records, returning `undefined` when empty or invalid:

```ts
import { parseNDJSON } from '@orkestrel/ndjson'

parseNDJSON('{"a":1}\n{"b":2}\n') // [{ a: 1 }, { b: 2 }]
parseNDJSON('{"a":1}') // [{ a: 1 }]
parseNDJSON('not json') // undefined
```

### Helpers

The line-splitting, predicate, and serializer exports from [`helpers.ts`](../src/core/helpers.ts) follow:

| Name                 | Kind     | Signature                                                               | Summary                                                                                                                                  |
| -------------------- | -------- | ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `extractNDJSONLines` | function | `(text: string) => readonly string[]`                                   | Splits complete NDJSON text on `\n`, trims whitespace on each line, and drops blank lines.                                               |
| `matchesNDJSON`      | function | `(text: string) => boolean`                                             | Checks whether a complete string holds at least two valid NDJSON (newline-delimited JSON) record lines and zero non-blank invalid lines. |
| `renderNDJSON`       | function | `(records: ReadonlyArray<Readonly<Record<string, unknown>>>) => string` | Serializes an array of plain records to `\n`-delimited NDJSON text.                                                                      |

#### Extract trimmed non-blank lines

Splits complete NDJSON text on newlines, trims each line, and drops empty lines:

```ts
import { extractNDJSONLines } from '@orkestrel/ndjson'

extractNDJSONLines('  {"a":1}\n\n{"b":2}\r\n') // ['{"a":1}', '{"b":2}']
extractNDJSONLines('   \n  ') // []
```

#### Match multi-line NDJSON text

Matches only when a string decodes to two or more NDJSON records:

```ts
import { matchesNDJSON } from '@orkestrel/ndjson'

matchesNDJSON('{"a":1}\n{"b":2}\n') // true
matchesNDJSON('{"a":1}') // false — single record requires at least two lines
matchesNDJSON('[1]\n[2]') // false — lines are arrays, not records
```

#### Serialize records to NDJSON

Serializes an array of plain records to newline-delimited JSON lines:

```ts
import { renderNDJSON } from '@orkestrel/ndjson'

renderNDJSON([{ a: 1 }, { b: 2 }]) // '{"a":1}\n{"b":2}\n'
renderNDJSON([]) // ''
```

### Classes

The stateful parser implementation exported from [`NDJSONParser.ts`](../src/core/NDJSONParser.ts) is listed here:

| Name           | Kind  | Signature                                                      | Summary                                                                                                                                                                                                                                                                         |
| -------------- | ----- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NDJSONParser` | class | `new (options?: NDJSONParserOptions) => NDJSONParserInterface` | Decodes an NDJSON (newline-delimited JSON) stream statefully, implementing `NDJSONParserInterface` with linear `indexOf('\n')` chunk scanning — each `parse` call returns complete records decoded so far and reassembles split partial lines after their closing `\n` arrives. |

## Methods

The public methods of `NDJSONParserInterface` — the class's full method
surface.

#### `NDJSONParserInterface`

The methods declared on `NDJSONParserInterface` are summarized in the table that follows:

| Method  | Returns                              | Summary                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------- | ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `parse` | `readonly Record<string, unknown>[]` | Appends `chunk` to the buffer and returns every complete `\n`-terminated line parsed to a record, refusing a malformed, non-record, or over-limit line unless configured behavior permits otherwise; any refusal returns no records, drops unread remainder text in `chunk` while advancing the line counter for dropped `\n` separators, resets held partial fragments (entering discard state when an unterminated line exceeds `limit`), and preserves `skipped` and the line counter. |
| `flush` | `readonly Record<string, unknown>[]` | Parses any remaining buffered partial line as a complete record, resets held buffer and discard state, and preserves `skipped` for caller inspection.                                                                                                                                                                                                                                                                                                                                     |
| `clear` | `void`                               | Resets held partial fragments, discard state, line counter, and `skipped`, leaving the handle ready for a fresh stream.                                                                                                                                                                                                                                                                                                                                                                   |

`parse` holds an unterminated line without bound when `limit` is omitted, or throws
`'LIMIT'` and discards through the next `\n` when a single line exceeds `limit` UTF-16 code
units. The example shows split-line reassembly and `clear()`:

```ts
import { NDJSONParser } from '@orkestrel/ndjson'

const parser = new NDJSONParser()
parser.parse('{"a":1}\n{"b"') // [{ a: 1 }] - the second line is still partial
parser.parse(':2}\n') // [{ b: 2 }] - the split line reassembled
parser.clear() // drop any buffered partial - ready for a fresh stream
parser.parse('{"c":3}\n') // [{ c: 3 }]
```

Bounded lenient parsing tracks skipped invalid lines and flushes trailing partial lines:

```ts
import { NDJSONParser } from '@orkestrel/ndjson'

const buffered = new NDJSONParser({ strict: false, limit: 32 })
buffered.parse('bad\n{"tail":1}') // []
buffered.skipped // 1
buffered.flush() // [{ tail: 1 }]
```

## Tests

The test files covering contract parity, runtime behavior, matrix checks, distribution, policy, and configuration follow:

- [`tests/guides.test.ts`](../tests/guides.test.ts) — the `## Surface` ↔ `src/core` bijection (value and type exports), the `NDJSONParserInterface` ↔ `NDJSONParser` method bijection, and the equality gate: every `Summary` cell against its declaration's description paragraph, the titled fences against the `@example` blocks of those titles, and the README pitch against this guide's tagline.
- [`tests/src/core/NDJSONParser.test.ts`](../tests/src/core/NDJSONParser.test.ts) — chunk-boundary reassembly, strict `'SYNTAX'` and `'RECORD'` refusals, lenient skipping and `skipped` counter, `limit` and `'LIMIT'` discard recovery, `flush()`, `clear()`, and line context.
- [`tests/src/core/validators.test.ts`](../tests/src/core/validators.test.ts) — `isNDJSONErrorCode` literal acceptance/refusal and frozen error constant checks.
- [`tests/src/core/factories.test.ts`](../tests/src/core/factories.test.ts) — `createNDJSONParser` isolated handles, `flush()`, `limit`, and `'OPTION'` refusal proofs.
- [`tests/src/core/parsers.test.ts`](../tests/src/core/parsers.test.ts) — `parseNDJSON` valid records, blank lines, and non-throwing `undefined` refusals.
- [`tests/src/core/helpers.test.ts`](../tests/src/core/helpers.test.ts) — `extractNDJSONLines` line splitting, `matchesNDJSON` multi-record checks, and `renderNDJSON` serialization and refusal checks.
- [`tests/src/core/errors.test.ts`](../tests/src/core/errors.test.ts) — `NDJSONError` options construction and `isNDJSONError` brand, code, and context checks.
- [`tests/src/core/integration.test.ts`](../tests/src/core/integration.test.ts) — `NDJSONParser` state-transition runtime parity and `StateScenario` proofs against `tests/fixtures/matrices/ndjson.md`.
- [`tests/tree.test.ts`](../tests/tree.test.ts) — transition matrix structural validation, completeness, reachability, grounded prose checks, and planted negative controls.
- [`tests/distribution.test.ts`](../tests/distribution.test.ts) — packed artifact exports, declarations, and cross-copy `NDJSONError` brand recognition.
- [`tests/policy.test.ts`](../tests/policy.test.ts) — repository coding law: source placement, exports, readonly contracts, syntax, and documentation prose.
- [`tests/config.test.ts`](../tests/config.test.ts) — workspace configuration aliases and projects, policy rules, and configuration helpers.

## See also

The repository contract and guides index follow:

- [`AGENTS.md`](../AGENTS.md) — the pointer to the `@orkestrel/scaffold` coding contract this package is written to.
- [`README.md`](README.md) — the guides index.
