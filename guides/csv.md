# CSV

> A types-first RFC 4180 CSV parser and renderer — a hand-written,
> single-pass tokenizer that turns CSV text into a typed `CSVTable`, and a
> stateful `CSV` workspace that wraps that table with query, rewrite,
> streaming, and export operations.

Parse first, then treat every read as a projection of the parsed table.
`parseCSV` runs a tokenizer phase — `scanRecords`, a character scanner
honoring quoting, escaping, and CRLF, LF, and CR line endings — then a
table-building phase of header mapping, ragged-row handling, and optional
whole-column type inference, and returns a `CSVParseResult` pairing the table
with any `CSVError`s collected along the way. The renderer, `renderCSV`, is a
separate downstream projection from a table (or plain row list) back to text;
it never assumes its input came from `parseCSV`. Every row is built with a
null prototype, so an untrusted header name (`__proto__`) can never reach
`Object.prototype`, and `renderCSV` sanitizes every field against CSV formula
injection by default. Batch `parseCSV` never throws on malformed data — a
`CSVError` (a machine-readable `code` plus `line` / `column` / `offset`) is
collected into the result's `errors` instead, unless `strict` is set, in which
case the first collected error throws immediately. On streaming `CSVParser`, a
non-string chunk throws `INVALID_OPTION`, exceeding `field.limit` (on data
records; comment lines skip `field.limit`) or `record.limit` (on all lines including comment
lines) throws `LIMIT_EXCEEDED` even when `strict` is `false`, and reaching positive `options.limit`
stops scanning cleanly so subsequent `parse` and `flush` calls return `[]` in both `strict: false`
and `strict: true` modes. An invalid option (`INVALID_OPTION`) always throws
— that is a programmer error, not a parse malformation. Requires Node
`>= 22.18.0`. Source:
[`src/core`](../src/core). Surfaced through the `@src/core` barrel.

## Surface

Parse a document with `createCSV`, infer its column types, and read the rows
as typed records:

```ts
import { createCSV } from '@orkestrel/csv'

const csv = createCSV('name,age\nAda,36\nGrace,85', { infer: true })
csv.rows // [{ name: 'Ada', age: 36 }, { name: 'Grace', age: 85 }]
```

### Types

The full parse/render/export shape, from [`types.ts`](../src/core/types.ts). An
interface's call-signature members are documented under
[`## Methods`](#methods).

| Name                    | Kind      | Signature                                                                                                                                                                                                                                                                                               | Summary                                                                                                                                                                                                             |
| ----------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CSVRow`                | type      | `Record<string, unknown>`                                                                                                                                                                                                                                                                               | Represents a CSV row — a plain record of column values keyed by column name.                                                                                                                                        |
| `CSVTable`              | interface | `{ columns, rows }`                                                                                                                                                                                                                                                                                     | Represents a parsed CSV table — the typed rows plus the column order they were parsed (or declared) in.                                                                                                             |
| `RawField`              | interface | `{ value, quoted }`                                                                                                                                                                                                                                                                                     | Represents one raw parsed field — the value exactly as it appeared in a record, before type inference or column mapping, plus whether it was quoted in the source.                                                  |
| `Position`              | interface | `{ offset, line, column }`                                                                                                                                                                                                                                                                              | Represents a cursor position in a parsed source text — relative to the input after byte-order-mark removal.                                                                                                         |
| `RawRecord`             | interface | `{ fields, start }`                                                                                                                                                                                                                                                                                     | Represents one raw parsed record — its ordered `RawField`s plus where the record begins in the source, before header mapping.                                                                                       |
| `FieldScan`             | interface | `{ field, next, errors }`                                                                                                                                                                                                                                                                               | Represents one scanned field — a single `RawField` the tokenizer produced, the `Position` immediately after it, and any malformations found while scanning it.                                                      |
| `RecordScan`            | interface | `{ record, next, errors }`                                                                                                                                                                                                                                                                              | Represents one scanned record — a single `RawRecord` the tokenizer produced, the `Position` immediately after it, and any malformations found while scanning it.                                                    |
| `HeaderResult`          | interface | `{ columns, body, errors }`                                                                                                                                                                                                                                                                             | Represents the result of resolving a header record — the disambiguated column names, the remaining body records, and any header-related errors.                                                                     |
| `RowResult`             | interface | `{ row?, error? }`                                                                                                                                                                                                                                                                                      | Represents the result of building one `RawRecord` into a typed `CSVRow` — the row, the error that excluded it, or both when `ParseOptions.ragged` is `'collect'`.                                                   |
| `RecordsResult`         | interface | `{ records, errors }`                                                                                                                                                                                                                                                                                   | Represents the result of the record-splitting phase — every `RawRecord` the tokenizer produced plus any `CSVError`s collected along the way.                                                                        |
| `CSVParseResult`        | interface | `{ table, errors }`                                                                                                                                                                                                                                                                                     | Represents the result of a full parse — the assembled `CSVTable` plus any `CSVError`s collected along the way.                                                                                                      |
| `EscapeStyle`           | type      | `'double' \| 'backslash'`                                                                                                                                                                                                                                                                               | Names how an embedded quote character is escaped inside a quoted field.                                                                                                                                             |
| `QuoteStyle`            | type      | `'minimal' \| 'always' \| 'nonnumeric'`                                                                                                                                                                                                                                                                 | Names the renderer's quoting policy — which fields get wrapped in quotes.                                                                                                                                           |
| `RaggedPolicy`          | type      | `'collect' \| 'pad' \| 'error'`                                                                                                                                                                                                                                                                         | Names how the parser treats a record whose field count does not match the header.                                                                                                                                   |
| `ColumnType`            | type      | `'text' \| 'integer' \| 'real' \| 'boolean' \| 'json' \| 'blob'`                                                                                                                                                                                                                                        | Names a portable storage type for a column — the same literal set `@orkestrel/database` declares as `ColumnStorage` (never imported), so a CSV column map and a database table schema stay drop-in interchangeable. |
| `Columns`               | type      | `Readonly<Record<string, ContractShape>>`                                                                                                                                                                                                                                                               | Represents a CSV's declared columns — a map of column name to its value `ContractShape`.                                                                                                                            |
| `ParseOptions`          | interface | `{ delimiter?, quote?, escape?, header?, comment?, blanks?, trim?, ragged?, infer?, limit?, strict? }`                                                                                                                                                                                                  | Represents the options for parsing CSV text into a `CSVTable`.                                                                                                                                                      |
| `ResolvedParseOptions`  | type      | `Required<Omit<ParseOptions, 'comment'>> & Pick<ParseOptions, 'comment'>`                                                                                                                                                                                                                               | Represents the fully-resolved parse configuration every tokenizer and table-building helper takes — `ParseOptions` with every member defaulted except `comment`, which has no default and stays optional.           |
| `RenderOptions`         | interface | `{ delimiter?, quote?, escape?, newline?, header?, columns?, quotes?, blank?, sanitize?, bom? }`                                                                                                                                                                                                        | Represents the options for rendering a `CSVTable` (or row list) back to CSV text.                                                                                                                                   |
| `ResolvedRenderOptions` | type      | `Required<Omit<RenderOptions, 'columns'>> & Pick<RenderOptions, 'columns'>`                                                                                                                                                                                                                             | Represents the fully-resolved render configuration every quoting and rendering helper takes — `RenderOptions` with every member defaulted except `columns`, which has no default and stays optional.                |
| `ExportOptions`         | interface | `{ key?, columns? }`                                                                                                                                                                                                                                                                                    | Represents the options for `CSVInterface.export`.                                                                                                                                                                   |
| `TableExport`           | interface | `{ key, columns, schema }`                                                                                                                                                                                                                                                                              | Represents a CSV's portable definition, produced by `CSVInterface.export` — the unit of schema exchange across environments.                                                                                        |
| `CSVErrorCode`          | type      | `'UNTERMINATED_QUOTE' \| 'BAD_QUOTE' \| 'RAGGED_ROW' \| 'DUPLICATE_HEADER' \| 'EMPTY_HEADER' \| 'LIMIT_EXCEEDED' \| 'INVALID_OPTION'`                                                                                                                                                                   | Names a machine-readable `CSVError` code.                                                                                                                                                                           |
| `CSVInterface`          | interface | `{ table, rows, errors, find(), filter(), map(), reduce(), stream(), toJSON(), export() }`                                                                                                                                                                                                              | Represents a parsed, queryable CSV document — the typed `CSVTable` plus the query, rewrite, and export operations over it.                                                                                          |
| `CSVErrorOptions`       | interface | `{ code, location?, context?, cause? }`                                                                                                                                                                                                                                                                 | Configures a `CSVError` instance.                                                                                                                                                                                   |
| `CSVParserState`        | type      | `'idle' \| 'commentHead' \| 'comment' \| 'fieldStart' \| 'unquoted' \| 'quoted' \| 'quotedEscape' \| 'quoteClose' \| 'discardingCommentHead' \| 'discardingComment' \| 'discardingFieldStart' \| 'discarding' \| 'discardingQuoted' \| 'discardingQuotedEscape' \| 'discardingQuoteClose' \| 'stopped'` | Names the explicit framing state of a streaming `CSVParserInterface`.                                                                                                                                               |
| `CSVParserOptions`      | interface | `{ field?, record? }`                                                                                                                                                                                                                                                                                   | Configures a stateful streaming `CSVParserInterface`.                                                                                                                                                               |
| `CSVParserInterface`    | interface | `{ state, columns, errors, parse(), flush(), clear() }`                                                                                                                                                                                                                                                 | Decodes chunked CSV text incrementally into `CSVRow` records without materializing the full stream.                                                                                                                 |
| `CSVWriterInterface`    | interface | `{ columns, write(), clear() }`                                                                                                                                                                                                                                                                         | Encodes `CSVRow` batches incrementally using `RenderOptions`.                                                                                                                                                       |
| `TableColumnDomain`     | type      | `'empty' \| 'boolean' \| 'integer' \| 'real' \| 'quantity' \| 'date' \| 'enum' \| 'identifier' \| 'text'`                                                                                                                                                                                               | Names the inferred semantic value domain for one profiled CSV column.                                                                                                                                               |
| `TableColumnProfile`    | interface | `{ index, name, domain, count, nulls, distinct, unique, unit?, scale?, min?, max?, sum? }`                                                                                                                                                                                                              | Summarizes exact statistics, cardinality, and inferred domain for one table column.                                                                                                                                 |
| `TableDependency`       | interface | `{ left, right }`                                                                                                                                                                                                                                                                                       | Records one unary functional dependency where `left` determines `right` across all rows.                                                                                                                            |
| `TableSubtotal`         | interface | `{ row, column, start, end, sum, scale }`                                                                                                                                                                                                                                                               | Records one detected summary row whose numeric cell equals the exact `bigint` sum of prior rows.                                                                                                                    |
| `TableProfile`          | interface | `{ rows, columns, keys, dependencies, subtotals }`                                                                                                                                                                                                                                                      | Summarizes column domains, primary-key candidates, unary dependencies, and subtotal rows.                                                                                                                           |

### Errors

From [`errors.ts`](../src/core/errors.ts). An invalid option, non-string chunk,
or buffer limit overflow always throws a `CSVError`; a parse-time malformation is
collected into a result's `errors` unless `strict` is set.

| Name         | Kind     | Signature                                                     | Summary                                                                                                                                                         |
| ------------ | -------- | ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CSVError`   | class    | `new (message: string, options: CSVErrorOptions) => CSVError` | Represents an error surfaced by the CSV layer — either thrown for a programmer error / `strict`-mode parse failure, or collected into a result's `errors` list. |
| `isCSVError` | function | `(value: unknown) => value is CSVError`                       | Narrows an unknown caught value to a `CSVError`.                                                                                                                |

### Constants

Centralized, frozen data the parser/renderer draw their defaults and
canonical patterns from, from [`constants.ts`](../src/core/constants.ts).

| Name                        | Kind  | Signature                                                                                                                            | Summary                                                                                                                                                                                                                                                                                                   |
| --------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CSV_ERROR_BRAND`           | const | `unique symbol`                                                                                                                      | Identifies branded `CSVError` instances across copies of this package.                                                                                                                                                                                                                                    |
| `CSV_ERROR_CODES`           | const | `readonly ["UNTERMINATED_QUOTE", "BAD_QUOTE", "RAGGED_ROW", "DUPLICATE_HEADER", "EMPTY_HEADER", "LIMIT_EXCEEDED", "INVALID_OPTION"]` | Lists every machine-readable `CSVErrorCode` emitted across this package.                                                                                                                                                                                                                                  |
| `DEFAULT_PARSE_OPTIONS`     | const | `Required<Omit<ParseOptions, 'comment'>>`                                                                                            | Holds the resolved default `ParseOptions` (everything but `comment`, which has no default) — what `parseCSV` uses for any option left unspecified: `{ delimiter: ',', quote: '"', escape: 'double', header: true, blanks: true, trim: false, ragged: 'collect', infer: false, limit: 0, strict: false }`. |
| `DEFAULT_RENDER_OPTIONS`    | const | `Required<Omit<RenderOptions, 'columns'>>`                                                                                           | Holds the resolved default `RenderOptions` (everything but `columns`, which has no default) — what `renderCSV` uses for any option left unspecified: `{ delimiter: ',', quote: '"', escape: 'double', newline: '\r\n', header: true, quotes: 'minimal', blank: '', sanitize: true, bom: false }`.         |
| `SANITIZE_PREFIXES`         | const | `readonly string[]`                                                                                                                  | Lists the leading characters the OWASP CSV-injection guard treats as formula-triggering — a field starting with any of these (exempting plain signed numbers such as `-5` and `+5`) is prefixed with a protective `'` when `RenderOptions.sanitize` is `true`.                                            |
| `POSITIONAL_COLUMN_PREFIX`  | const | `"column"`                                                                                                                           | Names the prefix used for positional columns (`column1`, `column2`, …) when `ParseOptions.header` is `false`, or a header field is empty — 1-based, `'column'`.                                                                                                                                           |
| `SANITIZE_ESCAPE`           | const | `"'"`                                                                                                                                | Names the protective prefix `sanitizeField` prepends to a field starting with a formula-triggering character (the OWASP CSV-injection guidance), `"'"`.                                                                                                                                                   |
| `SUFFIX_SEPARATOR`          | const | `"_"`                                                                                                                                | Names the separator between a disambiguated column name and its collision counter (`name` → `name_2`, `name_3`, …) — see `uniqueName`, `'_'`.                                                                                                                                                             |
| `CANONICAL_INTEGER_PATTERN` | const | `RegExp`                                                                                                                             | Matches a canonical integer only — an optional leading `-`, no leading zeros (except the bare digit `0`), digits only. No `+` sign, no whitespace.                                                                                                                                                        |
| `REAL_PATTERN`              | const | `RegExp`                                                                                                                             | Matches a canonical decimal only — an optional leading `-`, an integer part with no leading zeros (except the bare digit `0`), an optional `.` followed by at least one digit. No scientific notation, no `NaN` / `Infinity`, no decimal comma, no trailing dot.                                          |
| `NUMERIC_PATTERN`           | const | `RegExp`                                                                                                                             | Matches what the renderer treats as a plain number for the `'nonnumeric'` `QuoteStyle` and the sanitize `+` / `-` exemption — like `REAL_PATTERN` but also allowing a leading `+`.                                                                                                                        |
| `BOOLEAN_TRUE`              | const | `"true"`                                                                                                                             | Names the canonical serialized form of the boolean `true` — the string `'true'`.                                                                                                                                                                                                                          |
| `BOOLEAN_FALSE`             | const | `"false"`                                                                                                                            | Names the canonical serialized form of the boolean `false` — the string `'false'`.                                                                                                                                                                                                                        |
| `MAX_ERRORS`                | const | `100`                                                                                                                                | Sets the maximum number of `CSVError`s collected into a parse result, `100` — after the limit is reached, error collection stops (earlier records already parsed are kept, later malformations are silently no longer recorded).                                                                          |
| `TABLE_DATE_PATTERN`        | const | `RegExp`                                                                                                                             | Matches strict ISO calendar date strings (`YYYY-MM-DD`) inspected by `inferTableProfile`.                                                                                                                                                                                                                 |
| `TABLE_SUBTOTAL_PATTERN`    | const | `RegExp`                                                                                                                             | Matches summary row labels (`Total`, `Subtotal`, `Grand Total`) inspected by `inferTableProfile`.                                                                                                                                                                                                         |
| `TABLE_PROFILE_ENUM_LIMIT`  | const | `16`                                                                                                                                 | Sets the maximum distinct cardinality classified as `'enum'` by `inferTableProfile`.                                                                                                                                                                                                                      |

### Helpers

Pure, total, zero-dependency leaves from
[`helpers.ts`](../src/core/helpers.ts) — the option resolvers, the
hand-written tokenizer and table builders `parsers.ts` composes, and the
rendering projections callers reach for directly. Every function is
unit-testable in isolation.

| Name                      | Kind     | Signature                                                                                                                                               | Summary                                                                                                                                                                                                                                      |
| ------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `assertValidSeparators`   | function | `(delimiter: string, quote: string) => void`                                                                                                            | Validates a delimiter / quote pair shared by both `resolveParseOptions` and `resolveRenderOptions` — each must be exactly one character, they must differ, and neither may be CR, LF, or the BOM character.                                  |
| `refuseCSVOption`         | function | `(fault: OptionFault, door: string) => CSVError`                                                                                                        | Translates an `@orkestrel/contract` `OptionFault` into a coded `CSVError`.                                                                                                                                                                   |
| `resolveParseOptions`     | function | `(options?: ParseOptions) => ResolvedParseOptions`                                                                                                      | Merges `options` over `DEFAULT_PARSE_OPTIONS` into a fully-resolved parse configuration.                                                                                                                                                     |
| `resolveRenderOptions`    | function | `(options?: RenderOptions) => ResolvedRenderOptions`                                                                                                    | Merges `options` over `DEFAULT_RENDER_OPTIONS` into a fully-resolved render configuration.                                                                                                                                                   |
| `uniqueName`              | function | `(name: string, taken: ReadonlySet<string>) => string`                                                                                                  | Disambiguates a single column name against the names already taken — the collision leaf `uniqueColumns` composes over an entire header.                                                                                                      |
| `uniqueColumns`           | function | `(names: readonly string[]) => readonly string[]`                                                                                                       | Disambiguates a header's column names deterministically — an empty (or whitespace-only) name becomes positional, and a name that repeats an earlier kept name is suffixed `_2`, `_3`, … until unique.                                        |
| `sanitizeField`           | function | `(field: string) => string`                                                                                                                             | Guards a field against CSV/spreadsheet formula injection (the OWASP CSV-injection guidance) — a field starting with a formula-triggering character is prefixed with a protective `SANITIZE_ESCAPE`.                                          |
| `serializeCell`           | function | `(value: unknown, blank: string) => string`                                                                                                             | Serializes one cell value to its rendered text — the renderer's stringify leaf, applied before sanitize/quote.                                                                                                                               |
| `deriveColumns`           | function | `(rows: readonly CSVRow[]) => readonly string[]`                                                                                                        | Derives a column order from a plain row list — the first-seen union of every row's keys, in encounter order.                                                                                                                                 |
| `buildHeaderCSVRow`       | function | `(columns: readonly string[]) => CSVRow`                                                                                                                | Builds a null-prototype header `CSVRow` mapping every column name to itself.                                                                                                                                                                 |
| `needsQuote`              | function | `(field: string, options: ResolvedRenderOptions) => boolean`                                                                                            | Checks `field` against the correctness floor every `QuoteStyle` policy respects — a field containing the delimiter, the quote character, CR, or LF must ALWAYS be quoted regardless of policy.                                               |
| `wrapQuoted`              | function | `(field: string, options: ResolvedRenderOptions) => string`                                                                                             | Wraps `field` in quotes, escaping per `options.escape` — the shared quote-and-escape step every quoting policy applies after deciding `field` needs quoting; it IS the `'always'` `QuoteStyle` as well (every field quoted unconditionally). |
| `quoteMinimal`            | function | `(field: string, options: ResolvedRenderOptions) => string`                                                                                             | Implements the `'minimal'` `QuoteStyle` — quotes a field only when `needsQuote` requires it.                                                                                                                                                 |
| `quoteNonnumeric`         | function | `(field: string, options: ResolvedRenderOptions) => string`                                                                                             | Implements the `'nonnumeric'` `QuoteStyle` — quotes every field whose value is not a plain number (or that `needsQuote` requires regardless).                                                                                                |
| `renderRecord`            | function | `(row: CSVRow, columns: readonly string[], options: ResolvedRenderOptions, quote: (field: string, options: ResolvedRenderOptions) => string) => string` | Renders one row to one delimited line — serializes every column's cell, optionally sanitizes it, then applies the given quoting policy.                                                                                                      |
| `quoteStyleToPolicy`      | function | `(quotes: ResolvedRenderOptions['quotes']) => (field: string, options: ResolvedRenderOptions) => string`                                                | Selects the quoting-policy function for a resolved `options.quotes`.                                                                                                                                                                         |
| `renderCSV`               | function | `(input: CSVTable \| readonly CSVRow[], options?: RenderOptions) => string`                                                                             | Renders a `CSVTable` (or a plain row list) to CSV text.                                                                                                                                                                                      |
| `advancePosition`         | function | `(position: Position, count?: number) => Position`                                                                                                      | Advances a `Position` by `count` NON-line-break characters.                                                                                                                                                                                  |
| `matchesCSVBreakCode`     | function | `(code: number) => boolean`                                                                                                                             | Checks whether a UTF-16 code unit represents CR (`13`) or LF (`10`).                                                                                                                                                                         |
| `matchesCSVFieldEndCode`  | function | `(code: number, delimiterCode: number) => boolean`                                                                                                      | Checks whether a UTF-16 code unit terminates a CSV field (delimiter, CR, or LF).                                                                                                                                                             |
| `matchesCSVSpaces`        | function | `(text: string, start: number, end: number) => boolean`                                                                                                 | Checks whether `text` holds only ASCII spaces or horizontal tabs over `[start, end)`.                                                                                                                                                        |
| `trimCSVSpaces`           | function | `(value: string) => string`                                                                                                                             | Strips leading and trailing ASCII spaces (`0x20`) and tabs (`0x09`) from `value`.                                                                                                                                                            |
| `matchesBlankCSVRecord`   | function | `(fields: readonly RawField[]) => boolean`                                                                                                              | Reports whether a raw field list represents an empty unquoted blank record.                                                                                                                                                                  |
| `matchesBreakChar`        | function | `(char: string) => boolean`                                                                                                                             | Checks whether `char` starts a record separator (CR or LF).                                                                                                                                                                                  |
| `scanBreak`               | function | `(source: string, position: Position) => Position \| undefined`                                                                                         | Consumes exactly one line break (CRLF, bare LF, or bare CR) at `position` — a CRLF pair counts as ONE break.                                                                                                                                 |
| `scanCommentLine`         | function | `(source: string, position: Position, options: ResolvedParseOptions) => Position \| undefined`                                                          | Consumes a comment line at `position`, when `options.comment` names one starting there — through the end of that line INCLUDING its break (or end-of-input).                                                                                 |
| `scanUnquoted`            | function | `(source: string, position: Position, options: ResolvedParseOptions) => FieldScan`                                                                      | Scans one unquoted field starting at `position` — content runs until the delimiter, a line break, or end-of-input.                                                                                                                           |
| `scanQuoted`              | function | `(source: string, position: Position, options: ResolvedParseOptions) => FieldScan`                                                                      | Scans one quoted field starting at `position` — `position` must be AT the opening quote character.                                                                                                                                           |
| `scanField`               | function | `(source: string, position: Position, options: ResolvedParseOptions) => FieldScan`                                                                      | Scans one field at `position` — dispatches to `scanQuoted` when the character there is `options.quote`, else `scanUnquoted`.                                                                                                                 |
| `scanRecord`              | function | `(source: string, position: Position, options: ResolvedParseOptions) => RecordScan`                                                                     | Scans one full record at `position` — fields separated by `options.delimiter`, ending at a break (consumed through `scanBreak`) or end-of-input.                                                                                             |
| `scanRecords`             | function | `(input: string, options?: ParseOptions) => RecordsResult`                                                                                              | Splits `input` into raw, un-mapped `RawRecord`s — the tokenizer phase beneath `parseCSV`.                                                                                                                                                    |
| `deriveHeader`            | function | `(records: readonly RawRecord[], options: ResolvedParseOptions) => HeaderResult`                                                                        | Resolves a table's header from its raw records — disambiguates the first record's names when `options.header` is `true`, or generates positional names sized to the widest record otherwise.                                                 |
| `buildRow`                | function | `(record: RawRecord, columns: readonly string[], options: ResolvedParseOptions) => RowResult`                                                           | Builds one `RawRecord` into one null-prototype `CSVRow`, padding or truncating to `columns.length` per `options.ragged`.                                                                                                                     |
| `matchesCSVBooleanColumn` | function | `(cells: readonly string[]) => boolean`                                                                                                                 | Checks whether every non-empty string cell holds canonical `'true'` or `'false'`.                                                                                                                                                            |
| `matchesCSVNumericColumn` | function | `(cells: readonly string[]) => boolean`                                                                                                                 | Checks whether every non-empty string cell holds a canonical safe integer or real decimal.                                                                                                                                                   |
| `matchesCSV`              | function | `(text: string) => boolean`                                                                                                                             | Checks whether `text` looks like a valid, headered CSV document rather than prose, JSON, HTML, Markdown, or malformed delimited text.                                                                                                        |

### Inferers

Whole-column type inference from
[`inferers.ts`](../src/core/inferers.ts) — reads the raw cell text a column
holds, rules which `ColumnType` it carries, and applies that ruling cell by
cell.

| Name                | Kind     | Signature                                                                    | Summary                                                                                                                                                                                                                                                                                        |
| ------------------- | -------- | ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `inferColumnType`   | function | `(values: readonly string[]) => ColumnType`                                  | Infers a whole column's `ColumnType` conservatively from its raw string values — never `'json'` or `'blob'` (those require an explicit `Columns` declaration). Empty-string cells are ignored entirely (they neither confirm nor demote a type); a column with no non-empty cells is `'text'`. |
| `coerceInferred`    | function | `(value: string, type: ColumnType) => unknown`                               | Coerces one string cell to `type`'s typed representation — the exhaustive per-cell dispatch `inferRows` applies after a column's type is known.                                                                                                                                                |
| `inferRows`         | function | `(rows: readonly CSVRow[], columns: readonly string[]) => readonly CSVRow[]` | Applies whole-column type inference to a built row set — per column, infers its `ColumnType` from its string cells, then coerces every cell of that type through `coerceInferred`.                                                                                                             |
| `inferTableProfile` | function | `(table: CSVTable) => TableProfile`                                          | Profiles a parsed `CSVTable` in one column-indexed pass, inferring semantic domains, exact `bigint` numeric summaries, single-column unique keys, unary functional dependencies, and exact subtotal or grand-total summary rows.                                                               |

### Parsers

The coercers, from [`parsers.ts`](../src/core/parsers.ts) — the `parseCSV`
entry point, which composes the `helpers.ts` tokenizer, the `helpers.ts` table
builders, and the `inferers.ts` column inference into a `CSVParseResult`, plus
the flat cell coercers that inference dispatches to.

| Name               | Kind     | Signature                                                   | Summary                                                                                                                                                                               |
| ------------------ | -------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `parseCSV`         | function | `(input: string, options?: ParseOptions) => CSVParseResult` | Parses `input` into a typed `CSVParseResult` — header mapping, ragged-row handling, and optional type inference on top of `scanRecords`, `deriveHeader`, `buildRow`, and `inferRows`. |
| `parseIntegerCell` | function | `(value: string) => number \| undefined`                    | Parses a raw cell string into a canonical integer — `undefined` for anything else (leading zeros, decimals, out-of-safe-range magnitude, non-numeric text).                           |
| `parseReal`        | function | `(value: string) => number \| undefined`                    | Parses a raw cell string into a canonical decimal (or integer) — `undefined` for anything else.                                                                                       |
| `parseBooleanCell` | function | `(value: string) => boolean \| undefined`                   | Parses a raw cell string into a strict boolean — `undefined` for anything other than the exact canonical forms.                                                                       |

### Shapers

Declarative `ContractShape` values (from `@orkestrel/contract`), from
[`shapers.ts`](../src/core/shapers.ts) — one shape compiles into a guard,
coercing parser, JSON Schema, and seeded generator. `deriveShapes` builds a
whole `Columns` map of them from a table's own cell values.

| Name              | Kind     | Signature                                                                                                                                                                                                                                                                                                       | Summary                                                                                                                                                                                                                              |
| ----------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `columnTypeShape` | function | `(type: ColumnType) => ContractShape`                                                                                                                                                                                                                                                                           | Returns the `ContractShape` a `ColumnType`'s values must satisfy.                                                                                                                                                                    |
| `csvTableShape`   | const    | `import("@orkestrel/contract").ObjectShape<{ columns: import("@orkestrel/contract").ArrayShape<import("@orkestrel/contract").StringShape>; rows: import("@orkestrel/contract").ArrayShape<import("@orkestrel/contract").ObjectShape<Record<never, never>, import("@orkestrel/contract").JSONShape>>; }, false>` | Represents the `ContractShape` of a `CSVTable`'s JSON-serializable projection — an ordered `columns` list of strings plus `rows`, each an open record of JSON values.                                                                |
| `deriveShapes`    | function | `(table: CSVTable) => Columns`                                                                                                                                                                                                                                                                                  | Derives one `ContractShape` per table column from that column's cell values across all rows (excluding `undefined`/empty-string cells) — the schema-inference leaf behind `CSVInterface.export` when no explicit `Columns` is given. |

### Validators

Guards from [`validators.ts`](../src/core/validators.ts) — total, never
throw, return `false` for any off-shape input.

| Name               | Kind  | Signature             | Summary                                                                                                                                         |
| ------------------ | ----- | --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `isCSVTable`       | const | `Guard<CSVTable>`     | Determines whether an arbitrary value is a valid `CSVTable` — an array of column names plus an array of `CSVRow`s with no extra top-level keys. |
| `isColumnType`     | const | `Guard<ColumnType>`   | Determines whether a value is a valid `ColumnType` literal.                                                                                     |
| `isCSVErrorCode`   | const | `Guard<CSVErrorCode>` | Determines whether a value is a valid `CSVErrorCode` literal.                                                                                   |
| `isCSVEscapeStyle` | const | `Guard<EscapeStyle>`  | Determines whether a value is a valid `EscapeStyle` literal.                                                                                    |

### Classes

The implementing classes of `CSVInterface`, `CSVParserInterface`, and
`CSVWriterInterface`, from [`CSV.ts`](../src/core/CSV.ts),
[`CSVParser.ts`](../src/core/CSVParser.ts), and
[`CSVWriter.ts`](../src/core/CSVWriter.ts):

| Name        | Kind  | Signature                                                                 | Summary                                                                                                                                                                               |
| ----------- | ----- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CSV`       | class | `new (input: string \| CSVTable, options?: ParseOptions) => CSVInterface` | Wraps a typed `CSVTable` with the query (`find` / `filter` / `reduce`), rewrite (`map`), streaming, and export operations `CSVInterface` declares.                                    |
| `CSVParser` | class | `new (options?: CSVParserOptions) => CSVParserInterface`                  | Decodes chunked CSV text incrementally, implementing `CSVParserInterface` with an explicit `CSVParserState` machine, bounded trailing-record buffering, and linear unquoted scanning. |
| `CSVWriter` | class | `new (options?: RenderOptions) => CSVWriterInterface`                     | Serializes `CSVRow` batches incrementally, implementing `CSVWriterInterface`.                                                                                                         |

### `CSV`

A `CSV` is constructed from a CSV `string` (which runs `parseCSV`) or from an
already-parsed `CSVTable` (adopted AS-IS, not re-validated — `errors` is empty
in that case). It exposes its parsed state through the `readonly table`,
`readonly rows`, and `readonly errors` members, and it is immutable: `map`
never mutates the stored table, it returns a new `CSV`. See
[`## Methods`](#methods) for its public call-signature surface.

### Factories

From [`factories.ts`](../src/core/factories.ts).

| Name                  | Kind     | Signature                                                             | Summary                                                                                                                                                      |
| --------------------- | -------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `createCSV`           | function | `(input: string \| CSVTable, options?: ParseOptions) => CSVInterface` | Creates a working `CSVInterface` from a CSV string or an already-parsed `CSVTable`.                                                                          |
| `createCSVParser`     | function | `(options?: CSVParserOptions) => CSVParserInterface`                  | Creates an isolated streaming `CSVParserInterface` handle.                                                                                                   |
| `createCSVWriter`     | function | `(options?: RenderOptions) => CSVWriterInterface`                     | Creates an isolated stateful `CSVWriterInterface` handle.                                                                                                    |
| `createTableContract` | function | `(columns: Columns) => ContractInterface<CSVRow>`                     | Compiles a `Columns` map into a `ContractInterface` for a `CSVRow` — a guard, coercing parser, JSON Schema, and seeded generator from one shape declaration. |

## Methods

The public methods of `CSVInterface`, `CSVParserInterface`, and
`CSVWriterInterface`, keyed by each backticked name.

#### `CSVInterface`

| Method   | Returns                  | Summary                                                                                                                                                                                                                                           |
| -------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `find`   | `CSVRow \| undefined`    | Finds the first row matching `predicate`, called with each row and its index in table order.                                                                                                                                                      |
| `filter` | `readonly CSVRow[]`      | Collects every row matching `predicate`, called with each row and its index in table order.                                                                                                                                                       |
| `map`    | `CSVInterface`           | Rewrites every row (copy-on-write) and returns a new `CSVInterface`, never mutating this one.                                                                                                                                                     |
| `reduce` | `T`                      | Folds the rows, in table order, into an accumulator through `callback`.                                                                                                                                                                           |
| `stream` | `ReadableStream<CSVRow>` | Returns a web-standard `ReadableStream` over the table's rows (source order) — a lazy, pull-based, backpressure-respecting source that enqueues one row per `pull`. A fresh, independently-replayable stream every call; never mutates the table. |
| `toJSON` | `CSVTable`               | Returns the stored `CSVTable` — the JSON-serializable projection.                                                                                                                                                                                 |
| `export` | `TableExport`            | Produces a portable `TableExport` for moving this CSV's schema elsewhere.                                                                                                                                                                         |

#### `CSVParserInterface`

| Method  | Returns             | Summary                                                                                         |
| ------- | ------------------- | ----------------------------------------------------------------------------------------------- |
| `parse` | `readonly CSVRow[]` | Decodes complete CSV records carried in `chunk` and buffers any incomplete trailing record.     |
| `flush` | `readonly CSVRow[]` | Finalizes any trailing unterminated record at stream end and resets buffer state.               |
| `clear` | `void`              | Clears buffered fragments, resolved columns, counters, and collected errors for a fresh stream. |

#### `CSVWriterInterface`

| Method  | Returns  | Summary                                                                                                                                                                                 |
| ------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `write` | `string` | Serializes `rows` to CSV text, emitting any configured BOM and header line on the first non-empty batch, fixing inferred columns on that batch, and ending every record with `newline`. |
| `clear` | `void`   | Resets header/BOM emission state and inferred columns for a fresh output stream.                                                                                                        |

## RFC 4180 and dialects

`parseCSV` / `scanRecords` honor the RFC 4180 grammar — quoted fields, an
embedded delimiter/quote/newline inside a quoted field, and doubled quotes as
the escape convention — while accepting the common real-world dialect
variants: `\r\n`, bare `\n`, and bare `\r` line endings are all recognized (a
CRLF pair counts as one line break), and a mix of them within the same
document is handled record-by-record. A single leading UTF-8 byte-order-mark,
the `BOM` constant `@orkestrel/codec` exports, is always stripped before
scanning, regardless of `options`, and `renderCSV` prepends the same `BOM`
when `RenderOptions.bom` is `true`. `delimiter`,
`quote`, and `escape` (`'double'` doubles an embedded quote, `'backslash'`
prefixes it) are all caller-configurable knobs, validated by
`assertValidSeparators` (each exactly one character, distinct from each
other, and never CR, LF, or `BOM`). Tab-separated output is a `renderCSV` dialect,
not a separate parser: call `renderCSV` with `delimiter: '\t'`.

## Total parsing and the error model

`isCSVError` recognizes the error's own identity brand, declared code, and
optional location and context members across package copies. It accepts subclass
instances without requiring an exact name and refuses transparent proxies,
unbranded look-alikes, and plain objects carrying only the brand.

`parseCSV` never throws on malformed DATA — every malformation (an
unterminated quote, a bad quote placement, a ragged row, a duplicate or
empty header, the record limit) is collected as a `CSVError` into the
result's `errors` list, capped at `MAX_ERRORS` (further malformations past
the cap are silently no longer recorded; scanning still continues). Each
`CSVError` carries a machine-readable `code` (a `CSVErrorCode`) plus, for a
parse-time malformation, the 1-based `line`/`column` and 0-based `offset`
into the (post-BOM) source, with `column` and `offset` measured in UTF-16
code units. Setting `strict: true` flips this to throw-on-
first-error: the first collected error throws immediately instead of being
returned. An invalid OPTION (`INVALID_OPTION` — a malformed delimiter/quote
pair, an empty or CR/LF-containing `comment`, a negative `limit`, a bad `newline`) is always a
thrown programmer error, never collected, regardless of `strict`. A ragged
row — a record whose field count does not match the header — is handled per
`RaggedPolicy`: `'collect'` pads/truncates the row AND records
`RAGGED_ROW`; `'pad'` does the same silently (no error recorded); `'error'`
excludes the row entirely (still recording `RAGGED_ROW`). A duplicate or
empty header name is deterministically renamed through `uniqueColumns` (a repeat
gets a `_2`, `_3`, … suffix; a blank name becomes positional) so the table
always has a full, unique column list even when the header itself was
malformed.

## Security

Every parsed row is built with `Object.create(null)` — a null-prototype
object — so an untrusted header name (`__proto__`, `constructor`, `prototype`)
becomes a plain OWN property on the row that can never reach
`Object.prototype`; there is no prototype-pollution path through a CSV
header, even on malformed input. On the render side, `renderCSV` guards against
CSV/spreadsheet formula injection (the OWASP CSV-injection guidance): a field
whose first character is one of `SANITIZE_PREFIXES` (`=`, `+`, `-`, `@`, tab,
CR, LF) is prefixed with a protective `'` when `RenderOptions.sanitize` is
`true` (the default) — EXCEPT a `+`/`-`-led field that is a plain signed
number (`NUMERIC_PATTERN`), which is left untouched so legitimate numeric
data round-trips unmodified. This is a known, intentionally-scoped mitigation
— it defends against the ASCII formula-trigger characters the OWASP guidance
names, not against homoglyph or zero-width-character evasion (a lookalike `＝`
or a zero-width-joined `=` does not match `SANITIZE_PREFIXES`); that class of
evasion is out of scope for this layer.

## Conservative inference

Type inference (`ParseOptions.infer`) is OFF by default — every field parses
as a `string` unless a caller opts in. When enabled, `inferColumnType`
decides a type for a WHOLE column at the same time (never per-cell), so a column with
even one non-conforming value stays `'text'` entirely. Several common traps
stay text deliberately: a leading-zero numeral (`'007'`) fails
`CANONICAL_INTEGER_PATTERN` (which permits no leading zeros beyond a bare `0`) and so
never infers as a number — a phone number or zip code is preserved verbatim;
scientific notation (`'1e5'`) and `NaN`/`Infinity` are not matched by either
numeric pattern and stay text; a value outside `Number.isSafeInteger` range
stays text even though its digits match `CANONICAL_INTEGER_PATTERN`; a date string and
a decimal-comma number (`'3,14'`) both fail both numeric patterns and stay
text. The two numeric outcomes split on whether any cell carries a fractional
part: all-integer cells infer `'integer'`, any decimal cell present promotes
the WHOLE column to `'real'`. `inferColumnType` never infers `'json'` or
`'blob'` — those require an explicit `Columns` declaration naming the shape.

## Database interop without dependency

A `CSVRow` is `Record<string, unknown>` — a plain record any database `Table`'s
`set`/`add` primitives can accept directly, with no adapter layer and no
runtime dependency on `@orkestrel/database` (this package never imports it).
`CSVInterface.toJSON` returns the stored `CSVTable` — the JSON-serializable
seam a CSV round-trips through when crossing a process boundary or a
`JSON.stringify` call. `CSVInterface.export` produces a `TableExport` —
`{ key, columns, schema }`. `@orkestrel/database` declares
`TableDefinition { primary, columns, schema }`: this package's `Columns` map
is structurally identical to that package's `ColumnMap`, and `schema` is the
same JSON Schema `@orkestrel/contract` compiles from it. The two name the key
column differently — `key` here, `primary` there. The interop is structural:
no import crosses the package boundary in either direction.

## Streaming boundary

`CSVInterface.stream` returns a web-standard `ReadableStream<CSVRow>` — a post-parse
row stream over an already-built `CSVTable` enqueuing one parsed row per `pull`.
For incremental text-chunk ingestion and batch output without materializing an entire
document, construct `createCSVParser` (`CSVParser`) and `createCSVWriter` (`CSVWriter`):

- `CSVParserOptions` inherits every `ParseOptions` member except `infer` (passing `infer` throws
  `INVALID_OPTION`) and adds UTF-16 `field.limit` and `record.limit` ceilings.
- `CSVParser.parse(chunk)` throws `CSVError('INVALID_OPTION')` on a non-string chunk without
  mutating buffered state, throws `CSVError('LIMIT_EXCEEDED')` on `field.limit` (data records only;
  comment lines skip `field.limit`) or `record.limit` (all lines including comment lines) overflow
  even when `strict` is `false`, and throws on `strict: true` token, header, record limit, or
  ragged-row faults in stream order during `parse` or `flush`. Calling `flush()` also throws
  `CSVError('LIMIT_EXCEEDED')` even when `strict` is `false` if a trailing partial comment prefix
  replays past `field.limit`. When `parse` throws before
  `'stopped'`, rows decoded earlier in that call are not returned and remaining text in that chunk
  is discarded while tracking data quote/escape/break framing or raw comment framing across chunks
  until the next unquoted record break. Reaching positive `options.limit` stops scanning in both
  `strict: false` and `strict: true` modes so subsequent `parse` and `flush` calls return `[]`. With
  `header: false`, the first non-omitted record fixes `column1..columnN` immediately (`parseCSV`
  instead sizes positional columns from the widest record).
- `CSVWriter.write(rows)` returns `''` for `[]`, emits any configured BOM and header line on the
  first non-empty batch, fixes inferred columns from that batch (ignoring unknown keys on later
  batches), ends every emitted record with `newline`, and throws `CSVError('INVALID_OPTION')`
  without mutating writer state on non-array, sparse, non-record, proxy-trap (`length`,
  `ownKeys`, slot getters), or throwing-getter rows.

## Patterns

Each feature has a compact, runnable example.

### Parse and query

Parses a small CSV string with inference, then reads and filters its rows:

```ts
import { createCSV } from '@orkestrel/csv'

const csv = createCSV('name,age\nAda,36\nGrace,85', { infer: true })
csv.table // { columns: ['name', 'age'], rows: [{ name: 'Ada', age: 36 }, { name: 'Grace', age: 85 }] }

const ada = csv.find((row) => row.name === 'Ada') // CSVRow | undefined
const adults = csv.filter((row) => Number(row.age) >= 40) // readonly CSVRow[]
```

### Rewrite with `map`, then render back

Rewrites every row through `map`, then renders the new table back to CSV text:

```ts
import { createCSV } from '@orkestrel/csv'
import { renderCSV } from '@orkestrel/csv'

const csv = createCSV('name,age\nAda,36', { infer: true })
const older = csv.map((row) => ({ ...row, age: Number(row.age) + 1 }))

renderCSV(older.toJSON()) // 'name,age\r\nAda,37'
```

Each `map` call returns a NEW `CSVInterface` — the original `csv` is never
mutated.

### Reduce into an accumulator

Folds every row into a running total through `reduce`:

```ts
import { createCSV } from '@orkestrel/csv'

const csv = createCSV('amount\n10\n20\n30', { infer: true })

const total = csv.reduce<number>((sum, row) => sum + Number(row.amount), 0) // 60
```

### Streaming rows

Drains the table through `stream` as a web-standard `ReadableStream`:

```ts
import { createCSV } from '@orkestrel/csv'

const csv = createCSV('a\n1\n2\n3')

const reader = csv.stream().getReader()
const values: string[] = []
for (let result = await reader.read(); !result.done; result = await reader.read()) {
	values.push(String(result.value.a))
}
// values: ['1', '2', '3']
```

### Handling errors without `strict`

Collects a ragged-row malformation into `errors` instead of throwing:

```ts
import { createCSV, isCSVError } from '@orkestrel/csv'

const csv = createCSV('a,b\n1,2,3') // ragged row — collected, not thrown
csv.errors.length > 0 // true
for (const error of csv.errors) {
	if (isCSVError(error)) console.warn(error.code, error.line)
}
```

### `strict` mode throws the first error

Throws the first collected error immediately when `strict` is set:

```ts
import { createCSV, isCSVError } from '@orkestrel/csv'

try {
	createCSV('a,b\n1,2,3', { strict: true })
} catch (error) {
	if (isCSVError(error)) error.code // 'RAGGED_ROW'
}
```

### Exporting a portable schema

Exports the parsed table's inferred schema as a portable `TableExport`:

```ts
import { createCSV } from '@orkestrel/csv'

const csv = createCSV('id,name\n1,Ada\n2,Grace', { infer: true })
const table = csv.export() // { key: 'id', columns: {...}, schema: {...} }
table.schema // a JSON Schema describing every column
```

### Contract-backed row validation

Compiles a `Columns` map into a `ContractInterface` and validates a row against it:

```ts
import { createTableContract, columnTypeShape } from '@orkestrel/csv'

const contract = createTableContract({
	id: columnTypeShape('integer'),
	name: columnTypeShape('text'),
})
contract.is({ id: 1, name: 'Ada' }) // true
contract.is({ id: 'x', name: 'Ada' }) // false
```

### Guarding an adopted table

Guards an unknown value before adopting it as a `CSVTable`:

```ts
import { createCSV, isCSVTable } from '@orkestrel/csv'

function adopt(candidate: unknown) {
	if (!isCSVTable(candidate)) return undefined // total guard - never throws
	return createCSV(candidate) // adopted AS-IS, not re-parsed
}
```

### Stream CSV chunks incrementally

Decodes chunked CSV text without buffering the whole stream:

```ts
import { createCSVParser } from '@orkestrel/csv'

const parser = createCSVParser()
parser.parse('name,age\nAda,') // []
parser.parse('36\n') // [{ name: 'Ada', age: '36' }]
parser.flush() // []
parser.clear() // reset buffered state for a fresh stream
```

### Write CSV batches incrementally

Serializes row batches incrementally while emitting any BOM and header on the first non-empty batch:

```ts
import { createCSVWriter } from '@orkestrel/csv'

const writer = createCSVWriter()
writer.write([{ name: 'Ada', age: 36 }]) // 'name,age\r\nAda,36\r\n'
writer.clear() // reset header and BOM emission state
```

### Tokenizer leaves directly

Calls the tokenizer, helper guards, and inference leaves directly, without going through `parseCSV`:

```ts
import {
	buildHeaderCSVRow,
	coerceInferred,
	matchesBlankCSVRecord,
	matchesBreakChar,
	matchesCSVBooleanColumn,
	matchesCSVBreakCode,
	matchesCSVFieldEndCode,
	matchesCSVNumericColumn,
	matchesCSVSpaces,
	refuseCSVOption,
	resolveParseOptions,
	scanField,
	trimCSVSpaces,
} from '@orkestrel/csv'
import { defaultOption, isString, resolveOptions } from '@orkestrel/contract'

matchesBreakChar('\n') // true
matchesBreakChar('a') // false
matchesCSVBreakCode(10) // true
matchesCSVFieldEndCode(44, 44) // true
matchesCSVSpaces('  \t', 0, 3) // true
trimCSVSpaces(' Ada ') // 'Ada'
matchesBlankCSVRecord([{ value: '', quoted: false }]) // true
buildHeaderCSVRow(['a', 'b']) // { a: 'a', b: 'b' }
matchesCSVBooleanColumn(['true', 'false']) // true
matchesCSVNumericColumn(['1', '2.5']) // true
refuseCSVOption({ key: 'quote', reason: 'invalid', path: ['quote'] }, 'CSVParser').code // 'INVALID_OPTION'
resolveOptions(
	{},
	{ delimiter: defaultOption(isString, ',') },
	{ door: 'CSVParser', refuse: (f) => refuseCSVOption(f, 'CSVParser') },
) // { delimiter: ',' }

const scan = scanField('ab,c', { offset: 0, line: 1, column: 1 }, resolveParseOptions())
scan.field // { value: 'ab', quoted: false }

coerceInferred('42', 'integer') // 42
```

### Profile a parsed table

Profiles column domains, unique key candidates, unary dependencies, and exact subtotal rows:

```ts
import { inferTableProfile, parseCSV } from '@orkestrel/csv'

const profile = inferTableProfile(parseCSV('id,amount\n1,$10.00\n2,$20.00').table)
profile.keys // [0]
profile.columns[1]?.domain // 'quantity'
```

## Tests

- [`tests/guides.test.ts`](../tests/guides.test.ts) — the `## Surface` ↔
  `src/core` bijection (value and type exports), all three behavioral interface ↔
  implementation method bijections (`CSVInterface`, `CSVParserInterface`,
  `CSVWriterInterface`), and the equality gate: every `Summary` cell against its
  declaration's description paragraph, the titled `Parse and query` fence
  against the `@example` block of that title (pinned so the titled pair cannot
  be retired silently), and the README pitch against this guide's tagline. It
  also runs the flagship fences and asserts the values their comments claim.
- [`tests/distribution.test.ts`](../tests/distribution.test.ts) — packed
  artifact verification and `isCSVError` cross-copy brand checks across dual
  `import` / `require` loads, subclasses, unbranded look-alikes, and proxies.
- [`tests/src/core/CSV.test.ts`](../tests/src/core/CSV.test.ts) —
  construction from a string vs. an adopted table, `find`/`filter`/`reduce`,
  and `map` copy-on-write behavior.
- [`tests/src/core/CSVParser.test.ts`](../tests/src/core/CSVParser.test.ts) —
  streaming chunk-cut equivalence, positional columns (`header: false`),
  `ParseOptions.limit`, `field.limit` / `record.limit` bounds, `flush()`, and
  `clear()`.
- [`tests/src/core/CSVWriter.test.ts`](../tests/src/core/CSVWriter.test.ts) —
  multi-batch BOM/header emission, quoting and backslash escapes, sanitization,
  `clear()`, atomicity on failing rows, and round-trips through `CSVParser`.
- [`tests/src/core/errors.test.ts`](../tests/src/core/errors.test.ts) —
  `CSVErrorOptions` construction and `isCSVError` guard checks.
- [`tests/src/core/factories.test.ts`](../tests/src/core/factories.test.ts) —
  `createCSV`, `createCSVParser`, `createCSVWriter`, and `createTableContract`
  handle isolation and validation.
- [`tests/src/core/helpers.test.ts`](../tests/src/core/helpers.test.ts) —
  separator validation and option resolution (incl. `INVALID_OPTION`
  throws), column disambiguation, sanitization, cell serialization, the
  quoting policies, `renderCSV` including its
  tab-delimiter dialect, the tokenizer and table-builder leaves
  (`advancePosition` through `buildRow`), `matches*` predicates, and
  `matchesCSV` heuristics.
- [`tests/src/core/inferers.test.ts`](../tests/src/core/inferers.test.ts) —
  `inferColumnType` against the classic inference traps, `coerceInferred`
  dispatch per `ColumnType`, and `inferRows` copy-on-write.
- [`tests/src/core/parsers.test.ts`](../tests/src/core/parsers.test.ts) —
  the flat cell coercers and `parseCSV`, incl. ragged-row policies, header
  handling, and `strict`-mode throwing.
- [`tests/src/core/shapers.test.ts`](../tests/src/core/shapers.test.ts) —
  `columnTypeShape` per `ColumnType`, `csvTableShape` structural validation,
  and `deriveShapes` column derivation.
- [`tests/src/core/validators.test.ts`](../tests/src/core/validators.test.ts) —
  `isCSVTable`, `isColumnType`, `isCSVErrorCode`, and `isCSVEscapeStyle` soundness
  on well-formed and off-shape input, incl. `isCSVTable` leniency-lock cases
  against `csvTableShape`.
- [`tests/tree.test.ts`](../tests/tree.test.ts) — Markdown decision-matrix
  proofs for `tests/fixtures/matrices/csv.md` and
  `tests/fixtures/matrices/stream.md` (`scanMatrixTransitions`,
  `scanMatrixCases`, `scanMatrixIdle`, `scanMatrixSilent`, and planted negative
  controls).
- [`tests/src/core/integration.test.ts`](../tests/src/core/integration.test.ts) —
  public-API composition across `CSVParser`, `CSVWriter`, `CSV`, `parseCSV`,
  `renderCSV`, and `createTableContract`.

## See also

- [`guide.md`](guide.md) — the mirrored guide for `@orkestrel/guide`, the
  devDependency powering this repo's guides-parity test suite.
- [`contract.md`](contract.md) — the mirrored guide for `@orkestrel/contract`,
  this package's runtime dependency for shapes, guards, and compiled
  contracts.
- [`README.md`](README.md) — the guides index.
