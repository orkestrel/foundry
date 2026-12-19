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

| Name                        | Kind      | Signature                                                                  | Summary                                                                                                      |
| --------------------------- | --------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `IntakeChannel`             | type      | `(typeof INTAKE_CHANNELS)[number]`                                         | Identifies the channel that settled or enriched an admitted payload.                                         |
| `IntakeOutcome`             | type      | `(typeof INTAKE_OUTCOMES)[number]`                                         | Identifies the top-level disposition returned by `IntakeInterface.admit`.                                    |
| `IntakeReason`              | type      | `(typeof INTAKE_REASONS)[number]`                                          | Identifies why an unadmitted payload exited through `passthrough`.                                           |
| `IntakeErrorCode`           | type      | `(typeof INTAKE_ERROR_CODES)[number]`                                      | Identifies the machine-readable failure code carried by `IntakeError`.                                       |
| `IntakeErrorContext`        | type      | `Readonly<Record<string, unknown>>`                                        | Describes optional structured metadata attached to an `IntakeError`.                                         |
| `IntakeErrorOptions`        | interface | `{ code, context?, cause? }`                                               | Describes construction options accepted by `IntakeError`.                                                    |
| `IntakeDecoderFunction`     | type      | `(text: string) => Uint8Array \| undefined`                                | Decodes an encoded string payload into raw bytes or returns `undefined` on invalid text.                     |
| `IntakeCheckFunction`       | type      | `(value: unknown) => boolean`                                              | Evaluates optional semantic admissibility after structural contract admission succeeds.                      |
| `IntakeParseFunction`       | type      | `(text: string) => unknown`                                                | Coerces a raw string into a typed structure or returns `undefined` when off-format.                          |
| `IntakeMatchFunction`       | type      | `(bytes: Uint8Array) => boolean`                                           | Tests whether raw bytes match a container signature.                                                         |
| `IntakeBinaryParseFunction` | type      | `(bytes: Uint8Array) => unknown`                                           | Parses matched container bytes into a structured value or returns `undefined` on refusal.                    |
| `IntakeContract`            | interface | `{ name, contract, check? }`                                               | Describes a registered closed contract entry for structured JSON admission.                                  |
| `IntakeFormat`              | interface | `{ name, parse, discover? }`                                               | Describes a registered text format parser entry for declared or discoverable syntax admission.               |
| `IntakeBinary`              | interface | `{ name, match, parse? }`                                                  | Describes a registered binary container matcher and optional parser for byte admission.                      |
| `IntakeContractEnvelope`    | interface | `{ intake, contract, value }`                                              | Describes an explicit intake envelope targeting a registered contract by name.                               |
| `IntakeFormatEnvelope`      | interface | `{ intake, format, text, codec? }`                                         | Describes an explicit intake envelope targeting a registered format or coded binary by name.                 |
| `IntakeEnvelope`            | type      | `IntakeContractEnvelope \| IntakeFormatEnvelope`                           | Unions explicit intake declaration envelopes across contract and format variants.                            |
| `IntakeOptions`             | interface | `{ contracts?, formats?, binaries?, codecs? }`                             | Describes configuration options accepted by `Intake` and `createIntake`.                                     |
| `IntakeAdmitOptions`        | interface | `{ contract?, format?, binary? }`                                          | Describes per-call explicit channel declaration options passed to `IntakeInterface.admit`.                   |
| `IntakeSettledResult`       | interface | `{ outcome, via, name, value }`                                            | Describes the result when an explicit declaration was admitted whole.                                        |
| `IntakeEnrichedResult`      | interface | `{ outcome, via, name, value }`                                            | Describes the result when an undeclared input uniquely matched one contract, binary, or discoverable format. |
| `IntakeUnrecognizedResult`  | interface | `{ outcome, reason, input }`                                               | Describes a passthrough outcome when no registered contract, binary, or format matched.                      |
| `IntakeAmbiguousResult`     | interface | `{ outcome, reason, input, candidates }`                                   | Describes a passthrough outcome when two or more undeclared candidates matched.                              |
| `IntakeRefusedResult`       | interface | `{ outcome, reason, input, via?, name?, faults? }`                         | Describes a passthrough outcome when an explicit declaration or check failed admission.                      |
| `IntakePassthroughResult`   | type      | `IntakeUnrecognizedResult \| IntakeAmbiguousResult \| IntakeRefusedResult` | Unions passthrough outcomes preserving exact input identity and refusal diagnostics.                         |
| `IntakeResult`              | type      | `IntakeSettledResult \| IntakeEnrichedResult \| IntakePassthroughResult`   | Unions all synchronous admission outcomes returned by `IntakeInterface.admit`.                               |
| `IntakeInterface`           | interface | `{ destroyed, contracts, formats, binaries, admit(), destroy() }`          | Defines the synchronous fail-closed multi-contract and multi-format intake gate.                             |

### Constants

From [`constants.ts`](../src/core/constants.ts).

| Name                 | Kind  | Signature                                                 | Summary                                                                                |
| -------------------- | ----- | --------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `INTAKE_VERSION`     | const | `1`                                                       | Identifies the fixed wire version stamped on structured `@orkestrel/intake` envelopes. |
| `INTAKE_CHANNELS`    | const | `readonly ["contract", "format", "binary"]`               | Lists the admission channels supported by `@orkestrel/intake`.                         |
| `INTAKE_OUTCOMES`    | const | `readonly ["settled", "enriched", "passthrough"]`         | Lists the outcomes returned by `IntakeInterface.admit`.                                |
| `INTAKE_REASONS`     | const | `readonly ["unrecognized", "ambiguous", "refused"]`       | Lists the refusal reasons carried by an `IntakePassthroughResult`.                     |
| `INTAKE_ERROR_CODES` | const | `readonly ["ARGUMENT", "DUPLICATE", "OPEN", "DESTROYED"]` | Lists the machine-readable error codes raised by `IntakeError`.                        |
| `INTAKE_ERROR_BRAND` | const | `unique symbol`                                           | Holds the internal identity symbol stamping genuine `IntakeError` instances.           |

### Errors

From [`errors.ts`](../src/core/errors.ts).

| Name            | Kind     | Signature                                                           | Summary                                                                                          |
| --------------- | -------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `IntakeError`   | class    | `new (message: string, options: IntakeErrorOptions) => IntakeError` | Reports an `@orkestrel/intake` configuration or lifecycle failure under a machine-readable code. |
| `isIntakeError` | function | `(value: unknown) => value is IntakeError`                          | Narrows an unknown caught value to an `IntakeError`.                                             |

### Validators

From [`validators.ts`](../src/core/validators.ts).

| Name                       | Kind     | Signature                                             | Summary                                                                                         |
| -------------------------- | -------- | ----------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `isIntakeChannel`          | function | `(value: unknown) => value is IntakeChannel`          | Checks whether an unknown value names a supported `@orkestrel/intake` channel.                  |
| `isIntakeOutcome`          | function | `(value: unknown) => value is IntakeOutcome`          | Checks whether an unknown value names an admission outcome returned by `IntakeInterface.admit`. |
| `isIntakeReason`           | function | `(value: unknown) => value is IntakeReason`           | Checks whether an unknown value names a passthrough refusal or routing reason.                  |
| `isIntakeAdmitOptions`     | function | `(value: unknown) => value is IntakeAdmitOptions`     | Validates whether an unknown value conforms to `IntakeAdmitOptions`.                            |
| `isIntakeContractEnvelope` | function | `(value: unknown) => value is IntakeContractEnvelope` | Validates whether an unknown value matches `IntakeContractEnvelope`.                            |
| `isIntakeFormatEnvelope`   | function | `(value: unknown) => value is IntakeFormatEnvelope`   | Validates whether an unknown value matches `IntakeFormatEnvelope`.                              |
| `isIntakeEnvelope`         | function | `(value: unknown) => value is IntakeEnvelope`         | Validates whether an unknown value matches either `IntakeEnvelope` variant.                     |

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

| Name                          | Kind     | Signature                                           | Summary                                                                                            |
| ----------------------------- | -------- | --------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `matchesClosedContractSchema` | function | `(contract: ContractInterface<unknown>) => boolean` | Checks whether a contract is a closed object or a union of closed objects that rejects `{}`.       |
| `isLikelyJSONText`            | function | `(text: string) => boolean`                         | Checks in constant amortized work whether text looks like a JSON object after trimming whitespace. |
| `refuseIntakeOption`          | function | `(fault: OptionFault, door?: string) => never`      | Converts an option-resolution fault into an `ARGUMENT`-coded `IntakeError`.                        |

### Classes

From [`Intake.ts`](../src/core/intakes/Intake.ts).

| Name     | Kind  | Signature                                          | Summary                                                                                                             |
| -------- | ----- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `Intake` | class | `new (options?: IntakeOptions) => IntakeInterface` | Enforces synchronous fail-closed admission across registered closed contracts, text formats, and binary containers. |

### Factories

From [`factories.ts`](../src/core/factories.ts).

| Name           | Kind     | Signature                                      | Summary                                                   |
| -------------- | -------- | ---------------------------------------------- | --------------------------------------------------------- |
| `createIntake` | function | `(options?: IntakeOptions) => IntakeInterface` | Creates a synchronous fail-closed `IntakeInterface` gate. |

## Methods

#### `IntakeInterface`

| Name      | Signature                                                                     | Summary                                                                                               |
| --------- | ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `admit`   | `(input: string \| Uint8Array, options?: IntakeAdmitOptions) => IntakeResult` | Admits raw text or binary bytes synchronously against explicit declarations or unambiguous discovery. |
| `destroy` | `() => void`                                                                  | Clears registered channels and marks this gate destroyed; subsequent calls are idempotent.            |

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

## Tests

- [`tests/src/core/index.test.ts`](../tests/src/core/index.test.ts)
- [`tests/src/core/intakes/Intake.test.ts`](../tests/src/core/intakes/Intake.test.ts)
