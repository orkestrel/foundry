# Probe

> A claim prover that checks a case and its negative control with the workspace’s TypeScript,
> Oxlint, and Vitest, with eager lint and runtime onset and type warming before proof.

A `Claim`, a `Verdict`, and a `receipt` carry the package. A `Claim` is the question: a case, a
control that must break, and the TypeScript project both are judged under. A `Verdict` is the
answer: one `StageResult` per stage in each phase, the case and the control. A `receipt` is the
verdict's one-line summary of the conditions it was reached under, and it exists only when the
claim proved itself.

The type stage runs the workspace's own compiler over a mirror of the tree, and the lint and runtime
stages hold resident Oxlint and Vitest engines. The browser surface runs TypeScript `6.x` inside a
classic Web Worker over an isolated `es2022` virtual workspace. Source: [`src/core`](../src/core),
[`src/browser`](../src/browser), [`src/server`](../src/server), [`src/bin`](../src/bin). Published
through `@orkestrel/probe`, `@orkestrel/probe/browser`, and `@orkestrel/probe/server`.

**An agent is the caller this exists for.** Deciding whether an edit compiles by reasoning about it
costs more than asking, and the answer is a guess.

**Mechanism, not policy.** probe reports evidence and mints a receipt under stated conditions. It
holds no key, signs nothing, and compels nothing. It also **executes caller-supplied test code with
the privileges of the process that hosts it**, so give a probe a workspace and a caller you already
trust with a shell.

## Surface

### Contracts

The data shapes, from [`types.ts`](../src/core/types.ts). Every property is readonly, and an absent
optional field is absent rather than empty.

| Name                | Kind      | Signature                                                                                                                                                                              | Summary                                                                               |
| ------------------- | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `Stage`             | type      | `(typeof PROBE_STAGES)[number]`                                                                                                                                                        | Names an inspection a claim passes through, derived from `PROBE_STAGES`.              |
| `Draft`             | interface | `{ path, text }`                                                                                                                                                                       | Carries one proposed file's location and its contents.                                |
| `Case`              | interface | `{ files, test }`                                                                                                                                                                      | Carries the candidate drafts a claim asserts about and the test that exercises them.  |
| `Control`           | interface | `{ stage, reason }`                                                                                                                                                                    | Extends a case with the stage it must fail at and the reason it must fail there.      |
| `Claim`             | interface | `{ project, case, control }`                                                                                                                                                           | Carries everything the service needs to produce one verdict.                          |
| `Party`             | type      | `(typeof PROBE_PARTIES)[number]`                                                                                                                                                       | Names who must act on an issue or probe failure.                                      |
| `Issue`             | interface | `{ origin, path, message, range? }`                                                                                                                                                    | Carries one message a stage reported, where it reported it, and whose fault it names. |
| `StageResult`       | interface | `{ stage, elapsed, issues }`                                                                                                                                                           | Carries one stage's outcome: what it cost and what it reported.                       |
| `Toolchain`         | interface | `{ typescript, oxlint, vitest }`                                                                                                                                                       | Names the tool versions a verdict was produced with.                                  |
| `Project`           | interface | `{ path, digest }`                                                                                                                                                                     | Names the TypeScript project that judged a verdict's candidate drafts.                |
| `Verdict`           | interface | `{ id, digest, toolchain, project, reason?, case, control, elapsed, receipt? }`                                                                                                        | Carries the full result of one claim: every stage, for both the case and its control. |
| `ProbeEventMap`     | type      | `{ readonly arm: readonly [toolchain: Toolchain]; readonly prove: readonly [verdict: Verdict]; readonly expire: readonly [claim: Claim]; readonly error: readonly [error: unknown]; }` | Reports what a probe observes while it serves.                                        |
| `ProbeOptions`      | interface | `{ on?, error?, workspace?, deadline?, warm? }`                                                                                                                                        | Configures a probe.                                                                   |
| `ProbeInterface`    | interface | `{ emitter, toolchain, start(), prove(), destroy() }`                                                                                                                                  | Answers a claim with type, lint, and runtime evidence in one call.                    |
| `ProbeErrorCode`    | type      | `(typeof PROBE_ERROR_CODES)[number]`                                                                                                                                                   | Names the condition that ended a probe operation, derived from `PROBE_ERROR_CODES`.   |
| `ProbeErrorContext` | interface | `{ stage?, path?, project?, name?, deadline?, value? }`                                                                                                                                | Carries the structured detail one probe failure reports beside its message.           |
| `ProbeErrorOptions` | interface | `{ origin, code, context?, cause? }`                                                                                                                                                   | Configures one probe failure at construction.                                         |

A row whose `Signature` cell names members with parentheses carries those members in
[`## Methods`](#methods); the data members it names without parentheses stay here.

### Constants

From [`constants.ts`](../src/core/constants.ts). Each is frozen.

| Name                   | Kind  | Signature                                                               | Summary                                                                                                                                                                                           |
| ---------------------- | ----- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PROBE_STAGES`         | const | `readonly ["type", "lint", "runtime"]`                                  | Lists the stages a claim passes through, in the order a verdict reports them: `['type', 'lint', 'runtime']`.                                                                                      |
| `PROBE_PARTIES`        | const | `readonly ["claimant", "workspace", "instrument"]`                      | Lists the parties that can own action on an issue or probe failure: `['claimant', 'workspace', 'instrument']`.                                                                                    |
| `RECEIPT_PREFIX`       | const | `"probe"`                                                               | Names the leading token every receipt carries, `'probe'`.                                                                                                                                         |
| `RECEIPT_SEPARATOR`    | const | `":"`                                                                   | Names the character joining a receipt's tokens, `':'`.                                                                                                                                            |
| `PROBE_ERROR_CODES`    | const | `readonly ["refused", "missing", "malformed", "destroyed", "deadline"]` | Lists the conditions that can end a probe operation: `['refused', 'missing', 'malformed', 'destroyed', 'deadline']`.                                                                              |
| `PROBE_DEADLINE`       | const | `30000`                                                                 | Names the default inspection deadline a `Probe` applies when its construction omits one, 30,000 ms.                                                                                               |
| `LINT_DEADLINE`        | const | `2000`                                                                  | Names the 2,000 ms bound the lint stage holds over the lifecycle exchanges the protocol leaves to the server: the `initialize` reply warming waits for and the `shutdown` reply ending waits for. |
| `PROBE_KEYS`           | const | `4096`                                                                  | Names the total enumerable key bound `ProbeServer` applies to inbound metadata and to produced tool content alike, 4096.                                                                          |
| `PROBE_SPECIFICATIONS` | const | `64`                                                                    | Names the specification lifetime the runtime stage replaces its resident Vitest service at, 64 specifications.                                                                                    |
| `RUNTIME_PLUGIN`       | const | `"orkestrel-runtime-overlay"`                                           | Names the Vite plugin the runtime stage installs into a target workspace's Vitest configuration, `'orkestrel-runtime-overlay'`.                                                                   |
| `TYPE_MIRROR`          | const | `"tmp/type"`                                                            | Names the workspace-relative directory the type stage keeps its workspace mirror under, `'tmp/type'`.                                                                                             |
| `PROBE_RESTARTS`       | const | `1`                                                                     | Bounds consecutive failed warms or idle losses before a stage's floor is spent.                                                                                                                   |
| `PROBE_WARM`           | const | `90000`                                                                 | Bounds the default type warm at 90,000 ms, independently of active inspections.                                                                                                                   |
| `LINT_TEARDOWN`        | const | `number`                                                                | Bounds lint teardown at 16,000 ms, including protocol exchanges and process termination.                                                                                                          |

### Errors

The failure type every served claim reports through, and its guard, from
[`errors.ts`](../src/core/errors.ts).

| Name                   | Kind     | Signature                                                         | Summary                                                                       |
| ---------------------- | -------- | ----------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `ProbeError`           | class    | `new (message: string, options: ProbeErrorOptions) => ProbeError` | Reports one probe failure under stable ownership and condition axes.          |
| `isProbeError`         | function | `(value: unknown) => value is ProbeError`                         | Checks whether an unknown value is a `ProbeError`.                            |
| `createDestroyedError` | function | `(subject: string) => ProbeError`                                 | Creates the failure raised when an instrument is used after it was torn down. |

### Shapes

The blueprints behind both the published tool schema and the guard applied to an arriving call,
from [`shapers.ts`](../src/core/shapers.ts). `CLAIM_SHAPE` compiles to the `prove` tool's JSON
Schema. The schema is the wire contract's shape and `isClaim` is the admission rule, and the rule is
narrower on `Draft.path`: see
[The advertised schema is wider than the admission rule](#registering-the-server).

| Name            | Kind  | Signature                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Summary                                                                                                                  |
| --------------- | ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `DRAFT_SHAPE`   | const | `import("@orkestrel/contract").ObjectShape<{ path: import("@orkestrel/contract").StringShape; text: import("@orkestrel/contract").StringShape; }, false>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Describes one proposed file a claim carries.                                                                             |
| `CASE_SHAPE`    | const | `import("@orkestrel/contract").ObjectShape<{ files: import("@orkestrel/contract").ArrayShape<import("@orkestrel/contract").ObjectShape<{ path: import("@orkestrel/contract").StringShape; text: import("@orkestrel/contract").StringShape; }, false>>; test: import("@orkestrel/contract").ObjectShape<{ path: import("@orkestrel/contract").StringShape; text: import("@orkestrel/contract").StringShape; }, false>; }, false>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Describes the drafts a claim asserts about and the test that exercises them.                                             |
| `CONTROL_SHAPE` | const | `import("@orkestrel/contract").ObjectShape<{ files: import("@orkestrel/contract").ArrayShape<import("@orkestrel/contract").ObjectShape<{ path: import("@orkestrel/contract").StringShape; text: import("@orkestrel/contract").StringShape; }, false>>; test: import("@orkestrel/contract").ObjectShape<{ path: import("@orkestrel/contract").StringShape; text: import("@orkestrel/contract").StringShape; }, false>; stage: import("@orkestrel/contract").LiteralShape<readonly ["type", "lint", "runtime"]>; reason: import("@orkestrel/contract").StringShape; }, false>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Describes the negative control, which is a case plus where and why it must break.                                        |
| `CLAIM_SHAPE`   | const | `import("@orkestrel/contract").ObjectShape<{ project: import("@orkestrel/contract").StringShape; case: import("@orkestrel/contract").ObjectShape<{ files: import("@orkestrel/contract").ArrayShape<import("@orkestrel/contract").ObjectShape<{ path: import("@orkestrel/contract").StringShape; text: import("@orkestrel/contract").StringShape; }, false>>; test: import("@orkestrel/contract").ObjectShape<{ path: import("@orkestrel/contract").StringShape; text: import("@orkestrel/contract").StringShape; }, false>; }, false>; control: import("@orkestrel/contract").ObjectShape<{ files: import("@orkestrel/contract").ArrayShape<import("@orkestrel/contract").ObjectShape<{ path: import("@orkestrel/contract").StringShape; text: import("@orkestrel/contract").StringShape; }, false>>; test: import("@orkestrel/contract").ObjectShape<{ path: import("@orkestrel/contract").StringShape; text: import("@orkestrel/contract").StringShape; }, false>; stage: import("@orkestrel/contract").LiteralShape<readonly ["type", "lint", "runtime"]>; reason: import("@orkestrel/contract").StringShape; }, false>; }, false>` | Describes one claim and is the sole source of both the published tool schema and the guard applied to an arriving claim. |

### Validators

Total guards, from [`validators.ts`](../src/core/validators.ts). Each returns a boolean for any
input and never throws.

| Name            | Kind  | Signature            | Summary                                                                                         |
| --------------- | ----- | -------------------- | ----------------------------------------------------------------------------------------------- |
| `isStage`       | const | `Guard<Stage>`       | Checks whether a value names a stage.                                                           |
| `isParty`       | const | `Guard<Party>`       | Checks whether a value names a party an issue carries.                                          |
| `isDraft`       | const | `Guard<Draft>`       | Checks whether a value carries a proposed file's path and text.                                 |
| `isCase`        | const | `Guard<Case>`        | Checks whether a value carries a claim's candidate drafts and its test.                         |
| `isControl`     | const | `Guard<Control>`     | Checks whether a value carries a case plus the stage and reason it must fail for.               |
| `isClaim`       | const | `Guard<Claim>`       | Checks whether a value carries a project, a case, and a control.                                |
| `isIssue`       | const | `Guard<Issue>`       | Checks whether a value carries one message, its location, and the origin of the fault it names. |
| `isStageResult` | const | `Guard<StageResult>` | Checks whether a value carries one stage's outcome.                                             |
| `isToolchain`   | const | `Guard<Toolchain>`   | Checks whether a value names every resolved tool version.                                       |
| `isProject`     | const | `Guard<Project>`     | Checks whether a value names one resolved TypeScript project and what it contained.             |
| `isVerdict`     | const | `Guard<Verdict>`     | Checks whether a value carries a complete verdict.                                              |

### Formatters and the token

Pure leaves, from [`helpers.ts`](../src/core/helpers.ts).

| Name                   | Kind     | Signature                                                 | Summary                                                                                                             |
| ---------------------- | -------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `formatIssue`          | function | `(issue: Issue) => string`                                | Renders one tool message as a single line an agent can classify and locate.                                         |
| `formatStageResult`    | function | `(result: StageResult) => string`                         | Renders one stage's outcome as its summary line followed by every message it reported.                              |
| `formatProof`          | function | `(verdict: Verdict) => string`                            | Renders the closing line a rendered verdict ends with: the receipt it earned, or its absence.                       |
| `formatReceipt`        | function | `(verdict: Verdict) => string`                            | Renders the smallest text a verdict can travel as: what it judged, and how it ended.                                |
| `formatVerdict`        | function | `(verdict: Verdict) => string`                            | Renders a whole verdict as the text an agent reads.                                                                 |
| `computeReceipt`       | function | `(verdict: Verdict, stage: Stage) => string \| undefined` | Computes the proof token a verdict carries, or returns nothing when the claim was not proven.                       |
| `formatSpecification`  | function | `(text: string, revision: string) => string`              | Renders one generated specification: the caller's own test text, then the marker naming the revision that wrote it. |
| `matchesSpecification` | function | `(text: string, revision: string) => boolean`             | Checks whether one file's text is the generated specification written for one revision.                             |

### Server contracts

From [`types.ts`](../src/server/types.ts).

| Name                   | Kind      | Signature                                               | Summary                                                                                          |
| ---------------------- | --------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `Inspection`           | interface | `{ subject, claim }`                                    | Carries one queued inspection: the case a stage reads and the claim it belongs to.               |
| `InspectionOptions`    | interface | `{ signal }`                                            | Carries the bound a caller holds over one stage inspection.                                      |
| `OverlayInterface`     | interface | `{ revision, paths, set(), text(), covers(), clear() }` | Holds the candidate drafts one inspection substitutes for the files a tool would read from disk. |
| `StageInterface`       | interface | `{ stage, progress, start(), inspect(), destroy() }`    | Inspects one case with the workspace's own tool.                                                 |
| `TypeStageInterface`   | interface | `{ inspect(), resolve() }`                              | Inspects TypeScript source against a caller-named project and reports what that project is.      |
| `LintStageInterface`   | interface | `{ exit, inspect() }`                                   | Inspects one case under a bound the caller supplies.                                             |
| `WorkspaceManifest`    | interface | `{ path, contents }`                                    | Carries one parsed package manifest and the path it came from.                                   |
| `Diagnostic`           | interface | `{ path?, range?, message }`                            | Carries one diagnostic line a compiler run reported, in this package's own coordinates.          |
| `ProjectConfig`        | interface | `{ compilerOptions, files?, include? }`                 | Carries what one TypeScript project resolved to, as the compiler itself printed it.              |
| `Execution`            | interface | `{ status?, stdout, stderr }`                           | Carries what one spawned workspace command reported when it closed.                              |
| `ProbeServerInterface` | interface | `{ start(), destroy() }`                                | Serves one probe over this process's Model Context Protocol stdio transport.                     |
| `ListenerCapture`      | type      | `ReadonlyMap<string, readonly Function[]>`              | Holds the listeners one emitter carried for a set of events at the moment it was captured.       |

`StageInterface.progress` is the seam a foreign coordinator reads to decide whose budget an expiry
belongs to, and this is the proof behind it.
[`RuntimeStage.test.ts`](../tests/src/server/stages/RuntimeStage.test.ts) proves the gauge boundary
deterministically on Vitest 4: it holds one inspection at the results cache with a FIFO, reads `progress`
elevated while the caller's run is in flight, and reads it level with its pre-inspection value while
the stage evicts.
[`LintStage.test.ts`](../tests/src/server/stages/LintStage.test.ts) reads the same boundary at the
other stage that owns cleanup: it fills the pipe the stage writes to, so the `didClose` the stage
owes its own language server is still waiting for room while the gauge reads level.
Claimant-side expiry is proven end to end through `Probe`, which rejects a claim
that outran the budget with `origin: 'claimant'`, `code: 'deadline'`, and the expired stage in
`context`. The composed instrument-side expiry — a real expiry during stage-owned work, attributed
through `Probe` — has no executed proof, and the gauge is the seam a proof of it reads.

### The engine

The classes, each exported from its own file, and the contract each one implements:
[`Probe`](../src/server/Probe.ts) implements `ProbeInterface`,
[`ProbeServer`](../src/server/ProbeServer.ts) implements `ProbeServerInterface`,
[`TypeStage`](../src/server/stages/TypeStage.ts) implements `TypeStageInterface`,
[`LintStage`](../src/server/stages/LintStage.ts) implements `LintStageInterface`,
[`RuntimeStage`](../src/server/stages/RuntimeStage.ts) implements `StageInterface`, and
[`Overlay`](../src/server/Overlay.ts) implements `OverlayInterface`.

| Name           | Kind  | Signature                                              | Summary                                                                                                                                                                                                                                                                                                                           |
| -------------- | ----- | ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Probe`        | class | `new (options?: ProbeOptions) => ProbeInterface`       | Answers claims through its type, lint, and runtime stages.                                                                                                                                                                                                                                                                        |
| `ProbeServer`  | class | `new (options?: ProbeOptions) => ProbeServerInterface` | Implements `ProbeServerInterface` over a `PassThrough` stream this server owns, binding the published `prove` tool and the dual-era dispatcher to this process's Model Context Protocol stdio transport. Starting creates the probe and awaits its lint and runtime onset; type warming and the boot controls continue behind it. |
| `TypeStage`    | class | `new (workspace?: string) => TypeStageInterface`       | Inspects TypeScript source by running the target workspace's own compiler over a mirror of it.                                                                                                                                                                                                                                    |
| `LintStage`    | class | `new (workspace?: string) => LintStageInterface`       | Inspects virtual documents through one resident Oxlint language server.                                                                                                                                                                                                                                                           |
| `RuntimeStage` | class | `new (workspace?: string) => StageInterface`           | Inspects tests through one resident Vitest service from the target workspace.                                                                                                                                                                                                                                                     |
| `Overlay`      | class | `new () => OverlayInterface`                           | Implements `OverlayInterface` over a private map from normalized absolute path to candidate text, minting at construction the `revision` a resident tool caches its answers against.                                                                                                                                              |

Each stage takes one optional `workspace` argument and defaults to the working directory. A stage
serves one inspection at a time and admits none itself, so drive stages through `Probe` unless you
are building your own coordinator.

`new Overlay()` takes no arguments, so a coordinator of your own can mint one. Mint it per
inspection and release it when that inspection ends. An overlay shared across inspections keeps the
identity a resident tool caches its answers against, so the second inspection reads the first one's
answer as a fresh one.

`RuntimeStage` is the stage that holds one. A lookup key matches a recorded path exactly, after both
sides pass through `normalizePath`, and case is never folded. On a host that resolves two spellings
of one file name to one file, Vite serves a covered path under whichever spelling it met first, and
the stage reports that as the `workspace` issue `The workspace configuration served this module
before the runtime overlay` rather than leaving it answered silently. `TypeStage` holds no overlay:
it writes each draft into its mirror as a real file, so the host's own file-name comparison decides
what a draft shadows.

### Server errors

The handshake failure factory comes from [errors.ts](../src/server/errors.ts).

| Name                   | Kind     | Signature                         | Summary                                                                            |
| ---------------------- | -------- | --------------------------------- | ---------------------------------------------------------------------------------- |
| `createHandshakeError` | function | `(error: ProbeError) => MCPError` | Creates the protocol failure returned when the MCP handshake cannot arm the probe. |

The factory preserves the classified cause on the protocol response.

```ts
import { createDestroyedError } from '@orkestrel/probe'
import { createHandshakeError } from '@orkestrel/probe/server'

createHandshakeError(createDestroyedError('probe server')).code // -32000
```

### Server helpers

Pure leaves and workspace readers, from [`helpers.ts`](../src/server/helpers.ts).

| Name                       | Kind     | Signature                                                               | Summary                                                                                                                   |
| -------------------------- | -------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `normalizePath`            | function | `(path: string) => string`                                              | Rewrites one path into the forward-slash spelling this package compares and reports paths in.                             |
| `readFaultCode`            | function | `(error: unknown) => string \| undefined`                               | Reads the condition code a native fault carries.                                                                          |
| `escapesRoot`              | function | `(root: string, target: string) => boolean`                             | Reports whether one path resolves outside the root it is read against.                                                    |
| `resolveWorkspaceFile`     | function | `(workspace: string, target: string, mutate?: boolean) => string`       | Resolves a path inside a target workspace and rejects traversal outside it.                                               |
| `overwriteFile`            | function | `(file: string, text: string) => void`                                  | Overwrites a file that already exists, through a descriptor that refuses a symbolic link at the final component.          |
| `isRefusedName`            | function | `(file: string, error: unknown) => boolean`                             | Reports whether a fault means the host refuses the name a caller supplied for a file to create.                           |
| `relativeWorkspaceFile`    | function | `(workspace: string, file: string) => string`                           | Projects an absolute tool path into the workspace-relative form issues expose.                                            |
| `relativeWorkspaceMessage` | function | `(workspace: string, message: string) => string`                        | Projects the paths one tool named in a message into the forms this package's issues expose.                               |
| `scanDiagnostics`          | function | `(text: string) => readonly Diagnostic[]`                               | Scans the plain-text output of one compiler run into the diagnostics it reported.                                         |
| `resolveWorkspaceModule`   | function | `(workspace: string, specifier: string) => string`                      | Resolves one installed module from the target workspace.                                                                  |
| `loadWorkspaceVitest`      | function | `(workspace: string) => typeof VitestNode`                              | Loads the installed `vitest/node` module from a target workspace.                                                         |
| `readWorkspaceManifest`    | function | `(workspace: string, name: string) => WorkspaceManifest`                | Reads one installed package manifest from the target workspace.                                                           |
| `resolveWorkspaceBinary`   | function | `(workspace: string, name: string, command?: string) => string`         | Resolves a package's portable JavaScript binary from the target workspace.                                                |
| `inferTypeProject`         | function | `(path: string) => string`                                              | Selects the scoped TypeScript project for one candidate draft path.                                                       |
| `inferTestProject`         | function | `(path: string) => string \| undefined`                                 | Selects the Vitest project whose environment matches one test path.                                                       |
| `inferDocumentLanguage`    | function | `(path: string) => string`                                              | Selects the Language Server Protocol language identifier for a source path.                                               |
| `buildRevisionPath`        | function | `(workspace: string, path: string, revision: string) => string`         | Builds the fresh sibling path a revision's file is written at, preserving the test's resolution directory.                |
| `matchesWorkspaceModule`   | function | `(path: string) => boolean`                                             | Reports whether a path is a workspace module Vitest can cache.                                                            |
| `matchesLiveProcess`       | function | `(id: number) => boolean`                                               | Reports whether a file's owning host is running or cannot be judged.                                                      |
| `collectWorkspaceFiles`    | function | `(workspace: string) => readonly string[]`                              | Collects every regular file a target workspace holds, skipping the trees no inspection reads.                             |
| `filterUniqueIssues`       | function | `(issues: readonly Issue[]) => readonly Issue[]`                        | Filters one issue list to the distinct issues it carries, in the order they arrived.                                      |
| `describeUnknown`          | function | `(value: unknown) => string`                                            | Normalizes a caught or foreign error into readable text.                                                                  |
| `guardStage`               | function | `<T>(stage: Stage, operation: Promise<T>) => Promise<T>`                | Guards one stage operation with the stage failure contract.                                                               |
| `findRefusedPaths`         | function | `(value: unknown) => readonly string[]`                                 | Names every draft member of a claim-shaped value whose `path` this package's guard refuses.                               |
| `normalizeValue`           | function | `(workspace: string, value: unknown) => unknown`                        | Rewrites every workspace-contained absolute path in a value to its workspace-relative form and sorts every record's keys. |
| `computeWorkspaceDigest`   | function | `(workspace: string, value: unknown) => string`                         | Computes the canonical digest of one value as it stands in a target workspace.                                            |
| `captureListeners`         | function | `(emitter: EventEmitter, events: readonly string[]) => ListenerCapture` | Records the listeners one emitter carries for a set of events.                                                            |
| `releaseListeners`         | function | `(emitter: EventEmitter, capture: ListenerCapture) => void`             | Removes every listener one emitter gained for the captured events since its capture.                                      |

### Server parsers

Coercers over the text a tool wrote, from [`parsers.ts`](../src/server/parsers.ts). Each returns
`undefined` for text it cannot read rather than throwing.

| Name                 | Kind     | Signature                                      | Summary                                                                     |
| -------------------- | -------- | ---------------------------------------------- | --------------------------------------------------------------------------- |
| `parseProjectConfig` | function | `(text: string) => ProjectConfig \| undefined` | Parses the configuration one compiler run printed for a TypeScript project. |
| `parseRevisionOwner` | function | `(revision: string) => number \| undefined`    | Parses the process id one revision identity names.                          |

### Browser contracts

The browser-side data shapes, from [`types.ts`](../src/browser/types.ts).

| Name                       | Kind      | Signature                                                                                                                                                                                                                                                         | Summary                                                                                          |
| -------------------------- | --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `BrowserStage`             | type      | `(typeof BROWSER_PROBE_STAGES)[number]`                                                                                                                                                                                                                           | Names an inspection a browser claim passes through, derived from `BROWSER_PROBE_STAGES`.         |
| `BrowserToolchain`         | interface | `{ typescript }`                                                                                                                                                                                                                                                  | Names the resolved compiler version a browser verdict was produced with.                         |
| `BrowserCase`              | interface | `{ files }`                                                                                                                                                                                                                                                       | Carries the candidate drafts a browser claim asserts about.                                      |
| `BrowserControl`           | interface | `{ stage, reason }`                                                                                                                                                                                                                                               | Extends a browser case with the stage it must fail at and the reason it must fail there.         |
| `BrowserClaim`             | interface | `{ case, control }`                                                                                                                                                                                                                                               | Carries the case and negative control a browser probe judges to produce one verdict.             |
| `BrowserVerdict`           | interface | `{ id, digest, toolchain, project, reason?, case, control, elapsed, receipt? }`                                                                                                                                                                                   | Carries the complete outcome of one browser claim across its case and negative control.          |
| `BrowserCompilerOptions`   | interface | `{ url?, source? }`                                                                                                                                                                                                                                               | Configures how the classic Web Worker loads the JavaScript TypeScript compiler bundle.           |
| `BrowserLibraryOptions`    | interface | `{ url?, files?, roots? }`                                                                                                                                                                                                                                        | Configures the virtual TypeScript standard library `.d.ts` bundle loaded into the worker.        |
| `BrowserProjectOptions`    | interface | `{ path?, strict?, exact?, indexed?, verbatim?, unused? }`                                                                                                                                                                                                        | Configures the logical project identity and compiler strictness flags for the virtual workspace. |
| `BrowserInspectionOptions` | interface | `{ signal? }`                                                                                                                                                                                                                                                     | Carries per-call abort control for one browser inspection or proof.                              |
| `BrowserProbeEventMap`     | type      | `{ readonly arm: readonly [toolchain: BrowserToolchain]; readonly inspect: readonly [result: StageResult]; readonly prove: readonly [verdict: BrowserVerdict]; readonly expire: readonly [files: readonly Draft[]]; readonly error: readonly [error: unknown]; }` | Reports lifecycle, inspection, proof, deadline expiry, and fault events from a browser probe.    |
| `BrowserProbeOptions`      | interface | `{ on?, error?, compiler, library, files?, project?, worker?, deadline?, warm? }`                                                                                                                                                                                 | Configures a browser probe instance.                                                             |
| `BrowserProbeInterface`    | interface | `{ emitter, toolchain, project, start(), inspect(), prove(), destroy() }`                                                                                                                                                                                         | Answers single-pass type inspections and falsifiable type claims inside a dedicated Web Worker.  |

### Browser constants

From [`constants.ts`](../src/browser/constants.ts).

| Name                          | Kind  | Signature                      | Summary                                                                                          |
| ----------------------------- | ----- | ------------------------------ | ------------------------------------------------------------------------------------------------ |
| `BROWSER_PROBE_STAGES`        | const | `readonly ['type']`            | Lists the stages a browser claim passes through: `['type']`.                                     |
| `BROWSER_RECEIPT_PREFIX`      | const | `"probe-browser"`              | Names the leading token every browser receipt carries, `'probe-browser'`.                        |
| `BROWSER_PROBE_LIBS`          | const | `readonly ['lib.es2022.d.ts']` | Lists the default root `.d.ts` libraries loaded into the browser worker: `['lib.es2022.d.ts']`.  |
| `BROWSER_PROJECT_PATH`        | const | `"es2022"`                     | Names the default logical project label recorded in browser verdicts and receipts.               |
| `BROWSER_PROBE_DEADLINE`      | const | `10000`                        | Holds the default millisecond budget for one active browser worker inspection.                   |
| `BROWSER_PROBE_WARM`          | const | `30000`                        | Holds the default millisecond budget for worker startup, library cache setup, and boot controls. |
| `BROWSER_PROGRAM_GENERATIONS` | const | `64`                           | Holds the maximum consecutive checks that reuse `oldProgram` before the worker clears it.        |
| `BROWSER_WORKER_SOURCE`       | const | `string`                       | Holds the self-contained classic Web Worker script that hosts the TypeScript `6.x` compiler.     |

### Browser shapes

Wire shapes for browser claims, from [`shapers.ts`](../src/browser/shapers.ts).

| Name                    | Kind  | Signature                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Summary                                                                                    |
| ----------------------- | ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `BROWSER_CASE_SHAPE`    | const | `import("@orkestrel/contract").ObjectShape<{ files: import("@orkestrel/contract").ArrayShape<import("@orkestrel/contract").ObjectShape<{ path: import("@orkestrel/contract").StringShape; text: import("@orkestrel/contract").StringShape; }, false>>; }, false>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Describes the candidate drafts a browser claim asserts about.                              |
| `BROWSER_CONTROL_SHAPE` | const | `import("@orkestrel/contract").ObjectShape<{ files: import("@orkestrel/contract").ArrayShape<import("@orkestrel/contract").ObjectShape<{ path: import("@orkestrel/contract").StringShape; text: import("@orkestrel/contract").StringShape; }, false>>; stage: import("@orkestrel/contract").LiteralShape<readonly ["type"]>; reason: import("@orkestrel/contract").StringShape; }, false>`                                                                                                                                                                                                                                                                                                                                        | Describes a browser negative control: candidate drafts plus where and why they must break. |
| `BROWSER_CLAIM_SHAPE`   | const | `import("@orkestrel/contract").ObjectShape<{ case: import("@orkestrel/contract").ObjectShape<{ files: import("@orkestrel/contract").ArrayShape<import("@orkestrel/contract").ObjectShape<{ path: import("@orkestrel/contract").StringShape; text: import("@orkestrel/contract").StringShape; }, false>>; }, false>; control: import("@orkestrel/contract").ObjectShape<{ files: import("@orkestrel/contract").ArrayShape<import("@orkestrel/contract").ObjectShape<{ path: import("@orkestrel/contract").StringShape; text: import("@orkestrel/contract").StringShape; }, false>>; stage: import("@orkestrel/contract").LiteralShape<readonly ["type"]>; reason: import("@orkestrel/contract").StringShape; }, false>; }, false>` | Describes one browser claim: the candidate case and the negative control that must break.  |

### Browser validators

Total browser guards, from [`validators.ts`](../src/browser/validators.ts).

| Name                 | Kind  | Signature                 | Summary                                                                       |
| -------------------- | ----- | ------------------------- | ----------------------------------------------------------------------------- |
| `isBrowserStage`     | const | `Guard<BrowserStage>`     | Checks whether a value names a browser stage.                                 |
| `isBrowserToolchain` | const | `Guard<BrowserToolchain>` | Checks whether a value names the browser compiler toolchain.                  |
| `isBrowserCase`      | const | `Guard<BrowserCase>`      | Checks whether a value carries a browser case's candidate drafts.             |
| `isBrowserControl`   | const | `Guard<BrowserControl>`   | Checks whether a value carries a browser control's drafts, stage, and reason. |
| `isBrowserClaim`     | const | `Guard<BrowserClaim>`     | Checks whether a value carries a browser claim's case and control.            |
| `isBrowserVerdict`   | const | `Guard<BrowserVerdict>`   | Checks whether a value carries a complete browser verdict.                    |

### Browser formatters and helpers

Pure browser leaves, from [`helpers.ts`](../src/browser/helpers.ts).

| Name                    | Kind     | Signature                                                                                                  | Summary                                                                                                |
| ----------------------- | -------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `normalizeBrowserPath`  | function | `(path: string) => string`                                                                                 | Normalizes a workspace-relative draft path to forward slashes without redundant `.` or `..` segments.  |
| `normalizeBrowserValue` | function | `(value: unknown) => unknown`                                                                              | Returns a canonical value whose plain-object keys are sorted lexicographically for stable hashing.     |
| `computeBrowserDigest`  | function | `(value: unknown) => Promise<string>`                                                                      | Computes the 32-character lowercase SHA-256 hex digest of a canonicalized JSON value using Web Crypto. |
| `collectLibraryClosure` | function | `(files: Readonly<Record<string, string>>, roots?: readonly string[]) => Readonly<Record<string, string>>` | Collects the transitive `/// <reference lib="..." />` closure reachable from `roots`.                  |
| `computeBrowserReceipt` | function | `(verdict: BrowserVerdict, stage: BrowserStage) => string \| undefined`                                    | Computes the `probe-browser:` proof token a browser verdict carries, or `undefined` when unproven.     |
| `formatBrowserProof`    | function | `(verdict: BrowserVerdict) => string`                                                                      | Renders the closing receipt line of a browser verdict.                                                 |
| `formatBrowserReceipt`  | function | `(verdict: BrowserVerdict) => string`                                                                      | Renders the compact receipt summary for a browser verdict.                                             |
| `formatBrowserVerdict`  | function | `(verdict: BrowserVerdict) => string`                                                                      | Renders a complete browser verdict as readable multi-line text.                                        |

### Browser engine

The browser worker coordinator and its factory, from [`BrowserProbe.ts`](../src/browser/BrowserProbe.ts) and [`factories.ts`](../src/browser/factories.ts).

| Name                 | Kind     | Signature                                                     | Summary                                                                                             |
| -------------------- | -------- | ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `BrowserProbe`       | class    | `new (options: BrowserProbeOptions) => BrowserProbeInterface` | Answers single-pass type inspections and falsifiable type claims in a dedicated classic Web Worker. |
| `createBrowserProbe` | function | `(options: BrowserProbeOptions) => BrowserProbeInterface`     | Creates a browser probe backed by one dedicated classic Web Worker running TypeScript `6.x`.        |

## Methods

The public call-signature members of each behavioral interface, one table per interface.

#### `ProbeInterface`

| Method    | Returns            | Summary                                                                     |
| --------- | ------------------ | --------------------------------------------------------------------------- |
| `start`   | `Promise<void>`    | Starts every stage's floor and waits for lint and runtime to warm.          |
| `prove`   | `Promise<Verdict>` | Answers one claim with every stage's evidence after calling `start()`.      |
| `destroy` | `Promise<void>`    | Tears down every stage and releases the processes and the mirror they hold. |

#### `StageInterface`

| Method    | Returns                | Summary                                                                |
| --------- | ---------------------- | ---------------------------------------------------------------------- |
| `start`   | `Promise<void>`        | Begins the warm or joins the warm already begun.                       |
| `inspect` | `Promise<StageResult>` | Inspects one case.                                                     |
| `destroy` | `Promise<void>`        | Tears down the resident tool or the mirror and releases its resources. |

#### `RuntimeStage`

The stage implements the preceding `StageInterface` contract.

| Method    | Returns                | Summary                                                                |
| --------- | ---------------------- | ---------------------------------------------------------------------- |
| `start`   | `Promise<void>`        | Begins the warm or joins the warm already begun.                       |
| `inspect` | `Promise<StageResult>` | Inspects one case.                                                     |
| `destroy` | `Promise<void>`        | Tears down the resident tool or the mirror and releases its resources. |

#### `TypeStageInterface`

`destroy()` abandons inspections and awaits Windows compiler tree termination before removing the
mirror. Each termination utility has the existing `PROBE_DEADLINE` budget of 30,000 ms; the attempts
run concurrently. POSIX teardown retains `SIGTERM`. Warming settles before mirror removal on either
host. The termination attempt remains best effort if the host utility fails.

| Method    | Returns                | Summary                                                                                                           |
| --------- | ---------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `start`   | `Promise<void>`        | Begins the warm or joins the warm already begun.                                                                  |
| `inspect` | `Promise<StageResult>` | Inspects one case, against a caller-named project where the caller names one.                                     |
| `resolve` | `Promise<Project>`     | Resolves one project to the path and digest the stage applies for it. Calls `start()` before reading the project. |
| `destroy` | `Promise<void>`        | Tears down the resident tool or the mirror and releases its resources.                                            |

#### `LintStageInterface`

| Method    | Returns                | Summary                                                                |
| --------- | ---------------------- | ---------------------------------------------------------------------- |
| `start`   | `Promise<void>`        | Begins the warm or joins the warm already begun.                       |
| `inspect` | `Promise<StageResult>` | Inspects one case, under the bound the caller supplies.                |
| `destroy` | `Promise<void>`        | Tears down the resident tool or the mirror and releases its resources. |

#### `OverlayInterface`

| Method   | Returns               | Summary                                                                  |
| -------- | --------------------- | ------------------------------------------------------------------------ |
| `set`    | `void`                | Records one candidate's text against the absolute path it stands in for. |
| `text`   | `string \| undefined` | Reads the candidate text recorded for one absolute path.                 |
| `covers` | `boolean`             | Checks whether a candidate sits beneath one directory.                   |
| `clear`  | `void`                | Releases every candidate.                                                |

#### `ProbeServerInterface`

| Method    | Returns         | Summary                                                                   |
| --------- | --------------- | ------------------------------------------------------------------------- |
| `start`   | `Promise<void>` | Begins serving and awaits the workspace probe's lint and runtime onset.   |
| `destroy` | `Promise<void>` | Releases the transport, the process listeners, and the probe behind them. |

#### `BrowserProbeInterface`

| Method    | Returns                   | Summary                                                                                              |
| --------- | ------------------------- | ---------------------------------------------------------------------------------------------------- |
| `start`   | `Promise<void>`           | Loads the compiler and reachable `.d.ts` closure in the worker and runs boot controls.               |
| `inspect` | `Promise<StageResult>`    | Runs one single-pass type inspection over `files` overlaid on any configured baseline drafts.        |
| `prove`   | `Promise<BrowserVerdict>` | Proves one claim by checking `case` and `control` sequentially and mints a `probe-browser:` receipt. |
| `destroy` | `Promise<void>`           | Terminates the resident worker, revokes owned `blob:` URLs, and releases all listeners.              |

The server's onset promise settles after lint and runtime warm; type warming and boot controls
continue before proof, as [Lifecycle](#lifecycle) documents. Call the onset method before serving
in-process work.

```ts
import { Probe } from '@orkestrel/probe/server'

const probe = new Probe({ workspace: process.cwd(), warm: 90_000 })
await probe.start()
await probe.destroy()
```

## What a probe proves

Measure a performance claim first through a guarded bench block beside the probe test, run by the
`test:bench` script; a settled magnitude then proves through `prove` as an ordinary runtime claim.

A `Claim` is a question with a falsifier attached. Its `case` is the edit you believe is correct.
Its `control` is the same edit deliberately broken, plus the `stage` you say the breakage lands at
and the `reason` in your own words. Both are judged under the TypeScript project the claim's
`project` member names.

Every verdict returned by `prove` carries that explanation unchanged as `Verdict.reason`. The
member reports why the claimant chose the control. No receipt condition reads it, and it still
reaches the token: the reason is part of the control, so it enters `verdict.digest`, and the digest
is a field of the token. Two claims that differ only in the reason's prose are two claims, and they
digest differently.

`verdict.digest` covers these things and nothing else: the case bytes, the control bytes including
the reason, and the workspace those bytes were read against. The workspace enters because probe
rewrites every absolute string in a claim relative to the workspace before hashing, which is what
keeps one commit checked out at two paths reading as one claim. A claim carrying no absolute string
therefore digests the same in every workspace; a claim that carries one digests per workspace, so
compare two such tokens only when both were minted against the same tree.

`prove` runs every stage over the case, then every stage over the control, and returns one
`StageResult` per stage for each. A stage that cannot start throws rather than returning an empty
stage result, so no verdict ever reports a stage that did not run.

The receipt is minted on these conditions together:

- both phases report one stage result per stage; and
- the case produced no issue at any stage; and
- the control produced an `origin: 'claimant'` issue at the stage it declared, and neither phase
  produced an `origin: 'instrument'` issue; and
- every other control stage produced no `origin: 'claimant'` issue.

A control that also breaks somewhere else has falsified the instrument rather than the claim, so no
receipt is minted for it. An `origin: 'instrument'` issue in either phase says the inspection did
not complete, so nothing was learned about the code and no receipt is minted either. An
`origin: 'workspace'` issue in the control decides neither break condition: it names the target
tree rather than the candidate. A case carrying any issue did not run clean and earns no receipt.
The one-stage-result-per-stage condition binds both phases, because the clean-elsewhere condition
reads the control entries a verdict carries: a control that omits a stage would otherwise read as a
stage that stayed clean. `prove` records every stage for both phases, so that condition refuses
only a verdict you assembled by hand and passed to `computeReceipt` yourself.

`Issue.origin` names the party that must act, and the receipt conditions read that value rather
than the message beside it. **A `claimant` issue is a tool's diagnostic about a candidate draft,
and nothing else. Every other claimant fault is a throw.** That invariant is what lets one union
serve both an issue and a failure: without it, a caller's own mistake — a test path no project
collects, a `Claim.project` path that resolves outside the workspace — would arrive as a `claimant`
issue and satisfy the condition that a test which never ran must never satisfy. A `workspace` issue
carries the target tree's own defect, such as a symbolic link in a mutation path, a mutation path
whose existing components cannot be inspected, a specification directory the target tree blocks
probe from creating, a Vitest project the root configuration declares as a path string, into which
the runtime stage can install no overlay, or a covered module the workspace's own configuration
served before the runtime overlay. An `instrument` issue carries this package's own message about an
inspection that did not complete — a specification it could not write, after its directory exists,
for a reason the target tree does not own, a module that ran no test, or a covered module probe's
own loader received and did not resolve. `formatIssue` renders the value first as `[claimant]`,
`[workspace]`, or `[instrument]`, so the ownership survives `formatVerdict`. A clean runtime stage
result means every collected test passed, not that the module reported itself passed.

**A diagnostic about a project belongs to the workspace.** The compiler reports a configuration
fault — a JSON syntax error, an option it cannot apply, a `types` entry or an extended project it
cannot resolve — against a `.json` file, or against no file at all. Either shape raises
`origin: 'workspace'`, `code: 'malformed'`, naming the project in `context`, and the inspection
reports nothing further, unless the named `.json` file is one the claim itself drafted: a claim that
proposes its own `.json` file owns a diagnostic about it like any other draft. The target tree holds
the only file that closes an undrafted configuration fault, so charging a claimant for it would
refuse every receipt that tree could earn until someone repaired a configuration nobody else owns.
The diagnostic's own path is what separates the two, not the compiler's exit code: the supported
majors disagree on that code, and a run reporting a candidate's type error and a run reporting a
malformed project exit alike.

A compiler that ends without diagnostics and without a successful exit raises an instrument
fault. Its message preserves the host's reported termination: a numeric exit code when present,
or a signal ending when no code was reported. A child sending itself `SIGTERM` can be reported as
a numeric exit on Windows, so the diagnostic does not infer a POSIX signal from the requested action.

**Every other diagnostic the run reported is a claimant issue**, whichever file it names. A draft
replaces the file it names, so a consumer of that path is judged against the draft's text and its
diagnostic is the draft's doing. The consequence is worth stating plainly: a workspace whose own
`check` script is red reports those diagnostics against every claim, and no claim earns a receipt
until the tree is green. That is the same reading the gate gives.

**Every message a stage reports is rendered in the workspace's own terms.** The host's directory
layout is removed from each path a message names, in whichever spelling the tool wrote — the
absolute path, the backslash spelling a Windows tool writes, and the `file:` URL a runtime names a
module by. A spelling of the root counts only where a path begins, so a directory whose own name
ends in the root's text keeps its whole path. The runtime stage removes one further name: the
generated sibling it ran, rewritten by exact basename to the declared test's own name.

## Failures

Every failure probe raises while serving a claim is a `ProbeError`. Narrow a caught value with
`isProbeError`, then read two independent members: `origin` is the party that must act and `code` is
the condition that ended the operation. Read `message` to print it and `context` for the detail
behind it.

`origin` carries the same values `Issue.origin` carries, and it answers the question a caller has
to answer first — is this my fault, the target tree's, or the tool's — from a value rather than from
the message. One branch routes every failure this package raises:

```ts
import { isProbeError } from '@orkestrel/probe'

try {
	await probe.prove(claim)
} catch (error) {
	if (!isProbeError(error)) throw error
	if (error.origin === 'claimant') console.log('repair the claim', error.code, error.message)
	if (error.origin === 'workspace') console.log('repair the workspace', error.code, error.message)
	if (error.origin === 'instrument') console.log('report a probe defect', error.code, error.message)
	if (error.code === 'deadline') console.log(error.context?.stage, error.context?.deadline)
}
```

`code` names the repair rather than the party: `refused` changes the value a guard rejected before
work started, `missing` creates or installs the named thing, `malformed` repairs a value that exists
and does not match the contract it is read against, `destroyed` builds a replacement because
teardown is permanent, and `deadline` changes the budget or the work it bounds. Neither axis is
derivable from the other. These are the pairs this package raises:

| Party        | Code        | Raised when                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------ | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `claimant`   | `refused`   | An input is rejected: a path resolving outside the workspace, a caller-supplied name the host refuses to inspect or create — an overlong component and one carrying a NUL byte are the shapes this package meets — a claim the tool guard rejects, a control repeating the case's candidate drafts and test byte for byte, a candidate naming no scoped project, a caller-named project whose diagnostic names no file, or a lint inspection its caller supplied no bound for. |
| `claimant`   | `missing`   | The declared test path names no configured Vitest project, or names one the root configuration does not define.                                                                                                                                                                                                                                                                                                                                                                |
| `claimant`   | `destroyed` | A probe, a server, or a stage is used after its `destroy`.                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `claimant`   | `deadline`  | `ProbeOptions.deadline` expired while the stage was performing claimant-owned work, so the claim outran the budget. That stage was replaced before the next inspection began. The lint stage raises the same pair on its own when the bound its caller supplied stops a diagnostics wait, and a coordinator that armed that bound replaces the pair with its own refusal.                                                                                                      |
| `workspace`  | `refused`   | A mutation path crosses a symbolic link in the target tree.                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `workspace`  | `missing`   | The target tree does not install a tool probe resolves from it, or publishes no binary under that tool's name.                                                                                                                                                                                                                                                                                                                                                                 |
| `workspace`  | `malformed` | The target tree publishes something probe cannot read: an unparsable manifest, a `bin` entry that is not a path, a TypeScript project its own compiler refuses, an unsupported tool version, a mutation path whose existing components cannot be inspected, or a directory it blocks probe from creating for the boot workbench.                                                                                                                                               |
| `instrument` | `malformed` | probe's own tooling could not serve: a boot control that did not report red, a language server frame it could not parse, a schema or verdict of its own it could not validate.                                                                                                                                                                                                                                                                                                 |
| `instrument` | `deadline`  | A stage was not performing claimant-owned work when its budget expired, or a language server did not answer its teardown exchange within the stage's own bound.                                                                                                                                                                                                                                                                                                                |

A TypeScript project whose JSON the compiler cannot parse reaches you as that `workspace` and
`malformed` pair, carrying the compiler's own diagnostic, the stage, and the project you named in
`context`, rather than as the compiler's internal assertion.

An `instrument` failure carries the same meaning it carries on `Issue.origin`: the inspection did
not complete, so nothing was learned about the code. Do not read it as evidence about a candidate.

**The pure leaves are total over a validated claim and not over every value.**
`computeWorkspaceDigest`, `normalizeValue`, and the other exported leaves are written for the
values a `Claim` the guards admit can carry, so a caller that hands one a value `isClaim` would
refuse — a cyclic record, a `BigInt` — gets the host's own `RangeError` or `TypeError` unchanged
rather than a `ProbeError`. Measured on 2026-08-20: `computeWorkspaceDigest(workspace, cyclic)`
raises `RangeError: Maximum call stack size exceeded`, and
`computeWorkspaceDigest(workspace, { n: 1n })` raises
`TypeError: Do not know how to serialize a BigInt`. Validate with `isClaim` before you reach past
`prove` into a leaf.

`isProbeError` reads a global brand rather than the constructor, so it admits a failure raised by a
second copy of this package — a duplicate installation, or the ESM and CommonJS builds loaded
together — where `instanceof` refuses a failure the other copy raised.
The own brand holds the error itself. Recognition requires an `Error` with a non-base prototype,
a declared origin and code, and context members of their declared types. A subclass may replace
`name`. A transparent proxy, a plain branded object, and a lookalike without the brand are refused.

## Prerequisites

probe borrows the target workspace's own toolchain and configuration, so a workspace missing any of
these returns a failure the caller cannot diagnose from the verdict alone. Check them before you
make a claim. A direct `Probe` starts warming through `start()` or an admitted `prove` call.
`ProbeServer` starts the probe during server onset; initialization waits for lint and runtime,
and proof waits for type readiness and the boot controls. See [Lifecycle](#lifecycle) for the tests.

- **A Vitest project whose name the test's path infers.** A test under `tmp/probes/` names the
  `probe` project, and a test under `tests/src/<environment>/` names `src:<environment>`. Any other
  path infers no project, and the runtime stage throws `origin: 'claimant'`, `code: 'missing'`, and
  the declared path in `context` rather than reporting an issue:
  `The runtime stage found no configured Vitest project matching the test path`. A path that infers
  a name the root configuration does not define is refused the same way, with
  `The runtime stage found no configured Vitest project named <name>`. A test that never ran is not
  evidence about the candidate, which is why this is a throw.
- **That project is composed in the root configuration, not declared as a path string.** The
  runtime stage installs its own overlay plugin into each project's configuration so the candidate
  drafts resolve from memory. A project the root configuration names by path carries no such
  plugin, so the stage installs no overlay and runs no test. The stage result carries an
  `origin: 'workspace'` issue, because the party that must act is the workspace owner editing
  `vite.config.ts`:
  `The runtime stage cannot instrument the string-declared Vitest project <name> because its configuration carries no runtime overlay plugin`.
  The project's `include` pattern is not the mechanism: the stage builds an explicit specification
  for the file it wrote, so a project whose glob matches nothing still serves a claim.
- **The directory the declared test path names can be created.** The runtime stage writes a real
  file beside the declared test and creates that file's directory first, recursively, so a claim
  naming a directory the workspace does not hold still runs. A fresh clone holds no `tmp/probes/`,
  because `tmp` is ignored by version control, and a claim declaring a test there creates it. A
  directory the host refuses to create — a file already occupies the path, or its parent denies
  writing — reports an `origin: 'workspace'` issue:
  `The runtime stage could not write the generated specification (<reason>)`, where `<reason>` is
  the host's own `mkdir` failure.
- **A root `tsconfig.json` that resolves at least one input.** The type stage checks the claim's
  test file against the root project, because a test needs the Vitest and Node globals the scoped
  projects remove.
- **Every project the warm builds must resolve.** The type stage's warm builds incremental state
  for the root `tsconfig.json` and each `configs/src/tsconfig.<name>.json` and
  `configs/app/tsconfig.<name>.json` present, because every inspection awaits that warm. A project
  the compiler refuses raises `origin: 'workspace'`, `code: 'malformed'` naming the project, for
  every claim whichever project it names.
- **The workspace's `typescript`, `oxlint`, and `vitest` are the same resolved files probe
  resolves.** probe reads each of them from the target workspace's `package.json`, never from its
  own dependencies, and reports the resolved versions on `Verdict.toolchain`. A verdict predicts
  the gate only while probe and the gate read one installed copy of each tool.

Declare `@orkestrel/probe` as a development dependency of the workspace it inspects. Its
`typescript` and `vitest` tools are optional peers, with ranges `^6.0.3 || ^7.0.2` and
`^4.1.12 || ^5.0.5`. Probe resolves them and `oxlint` from that workspace when a direct probe is
constructed or a server begins onset. Starting refuses TypeScript majors outside 6 and 7 before
a stage starts. Vue workspaces can retain TypeScript 6 while other workspaces use TypeScript 7.

The type stage resolves `tsc` through `typescript/package.json` and its `bin` field. It requires
neither an in-process compiler API nor an exported `typescript/bin/tsc` subpath. Printed diagnostics
decide its result, so the differing TypeScript 6 and 7 exit codes do not change a verdict. The
runtime stage uses the mode-first `createVitest` overload: Vitest 4.1.12 requires that form, and
Vitest 5.0.5 retains it as a deprecated overload. The `oxlint` package carries no peer range.

TypeScript 7's `--showConfig` can succeed with partial JSON for a malformed project. Before
returning a project's identity, the type stage therefore validates it with `--noEmit` unless
warming or an earlier unoverlaid check already validated it. Configuration diagnostics name the
caller’s project rather than the generated scratch configuration.

Runtime eviction removes the generated file from Vitest 4's results cache. Vitest 5 exposes no
per-file cache eviction API, so the stage calls its public `clearCache()` method after each run.
That call clears results, dependencies, and filesystem module caches. The per-file FIFO cleanup
instrument applies only to Vitest 4; the runner-retention test checks both versions for generated
specifications left in the results cache.

Vitest 4 installs its termination handlers synchronously; Vitest 5 installs them after resolving
configuration. Probe removes handlers registered within the factory's async context before signal
delivery and preserves handlers the host registers outside that context, including during warming.

## Registering the server

The package installs a `probe` binary and publishes the `prove` Model Context Protocol tool over a
stdio transport. Register the resolved JavaScript entry and run it with the harness's own Node:

```json
{
	"mcpServers": {
		"probe": {
			"command": "node",
			"args": ["node_modules/@orkestrel/probe/dist/bin/main.js"],
			"cwd": "/srv/checkout"
		}
	}
}
```

Register that entry rather than a global install, an `npx` invocation, or the `node_modules/.bin`
shim. The shim is a shell script on POSIX hosts and a batch file on Windows, and spawning the
JavaScript entry with the current executable is the form that survives both.

In Codex, mark this server as required so a workspace refusal stops session creation and prints
its cause. The configuration values are:

```text
[mcp_servers.probe]
command = "node"
args = ["node_modules/@orkestrel/probe/dist/bin/main.js"]
cwd = "/srv/checkout"
required = true
```

No `startup_timeout_sec` override is required by the measured onset: M-A after the warm change
reported veneer at 7.107–7.939 s, scaffold at 3.171–4.051 s, and probe at 1.489–1.744 s, all within
Codex's 10 s default. Those are runs 1–3 per workspace in `warm2-reading-<workspace>-<run>.json`,
on LAPTOP-SBG38B5J, Windows, 2026-10-05; see [Cost](#cost) for the samples and host load.

M-E used Codex CLI 0.159.2 and Claude Code 2.1.285 on LAPTOP-SBG38B5J, Windows 11 Home
10.0.26300 x64, i7-10700, on 2026-10-05, against build `058a946`, with Node 24.21.0 and the tool
versions in [Cost](#cost). Codex's refusing run with `required = true` exited 1 before an agent
turn, reporting `required MCP servers failed to initialize: probe` and the unreadable TypeScript
manifest cause. Its healthy run and metadata follow-up initialized at the default timeout.
Claude Code connected and discovered `mcp__probe__prove` in both its healthy and refusing runs;
those runs did not ask Claude to call the tool or display a tool-call refusal.

The measured client commands used `codex exec --ignore-user-config --ephemeral --json` with
the preceding server values passed through `-c`, and
`claude -p --mcp-config tmp/onset/claude-CASE.json --strict-mcp-config` with prompts requesting
tool names only; `CASE` selects the healthy or refusing fixture. These local stdio runs used
the clients' existing login sessions and requested no tool execution or approval. Records are
`tmp/onset/client-codex-{healthy,refusing,discovery}.json` and
`tmp/onset/client-claude-{healthy,refusing}.json`, summarized in `tmp/onset/readings.md`.
CPU snapshots were 0%, 4%, and 83% for those Codex runs and 1% and 7% for the Claude runs;
editor services and idle tool servers remained present.

An onset refusal answers `initialize` with JSON-RPC code `-32000`, the classified message, and
`{ origin, code }` data. The bin prints one `[origin] code: message` line to stderr and retains
exit status 1 until input ends, including after a later admitted call repairs the workspace;
discovery remains available. Proof: “refuses initialize, keeps discovery, repairs a blocked
workbench, and preserves exit one” in [main.test.ts](../tests/src/bin/main.test.ts).

These facts decide whether a hand-written client works, and each fails silently when it is wrong:

- **The transport is newline-delimited JSON.** One JSON-RPC message per line, terminated by `\n`. A
  client that frames requests with `Content-Length` headers — the way a Language Server Protocol
  client does — gets no reply and no error. That framing is correct for this package's _lint stage_,
  which speaks the Language Server Protocol to Oxlint, and wrong for its _server_. Both live in this
  one package, which is how the mistake gets made.
- **A current-revision request carries reserved `_meta` keys.**
  `io.modelcontextprotocol/protocolVersion` and `io.modelcontextprotocol/clientCapabilities` are
  both required; `io.modelcontextprotocol/clientInfo` is optional and must be a valid identity when
  present. A request carrying the version alone is refused with
  `-32602 Invalid params: malformed modern request metadata`, which reads like a server defect and
  is not. A version the server does not implement is refused differently, with
  `-32022 Unsupported protocol version` and a `data.supported` list; measured on 2026-08-20 that
  list is `2026-07-28`, `2025-11-25`, and `2025-06-18`.

The server answers the handshake era and the current revision together. `ProbeServer` snapshots
the supplied `ProbeOptions` and resolves the workspace at construction. `start()` attaches the
transport and begins workspace onset; repeated calls share its setup promise. `destroy()` releases
the probe and the listeners owned by the server. See [Lifecycle](#lifecycle) for the regression
tests of onset and teardown.

A handshake-era `tools/call` may carry `_meta.progressToken`, including `0` or an empty string.
The token does not change the verdict or its receipt. Probe emits no progress reports of its own;
the call still completes with its result when the claim finishes.

**A successful `tools/call` answers with the `Verdict` record and its rendered text together.** The
result carries the record in `structuredContent` and a single `content` entry of `type: 'text'`
whose text is what `formatVerdict` rendered: the identity, claim, toolchain, project, and reason
lines, then every case and control stage, then the closing line. That closing line is where the
receipt lives in the text block, spelled `receipt <token>` when the claim proved itself and
`no receipt` when it did not, so a client reading the text block reads the outcome from its last
line rather than inferring it from the rest. A client reading the record reads `verdict.receipt`
instead: it carries the token itself, and it is absent when the claim was not proven.
`structuredContent` is the record `prove` returns in this process, unchanged, so a client reads
`verdict.id`, `verdict.digest`, `verdict.receipt`, and the per-stage `elapsed` values as data
rather than off the prose. The `@orkestrel/mcp` client's outcome carries that record alone and
drops the content blocks, so a caller of that client who wants the rendered form calls
`formatVerdict` from `@orkestrel/probe` on the record, or reads the text block off the raw wire.

**The text block carries `formatVerdict`'s prose rather than the record's serialized JSON, which
departs from the specification's recommendation.** The tools specification recommends that a tool
returning structured content also return the serialized JSON in a text content block. The receipt's
closing line has to stay quotable verbatim, so the text block keeps the rendered form and the record
travels beside it in `structuredContent`. A client that wants the serialized JSON serializes
`structuredContent` itself.

**The server publishes a key bound above the `@orkestrel/mcp` default, because a verdict's breadth
is the claimant's.** That package bounds a produced tool-call result by its total enumerable key
count as well as by its bytes, and applies one bound to inbound metadata and to produced tool
content alike; its default leaf is sized for metadata. Measured on 2026-08-27 against
`@orkestrel/mcp` 0.0.25, over the `Verdict` shape this page documents, a verdict costs 38 keys with
no issues and 11 more for each issue a stage reports, so under the default a verdict whose control
refuses one declaration travels and the next
one does not — and it fails by replacing the whole answer with `-32603 Server execution returned an
invalid tool result` rather than by dropping the record alone. A whole result carrying the record
beside its rendering costs 44 keys plus 11 for each issue, so the published bound of 4096 keys
carries a record reporting up to 368 issues. That bound also widens the inbound `_meta` key bound,
deliberately: bytes and depth still bind there, the 16 KiB metadata byte limit is unchanged, and
the process on the other end of a stdio transport is the harness that spawned this one.

**The reply falls back rather than failing, and the receipt answers at every size.** The server
admits each answer against those bounds before returning it and takes the widest one they admit.
Past 368 issues the record is refused and the result carries the rendered text alone. Past the
4 MiB content bound the rendered text is refused too, and the result carries what `formatReceipt`
renders instead: the identity and claim lines, the reason when present, and the same closing
receipt line. A client therefore reads the outcome off the last line of the text block whichever
answer arrived.

**The `@orkestrel/mcp` stdio client drives claims through this entry.** It spawns the shipped
`dist/bin/main.js`, negotiates the era itself, lists `prove`, and hands back the record described
earlier. [`main.test.ts`](../tests/src/bin/main.test.ts) runs that round trip against the built entry
on the current revision and through the legacy projection. The M-E client readings described
earlier establish connection and discovery only; Codex and Claude Code claim execution and
installed-tarball use were not measured in those runs.

**The advertised schema is wider than the admission rule, at `Draft.path`.** The `prove` tool
publishes `compileSchema(CLAIM_SHAPE)` and admits a call with `isClaim`, and the two agree on every
member but `Draft.path`: the schema constrains it to a non-empty string, while the guard also
refuses an absolute path and one that traverses out of the workspace. No JSON Schema keyword
expresses that rule, so a claim naming `../../etc/hosts` satisfies the advertised parameters and is
refused. The refusal names the members it read — `The prove tool refuses case.files.0.path: a draft
path must stay inside the workspace, which the advertised schema does not constrain` — so a client
that satisfied the schema is told which path to change rather than that its claim was invalid.

## The claim that earns a receipt

This claim earns a receipt in this workspace. Run it verbatim.

```ts
import type { Claim } from '@orkestrel/probe'
import { Probe } from '@orkestrel/probe/server'

const claim: Claim = {
	project: 'configs/src/tsconfig.core.json',
	case: {
		files: [
			{
				path: 'src/core/factories.ts',
				text: "export function createGreeting(): string {\n\treturn 'hi'\n}\n",
			},
		],
		test: {
			path: 'tmp/probes/greeting.test.ts',
			text: "import { expect, test } from 'vitest'\nimport { createGreeting } from '../../src/core/factories.js'\ntest('greets', () => expect(createGreeting()).toBe('hi'))\n",
		},
	},
	control: {
		files: [
			{
				path: 'src/core/factories.ts',
				text: "export function createGreeting(): number {\n\treturn 'hi'\n}\n",
			},
		],
		test: {
			path: 'tmp/probes/greeting.test.ts',
			text: "import { expect, test } from 'vitest'\nimport { createGreeting } from '../../src/core/factories.js'\ntest('greets', () => expect(createGreeting()).toBe('hi'))\n",
		},
		stage: 'type',
		reason: 'a string returned as a number must not compile',
	},
}

const probe = new Probe({ workspace: process.cwd() })
const verdict = await probe.prove(claim)
verdict.digest // 'bdf03e5dfd6bd413ead671c7a2940fcf'
verdict.receipt?.startsWith(`probe:${verdict.digest}:type:`) // true
await probe.destroy()
```

To inspect only the runtime stage, pass the case from the preceding claim directly to `RuntimeStage`.
This runs no type or lint stage and does not issue a `Probe` receipt.

```ts
import { RuntimeStage } from '@orkestrel/probe/server'

const runtime = new RuntimeStage(process.cwd())
try {
	const result = await runtime.inspect(claim.case)
	result.stage // 'runtime'
	result.issues // []
} finally {
	await runtime.destroy()
}
```

The full Probe example depends on these details:

- **The candidate file lives under `src/`.** It is checked against `configs/src/tsconfig.core.json`,
  the same scoped project the workspace's own `check:src:core` script runs.
- **The candidate satisfies the target workspace's own lint rules.** The case runs through the lint
  stage as well as the type stage, so a candidate the workspace's Oxlint configuration refuses earns
  no receipt however cleanly it compiles. This repository's policy plugin admits a module function
  only in a function-kind file, which is why the candidate is `src/core/factories.ts` rather than a
  name of its own. Read the target's rules before you choose a candidate path.
- **The control differs from the case.** `prove` compares the control against the case byte for
  byte — every candidate draft, paired by position, and the test — and refuses a control that
  repeats all of them, with `origin: 'claimant'` and `code: 'refused'`, before any stage inspects
  the claim. A control byte-identical to its case cannot break, so it never produces the
  `origin: 'claimant'` issue a receipt requires, and the only receipt it could earn is one
  nondeterminism minted for a falsification that never happened. The comparison reads the bytes, so
  varying the control's `stage` or its `reason` alone does not admit it.
- **The test imports the candidate through a relative specifier.** The runtime stage serves the
  candidate's text at the path the claim declared, so `../../src/core/factories.js` resolves to the
  supplied text rather than to a file on disk.
- **The test imports `test` and `expect` from `vitest`, and asserts.** A bare `test(...)` fails at
  runtime with `test is not defined`, and at a version-controlled path a body that asserts nothing
  adds the lint issue `Test has no assertions`. Both are charged to the claim.

This claim carries no absolute string, so `verdict.digest` is the same in any workspace that runs
it. Change the control's `reason` and the digest changes with it, because the reason is part of the
control the digest covers. The tool versions and the project digest in the receipt are this
workspace's, and `tests/guides.test.ts` re-runs this claim and asserts the token this page carries.

## Reading a receipt

A receipt is a `RECEIPT_SEPARATOR`-separated token with this grammar:

```text
<prefix>:<digest>:<stage>:typescript@<version>:oxlint@<version>:vitest@<version>:<project>@<options>
```

- `<prefix>` is the value of `RECEIPT_PREFIX`, so a token found away from its verdict names itself.
- `<digest>` is the claim digest: the case and the control the verdict answered, read against this
  workspace.
- `<stage>` is the stage the control declared and broke at.
- A tool field per resolved tool follows, spelled `<name>@<version>`, in the order `typescript`,
  `oxlint`, `vitest`.
- `<project>@<options>` closes the token: the workspace-relative TypeScript project that judged the
  candidates, and the digest of the compiler options it resolved to.

**Parse the project field as the remainder, not as another split.** A workspace-relative project
path may contain `:` and `@`. Split on `RECEIPT_SEPARATOR`, read the prefix, the digest, the stage,
and the tool fields as one field each, rejoin everything after the `vitest` field with that
separator, and read `<options>` as everything after that remainder's closing `@`. That rule stays
total for a project path containing either character.

The call's identity is deliberately absent from the token. It carries no integrity, and it is the
only value that would stop two honest runs of one claim from producing one comparable string.

**Verify a receipt by recomputation, or by re-running the claim.** Recompute it, holding the claim
and the workspace, by reading the digests the verdict carries. Or re-run `prove` over the same claim
and compare the two strings byte for byte: two runs of one claim in one workspace produce one token.

**probe holds no key.** The token is a function of public inputs, so anyone can type a well-formed
receipt. It is a statement of the conditions a verdict was reached under, not an authenticator, and
it is worth exactly what the reader's own recomputation is worth.

**probe executes caller-supplied test code with the host's privileges.** The runtime stage writes
the claim's test to a real file in the target workspace and runs it through the workspace's Vitest.
That code can read and write the checkout, open sockets, and reach the network. A receipt says
nothing about what the test did while earning it. Each specification runs in its own Vitest worker,
so one claim's module state, globals, and environment do not reach the next; nothing about that
worker contains a filesystem write, a loopback bind, or an outbound request.

## What a receipt does not vouch for

`Claim.project` is the one configuration input the caller chooses, which is why the receipt records
its resolved path and the digest of its compiler options. A receipt minted under a permissive
project names that project, so a reader comparing it against the gate's own project refuses it on
sight.

These configurations remain outside the token, and no receipt vouches for them:

- `.oxlintrc.json`, which the lint stage reads;
- `vite.config.ts`, which the runtime stage reads;
- the root `tsconfig.json`, against which the claim's test file is checked.

These are the same files the workspace's own `lint:check`, `test`, and `check` scripts read. A
caller that weakens one has defeated the gate itself, and no receipt vouches for a workspace against
itself.

The project digest is the digest of the `compilerOptions` member of `tsc --showConfig -p <project>`,
read against the mirrored copy of the project with the mirror as the current directory, so the
digest and the check read one set of files. `computeWorkspaceDigest` canonicalizes the record: a
relative path the project declares that points outside the workspace root resolves against the
mirror's own ancestors, and the mirror carries nothing such a path names. It still **moves with the
TypeScript version**, because a compiler decides which options it resolves and how it spells them.
That is contained rather than surprising: the token already names `typescript@<version>`, so any
policy pinning a digest already pins the version.

Further limits belong beside those:

- **A control need not be a mutation of its case, and probe applies no relatedness rule.** `Control`
  carries its own `files` and `test`, so a caller can pair a clean case with unrelated broken code
  and satisfy every receipt condition. Any approximation of relatedness strict enough to catch that
  pairing also refuses controls this package deliberately admits, so none is applied. `prove`
  refuses only a control repeating the whole case byte for byte, and that refusal answers
  nondeterminism rather than relatedness. **Judging a control against its case is the reader's
  obligation.** The claim digest binds the case and the control together, so the pairing a
  token was minted over is there to be read.
- **The overlay is the only thing that serves a candidate's bytes to the runtime stage.** A Vite
  filesystem module cache that answered a covered path from disk would run the file the workspace
  holds rather than the candidate the claim supplied. Measured on 2026-08-24, the string
  `fsModuleCache` appears nowhere in the installed `vite@8.2.2` tree, so there is no such option to
  set and none to defeat. The standing guard is the runtime stage's serve detection rather than a
  version pin: a covered module reachable from the generated specification that the overlay never
  served reports an issue, whatever served it instead. See
  [What the runtime overlay serves](#what-the-runtime-overlay-serves).
- **Write and delete containment does not bound reads.** TypeScript and Oxlint can inspect files
  outside the workspace through a symlinked candidate path, and a contained `Claim.project` can
  reach outside through `extends`, `files`, `include`, or project references. A receipt does not
  vouch that those reads stayed inside the workspace.

That split is deliberate rather than accidental, and § What containment reaches states it as a rule
rather than as a limit on the token.

## What containment reaches

Containment is not one rule, and the difference between its rules decides what an untrusted claim
can do.

**Every path a claim carries is contained lexically.** `isDraft` refuses an absolute `Draft.path`
and one that traverses out of the workspace, and `resolveWorkspaceFile` refuses the same shapes
again when the stage resolves it. `Claim.project` passes the same rule.

**A write or a delete is contained physically as well.** Before probe creates a directory, writes a
generated specification, writes a boot dependency, or unlinks one, it walks the path's existing
components and refuses a symbolic link at any of them with
`Path crosses a symbolic link: <path>`; it then refuses any component whose resolved path leaves
the workspace. The symbolic-link refusal is `origin: 'workspace'`, `code: 'refused'`, because the
link belongs to the target tree. A native fault while inspecting an existing component is
`origin: 'workspace'`, `code: 'malformed'`, and retains that fault on `cause`.

The walk and the write that follows it are separate calls, so a concurrent process can move a
component between them. What that reaches is not uniform, and the difference is worth stating
exactly. **Exclusive creation and final-component removal are closed.** probe creates every file
it puts in a target with the `wx` flag, which fails rather than following a symbolic link or
overwriting a file that appeared after the walk, and an unlink names the final component itself
rather than what it points at. **An overwrite refuses symbolic-link and gone-file swaps.** A boot
dependency is overwritten through a descriptor opened `O_WRONLY | O_NOFOLLOW` and truncated
through that descriptor — a Windows host refuses the numeric `O_TRUNC` without `O_CREAT` as
`EINVAL`, and the descriptor reaches the file the open bound — which fails on a symbolic link
standing at that component and on a target that has gone since the walk saw it — while
**hard-link aliasing remains open**: a regular file swapped for a hard link to a
same-filesystem file outside the workspace passes that flag set, because `O_NOFOLLOW` refuses
symbolic links, not hard-linked inodes. Where a host's Node build defines no `O_NOFOLLOW`, that
flag contributes nothing to the flag set and an overwrite there follows a link the walk did not
see. **A directory component is open.** A directory swapped for a symbolic link after the walk
redirects the create, and closing that needs a traversal pinned to file descriptors: Node exposes
`O_NOFOLLOW` and no descriptor-relative call to apply it through, so this package cannot walk and
write through one set of descriptors. Read physical containment as covering the claim inputs and
the target tree as the walk inspected it, plus what the closed set holds at the moment probe
writes or unlinks a final component.

**The type stage writes only into its own mirror.** Every candidate draft it reads is written under
`TYPE_MIRROR`, at the mirrored spelling of the path the draft declared, so a draft never reaches the
path it names in the target tree and a draft naming a path the workspace does not hold leaves
nothing behind. The mirror is refreshed from the workspace before each inspection and released with
the stage, and the mirror is this stage's own tree: where the workspace holds a file at a path a
draft declares a directory under, the mirrored copy of that file is removed so the draft can be
written, and the next refresh restores it.

The stale-resource sweep retains an owner whose liveness cannot be judged. `matchesLiveProcess`
keeps its invalid-identity guard and uses process 0.0.16's `inspectProcess` for the host probe. An
indeterminate answer preserves the resource; only confirmed absence permits the sweep to remove it.

**A read is contained lexically only, and that is the reach to plan for.** The mirror carries
regular files inside the workspace only: a symbolic link is not carried, so a file reached only
through one is absent from the mirror and the compiler reports what its absence causes, as a
claimant issue like any other. Of the workspace-root `tmp/` directory the mirror carries only
`tmp/probes/`, because the scaffold tmp layout keeps nothing else there that an inspection reads,
and a consumer's ignored data must never be read or copied; the match is the lowercase `tmp`
spelling exactly, and a `tmp` directory below the root is walked like any other. A candidate path beneath an in-workspace symbolic link resolves to a
file outside the workspace, and Oxlint, which reads the workspace directly rather than a mirror of
it, inspects it there. A `Claim.project` that reaches outside the workspace through `extends`,
`files`, `include`, or project references reaches nothing there: the type stage reads a project
against the mirror, so a relative path that points outside the workspace resolves against the
mirror's own ancestors, and the mirror carries nothing such a path names.

Measured on 2026-08-20: with `link` a symbolic link to a directory outside the workspace,
`isDraft({ path: 'link/secret.ts', text })` returns `true`,
`resolveWorkspaceFile(workspace, 'link/secret.ts')` returns the contained spelling whose real path
is outside the workspace, and the mutating form of the same call throws a `ProbeError` carrying
`origin: 'workspace'`, `code: 'refused'`, and
`Path crosses a symbolic link: link/secret.ts`. A contained `tsconfig.json` whose `extends` names an
absolute path outside the workspace resolved to a different options digest from the same project
without it, so the outside file was read.

Read this as the reason the front of this guide gives a probe a workspace and a caller you already
trust with a shell, rather than as a hole to work around. A caller that can supply a claim can
already supply test code the runtime stage runs.

## What the lint stage does not see

**A path the workspace's version-control ignore excludes is a path the lint stage reports nothing
for.** Oxlint's language server honours `.gitignore`, and it does so for text supplied from memory
exactly as it does for a file on disk. The stage reports a clean stage result, not a skipped one.

This reaches the flagship claim stated earlier: its test lives at `tmp/probes/greeting.test.ts`, and
`tmp` is ignored in this workspace, so the lint stage inspects the candidate `src/core/factories.ts`
and reports nothing about the test. Measured on 2026-08-20: the same three-line text carrying an
unused binding and a `debugger` statement returns 0 issues at `tmp/probes/lint-ignored.test.ts` and 2
issues at `tests/src/core/lint-tracked.test.ts`.

`.gitignore` alone causes this: `tmp` appears there and in no other ignore file this workspace
carries. Put every candidate draft you want linted at a path version control tracks.

## How the lint stage speaks the protocol

The lint stage owns the workspace, the candidate's identity, and the projection from a diagnostic to
an `Issue`. `@orkestrel/lsp` owns everything between them, and the hookup is fixed:

- **The transport is `createLSPStdioTransport` from `@orkestrel/lsp/server`.** Its command vector
  is the current executable, the entry `resolveWorkspaceBinary` resolves for `oxlint` in the target
  workspace, and `--lsp`; its directory is that workspace. The child is therefore the workspace's
  own installed Oxlint entry rather than a `node_modules/.bin` shim, for the reason the
  **Prerequisites** section earlier gives.
- **The client is `createLSPClient` from `@orkestrel/lsp`,** over that transport, with the
  workspace's `file://` URL as its `workspace` option and a 2 s `timeout` option. That option bounds
  the `initialize` and `shutdown` exchanges and the destroy-time settlement, and it does not reach
  the diagnostics an inspection waits for. The transport's `grace` option is 1 s, half that
  deadline, so a child that ignores its ending is signalled and released inside the client's own
  wait for the close.
- **Each candidate reaches the server through the `open` method.** The stage supplies the URL the
  declared path names, the language identifier `inferDocumentLanguage` selects for that path, the
  candidate's text, and the signal its caller supplied, then closes the document. Nothing is written
  to disk. That signal is what bounds the diagnostics wait, so the stage mints no bound of its own
  for it: a second bound would race the caller's, and which one answered would depend on scheduling.
  `Probe` passes the deadline it already armed for the inspection, so one budget covers the wait and
  reports the overrun.
- **The published span reaches `Issue.range` unconverted.** The client advertises UTF-16 positions
  and the protocol numbers lines and characters from zero, which is the coordinate basis
  `Issue.range` stores, so this stage copies each coordinate rather than adjusting one. The type
  stage lowers the compiler's one-based line and one-based UTF-16 column by one each, and the
  runtime stage lowers a Vitest frame's line by one because that frame numbers from one.
  `formatIssue` is the only place the one-based line a reader opens is derived.

Each limit that split produces is the client's decision rather than this package's:

- **The client declares the capabilities and selects the diagnostics path.** It advertises UTF-16
  positions, document synchronization, published diagnostics, and pulled diagnostics, then reads the
  server's `initialize` result: a server declaring `diagnosticProvider` is pulled, and every other
  server is awaited for its published notification. The stage declares nothing and selects nothing,
  so a change in that selection reaches this stage through the package rather than through a switch
  here. Measured on 2026-08-26, Oxlint's language server reports version 1.80.0, declares
  `textDocumentSync` with `openClose`, and declares no `diagnosticProvider`, so its diagnostics
  arrive on the published path.
- **A server that declares no `openClose` synchronization admits no candidate at all.** The client
  refuses the open before any text reaches that server, and the inspection reports the refusal as a
  stage fault.
- **A published diagnostic the client refuses reaches no `Issue`.** The client validates every
  diagnostic in a notification and drops the whole notification when one fails, so that inspection
  waits out the caller's bound and reports the stop rather than returning a partial answer.

## What the runtime overlay serves

The runtime stage does not execute the test the claim declared. It writes that text to a fresh
sibling file and runs the sibling, and it installs the claim's `Case.files`, and only those, in the
overlay a Vite plugin reads. The type stage differs: it records the declared test at its declared
path alongside every candidate draft, and checks the text there. So the file one stage checks and
the file the other executes are not the same file, and a test that reads its own location sees the
generated sibling — which is why the runtime stage rewrites that name out of every message it
reports.

**A query is stripped for the lookup and kept for the transform.** The overlay is keyed by path, and
a Vite id carries its transform selectors after the first `?`. Resolution cuts the id at that
character, looks the path up in the overlay, and hands the suffix back on the id it returns; loading
cuts the same way and serves the candidate's text. So `../../src/value.ts?v=123` imports the
candidate's module and `../../src/value.ts?raw` imports the same candidate's text as a default
export, and every selector the importer wrote reaches whichever plugin owns it.

**A bare specifier is Vite's to resolve.** The overlay's resolver declines a specifier that is
neither relative nor absolute rather than guessing where the workspace would place it, so Vite
resolves it under the workspace's own configuration. The overlay's loader still runs first on the id
that resolution produced, so a bare import landing on a covered path reads the candidate's bytes.
This package holds no second copy of that resolver.

**A covered module served by anything else is reported rather than passed over.** After the run, the
stage takes each covered path its own loader never served and asks whether the generated
specification's module graph reaches that path through importers. One that is reachable was served
by something other than the overlay, and the party follows how far the id travelled. A loader of
probe's that never received the id means the workspace's own configuration answered first, reported
as `The workspace configuration served this module before the runtime overlay` with
`origin: 'workspace'`. A loader of probe's that received the id and did not match it is this
package's own resolution missing, reported as `The runtime overlay did not resolve this module` with
`origin: 'instrument'`. Reachability is what bounds the reading to this run: a resident runner keeps
module nodes from earlier inspections, and membership alone would report a candidate this claim
never imported.

## Lifecycle

The following contracts name their regression tests; the measured observations and the unproved
survivor rule are identified separately.

- **Onset.** Construction defers warming until `Probe.start()` or an admitted `prove` call;
  repeated onset calls join the same work (test: “defers construction, joins onset, and refuses
  start after teardown” in [Probe.test.ts](../tests/src/server/Probe.test.ts)).
  Server startup constructs the probe before a tool call, and `initialize` waits for lint and
  runtime while the type warm continues behind it (test: “answers initialize while the type warm
  is held open without an admitted call” in
  [ProbeServer.test.ts](../tests/src/server/ProbeServer.test.ts)).
- **Type readiness.** Every admitted `prove` call waits for type warming and the boot controls
  before inspection; `ProbeOptions.warm`, defaulting to `PROBE_WARM` at 90,000 ms, bounds type
  warming separately from `ProbeOptions.deadline` (tests: “waits for a type warm beyond the
  inspection deadline and then proves” and “bounds a type warm, spends replacements, and recovers
  for a later prove” in [Probe.test.ts](../tests/src/server/Probe.test.ts)).
  A failed type warm reaches the next call with its original cause even if an automatic
  replacement has armed (tests: “retains a failed type warm for the next prove and recovers after
  replacement”, “reports a failed type warm even when its automatic replacement has armed”, and
  “consumes a failed type refill at the queued call and serves the next claim”
  in [Probe.test.ts](../tests/src/server/Probe.test.ts)).
- **Admission.** Each stage has its own pool with one resident stage and exclusive leases, admitting
  inspections in arrival order; project resolution takes a type-stage lease in that same order
  (tests: “admits one inspection per stage at a time, in arrival order” and “serializes project
  resolution against a live type inspection” in
  [Probe.test.ts](../tests/src/server/Probe.test.ts)).
- **Creation and replacement.** The pool's creation hook holds a deadline over stage warming:
  `warm` for type, `deadline` for lint and runtime; a silent lint initialization spends the
  bounded replacement attempts instead of holding onset indefinitely (tests: “spends silent
  initializes through the coordinator deadline” and “bounds a type warm, spends replacements,
  and recovers for a later prove” in [Probe.test.ts](../tests/src/server/Probe.test.ts)).
  `PROBE_RESTARTS` bounds failed warms and idle losses, and an explicit start restores a spent
  stage before the next claim (tests: “spends failed warms, unwraps their refusal, and rearms
  after repair” and “spends the floor on used idle loss and restores it through start without a
  failed claim” in [Probe.test.ts](../tests/src/server/Probe.test.ts)).
  This replaces 0.0.20's retry-once arming with pool replacement and a retained type-warm failure
  for the next caller (tests: “spends failed warms, unwraps their refusal, and rearms after repair”
  and “reports a failed type warm even when its automatic replacement has armed” in
  [Probe.test.ts](../tests/src/server/Probe.test.ts)).
- **Oxlint loss.** An unexpected lint exit starts replacement without a claim, and an exit during
  inspection preserves the exit diagnosis before a later claim uses the replacement (test:
  “recovers an idle lint exit and serves after an exit during a claim” in
  [Probe.test.ts](../tests/src/server/Probe.test.ts)).
  Intentional teardown leaves `LintStageInterface.exit` pending (test: “joins initialize and leaves
  exit pending after teardown” in [LintStage.test.ts](../tests/src/server/stages/LintStage.test.ts)).
- **Inspection expiry.** The inspection deadline begins after admission, and expiry replaces the
  affected stage before later work uses it (tests: “expires only the active inspection, cleans its
  revision, and serves a queued claim”, “replaces a type stage its deadline destroyed”, and
  “replaces a lint stage its deadline destroyed” in
  [Probe.test.ts](../tests/src/server/Probe.test.ts)).
- **Freshness.** Type and runtime inspections read changed dependency contents again (test:
  “changes its verdict after an imported dependency changes on disk” in
  [TypeStage.test.ts](../tests/src/server/stages/TypeStage.test.ts) and
  [RuntimeStage.test.ts](../tests/src/server/stages/RuntimeStage.test.ts)).
  A type stage retains a project's resolved configuration for its lifetime (test: “reads one
  project configuration for the life of the stage” in
  [TypeStage.test.ts](../tests/src/server/stages/TypeStage.test.ts)); after changing tool
  configuration, destroy the probe and construct another.
- **Teardown.** End of input releases the server's lint child, and end of input during setup
  closes without a refusal on stderr (tests: “answers initialize with a live lint child and
  releases it at input end” and “closes input during setup without stderr and exits zero” in
  [main.test.ts](../tests/src/bin/main.test.ts)).
  Teardown cuts an in-flight warm, releases the emitter, and makes subsequent starts refuse
  (tests: “cuts a warm on teardown without surfacing an arm refusal”, “destroys idempotently and
  releases the listeners its host registered”, and “defers construction, joins onset, and refuses
  start after teardown” in [Probe.test.ts](../tests/src/server/Probe.test.ts)).
  Server teardown removes its own listeners and preserves a host's readers and signal handlers
  (tests: “returns the process it seized, and settles once”, “keeps a signal listener a host attached
  while it was serving”, and “keeps delivering to a reader that started reading while it was
  serving” in [ProbeServer.test.ts](../tests/src/server/ProbeServer.test.ts)).
  Runtime cleanup that exceeds the coordinator deadline is abandoned (test: “serves a claim after
  abandoning a runtime cleanup blocked by a FIFO” in
  [Probe.test.ts](../tests/src/server/Probe.test.ts), skipped on Windows because its fixture requires
  a POSIX FIFO).

**L-3 survivor rule — unproved at the Probe boundary.** The implemented rule requires server restart
after a lint child survives its kill: a rejected cleanup of an inserted record leaves that record
in the pool, while rejected cleanup during a failed warm leaves a stage owned by Probe and blocks
further lint creation. Both branches specify refusal until restart, even after the child later
exits. Teardown re-reads each held survivor and reports it through its teardown result; it makes
no second kill attempt because lint destruction retains its first settlement.
Lint disposal uses the larger of the probe `deadline` and `LINT_TEARDOWN`, including protocol
exchanges, transport grace, and kill escalation, so a short inspection deadline cannot abandon
lint cleanup before its timeout reports a survivor. The silent-initialize fixture at
`deadline: 500` reads the process table at each spawn and finds no overlapping Oxlint children
(test: “spends silent initializes through the coordinator deadline” in
[Probe.test.ts](../tests/src/server/Probe.test.ts)).
No Probe test drives either surviving-child branch on this host; the U1–U3 run
`eager-probe4-last.md` on LAPTOP-SBG38B5J, Windows, 2026-10-05 records that gap. The real pool/child
instruments `eager-probe2-survivor.ts` and `eager-probe3-create-survivor.ts` establish the pool
boundaries only. A fixture that survives the host kill and produces the transport's timeout is
still required before a test can falsify the Probe rule.

The M-B recovery run on LAPTOP-SBG38B5J, Windows, 2026-10-05 measured a 3.013 s median from Oxlint
kill to a successful replacement proof; see [Cost](#cost) for samples and the observation boundary.
The M-D run on that host and date found no persistent referenced resource in
`process.getActiveResourcesInfo()` after real Vitest specifications settled: runs 1, 2, and 3
each returned `[]` at 1 s and 3 s while Vitest remained open. Its retained-worker control returned
`["MessagePort"]`, and its false assertion failed. This is a measured resource census, not a test
of every native thread or unreferenced worker; no persistent-handle claim beyond that census is
proved. M-D CPU snapshots were 16%, 31%, and 9%; editor services and idle tool servers remained
present.

## Cost

The M-A readings after the type-warm change put every measured `initialize` response inside
Codex's 10 s default startup timeout. These readings used the `e8d4715` build on 2026-10-05 on
LAPTOP-SBG38B5J, Windows 11 Home 10.0.26300 x64, Intel Core i7-10700 at 2.90 GHz with 16 logical
processors, Node 24.21.0, TypeScript 6.0.3, Oxlint 1.86.0, and Vitest 4.1.11.
The instrument was `tmp/onset/warm2-readings.ts`; the run records are
`warm2-reading-<workspace>-<run>.json`, collected in `warm2-evidence.json` and
`eager-probe-warm2-last.md`.

Each row reports spawn to the successful `initialize` response in run order.

| Workspace | Run 1   | Run 2   | Run 3   | CPU snapshots, runs 1/2/3 |
| --------- | ------- | ------- | ------- | ------------------------- |
| Veneer    | 7.439 s | 7.107 s | 7.939 s | 11% / 6% / 8%             |
| Scaffold  | 3.171 s | 4.051 s | 3.172 s | 23% / 9% / 28%            |
| Probe     | 1.495 s | 1.744 s | 1.489 s | 7% / 4% / 3%              |

The first type claim over veneer earned a receipt without retry in 3 runs of 3 on that host and
date; these are the same `warm2-reading-veneer-<run>.json` runs.

| Run | Call to receipt | Spawn to receipt |
| --- | --------------- | ---------------- |
| 1   | 43.389 s        | 50.829 s         |
| 2   | 45.011 s        | 52.119 s         |
| 3   | 46.209 s        | 54.148 s         |

Free memory was 96.0–96.4 GB; no other unit was detected, while editor services and idle Probe
servers remained present. Size a tool-call timeout for the first proof as well as initialization:
`ProbeOptions.warm` defaults to 90,000 ms and covers type warming; `ProbeOptions.deadline`
defaults to 30,000 ms and covers each active inspection. Initialization does not wait for type
readiness or the boot controls; see [Lifecycle](#lifecycle) for the tests of that separation.

M-B measured a real Oxlint child-tree kill to the next successful `prove` call on the same host
and date, using build `058a946`, the same tool versions, and
`tmp/onset/recovery.ts` against its recovery workspace. The run records are `recovery-1.json`,
`recovery-2.json`, and `recovery-3.json`, summarized in `tmp/onset/readings.md`.

| Reading                  | Run 1   | Run 2   | Run 3   | Median  | CPU snapshots, runs 1/2/3 |
| ------------------------ | ------- | ------- | ------- | ------- | ------------------------- |
| Kill to successful proof | 2.695 s | 3.013 s | 3.187 s | 3.013 s | 54% / 83% / 74%           |

Each run waited for the server's loss observation before calling `prove`, passed the clean case,
and detected the false runtime assertion. The interval includes the kill command and proof work,
so it is an upper bound on replacement readiness, not a direct language-server initialization
timestamp. An immediate-after-kill call in the preliminary run raced loss observation and failed;
the samples do not establish success for that race. Editor services, an idle scaffold Probe/Oxlint
server, and the supervising Codex process remained present; no synthetic load was applied.

## Tests

- [`guides.test.ts`](../tests/guides.test.ts) — this guide's parity directions, and the equality
  gate: every `Summary` cell against its declaration's description paragraph, the titled
  `The claim that earns a receipt` fence against the `@example` block of that title (pinned so the
  titled pair cannot be retired silently), and the README pitch against this guide's tagline. It
  also runs the flagship fences and asserts what they claim: the claim literal shared with the
  `Claim` contract, the constants at the values they publish, the failure table against the tuples
  the package declares, what `verdict.digest` covers, and the flagship claim run for its receipt.
- [`helpers.test.ts`](../tests/src/core/helpers.test.ts) — the formatters, the receipt token's
  conditions, and the generated specification's marker.
- [`helpers.test.ts`](../tests/src/browser/helpers.test.ts) — the browser path/value normalizers,
  library closure collector, `probe-browser:` receipt token minting and formatting, guards, and wire
  shapes.
- [`BrowserProbe.test.ts`](../tests/src/browser/BrowserProbe.test.ts) — Chromium Web Worker
  type-checking, relative imports, `es2022` DOM exclusion, `prove` receipt minting, preloaded
  `compiler.source` + `library.files`, 404 libraries, abort handling, and idempotent teardown.
- [`validators.test.ts`](../tests/src/core/validators.test.ts) — every guard against malformed shapes,
  including the draft path the advertised schema admits and the guard refuses.
- [`errors.test.ts`](../tests/src/core/errors.test.ts) — the failure guard against lookalikes and a
  duplicate copy of the package, and every failure path a test can drive without a resident tool,
  driven for real and read for the ownership and the condition it raised.
- [`Probe.test.ts`](../tests/src/server/Probe.test.ts) — arming, admission, deadline expiry and
  stage replacement, and the receipt decision end to end.
- [`helpers.test.ts`](../tests/src/server/helpers.test.ts) — the server leaves, including every
  documented example on this page's helper table and the members a refused claim names.
- [`TypeStage.test.ts`](../tests/src/server/stages/TypeStage.test.ts),
  [`LintStage.test.ts`](../tests/src/server/stages/LintStage.test.ts), and
  [`RuntimeStage.test.ts`](../tests/src/server/stages/RuntimeStage.test.ts) — the stages against
  their real tools.
- [`ProbeServer.test.ts`](../tests/src/server/ProbeServer.test.ts) — what `start` seizes and what
  `destroy` gives back, standard input's flow included, what a host attaches while the server is
  serving, and the key bound the installed package applies to a record-bearing result.
- [`Overlay.test.ts`](../tests/src/server/Overlay.test.ts) — the candidate set's identity,
  containment, and release.
- [`parsers.test.ts`](../tests/src/server/parsers.test.ts) — the printed project configuration and
  the revision identity a sweep reads, against the shapes each refuses.
- [`main.test.ts`](../tests/src/bin/main.test.ts) — the shipped entry driven by this repository's
  own line client and by the `@orkestrel/mcp` stdio client, the record and the rendered text its
  reply carries on the legacy and the modern era, and the signals delivered to it during boot and
  in service.
- [`distribution.test.ts`](../tests/distribution.test.ts) — the packed package installed outside the
  repository and driven through its public exports.

## See also

- [`README.md`](README.md) — the guides index.
- [`mcp.md`](mcp.md) — the dependency mirror for `@orkestrel/mcp`, whose server and stdio transport
  carry the `prove` tool.
- [`lsp.md`](lsp.md) — the dependency mirror for `@orkestrel/lsp`, whose client and stdio client
  transport carry the lint stage's conversation with the Oxlint language server.
- [`pool.md`](pool.md) — the dependency mirror for `@orkestrel/pool`, which owns stage leases
  and replacement.
- [`tool.md`](tool.md) — the dependency mirror for `@orkestrel/tool`, whose registry holds it.
- [`contract.md`](contract.md) — the dependency mirror for `@orkestrel/contract`, whose shapes
  compile both the published tool schema and the guards.
- [`AGENTS.md`](../AGENTS.md) — the repository's coding and documentation contract.
