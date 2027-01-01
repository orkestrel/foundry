# Intake

> Synchronous fail-closed front-door intake gate for closed JSON contracts, text formats, and binary payloads.

[`Intake`](../src/core/intakes/Intake.ts) admits untrusted text or binary payloads through explicit
versioned envelopes, per-call channel declarations, or unambiguous single-match discovery across
closed contracts, text formats, and binary container matchers. Every malformed, conflicting,
unrecognized, or ambiguous input leaves through `passthrough` without throwing; only calling
`admit` after `destroy` raises `IntakeError` with code `DESTROYED`.

This package publishes core through `@orkestrel/intake`; its source is [`src/core`](../src/core).

## Surface

### Types

From [`types.ts`](../src/core/types.ts).

| Name                        | Kind      | Signature                                                                       | Summary                                                                                                      |
| --------------------------- | --------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `IntakeChannel`             | type      | `(typeof INTAKE_CHANNELS)[number]`                                              | Identifies the channel that settled or enriched an admitted payload.                                         |
| `IntakeOutcome`             | type      | `(typeof INTAKE_OUTCOMES)[number]`                                              | Identifies the top-level disposition returned by `IntakeInterface.admit`.                                    |
| `IntakeReason`              | type      | `(typeof INTAKE_REASONS)[number]`                                               | Identifies why an unadmitted payload exited through `passthrough`.                                           |
| `IntakeErrorCode`           | type      | `(typeof INTAKE_ERROR_CODES)[number]`                                           | Identifies the machine-readable failure code carried by `IntakeError`.                                       |
| `IntakeErrorContext`        | type      | `Readonly<Record<string, unknown>>`                                             | Describes optional structured metadata attached to an `IntakeError`.                                         |
| `IntakeErrorOptions`        | interface | `{ code, context?, cause? }`                                                    | Describes construction options accepted by `IntakeError`.                                                    |
| `IntakeDecoderFunction`     | type      | `(text: string) => Uint8Array \| undefined`                                     | Decodes an encoded string payload into raw bytes or returns `undefined` on invalid text.                     |
| `IntakeCheckFunction`       | type      | `(value: unknown) => boolean`                                                   | Evaluates optional semantic admissibility after structural contract admission succeeds.                      |
| `IntakeParseFunction`       | type      | `(text: string) => unknown`                                                     | Coerces a raw string into a typed structure or returns `undefined` when off-format.                          |
| `IntakeMatchFunction`       | type      | `(bytes: Uint8Array) => boolean`                                                | Tests whether raw bytes match a container signature.                                                         |
| `IntakeBinaryParseFunction` | type      | `(bytes: Uint8Array) => unknown`                                                | Parses matched container bytes into a structured value or returns `undefined` on refusal.                    |
| `IntakeContract`            | interface | `{ name, contract, check? }`                                                    | Describes a registered closed contract entry for structured JSON admission.                                  |
| `IntakeFormat`              | interface | `{ name, parse, discover? }`                                                    | Describes a registered text format parser entry for declared or discoverable syntax admission.               |
| `IntakeBinary`              | interface | `{ name, match, parse? }`                                                       | Describes a registered binary container matcher and optional parser for byte admission.                      |
| `IntakeContractEnvelope`    | interface | `{ intake, contract, value }`                                                   | Describes an explicit intake envelope targeting a registered contract by name.                               |
| `IntakeFormatEnvelope`      | interface | `{ intake, format, text, codec? }`                                              | Describes an explicit intake envelope targeting a registered format or coded binary by name.                 |
| `IntakeEnvelope`            | type      | `IntakeContractEnvelope \| IntakeFormatEnvelope`                                | Unions explicit intake declaration envelopes across contract and format variants.                            |
| `IntakeOptions`             | interface | `{ contracts?, formats?, binaries?, codecs? }`                                  | Describes configuration options accepted by `Intake` and `createIntake`.                                     |
| `IntakeAdmitOptions`        | interface | `{ contract?, format?, binary? }`                                               | Describes per-call explicit channel declaration options passed to `IntakeInterface.admit`.                   |
| `IntakeSettledResult`       | interface | `{ outcome, via, name, value }`                                                 | Describes the result when an explicit declaration was admitted whole.                                        |
| `IntakeEnrichedResult`      | interface | `{ outcome, via, name, value }`                                                 | Describes the result when an undeclared input uniquely matched one contract, binary, or discoverable format. |
| `IntakeUnrecognizedResult`  | interface | `{ outcome, reason, input }`                                                    | Describes a passthrough outcome when no registered contract, binary, or format matched.                      |
| `IntakeAmbiguousResult`     | interface | `{ outcome, reason, input, candidates }`                                        | Describes a passthrough outcome when two or more undeclared candidates matched.                              |
| `IntakeRefusedResult`       | interface | `{ outcome, reason, input, via?, name?, faults? }`                              | Describes a passthrough outcome when an explicit declaration or check failed admission.                      |
| `IntakePassthroughResult`   | type      | `IntakeUnrecognizedResult \| IntakeAmbiguousResult \| IntakeRefusedResult`      | Unions passthrough outcomes preserving exact input identity and refusal diagnostics.                         |
| `IntakeResult`              | type      | `IntakeSettledResult \| IntakeEnrichedResult \| IntakePassthroughResult`        | Unions all synchronous admission outcomes returned by `IntakeInterface.admit`.                               |
| `IntakeInterface`           | interface | `{ destroyed, contracts, formats, binaries, admit(), destroy() }`               | Defines the synchronous fail-closed multi-contract and multi-format intake gate.                             |
| `PatternEntry`              | interface | `{ id, pattern }`                                                               | Describes one named pattern entry compiled into a `PatternMatcherInterface`.                                 |
| `PatternMatch`              | interface | `{ id, start, end, pattern }`                                                   | Describes one matched pattern occurrence with UTF-16 code-unit offsets into scanned text.                    |
| `PatternMatcherOptions`     | interface | `{ boundary?, longest? }`                                                       | Configures boundary and overlap selection on a `PatternMatcherInterface`.                                    |
| `PatternMatcherInterface`   | interface | `{ count, scan() }`                                                             | Scans UTF-8 text synchronously against compiled patterns in linear pass time.                                |
| `JSONEnvelopeRepairOptions` | interface | `{ close? }`                                                                    | Configures optional bracket closure in `repairJSONEnvelope`.                                                 |
| `JSONEnvelopeRepairResult`  | interface | `{ text, repaired, edits }`                                                     | Describes the deterministic output of `repairJSONEnvelope`.                                                  |
| `TextVectorizerInterface`   | interface | `{ dimension, encode(), coverage?() }`                                          | Encodes text into a fixed-width signed `Int8Array` embedding for lexical and semantic search.                |
| `StaticVectorizerHeader`    | interface | `{ version, words, dimension, lexiconBytes, flags }`                            | Describes the validated little-endian header of an `OSV1` static vectorizer binary buffer.                   |
| `StaticVectorizerInterface` | interface | `{ words, encode(), coverage() }`                                               | Encodes text into quantized `Int8Array` vectors from a frozen whole-word `OSV1` embedding table.             |
| `BM25FScoreInput`           | interface | `{ terms, zones, counts, lengths, averages, documents, frequencies, weights? }` | Supplies fielded term counts, lengths, averages, and document frequencies for `computeBM25FScore`.           |
| `FormattedNumberOptions`    | interface | `{ parentheses?, scales?, grouped?, units? }`                                   | Configures explicit admission rules for `parseFormattedNumber`.                                              |
| `FormattedNumber`           | interface | `{ mantissa, scale, unit?, percent, negative }`                                 | Represents a formatted numeric cell decoded into exact base-10 integer mantissa and non-negative scale.      |
| `FuzzyLexiconOptions`       | interface | `{ distance?, prefix?, limit?, folded? }`                                       | Configures construction of a SymSpell and Damerau-Levenshtein `FuzzyLexiconInterface`.                       |
| `FuzzyLexiconMatch`         | interface | `{ entry, distance, exact }`                                                    | Describes one ranked hit returned by `FuzzyLexiconInterface.match`.                                          |
| `FuzzyLexiconInterface`     | interface | `{ count, match() }`                                                            | Matches noisy tokens against a frozen lexicon with strict digit-mismatch veto.                               |
| `DiverseCandidate`          | interface | `{ value, score, vector, text }`                                                | Pairs one candidate payload with its relevance score, embedding vector, and measured text.                   |
| `DiverseOptions`            | interface | `{ budget, lambda?, limit?, measure? }`                                         | Configures token-budgeted Maximal Marginal Relevance selection in `collectDiverse`.                          |
| `BudgetPreviewOptions`      | interface | `{ budget, query?, measure?, entries?, depth? }`                                | Configures query-ranked breadth-first JSON budgeting in `buildBudgetPreview`.                                |

### Constants

From [`constants.ts`](../src/core/constants.ts).

| Name                                | Kind  | Signature                                                 | Summary                                                                                        |
| ----------------------------------- | ----- | --------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `INTAKE_VERSION`                    | const | `1`                                                       | Identifies the fixed wire version stamped on structured `@orkestrel/intake` envelopes.         |
| `INTAKE_CHANNELS`                   | const | `readonly ["contract", "format", "binary"]`               | Lists the admission channels supported by `@orkestrel/intake`.                                 |
| `INTAKE_OUTCOMES`                   | const | `readonly ["settled", "enriched", "passthrough"]`         | Lists the outcomes returned by `IntakeInterface.admit`.                                        |
| `INTAKE_REASONS`                    | const | `readonly ["unrecognized", "ambiguous", "refused"]`       | Lists the refusal reasons carried by an `IntakePassthroughResult`.                             |
| `INTAKE_ERROR_CODES`                | const | `readonly ["ARGUMENT", "DUPLICATE", "OPEN", "DESTROYED"]` | Lists the machine-readable error codes raised by `IntakeError`.                                |
| `INTAKE_ERROR_BRAND`                | const | `unique symbol`                                           | Holds the internal identity symbol stamping genuine `IntakeError` instances.                   |
| `PATTERN_BYTE_ALPHABET`             | const | `256`                                                     | Counts the distinct raw UTF-8 byte values compressed into active matcher classes.              |
| `JSON_REPAIR_STACK_CAPACITY`        | const | `64`                                                      | Sets the initial `Uint8Array` delimiter-stack capacity used by `repairJSONEnvelope`.           |
| `PATTERN_WORD_PATTERN`              | const | `RegExp`                                                  | Matches Unicode letters, digits, and underscore for non-ASCII word-boundary checks.            |
| `TEXT_SKETCH_KERNEL_VERSION`        | const | `1`                                                       | Identifies the frozen hash and sketch layout version for the stateless text kernel.            |
| `TEXT_SEARCH_DIMENSION`             | const | `256`                                                     | Holds the default width in signed int8 slots for character-hash search sketches.               |
| `TEXT_SEARCH_ZONE_WEIGHTS`          | const | `Readonly<Record<string, number>>`                        | Holds the default BM25F field weights applied to standard search zones.                        |
| `TEXT_SEARCH_STOPWORDS`             | const | `readonly string[]`                                       | Lists common stopwords excluded from lexical query coverage calculations.                      |
| `FORMATTED_NUMBER_SCALES`           | const | `Readonly<Record<string, number>>`                        | Maps uppercase magnitude suffix letters to base-10 exponent shifts in `parseFormattedNumber`.  |
| `FORMATTED_NUMBER_CURRENCY_SYMBOLS` | const | `readonly string[]`                                       | Lists single-character currency symbols accepted by `parseFormattedNumber`.                    |
| `FUZZY_LEXICON_DISTANCE`            | const | `2`                                                       | Sets the default maximum Damerau-Levenshtein distance indexed by `FuzzyLexicon`.               |
| `FUZZY_LEXICON_PREFIX`              | const | `7`                                                       | Sets the default maximum prefix length indexed for SymSpell deletions in `FuzzyLexicon`.       |
| `FUZZY_LEXICON_LIMIT`               | const | `5`                                                       | Sets the default maximum ranked match count returned by `FuzzyLexicon.match`.                  |
| `STATIC_VECTORIZER_MAGIC`           | const | `827741007`                                               | Identifies the little-endian `OSV1` magic header (`'O','S','V','1'`).                          |
| `STATIC_VECTORIZER_VERSION`         | const | `1`                                                       | Identifies the supported `OSV1` static vectorizer binary layout version.                       |
| `STATIC_VECTORIZER_HEADER_BYTES`    | const | `24`                                                      | Counts the fixed header bytes at the start of an `OSV1` static vectorizer buffer.              |
| `SECURITY_FOLD_CONFUSABLES`         | const | `Readonly<Record<string, string>>`                        | Maps common Cyrillic and Greek homoglyphs to lowercase ASCII letters for `foldSecurityText`.   |
| `SECURITY_FOLD_IGNORABLE_PATTERN`   | const | `RegExp`                                                  | Matches control, format, and default-ignorable code points folded by `foldSecurityText`.       |
| `SECURITY_FOLD_DELIMITER_PATTERN`   | const | `RegExp`                                                  | Matches split delimiters replaced with spaces by `foldSecurityText`, excluding underscore `_`. |

### Errors

From [`errors.ts`](../src/core/errors.ts).

| Name            | Kind     | Signature                                                           | Summary                                                                                          |
| --------------- | -------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `IntakeError`   | class    | `new (message: string, options: IntakeErrorOptions) => IntakeError` | Reports an `@orkestrel/intake` configuration or lifecycle failure under a machine-readable code. |
| `isIntakeError` | function | `(value: unknown) => value is IntakeError`                          | Narrows an unknown caught value to an `IntakeError`.                                             |

### Validators

From [`validators.ts`](../src/core/validators.ts).

| Name                          | Kind     | Signature                                                | Summary                                                                                         |
| ----------------------------- | -------- | -------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `isIntakeChannel`             | function | `(value: unknown) => value is IntakeChannel`             | Checks whether an unknown value names a supported `@orkestrel/intake` channel.                  |
| `isIntakeOutcome`             | function | `(value: unknown) => value is IntakeOutcome`             | Checks whether an unknown value names an admission outcome returned by `IntakeInterface.admit`. |
| `isIntakeReason`              | function | `(value: unknown) => value is IntakeReason`              | Checks whether an unknown value names a passthrough refusal or routing reason.                  |
| `isIntakeAdmitOptions`        | function | `(value: unknown) => value is IntakeAdmitOptions`        | Validates whether an unknown value conforms to `IntakeAdmitOptions`.                            |
| `isIntakeContractEnvelope`    | function | `(value: unknown) => value is IntakeContractEnvelope`    | Validates whether an unknown value matches `IntakeContractEnvelope`.                            |
| `isIntakeFormatEnvelope`      | function | `(value: unknown) => value is IntakeFormatEnvelope`      | Validates whether an unknown value matches `IntakeFormatEnvelope`.                              |
| `isIntakeEnvelope`            | function | `(value: unknown) => value is IntakeEnvelope`            | Validates whether an unknown value matches either `IntakeEnvelope` variant.                     |
| `isPatternEntry`              | function | `(value: unknown) => value is PatternEntry`              | Validates whether an unknown value conforms to `PatternEntry`.                                  |
| `isPatternMatcherOptions`     | function | `(value: unknown) => value is PatternMatcherOptions`     | Validates whether an unknown value conforms to `PatternMatcherOptions`.                         |
| `isJSONEnvelopeRepairOptions` | function | `(value: unknown) => value is JSONEnvelopeRepairOptions` | Validates whether an unknown value conforms to `JSONEnvelopeRepairOptions`.                     |
| `extractDigitSignature`       | function | `(text: string) => string`                               | Extracts canonical pipe-delimited digit-run signatures for digit-mismatch vetoes.               |
| `matchesDigitSequence`        | function | `(left: string, right: string) => boolean`               | Checks whether two strings share the exact same ordered sequence of digit runs.                 |
| `isFormattedNumberOptions`    | function | `(value: unknown) => value is FormattedNumberOptions`    | Validates whether an unknown value conforms to `FormattedNumberOptions`.                        |
| `isStaticVectorizer`          | function | `(value: unknown) => value is StaticVectorizerInterface` | Checks whether an unknown value conforms structurally to `StaticVectorizerInterface`.           |

### Shapers

From [`shapers.ts`](../src/core/shapers.ts).

| Name                          | Kind  | Signature                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Summary                                                           |
| ----------------------------- | ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `intakeContractEnvelopeShape` | const | `import("@orkestrel/contract").ObjectShape<{ intake: import("@orkestrel/contract").LiteralShape<readonly [1]>; contract: import("@orkestrel/contract").StringShape; value: import("@orkestrel/contract").UnionShape<readonly [import("@orkestrel/contract").RawShape, import("@orkestrel/contract").UndefinedShape]>; }, false>`                                                                                                                                                                                                                                                                                                                                                                                  | Builds the closed object shape matching `IntakeContractEnvelope`. |
| `intakeFormatEnvelopeShape`   | const | `import("@orkestrel/contract").ObjectShape<{ intake: import("@orkestrel/contract").LiteralShape<readonly [1]>; format: import("@orkestrel/contract").StringShape; text: import("@orkestrel/contract").StringShape; codec: import("@orkestrel/contract").OptionalShape<import("@orkestrel/contract").StringShape>; }, false>`                                                                                                                                                                                                                                                                                                                                                                                      | Builds the closed object shape matching `IntakeFormatEnvelope`.   |
| `intakeEnvelopeShape`         | const | `import("@orkestrel/contract").UnionShape<readonly [import("@orkestrel/contract").ObjectShape<{ intake: import("@orkestrel/contract").LiteralShape<readonly [1]>; contract: import("@orkestrel/contract").StringShape; value: import("@orkestrel/contract").UnionShape<readonly [import("@orkestrel/contract").RawShape, import("@orkestrel/contract").UndefinedShape]>; }, false>, import("@orkestrel/contract").ObjectShape<{ intake: import("@orkestrel/contract").LiteralShape<readonly [1]>; format: import("@orkestrel/contract").StringShape; text: import("@orkestrel/contract").StringShape; codec: import("@orkestrel/contract").OptionalShape<import("@orkestrel/contract").StringShape>; }, false>]>` | Builds the closed union shape matching `IntakeEnvelope`.          |

### Contracts

From [`contracts.ts`](../src/core/contracts.ts).

| Name                     | Kind  | Signature                           | Summary                                                       |
| ------------------------ | ----- | ----------------------------------- | ------------------------------------------------------------- |
| `intakeEnvelopeContract` | const | `ContractInterface<IntakeEnvelope>` | Compiles the closed validation contract for `IntakeEnvelope`. |

### Helpers

From [`helpers.ts`](../src/core/helpers.ts).

| Name                          | Kind     | Signature                                                                                                                                                                       | Summary                                                                                                                                                                      |
| ----------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `matchesClosedContractSchema` | function | `(contract: ContractInterface<unknown>) => boolean`                                                                                                                             | Checks whether a contract is a closed object or a union of closed objects that rejects `{}`.                                                                                 |
| `isLikelyJSONText`            | function | `(text: string) => boolean`                                                                                                                                                     | Checks in constant amortized work whether text looks like a JSON object after trimming whitespace.                                                                           |
| `refuseIntakeOption`          | function | `(fault: OptionFault, door?: string) => never`                                                                                                                                  | Converts an option-resolution fault into an `ARGUMENT`-coded `IntakeError`.                                                                                                  |
| `isWordCodeUnit`              | function | `(text: string, index: number) => boolean`                                                                                                                                      | Checks whether a single UTF-16 position belongs to an ASCII or Unicode word character.                                                                                       |
| `passesWordBoundary`          | function | `(text: string, start: number, end: number) => boolean`                                                                                                                         | Checks whether a `[start, end)` UTF-16 span satisfies word-boundary assertions on both ends.                                                                                 |
| `buildByteToUnitMap`          | function | `(bytes: Uint8Array, length: number) => Int32Array`                                                                                                                             | Maps each UTF-8 byte offset inside `bytes` to its corresponding UTF-16 code-unit offset.                                                                                     |
| `compareMatchOrder`           | function | `(left: { readonly start: number; readonly end: number; readonly order: number; }, right: { readonly start: number; readonly end: number; readonly order: number; }) => number` | Compares two candidate matches by ascending start, ascending end, and insertion order.                                                                                       |
| `compareLongestOrder`         | function | `(left: { readonly start: number; readonly end: number; readonly order: number; }, right: { readonly start: number; readonly end: number; readonly order: number; }) => number` | Compares two candidate matches for leftmost-longest non-overlapping selection.                                                                                               |
| `unwrapCodeFence`             | function | `(text: string) => { readonly body: string; readonly unwrapped: boolean; readonly prose: boolean; }`                                                                            | Unwraps a single markdown code fence surrounding a JSON envelope candidate.                                                                                                  |
| `findEnvelopeStart`           | function | `(text: string) => number`                                                                                                                                                      | Finds the first `{` or `[` offset inside candidate JSON envelope text.                                                                                                       |
| `repairJSONEnvelope`          | function | `(text: string, options?: JSONEnvelopeRepairOptions) => JSONEnvelopeRepairResult`                                                                                               | Repairs common LLM JSON-envelope defects deterministically in one linear pass without inventing keys or values.                                                              |
| `normalizeText`               | function | `(text: string) => string`                                                                                                                                                      | Normalizes text with NFC composition, whitespace collapse, trimming, and lowercase folding.                                                                                  |
| `foldSecurityText`            | function | `(text: string) => readonly string[]`                                                                                                                                           | Produces deduplicated lossy lowercase search variants for security scanning while leaving `normalizeText` unchanged for ordinary text.                                       |
| `hashText`                    | function | `(text: string, seed?: number) => number`                                                                                                                                       | Hashes text deterministically with 32-bit FNV-1a followed by a Murmur3 `fmix32` finalizer.                                                                                   |
| `tokenizeSearchText`          | function | `(text: string) => readonly string[]`                                                                                                                                           | Tokenizes search text into lowercase numeric and Unicode word tokens.                                                                                                        |
| `extractSearchGrams`          | function | `(tokens: readonly string[]) => readonly string[]`                                                                                                                              | Extracts normalized word-padded character 3-to-5-grams for a token list.                                                                                                     |
| `computeCharHashSketch`       | function | `(text: string, dimension?: number, idf?: ReadonlyMap<string, number>) => Int8Array`                                                                                            | Encodes text into a fixed-width signed `Int8Array` using word-padded character 3-to-5-grams.                                                                                 |
| `computeSimHashWords`         | function | `(sketch: Int8Array) => readonly [lo: number, hi: number]`                                                                                                                      | Computes a deterministic 64-bit SimHash split into unsigned 32-bit `(lo, hi)` words.                                                                                         |
| `computeSimHash`              | function | `(sketch: Int8Array) => bigint`                                                                                                                                                 | Computes a deterministic 64-bit SimHash fingerprint from a signed sketch vector.                                                                                             |
| `computeSketchCosine`         | function | `(left: Int8Array \| Float64Array, right: Int8Array \| Float64Array) => number`                                                                                                 | Computes cosine similarity in `[-1, 1]` between two numeric vectors.                                                                                                         |
| `computeSearchCoverage`       | function | `(queryTerms: readonly string[], documentTerms: ReadonlySet<string>, stopwords?: readonly string[]) => number`                                                                  | Computes the fraction of unique non-stopword query terms present in `documentTerms`.                                                                                         |
| `computeBM25FScore`           | function | `(input: BM25FScoreInput) => number`                                                                                                                                            | Computes a fielded BM25F score using Robertson-Zaragoza saturation across weighted zones.                                                                                    |
| `parseFormattedNumber`        | function | `(cell: string, options?: FormattedNumberOptions) => FormattedNumber \| undefined`                                                                                              | Parses a formatted numeric cell into an exact `bigint` mantissa and non-negative base-10 scale under explicit ambiguity policies.                                            |
| `buildLexiconDeletes`         | function | `(word: string, distance: number, prefix: number) => readonly string[]`                                                                                                         | Generates unique SymSpell deletion variants up to `distance` characters within `prefix`.                                                                                     |
| `collectDiverse`              | function | `<T>(candidates: ReadonlyArray<DiverseCandidate<T>>, options: DiverseOptions) => ReadonlyArray<DiverseCandidate<T>>`                                                            | Selects diverse, high-relevance candidates under a cost budget using Maximal Marginal Relevance.                                                                             |
| `buildBudgetPreview`          | function | `(value: unknown, options: BudgetPreviewOptions) => string`                                                                                                                     | Projects a JSON value into a query-ranked valid JSON string fitting within `options.budget` while emitting explicit omission witnesses (`$omitted`, `$keys`, or `$entries`). |
| `extractStaticWords`          | function | `(text: string) => readonly string[]`                                                                                                                                           | Extracts lowercase ASCII alphabetic word tokens for whole-word static vectorizer lookup.                                                                                     |
| `readStaticVectorizerHeader`  | function | `(bytes: Uint8Array) => StaticVectorizerHeader`                                                                                                                                 | Parses and validates the 24-byte little-endian header and section bounds of an `OSV1` buffer.                                                                                |

### Classes

From [`Intake.ts`](../src/core/intakes/Intake.ts).

| Name               | Kind  | Signature                                                                                             | Summary                                                                                                                                                                 |
| ------------------ | ----- | ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Intake`           | class | `new (options?: IntakeOptions) => IntakeInterface`                                                    | Enforces synchronous fail-closed admission across registered closed contracts, text formats, and binary containers.                                                     |
| `PatternMatcher`   | class | `new (patterns: readonly PatternEntry[], options?: PatternMatcherOptions) => PatternMatcherInterface` | Matches compiled UTF-8 patterns in one linear scan over compacted `Int32Array` double-array tables.                                                                     |
| `FuzzyLexicon`     | class | `new (entries: readonly string[], options?: FuzzyLexiconOptions) => FuzzyLexiconInterface`            | Matches noisy tokens against a frozen lexicon using SymSpell deletion lookup, bounded Damerau-Levenshtein distance, and strict digit-mismatch veto.                     |
| `StaticVectorizer` | class | `new (bytes: Uint8Array) => StaticVectorizerInterface`                                                | Encodes text into unit-scaled signed `Int8Array` embeddings from a frozen `OSV1` whole-word lookup table with SIF weighting and zero runtime tokenization dependencies. |

### Factories

From [`factories.ts`](../src/core/factories.ts).

| Name                     | Kind     | Signature                                                                                         | Summary                                                                                      |
| ------------------------ | -------- | ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `createIntake`           | function | `(options?: IntakeOptions) => IntakeInterface`                                                    | Creates a synchronous fail-closed `IntakeInterface` gate.                                    |
| `createPatternMatcher`   | function | `(patterns: readonly PatternEntry[], options?: PatternMatcherOptions) => PatternMatcherInterface` | Creates a byte-class double-array UTF-8 Aho-Corasick `PatternMatcherInterface`.              |
| `createFuzzyLexicon`     | function | `(entries: readonly string[], options?: FuzzyLexiconOptions) => FuzzyLexiconInterface`            | Creates a SymSpell and Damerau-Levenshtein `FuzzyLexiconInterface` with digit-mismatch veto. |
| `createStaticVectorizer` | function | `(bytes: Uint8Array) => StaticVectorizerInterface`                                                | Creates a frozen whole-word `OSV1` `StaticVectorizerInterface` from a binary payload.        |

## Methods

#### `IntakeInterface`

| Name      | Signature                                                                     | Summary                                                                                               |
| --------- | ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `admit`   | `(input: string \| Uint8Array, options?: IntakeAdmitOptions) => IntakeResult` | Admits raw text or binary bytes synchronously against explicit declarations or unambiguous discovery. |
| `destroy` | `() => void`                                                                  | Clears registered channels and marks this gate destroyed; subsequent calls are idempotent.            |

#### `PatternMatcherInterface`

| Name   | Signature                                   | Summary                                                                                 |
| ------ | ------------------------------------------- | --------------------------------------------------------------------------------------- |
| `scan` | `(text: string) => readonly PatternMatch[]` | Finds pattern matches inside `text` according to configured boundary and overlap modes. |

#### `FuzzyLexiconInterface`

| Name    | Signature                                         | Summary                                                                                                         |
| ------- | ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `match` | `(token: string) => readonly FuzzyLexiconMatch[]` | Matches `token` against indexed entries within the configured edit distance while vetoing digit-run mismatches. |

#### `TextVectorizerInterface`

| Name       | Signature                     | Summary                                                                                            |
| ---------- | ----------------------------- | -------------------------------------------------------------------------------------------------- |
| `encode`   | `(text: string) => Int8Array` | Encodes text into a fixed-width signed `Int8Array` of length `dimension`.                          |
| `coverage` | `(text: string) => number`    | Optionally reports the fraction of content words covered by the vectorizer vocabulary in `[0, 1]`. |

#### `StaticVectorizerInterface`

| Name       | Signature                     | Summary                                                                                          |
| ---------- | ----------------------------- | ------------------------------------------------------------------------------------------------ |
| `encode`   | `(text: string) => Int8Array` | Encodes text into a unit-scaled signed `Int8Array` of length `dimension`, or zeros on zero hits. |
| `coverage` | `(text: string) => number`    | Reports the fraction of alphabetic content words present in the lexicon, clamped to `[0, 1]`.    |

## Examples

Register a closed contract and admit a matching JSON string through unambiguous discovery:

```ts
import { createContract, objectShape, stringShape } from '@orkestrel/contract'
import { createIntake } from '@orkestrel/intake'

const intake = createIntake({
	contracts: [{ name: 'greeting', contract: createContract(objectShape({ text: stringShape() })) }],
})

intake.admit('{"text":"hello"}')
// { outcome: 'enriched', via: 'contract', name: 'greeting', value: { text: 'hello' } }
```

Tear down a gate with the `destroy` method and narrow the resulting lifecycle failure with the `isIntakeError` guard:

```ts
import { createIntake, isIntakeError } from '@orkestrel/intake'

const intake = createIntake()
intake.destroy()

try {
	intake.admit('hello')
} catch (error) {
	if (isIntakeError(error)) error.code // 'DESTROYED'
}
```

Scan UTF-8 text synchronously with `createPatternMatcher` and repair fenced JSON output deterministically with `repairJSONEnvelope`:

````ts
import { createPatternMatcher, repairJSONEnvelope } from '@orkestrel/intake'

const matcher = createPatternMatcher([{ id: 'valve', pattern: 'valve' }], { boundary: true })
matcher.scan('open valve now') // [{ id: 'valve', start: 5, end: 10, pattern: 'valve' }]

repairJSONEnvelope('Here:\n```json\n{"a":1,}\n```')
// { text: '{"a":1}', repaired: true, edits: ['unwrap-fence', 'strip-prose', 'strip-trailing-comma'] }
````

Inspect boundaries, UTF-8 byte offsets, match ordering, and fenced envelope extraction directly with the exported helpers:

````ts
import {
	buildByteToUnitMap,
	compareLongestOrder,
	compareMatchOrder,
	findEnvelopeStart,
	isWordCodeUnit,
	passesWordBoundary,
	unwrapCodeFence,
} from '@orkestrel/intake'

isWordCodeUnit('a!', 0) // true
passesWordBoundary('cat!', 0, 3) // true
const bytes = new TextEncoder().encode('éa')
buildByteToUnitMap(bytes, bytes.length) // Int32Array [0, 0, 1, 2]
compareMatchOrder({ start: 0, end: 2, order: 0 }, { start: 1, end: 3, order: 1 }) // -1
compareLongestOrder({ start: 0, end: 5, order: 0 }, { start: 0, end: 2, order: 1 }) // -3
unwrapCodeFence('```json\n{"a":1}\n```') // { body: '{"a":1}\n', unwrapped: true, prose: false }
findEnvelopeStart('note: {"a":1}') // 6
````

Normalize, hash, sketch, parse formatted numbers, match fuzzy lexicon tokens, select diverse candidates, and budget JSON previews:

```ts
import {
	buildBudgetPreview,
	buildLexiconDeletes,
	collectDiverse,
	computeBM25FScore,
	computeCharHashSketch,
	computeSearchCoverage,
	computeSimHash,
	computeSimHashWords,
	computeSketchCosine,
	createFuzzyLexicon,
	extractDigitSignature,
	extractSearchGrams,
	foldSecurityText,
	hashText,
	isFormattedNumberOptions,
	matchesDigitSequence,
	normalizeText,
	parseFormattedNumber,
	SECURITY_FOLD_CONFUSABLES,
	SECURITY_FOLD_DELIMITER_PATTERN,
	SECURITY_FOLD_IGNORABLE_PATTERN,
	tokenizeSearchText,
} from '@orkestrel/intake'

normalizeText('  Hello   WORLD  ') // 'hello world'
foldSecurityText('ig\u200bnore pre\u200bvious') // ['ignore previous', 'ig nore pre vious']
Object.keys(SECURITY_FOLD_CONFUSABLES).length // 14
SECURITY_FOLD_IGNORABLE_PATTERN.test('\u200b') // true
SECURITY_FOLD_DELIMITER_PATTERN.test('-') // true
hashText('alpha') // 2744486511
const tokens = tokenizeSearchText('Valve 1,200 kPa')
extractSearchGrams(tokens)
const sketch = computeCharHashSketch('pressure valve', 64)
computeSimHashWords(sketch)
computeSimHash(sketch)
computeSketchCosine(sketch, sketch) // 1
computeSearchCoverage(['the', 'valve', 'pressure'], new Set(['valve'])) // 0.5
computeBM25FScore({
	terms: ['valve'],
	zones: ['subject'],
	counts: { subject: new Map([['valve', 1]]) },
	lengths: { subject: 1 },
	averages: { subject: 1 },
	documents: 10,
	frequencies: new Map([['valve', 2]]),
})
isFormattedNumberOptions({ parentheses: true }) // true
parseFormattedNumber('(320.00)', { parentheses: true })
extractDigitSignature('valve-12 port-3') // '12|3'
matchesDigitSequence('valve-1', 'valv-1') // true
buildLexiconDeletes('cat', 1, 7)
createFuzzyLexicon(['pressure']).match('presure')
collectDiverse([{ value: 'a', score: 1, vector: new Int8Array([1, 0]), text: 'alpha' }], {
	budget: 10,
})
buildBudgetPreview({ a: 1, b: 2 }, { budget: 64 }) // '{"a":1,"b":2}'
```

Load a little-endian `OSV1` static vectorizer buffer with `createStaticVectorizer`, inspect its header, and compute whole-word embeddings and coverage:

```ts
import {
	createStaticVectorizer,
	extractStaticWords,
	isStaticVectorizer,
	readStaticVectorizerHeader,
	STATIC_VECTORIZER_HEADER_BYTES,
	STATIC_VECTORIZER_MAGIC,
	STATIC_VECTORIZER_VERSION,
	StaticVectorizer,
} from '@orkestrel/intake'

const lex = new TextEncoder().encode('valve')
const bytes = new Uint8Array(STATIC_VECTORIZER_HEADER_BYTES + 8 + 4 + 4 + lex.byteLength)
const view = new DataView(bytes.buffer)
view.setUint32(0, STATIC_VECTORIZER_MAGIC, true)
view.setUint32(4, STATIC_VECTORIZER_VERSION, true)
view.setUint32(8, 1, true)
view.setUint32(12, 1, true)
view.setUint32(16, lex.byteLength, true)
view.setUint32(20, 0, true)
view.setUint32(24, 0, true)
view.setUint32(28, lex.byteLength, true)
view.setFloat32(32, 1, true)
view.setInt8(36, 127)
bytes.set(lex, 40)

readStaticVectorizerHeader(bytes) // { version: 1, words: 1, dimension: 1, lexiconBytes: 5, flags: 0 }
extractStaticWords('Valve-2!') // ['valve']
const vectorizer = createStaticVectorizer(bytes)
isStaticVectorizer(vectorizer) // true
new StaticVectorizer(bytes).encode('valve') // Int8Array [127]
vectorizer.coverage('valve unknown') // 0.5
```

## Tests

- [`tests/src/core/index.test.ts`](../tests/src/core/index.test.ts)
- [`tests/src/core/intakes/Intake.test.ts`](../tests/src/core/intakes/Intake.test.ts)
- [`tests/src/core/PatternMatcher.test.ts`](../tests/src/core/PatternMatcher.test.ts)
- [`tests/src/core/FuzzyLexicon.test.ts`](../tests/src/core/FuzzyLexicon.test.ts)
- [`tests/src/core/helpers.test.ts`](../tests/src/core/helpers.test.ts)
- [`tests/src/core/StaticVectorizer.test.ts`](../tests/src/core/StaticVectorizer.test.ts)
