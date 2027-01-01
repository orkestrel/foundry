# Scaffold

> A compiler that turns a workspace specification into an ordered list of files, compares that list
> to a real directory, and writes the difference.

The package exists because every `@orkestrel` repository shares the same toolchain, the same agent
instructions, and the same root dotfiles. Keeping every copy of those files in agreement by hand
does not work. Scaffold makes the shared set data — a vendored data root shipped inside the package
— and gives it verbs: create a workspace from it, report how a workspace differs from it, and
write the difference back.

That root stages the vendored set, the instruction canon, and the fleet's guides, and a target meets
each of them differently. `HOST_PATHS` names the vendored set — the licence, the harness permission
file, the session-start hooks, the shared policy register, the shared policy
proof, the shared policy plugin, the shared configuration leaf and its proof, and the
byte-identical root dotfiles — and each target carries its own copy of the paths it selects, which
the verbs write and compare.
`CANON_PATHS` names the instruction canon — the coding and orchestration contracts, the rules, the
skills, the templates, the transport contracts, the agent roles, the bench configuration, and the
MCP registrations — which stays in one place and is published for reading. A target carries the
`AGENTS.md` pointer that names where a reader finds it, the catalog agent file the `catalog` verb
rewrites, and the skill pointer set for each canonical skill `TARGET_SKILL_NAMES` lists: the
Claude bridge, the Codex sidecar, and a `SKILL.md` pointer that names the canonical skill. It
carries nothing else at a canon path: a file found at one is a superseded copy, and `overwrite`
deletes it.
`REFERENCE_PATHS` names the `guides` directory — a mirror of every published `@orkestrel` guide
beside this package's own — which is staged for reading at `dist/host/guides/` and claims nothing in
a target on its own. The `SEED_GUIDE_PATHS` constant names the mirrors the compiler claims, so
a generated workspace starts with the guides it works from, and never with its own guide. Vendored
data root states how each set is staged and how a pointer resolves.

Every following code fence is illustrative. [`tests/guides.test.ts`](../tests/guides.test.ts)
keeps the command reference aligned with the executable and transcribes the pure blueprint-default,
compile-refusal, error-narrowing, extension-parsing, and export-map fences. A trailing comment in
another fence is this guide's
claim rather than a measured answer; the driven examples are the ones the shipped declarations
print. Limits states what that leaves unproven and what covers it instead.

```sh
npm install --save-dev @orkestrel/scaffold
```

The executable needs Node 22.18.0 or later. Run it through `npx` without installing:

```sh
npx @orkestrel/scaffold --help
```

## Surface

### Core

Exported from `@orkestrel/scaffold`, and reachable from
[`src/core/index.ts`](../src/core/index.ts).

#### Types

| Name                | Kind | Signature                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Summary                                                                                                     |
| ------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `Artifact`          | type | `HostArtifact \| HydratedArtifact \| ContentArtifact`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Represents one file in a plan, discriminated by how its content is produced and what scaffold claims of it. |
| `ArtifactDrift`     | type | `'aligned' \| 'stale' \| 'absent' \| 'foreign'`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Names how one target path compares to the artifact planned for it.                                          |
| `ArtifactFinding`   | type | `{ readonly path: string; readonly group: ArtifactGroup; readonly ownership: Ownership; readonly drift: 'stale'; readonly observed: string; } \| { readonly path: string; readonly group: ArtifactGroup; readonly ownership?: never; readonly drift: 'foreign'; readonly observed: string; } \| { readonly path: string; readonly group: ArtifactGroup; readonly ownership: Ownership; readonly drift: 'absent'; readonly observed?: never; } \| { readonly path: string; readonly group: ArtifactGroup; readonly ownership: Ownership; readonly drift: 'aligned'; readonly observed?: string; }` | Represents one drift verdict against a target path.                                                         |
| `ArtifactGroup`     | type | `'manifest' \| 'configs' \| 'source' \| 'tests' \| 'guides' \| 'docs' \| 'orchestration'`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Names the artifact group a plan selects over.                                                               |
| `Axis`              | type | `'src' \| 'app'`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Names the workspace axis an extension occupies.                                                             |
| `BuildFormat`       | type | `'es' \| 'cjs'`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Names one module format a published library environment builds.                                             |
| `CatalogEntry`      | type | `{ readonly name: string; readonly lookup: 'found'; readonly version: string; readonly dependencies: readonly Dependency[]; readonly peers: readonly Dependency[]; readonly note?: never; } \| { readonly name: string; readonly lookup: 'absent' \| 'unmatched' \| 'failed'; readonly note: string; readonly version?: never; readonly dependencies?: never; readonly peers?: never; }`                                                                                                                                                                                                          | Represents one package row of the fleet catalog.                                                            |
| `CompileStage`      | type | `'draft' \| 'gate' \| 'pin'`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Names the compile phases, in the order they run.                                                            |
| `CompilerEventMap`  | type | `{ readonly compile: readonly [result: CompileResult]; readonly audit: readonly [audit: Audit]; readonly block: readonly [questions: readonly Question[]]; readonly error: readonly [error: unknown]; readonly destroy: readonly []; }`                                                                                                                                                                                                                                                                                                                                                           | Represents the compiler's observation channel.                                                              |
| `HostFile`          | type | `{ readonly path: string; readonly lookup: 'found'; readonly hex: string; readonly observed?: string; readonly note?: never; } \| { readonly path: string; readonly lookup: 'absent' \| 'unmatched' \| 'failed'; readonly note: string; readonly observed?: string; readonly hex?: never; }`                                                                                                                                                                                                                                                                                                      | Represents one vendored file read from the repository, beside the target bytes it answers for.              |
| `Environment`       | type | `'core' \| 'browser' \| 'server'`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Names one environment a generated workspace selects on its `src` or `app` axis.                             |
| `Extension`         | type | `BrowserExtension \| StylesExtension`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Represents an extension discriminated by its surface.                                                       |
| `Framework`         | type | `'vue'`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Names a supported browser framework.                                                                        |
| `Lookup`            | type | `'found' \| 'absent' \| 'unmatched' \| 'failed'`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Names how an upstream lookup resolved: found, absent, unmatched, or failed.                                 |
| `Mirror`            | type | `{ readonly name: string; readonly path: string; readonly lookup: 'found'; readonly content: string; readonly observed?: string; readonly note?: never; } \| { readonly name: string; readonly path: string; readonly lookup: 'absent' \| 'unmatched' \| 'failed'; readonly note: string; readonly observed?: string; readonly content?: never; }`                                                                                                                                                                                                                                                | Represents one dependency guide fetched from upstream, beside the local mirror it answers for.              |
| `Origin`            | type | `'host' \| 'template' \| 'computed'`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Names how an artifact's content is produced.                                                                |
| `Ownership`         | type | `'content' \| 'presence' \| 'birth'`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Names what scaffold claims at an artifact's path.                                                           |
| `Release`           | type | `{ readonly name: string; readonly range: string; readonly lookup: 'found'; readonly latest: string; readonly major?: number; readonly note?: never; } \| { readonly name: string; readonly range: string; readonly lookup: 'absent' \| 'unmatched' \| 'failed'; readonly note: string; readonly major?: number; readonly latest?: never; }`                                                                                                                                                                                                                                                      | Represents one declared dependency range measured against a registry release.                               |
| `ScaffoldErrorCode` | type | `'INVALID' \| 'BLOCKED' \| 'DESTROYED' \| 'TARGET' \| 'WRITE' \| 'FETCH'`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Names the coded reasons a scaffold error is raised.                                                         |
| `SetupRuntime`      | type | `'node' \| 'browser'`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Names the runtime a root setup proof requires.                                                              |
| `Snapshot`          | type | `Readonly<Record<string, string>>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Holds exact lowercase hexadecimal target bytes keyed by artifact-relative path.                             |
| `Surface`           | type | `'browser' \| 'styles'`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Names the surface an extension extends.                                                                     |

#### Interfaces

| Name                    | Kind      | Signature                                                                                                                                                                                                                                                              | Summary                                                                                           |
| ----------------------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `AppDefinition`         | interface | `{ configs, project, entry? }`                                                                                                                                                                                                                                         | Describes the configuration and runtime-entry settings one private `app` environment contributes. |
| `ArtifactBase`          | interface | `{ path, group, ownership, environment? }`                                                                                                                                                                                                                             | Describes the fields every planned file carries.                                                  |
| `ArtifactTemplateSet`   | interface | `{ source, tests, docs, guides, orchestration }`                                                                                                                                                                                                                       | Represents the source, test, document, guide, and service template text.                          |
| `Audit`                 | interface | `{ findings, questions }`                                                                                                                                                                                                                                              | Represents the whole comparison of a plan against a target's current content.                     |
| `Blueprint`             | interface | `{ name, description?, keywords, src, app, extensions, styles, themes, dependencies, peers, extras, version, engines, overrides, bin, setup, guides, integration, conformance, tree, services, vendors, studies, global, isolation, showcase, journey, base, skills }` | Represents the closed, JSON-serializable workspace specification.                                 |
| `BrowserExtension`      | interface | `{ surface, name, axes }`                                                                                                                                                                                                                                              | Represents a browser framework and its physically occupied axes.                                  |
| `CompileFailure`        | interface | `{ code, message }`                                                                                                                                                                                                                                                    | Represents the coded reason one compile stage failed.                                             |
| `CompileRecord`         | interface | `{ stage, input, output, failure? }`                                                                                                                                                                                                                                   | Holds the input and output snapshot of one compile stage.                                         |
| `CompilerInterface`     | interface | `{ emitter, compile(), audit(), destroy() }`                                                                                                                                                                                                                           | Describes the compilation contract: pure, synchronous, and host-independent.                      |
| `CompilerOptions`       | interface | `{ on?, error? }`                                                                                                                                                                                                                                                      | Represents the options for the compiler.                                                          |
| `ConfigTemplateSet`     | interface | `{ root, factories, tsconfigs, vites, browsers, commands }`                                                                                                                                                                                                            | Represents the configuration template text, grouped by the artifact each template builds.         |
| `ContentArtifact`       | interface | `{ origin, content, hex?, source? }`                                                                                                                                                                                                                                   | Represents a text file produced by the template or computed compilation path.                     |
| `Dependency`            | interface | `{ name, range, optional? }`                                                                                                                                                                                                                                           | Represents one runtime `@orkestrel/*` dependency of a generated workspace.                        |
| `DependencyPinSet`      | interface | `{ runtime, development }`                                                                                                                                                                                                                                             | Describes the runtime and development sections a range-writing operation may change.              |
| `FrameworkDefinition`   | interface | `{ plugin, checker, suffixes, refused, dependencies }`                                                                                                                                                                                                                 | Describes the tooling and package boundaries a browser framework contributes.                     |
| `HostArtifact`          | interface | `{ origin, ownership, source?, pointer?, hex?, content? }`                                                                                                                                                                                                             | Represents a file byte-copied from the vendored data root, planned before its bytes are read.     |
| `HydratedArtifact`      | interface | `{ origin, ownership, source?, hex, content? }`                                                                                                                                                                                                                        | Represents a vendored file whose exact bytes have been read, so its content can be compared.      |
| `ManifestDependencySet` | interface | `{ runtime, development, peer }`                                                                                                                                                                                                                                       | Describes the runtime, development, and peer sections read from an existing package manifest.     |
| `ManifestEdit`          | interface | `{ start, end, text }`                                                                                                                                                                                                                                                 | Represents one in-place replacement of manifest text.                                             |
| `ManifestEntrySet`      | interface | `{ bin, files, exports }`                                                                                                                                                                                                                                              | Describes the `bin`, `files`, and `exports` entries a manifest carries.                           |
| `ManifestRegionSet`     | interface | `{ pins, scripts, additions?, overrides?, entries? }`                                                                                                                                                                                                                  | Describes the manifest regions a writing operation may change.                                    |
| `ManifestScript`        | interface | `{ name, command, accepted }`                                                                                                                                                                                                                                          | Represents one manifest script a region-writing operation may replace.                            |
| `ManifestToken`         | interface | `{ text, index, depth, value }`                                                                                                                                                                                                                                        | Represents one string or object brace found in manifest text.                                     |
| `Override`              | interface | `{ path, content }`                                                                                                                                                                                                                                                    | Represents one artifact override.                                                                 |
| `Plan`                  | interface | `{ blueprint, groups, artifacts, hash? }`                                                                                                                                                                                                                              | Holds the compiled, ordered artifact list and the selection it covers.                            |
| `PlanSummary`           | interface | `{ name, src, app, groups, host, template, computed }`                                                                                                                                                                                                                 | Represents the tally of one plan by artifact origin.                                              |
| `Question`              | interface | `{ field, message, fatal, candidates? }`                                                                                                                                                                                                                               | Represents one validation issue raised against a blueprint or a plan.                             |
| `CompileResult`         | interface | `{ plan?, questions, stages }`                                                                                                                                                                                                                                         | Represents the replayable outcome of one compile.                                                 |
| `SrcDefinition`         | interface | `{ configs, project, path, formats }`                                                                                                                                                                                                                                  | Describes the build and export settings one published `src` environment contributes.              |
| `StylesExtension`       | interface | `{ surface, name }`                                                                                                                                                                                                                                                    | Represents a named sheet face under `src/<name>`.                                                 |
| `ToolchainHold`         | interface | `{ framework, range, reason }`                                                                                                                                                                                                                                         | Represents one foreign tool range required by a browser framework.                                |
| `ViteMachinery`         | interface | `{ browser, frameworks, output, showcase }`                                                                                                                                                                                                                            | Names which host-specific pipelines a generated root Vite configuration carries.                  |

| Name                | Kind      | Signature                                     | Summary                                                                                            |
| ------------------- | --------- | --------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `SurfaceAdvisory`   | interface | `{ name, owner, peer, similarity }`           | Reports a name a candidate adds beside a near name or an equal contract another owner claims.      |
| `SurfaceCandidate`  | interface | `{ conflicts }`                               | Represents a candidate checkout's contract with each name two or more of its environments export.  |
| `SurfaceClaim`      | interface | `{ owner, names }`                            | Represents one owner's bare exported names, including an empty candidate surface.                  |
| `SurfaceCollision`  | interface | `{ name, owners }`                            | Represents a bare name claimed by distinct package owners.                                         |
| `SurfaceConflict`   | interface | `{ name, owner, environments }`               | Represents a bare name one owner's barrels export from two or more of its environments.            |
| `SurfaceContract`   | interface | `{ signatures }`                              | Represents one owner's claim with the guide `Signature` cell of each name a Surface row documents. |
| `SurfaceFinding`    | interface | `{ status }`                                  | Reports a collision's status against the recorded owner set.                                       |
| `SurfaceSimilarity` | type      | `'case' \| 'plural' \| 'edit' \| 'signature'` | Names how an added name resembles a name another owner claims.                                     |
| `SurfaceTransfer`   | interface | `{ name, keeper, roadmap }`                   | Represents a declared transfer of one bare name to the package a roadmap item rules keeps it.      |

#### Constants

| Name                              | Kind  | Signature                                                                                         | Summary                                                                                                                                                                                |
| --------------------------------- | ----- | ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `APP_BROWSER_DEV_DEPENDENCIES`    | const | `Readonly<Record<string, string>>`                                                                | Lists the development dependencies a private browser application adds.                                                                                                                 |
| `APP_MATRIX`                      | const | `Readonly<Record<Environment, AppDefinition>>`                                                    | Holds the configuration and runtime-entry settings each private `app` environment contributes, frozen.                                                                                 |
| `APP_SERVER_DEV_DEPENDENCIES`     | const | `Readonly<Record<string, string>>`                                                                | Lists the development dependencies a private server application adds.                                                                                                                  |
| `ARTIFACT_DRIFTS`                 | const | `readonly ArtifactDrift[]`                                                                        | Lists the `ArtifactDrift` classifications an audit emits, frozen.                                                                                                                      |
| `ARTIFACT_GROUPS`                 | const | `readonly ArtifactGroup[]`                                                                        | Lists the `ArtifactGroup` values in plan order, frozen.                                                                                                                                |
| `ARTIFACT_TEMPLATES`              | const | `ArtifactTemplateSet`                                                                             | Holds formatter-stable template text for source, test, document, guide, and service artifacts.                                                                                         |
| `AXES`                            | const | `readonly Axis[]`                                                                                 | Lists the axes a browser extension may occupy, frozen.                                                                                                                                 |
| `BARREL_CONFIGS`                  | const | `readonly string[]`                                                                               | Lists the configuration file a workspace with studies and a server application adds, frozen.                                                                                           |
| `BASE_DEV_DEPENDENCIES`           | const | `Readonly<Record<string, string>>`                                                                | Holds the baseline tooling versions, before framework holds apply.                                                                                                                     |
| `BIN_CONFIGS`                     | const | `readonly string[]`                                                                               | Lists the configuration files a workspace that ships its own executable adds, frozen.                                                                                                  |
| `BIN_ENTRY_PATH`                  | const | `"src/bin/main.ts"`                                                                               | Names the executable entry, the `main` module of `src/bin`.                                                                                                                            |
| `BIN_MODULE_PATTERN`              | const | `RegExp`                                                                                          | Matches the stem of a `src/bin` module: lowercase letters and digits, letter first, no hyphen.                                                                                         |
| `BIN_OUTPUT_PATH`                 | const | `"dist/bin/main.js"`                                                                              | Names the built executable a bin workspace's manifest command runs.                                                                                                                    |
| `BROWSE_DEV_DEPENDENCIES`         | const | `Readonly<Record<string, string>>`                                                                | Names the development dependency a browser or styles surface adds.                                                                                                                     |
| `BROWSE_UPSTREAM`                 | const | `readonly string[]`                                                                               | Lists the packages `@orkestrel/browser` depends on at runtime, directly or transitively, frozen.                                                                                       |
| `CAPTURE_DEV_DEPENDENCIES`        | const | `Readonly<Record<string, string>>`                                                                | Names the development dependency a browser application's journey axis adds.                                                                                                            |
| `BROWSER_ENTRIES`                 | const | `readonly string[]`                                                                               | Lists the Orkestrel packages that publish a `/browser` entry, frozen.                                                                                                                  |
| `CAPTURE_UPSTREAM`                | const | `readonly string[]`                                                                               | Lists the capture package and its fleet runtime dependency closure, frozen.                                                                                                            |
| `CANON_PATHS`                     | const | `readonly string[]`                                                                               | Lists the instruction-canon paths staged for reading rather than for a target, frozen.                                                                                                 |
| `CATALOG_AGENT_PATH`              | const | `".claude/agents/orkestrel.md"`                                                                   | Names the agent file whose marker-bounded package table the catalog verb alone owns.                                                                                                   |
| `CATALOG_END_MARKER`              | const | `"<!-- /orkestrel:catalog -->"`                                                                   | Names the marker closing the package table inside `CATALOG_AGENT_PATH`.                                                                                                                |
| `CATALOG_START_MARKER`            | const | `"<!-- orkestrel:catalog -->"`                                                                    | Names the marker opening the package table inside `CATALOG_AGENT_PATH`.                                                                                                                |
| `CENTRAL_FILE_NAMES`              | const | `readonly string[]`                                                                               | Lists the stems of the centralized files the architecture kind table names, which no `src/bin` module takes, frozen.                                                                   |
| `CONFIG_TEMPLATES`                | const | `ConfigTemplateSet`                                                                               | Holds formatter-stable template text for every configuration artifact.                                                                                                                 |
| `CONFORMANCE_TEST_PATH`           | const | `"tests/conformance.test.ts"`                                                                     | Names the official-tooling drift proof whose presence makes a workspace `conformance`.                                                                                                 |
| `CONTROL_CHARACTER_PATTERN`       | const | `RegExp`                                                                                          | Matches the Unicode controls, formatting controls, and line and paragraph separators rejected in text.                                                                                 |
| `DECLARATION_DEV_DEPENDENCIES`    | const | `Readonly<Record<string, string>>`                                                                | Lists the development dependencies that roll declarations up for published source.                                                                                                     |
| `DEFAULT_ENGINES`                 | const | `">=22.18.0"`                                                                                     | Names the `engines.node` range a workspace starts with.                                                                                                                                |
| `DEFAULT_VERSION`                 | const | `"0.0.1"`                                                                                         | Names the version a workspace starts at.                                                                                                                                               |
| `DEPENDENCY_NAME_PATTERN`         | const | `RegExp`                                                                                          | Matches the runtime dependency name syntax: the `@orkestrel` scope and a bare name.                                                                                                    |
| `DISTRIBUTION_SETUP_PATH`         | const | `"tests/setupDistribution.ts"`                                                                    | Names the content-owned harness imported by the generated distribution proof.                                                                                                          |
| `DISTRIBUTION_TEST_PATH`          | const | `"tests/distribution.test.ts"`                                                                    | Names the generated packed-package proof every publishing workspace is planned at.                                                                                                     |
| `ENGINES_PATTERN`                 | const | `RegExp`                                                                                          | Matches the minimum-Node engine syntax a blueprint declares.                                                                                                                           |
| `ENVIRONMENTS`                    | const | `readonly Environment[]`                                                                          | Lists the `Environment` values, frozen.                                                                                                                                                |
| `EXECUTABLE_PATHS`                | const | `readonly string[]`                                                                               | Lists the vendored paths a target receives with its executable bit set, frozen.                                                                                                        |
| `EXTRA_RANGE_PATTERN`             | const | `RegExp`                                                                                          | Matches the registry-only semver subset accepted for a development extra's range.                                                                                                      |
| `FLOOR_RANGE_PATTERN`             | const | `RegExp`                                                                                          | Matches the exact `major.minor.patch` floor accepted for a foreign peer's range.                                                                                                       |
| `FOREIGN_NAME_PATTERN`            | const | `RegExp`                                                                                          | Matches the package name syntax for a dependency this package does not publish.                                                                                                        |
| `FRAMEWORKS`                      | const | `readonly Framework[]`                                                                            | Lists the supported browser frameworks, frozen.                                                                                                                                        |
| `FRAMEWORK_MATRIX`                | const | `Readonly<Record<Framework, FrameworkDefinition>>`                                                | Describes the tooling and package boundaries of each browser framework, frozen.                                                                                                        |
| `GATE_PROJECTS`                   | const | `Readonly<Record<string, string>>`                                                                | Maps each direct test script the `test` gate runs to the one Vitest project it selects, frozen.                                                                                        |
| `GLOBAL_SETUP_PATH`               | const | `"tests/setupGlobal.ts"`                                                                          | Names the shared Vitest global-setup module whose presence makes a workspace `global`.                                                                                                 |
| `GUIDES_TEST_PATH`                | const | `"tests/guides.test.ts"`                                                                          | Names the package-owned guide-parity entry used by `test:guides` and to select the `guides` project.                                                                                   |
| `HEX_PATTERN`                     | const | `RegExp`                                                                                          | Matches exact lowercase hexadecimal bytes: two digits per byte, and empty content is valid.                                                                                            |
| `HOST_INVENTORY_PATH`             | const | `"host.json"`                                                                                     | Names the repository-relative path where the committed vendored-file inventory is served.                                                                                              |
| `HOST_PATHS`                      | const | `readonly string[]`                                                                               | Lists the paths a target receives from the vendored data root, frozen.                                                                                                                 |
| `INTEGRATION_TEST_PATH`           | const | `"tests/integration.test.ts"`                                                                     | Names the cross-environment composition proof whose presence makes a workspace `integration`.                                                                                          |
| `INVALID_PATH_CHARACTER_PATTERN`  | const | `RegExp`                                                                                          | Matches the visible characters a target-relative path and a Markdown path cell both forbid.                                                                                            |
| `ISOLATION_SETUP_PATH`            | const | `"tests/setupIsolation.ts"`                                                                       | Names the browser-isolation guard module whose presence makes a workspace `isolation`.                                                                                                 |
| `JOURNEY_CONFIG_PATH`             | const | `"configs/app/vite.journey.config.ts"`                                                            | Names the Vite wrapper whose presence makes a workspace `journey`.                                                                                                                     |
| `LOOKUPS`                         | const | `readonly Lookup[]`                                                                               | Lists the `Lookup` outcomes a registry check returns, frozen.                                                                                                                          |
| `MANIFEST_KEY_ORDER`              | const | `readonly string[]`                                                                               | Lists the top-level manifest keys in the order a compiled manifest emits them.                                                                                                         |
| `MANIFEST_PATH`                   | const | `"package.json"`                                                                                  | Names the manifest path every compiler plan emits with birth ownership.                                                                                                                |
| `MAX_ARTIFACT_BYTES`              | const | `5242880`                                                                                         | Caps the bytes accepted for one artifact.                                                                                                                                              |
| `MAX_ARTIFACT_HEX_LENGTH`         | const | `number`                                                                                          | Caps the length of the hexadecimal string carrying one artifact's bytes.                                                                                                               |
| `MAX_AUDIT_FINDINGS`              | const | `number`                                                                                          | Caps the findings one audit can produce from a bounded plan and snapshot.                                                                                                              |
| `MAX_COLLECTION_ITEMS`            | const | `1000`                                                                                            | Caps the items accepted in one public collection.                                                                                                                                      |
| `MAX_DEPENDENCY_NAME_LENGTH`      | const | `214`                                                                                             | Sets the maximum dependency package name length, scope included, as the registry caps it.                                                                                              |
| `MAX_MANIFEST_BYTES`              | const | `1048576`                                                                                         | Caps the bytes accepted for one package or vendored-host manifest.                                                                                                                     |
| `MAX_NAME_LENGTH`                 | const | `203`                                                                                             | Caps the bare workspace name length.                                                                                                                                                   |
| `MAX_PATH_LENGTH`                 | const | `32767`                                                                                           | Caps the length of one path, matching the longest a supported filesystem accepts.                                                                                                      |
| `MAX_RANGE_LENGTH`                | const | `2048`                                                                                            | Caps the length of one declared package range.                                                                                                                                         |
| `MAX_REGISTRY_BYTES`              | const | `33554432`                                                                                        | Caps the decoded bytes accepted from one registry response.                                                                                                                            |
| `MAX_SCRIPT_LENGTH`               | const | `4096`                                                                                            | Caps the length of one manifest script name or command.                                                                                                                                |
| `MAX_TOTAL_ARTIFACT_BYTES`        | const | `104857600`                                                                                       | Caps the bytes retained across one whole plan or audit.                                                                                                                                |
| `MAX_TOTAL_REGISTRY_BYTES`        | const | `100663296`                                                                                       | Caps the decoded bytes accepted across one registry-reading call.                                                                                                                      |
| `MINIMUM_NODE_VERSION`            | const | `"22.18.0"`                                                                                       | Names the oldest Node version the generated toolchain supports.                                                                                                                        |
| `MINIMUM_NPM_VERSION`             | const | `"11.6.0"`                                                                                        | Names the oldest npm version the generated toolchain supports.                                                                                                                         |
| `NAME_PATTERN`                    | const | `RegExp`                                                                                          | Matches the bare workspace name syntax: lowercase alphanumeric with hyphens, letter first.                                                                                             |
| `ORCHESTRATION_PATH_NAMES`        | const | `readonly string[]`                                                                               | Lists the exact root paths that wire an agent bench or own an orchestration directory, frozen.                                                                                         |
| `ORCHESTRATION_PATH_PREFIXES`     | const | `readonly string[]`                                                                               | Lists the path prefixes whose contents instruct or wire an agent, frozen.                                                                                                              |
| `ORKESTREL_RANGE_PATTERN`         | const | `RegExp`                                                                                          | Matches the exact caret-pinned pre-1.0 range accepted for an `@orkestrel/*` runtime dependency.                                                                                        |
| `OWNERSHIPS`                      | const | `readonly Ownership[]`                                                                            | Lists the `Ownership` policies a planned artifact may carry, frozen.                                                                                                                   |
| `PRINT_WIDTH`                     | const | `100`                                                                                             | Caps the columns one emitted line may occupy, matching `printWidth` in `.oxfmtrc.json`.                                                                                                |
| `REFERENCE_PATHS`                 | const | `readonly string[]`                                                                               | Lists the reference paths staged for offline reading, frozen.                                                                                                                          |
| `RELEASE_PROOF_COMMAND`           | const | `"npm run test:distribution -- --mode release"`                                                   | Names the `prepublishOnly` row that runs the packed-package proof against a real registry.                                                                                             |
| `RESERVED_SHEET_NAMES`            | const | `readonly string[]`                                                                               | Lists the names a styles extension cannot occupy, frozen.                                                                                                                              |
| `SEED_GUIDE_PATHS`                | const | `readonly string[]`                                                                               | Lists the guide paths a generated workspace starts with, frozen.                                                                                                                       |
| `SERVICE_SCRIPT_PATH`             | const | `"scripts/service.sh"`                                                                            | Names the inventory skeleton a workspace with declared service vendors is given once.                                                                                                  |
| `SERVICE_NAME_PATTERN`            | const | `RegExp`                                                                                          | Matches a live service's name: one lowercase word of letters and digits, letter first.                                                                                                 |
| `SERVICE_RESERVED_NAMES`          | const | `readonly string[]`                                                                               | Lists the names a live service cannot take, because its `tests/setup<Service>.ts` would be a root setup module another role owns, such as `tests/setupBrowser.ts`.                     |
| `SERVICE_SETUP_PATH`              | const | `"tests/setupServices.ts"`                                                                        | Names the shared live-service readiness module every `service:<service>` project loads.                                                                                                |
| `SERVICE_TEST_ROOT`               | const | `"tests/services"`                                                                                | Names the directory whose `<service>` directories hold each live service's proofs, where a `*.test.ts` file at any depth registers the `service:<service>` project.                    |
| `SHEET_ENTRY_NAME`                | const | `"sheet.ts"`                                                                                      | Names the build entry beside each stylesheet marker.                                                                                                                                   |
| `SHOWCASE_CONFIG_PATH`            | const | `"configs/app/vite.showcase.config.ts"`                                                           | Names the Vite wrapper whose presence makes a workspace `showcase`.                                                                                                                    |
| `SHOWCASE_DEV_DEPENDENCIES`       | const | `Readonly<Record<string, string>>`                                                                | Names the tested dependency pair selected by the optional single-file showcase build.                                                                                                  |
| `SHOWCASE_OVERRIDES`              | const | `Readonly<Record<string, Readonly<Record<string, string>>>>`                                      | Names the scoped npm override required by the tested showcase plugin.                                                                                                                  |
| `SHOWCASE_PAGES_PATH`             | const | `"showcase"`                                                                                      | Names the physical showcase output directory.                                                                                                                                          |
| `SKILLS_CONFIG_PATH`              | const | `"configs/agents/tsconfig.skills.json"`                                                           | Names the TypeScript wrapper whose presence makes a workspace `skills`.                                                                                                                |
| `SOURCE_BROWSER_DEV_DEPENDENCIES` | const | `Readonly<Record<string, string>>`                                                                | Lists the development dependencies a published browser `src` environment adds.                                                                                                         |
| `SRC_MATRIX`                      | const | `Readonly<Record<Environment, SrcDefinition>>`                                                    | Holds the build and export settings each published `src` environment contributes, frozen.                                                                                              |
| `STUDIES_TEST_INCLUDE`            | const | `"tests/studies/**/*.test.ts"`                                                                    | Names the include the study project covers, where an exact-case `*.test.ts` file beneath `tests/studies`, outside any `node_modules` or `.git` directory, makes a workspace `studies`. |
| `STYLES_DEV_DEPENDENCIES`         | const | `Readonly<Record<string, string>>`                                                                | Lists the development dependencies the styles surface adds, frozen.                                                                                                                    |
| `STYLES_ENTRY_PATH`               | const | `"src/styles/index.scss"`                                                                         | Names the base stylesheet marker.                                                                                                                                                      |
| `SURFACES`                        | const | `readonly Surface[]`                                                                              | Lists the surfaces an extension may extend, frozen.                                                                                                                                    |
| `SURFACE_EDIT_LENGTH`             | const | `6`                                                                                               | Sets the shortest name length at which a one-edit neighbor counts as a near name.                                                                                                      |
| `SURFACE_TRANSFERS`               | const | `readonly SurfaceTransfer[]`                                                                      | Lists the declared transfers of bare names to their ruled keepers, frozen.                                                                                                             |
| `TAB_WIDTH`                       | const | `2`                                                                                               | Sets the columns one tab occupies when the formatter measures a line, matching `tabWidth`.                                                                                             |
| `TARGET_SKILL_NAMES`              | const | `readonly string[]`                                                                               | Lists every canonical skill a target receives pointers for, frozen and alphabetical.                                                                                                   |
| `THEMES_BARREL_PATH`              | const | `"src/styles/themes/index.scss"`                                                                  | Names the themes stylesheet marker.                                                                                                                                                    |
| `THEMES_ENTRY_PATH`               | const | `"src/styles/themes/sheet.ts"`                                                                    | Names the themes build entry marker.                                                                                                                                                   |
| `TOOLCHAIN_HOLDS`                 | const | `Readonly<Record<string, ToolchainHold>>`                                                         | Holds foreign tool ranges required by selected browser frameworks, frozen.                                                                                                             |
| `TREE_TEST_PATH`                  | const | `"tests/tree.test.ts"`                                                                            | Names the real-tree proof whose presence makes a workspace `tree`.                                                                                                                     |
| `VERSION_PATTERN`                 | const | `RegExp`                                                                                          | Matches the exact `major.minor.patch` version syntax a blueprint declares.                                                                                                             |
| `WORKSPACE_DEV_ENGINES`           | const | `Readonly<{ packageManager: Readonly<{ name: "npm"; version: ">=11.6.0"; onFail: "error"; }>; }>` | Holds the `devEngines` record every generated manifest carries.                                                                                                                        |
| `WORKSPACE_OWNED_PATHS`           | const | `readonly string[]`                                                                               | Lists the vendored paths whose present bytes belong to each workspace, frozen.                                                                                                         |

#### Guards

| Name                 | Kind     | Signature                                                        | Summary                                                                           |
| -------------------- | -------- | ---------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `isArtifact`         | const    | `Guard<Artifact>`                                                | Narrows a value to an `Artifact`.                                                 |
| `isArtifactFinding`  | const    | `Guard<ArtifactFinding>`                                         | Narrows a value to an `ArtifactFinding`.                                          |
| `isArtifactGroup`    | const    | `Guard<ArtifactGroup>`                                           | Narrows a value to one `ArtifactGroup` a plan selects over.                       |
| `isArtifactGroups`   | const    | `Guard<readonly ArtifactGroup[]>`                                | Narrows a value to a bounded group selection.                                     |
| `isAudit`            | const    | `Guard<Audit>`                                                   | Narrows a value to an `Audit`.                                                    |
| `isBlueprint`        | const    | `Guard<Blueprint>`                                               | Narrows a value to a `Blueprint`.                                                 |
| `isBinModule`        | function | `(value: unknown) => value is string`                            | Narrows a value to the stem of a `src/bin` module.                                |
| `isBrowserExtension` | const    | `Guard<BrowserExtension>`                                        | Narrows a value to a supported browser framework with distinct occupied axes.     |
| `isCatalogEntry`     | const    | `Guard<CatalogEntry>`                                            | Narrows a value to a `CatalogEntry`.                                              |
| `isCollection`       | function | `(value: unknown) => value is readonly unknown[]`                | Narrows a value to an array within the limit one public collection accepts.       |
| `isCompilerHooks`    | const    | `Guard<EmitterHooks<CompilerEventMap>>`                          | Narrows a value to the compiler's initial listener record.                        |
| `isCompilerOptions`  | const    | `Guard<CompilerOptions>`                                         | Narrows a value to `CompilerOptions`.                                             |
| `isContent`          | const    | `Guard<string>`                                                  | Narrows a value to text this package will accept as one artifact's content.       |
| `isDependency`       | const    | `Guard<Dependency>`                                              | Narrows a value to a `Dependency`.                                                |
| `isDependencyName`   | const    | `Guard<string>`                                                  | Narrows a value to the scoped package name a runtime dependency carries.          |
| `isEnvironment`      | const    | `Guard<Environment>`                                             | Narrows a value to one `Environment` a workspace may select.                      |
| `isExtension`        | const    | `Guard<Extension>`                                               | Narrows a value to an extension of a supported surface.                           |
| `isHexContent`       | const    | `Guard<string>`                                                  | Narrows a value to exact lowercase hexadecimal bytes within one artifact's limit. |
| `isManifestScript`   | const    | `Guard<ManifestScript>`                                          | Narrows a value to a `ManifestScript`.                                            |
| `isMirror`           | const    | `Guard<Mirror>`                                                  | Narrows a value to a `Mirror`.                                                    |
| `isOverride`         | const    | `Guard<Override>`                                                | Narrows a value to an `Override`.                                                 |
| `isPath`             | function | `(value: unknown) => value is string`                            | Narrows a value to a logical target-relative path.                                |
| `isPlan`             | const    | `Guard<Plan>`                                                    | Narrows a value to a `Plan`.                                                      |
| `isQuestion`         | const    | `Guard<Question>`                                                | Narrows a value to a `Question`.                                                  |
| `isScaffoldError`    | function | `(value: unknown) => value is ScaffoldError`                     | Narrows a caught value to a `ScaffoldError`.                                      |
| `isSheetName`        | function | `(value: unknown) => value is string`                            | Narrows a value to a non-reserved sheet face name.                                |
| `isSnapshot`         | function | `(value: unknown) => value is Snapshot`                          | Narrows a value to a `Snapshot`.                                                  |
| `isStylesExtension`  | const    | `Guard<StylesExtension>`                                         | Narrows a value to a named non-reserved stylesheet face.                          |
| `isSubpathMap`       | function | `(value: unknown) => value is Readonly<Record<string, unknown>>` | Narrows a manifest `exports` value to a map of subpaths.                          |
| `isSurface`          | const    | `Guard<Surface>`                                                 | Narrows a value to a surface an extension can extend.                             |

#### Parsers

| Name                   | Kind     | Signature                                                   | Summary                                                                     |
| ---------------------- | -------- | ----------------------------------------------------------- | --------------------------------------------------------------------------- |
| `parseArtifactGroups`  | function | `(value: unknown) => readonly ArtifactGroup[] \| undefined` | Coerces an untrusted value to a group selection.                            |
| `parseBlueprint`       | function | `(value: unknown) => Blueprint \| undefined`                | Coerces an untrusted value to a `Blueprint`.                                |
| `parseCompilerOptions` | function | `(value: unknown) => CompilerOptions \| undefined`          | Coerces an untrusted value to `CompilerOptions`.                            |
| `parseExtension`       | function | `(value: unknown) => Extension \| undefined`                | Coerces an extension value or a `surface:name` selection into an extension. |
| `parseSnapshot`        | function | `(value: unknown) => Snapshot \| undefined`                 | Coerces an untrusted value to a `Snapshot`.                                 |

#### Helpers

| Name                               | Kind     | Signature                                                                                                                                          | Summary                                                                                             |
| ---------------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `artifactToArtifactFinding`        | function | `(artifact: Artifact, observed?: string) => ArtifactFinding`                                                                                       | Projects one planned artifact and the bytes found at its path into a verdict.                       |
| `artifactToHex`                    | function | `(artifact: Artifact) => string \| undefined`                                                                                                      | Projects an artifact to the exact bytes it claims, as hexadecimal.                                  |
| `bytesToHex`                       | function | `(bytes: Uint8Array) => string`                                                                                                                    | Encodes bytes as exact lowercase hexadecimal text.                                                  |
| `catalogToLayers`                  | function | `(entries: readonly CatalogEntry[]) => ReadonlyArray<readonly string[]>`                                                                           | Projects a catalog into the layers it publishes in.                                                 |
| `compareVersions`                  | function | `(left: string, right: string) => number`                                                                                                          | Compares two versions by their numeric components.                                                  |
| `computeBytes`                     | function | `(content: string) => number`                                                                                                                      | Counts the UTF-8 bytes text encodes to.                                                             |
| `computeHash`                      | function | `(text: string) => string`                                                                                                                         | Computes the deterministic content identity of text.                                                |
| `computeTotal`                     | function | `(values: readonly number[]) => number`                                                                                                            | Computes the sum of a list of numbers.                                                              |
| `contentToHex`                     | function | `(content: string) => string`                                                                                                                      | Encodes text as the exact lowercase hexadecimal form of its UTF-8 bytes.                            |
| `extractRangeMajor`                | function | `(range: string) => number \| undefined`                                                                                                           | Extracts the major component of an admitted dependency range.                                       |
| `extractVersion`                   | function | `(version: string) => readonly [major: number, minor: number, patch: number] \| undefined`                                                         | Extracts the major, minor, and patch components of an exact version.                                |
| `inferArtifactDrift`               | function | `(artifact: Artifact, observed?: string) => Exclude<ArtifactDrift, 'foreign'>`                                                                     | Infers how one target path compares to the artifact planned for it.                                 |
| `inferArtifactGroup`               | function | `(path: string) => ArtifactGroup`                                                                                                                  | Infers the `ArtifactGroup` a path belongs to.                                                       |
| `isCanonPath`                      | function | `(path: string) => boolean`                                                                                                                        | Checks whether a path belongs to the instruction canon a target reads rather than holds.            |
| `isDeferredPath`                   | function | `(path: string) => boolean`                                                                                                                        | Checks whether another surface owns the vendored bytes at a path.                                   |
| `isFloorPath`                      | function | `(path: string) => boolean`                                                                                                                        | Checks whether a destination's floor bytes survive a live overlay.                                  |
| `isRetainedPath`                   | function | `(path: string) => boolean`                                                                                                                        | Checks whether another surface owns a target's present bytes at a path.                             |
| `iterateAnswers`                   | function | `<TValue, TAnswer>(source: Iterable<TValue>, answer: (value: TValue) => TAnswer \| undefined) => Generator<TAnswer \| undefined, void, undefined>` | Yields the answer to each value of a source and ends after the first refused answer.                |
| `manifestToDependencies`           | function | `(manifest: string) => ManifestDependencySet`                                                                                                      | Projects a package manifest's text to the `@orkestrel/*` packages each dependency section declares. |
| `manifestToEntries`                | function | `(manifest: string, planned: ManifestEntrySet) => ManifestEntrySet`                                                                                | Projects a package manifest's text to the planned `bin`, `files`, and `exports` entries it lacks.   |
| `manifestToName`                   | function | `(manifest: string) => string \| undefined`                                                                                                        | Projects a package manifest's text to its own name.                                                 |
| `matchesArtifactDriftReachability` | function | `(ownership: Ownership, finding: ArtifactFinding) => boolean`                                                                                      | Tests whether `inferArtifactDrift` could have produced a finding for an ownership.                  |
| `matchesBarrel`                    | function | `(blueprint: Blueprint) => boolean`                                                                                                                | Tests whether a workspace plans the application server barrel build.                                |
| `matchesEngines`                   | function | `(engines: string) => boolean`                                                                                                                     | Tests whether a declared engines floor is at or above the supported minimum.                        |
| `matchesOrchestrationPath`         | function | `(path: string) => boolean`                                                                                                                        | Tests whether a path instructs or wires an agent rather than the toolchain.                         |
| `matchesPackedPath`                | function | `(declared: string, planned: string) => boolean`                                                                                                   | Checks whether a declared `files` entry packs a planned one.                                        |
| `matchesPrintWidth`                | function | `(line: string) => boolean`                                                                                                                        | Tests whether one emitted line fits the vendored formatter width.                                   |
| `matchesRange`                     | function | `(range: string, latest: string) => boolean`                                                                                                       | Tests whether a declared range already admits a published version.                                  |
| `nameToGuide`                      | function | `(name: string) => string`                                                                                                                         | Derives the guide mirror path a package name answers for.                                           |
| `normalizePackagePath`             | function | `(path: string) => string`                                                                                                                         | Returns the canonical form of a path a manifest names inside its package.                           |
| `parseOwnedJSONValue`              | function | `(value: unknown) => JSONValue \| undefined`                                                                                                       | Snapshots an untrusted value into exact JSON data the caller owns.                                  |
| `planToSummary`                    | function | `(plan: Plan) => PlanSummary`                                                                                                                      | Projects a plan into its tally by artifact origin.                                                  |
| `projectsToBenches`                | function | `(projects: readonly string[]) => readonly string[]`                                                                                               | Lists the bench globs of the browser-hosted projects among a workspace's project labels.            |
| `renderSkillPointer`               | function | `(canonical: string, name: string) => string \| undefined`                                                                                         | Renders the `SKILL.md` pointer a target carries in place of a canonical skill.                      |
| `scanManifestTokens`               | function | `(text: string) => readonly ManifestToken[] \| undefined`                                                                                          | Scans manifest text for its strings and object braces, in order.                                    |
| `selectArtifactGroups`             | function | `(groups?: readonly ArtifactGroup[]) => readonly ArtifactGroup[]`                                                                                  | Selects the groups a compile covers, in plan order.                                                 |
| `selectHostPaths`                  | function | `(paths: readonly string[], name: string) => readonly string[]`                                                                                    | Selects the host paths a named workspace vendors.                                                   |
| `serializeTypeScriptString`        | function | `(value: string) => string`                                                                                                                        | Serializes one string as a single-quoted TypeScript literal.                                        |
| `serviceToFactory`                 | function | `(service: string) => string`                                                                                                                      | Projects a live service's name onto the root configuration factory that registers its project.      |
| `srcToRoot`                        | function | `(src: readonly Environment[]) => Environment \| undefined`                                                                                        | Selects the single published environment a package root points at.                                  |

| Name                       | Kind     | Signature                                                                                                                         | Summary                                                                                                                                                 |
| -------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `collectSurfaceAdvisories` | function | `(candidate: SurfaceContract, published: readonly string[], contracts: readonly SurfaceContract[]) => readonly SurfaceAdvisory[]` | Collects the near names and equal contracts other owners claim beside each name a candidate adds.                                                       |
| `collectSurfaceCollisions` | function | `(claims: readonly SurfaceClaim[]) => readonly SurfaceCollision[]`                                                                | Collects bare names claimed by distinct owners in sorted order.                                                                                         |
| `collectSurfaceConflicts`  | function | `(owner: string, exports: Readonly<Record<string, readonly string[]>>) => readonly SurfaceConflict[]`                             | Collects the bare names one owner exports from two or more of its environments.                                                                         |
| `compareSurfaceCollisions` | function | `(collisions: readonly SurfaceCollision[], record: readonly SurfaceCollision[]) => readonly SurfaceFinding[]`                     | Compares collisions with the record and reports errors, recorded subsets, and closures.                                                                 |
| `inferSurfaceSimilarity`   | function | `(name: string, other: string) => SurfaceSimilarity \| undefined`                                                                 | Infers how two different names resemble each other by spelling.                                                                                         |
| `matchesGuideRefusal`      | function | `(error: unknown) => boolean`                                                                                                     | Checks whether an error is the `TARGET` refusal a surface reader raises for a guide its parser refuses, which carries the parser's code in its context. |
| `matchesSurfaceStructure`  | function | `(signature: string) => boolean`                                                                                                  | Checks whether a guide `Signature` cell spells a structure rather than a literal or a type name.                                                        |

#### Compilers

| Name                                | Kind     | Signature                                                                                                                                        | Summary                                                                                                  |
| ----------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| `applyOverrides`                    | function | `(artifacts: readonly Artifact[], overrides: readonly Override[]) => readonly Artifact[]`                                                        | Replaces the content of every drafted artifact an override names.                                        |
| `artifactsToQuestions`              | function | `(artifacts: readonly Artifact[]) => readonly Question[]`                                                                                        | Measures a drafted artifact list against the laws a whole plan decides.                                  |
| `blueprintToConfigArtifacts`        | function | `(blueprint: Blueprint) => readonly Artifact[]`                                                                                                  | Compiles every artifact in the `configs` group.                                                          |
| `blueprintToDevDependencies`        | function | `(blueprint: Blueprint) => Readonly<Record<string, string>>`                                                                                     | Projects a blueprint into the development dependencies its manifest declares.                            |
| `blueprintToToolchainHolds`         | function | `(blueprint: Blueprint) => Readonly<Record<string, ToolchainHold>>`                                                                              | Projects a blueprint into the toolchain holds its browser frameworks require.                            |
| `blueprintToDocumentArtifacts`      | function | `(blueprint: Blueprint) => readonly ContentArtifact[]`                                                                                           | Compiles the generated workspace's root documentation.                                                   |
| `blueprintToEntries`                | function | `(blueprint: Blueprint) => ManifestEntrySet`                                                                                                     | Projects a blueprint into the `bin`, `files`, and `exports` entries its manifest carries.                |
| `blueprintToExports`                | function | `(blueprint: Blueprint) => Readonly<Record<string, unknown>>`                                                                                    | Projects published environments, sheets, and `src/bin` modules into the manifest export map.             |
| `blueprintToFaces`                  | function | `(blueprint: Blueprint) => readonly BrowserExtension[]`                                                                                          | Projects a blueprint into browser extensions restricted to occupied browser axes.                        |
| `blueprintToGate`                   | function | `(blueprint: Blueprint) => readonly string[]`                                                                                                    | Lists the direct scripts the `test` gate runs, in the order each runs.                                   |
| `blueprintToGuideArtifacts`         | function | `(blueprint: Blueprint) => readonly ContentArtifact[]`                                                                                           | Compiles the generated workspace's guide index.                                                          |
| `blueprintToHostArtifacts`          | function | `(blueprint: Blueprint) => readonly Artifact[]`                                                                                                  | Compiles the vendored host artifacts a workspace plans.                                                  |
| `blueprintToMachinery`              | function | `(blueprint: Blueprint) => ViteMachinery`                                                                                                        | Derives the host-specific machinery a generated root Vite configuration carries.                         |
| `blueprintToManifest`               | function | `(blueprint: Blueprint) => string`                                                                                                               | Compiles a blueprint into its `package.json` content.                                                    |
| `blueprintToManifestOverrides`      | function | `(blueprint: Blueprint) => Readonly<Record<string, Readonly<Record<string, string>>>>`                                                           | Projects the scoped npm overrides required by a selected browser showcase.                               |
| `blueprintToOrchestrationArtifacts` | function | `(blueprint: Blueprint) => readonly ContentArtifact[]`                                                                                           | Compiles the blueprint-dependent orchestration artifacts.                                                |
| `blueprintToQuestions`              | function | `(blueprint: Blueprint) => readonly Question[]`                                                                                                  | Measures a blueprint against every law its own fields decide.                                            |
| `blueprintToRootTsconfig`           | function | `(blueprint: Blueprint) => string`                                                                                                               | Compiles the root TypeScript configuration for a blueprint.                                              |
| `blueprintToProjects`               | function | `(blueprint: Blueprint) => readonly string[]`                                                                                                    | Projects a blueprint into the project labels its root Vitest configuration registers.                    |
| `blueprintToOptimizedDependencies`  | function | `(blueprint: Blueprint) => string`                                                                                                               | Compiles the browser projects' pre-bundled dependency list for a blueprint.                              |
| `blueprintToRootVite`               | function | `(blueprint: Blueprint) => string`                                                                                                               | Compiles the root Vite and Vitest configuration for a blueprint.                                         |
| `blueprintToScripts`                | function | `(blueprint: Blueprint) => Readonly<Record<string, string>>`                                                                                     | Projects a blueprint into the scripts its manifest declares.                                             |
| `blueprintToSheets`                 | function | `(blueprint: Blueprint) => readonly string[]`                                                                                                    | Projects a blueprint into its validated sheet-face names in stable order.                                |
| `blueprintToSourceArtifacts`        | function | `(blueprint: Blueprint) => readonly ContentArtifact[]`                                                                                           | Compiles every artifact in the `source` group.                                                           |
| `blueprintToTestArtifacts`          | function | `(blueprint: Blueprint) => readonly ContentArtifact[]`                                                                                           | Compiles every artifact in the `tests` group that is not vendored from the host.                         |
| `blueprintToWritableScripts`        | function | `(blueprint: Blueprint) => readonly ManifestScript[]`                                                                                            | Projects a blueprint into the manifest scripts a region write may replace.                               |
| `dependenciesToQuestions`           | function | `(dependencies: readonly Dependency[], field: string, name: RegExp, range: RegExp) => readonly Question[]`                                       | Measures one declared package list against the name and range syntax it accepts.                         |
| `insertManifestDependencies`        | function | `(manifest: string, additions: DependencyPinSet) => string \| undefined`                                                                         | Inserts dependencies a package manifest does not declare into the section each one names.                |
| `insertManifestEntries`             | function | `(manifest: string, planned: ManifestEntrySet) => string \| undefined`                                                                           | Inserts the planned `bin`, `files`, and `exports` entries a package manifest lacks.                      |
| `insertManifestSection`             | function | `(manifest: string, section: 'dependencies' \| 'devDependencies', dependencies: readonly Dependency[], present: boolean) => string \| undefined` | Inserts dependencies into one section of package manifest text.                                          |
| `overridesToQuestions`              | function | `(overrides: readonly Override[], artifacts: readonly Artifact[]) => readonly Question[]`                                                        | Measures a blueprint's overrides against the artifacts drafted for it.                                   |
| `pathToCondition`                   | function | `(path: string, formats: readonly BuildFormat[]) => Readonly<Record<string, unknown>>`                                                           | Builds one `exports` condition block for a built environment.                                            |
| `planToArtifactFindings`            | function | `(plan: Plan, current: Snapshot) => readonly ArtifactFinding[]`                                                                                  | Compares a plan against a target's current content.                                                      |
| `planToHash`                        | function | `(plan: Plan) => string \| undefined`                                                                                                            | Computes a plan's content identity.                                                                      |
| `replaceManifestRanges`             | function | `(manifest: string, pins: DependencyPinSet) => string \| undefined`                                                                              | Replaces the runtime and development dependency ranges in package manifest text, and never a peer range. |
| `replaceManifestOverride`           | function | `(manifest: string, path: readonly string[], range: string) => string \| undefined`                                                              | Replaces one npm override leaf in manifest text, inserting its absent ancestors.                         |
| `replaceManifestOverrides`          | function | `(manifest: string, overrides: Readonly<Record<string, Readonly<Record<string, string>>>>) => string \| undefined`                               | Replaces selected npm override leaves while preserving every byte outside the edited path.               |
| `replaceManifestScripts`            | function | `(manifest: string, scripts: readonly ManifestScript[]) => string \| undefined`                                                                  | Replaces named script values in package manifest text.                                                   |
| `replacePlanRanges`                 | function | `(plan: Plan, pins: DependencyPinSet) => Plan \| undefined`                                                                                      | Replaces dependency ranges in a plan's manifest and recomputes its identity.                             |
| `srcToEntry`                        | function | `(src: readonly Environment[]) => { readonly main: string; readonly module: string; readonly types?: string; }`                                  | Projects a published selection into the manifest's entry fields.                                         |
| `srcToExports`                      | function | `(src: readonly Environment[]) => Readonly<Record<string, unknown>>`                                                                             | Projects a published selection into the manifest's `exports` map.                                        |

#### Factories

| Name              | Kind     | Signature                                                               | Summary                                                                            |
| ----------------- | -------- | ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `createBlueprint` | function | `(name: string, input?: Partial<Omit<Blueprint, 'name'>>) => Blueprint` | Constructs a `Blueprint` from a name and the fields that differ from the defaults. |

#### Classes

| Name            | Kind  | Signature                                                                            | Summary                                                                                |
| --------------- | ----- | ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| `Compiler`      | class | `new (options?: CompilerOptions) => CompilerInterface`                               | Represents the compile spine: draft, gate, pin, run in that order over a blueprint.    |
| `ScaffoldError` | class | `new (code: ScaffoldErrorCode, message: string, context?: unknown) => ScaffoldError` | Represents the one error this package throws, carrying the coded reason it was raised. |

### Server

Exported from `@orkestrel/scaffold/server`, and reachable from
[`src/server/index.ts`](../src/server/index.ts).

#### Types

| Name                    | Kind | Signature                                                                                                                                                                                                                 | Summary                                                         |
| ----------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `MaterializerEventMap`  | type | `{ readonly write: readonly [path: string]; readonly remove: readonly [path: string]; readonly finish: readonly [result: MaterializeResult]; readonly error: readonly [error: unknown]; readonly destroy: readonly []; }` | Represents the materializer's observation channel.              |
| `UpstreamEventMap`      | type | `{ readonly release: readonly [release: Release]; readonly mirror: readonly [mirror: Mirror]; readonly file: readonly [file: HostFile]; readonly error: readonly [error: unknown]; readonly destroy: readonly []; }`      | Represents the upstream reader's observation channel.           |
| `SurfaceLoader`         | type | `(specifier: string) => unknown`                                                                                                                                                                                          | Loads a module by specifier for validated surface reflection.   |
| `WriteExpectationForm`  | type | `(typeof WRITE_EXPECTATION_FORMS)[number]`                                                                                                                                                                                | Identifies the filesystem form captured in a write expectation. |
| `WriteTransactionPhase` | type | `(typeof WRITE_TRANSACTION_PHASES)[number]`                                                                                                                                                                               | Identifies the lifecycle phase of a write transaction.          |

#### Interfaces

| Name                        | Kind      | Signature                                                                                            | Summary                                                                                           |
| --------------------------- | --------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `BytesReadResult`           | interface | `{ lookup, hex, note, unreachable? }`                                                                | Reports the outcome of one bounded read whose body is taken as exact bytes.                       |
| `Host`                      | interface | `{ manifest, bytes }`                                                                                | Represents a whole vendored host supplied as a value: the membership beside the bytes filling it. |
| `HostInventory`             | interface | `{ lookup, digests, duplicates, note, surface, unreachable? }`                                       | Represents the committed vendored-file inventory as one call's reads are decided against.         |
| `HostManifest`              | interface | `{ entries, roots, surface, digest }`                                                                | Represents the complete vendored-host inventory.                                                  |
| `HostManifestEntry`         | interface | `{ storage, destination, executable, digest }`                                                       | Represents one file record of the vendored host's manifest.                                       |
| `HostStageOptions`          | interface | `{ inventory?, establish?, report?, transfers? }`                                                    | Configures the committed inventory baseline and staging reports.                                  |
| `MaterializeResult`         | interface | `{ target, written, skipped, removed }`                                                              | Reports the outcome of one mutation of a target.                                                  |
| `MaterializerInterface`     | interface | `{ emitter, audit(), materialize(), repair(), mirror(), catalog(), declare(), remove(), destroy() }` | Describes the mutation contract: the package's only filesystem writer.                            |
| `MaterializerOptions`       | interface | `{ host?, on?, error? }`                                                                             | Represents the options for the materializer.                                                      |
| `ReadAllowanceInterface`    | interface | `{ left, spend() }`                                                                                  | Describes the byte allowance one upstream call spends across every read it makes.                 |
| `SurfaceModule`             | interface | `{ createGuide, createSource, extractSourceLines, isGuideError }`                                    | Describes the guide module functions required by surface reflection.                              |
| `TextReadResult`            | interface | `{ lookup, content, note, unreachable? }`                                                            | Reports the outcome of one bounded read whose body is taken as text.                              |
| `Worktree`                  | interface | `{ tracked, dirty }`                                                                                 | Describes what git reports about a target's working tree.                                         |
| `UpstreamInterface`         | interface | `{ emitter, lookup(), fetch(), read(), catalog(), inventory(), destroy() }`                          | Describes the upstream contract: the package's only network reader, and it never writes.          |
| `UpstreamOptions`           | interface | `{ repository?, registry?, concurrency?, retries?, limit?, budget?, on?, error? }`                   | Represents the options for the upstream reader.                                                   |
| `WriteAnchor`               | interface | `{ path, device, inode }`                                                                            | Represents one physical directory identity captured across a write transaction.                   |
| `WriteDirectoryResult`      | interface | `{ anchor, created }`                                                                                | Reports the final directory anchor of a write transaction and the subset one call created.        |
| `WriteExpectation`          | interface | `{ path, shape, device?, inode?, modified?, size?, digest? }`                                        | Represents one destination snapshot captured before a write and required to survive it.           |
| `WritePrecondition`         | interface | `{ path, shape, digest? }`                                                                           | Describes the narrower caller-observed destination state a write transaction must still match.    |
| `WriteTransactionInterface` | interface | `{ target, expectations, open, phase, write(), copy(), establish(), remove(), commit(), discard() }` | Describes one staged, reversible mutation of one target directory.                                |

#### Constants

| Name                                | Kind  | Signature                                                 | Summary                                                                                               |
| ----------------------------------- | ----- | --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `BRANCH_PATTERN`                    | const | `RegExp`                                                  | Matches the Git branch syntax the repository endpoint accepts.                                        |
| `DEFAULT_BRANCH`                    | const | `"main"`                                                  | Holds the repository branch a raw content read addresses when a caller names none.                    |
| `DEFAULT_REGISTRY_BASE`             | const | `"https://registry.npmjs.org"`                            | Holds the registry a version read addresses when a caller names none.                                 |
| `DEFAULT_REPOSITORY_BASE`           | const | `"https://raw.githubusercontent.com"`                     | Holds the raw content host a repository read addresses when a caller names none.                      |
| `DEFAULT_UPSTREAM_CONCURRENCY`      | const | `6`                                                       | Sets the simultaneous upstream requests a reader opens with, under `MAX_UPSTREAM_CONCURRENCY`.        |
| `DEFAULT_UPSTREAM_RETRIES`          | const | `0`                                                       | Sets the retries one upstream request is given when a caller names none.                              |
| `DEFAULT_UPSTREAM_TIMEOUT`          | const | `10000`                                                   | Sets the timeout one upstream request is given when a caller names none, in milliseconds.             |
| `DIGEST_PATTERN`                    | const | `RegExp`                                                  | Matches the exact SHA-256 syntax a digest is stated in: sixty-four lowercase hexadecimal digits.      |
| `DRIVE_PATTERN`                     | const | `RegExp`                                                  | Matches the drive prefix a Windows host path may open with.                                           |
| `INVALID_SEGMENT_CHARACTER_PATTERN` | const | `RegExp`                                                  | Matches the visible characters no host path segment may carry.                                        |
| `MANIFEST_NAME`                     | const | `"manifest.json"`                                         | Reserves the metadata name a staged vendored host writes at its own root.                             |
| `MAX_BRANCH_LENGTH`                 | const | `255`                                                     | Caps the characters one repository branch may carry.                                                  |
| `MAX_ENDPOINT_LENGTH`               | const | `2048`                                                    | Caps the characters one caller-supplied upstream endpoint may carry.                                  |
| `MAX_INVENTORY_PATHS`               | const | `100000`                                                  | Caps the paths one target's working-tree inventory may report.                                        |
| `MAX_PATH_DEPTH`                    | const | `64`                                                      | Caps the segments one host path may carry.                                                            |
| `MAX_PATH_SEGMENT_BYTES`            | const | `255`                                                     | Caps the UTF-8 bytes one host path segment may encode to.                                             |
| `MAX_UPSTREAM_CONCURRENCY`          | const | `64`                                                      | Caps the simultaneous upstream requests.                                                              |
| `MAX_UPSTREAM_RETRIES`              | const | `5`                                                       | Caps the retries one upstream request may be given after a transport fault.                           |
| `MAX_UPSTREAM_TIMEOUT`              | const | `300000`                                                  | Caps the timeout one upstream request may be given, in milliseconds.                                  |
| `ORKESTREL_SCOPE`                   | const | `"orkestrel"`                                             | Names the npm scope and repository owner the fleet's packages and sources are published under.        |
| `PACKUMENT_MEDIA_TYPE`              | const | `"application/vnd.npm.install-v1+json"`                   | Names the media type that selects the registry's abbreviated packument.                               |
| `RESERVED_SEGMENT_PATTERN`          | const | `RegExp`                                                  | Matches the Windows device names that stay reserved even when an extension follows.                   |
| `SCAFFOLD_REPOSITORY`               | const | `"scaffold"`                                              | Names the repository this package's own vendored files are served from.                               |
| `UNREADABLE_VERSION_NOTE`           | const | `"the answer carries no readable latest version"`         | Holds the note a release carries when its packument names no readable version under the `latest` tag. |
| `WRITE_EXPECTATION_FORMS`           | const | `readonly ["absent", "file", "directory"]`                | Lists the filesystem forms a staged write expectation records before staging.                         |
| `WRITE_TRANSACTION_PHASES`          | const | `readonly ["open", "committed", "reverted", "discarded"]` | Lists the lifecycle phases a write transaction passes through.                                        |

#### Guards

| Name                    | Kind     | Signature                                         | Summary                                                                             |
| ----------------------- | -------- | ------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `isBranch`              | const    | `Guard<string>`                                   | Narrows a value to a Git branch the repository endpoint accepts.                    |
| `isCatalogEntries`      | const    | `Guard<readonly CatalogEntry[]>`                  | Narrows a value to a bounded list of fleet catalog rows.                            |
| `isDependencies`        | const    | `Guard<readonly Dependency[]>`                    | Narrows a value to a bounded list of declared runtime dependencies.                 |
| `isDependencyNames`     | const    | `Guard<readonly string[]>`                        | Narrows a value to a bounded list of `@orkestrel` package names.                    |
| `isDigest`              | const    | `Guard<string>`                                   | Narrows a value to one exact SHA-256 digest.                                        |
| `isEndpoint`            | const    | `Guard<string>`                                   | Narrows a value to a bounded upstream endpoint.                                     |
| `isFilesystemPath`      | function | `(value: unknown) => value is string`             | Narrows a value to a path naming a location on this host.                           |
| `isHost`                | const    | `Guard<Host>`                                     | Narrows a value to one `Host`.                                                      |
| `isHostManifest`        | const    | `Guard<HostManifest>`                             | Narrows a value to one `HostManifest`.                                              |
| `isHostManifestEntry`   | const    | `Guard<HostManifestEntry>`                        | Narrows a value to one `HostManifestEntry`.                                         |
| `isInventory`           | function | `(value: unknown) => value is readonly unknown[]` | Narrows a value to a working-tree inventory within the limit one target may report. |
| `isManifestRegionSet`   | const    | `Guard<ManifestRegionSet>`                        | Narrows a value to one `ManifestRegionSet`.                                         |
| `isMaterializerHooks`   | const    | `Guard<EmitterHooks<MaterializerEventMap>>`       | Narrows a value to the materializer's initial listener record.                      |
| `isMaterializerOptions` | const    | `Guard<MaterializerOptions>`                      | Narrows a value to `MaterializerOptions`.                                           |
| `isMirrors`             | const    | `Guard<readonly Mirror[]>`                        | Narrows a value to a bounded list of fetched guide mirrors.                         |
| `isPaths`               | const    | `Guard<readonly string[]>`                        | Narrows a value to a bounded list of target-relative paths.                         |
| `isSurfaceModule`       | function | `(value: unknown) => value is SurfaceModule`      | Narrows a value to the callable guide functions surface reflection requires.        |
| `isWorktree`            | const    | `Guard<Worktree>`                                 | Narrows a value to a `Worktree`.                                                    |
| `isTimeout`             | const    | `Guard<number>`                                   | Narrows a value to a per-request timeout in milliseconds.                           |
| `isUpstreamHooks`       | const    | `Guard<EmitterHooks<UpstreamEventMap>>`           | Narrows a value to the upstream reader's initial listener record.                   |
| `isUpstreamOptions`     | const    | `Guard<UpstreamOptions>`                          | Narrows a value to `UpstreamOptions`.                                               |

#### Helpers

| Name                      | Kind     | Signature                                                                                                           | Summary                                                                                           |
| ------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `climbRealPath`           | function | `(current: string, segments: readonly string[], depth: number) => string \| undefined`                              | Climbs from an absolute path to its deepest existing ancestor and resolves it through every link. |
| `collectIndexed`          | function | `<TResult>(entries: ReadonlyArray<readonly [number, TResult]>) => readonly TResult[]`                               | Places each result at the index its entry names, in a fresh array.                                |
| `computeDigest`           | function | `(content: string) => string`                                                                                       | Computes the SHA-256 digest of text.                                                              |
| `computeFileDigest`       | function | `(path: string) => string \| undefined`                                                                             | Computes the SHA-256 digest of one file's exact bytes.                                            |
| `computeManifestDigest`   | function | `(entries: readonly HostManifestEntry[], roots: readonly string[], surface: readonly SurfaceCollision[]) => string` | Computes the digest of a vendored host's declared membership.                                     |
| `decodeHexText`           | function | `(hex: string) => string \| undefined`                                                                              | Decodes exact bytes stated in hexadecimal as strict UTF-8 text.                                   |
| `filesToHost`             | function | `(files: readonly HostFile[], floor: Host) => Host \| undefined`                                                    | Assembles a whole vendored host from live files and the installed floor.                          |
| `hexToDigest`             | function | `(hex: string) => string`                                                                                           | Projects exact bytes stated in hexadecimal to their SHA-256 digest.                               |
| `isExactCaseFile`         | function | `(path: string) => boolean`                                                                                         | Tests whether a path is a physical file with exact on-disk casing.                                |
| `isPhysicalDirectory`     | function | `(path: string) => boolean`                                                                                         | Tests whether a path is a physical directory this package will read or write into.                |
| `isPhysicalFile`          | function | `(path: string) => boolean`                                                                                         | Tests whether a path is a physical file this package will read or replace.                        |
| `isVacant`                | function | `(target: string) => boolean`                                                                                       | Tests whether a target is safe to write a fresh workspace into.                                   |
| `listAncestors`           | function | `(path: string, limit?: number) => readonly string[]`                                                               | Lists a path followed by each directory above it, nearest first.                                  |
| `listCanonPaths`          | function | `(target: string, groups: readonly ArtifactGroup[]) => readonly string[]`                                           | Lists the canon paths a target holds, filtered to a plan's groups.                                |
| `listDirectories`         | function | `(root: string) => readonly string[]`                                                                               | Lists a directory's descendant directories as sorted root-relative paths.                         |
| `listFiles`               | function | `(root: string) => readonly string[]`                                                                               | Lists a directory's files as sorted root-relative paths.                                          |
| `listWrapperPaths`        | function | `(target: string, groups: readonly ArtifactGroup[]) => readonly string[]`                                           | Lists the configuration wrappers a target holds, filtered to a plan's groups.                     |
| `matchesAnchor`           | function | `(anchor: WriteAnchor) => boolean`                                                                                  | Tests whether a path still holds the captured directory identity.                                 |
| `matchesExecutablePath`   | function | `(path: string) => boolean`                                                                                         | Tests whether a vendored path is one a target receives executable.                                |
| `matchesExpectation`      | function | `(expectation: WriteExpectation) => boolean`                                                                        | Tests whether a destination still holds what was captured of it.                                  |
| `matchesGitPath`          | function | `(path: string) => boolean`                                                                                         | Tests whether a path addresses a target's own repository metadata.                                |
| `matchesAbsentEntry`      | function | `(error: unknown) => boolean`                                                                                       | Tests whether a caught filesystem error reports an absent path.                                   |
| `matchesPrecondition`     | function | `(precondition: WritePrecondition) => boolean`                                                                      | Tests whether a destination still matches the narrower state a caller observed.                   |
| `matchesProtectedPath`    | function | `(path: string) => boolean`                                                                                         | Tests whether a target-relative path is one no verb may delete.                                   |
| `matchesSensitivePath`    | function | `(path: string) => boolean`                                                                                         | Tests whether a path names local configuration or a credential.                                   |
| `pathToStorage`           | function | `(path: string) => string`                                                                                          | Projects a target-relative path to the storage name a vendored host holds it under.               |
| `pruneEmptiedDirectories` | function | `(target: string, removed: readonly string[]) => readonly string[]`                                                 | Removes every directory one set of deletions emptied.                                             |
| `readAnchor`              | function | `(path: string) => WriteAnchor \| undefined`                                                                        | Captures one directory's physical identity.                                                       |
| `readExpectation`         | function | `(path: string) => WriteExpectation \| undefined`                                                                   | Captures what one destination holds before a write.                                               |
| `readFileHex`             | function | `(root: string, path: string, limit?: number) => string \| undefined`                                               | Reads one contained file as its exact bytes in lowercase hexadecimal.                             |
| `readFileText`            | function | `(root: string, path: string, limit?: number) => string \| undefined`                                               | Reads one contained file as bounded UTF-8 text.                                                   |
| `readHostFloor`           | function | `(root?: string) => Host`                                                                                           | Reads the installed vendored host floor as a value.                                               |
| `readHostManifest`        | function | `(host: string, name?: string) => HostManifest \| undefined`                                                        | Reads a vendored host's manifest, when it carries one.                                            |
| `readHostManifestEntry`   | function | `(destination: string, source: string) => HostManifestEntry \| undefined`                                           | Derives one vendored-host manifest entry from a file in a checkout.                               |
| `readSnapshot`            | function | `(target: string, paths: readonly string[]) => Snapshot`                                                            | Reads a target's current bytes at the paths a plan claims.                                        |
| `readSurfaceBaseline`     | function | `(root: string, name?: string) => readonly SurfaceCollision[] \| undefined`                                         | Reads the Surface collision baseline from a committed inventory.                                  |
| `readSurfaceCollisions`   | function | `(root: string) => ReadonlyMap<string, readonly string[]>`                                                          | Reads bare Surface names claimed by distinct package guides.                                      |
| `readSurfaceClaims`       | function | `(root: string, loader?: SurfaceLoader) => readonly SurfaceContract[]`                                              | Reads each immediate package guide's bare names under its file owner.                             |
| `readSurfaceCandidate`    | function | `(root: string, loader?: SurfaceLoader) => SurfaceCandidate`                                                        | Reads a checkout's combined guide and barrel claims under its manifest owner.                     |
| `readSurfaceFile`         | function | `(root: string \| Host, owner: string, label: string, loader?: SurfaceLoader) => SurfaceContract \| undefined`      | Reads one owner's `guides/<owner>.md` under a root, or from a verified host value, as a claim.    |
| `readSurfaceGuide`        | function | `(text: string, owner: string, source: string, loader?: SurfaceLoader) => SurfaceContract`                          | Reads one guide's claims and reports parser refusals with its owner and source.                   |
| `readSurfaceModule`       | function | `(loader?: SurfaceLoader) => SurfaceModule`                                                                         | Loads and validates the guide functions required by surface reflection.                           |
| `readSurfaceRecord`       | function | `(root: string) => readonly SurfaceCollision[]`                                                                     | Reads a data root's verified collision record.                                                    |
| `resolveHostRoot`         | function | `() => string`                                                                                                      | Resolves the bundled host root from the executing module's location.                              |
| `resolveContainedPath`    | function | `(root: string, path: string) => string \| undefined`                                                               | Resolves a root-relative path and refuses one that leaves its root.                               |
| `resolveRealPath`         | function | `(path: string) => string \| undefined`                                                                             | Resolves a path through the real filesystem, keeping the part that does not exist yet.            |
| `resolveSurfaceLoader`    | function | `(roots: readonly string[]) => SurfaceLoader`                                                                       | Resolves the guide loader one surface run passes to every reader.                                 |
| `stageBytes`              | function | `(host: Host, root: string, destinations: readonly string[]) => readonly HostManifestEntry[]`                       | Stages the named destinations of a value host into a private root.                                |
| `stageHost`               | function | `(checkout: string, host: string, options?: HostStageOptions) => readonly HostManifestEntry[]`                      | Stages a vendored host root from a real checkout.                                                 |
| `stageInventory`          | function | `(checkout: string, path?: string) => HostManifest`                                                                 | Stages the committed inventory of the files a vendored host carries.                              |

#### Classes

| Name               | Kind  | Signature                                                                                                                   | Summary                                                                                       |
| ------------------ | ----- | --------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `Materializer`     | class | `new (options?: MaterializerOptions) => MaterializerInterface`                                                              | Represents the mutation spine: read the vendored host, re-derive the target, stage, swap.     |
| `ReadAllowance`    | class | `new (budget: number) => ReadAllowanceInterface`                                                                            | Represents the byte allowance one upstream call spends across every read it makes.            |
| `Upstream`         | class | `new (options?: UpstreamOptions) => UpstreamInterface`                                                                      | Represents the reading spine: one bounded, unauthenticated, redirect-free request per answer. |
| `WriteTransaction` | class | `new (target: string, paths: readonly string[], preconditions?: readonly WritePrecondition[]) => WriteTransactionInterface` | Represents one staged, reversible mutation of one target directory.                           |

## Methods

`Compiler` implements `CompilerInterface`, `Materializer` implements `MaterializerInterface`,
`ReadAllowance` implements `ReadAllowanceInterface`, `Upstream` implements
`UpstreamInterface`, and `WriteTransaction` implements `WriteTransactionInterface`. Each class exposes
exactly its interface's members and nothing more, so the following interface tables describe the
classes too.

#### `CompilerInterface`

| Method    | Summary                                                                       |
| --------- | ----------------------------------------------------------------------------- |
| `compile` | Compiles a blueprint into a plan through the draft, gate, and pin stages.     |
| `audit`   | Compiles a blueprint and compares its plan to a target's current content.     |
| `destroy` | Tears the compiler down. Every later call throws, and teardown is idempotent. |

#### `MaterializerInterface`

| Method        | Summary                                                                           |
| ------------- | --------------------------------------------------------------------------------- |
| `audit`       | Compares a plan with a target through the vendored host that will repair it.      |
| `materialize` | Writes a plan into a vacant target.                                               |
| `repair`      | Writes a plan into an existing target, guided by an audit of it.                  |
| `mirror`      | Writes fetched dependency guides to their local mirrors.                          |
| `catalog`     | Rewrites the marker-bounded package table in the target's catalog agent file.     |
| `declare`     | Rewrites the manifest regions the caller names in the target's manifest.          |
| `remove`      | Re-derives and deletes the tracked files the plan does not own.                   |
| `destroy`     | Tears the materializer down. Every later call throws, and teardown is idempotent. |

#### `ReadAllowanceInterface`

| Method  | Summary                                          |
| ------- | ------------------------------------------------ |
| `spend` | Spends bytes a read consumed from the allowance. |

#### `UpstreamInterface`

| Method      | Summary                                                                                     |
| ----------- | ------------------------------------------------------------------------------------------- |
| `lookup`    | Looks up the highest eligible release each declared range admits.                           |
| `fetch`     | Fetches each named package's guide, beside the local mirror it answers for.                 |
| `read`      | Reads each named vendored file from the repository, beside the target bytes it answers for. |
| `catalog`   | Catalogs the published fleet from the registry's organization package list.                 |
| `inventory` | Reads the verified upstream inventory and its collision record.                             |
| `destroy`   | Tears the reader down, aborting every request in flight. Teardown is idempotent.            |

#### `WriteTransactionInterface`

| Method      | Summary                                                                               |
| ----------- | ------------------------------------------------------------------------------------- |
| `write`     | Stages one text file.                                                                 |
| `copy`      | Stages one byte-for-byte copy of a file that already exists on this host.             |
| `establish` | Establishes one directory inside the target, one segment at a time.                   |
| `remove`    | Marks one file for deletion at commit.                                                |
| `commit`    | Promotes every staged file and takes every marked file, or rolls the whole call back. |
| `discard`   | Abandons the transaction and removes everything it created.                           |

## Command line

Authority is the verb's: `audit` and `surface` read without writing, and no
option grants a write.

| Verb        | Writes                                                                                     |
| ----------- | ------------------------------------------------------------------------------------------ |
| `new`       | A whole workspace, into a target that holds nothing the plan would collide with            |
| `audit`     | Nothing                                                                                    |
| `surface`   | Nothing                                                                                    |
| `repair`    | Each planned path the target is missing or has let drift, and the range and script regions |
| `catalog`   | The package table, the guide mirrors, and the range region                                 |
| `overwrite` | Everything `repair` and `catalog` write, deletions, and missing planned dependencies       |

### Baselines

Every remote surface reads its live source first and falls back, whole, to the copy the installed
package distributes; each operation reports one baseline word per surface. A surface can select
`floor` only where the package distributes a copy. When organization membership is unreachable,
`catalog` performs a guide-only refresh and preserves the catalog table and dependency ranges.
It selects declared packages by default and the hosted catalog's names with `--all`, excluding
the target's own package. The result carries an explanatory `note` and omits `membership`,
claims no version provenance, and exits `1`.

For `new`, `repair`, `catalog`, and `overwrite`, authoritative absence on a version surface never
selects `floor`, and no verb writes a range for a package the registry says is absent, because that
range produces an uninstallable manifest. `repair`, `overwrite`, and `catalog` keep the declared
`dependencies` or `devDependencies` range of an `@orkestrel` package that the registry answers
`404` for or the organization catalog does not list, byte for byte, re-pin every other declaration,
name the kept package on standard error, carry its release row with `lookup: 'absent'`, and exit
`1`. Every other absence stays a `FETCH` refusal: a packument with no admitted version, a `404` for
a package outside the fleet, and a `404` for a package `new` would declare. `audit` turns release
absence into questions and returns its audit result. Transport faults, timeouts, rate refusals,
byte-bound refusals, and integrity refusals can select the floor.

The guide surface is the per-row exception to whole-surface fallback, for absence as well as for
faults. A foreign guide the host could not serve — a failed read, or the `404` a published package
with a private repository answers with — keeps the target's existing mirror as its floor. If the
target has no copy, the Materializer writes the verified hosted guide from `dist/host/guides`.
The observed target bytes remain the write precondition. A path unavailable from upstream and the
host stays unresolved, and its mirror verdict retains the original failure. Other guide rows can
still update. When at least one selected guide fails to resolve live,
`provenance.guides` is `floor` for the result; it is `live` only when every selected guide resolved
live.

A value `Host` can carry live host-owned bytes beside installed floor bytes for deferred guide and
catalog paths. Each surface still contributes one baseline. Deferred paths are presence-only, and
repair never writes their floor bytes.

Every verb that reads upstream carries `provenance` in its machine-readable result. The record names only the remote
surfaces that the verb read. A host supplied by the `--from` option is absent because it comes from
a local path.

`scaffold --help` prints the whole reference:

```text
scaffold <verb> [options]

  scaffold new <name> [--src <list>] [--app <list>] [--bin] [--styles] [--themes] [--showcase] [--extend <list>] [--deps <list>] [--offline] [--from <path>] [--target <path>] [--json]
      scaffold a workspace
  scaffold audit [--groups <list>] [--offline] [--from <path>] [--target <path>] [--json]
      report how the target compares to its plan, writing nothing
  scaffold surface [<checkout>...] [--offline] [--from <path>] [--target <path>] [--json]
      report fleet name collisions against the recorded baseline, writing nothing
  scaffold repair [--groups <list>] [--offline] [--from <path>] [--target <path>] [--json]
      write each planned path the target is missing or has let drift
  scaffold catalog [--all] [--from <path>] [--target <path>] [--json]
      regenerate the package table and refresh the guide mirrors
  scaffold overwrite [--groups <list>] [--dirty] [--offline] [--from <path>] [--target <path>] [--json]
      do everything repair and catalog do, then delete what the plan does not own, re-declare the dependency ranges, and declare each planned dependency the manifest lacks

options
  --src <list>                   the published library environments to build: core, browser, server
  --app <list>                   the private application environments to build: core, browser, server
  --bin                          scaffold a command-line executable at src/bin/main.ts
  --styles                       select the base styles surface
  --themes                       select themes; requires --styles
  --showcase                     select the showcase; requires --app browser
  --extend <list>                select surface:name extensions on the selected surfaces
  --deps <list>                  the @orkestrel/* packages the workspace depends on
  --groups <list>                the artifact groups to cover; every group when absent
  --all                          fetch a guide for every package the organization publishes, not the declared ones alone
  --dirty                        delete from a tree carrying uncommitted changes
  --offline                      use the distributed dependency and vendored-host floors without reading upstream
  --from <path>                  read the data root from a local path instead of the bundled one; catalog alone accepts it more than once
  --target <path>                the directory the verb operates on; the working directory when absent
  --json                         emit one machine-readable value instead of a report
  ORKESTREL_SCAFFOLD_REGISTRY    the registry base mapped to upstream.registry.base
  ORKESTREL_SCAFFOLD_REPOSITORY  the repository base mapped to upstream.repository.base

exit codes
  0  clean
  1  drift or failure
  2  usage error
```

An option a verb does not list is refused by name rather than parsed and ignored. `--help` is the
one exception, because it replaces the run rather than modifying it: a command line carrying
`--help` anywhere prints the whole reference and exits `0` before the line is read as a command, so
no verb has to list it. Without the `--offline` option, every verb reaches the registry, and none of
them invents a range when the read produces no answer. `surface` given `--from` reads that root
alone. Dependency floors states what each verb reads and what it does then.

At their defaults, online runs contact `registry.npmjs.org` for scoped package packuments and the
`/-/org/orkestrel/package` membership path. They contact `raw.githubusercontent.com` for guide
files on `main`, the scaffold repository's `host.json` file, and changed vendored paths.
`ORKESTREL_SCAFFOLD_REGISTRY` replaces the registry base, and
`ORKESTREL_SCAFFOLD_REPOSITORY` replaces the repository base. These settings change which host
answers a read and grant no verb write authority that it did not already have.

`new --bin` creates the executable entry, its test, and its scoped Vite and TypeScript wrappers.

A `src/bin` module takes no creation option. Write it as a direct child `src/bin/<name>.ts` whose
name `BIN_MODULE_PATTERN` admits and `CENTRAL_FILE_NAMES` does not name, as an import from a library
environment through its `@src/*` alias followed by `export default` of the imported value, because
a host tool such as Vitest's `--reporter=<specifier>` loads the module's default export. The reading
verbs list every direct `.ts` file whose name opens with a lowercase letter and names no
centralized file in `bin`, and the gate refuses one `isBinModule` rejects, such as `my-tool`.
`main` stays the executable. Each module other than
`main` builds through `srcBin` and `configs/src/vite.bin.config.ts` to the ES-only
`dist/bin/<name>.js` with its rolled-up `dist/bin/<name>.d.ts`, and the manifest exports it as
`./<name>`. Only `main.js` carries the `#!/usr/bin/env node` banner, and only `main` plans the `bin`
command. Every module shares `check:src:bin`, `build:src:bin`, `test:src:bin`, and the `src:bin`
project over `tests/src/bin`. The build keeps every `@src/*` specifier external and rewrites it
through `output.paths` to the built `../src/<environment>/index.js`, and `rewriteSourceSpecifier`
writes the same path into each declaration. The vendored `.oxlintrc.json` admits a default export
in `src/bin/*.ts` and refuses a relative import of `src/core` or `src/server` from `src/bin`, which
would bundle a second copy of the environment. The distribution proof reads `dist/bin` as its own
face and reports a library source copied into it. The gate refuses a module whose `./<name>`
subpath another planned subpath takes, such as `src/bin/server.ts` beside `src/server`, and names
both. A consumer loads a module by its subpath: in a package named `@orkestrel/sample`,
`src/bin/reporter.ts` publishes `./reporter`, which `--reporter=@orkestrel/sample/reporter` loads.

When an existing workspace adds a `src/bin` module, `overwrite` writes every row its manifest
lacks: `exports["./<name>"]`, `dist/bin` in `files`, `check:src:bin`, `build:src:bin`, and
`test:src:bin`. It extends `test:src`, `check:src`, and `build:src` where each still holds a value
an earlier plan generated. `repair` writes the scripts and none of the entries. Before the write,
`audit` reports the missing entries in its `entries` question and the missing scripts in its
`scripts` question. Where the package owns `check:src` or `build:src`, the `scripts` question asks
you to invoke `npm run check:src:bin` from the `check:src` chain and `npm run build:src:bin` from
the `build:src` chain. Where the manifest declares no `check:src` or `build:src`, the question names
the script to add and the `check` or `build` chain that invokes it. Where the package owns
`test:src`, the `projects` question asks you to add `--project src:bin` to it, and `overwrite`
refuses the `configs` group with that same step named until a chain from `test` reaches the
project. `src/bin/main.ts` adds the `bin` command to the same rows. An executable reaches `dist/src` only through
the `@src/*` specifiers its build rewrites, one per library environment, so `dist/src` is packed
only where a library environment or a sheet builds into it, and an executable beside neither packs
`dist/bin` and no `dist/src`. An added library environment follows the
same rule: `overwrite` writes its subpath, `check:src:<environment>`, `build:src:<environment>`,
and `test:src:<environment>`, and extends the generated aggregates.

The `new --app browser` command selects the journey axis, creates its birth-owned wrapper,
defines `appJourney` in the root configuration, and excludes the browser integration suite from
`app:browser`. Its manifest declares `test:journey`. A `private: true` workspace invokes it after
`npm run test:app` in `test`; a publishing workspace runs application and journey suites on demand,
outside release gates and chains. It also declares `journey: capture journey` and `capture: capture frames` for explicit
scoped selections. A selection without a browser application emits no journey axis. `--styles`, `--themes`,
`--showcase`, and `--extend` select the structural facts and the extensions, and Surfaces and extensions
states what each emits and what each refuses. Creation leaves `setup` empty, and the remaining
structural facts take no creation option. Add a root `tests/setup*.test.ts` proof for `setup`,
`tests/guides.test.ts` for `guides`, `tests/integration.test.ts` for `integration`,
`tests/conformance.test.ts` for `conformance`, `tests/tree.test.ts` for `tree`,
an exact-case `*.test.ts` file at any depth beneath `tests/services/<service>` for each name in
`services`, an
exact-case `*.test.ts` file beneath `tests/studies`, outside any `node_modules` or `.git` directory,
for `studies`, `tests/setupGlobal.ts` for `global`, `tests/setupIsolation.ts` for `isolation`,
`configs/app/vite.journey.config.ts` for `journey`, and
`configs/agents/tsconfig.skills.json` for `skills`; reading verbs detect each exact-case file and
register its fixed machinery. An explicitly supplied
plan with `vendors` owns and protects the birth-owned `scripts/service.sh` inventory skeleton.
Reading verbs do not infer its vendor list from edited text and cannot preserve an arbitrary present
script on that basis.

`distribution` is not on that list. Publishing at least one `src` environment or one sheet face is
its whole condition, and scaffold writes `tests/distribution.test.ts` itself rather than waiting for
you to. Limits states what makes that one proof generable when the others are not.

### Check fleet names

Run `scaffold surface` before publishing a candidate checkout. The command reads every owner's
`## Surface` claims, groups the bare names that distinct owners claim into collisions, and compares
them with the collision record. It reads each source the way `catalog` does, from the freshest one
down to the bundled floor, and stops at the first that answers:

| Reading    | Sources, freshest first                                                                                                                       |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Membership | Every candidate, then the registry's organization list through `Upstream.catalog`, or the data root's catalog table when that read fails      |
| Claims     | The candidate's working tree, then the owner's guide on `main` through `Upstream.fetch`, then the data root's `guides/<owner>.md`             |
| Record     | A `--from` root's `manifest.json` or `host.json`, then scaffold's `host.json` on `main` through `Upstream.inventory`, then the bundled record |

An owner that no claim source answers for is `unread`, never an owner claiming nothing. The
registry's published package copy is in no order. `--offline` reads the bundled guides, catalog
table, and record without a request. `--from <path>` reads that root alone, without a request. A
missing or malformed record refuses the run. The bundled root and a built root, one carrying
`manifest.json`, are read through their verified inventory: a floor guide the inventory does not
declare is unread, and a declared file whose bytes do not match its digest refuses the run. A
checkout root without `manifest.json` is read by path.

The membership read is the first registry request, and the record read through
`Upstream.inventory` is the first repository request. When either produces no HTTP response, the
command reads nothing further and refuses with `FETCH`. A request produces no HTTP response when
`fetch` rejects before the response headers arrive: the host name does not resolve, the connection
is refused, the TLS handshake fails, the connection is reset or closed, or the timeout expires.
`URL` is the request's address and `CAUSE` the transport note, such as
`TypeError: fetch failed (ECONNREFUSED)`:

```text
Surface registry is unreachable from this host: the organization package list at URL produced no answer: CAUSE. Use --offline to check against the bundled guides.
Surface repository is unreachable from this host: the vendored inventory at URL produced no answer: CAUSE. Use --offline to check against the bundled guides.
```

A response that arrives is an answer rather than an outage, whatever follows it: an HTTP failure, a
malformed body, and a reset or timeout after the response headers arrive each leave that reading to
its floor source, and the run continues. The command gives each upstream read one attempt.

Each positional checkout contributes its `guides/<owner>.md` names together with every barrel
surface reflected from its immediate `src/<environment>` directories. Its package manifest names
the owner, with the `@orkestrel/` scope removed. The `--target` directory defaults to the working
directory and joins the candidates when it holds `package.json`. Candidates that share an owner
contribute their combined names, and candidate claims replace every other source for that owner,
including when the candidate claims no names. A name a candidate's barrels export from two or more
of its `src/<environment>` directories is a conflict: export it once from `src/core`, or give each
environment's export a distinct name. The record never holds a conflict, so a conflict fails every
run that reads its owner as a candidate.

A candidate refuses, naming its path, when its manifest is unreadable, when it has neither its guide
nor `src/` (an app-only workspace, which publishes no surface and relies on its `test:policy`
`surface` rule), when its guide exists but is not UTF-8 text within the artifact bound, or when a
TypeScript source under `src/` cannot be read. Only `.ts` files under `src/` are read, so a binary
asset there is ignored. A barrel holding a statement other than `export * from './module.js'`
refuses with the statement named, because the reflection follows nothing else and an incomplete
reading never reports clean. When `@orkestrel/guide` refuses a guide from any source with an error
its `isGuideError` guard accepts, such as a `## Surface` header other than
`Name | Kind | Signature | Summary`, the command refuses with `TARGET`, naming the owner and the
source, carrying the parser's message, and holding the guide error's `code` in the refusal's
context. Any other error the parser raises propagates unchanged.

One run reads every guide and barrel through one `@orkestrel/guide` module, which
`resolveSurfaceLoader` selects. When a candidate's manifest names `@orkestrel/guide`, the run loads
the module through that checkout's own package exports, so guide's own checkout checks its claims
with its own build; otherwise the run loads the copy installed beside scaffold. Loading that module
executes the guide candidate's build output inside the scaffold process. The command refuses with
`TARGET` when two candidates name `@orkestrel/guide`, and when the guide candidate's exports do not
resolve, naming the checkout and the `npm run build` command its exports need.

Compare unpublished candidates together with this command:

```sh
scaffold surface ../router ../server --from . --json
```

The comparison uses the bare identifier, case included, across declaration keywords and
environments. A name claimed by distinct owners is a collision. A collision absent from the record,
or carrying an owner absent from its recorded owner set, has `error` standing. When another guide
claims the name, the keeper a declared transfer names is a recorded owner of it from the first build
after the declaration, so its claim reads `recorded` before its guide is mirrored. A release build
declares the transfers in `SURFACE_TRANSFERS`. A collision with the same or fewer owners has
`recorded` standing. A recorded name that no longer collides has `closed` standing, so a release can
shrink the record.

A name a candidate adds is one its claims hold and its owner's published guide does not. The
published guide is read in the order the Claims row gives for any other owner: the guide on `main`,
then the data root's `guides/<owner>.md`, or that root's guide alone under `--from`. That guide
sets only the advisory baseline, so when its parser refuses it the command reads the next source,
and with none left every name the candidate claims counts as added; a refused guide for any other
owner stops the run. The command compares each added name with every other owner's claimed names, never with the candidate's own,
and reports an advisory for each near name: a case-fold twin (`case`), a singular or plural form by
`s`, `es`, or `y` to `ies` (`plural`), or a name one insertion, deletion, or substitution away when
both names hold at least `SURFACE_EDIT_LENGTH` characters (`edit`). It also reports a different
name whose `Signature` cell equals the added name's cell (`signature`) when `matchesSurfaceStructure`
reads that cell as a structure: a member list with at least one member, its array and union forms
included. A pair that is both a near name and an equal structure reports once in each class. A literal, a bare
primitive, a type reference, a function type, and an empty member list are no structure, and a name
only a barrel claims carries no cell. An advisory never changes the exit code; rule each one under
`.claude/rules/names.md` § Fleet name ownership before you publish. Each advisory prints one line,
where `NAME` is the added name, `OWNER` the candidate, `PEER` the other name, `HOLDER` the other
owner, and `CLASS` the similarity:

```text
Surface advisory "NAME": "OWNER" adds it beside "PEER" from "HOLDER" (CLASS). Rule it under fleet name ownership before the upload.
```

The command returns `1` when a collision has `error` standing, a candidate carries a conflict, or
an owner is unread. A run without
`--offline` or `--from` also returns `1` when membership fell to the floor catalog table, any
owner fell to the floor guide, or the record fell to the floor inventory. Every other completed run returns `0`, and malformed arguments return `2`.

The human report names membership when it fell to the floor catalog table, with the failure the
registry read reported, then each owner that fell to the floor guide, each unread owner, the record
when it fell to the floor inventory, each `error` collision with its owners, each conflict
with its owner and environments, and each advisory, then prints the recorded and closed counts. The `--json` option
emits one value with `owners`, `collisions`, `conflicts`, `advisories`, and `provenance`. Each owner carries `owner`, `source` (`candidate`, `live`, `floor`, or `unread`), and
`names` unless it is unread. Each collision carries `name`, `owners`, and `status`, sorted by
name, including closed entries with their recorded owners. Each conflict carries `name`, `owner`,
and `environments`, sorted by name within each candidate. Each advisory carries the candidate's
`name` and `owner`, the other owner's name as `peer`, and `similarity`, sorted within each candidate
by added name, peer owner, and peer name, with a spelling class before `signature`. `provenance.membership` names the
package list's baseline, `provenance.guides` is `live` only when no owner fell to the floor, and
`provenance.record` names the record's baseline; a `--from` run reports none of them. The command changes no files.

The core `SurfaceClaim` interface carries `owner` and `names`. `SurfaceCollision` carries `name`
and `owners`; `SurfaceFinding` adds `status`. `SurfaceConflict` carries `name`, `owner`, and
`environments`. `SurfaceContract` adds `signatures`, the `Signature` cell of each name a guide row
documents, to a claim, and `SurfaceCandidate` adds `conflicts` to a contract. `SurfaceAdvisory`
carries `name`, `owner`, `peer`, and a `SurfaceSimilarity` as `similarity`. `collectSurfaceCollisions`
deduplicates owners, `compareSurfaceCollisions` applies the record, and `collectSurfaceConflicts`
finds the names one owner exports from more than one environment. `collectSurfaceAdvisories`
compares a candidate's added names with other owners' contracts through `inferSurfaceSimilarity`
and `matchesSurfaceStructure`, and `matchesGuideRefusal` recognizes the refusal a reader raises for
a guide its parser refuses. `readSurfaceClaims` reads
immediate package guides, excluding the README index. `readSurfaceCandidate` adds live barrel names
and the candidate's conflicts. `readSurfaceFile` reads
one owner's guide file under a root, and `readSurfaceGuide` parses guide text from any source into
a contract.
`readSurfaceRecord` reads a data root's record, and `resolveHostRoot` resolves the bundled root.
`readSurfaceModule` loads `@orkestrel/guide` lazily and narrows it with `isSurfaceModule`, which
requires `createGuide`, `createSource`, `extractSourceLines`, and `isGuideError` as functions, and
refuses with `TARGET` a module that lacks one or holds another value there; every reader takes an optional `SurfaceLoader` that resolves the module, and requires the package in
scaffold's resolution path when none is supplied. `resolveSurfaceLoader` returns the loader of the
one candidate checkout whose manifest names `@orkestrel/guide`, or scaffold's own resolution when no
candidate does. Importing the server entry alone does not load it.

The executable's `SurfaceCommand` interface carries `verb: 'surface'`, positional `checkouts`,
and the optional `offline`, `from`, `target`, and `json` members. The parser refuses other verbs'
options.

### Reading a target

`audit`, `repair`, `catalog`, and `overwrite` derive the blueprint from the target itself. The name
and the declared `@orkestrel/*` packages come from `package.json`. The environment axes come from
the directories the target actually ships, because a directory is the fact and a declaration beside
it could disagree. The styles surface, its themes target, the showcase, and every extension are
read from the markers Surfaces and extensions lists. The remaining facts come from exact-case
files: each direct `src/bin` module adds its name to `bin`, each root `tests/setup*.test.ts` match selects `setup`,
`tests/guides.test.ts` selects `guides`, `tests/integration.test.ts` selects `integration`,
`tests/conformance.test.ts` selects `conformance`, `tests/tree.test.ts` selects `tree`,
each `tests/services/<service>` directory adds its name to `services` when an exact-case
`*.test.ts` file sits beneath it at any depth, outside any `node_modules` or `.git` directory,
any exact-case `*.test.ts` file beneath `tests/studies`, nested or direct, outside any
`node_modules` or `.git` directory, which Vitest's default exclude never collects, selects
`studies`, `tests/setupGlobal.ts` selects `global`, `tests/setupIsolation.ts` selects `isolation`,
`configs/app/vite.journey.config.ts` selects `journey`, and `configs/agents/tsconfig.skills.json` selects `skills`. A containing directory does not select
any of those facts by itself: `tests/studies/types.ts`, a case-folded `tests/Studies` directory, and
the harness module `tests/setupStudy.ts` select no `studies`, and a `tests/services/<service>`
directory with no test file, a test directly under `tests/services`, `tests/setupServices.ts`, and
a `tests/setup<Service>.ts` module add no name to `services`. `tests/distribution.test.ts` selects nothing: the published `src`
axis and the sheet faces the target ships already decide the `distribution` project, and the file is
planned from that.

A target whose `package.json` file names the `@orkestrel/scaffold` package is this package's own
checkout, the source the vendored host is staged from. The `repair` and `overwrite` verbs refuse it
with the `TARGET` code before either writes, and the `audit` verb reads it like any other target.

`vendors` is not reconstructed. Its artifact, `scripts/service.sh`, is a birth-owned inventory
skeleton rather than a working installer, so edited script text is not a trustworthy declaration of
a vendor list. A target-reading verb derives no vendor list from a present script. Only an
explicitly supplied plan with `vendors` owns that birth artifact.

That is why each live service's project follows `services` rather than `vendors`. A reading verb
has to plan the project before it can say anything about a target that runs one, and a vendor list
it cannot recover would leave every such workspace unplannable. The test files beneath
`tests/services/<service>` are recoverable and are the population the project's include collects,
so they carry the fact and the vendor list keeps its own separate job.

The root Vite configuration defines and registers the fixed `guides` project only when the derived
blueprint carries `guides`. Reading verbs set that fact only when `tests/guides.test.ts` is a
physical file with that exact path case. A directory or a case-folded spelling does not select it. A
fresh workspace therefore carries no guides project or script. When a developer adds the proof,
`audit` reports the exact `test:guides` script until `repair` or `overwrite` appends it through the
writable script region. That region accepts the prior generated Vitest-only value and preserves a
customized command. The rest of the manifest remains birth-owned.

The `skills` fact follows the same rule. The exact-case `configs/agents/tsconfig.skills.json`
wrapper selects it; the root configuration then defines and registers the `skills` project over
`tests/agents/**/*.test.ts`, and the manifest gains `test:skills`, a `--project skills` flag in
the `test` Vitest invocation, and `check:skills` in the `check` chain. The scaffold checkout carries that wrapper because it ships the
skill scripts under `.agents/skills/*/scripts/` with their mirrored proofs.

The plan-reading verbs compare the Vitest project set named by the target manifest with the
project set the planned root configuration registers. Every planned proof project must also be
reachable from the manifest's `test` chain. A target whose manifest does not set `private: true` may
also reach it from `prepublishOnly`. A private target cannot use that chain, because npm refuses the
package before a publish lifecycle script runs, so crediting it would report a dead gate as a live
one. Generated integration runs from `test`. One shell-token pass reads quoted and unquoted
`--project value` and `--project=value` forms and follows literal `npm run` calls. A shell expansion
or malformed quote that prevents a project or script name from being resolved statically produces a
question instead of licensing a write. The absent-project and absent-configuration checks read
only manifest script text that names `vitest`; the configuration check also requires a `test:*`
script name. An external wrapper whose text does not name `vitest` supplies no static Vitest fact
to infer for these checks.

The invocation reader also reads literal `-c <path>`, `--config <path>`, and `--config=<path>` values
in command order. A configuration value containing an unresolved shell expansion makes the whole reading
`undefined`. The executable keeps this contract in its own modules:

| Declaration           | Summary                                                                                            |
| --------------------- | -------------------------------------------------------------------------------------------------- |
| `ScriptInvocations`   | Lists the literal Vitest projects, configuration paths, and npm run scripts a shell command names. |
| `scriptToInvocations` | Reads the literal Vitest projects, configuration paths, and npm run scripts a shell command names. |

When a `test:*` script whose text names `vitest` names a configuration that the plan does not emit
and the target does not hold, the non-blocking `projects` question names the script and configuration
path. Its remedy asks you to add the configuration, or remove the script that names it and its
invocation from the `test` chain. In a `private: true` workspace, when the plan emits `test:journey` and no chain from `test` reaches
`npm run test:journey` through literal `npm run` calls, that question asks you to insert the invocation
after `npm run test:app`. A publishing workspace requires neither application nor journey suites
in its gate chains. When a chain from `test` or `prepublishOnly` reaches their script names, names
their Vitest projects, or runs their planned application or journey wrappers through literal
`vitest run --config` calls, the question asks you to remove those invocations and run the suites on demand.
For reached projects and wrappers, the question includes the caller and its command.
These advisories belong to `configs`. `repair` and `overwrite` replace a byte-exact former generated
`test` chain with the planned chain. An authored chain, including one with an extra step,
stays report-only; the commands preserve that chain and any unplanned script.
A configuration emitted by the plan or present in the target does not raise
the absent configuration advisory.

`audit` still completes the comparison and reports one non-blocking `projects` question when its
selection includes `configs`. It reports the earliest of the facts it finds; settling that fact and
re-running surfaces the next. A scoped audit that excludes `configs` omits that question. For a
literal absent project, its advisory tells the developer to register the project or remove the
script. For a planned project absent from the gate chains, the advisory reads the manifest after a
writable script projection. The `scripts` question owns an absent direct `test:<project>` line. The
`projects` question names the direct script and the gate chain that must invoke it when the projected
region still leaves the project ungated. Its remedy reads the manifest on disk rather than the
projection, so it states what the developer's own file holds: a script the manifest declares leaves
the gate as the only repair, and a script only the projection supplies is named as missing beside
the gate. When `configs` is selected, `repair` and `overwrite` refuse
an unregistered or ungated project before writing, and a project the planned `test` chain they
write reaches is not ungated. Their refusal names the `configs` group, the
manifest and planned `vite.config.ts` conflict, and the option to exclude `configs` from `--groups`.
A selection that excludes `configs` proceeds. An advisory alone does not make an aligned target
drift.

The probe workbench separates ordinary probes from benchmarks by filename. `test:probe` collects
`tmp/probes/**/*.test.ts`. `test:bench` runs with the explicit `--mode benchmark` option. Its Node
`probe` project collects `tmp/probes/**/*.bench.ts` and `tests/**/*.bench.ts` other than the browser
benches: the `*.bench.ts` files beneath the test directory of each planned face that runs in
Playwright Chromium, which `projectsToBenches` lists. Those faces are `src:browser`, `app:browser`,
`src:vue`, `app:vue`, each sheet face, and the themes target. In a workspace with one, its
`bench:browser` project runs those browser benches in Playwright Chromium.
Neither script belongs to a gate. In a benchmark file,
register a regular `it` or `test` callback that receives the context's `bench` fixture. Await
`bench(name, options, fn).run()` or `bench.compare(...)`; options precede the benchmark function.
The filename keeps the benchmark out of ordinary test runs, so no mode guard is required. The
script supplies the `import.meta.env.MODE` marker explicitly rather than relying on the command's
default mode. See the [Vitest benchmark guide](https://vitest.dev/guide/benchmarking).

A gate chain also reaches a sheet or framework face through `vitest run --config <wrapper>` when
the wrapper path belongs to that face in the planned configuration; a build invocation does not.

Scaffold writes one part of the manifest rather than advising on it: the writable script region.
`repair` and `overwrite` write every direct `test:<project>` script the blueprint computes,
`test:probe`, and `test:bench`. A publishing workspace also receives `test:distribution`, `prepack`,
and `prepublishOnly`. Each sheet face adds its `check:src:<face>` and `build:src:<face>` scripts.
Each library environment adds its `check:src:<environment>` and `build:src:<environment>` scripts.
The `src/bin` modules add `check:src:bin` and `build:src:bin`.
Each occupied framework face adds `check:<axis>:vue` and `build:<axis>:vue`; the application face also adds `dev:vue`.
Selected showcase pages add `showcase`, `showcase:<framework>`, `build:showcase`, and `build:showcase:<framework>`; application journeys add `test:journey:<framework>`.
A workspace that plans the application server barrel adds `build:app:barrel`, which has no
predecessor form. A workspace with the server application adds `serve:build`, which runs `build`
before `serve` and accepts `npm run build:app:server && npm run serve` as its generated predecessor.
Its `test:src:<face>` script accepts, as its generated predecessor, the command that ran the project
without building the face first, and `build:src:styles` accepts the styles-only build as the
predecessor of the chain that builds themes after it.
The planned `test` chain runs the source, application, policy, configuration, setup, skills,
conformance, tree, and integration projects through one `vitest run` with a `--project` flag for
each, so the runner starts once. The sheet-face builds, journey suites, guides proof, and
live-service proofs follow as `npm run` steps, in the order `blueprintToGate` lists them, and each
`test:<project>` script still runs its own project. A `test` chain joins the region when it
matches byte for byte the former chain, which calls each script `blueprintToGate` lists through
`npm run` and joins the calls with `&&`. A publishing `test` chain also joins when it matches that
former chain with the generated `test:app`, `test:journey`, and framework journey invocations
inserted after `test:src`. That longer publishing chain joins by byte match only, so another order or
spacing of it stays with the package. `repair` and `overwrite` write the planned chain in place of
either. When the `test`, `test:src`, `check:src`, `build:src`, or `build:app` chain is a generated
predecessor, which runs fewer steps or names fewer `--project` values than the planned chain (for
`test`, than the planned or the former chain) and runs only planned steps and projects in the
planned order, that chain joins the region and `repair` and `overwrite` write the planned chain in
its place. A `test` chain that opens with the first script `blueprintToGate` lists, or with
`test:setup` directly before that script, and runs each script it names once, joins whatever order
and `&&` spacing its former steps take. A former `test` chain joins only when every script it calls
that the planned chain no longer runs through `npm run` holds its generated command after the same
write, or is not declared. A chain that calls such a script with another command stays with the
package, because the planned chain would stop running that command. That write lands only when
every step the expected chain adds runs a Vitest command or a script the manifest declares or the
region writes. An absent aggregate is never written, and `test:src` and `test:app` sit outside the
region. A former `test` chain that adds a `test:src` or `test:app` step the manifest lacks stays
with the package, and the `projects` question keeps its remedy.
`audit` reports this `test` chain write only through the `projects` question, so a planned step that
registers no Vitest project, such as `npm run test:guides`, lands on the next `repair` without an
earlier advisory. `audit` reports no `build:app` chain write, so `repair` rewrites a predecessor
`build:app` with no earlier advisory after `build:app:barrel` is declared, and before then only the
`scripts` question's report of a missing `build:app:barrel` script precedes that write. A
package-owned `build:app` chain that omits the barrel step stays with the package, and the `scripts`
question reports that no chain from `build` reaches `build:app:barrel`. A package-owned `check:src`
or `build:src` chain that omits an entry's step stays with the package, and the `scripts` question
reports each of `check:src:bin` and `build:src:bin`
that no chain from `check` or `build` reaches. A package-owned `test:src` that omits an entry's
project raises the `projects` question, which names `test:src` and the missing `--project` value.
A chain the region lists running any other step or order, such as a `test` chain that runs
`test:policy` before `test:src`, stays maintainer-owned, as do the `check`, `build`, `dev`, `serve`,
`format`, `lint`, `clean`, and `copy` gate chains. A declared value is overwritten only when it
is already the value being written or is a recognized generated predecessor. The overwrite happens in
place, so every byte outside the replaced ranges survives. A target's descriptions, keywords, extra
scripts, and manifest key order survive byte-for-byte. A script the manifest does not declare is
appended after the last declared script of its own key family, copying that section's indentation:
`test:setup` follows the last declared `test:` key rather than the lifecycle scripts that close the
section. A name carrying no colon has no family, and a family the section declares no member of has
nothing to follow, so each of those is appended after the last declared script instead. `catalog`
writes no script region; it names the ranges alone.

The base browser application's journey axis adds `journey` and `capture`, and each app-side browser face adds `journey:<name>` and `capture:<name>`. Their generated commands,
`capture journey` and `capture frames`, have no predecessor forms in the accepted set. Missing
commands append, each face's `journey:<name>` and `capture:<name>` among them; generated values remain writable; `replaceManifestScripts` preserves customized
values while repairing siblings independently, so a selected or wrapped `journey` command survives
repair. Neither scoped command replaces `test:journey` in a private workspace's gate chain.
Publishing workspaces keep application and journey suites outside release gates and chains.

The range region and the script region are not groups. `package.json` is birth-owned, so the
`manifest` group creates it when a workspace is first materialized and never rewrites it afterwards,
and `--groups` narrows the plan rather than the regions. `repair` and `overwrite` therefore
reconcile the declared ranges and write the script region on every run, whatever the selection
names. A run scoped to `manifest` for a script write takes the reconciled `@orkestrel/*`
ranges with it, and a run that excludes `manifest` still takes the ranges and the scripts.

`overwrite` also inserts each planned `bin` command, `files` path, and `exports` subpath the
manifest lacks, whatever `--groups` selects, and `repair` inserts none. The entries land in the
offline half beside the dependency declarations, so a catalog step that cannot complete keeps them.
An inserted entry lands before the first declared entry the plan orders after it and copies the
section's indentation; an absent section is created before the first declared key the born
manifest orders after it. A declared entry keeps its value whatever the plan holds, and each
section reads a planned entry as declared by its own rule:

- A planned command is declared when `bin` names it, or when any declared command runs the planned
  file, so a package that publishes its executable under another name, such as `browse`, keeps
  that name. A string `bin` declares the planned command when it names the planned file. Both
  forms read a path as npm does: a backslash is a separator and a run of separators is one, so
  `dist\bin\main.js` and `dist//bin/main.js` name `dist/bin/main.js`.
- A planned `files` path is declared when a declared path equals it or names a directory above it,
  compared by path segments, so `dist` packs `dist/app` and `dist-old` does not. A declared path
  ending in `/**` or `/*` names the directory before it, so `dist/**` packs `dist/app`. No other
  glob is read: `dist/*.js` declares no planned path it does not equal. A negated path is declared
  only by an equal entry.
- A planned subpath is declared when the `exports` map names it. A string `exports`, a fallback
  array, or an object whose keys are conditions such as `import` and `require` publishes the root
  export alone, so it declares `.` and takes no other subpath: Node refuses an object that mixes
  conditions with subpaths.

A `bin` value that is not an object, an `exports` value that is not a map of subpaths, or a
`files` value that is not an array of strings takes no entry. `audit` reports every missing entry
in its non-blocking `entries` question, which names each entry with its JSON value and each section
whose shape refuses it, with the shape that admits the entry. The human report of `overwrite`
prints one `Inserted <entry> in package.json.` line per entry it wrote. When a workspace plans an
executable and declares `"sideEffects": false`, `audit` adds a non-blocking `sideEffects` note
that a bundler may drop the imports the executable runs only for their side effects, and names
the value a born manifest carries. No verb changes the declared value.

Before resolving overwrite's version ranges, the declaration step lifts each planned foreign tool
whose `devDependencies` major is earlier than the canon's to the blueprint's planned range,
including selected framework holds. An equal or later declared major stays, as does a disjunction
with an arm at the planned major, and a `dependencies` declaration never lifts. The version lookup then searches within the selected major. Offline
overwrite writes the planned floor; an online lookup can raise its minor or patch. Peers remain
unchanged.

A value matching neither is a script the workspace author wrote. The region writer retains that
value byte-for-byte and reports its name, declared value, and planned value. Each other planned
script is decided independently: an absent script appends, the planned value stands, and an accepted
predecessor upgrades in place. Extra scripts remain byte-identical. A planned key holding a
non-string value or a `scripts` field that is not an object still refuses the whole region with no
script byte moving. `audit` reports absent and differing scripts separately in its non-blocking
`scripts` question, and the terminal audit in `repair` and `overwrite` keeps every retained
difference visible. Other selected writes still proceed. The `projects` question reports only a
direct script the projected region declares and the maintainer-owned gate chain does not invoke, and
it names that script as declared or as missing according to the manifest on disk.

The same plan-reading verbs compare the tooling set the derived blueprint plans against
`dependencies` and `devDependencies` together. A missing planned package produces one non-blocking
`dependencies` question naming every missing package and the exact manifest lines to add, in stable
order. The comparison measures membership: a workspace-owned extra is outside it, a planned tool may
live in either section, and how current a declared range is belongs to the registry evidence
Dependency floors describes rather than to this question. A present section that is not an object
produces a question instead of a crash. This question belongs to `configs` and `tests`. `audit`
reports it only when its selection includes either group, without changing its exit semantics.
`repair` refuses before writing a selected `configs` or `tests` group, and a selection that
excludes those groups proceeds: `package.json` is birth-owned, and `repair` rewrites only its range
and script regions. `overwrite` declares each missing package instead, in the `devDependencies` map
the plan assigns it, at its planned range, before the first declared key that sorts after it. A
manifest with no `devDependencies` map gets one: `overwrite` creates it as one top-level key after
`dependencies`, or last in the manifest object when `dependencies` is absent too, in the indentation
of the manifest's first key. The declaration lands with the repair, before the catalog step, so a
partial run keeps it. The JSON result names each declaration in `additions`, and the human report
prints one `Declared "<name>": "<range>" in devDependencies. Run npm install to install it.` line
per declaration, because the lockfile does not carry the package until the next install. A
`devDependencies` value that is not an object, or an entry in that map whose value is not a version
string, leaves `overwrite` no map to declare in. `overwrite` refuses that manifest before any write,
whatever `--groups` selects, and names the section or each malformed entry. A malformed section
refuses `repair` as well.

`audit` reports a further non-blocking question, on the `setup` field.

The `setup` question fires when the target carries a filled, exporting root `tests/setup*.ts` module that is
neither a proof itself nor one of the vendored modules every target receives, while no proof of the
same stem covers it. A module counts as filled when its text differs from the seed this blueprint
plans at that same path.
The export check matches a line beginning with `export `, as the policy sweep does; a hook-only
or augmentation-only module with no such line raises no question.

The comparison reads the module and the seed trimmed, so surrounding whitespace decides nothing: a
trailing newline is not authorship, and a module holding whitespace alone reads as empty rather than
as filled. It is seed-relative rather than a test for emptiness, because the seeds differ by path:
`tests/setup.ts` is seeded with the empty string, `tests/setupGlobal.ts` with a `setup` function
body, and a journey workspace's `tests/setupBrowser.ts` with a type augmentation and no sibling
proof. A test for emptiness therefore raises the question against a freshly materialized journey
workspace. Holding each module to the seed the same blueprint plans at its own path reports what a
maintainer wrote rather than what scaffold seeded.

That reading carries a release-skew limit. A seeded setup module is birth-owned, so `repair` reports
it aligned and never rewrites it. A target keeps the seed of the release that materialized it. When
a release moves a planned seed, scaffold raises the question on an exporting module retained from that release,
against a module scaffold wrote and no maintainer touched. `audit` compares each setup module only
with the seed the installed release plans, and it retains no earlier seed bytes. The limit reaches an
exporting module seeded with more than the empty string that no proof covers. Scaffold seeds
`tests/setupGlobal.test.ts` beside `tests/setupGlobal.ts` and `tests/setupStyles.test.ts` beside
`tests/setupStyles.ts`, so an exporting seeded module whose proof was deleted meets it.
A maintainer meeting that question closes it by writing the
proof it asks for, or by taking the seed the installed release plans.

Coverage is read per module: `tests/<name>.ts` is covered by `tests/<name>.test.ts` and by nothing
else, which is the pairing the vendored policy proof resolves. Writing one proof retires that module
and leaves every other uncovered module named, and the message pairs each module it names with the
proof that module wants. The question belongs to the `tests` group, so a scoped audit that excludes
`tests` omits it. Scaffold does not write the proof it asks for, and the question never refuses a
write: a writing verb reports it in the terminal audit it prints, because refusing `repair` over a
gap no write can close would block every write. Run across a fleet, the question is the list of
packages carrying a filled, exporting setup module that no proof covers.

`audit` reports a non-blocking question on the `tests` field for each planned sheet test the target
holds that imports by a root-relative specifier. A sheet test is birth-owned, so a target born
before the template imported the built sheet by a relative path keeps the
`'/dist/src/<name>/index.css?raw'` import, and the content-owned `.oxlintrc.json` refuses it under
`--deny-warnings` through `import/no-absolute-path`. The message names the file and each
root-relative specifier beside the relative one to write: one `../` per directory between the file
and the workspace root, so `tests/src/styles/index.test.ts` writes
`'../../../dist/src/styles/index.css?raw'`. Scaffold never rewrites the file. The question belongs to
the `tests` group, and `repair` and `overwrite` report it in their terminal audit without
refusing a write.

`audit` reads the instruction canon as findings rather than as a question. Each `CANON_PATHS` member
the target holds enters the comparison, by file where the member is a directory, and a path the plan
does not claim there reports `foreign`. Ownership and drift states that population, and Vendored data
root states what `overwrite` does with it.

### Exit codes

`0` means the target matched its plan and every step completed. `1` means the target drifted or a
step failed. `2` means the command line was not a command. A foreign file counts as drift: the
target holds something the plan does not own, whether or not the verb that found it was allowed to
remove it. A superseded instruction copy is such a file, so a target generated before the canon
split exits `1` until the copy goes.

### Git

`overwrite` is the only verb that reads git, and it needs a repository. It asks git for the tracked
set and the dirty set, deletes only tracked paths, and refuses a tree carrying uncommitted changes
unless `--dirty` waives that refusal. A target that is not a git repository is refused under
`TARGET`, because deletion there would have no recovery mechanism. The other verbs never ask. A
git-ignored file sits outside each reading: it never makes the tree dirty and it is never deleted.
Limits states what that costs a target that keeps one at a canon path. The sweep prunes the
directories its deletions emptied, so a swept target does not keep the shape of the set it no longer
holds, and git records no directory to report that shape with.

Each git query streams raw NUL-delimited output and retains only complete non-empty records. The
reader applies `MAX_INVENTORY_PATHS` while it collects them and bounds an unfinished record by
`MAX_PATH_LENGTH` plus git's porcelain prefix. The worktree guard validates every complete path
after that prefix is removed. A spawn fault, failed exit, signal, stream or listener fault, drain
cutoff, or incomplete final record refuses the target under `TARGET`; no partial inventory reaches
deletion.

### Machine-readable output

`--json` replaces the report with one JSON value on standard output. Warnings and refusals go to
standard error, so a piped value is never polluted.

| Verb        | Value                                                                                                                                                         |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `new`       | `MaterializeResult` — `target`, `written`, `skipped`, `removed` — plus `provenance`                                                                           |
| `audit`     | `Audit` — `findings` and `questions` — plus `releases` and `provenance`, which carries `guides` when mirrors were compared; findings carry `ownership`        |
| `surface`   | `owners` with each owner's `source`, `collisions` with each entry's `status` (`error`, `recorded`, or `closed`), and `provenance` with `guides` and `record`  |
| `repair`    | `MaterializeResult` plus `audit`, the terminal audit taken after the write, `releases`, and `provenance`                                                      |
| `catalog`   | `MaterializeResult` plus `mirrors`, `provenance`, optional `membership` with `entries`, `dropped`, and `releases`, and an explanatory `note` on a partial run |
| `overwrite` | The `catalog` value plus `audit`, top-level `releases` from its version read, `additions`, and `lifts`; `note` explains a partial run                         |

The `membership` entity is present only when the catalog read completes. Its `entries` holds the
package table, `dropped` names packages the preceding table carried that the registry no longer
lists, and `releases` measures declared fleet ranges against the catalog read. The `overwrite`
result also retains top-level `releases` from its separate version read, including foreign tools,
and `additions`, the `DependencyPinSet` of planned dependencies it declared, empty when the
manifest lacked none. Its `lifts` list names each tool whose major the run lifted, with the
declared range in `from` and the written range in `to`, and is empty when no lift landed. The human
report prints `Lifted "<name>" from "<from>" to "<to>". Run npm install to install it.` for each
lift. The version evidence in `releases` uses the range selected for the lookup, after any lift.
An absent `membership` identifies an incomplete catalog read; `note` explains the cause.

The following JSON excerpt shows the membership evidence in a completed catalog result:

```text
{
	"membership": {
		"entries": [
			{
				"name": "@orkestrel/emitter",
				"lookup": "found",
				"version": "0.0.6",
				"dependencies": [],
				"peers": []
			}
		],
		"dropped": [],
		"releases": [
			{
				"name": "@orkestrel/emitter",
				"range": "^0.0.5",
				"lookup": "found",
				"latest": "0.0.6"
			}
		]
	}
}
```

Every failure reports the same envelope instead: `{ "error": { "code": …, "message": … } }`. The
code is a `ScaffoldErrorCode`, or `USAGE` for a command line that never became a command, or
`FAILED` for a raised value that published no code of its own. A command line that never became a
command is refused in prose even when the line carries `--json`, because the flag is read from the
command and no command was read.

## Blueprint

A `Blueprint` is the closed, JSON-serializable specification of one workspace. `createBlueprint`
fills every field a caller does not state:

```ts
import { createBlueprint } from '@orkestrel/scaffold'

const blueprint = createBlueprint('router', {
	src: ['core', 'server'],
	dependencies: [{ name: '@orkestrel/emitter', range: '^0.0.5' }],
	bin: ['main'],
})

blueprint.version // '0.0.1'
blueprint.engines // '>=22.18.0'
```

`src` selects published library environments and `app` selects private application environments.
The axes are independent, so a library-only, an application-only, and a mixed workspace are all
first class. `dependencies` are runtime `@orkestrel/*` packages. A peer in the `@orkestrel` scope is
a fleet pin; every other peer is a floor. `extras` are development dependencies and may carry any
valid npm name. A peer reaches the generated workspace through separate representations:
`Blueprint.peers` validates the scope rule and compiles the manifest declarations, while the
`peers` binding in the generated `vite.config.ts` derives from the target's live
`peerDependencies`. Each published build face — core, browser, server, and `bin` — externalizes
every name in that binding, so a peer the workspace declares by hand, such as `vitest`, is left as
an import in the emitted bundle rather than inlined into it.

A range is admitted by the shape and refused by the gate, and a `file:` specifier is where a
consumer meets that split. `isDependency` reads `range` as a non-empty string bounded at
`MAX_RANGE_LENGTH` and nothing more, because which ranges a blueprint may declare is a gate law
that reports its accepted candidates rather than a bare `false`. So a blueprint naming
`file:vendor/orkestrel-form-0.0.1.tgz` is a valid `Dependency` and reaches the gate.
`dependenciesToQuestions` then tests every declared range against the pattern its own field
accepts — `ORKESTREL_RANGE_PATTERN` for a runtime dependency and a fleet peer,
`FLOOR_RANGE_PATTERN` for a foreign peer, `EXTRA_RANGE_PATTERN` for a development extra — and none
of them admits a `file:` specifier. The question is blocking, so `audit` reports it and compares no
path:

```text
dependencies: @orkestrel/form declares the range file:vendor/orkestrel-form-0.0.1.tgz, which dependencies does not accept.
Audit did not compare the target because the blueprint was refused.
```

A workspace pinned to a committed tarball therefore has no drift detection until it re-pins to a
registry range. Read that audit as unavailable, not as clean.

One published environment owns the package root directly. Several published environments require
`core`, which owns that root while each other environment keeps its subpath. A multi-environment
`src` selection without `core` therefore emits entry fields naming a `core` build the workspace
never runs. The gate reports that as a non-blocking `src` question rather than refusing the compile,
because the shape is chosen once and read afterwards: `new` refuses the advisory, while `audit` and
`repair` need the plan to describe and restore a target that already has that shape. A library
caller creating a workspace holds the same refusal, and the Compile section states it.

`bin`, `setup`, `guides`, `integration`, `conformance`, `tree`, `services`, `vendors`,
`studies`, `global`, `styles`, `themes`, `showcase`, `journey`, `base`, and `skills` are structural facts, and `extensions` lists the
extension faces. Reading verbs set each fact and list each extension only when the workspace
physically ships the directory or exact-case file that defines it, never because of the workspace's
name and never because a sibling fact is set.

The `setup` member is a `readonly SetupRuntime[]`, empty by default. Target inference adds
`browser` for the exact-case `tests/setupBrowser.test.ts` and `tests/setupStyles.test.ts` proofs and
`node` for every other root `tests/setup*.test.ts` match, including `tests/setup.test.ts` and
`tests/setupServer.test.ts`. A nested or wrong-case match adds no runtime.

The `node` runtime registers the Node `setup` project, which loads `tests/setup.ts` and excludes
both browser proofs. The `browser` runtime registers `setup:browser`, which collects only the two
browser proofs and loads `tests/setup.ts` and `tests/setupBrowser.ts` through Playwright Chromium.
A sheet face alone registers no setup project. A target's browser setup proof selects that project
through the `browser` runtime. The generated manifest emits the selected `test:setup` and
`test:setup:browser` scripts and invokes them from `test`. Scaffold generates no setup proof for an
empty setup seed.

A `global` workspace gives `setup:browser` the `tests/setupGlobal.ts` module as its Vitest global
setup, as it gives `src:browser` and `integration`. A browser proof cannot start a Node fixture from
inside the browser, so it reads what that module provides through the Vitest `inject` function.
The Node `setup` project takes no global setup.

An `isolation` workspace serves its `src:browser` and `app:browser` test pages with the `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` response headers, and appends the `tests/setupIsolation.ts` guard to their `setupFiles`. A package opts in by adding `tests/setupIsolation.ts` holding the guard that the `ARTIFACT_TEMPLATES.tests.isolation` template carries; no verb writes it, `new` never sets the fact, and `repair` and `overwrite` set it only when the exact-case file exists. Scaffold then keeps the file as birth-owned and plans the headers. The guard reads as follows.

```ts
if (!globalThis.crossOriginIsolated) {
	throw new Error(
		'The tester page is not cross-origin isolated: src:browser and app:browser must serve Cross-Origin-Opener-Policy: same-origin and Cross-Origin-Embedder-Policy: require-corp.',
	)
}
```

The fact serves a package whose browser tests need `SharedArrayBuffer` or another cross-origin-isolated capability, because the guard throws in a test page that is not isolated. `app:vue`, each `journey:<variant>` project, and the showcase keep both headers through the spread of `appBrowser`. An application that opts in serves its development and showcase pages isolated as well, because `dev` runs `configs/app/vite.browser.config.ts`, which is `defineConfig(appBrowser())`. Under the fact, a cross-origin load in any of those pages fails without a `Cross-Origin-Resource-Policy` or CORS response header, so select it only where the package's browser pages load no such resource unprepared. The `isolation` fact with neither `src:browser` nor `app:browser` raises a non-blocking question and renders no headers.

The browser setup project applies the Vue single-file-component transform only when the workspace
carries the `vue` browser extension on an axis whose selection includes `browser`, and then adds
`vue` to its `optimizeDeps.include`, so your `tests/setupBrowser.ts` module and its paired proof
can import and render the extension's components. A browser application without that
extension keeps the non-Vue pipeline, and a `src/browser` selection adds no Vue plugin or
dependency.

Every browser project also pre-bundles each declared `@orkestrel` package's `/browser` entry when
that package publishes one. Node projects keep no `optimizeDeps` setting.

A structural fact is read when a verb runs, not when the file appears. Writing
`tests/integration.test.ts` into a workspace sets the fact, but the root configuration on disk was
generated before that file existed and still registers no `integration` project, so `test:config`
fails with `integration has no project factory or configuration` until a plan-writing verb
regenerates it.

`repair` closes the direct-script half through the writable manifest region. Over a generated
predecessor `test` chain it writes the planned chain too, so it registers the project in one run. It
still refuses to register a project that a maintainer-owned gate chain does not reach.

When you add a structural proof to a workspace whose `test` chain the package owns, write the file
and add `--project <project>` to the gate's single `vitest run` step. Then run `repair`; it appends the
direct script, regenerates the root configuration, and registers the project. Over a generated
predecessor `test` chain, write the file and run `repair`. `audit` reports whichever piece is still
outstanding at each step.

`distribution` is not a field at all. A published `src` environment or a sheet face is its whole
condition, read from the `src` axis and the styles surface the blueprint already carries. The proof
packs and installs the published
artifact, so a workspace publishing none has nothing for it to read and gets no project, no
`test:distribution` script, and no gate entry. A workspace publishing any gets the project, the
script, the `prepublishOnly` entry, and `tests/distribution.test.ts` itself with its
`tests/setupDistribution.ts` harness. Limits states why this is the one proof scaffold generates
from the workspace's own shape.

`services` names each live service the workspace drives, one lowercase word per
`tests/services/<service>` directory, and it alone registers each service's `service:<service>`
Vitest project over that directory, its `test:service:<service>` script, and the
`tests/setupServices.ts` readiness module every service project names. No `test:service` script
runs the services together. The caller prepares each external service before it invokes the
service's project, and the shared setup module verifies readiness. A service's own
`tests/setup<Service>.ts`, such as `tests/setupOllama.ts` for `ollama`, joins its project's setup
files where the file exists and registers nothing by itself. A publishing workspace invokes each
`test:service:<service>` in turn from `prepublishOnly`; a `private: true` workspace invokes each in
turn from `test`, which is the only gate it has. Each project's longer timeouts and disabled file
parallelism are the same in each workspace form. The gate refuses a service name that is not one
lowercase word, a name declared twice, and a name in `SERVICE_RESERVED_NAMES`. `vendors` names each external service the
workspace drives and emits `scripts/service.sh`, an inventory skeleton that starts nothing. The
vendor inventory and live-service setup are independent: a workspace may declare vendors before it
writes a suite, and a suite may drive a service the skeleton does not start.

`studies` says the workspace holds at least one exact-case `*.test.ts` file beneath `tests/studies`,
nested or direct, outside any `node_modules` or `.git` directory, which Vitest's default exclude
never collects, and it alone registers the `studies` Vitest project over that directory and its
`test:studies` script. The project holds only proofs the `@orkestrel/study` engine drives. An
end-to-end proof that no study engine drives is an integration test instead. It goes in
`tests/integration.test.ts` when it crosses environments.
The project loads `tests/setup.ts` alone. The tests import
`tests/setupStudy.ts`, a harness module the package owns, so scaffold plans no such file and no
project loads it as a setup file. In publishing and `private: true` workspaces, run the project on
demand with `npm run test:studies` alone; no gate or chain runs it.
Its longer timeouts and disabled file parallelism match each live-service project, because it shares
their sequence group, and Vitest refuses one group whose projects run different worker
counts. The root `studies/` directory holds the adapters and declarations the study
tests run, and it selects nothing. A chain that carries a study step fails the configuration proof
until the workspace removes that step during scaffold adoption.

`tree` says the workspace holds the exact-case `tests/tree.test.ts` proof, and it alone registers
the `tree` Vitest project over that file and its `test:tree` script, which `test` invokes in a
publishing and a `private: true` workspace alike. The project runs in Node with the browser disabled
and loads `tests/setup.ts` and `tests/setupServer.ts`, so scaffold plans the birth-owned
`tests/setupServer.ts` seed for a `tree` workspace whatever environments it selects. The proof
states the laws this package holds about its own real tree, and it reads that tree without a build,
install, or service. Without the file, the workspace has no `tree` project and no `test:tree`
script, and its `test` chain carries no step for one.

`integration` projects a cross-environment composition proof for any workspace, independently of
whether it has a published `src`. Its generated seed imports every selected `src` and `app`
environment through its public barrel. It starts no process and does not pack or install the
workspace. The proof composes across environments, so when `src` and `app` together declare fewer
than two the gate reports a non-blocking `integration` question: the project, the script, and the
`test` entry are all still registered, and the advisory reports that the seed composes nothing
rather than withholding it.

`showcase` projects only when the browser `app` environment exists. Without that axis the flag adds
no artifact, configuration, script, or dependency, and the gate reports a non-blocking question on
that field so the caller who set it learns it emitted nothing.

The library's `journey` flag defaults to `false`; `new` sets it when its `app` selection includes
`browser`. Reading verbs infer it from the wrapper's presence. The `base` fact selects the exact-case
`app/browser/main.ts` entry. `new` sets `base` when the browser environment is selected, while a
target without that entry, including one with only `app/browser/Main.ts`, has `base: false`. A
face-only workspace retains the browser environment and its `appBrowser` project without planning
the base entry, scripts, application record member, or arrival journey. When the browser environment
has no base entry or app-side browser face, the plan raises one non-blocking question on `base`.

With a journey and a declared browser application, the content-owned root configuration defines
the `appJourney` factory. It selects the suite for the exact Vite mode and refuses a mode the generated `applications`
record omits. The base record member follows `base`, which follows the exact-case `app/browser/main.ts`
entry, and a face's member follows its extension, which the reader sets from the `app/<name>` directory. The ordinary `app:browser` project
excludes the base arrival suite only when `base` is true. Surfaces and extensions states the journey
of each further application mode.

Edit the variant list in `configs/app/vite.journey.config.ts`. This wrapper is birth-owned:
scaffold creates it when absent and preserves your edits during `repair`. It imports
`JourneyVariant` from `@orkestrel/test`, declares `readonly JourneyVariant[]`, and seeds `desktop`
at 1280 × 800 and `compact` at 390 × 844 without a theme. Rename and extend those variants for
your application; apply themes through the application's interface in your tests.

The wrapper is one `buildCaptureWrapper` call from `@orkestrel/capture/server`, whose `project`
option builds each variant's project through the root factory as `appJourney(variant, mode,
override)`. It declares the owner `pages:arrival`, the first variant `desktop`, the final case
by its full name `journey closes the run`, the evidence root `tmp/captures/states`, the integrity inputs, the shared and
test sources, and one scoped `states` portfolio; extend the owner list with every owner path your
journey cases carry. The wrapper registers `journey:<name>` for each variant. Each app-side
browser face also receives `journey:<name>` as `capture journey --mode <name>` and `capture:<name>`
as `capture frames --mode <name>`. Each project
collects the integration suite of the application the Vite mode selects, sets the variant
viewport, and receives the values the `CaptureProvided` type of `@orkestrel/capture` declares,
`variant`, `variants`, and `capture` among them, through the override the factory passes. The
factory reads the `CAPTURE` variable, and the root configuration reads none. The generated `test:journey` script runs
`vitest run --config configs/app/vite.journey.config.ts --no-cache`, and the generated
`test` chain runs it after the application projects only in a private workspace. In a publishing
workspace, application and journey suites run on demand outside release gates and chains.
With the journey axis off, the ordinary
browser project retains its integration suite.

With `base`, the same axis adds `journey: capture journey` and `capture: capture frames`, using the
executable from `node_modules/@orkestrel/capture`. Each app-side browser face adds
`journey:<name>` and `capture:<name>`, the same commands with `--mode <name>`. Run `npm run journey -- <selector>` for behavior with
capture off and `npm run capture -- <selector>` for frames with `CAPTURE=1`. A selector is `all`
or a colon-delimited owner path declared by the wrapper. Narrow with `--variant <name>` and
`--case <exact-full-name>`; frames also accept `--state <name>`. Replace the selector with
`--changed <ref>` and inspect `--plan` before executing the changed set. The package refuses
shared changes that cannot be narrowed and prints the explicit whole-suite command.
The wrapper factory answers discovery, reads the selection request, derives the owner tags, and
mounts the progress plugin of `@orkestrel/test`, and the seeded arrival journey writes each run
record in its final case, so `capture registry` and `npm run capture -- all` run on a workspace
as `new` creates it. Each further screen adds its owner to the wrapper and its states to the
journey that places them.

The generated browser resolver and gate cover Chromium alone. The emitted `configs/browsers.ts` doc
block states the condition that reopens engine selection, and is that condition's one home.

`createBlueprint` enforces shape only. Whether the name is a name, the version a version, and the
axis combination one this package can generate are the gate's laws, and the gate answers them with
questions. A blueprint the gate will refuse is still constructible, so one law lives in one place.

## Surfaces and extensions

A surface is a part of a workspace that an extension extends, and `Surface` names the two the
generator plans. The browser surface is the `browser` environment on the `src` and `app` axes,
together with the journey and the showcase of the browser application. The styles surface is the
base sheet face at `src/styles`, together with its optional themes target at `src/styles/themes`.
An extension adds one face to one surface, and `Blueprint.extensions` lists every extension a
workspace carries:

| Surface   | Extension    | Face                                                         |
| --------- | ------------ | ------------------------------------------------------------ |
| `browser` | `vue`        | `src/vue` on the `src` axis, and `app/vue` on the `app` axis |
| `styles`  | a sheet name | `src/<name>`, a named sheet face beside `src/styles`         |

`BrowserExtension.axes` lists the axes a browser extension physically occupies, so a target holding
`app/vue` and no `src/vue` carries `axes: ['app']`. `FRAMEWORKS` holds `vue` alone. A
`StylesExtension` name passes `isSheetName`: it matches `NAME_PATTERN` and is none of the
`RESERVED_SHEET_NAMES` values, which are `core`, `browser`, `server`, `bin`, `styles`,
`themes`, and `vue`.

`parseExtension` reads one `surface:name` entry, and `isSurface` decides whether its surface is
one the generator plans, so `styles:print` parses and `themes:print` does not. Browser text carries
empty axes, because the creating command supplies the browser axes it selected:

```ts
import { parseExtension } from '@orkestrel/scaffold'

parseExtension('browser:vue') // { surface: 'browser', name: 'vue', axes: [] }
parseExtension('styles:print') // { surface: 'styles', name: 'print' }
parseExtension('styles:themes') // undefined
parseExtension('browser:react') // undefined
```

### Select at creation

`new` selects each surface and each extension with its own option, as the following command shows:

```sh
npx @orkestrel/scaffold new paper --src core,browser --app core,browser --styles --themes --showcase --extend browser:vue,styles:print
```

Each option selects one part:

- `--styles` selects the styles surface, and `--themes` selects its themes target.
- `--showcase` selects the showcase of the browser application.
- `--app browser` selects the journey, and no option selects it alone.
- `--extend` takes one comma-separated list of `surface:name` entries. A `browser:vue` entry
  occupies every axis whose selection includes `browser`, so the preceding command plans both
  `src/vue` and `app/vue`.

`new` refuses each of the following command lines with exit code `2` before it writes a file:

| Command line                                       | Refused because                                      |
| -------------------------------------------------- | ---------------------------------------------------- |
| `--themes` without `--styles`                      | the themes target belongs to the styles surface      |
| `--showcase` without `--app browser`               | the showcase projects the browser application        |
| `--extend styles:print` without `--styles`         | a named sheet extends the styles surface             |
| `--extend browser:vue` with no `browser` selection | a browser extension occupies a selected browser axis |
| `--extend browser:react`                           | `vue` is the one supported framework                 |
| `--extend styles:themes`                           | `themes` is a reserved sheet name                    |
| `--extend browser:vue,browser:vue`                 | an entry repeats                                     |
| `--extend browser:vue --extend styles:print`       | `--extend` takes one list                            |
| `--surfaces browser`                               | `--surfaces` is not an option                        |

A library caller can declare an extension the workspace does not place. `blueprintToQuestions`
raises one `extensions` question for each such entry, with the following messages:

- A repeated `surface:name` entry blocks the compile: `styles:print is declared more than once on extensions.`
- A browser extension with empty `axes` raises the non-blocking `browser:vue occupies no axis.`
- A browser extension on an axis whose selection lacks `browser` raises the non-blocking `browser:vue occupies app, whose selection lacks browser.`
- A styles extension without the styles surface raises the non-blocking `styles:print extends a styles surface this workspace does not declare.`

A browser extension that occupies no axis whose selection includes `browser` adds no framework
dependency and no framework machinery.

### Read the markers

Every reading verb derives the structural facts and the extensions from the tree on each run, and
no selection is stored anywhere. Each fact and each extension has its own marker:

| Fact or extension  | Marker                                                                                      |
| ------------------ | ------------------------------------------------------------------------------------------- |
| `styles`           | The exact-case `STYLES_ENTRY_PATH` file, `src/styles/index.scss`                            |
| `themes`           | The exact-case `THEMES_BARREL_PATH` and `THEMES_ENTRY_PATH` files under `src/styles/themes` |
| `showcase`         | The exact-case `configs/app/vite.showcase.config.ts` wrapper, or a `showcase` directory     |
| `journey`          | The exact-case `configs/app/vite.journey.config.ts` wrapper                                 |
| `base`             | The exact-case `app/browser/main.ts` entry                                                  |
| `vue`              | A `src/vue` or `app/vue` directory, and `axes` lists each one present                       |
| A styles extension | A direct `src/<name>` directory holding the exact-case `index.scss` and `sheet.ts` files    |

A reserved directory name is skipped, so a `src/core` directory holding both sheet files reads as no
extension. The styles extensions follow the browser extensions, sorted by code unit. A directory
holding both sheet files under a name `isSheetName` refuses, and two such directories whose names
differ only by case, refuse the target with a `TARGET` error. A face missing one of its markers
reads as absent, and Limits states what that costs.

### What the styles surface emits

The styles surface and each styles extension are sheet faces, and every sheet face receives the
same seed. In the following table, `<face>` is `styles` or the extension's name:

| Path                                                                                | Ownership  |
| ----------------------------------------------------------------------------------- | ---------- |
| `src/<face>/index.scss`, `_tokens.scss`, `_mixins.scss`, `sheet.ts`, and `index.ts` | `birth`    |
| `_index.scss` in each of `src/<face>/elements`, `components`, and `utilities`       | `birth`    |
| `src/styles/themes/index.scss`, `_default.scss`, and `sheet.ts`                     | `birth`    |
| `tests/src/<face>/index.test.ts` and `tests/src/styles/themes/index.test.ts`        | `birth`    |
| `configs/src/vite.<face>.config.ts` and `configs/src/tsconfig.<face>.json`          | `content`  |
| `configs/src/vite.themes.config.ts`                                                 | `content`  |
| `tests/setupDistribution.ts`                                                        | `content`  |
| `tests/distribution.test.ts`                                                        | `presence` |

`sheet.ts` imports `./index.scss` and nothing else, and `index.ts` star-exports `./sheet.js`.
`index.scss` loads `tokens` and then the `elements`, `components`, and `utilities` folder barrels
with `@use`, and each `_index.scss` folder barrel starts empty. `_tokens.scss` holds the
`@layer theme, reset, base, elements, components, utilities;` order statement. The themes barrel
loads `../tokens` and then `_default.scss` with `@use`, so its first emitted rule is the order statement. The
themes rows plan only with `themes`, and the themes target takes no TypeScript wrapper of its own.

Every sheet face publishes. The manifest exports `./<face>` as the compiled `index.css` and
`./<face>/scss` as the authored `index.scss`, and themes adds `./styles/themes` and
`./styles/themes/scss`. `files` packs the SCSS sources and leaves out each face's JavaScript build
stub, and `sideEffects` names every CSS and SCSS file. A styles-only workspace publishes those
subpaths and declares no `main`, `module`, or `types` field:

```ts
import { blueprintToExports, createBlueprint } from '@orkestrel/scaffold'

const exports = blueprintToExports(createBlueprint('paper', { styles: true, themes: true }))

Object.keys(exports) // ['./styles', './styles/scss', './styles/themes', './styles/themes/scss', './package.json']
```

Each sheet face adds its `check:src:<face>`, `build:src:<face>`, and `test:src:<face>` scripts, and
`test:src:<face>` builds the face before it runs the face's project. The face's
`tests/src/<face>/index.test.ts` imports the built `dist/src/<face>/index.css` with `?raw` by a
path relative to the test file. With themes, `build:src:styles`
builds the themes target after the base face. The root configuration registers each face's project
by its wrapper, and the wrapper composes it through the root `sheetProject` factory, which runs it
in Playwright Chromium with `isolate: false` and loads `tests/setup.ts`, `tests/setupBrowser.ts`,
and, when the target has the file, `tests/setupStyles.ts`. The manifest declares `sass` from
`STYLES_DEV_DEPENDENCIES` beside the Playwright pair, and the root `tsconfig.json` aliases
`@src/<face>` to the face's `index.ts`.

### The browser surface

The base browser application is framework-free. A browser application without the `vue` extension
declares no Vue package and loads no Vue plugin, and its `app/browser/main.ts` seed renders the
workspace name as a level-1 heading. The `vue` extension adds the `FRAMEWORK_MATRIX.vue`
development dependencies, `@vitejs/plugin-vue`, `vue`, and `vue-tsc`, while it occupies an axis
whose selection includes `browser`.

The `vue` extension gives each axis it occupies a face of its own:

- On the `src` axis it adds the published `src/vue` face: a barrel holding one comment line and no
  export, the `tests/src/vue/index.test.ts` entry proof, the content-owned
  `configs/src/vite.vue.config.ts` and `configs/src/tsconfig.vue.json` wrappers, the `@src/vue`
  alias, and the `./vue` ES export. The wrapper's declaration roll-up rewrites the core and browser
  specifiers to their published subpaths, so the manifest keeps a `./browser` subpath beside a
  browser root export. `check:src:vue` checks through `tsc`, `build:src:vue` builds the face, and
  `test:src:vue` runs its project.
- On the `app` axis it adds the `app/vue` application: an empty `index.ts`, a `main.ts` that mounts
  `App.vue`, an `App.vue` arrival component that renders the same level-1 heading, `index.html`,
  the `tests/app/vue/index.test.ts` entry proof, the content-owned `configs/app/vite.vue.config.ts`
  and `configs/app/tsconfig.vue.json` wrappers, the `@app/vue` alias, `check:app:vue` through
  `vue-tsc`, `build:app:vue`, `dev:vue`, and `test:app:vue`. While `app/vue` is occupied, the root
  `check` script typechecks the whole tree through `vue-tsc` in place of `tsc`.

The vendored `.oxlintrc.json` holds each face to the import direction `AGENTS.md` § Project model fixes, and
refuses, from `src/browser`, `src/server`, `src/vue`, and `src/bin`, a relative path to
`src/core`, to `src/browser` from `src/vue`, or to `src/server` from `src/bin` with a message naming the alias, because a face's
build bundles what a relative path reaches. The vendored
`tests/config.test.ts` drives those directions through Oxlint.

Every published face's build decides its externals through `resolveExternal` from the vendored
`configs/helpers.ts`. Node builtins, `@orkestrel/*` packages, declared peers with their subpaths,
and the sibling entries a face names stay external. The helper bundles an `@src/` or `@app/` alias
even where it names a sibling, so the browser and server builds keep `@src/core` external ahead of
it and name the core entry as their sibling. The `./vue` build passes `FRAMEWORK_MATRIX.vue.refused`,
which holds `vue` and the `@vue/` scope, and the helper refuses that build with one of two messages:

- An import inside the refused scope reads `The import @vue/runtime-core is refused; import from vue instead of the @vue/ implementation scope.`
  for `@vue/runtime-core`, even where the manifest declares that package as a peer.
- A refused package with no admitting peer reads `The import vue is refused; declare its public package in peerDependencies with peerDependenciesMeta marking it optional.`
  for `vue`.

Declare `vue` as an optional peer, and the `./vue` build leaves `vue` and its subpaths external.

The showcase builds one page per application mode. The base mode reads `app/browser`, and each
app-side browser extension adds the mode of its own name. The content-owned
`configs/app/vite.showcase.config.ts` wrapper passes the Vite mode to the root
`appShowcase(mode, override?)` factory, which selects the application through `resolveApplication`
from the vendored `configs/helpers.ts`. No mode, `development`, `production`, and `test` select `browser`, the
name of a declared application selects that application, and every other mode throws before the
build starts.

The factory builds into the root `showcase/` directory without emptying it, so one mode's build
leaves every sibling page in place. It hashes inline scripts and styles into head
Content-Security-Policy meta tags through `hashShowcasePolicy`, stamps the final inlined page
through `stampPage`, and names the page `showcase/<application>.html`. The manifest declares
`showcase` and `build:showcase` for
the base mode and `showcase:<framework>` and `build:showcase:<framework>` for each extension mode,
and a publishing workspace rebuilds every page from `prepublishOnly` after `npm run build` and
before `npm test`, the base page only when `base` is set. The vendored `.prettierignore` lists `showcase/`, so formatting never rewrites a
committed page.

The bundler writes the entry script tag again without its `blocking` attribute. The `renderHold`
plugin of the browser and Vue builds puts `blocking="render"` back when the authored page declares it
on a module script, so the served build and the showcase hold their first frame for the entry script.

`stampPage` writes one `<meta name="build-id" content="DIGEST" />` line before the line that closes
the head, where `DIGEST` is what `computeStamp` returns for the page without that line: its SHA-256
digest in lowercase hexadecimal. Stamping a stamped page returns it unchanged. `stampPage` refuses a
page carrying a repeated or malformed stamp, and a page whose head does not close on its own line.

`hashShowcasePolicy` collects deduplicated SHA-256 hashes (`'sha256-...'`) of non-empty inline
executable `<script>` elements and inline `<style>` elements after HTML5 CRLF-to-LF normalization,
ignoring HTML comments and script data blocks such as `application/json`. Inside `<head>`, it
updates each `<meta http-equiv="Content-Security-Policy" content="...">` tag by adding those
hashes to the effective directive (`script-src-elem` before `script-src` before `default-src`, and
`style-src-elem` before `style-src` before `default-src`) after stripping stale `'sha256-...'`
tokens, leaving directives carrying `'unsafe-inline'` or `'none'` untouched and keeping
`default-src` unchanged by appending a derived `script-src` or `style-src` directive.

The journey follows the same modes. The birth-owned `configs/app/vite.journey.config.ts` wrapper
keeps your variant list and passes the Vite mode to the root
`appJourney(variant, mode?, override?)` factory, which selects the application through
`resolveApplication` as well. Each variant project collects
`tests/app/<application>/integration.test.ts` alone and sets the variant viewport. The factory
merges an optional `UserConfig` override last, through `mergeOverride`, so the capture wrapper
factory's override adds its owner tags, its provided values, and its `readCaptureFrames` command,
and the project keeps its include and exclude replacement, viewport, commands, and plugin rules. The manifest runs `test:journey` for the base
application and `test:journey:<framework>`, the same command with `--mode <framework>`, for each
app-side browser extension. A private workspace runs them after `npm run test:app` in `test`.
A publishing workspace keeps those scripts available on demand and invokes neither application
nor journey suites from its release gates and chains. With `base` unset, the plan omits `test:journey`
and its `npm run test:journey` chain entry, and the base arrival journey following.

Scaffold seeds one birth-owned arrival journey per application at
`tests/app/<application>/integration.test.ts`. The base journey imports `app/browser/main.ts`, and
the Vue journey mounts `App.vue`. Each resolves the level-1 heading by its role and the workspace
name, then proves the Journey, Refusal, and Matrix families the `orkestrel-journey` skill names,
and proves Capture as well when `CAPTURE=1` sets the `capture` value. The seeded wrapper declares
two variants, which is what makes the journey owe Matrix. The arrival case owns `pages:arrival`
and places the `<application>-arrival` state in the scoped `pages` directory, and a final
`closes the run` case writes the run record and its journey artifact through the
`collectCaptureCases`, `buildCaptureDestinations`, `buildCaptureRun`, and `renderCaptureArtifact`
helpers of `@orkestrel/capture`. The closing case sits in a `journey` block declared after the
arrival journey's block, so it runs after every journey case declared before it; declare each
further journey before that block. A journey workspace's `tests/setupBrowser.ts` seed extends
`ProvidedContext` with `CaptureProvided` and `TaskMeta` with `CaptureMeta`, and declares the
`readCaptureFrames` browser command.

### Vendored files and their refresh

The configuration a surface reaches is compiled or vendored, and no package-owned file sits beside
it. `tsconfig.json`, `vite.config.ts`, every wrapper under `configs/src`, and
`configs/app/vite.showcase.config.ts` are content-owned template artifacts, so `repair` restores a
deleted one and replaces a stale one. `configs/app/vite.journey.config.ts` is birth-owned and keeps
your variant list while the plan claims it. `configs/helpers.ts`, `.oxlintrc.json`, `.prettierignore`, and
`tests/config.test.ts` are `HOST_PATHS` members: hydration claims their bytes, so the next
release's `repair` refreshes them, and `overwrite` adds deletions rather than a forced refresh.
Ownership and drift states the hydration.

The vendored `tests/config.test.ts` proves those files in each target that holds them. It
enumerates the sheet faces and the framework faces from the target's tree rather than from the
emitted wrappers, requires a non-empty population only where a marker exists, loads every selected
wrapper, and pairs each behaviour with a mutation control in a scratch copy: a deleted wrapper, a
removed `tests/setupStyles.ts` entry when the target has that file, a reversed themes build order, a disabled Vue import
restriction, and disabled declaration rewrites each fail it. Scaffold's own release gate adds a
scratch adopter: `tests/distribution.test.ts` generates the complete selection through the packed
executable, installs it, runs its checks, builds, projects, journey modes, showcase builds, and CSS
export consumption, and proves that `repair` restores a deleted wrapper byte for byte and that
`audit` reports a stale one.

The default `appServer` build emits the single `dist/app/server/main.cjs` that a single-executable
embed takes; its dynamic import evaluates only when it runs. The factory defaults `codeSplitting`
to `false` on outputs that omit it. An override keeps its output members and explicit splitting
values, so an overridden build can emit several files. The vendored `tests/config.test.ts` builds a
scratch entry through the real wrapper in each target that holds `app/server`, requires one chunk,
and splits it under a control. Scaffold's `tests/src/core/templates.test.ts` runs the emitted file in a staged
server root, builds explicit output lists through the factory parameter, and runs the vendored case
in staged server targets under a mutation of the factory and of the control.

A workspace that selects `studies` and the `server` application also builds the server's barrel,
`app/server/index.ts`, because `@orkestrel/study` loads the package under study as ES modules. The
`appBarrel` factory, the content-owned `configs/app/vite.barrel.config.ts` wrapper, and the
`build:app:barrel` script exist only under that condition, and `build:app` runs the script after
`build:app:server`. `serve:build` runs `build` before `serve`, so the barrel, which the server
build's emptied `dist/app/server` would otherwise lose, and every browser face the server serves are
rebuilt. The build emits the single file `dist/app/server/index.js` with `@app/*` and `@src/*`
specifiers and relative imports inlined, and `node:` and every installed package specifier left
external. It sets `emptyOutDir` to `false`, so `main.cjs` stays byte-identical. A workspace without
both conditions plans none of the three. Scaffold's `tests/src/core/templates.test.ts` builds both
entries in a staged root, compares the `main.cjs` digest across the barrel step, builds the barrel
twice for one `index.js` digest, imports the file in Node, and holds each claim under a control.
The vendored `tests/config.test.ts` repeats the externals, digest, and `main.cjs` readings in each
target that plans the barrel.

### The migration guard

Vue code belongs to the `vue` extension's faces. `repair` and `overwrite` refuse a target whose
`app/browser` directory holds a `.vue` file with a `TARGET` error, before either writes, and the
message names the move:
`Move Vue components from app/browser to app/vue before regenerating this workspace.` Move the
components to `app/vue`, then run `repair`. An `audit` that covers every group reports the same
sentence as a non-blocking `extensions` question and keeps the exit code its findings decide, so an
otherwise aligned target exits `0`. An `audit` scoped by `--groups` omits the question. Limits
names the fleet targets that meet the refusal.

### Root setup mirror

Scaffold plans each setup seed that declares an export beside its sibling proof, so the module and
its proof arrive together under the mirror `.claude/rules/tests.md` states:

- The emitted sheet proofs import `adoptSheet` and `readLayerNames` from `@orkestrel/test/browser`.
  Scaffold seeds no styles setup module or proof because those instruments belong to the package.
  A target can keep its own `tests/setupStyles.ts` module and sibling proof for its CSSOM instruments.
- `tests/setupGlobal.ts` exports the Vitest global `setup` function and arrives with
  `tests/setupGlobal.test.ts`, which imports `setup` and runs in the Node `setup` project that
  `test:setup` invokes from `test`.

A journey workspace's `tests/setupBrowser.ts` seed declares no top-level export, so it arrives
without a proof. The vendored policy sweep in `tests/setupPolicy.ts` reads the same mirror in both
directions: a root `tests/setup<Name>.test.ts` without its `tests/setup<Name>.ts` module fails
`test:policy`, as does a root module that declares an export with neither its sibling proof nor an
import from `tests/setup.test.ts`. The setup modules scaffold owns sit outside that population in
every target: a module `HOST_PATHS` vendors, and the content-owned `tests/setupDistribution.ts`
harness a publishing workspace receives. The harness declares exports and arrives with no sibling
proof, because the distribution proof beside it is the test that imports it.

## Compile

The compiler is pure, synchronous, and host-independent. It runs its stages in order.

| Stage   | Does                                                                     |
| ------- | ------------------------------------------------------------------------ |
| `draft` | Assembles the artifacts the selected groups cover, and applies overrides |
| `gate`  | Measures the blueprint, its overrides, and the drafted artifacts         |
| `pin`   | Gives the plan its content identity                                      |

```ts
import { Compiler, createBlueprint } from '@orkestrel/scaffold'

const compiler = new Compiler()
const scaffolding = compiler.compile(createBlueprint('router', { src: ['core'] }))

scaffolding.plan?.artifacts // every planned file, in group order
scaffolding.stages // one CompileRecord per stage that ran
compiler.destroy()
```

One rule decides the outcome: a `CompileResult` carries a plan exactly when no question blocks. A
refused blueprint is answered rather than raised, so a caller reads the refusal from the value it
asked for. Each stage records its input and its output, a failed stage records the coded reason
beside them, and the stages after a failed one never run.

A plan says the blueprint can be built. It does not decide whether to create it. Every question
beside the plan is advice the compile could not settle, and the caller that chose the shape is the
one that answers it. So `new` refuses on any question, blocking or not, before it writes, while
`audit` and `repair` carry the same questions through, because a target that already has that shape
still has to be described and restored.

A library caller creating a fresh workspace itself applies the rule the `new` command follows:

```ts
import { Compiler, createBlueprint } from '@orkestrel/scaffold'

const compiler = new Compiler()
const scaffolding = compiler.compile(createBlueprint('router', { src: ['browser', 'server'] }))

scaffolding.plan === undefined || scaffolding.questions.length > 0 // true — do not write this shape
compiler.destroy()
```

`materialize` does not apply that rule for you, and it could not: `compile` returns `questions`
beside `plan`, and the writer receives the plan alone. It refuses what only a writer can see — a
target that is not vacant — and writes the plan it is given otherwise. Choosing a shape is a policy
about which workspace to want, the plan has already answered whether that workspace can be built,
and the questions are where the package says what it thinks of the choice. That is the same line
`createBlueprint` draws when it constructs a blueprint the gate will refuse: one law lives in one
place, and the caller that picked the shape is the one holding it.

Off-contract input is different. A value that is not the exact shape raises `ScaffoldError` coded
`INVALID`, because it is not a question anyone can answer. Each entry point snapshots the caller's
value first and then guards the snapshot, so a property backed by an accessor is refused rather than
read. `isPlan` refuses an artifact at `package.json` unless it carries `birth` ownership, because a
plan claiming `content` or `presence` there contradicts the compiler-produced plan.

Overrides replace a drafted artifact's content whole. The gate checks each override against the
blueprint's full draft before a group selection narrows the returned plan, so an override outside a
selected group does not block that compile. An override that matches no artifact in the full draft,
that targets a host-origin artifact, or that targets the manifest is a blocking question rather
than a silent no-op.

### Groups

A plan selects over the following groups, and a compile that names none covers all of them. Their
order is the order a plan lists its artifacts in.

| `ArtifactGroup` | Holds                                                                                                   |
| --------------- | ------------------------------------------------------------------------------------------------------- |
| `manifest`      | `package.json`                                                                                          |
| `configs`       | The root and per-target build configuration, and the root dotfiles                                      |
| `source`        | The selected environment barrels and entries, and each sheet face's seed                                |
| `tests`         | The shared setup modules, the entry tests, and the policy sweep                                         |
| `guides`        | The guide index and the vendored guide mirrors                                                          |
| `docs`          | `README.md` beside the `AGENTS.md` pointer                                                              |
| `orchestration` | The harness permission file, the session-start hooks, the catalog agent file, and the skill pointer set |

The plan claims paths inside the instruction canon deliberately, and each has a reason. The `docs`
group carries the `AGENTS.md` pointer that names where each contract is read, planned at those canon
destinations as this package's own template content. The `orchestration` group carries
`CATALOG_AGENT_PATH`, a host-origin artifact at a canon path, because the `catalog` verb refuses a
target that lacks the file. It also carries the skill pointer set, three host-origin artifacts for
each name in `TARGET_SKILL_NAMES`, so every harness in a target discovers the canonical skills
while their bodies, references, and scripts stay in the installed package. Every other canon path is
staged for reading, so no group selection copies a contract into a target, and a copy a target holds
at one of them is foreign drift in the group `inferArtifactGroup` gives it. A scoped audit reads the canon
through that same selection, so a run excluding a group reports nothing there.

## Ownership and drift

`Origin` and `Ownership` describe every planned file, and they answer different questions. `Origin` says how the
content is produced. `Ownership` says what scaffold claims at the path.

| `Origin`   | Content comes from                          |
| ---------- | ------------------------------------------- |
| `host`     | Byte-copied from the vendored data root     |
| `template` | Filled from a frozen template definition    |
| `computed` | Derived by this package's combination logic |

| `Ownership` | Audit compares | A write does                                      |
| ----------- | -------------- | ------------------------------------------------- |
| `content`   | The bytes      | Restore a missing file, replace a stale one       |
| `presence`  | Existence only | Restore an absent file, never touch present bytes |
| `birth`     | Nothing        | Create the file only during initial materialize   |

Presence ownership has separate mechanisms, and a reader needs to know which applies:

| Mechanism       | Paths                                              | Bytes belong to                              | Cost                                                        |
| --------------- | -------------------------------------------------- | -------------------------------------------- | ----------------------------------------------------------- |
| Verb-owned      | `CATALOG_AGENT_PATH` and dependency guide mirrors  | `catalog` or `mirror`                        | The owning verb is the only route for a later update.       |
| Workspace-owned | `WORKSPACE_OWNED_PATHS`, which holds `.gitignore`  | The target workspace                         | Present bytes receive no later canonical ignore update.     |
| Plan-owned      | `DISTRIBUTION_TEST_PATH` and `configs/commands.ts` | The plan, until the workspace writes its own | A deleted file is restored from the plan on the next write. |
| Unhydrated      | Every vendored path a core-compiled plan carries   | Scaffold, after a hydrating face reads them  | Hydration restores the byte claim the core plan omits.      |

The unhydrated row is the one a core-only caller meets most, and reading it as a claim about the
path is the mistake it invites. `Compiler` runs in the pure core face, which cannot read the
vendored data root, so every host artifact it plans carries `presence`: a claim over bytes nobody
has read is a claim no comparison could check. A `src: ['core']` plan therefore reports `presence`
for `.claude/settings.json`, `scripts/deps.sh`, `tests/policy.test.ts`, and every other vendored
path, and a consumer concluding from that reading that scaffold never replaces those bytes is wrong.
`Materializer` hydrates the plan before it audits or writes: hydration reads the vendored root and
turns each path scaffold owns the bytes of into a content-owned artifact, leaving `presence` on the
workspace-owned paths and the mirror pointers the preceding rows name. What a verb claims at a
vendored path is the hydrated ownership, and `HostArtifact` carries the same narrowing on the type.

The `AGENTS.md` pointer sits outside that row. Its bytes come from a frozen template rather than
from the data root, so the pure core face already claims them content-owned and hydration leaves
them alone. `repair` and `overwrite` restore a missing pointer and replace a drifted one, in every
face, which is what keeps a target's resolution instructions in agreement with the release it
installed.

A skill pointer takes the other route. Its `HostArtifact` sets `pointer`, so hydration reads the
staged canonical `SKILL.md` and derives the target's bytes with `renderSkillPointer` rather than
copying them, and the hydrated artifact is computed, content-owned text. `repair` and `overwrite`
restore a missing pointer and replace a hand-edited one with the derived bytes. A staged canonical
skill that does not open with a frontmatter block is a broken host, and hydration refuses it with a
`TARGET` error naming the staged file and the pointer path.

Birth ownership is what makes a generated workspace the consumer's. `materialize` writes a
birth-owned path into a vacant target. A later `repair` or `overwrite` call treats that path as
aligned whether it is present or absent, so it neither restores missing bytes nor replaces present
bytes.

You own `tests/setup.ts`, the selected `tests/setupBrowser.ts`, `tests/setupServer.ts`,
`tests/setupServices.ts`, each `tests/setup<Service>.ts`, `tests/setupStyles.ts`,
`tests/setupGlobal.ts`, and `tests/setupIsolation.ts` modules, each root
`tests/setup*.test.ts` proof, the selected environment and sheet-face entry tests under `tests/src`
and `tests/app`, the `tests/src/bin/main.test.ts` file, and the `tests/integration.test.ts` seed.
Every sheet face's seed under `src` is yours on the same terms. Scaffold writes those
planned files only during materialize and leaves later edits or deletions alone. You also own the
`tests/guides.test.ts`, `tests/conformance.test.ts`, `tests/tree.test.ts`, and
`tests/services/<service>/**/*.test.ts` proof files, each of which selects its project by being written. The browser commands you register in
`configs/commands.ts` are yours too: scaffold writes the empty seed when the file is missing and
leaves the bytes you wrote alone. Scaffold content-owns `tests/setupPolicy.ts`,
`tests/policy.test.ts`, and `tests/config.test.ts`, and in a publishing workspace the
`tests/setupDistribution.ts` harness; `repair` and `overwrite` restore those files when their bytes
drift or the files are missing, and leave the presence-owned `tests/distribution.test.ts` proof beside
the harness as it stands.

`tests/policy.test.ts` proves the path- and text-shaped laws, and the vendored oxlint plugin
`configs/policy.ts` carries the syntax-shaped ones: `policy/no-malformed-summary` reads the doc
block preceding each export, and `policy/no-banned-term` reads every comment for a term
`.claude/rules/writing.md` § Substitutions bans unconditionally. `policy/no-nested-functions`
enforces the nested-function law of `.claude/rules/architecture.md` § Functions and orchestration,
its callback admission included: an event map passed as an option from inside a function body
passes the rule, and a function bound to a local name fails it. The prose sweep in
`tests/setupPolicy.ts` reads every authored Markdown file for the same terms through the
`POLICY_BANNED_TERMS` denylist the rule and the sweep share, and `tests/policy.test.ts` proves that
denylist against the table wherever the workspace authors it. The sweep skips a top-level guide the
package catalog in `.claude/agents/orkestrel.md` registers to another package, because a mirror is
fetched bytes rather than prose this workspace wrote, and it reports a top-level guide that is
neither this package's own, nor `guides/README.md`, nor a catalog row, so an exclusion always
carries its evidence.
The sweep never descends into a `POLICY_PROSE_EXCLUSIONS` directory, a
`POLICY_PROSE_EXCLUSION_PATHS` path, or a non-protected directory that a literal `.gitignore`
entry names. Globs, negations, and entries reaching any `POLICY_PROSE_PROTECTED` directory exclude
nothing.

The Vue override populations enable `policy/no-cross-vue-face` for `cjs`, `cts`, `js`, `jsx`,
`mjs`, `mts`, `ts`, `tsx`, and Vue single-file components. The import-free `configs/policy.ts`
leaf uses these local exports:

| Export                                      | Behaviour                                                                                                                                                               |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `computePolicyTarget`                       | Computes a lexical destination from the native importer's absolute filename and cwd, consuming relative parents against its actual directory.                           |
| `reportVueImport`                           | Checks a literal source against complete permitted face roots, refusing unclassifiable locations and traversal above the workspace.                                     |
| `VUE_IMPORT_RULE`                           | Visits parser-admitted static imports, source-bearing named and star exports, their type-only forms, and string-literal dynamic imports through Oxlint's native parser. |
| `VUE_SOURCE_ROOTS`, `VUE_APPLICATION_ROOTS` | Hold the frozen destination roots checked before the retained independent restrictions.                                                                                 |

Native grammar applies before policy visitors. In the canonical fixtures on both Vue faces, `.cjs` static
value imports, named and star exports at both importer depths, and the source-less export receive
native parser errors. The coverage keeps all original input identities and extensions in a disjoint
partition: those seven inputs per face have explicit parser-refusal expectations on both Vue faces;
the remaining inputs retain strict rule and collection checks. The `.cjs` literal dynamic imports
and nonliteral import controls stay in that parsed population. No `.cts` or other extension inherits
a refusal from the `.cjs` observation; each must establish its own native parsing and collection.

Otherwise-permitted relative imports within `src/vue` or `app/vue` work at arbitrary nesting
depth. A nested `../print/index.js` can stay inside Vue while the same text at the face root
reaches a forbidden sibling. Application Vue retains relative access to `app/core`, `app/browser`,
`src/core`, `src/browser`, and `src/vue`; published Vue retains its independent alias requirements
for core and browser. Query and fragment suffixes are excluded from destination calculation
without decoding their text. Thus application Vue's `../browser?x` reaches an allowed face, while
published Vue's matching relative import still requires the browser alias.

The existing alias, Node, server, absolute-path, URL, backslash, dot-segment, traversal-spelling,
and compiler-API restrictions keep their original specifier matching. Consequently a same-face
directory named `server` can still be refused, as can a published Vue directory named `core` or
`browser`. Computed imports remain admitted by this boundary rule. Template-literal targets,
`TSImportType`, CommonJS resolution, symlinks, URI decoding, and custom resolver remapping are
outside its destination claim. POSIX, drive-letter, and UNC helper cases assert lexical behaviour;
they do not establish a binary run on another operating system.

The exact direct folder `app/vue/composables` joins the function-domain register. Its camelCase
modules require one named exported function matching the filename. Nested folders, published Vue
composables, look-alike names, and the existing structural filename exclusions gain no registration.
Every parser-admitted Vue case in `tests/config.test.ts` requires a debugger collection sentinel;
a valid composable keeps that sentinel inside its exported function. Parser-refused inputs retain
their original text, but require an exact native message, error severity, normalized filename, and
source-token label instead of claiming debugger or policy visitation. Both contracts use the same
native-linter acquisition helper in `tests/setupPolicy.ts`; the rule reader still refuses missing
rule codes or filenames. Scratch controls suppress only the new report, restore only the removed
relative regex alternatives, or remove only the Vue composable row.

The skill sweep reads named value and type imports from `@orkestrel/*` in every Markdown fence
in `SKILL.md` and its named references, including fences inside lists and blockquotes. It resolves
each entry through that package's exports map — the workspace's own manifest for the package the
workspace publishes, and `node_modules` for every other package — and reads the declaration
exports with Vite's Oxc parser without loading the runtime entry. A missing binding reports the
skill file, the specifier, and the exported name. A fence the parser refuses reports a violation
when its text names an `@orkestrel/` specifier, because error recovery drops the statements after
the failure; a refused fence naming no such specifier stays outside the sweep. A package outside
`BASE_DEV_DEPENDENCIES` reports a violation of its own.
The sweep doesn't read identifiers in prose or table cells, indented code, default imports,
namespace imports, or imports from other scopes. This proof checks exported names; it doesn't
check call signatures or runtime behavior.
The declaration reader follows exact exports-map keys and relative star and named re-exports.
It reads exported functions, variables, classes, enums, interfaces, types, and local export lists.
Each refused reading reports its own cause: an entry specifier outside the supported grammar, an
absent package, an exports key the map lacks or maps through a wildcard, an array, a source alias,
or a runtime path, a declaration file the package doesn't hold, a syntax error the parser raised, a
re-exported name the target doesn't declare, and a refused declaration form — a default export, an
export assignment, an ambient module, a namespace export, a star export alias, or a non-relative
re-export. A file the branch already visited contributes the names it declares itself, so a named
re-export through a cycle resolves against those declarations. Local export lists aren't
typechecked, and ambiguous star exports aren't resolved semantically.

The `surface` rule in `inspectPolicyWorkspace` compares live barrel exports and target-owned root
`tests/setup*.ts` exports with the hosted guides. It matches bare names case-sensitively across
environments and declaration kinds. Source names claimed by the target's own hosted guide are
grandfathered; setup exports have no grandfather. The rule excludes the setup modules scaffold owns
in every target: the setup paths `HOST_PATHS` selects and the `tests/setupDistribution.ts`
harness. A scaffold checkout reads its own `guides/` directory and its own catalog; every other
target reads `node_modules/@orkestrel/scaffold/dist/host/guides/` and the catalog staged beside it,
or its own `guides/` directory and its own catalog where that installed host is absent. Beside the
installed guides, the rule takes no row from the target's own catalog table: the `catalog` verb
writes that table from the registry's organization package list, so the table can list a package
whose guide the installed release doesn't stage.
The population it compares is what the parser accounts for: each exported declaration — a variable
declarator, function, class, interface, type alias, enum, or namespace — every name an export list
or a re-export list names, the alias of a namespace re-export, and the names a relative star export
reaches through the file that declares them. Every other form is refused rather than passed over.
Unreadable syntax, a default export, an `export =` assignment, an `export as namespace`
declaration, a binding that is not an identifier, a barrel statement outside the one-line relative
`.js` star form, and a star target the sweep cannot resolve to a file it reads each report a
`surface` violation naming the path and the line.
A missing guide root, an empty catalog, a catalog row with no hosted guide, and a hosted guide
carrying no `Surface` section report one the same way, so a reading the sweep could not complete
never reports clean. A collision reads
`surface name belongs to one package: NAME (OWNER)`, then the correction: delete the local declaration
and `import { NAME } from "@orkestrel/OWNER"` (or the owner's environment entry that exports it)
where the contracts match, and rename only where the local contract differs. It carries the
declaring path and line, sorted by path, line, and message. Which package keeps a claimed name is the answer
`.claude/rules/names.md` § Fleet name ownership gives; the rule carries no allowlist and no
suppression.

### Policy setup surface

These `tests/setupPolicy.ts` exports implement the `surface` rule: its declarations, its constants,
its readers, and the fixtures its controls run against. Every other
export in that module serves another rule of the sweep or every rule of it, and no name in either
set is reachable through a published specifier.

| Name                            | Kind      | Summary                                                                              |
| ------------------------------- | --------- | ------------------------------------------------------------------------------------ |
| `PolicySurfaceDeclaration`      | interface | Describes one reachable declaration and its physical source location.                |
| `PolicySurfacePopulation`       | interface | Groups reachable declarations with refusals of incomplete barrel evidence.           |
| `POLICY_SURFACE_BARREL_PATTERN` | const     | Matches the complete physical barrel rows the parser accepts.                        |
| `POLICY_SURFACE_CATALOG`        | const     | Names the staged catalog's storage path beneath the installed host.                  |
| `POLICY_SURFACE_EXPORT_CASES`   | const     | Supplies export forms that must participate in the fleet comparison.                 |
| `POLICY_SURFACE_HOST`           | const     | Names the installed host root containing the fleet's reference guides.               |
| `createPolicySurfaceFixture`    | function  | Creates a scratch target with a complete installed guide population.                 |
| `createPolicySurfaceGuide`      | function  | Creates a guide whose surface claims the supplied fixture names.                     |
| `describeSurfaceCollision`      | function  | Describes the refusal for a name that two packages claim, with the owner's import.   |
| `inspectPolicySurface`          | function  | Inspects source and target-owned setup names against the hosted fleet guides.        |
| `readPolicyDeclarations`        | function  | Locates parsed exports at their physical declaration lines.                          |
| `readPolicySurface`             | function  | Reads reachable source declarations and refuses unread barrel statements or targets. |
| `writePolicySurfaceHost`        | function  | Writes a complete hosted reference population for a physical policy control.         |

`tests/guides.test.ts` invokes the public `GuideCommand` class with this package's inventory policy,
the Guide reader, and the real Vitest runner. Its anonymous worker callback owns the package
assertions: a guide's `Summary` cell against its export's description paragraph, a titled guide
fence against the `@example` block of that title, and the README pitch against the guide tagline.
With no arguments, the command launches only the real `guides` Vitest project. Its assertions report
parity failures. With an explicit direction, `GuideCommand` reads the source, tests, guides, and
root Markdown; indexes `guides/README.md`; rewrites the selected side; and reports each remaining
disagreement with its guide, compared key, side text or `absent`, and reason. It also reports the
pitch pair when those values differ: the `README.md` blockquote against the tagline of the guide the
manifest's own bare name selects,
`guides/<name>.md`. A workspace whose manifest declares no name, whose index carries no row for that
guide, or which carries no `README.md` reports no pitch line. It exits `1` when explicit-write drift
remains, the project fails, the project collects no module, Vitest reports an unhandled error, or a
module state is not `passed`. Default parity failures come from the guides project. An invalid
option exits `2` before Vitest starts. On an explicit-direction run, a missing `guides/README.md` or
an indexed spec the workspace does not carry also exits `2` before startup.

The test file is package-owned and stays outside `HOST_PATHS`. The `test:guides` script and
`guides` project are emitted only with `guides`. The generated command requires that authored file
to invoke `GuideCommand` directly and register the package assertions. Scaffold neither synthesizes
nor overwrites the authored proof.

`npm run test:guides -- --to guide` rewrites reachable `Summary` cells and titled fences from
source text. `npm run test:guides -- --to source` rewrites reachable description paragraphs and
titled `@example` bodies from guide text. The README pitch remains authored by hand. A shared
source file accumulates each selected edit before it is written. After writing changed paths,
the entry rereads the inventory and reports remaining drift with the reason its requested rewrite
could not resolve it. The guides project starts from those fresh bytes. The entry never formats;
after a write it prints `next: npm run format`.

Scaffold owns the `scripts` directory. An audit for the orchestration group reports every unplanned
member as foreign. `overwrite` deletes an unplanned tracked member only when the tree is clean, its
observed bytes still match, and the path is not protected. An unplanned tracked
`scripts/service.sh` is retired on that basis. An explicitly planned birth-owned script survives
that deletion pass.

`tests/distribution.test.ts` is the one proof scaffold generates, and the one test artifact it
claims by presence. Generation is the line, not writing: scaffold writes the vendored
`tests/policy.test.ts` and `tests/config.test.ts` proofs too, and restores them, but those are the
shared file set's own bytes copied into the target. The distribution proof is derived from the
workspace's own shape instead, which is why it is the one proof a generated file can be. A
publishing workspace missing that file reports `absent` drift, and `repair` or `overwrite` writes
the generated proof there. A workspace that replaced the generated proof with a better one keeps its
own bytes exactly: presence compares existence, so no verb reads what is already at the path, none
replaces it, and none ever reports it stale. Deleting the file is how you ask for the generated
proof back; editing it is how you keep your own. Limits states what makes this proof generable when
the others are not.

The proof's machinery lives beside it in `tests/setupDistribution.ts`, a harness scaffold plans
under the same condition and claims by content. The generated proof imports
`createDistributionSuite` and `buildDistributionCases` from it, plus `checkDistributionBrowser`
where it carries the browser branch. It binds the suite, starts and destroys it in its hooks, and
registers one `it` per case row inside `describe`, and each `it` compares the `actual` and
`expected` values its row observes. The harness registers no test and makes no assertion. A missing
harness reports `absent` drift and an edited one reports `stale`, and `repair` or `overwrite`
writes the planned bytes back byte for byte while leaving the proof beside it untouched, so a fix to
the harness reaches a workspace that keeps its own proof. Because no verb rewrites that proof, no
release renames or removes a harness export a released proof imports, a member it reads, or the
`./setupDistribution.js` specifier; `.claude/rules/tests.md` names that frozen set.

Content ownership does not preserve an arbitrary custom Vitest project. The optional proof projects
are fixed: `guides`, `integration`, `conformance`, and `tree` are selected by their
defining paths, each `service:<service>` by an exact-case `*.test.ts` file beneath
`tests/services/<service>`, `studies` by an exact-case `*.test.ts` file beneath `tests/studies` outside any `node_modules` or
`.git` directory, and `distribution` by a published `src` environment. A workspace that needs other local
configuration must keep those edits outside a content-owned file; `repair` restores that file to the
canonical project set.

An audit reports one `ArtifactFinding` per planned path, followed by every foreign path in the groups the
plan covers. That second list draws on a file beneath a vendored directory the plan expands, on a
file the target holds at a canon path the plan does not claim, and on a configuration wrapper the
`listWrapperPaths` function names and the plan does not claim. Every planned finding carries its
artifact's `ownership`. A foreign finding has no ownership because no artifact was planned for its
path. `Ownership` says what scaffold claims at
a path, not what one run did there. Counting planned findings by `content`, `presence`, and `birth`
therefore says what audit is entitled to compare and stays the same against a vacant target and a
repaired one. What one run compared comes from `ownership`, `drift`, and `observed` together. A
content-owned finding carrying `observed` had its bytes compared. A content-owned `absent` finding
and every presence-owned finding were decided by existence alone. A birth-owned finding was not
examined. The foreign findings are exactly the ones no ownership accounts for. The audit stores no
aggregate tally.

The plan and snapshot are each bounded at `MAX_COLLECTION_ITEMS`. An audit may therefore carry one
finding per planned artifact plus one per unplanned snapshot path, up to `MAX_AUDIT_FINDINGS`.

| `ArtifactDrift` | Means                                 |
| --------------- | ------------------------------------- |
| `aligned`       | The target matches the plan           |
| `stale`         | The target holds different bytes      |
| `absent`        | The target holds no file at that path |
| `foreign`       | The plan does not own the path at all |

A stale or foreign finding carries the destination's exact bytes in `observed`, and that record is
the precondition the mutation is held to. A write that replaces stale bytes and a deletion that
removes a foreign file each fail when the destination no longer matches what the finding recorded.
The requirement sits in the type rather than in prose, because a deletion that cannot bind to what
the audit showed is the one thing the destructive verb must never do.

`isArtifactFinding` proves the shape a reader may destructure and nothing about whether the verdict is one
an audit could have reached. `repair` and `remove` re-derive every verdict themselves and act only
on what they derived, so a verdict the comparison could not have produced is refused by name rather
than acted on.

That shape is versioned, and the guard runs at runtime. `repair` and `remove` guard the whole audit
before reading any of it, so an audit persisted or built against an earlier version of this package
is refused with a coded `INVALID` failure rather than accepted and partly understood. A planned
finding carries `ownership`, which findings made before that field existed do not. `remove` acts
only on foreign findings, which never carried ownership, but the guard reads every finding, so one
older planned finding refuses that call too. Take a fresh audit rather than replaying a stored one:
a stored audit records what a target looked like then, and each verb binds its writes to what a
target holds. The refusal is deliberate at `0.0.x` and there is no migration path.

## Fleet catalog

During an online `audit` that selects the `guides` group, each present `guides/*.md` mirror is
compared with the guide on its package's `main` branch, the read `catalog` performs. A mirror
differing from that guide produces a non-blocking question whose `field` is `guides`. Its message
names the mirror path and `catalog` as the refresh action, or `catalog --all` when the target does
not declare the package. The message says "differs from the guide on" the package's `main` branch:
byte inequality establishes no chronology. A mirror that cannot be read from its repository
produces a non-blocking `guides` question that names the cause and states that the mirror was not
compared. The comparison covers a mirror only when the hosted catalog lists its package. The
target's own guide, the guide index, and nested paths are excluded. Offline, `audit` reads no
repository and raises no `guides` question. The question sits outside repair findings, so `repair`
preserves a present mirror, and the `Materializer` audit raises no guide question.

`catalog` rewrites one marker-bounded region in `CATALOG_AGENT_PATH` and nothing else in that file.
The region holds a table with these three columns, in this order:

| Column    | Content                                                                    |
| --------- | -------------------------------------------------------------------------- |
| `Package` | The published package name                                                 |
| `Version` | The registry's `dist-tags.latest`, or the cause when the lookup found none |
| `Layer`   | The publish round the edges place the package in, as `L0`, `L1`, …         |

A package whose lookup found no version carries the cause in its `Version` cell and an empty `Layer`
cell. A package that sits in a dependency cycle also carries an empty `Layer` cell, because no round
places it. After the table, a `### Dependencies` section lists one bullet for each package that has
a found version and at least one declared edge. Each bullet names the package, then its runtime
edges and its peer edges as name and range pairs, with each pipe in a range escaped. The section is
absent when no package has an edge.

The edges come from the same abbreviated packument the version came from, so a
catalog costs one request per package and no more. `dependencies` and `peerDependencies` are read.
`devDependencies` reaches no consumer of the published package, so it constrains nothing about
publish order, and reading it would place packages in rounds that do not exist. A peer edge orders
a dependent the same way a runtime edge does, because a caret peer range at `0.0.x` pins one exact
release.

The layer is not stored on a row. `catalogToLayers` derives it from the rows' own edges, in the same
call that writes them, so the layer and the rows cannot disagree:

```ts
import { catalogToLayers } from '@orkestrel/scaffold'

const layers = catalogToLayers(entries)
layers[0] // the names that depend on nothing else in the fleet
```

An edge counts only when it names a package this catalog publishes. An edge leaving the fleet and an
edge to a row that found no version each constrain nothing, so neither holds its dependent back.

The order is load-bearing because these packages are `0.0.x`, where a caret pins one exact release.
A dependent sees an updated dependency version only after the dependent re-pins and republishes, so
publishing a dependent before its dependency leaves the dependent pinned to the older release.
Ranges that disagree install duplicate copies of one package, and the compiler reads those copies as
distinct types.

A cycle cannot be published in rounds. `catalogToLayers` omits its members rather than placing them
in an order that would be wrong. It also omits each row whose `lookup` field is `absent` or
`failed`, because no published version supplied dependencies to place. To distinguish the causes,
inspect an omitted row's `lookup` field: an omitted `found` row belongs to a cycle, while another
lookup verdict records why the registry row could not enter a layer.

## Dependency floors

Except for the selected showcase policy, every scaffold-owned runtime or development range is a floor: a caret over a whole
`major.minor.patch` version. The triple is the highest release the registry served when that floor
was last raised, so a workspace generated with no network still receives the declared floor scaffold
knew rather than a bare `major.0.0`. A `Blueprint.peers` row is written during creation into a
vacant target. After creation, peer declarations and `peerDependenciesMeta` are caller-owned:
`audit`, `repair`, `catalog`, and `overwrite` do not invent, rewrite, insert, or remove them. Caller
extras pass through unchanged except for the selected showcase pair. Extras follow `EXTRA_RANGE_PATTERN`; fleet peers follow
`ORKESTREL_RANGE_PATTERN`; foreign peers follow `FLOOR_RANGE_PATTERN`.

A browser application with `showcase: true`, including its Vue face, selects exact
`vite-plugin-singlefile: 2.3.3`, Vite `^8.4.6` from scaffold's manifest, and the npm override
`"vite-plugin-singlefile@2.3.3": { "micromatch": "npm:picomatch@2.3.2" }`. This policy applies
after extras. Online resolution excludes this pair from ordinary foreign-major updates; other
dependencies retain their usual resolution. Repair preserves each package's runtime or development
section. Audit reports pin drift and override-only drift. Overwrite lands the pair and override in
its offline half, including missing planned dependencies, before the catalog read.

`blueprintToManifestOverrides(blueprint: Blueprint): Readonly<Record<string, Readonly<Record<string, string>>>>`
projects this metadata for a selected showcase and returns an empty map otherwise.
`replaceManifestOverrides(manifest: string, overrides: Readonly<Record<string, Readonly<Record<string, string>>>>): string | undefined`
inserts missing ancestors or leaves and replaces stale string leaves without changing unrelated
bytes. Aligned text is returned unchanged. Invalid JSON, duplicate selected keys, malformed
ancestors, and non-string owned leaves return `undefined`; repair and overwrite refuse these
structures before writing configuration. `ManifestRegionSet.overrides` carries the same optional
map into `Materializer.declare`, independently of the artifact replacements in `Blueprint.overrides`.
Like other manifest-region writes, repair and overwrite apply this policy with any `--groups`
selection. `replaceManifestRanges` continues to ignore npm overrides.

The distribution project packs a caller-owned peer beside a co-peer witness that requires an exact
version. The real npm resolver accepts the preserved range. Its narrowed-range control reports
`ERESOLVE`.

The floors live in scaffold's own `package.json`. `BASE_DEV_DEPENDENCIES` and the tables beside it
derive each row scaffold installs from that manifest, and the self-pin from its `version` field, so
the baseline toolchain a generated workspace receives is the toolchain scaffold declares. A selected
browser framework can override a floor through `TOOLCHAIN_HOLDS`. The rows scaffold does
not install are seeds — `@orkestrel/capture`, `@vitejs/plugin-vue`, `vue`, `vue-tsc`, `vite-plugin-singlefile`, and the
application-server fleet packages — and each carries the highest triple its supported major served
when it was written. The three application-server fleet seeds (`@orkestrel/middleware`,
`@orkestrel/router`, and `@orkestrel/server`) carry the version the committed catalog in
`.claude/agents/orkestrel.md` lists, and the constants proof holds them there and checks that the
catalog's runtime and peer edges among the three admit the seeded versions.
[`tests/src/core/constants.test.ts`](../tests/src/core/constants.test.ts) names that seeded set, so a
row entering or leaving the manifest moves a test rather than passing unnoticed. `sass`, the one row
of `STYLES_DEV_DEPENDENCIES`, is a seed as well: it carries the `^1.105.1` range the
`@orkestrel/veneer` checkout declared on 2026-09-30, and that test names it in the seeded set.

`CAPTURE_DEV_DEPENDENCIES` seeds `@orkestrel/capture` at `^0.0.33`, the version the committed
catalog lists, which exports the
`buildCaptureWrapper` factory the seeded journey wrapper calls, only when the blueprint plans a
journey: the `journey` axis with the base entry or an app-side browser face. The constants proof
holds that seed at the catalog's version beside the three application-server seeds. `CAPTURE_UPSTREAM` withholds that
seed from capture itself and its fleet runtime closure: `@orkestrel/codec`, `@orkestrel/console`,
`@orkestrel/contract`, `@orkestrel/csv`, `@orkestrel/emitter`, `@orkestrel/html`, `@orkestrel/image`,
`@orkestrel/markdown`, `@orkestrel/ndjson`, `@orkestrel/process`, `@orkestrel/test`, which capture
takes as a peer, and `@orkestrel/timeout`. The frozen, sorted list
follows dependencies and peers from capture's installed manifests and moves with the capture
pin. Scaffold does not install capture; planning proofs cover every listed exclusion and an
unlisted journey workspace. The installed closure-equality proof lands when scaffold installs
capture. A browser source, styles surface, or browser setup without that journey application
receives no capture seed. A runtime declaration remains in its existing section instead of
being duplicated as a development dependency.

`audit` reports a later registry major as a non-blocking `dependencies` question. Outside the
selected showcase pair, `repair` keeps the declared major. `overwrite` lifts an earlier declared
foreign `devDependencies` major to the blueprint's planned range; it does not select an arbitrary
later registry major, and it never lifts a `dependencies` declaration. It reads a major only from
`^MAJOR` or a full version, optionally under `^` or `~`. A disjunction lifts only when every arm
names a readable major earlier than the planned major. A range whose major cannot be read, or one
longer than `MAX_RANGE_LENGTH`, stays declared.

`TOOLCHAIN_HOLDS` records framework-specific ranges. `blueprintToToolchainHolds` selects those
rows from the blueprint's occupied browser framework faces. A `src/vue` or `app/vue` face selects
TypeScript `^6.0.3`: no stable `vue-tsc` runs on TypeScript 7, `vue-tsc` resolves
`typescript/lib/tsc`, which TypeScript 7.0.2 does not export, and the TypeScript 7.0 announcement
directs Vue projects to stay on TypeScript 6.0. Every workspace without that extension receives TypeScript `^7.1.2`.
For a selected hold, `audit` reports the hold and its reason in place of the newer-major question
and reports a declaration past the hold. A non-Vue workspace on TypeScript 7 raises no hold
question. Overwrite uses the held range as its lift target: TypeScript 6 stays at that major in a
Vue workspace, while TypeScript 6 lifts to 7 in a workspace without Vue. A declaration already
past the hold stays declared; overwrite does not downgrade it. The constants proof ties each hold to its framework's planned range and scaffold's
manifest baseline. Prove the framework on the later major before lifting its hold.

The dependency tables select these floors:

| Tool                         | Range      | Scope                                                                                                      |
| ---------------------------- | ---------- | ---------------------------------------------------------------------------------------------------------- |
| TypeScript                   | `^7.1.2`   | Baseline without a Vue extension                                                                           |
| TypeScript                   | `^6.0.3`   | A selected `src/vue` or `app/vue` face                                                                     |
| Vitest                       | `^5.1.2`   | Every workspace                                                                                            |
| `@vitest/browser-playwright` | `^5.1.2`   | Browser tooling                                                                                            |
| `oxlint`                     | `1.96.0`   | Every workspace (exact hold until upstream fixes `oxlint@1.97.0`'s `TSModuleDeclaration.attributes` crash) |
| `oxfmt`                      | `^0.85.0`  | Every workspace                                                                                            |
| `@microsoft/api-extractor`   | `^7.61.3`  | Declaration builds; uses its bundled TypeScript 6.0.3 engine                                               |
| `playwright`                 | `^1.65.1`  | Browser tooling                                                                                            |
| Vite                         | `^8.4.6`   | Every workspace                                                                                            |
| `@types/node`                | `^24.19.5` | Every workspace; generated workspaces support Node `>=22.18.0`                                             |

Node 26 types admit APIs that the supported runtime lacks. Inside the declared major the verbs
raise the floor themselves, which is what makes the caret's own width beside the point:
`^0.64.0` admits no `0.65.0`, and `repair` rewrites the range to `^0.65.0` rather than
widening it.

Compatibility and staleness are separate questions, so they are read by separate helpers.
`extractRangeMajor` answers which major a range names, which is what a compatibility bound is
measured against. `matchesRange` answers whether a published version satisfies a range, which is
admission rather than currency: a drift check that asked it would read a raised floor and a stale one
alike.

### What each verb reads

`new`, `audit`, and `repair` read declared versions and the vendored host. `audit` also reads the
upstream guide of each present guide mirror when the `guides` group is selected. `catalog` reads
organization membership, its packuments, and the selected guides. `overwrite` reads every surface
that `repair` and `catalog` read. A network-forced floor is drift except for a successful `new` run;
an explicit `--offline` floor is intentional, and the verb's result decides its exit. `catalog` has
no offline form. `overwrite` commits repair and removal before it starts the catalog step.

Each verb resolves a surface's complete answer before it opens that surface's write transaction, so
a partial answer never becomes a partial pin set. `overwrite` keeps the repair and removal work it
committed before a later catalog refusal and records that refusal in `note`.

| Verb        | Reads live                                                          | When the network forces a floor                                                                                                                             | With `--offline`                                                                                            |
| ----------- | ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `new`       | Declared versions and the vendored host                             | Writes the distributed version and host floors; exits `0` after creating the workspace                                                                      | Reads no upstream surface, writes the same floors, and exits `0` after creating the workspace               |
| `audit`     | Declared versions, the vendored host, and the present guide mirrors | Compares through the distributed floors, or reports `provenance.guides` as `floor` after an unread guide, and exits `1`                                     | Compares through the floors and reads no guide; exits `0` for an aligned target or `1` for drift            |
| `repair`    | Declared versions and the vendored host                             | Repairs from the distributed floors and exits `1`, even when the terminal audit is aligned                                                                  | Repairs from the floors; the terminal audit decides exit `0` or `1`                                         |
| `catalog`   | Organization membership, its packuments, and the selected guides    | Refreshes guides alone on a membership outage; refuses version failure; preserves present mirrors or fills absent mirrors from the verified host; exits `1` | Is a usage error; exits `2` and writes nothing                                                              |
| `overwrite` | Everything `repair` and `catalog` read                              | Keeps completed repair and deletion work, names each floor or refused catalog step in `note`, and exits `1`                                                 | Repairs, deletes, and writes version floors; skips `catalog`, records that refusal in `note`, and exits `1` |

A fleet row is compared exactly — `^0.1.0` is stale the moment the registry serves `0.1.2` — and
that inequality alone raises `audit` to exit `1`. A foreign row is compared inside its declared
major, and each verdict is a non-blocking question: one for a floor below the highest release that
major serves, and one for a newer major the registry publishes.

### Raising the floor before a release

The floors ship inside the package, so a release carrying stale ones propagates them to every
workspace generated from it until the next release. Raise them as the opening step of a release,
while the registry is reachable:

1. Run `scaffold audit` against this repository and read its `dependencies` questions.
2. Run `scaffold repair`, or `npm update` followed by the same audit, until no question remains.
3. Run the gate chain, then bump the version and publish.

That cycle is what keeps every release shipping the registry floor read for that release, and it is what a consumer
generating a workspace with no network receives.

## Vendored data root

The inventory contracts carry these data members.

| Member                       | Contract                                                                                                                                  |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `HostInventory.surface`      | Required readonly `SurfaceCollision[]`: the verified record when `lookup` is `found`, and an empty collection otherwise.                  |
| `HostInventory.unreachable`  | Optional boolean, `true` only when the inventory request produced no HTTP response.                                                       |
| `TextReadResult.unreachable` | Optional boolean, `true` only when the request produced no HTTP response. The same member sits on `BytesReadResult`.                      |
| `HostManifest.surface`       | Required readonly `SurfaceCollision[]`, sorted by name; each collision has distinct sorted owners and is included in the manifest digest. |
| `HostStageOptions.inventory` | Optional checkout-relative inventory path. Default: `HOST_INVENTORY_PATH` (`host.json`).                                                  |
| `HostStageOptions.establish` | Optional boolean. If `true`, an absent inventory establishes the baseline; if `false`, staging refuses it. Default: `false`.              |
| `HostStageOptions.report`    | Optional callback receiving the baseline location or its absence. Default: no reporting.                                                  |
| `HostStageOptions.transfers` | Optional readonly `SurfaceTransfer[]` the stage admits. Default: `SURFACE_TRANSFERS`.                                                     |

The vendored data root is the shared file set, staged into the published package as plain data.
Staging walks `HOST_PATHS`, `CANON_PATHS`, and `REFERENCE_PATHS`, and a release ships what those
lists name.

`HOST_PATHS` is the vendored set, and a target receives a copy of each path it selects: the
licence, the harness permission file, the scaffold-owned `scripts` directory, the
shared policy register, the shared policy proof, the shared policy plugin, the shared configuration
leaf and its proof, and the byte-identical root dotfiles. The session-start hooks inside `scripts`
split by job. In a remote session one command
runs three hooks in order: the npm hook installs the highest npm in the major of the floor the
workspace's `devEngines` record declares when the container's npm is older, the dependency hook
installs the lockfile's closure, and the browser hook installs the Chromium builds the
`playwright-core` package pins when the container's browser store lacks them.
The Ollama hook invokes `scripts/ollama.sh` only when `CLAUDE_CODE_REMOTE=true`; direct invocation
remains available for live-service setup. Claude Code Cloud is Linux and has bash: SessionStart
runs that POSIX script and never a Windows wrapper. The Antigravity hook runs
`scripts/antigravity.sh` in Cloud, where it installs `agy` when absent and prints the API key or sign-in state.
What wires a bench stays in the canon, and a
session reads it at its primary root.

`scripts/ollama.sh` defaults to `http://127.0.0.1:11434` and `qwen3.5:2b-q4_K_M`. It requires Node
for native URL and JSON handling and curl for the HTTP protocol. The script accepts an HTTP or HTTPS
origin without credentials, path, query, or fragment. It reuses any reachable daemon without
requiring a local Ollama executable. It inspects the selected model through `/api/show`, pulls only
after a `404` absence response, and warms the model through a completed non-streaming `/api/chat`
request with a 30-minute keep-alive. Version readiness, pull completion, and warm completion each
require a `2xx` HTTP status; redirects and error statuses fail even when their bodies report
completion.

When an HTTP loopback endpoint is unreachable, the script may start an installed Ollama executable
in an owned POSIX process group. A failure sends that owned group `TERM`, then sends `KILL` if it
does not stop within 5 seconds; a reused daemon remains untouched. Direct reuse works from Git Bash
on Windows, but local startup there fails because Bash cannot safely terminate the Windows process
tree. Automatic installation is limited to Linux cloud or CI automation. The official installer
download follows only HTTPS redirects, must be nonempty, and runs within the remaining setup
deadline. The installer may require root or `sudo`, and its own platform prerequisites remain
authoritative. The full setup deadline is 590 seconds, including a 60-second local startup
allowance, within the hook's 600-second timeout.

Windows test helpers run the HTTP setup protocol in process. For local startup, they resolve a
regular-file Ollama executable through `@orkestrel/process` and launch it with `serve`, without
Bash. An absent executable returns exit `127` when the endpoint needs local startup; a reachable
daemon needs no executable. Windows fixture protocol tests run without an installed executable.
The native `serve` launch skips when `resolveExecutable` finds no regular-file Ollama. Fixture
setup uses an isolated PATH so an unready fixture cannot launch the host daemon. Local hooks
succeed without making requests; remote hooks run setup. Claude Code Cloud continues to invoke
`scripts/ollama.sh`.

`CANON_PATHS` is the instruction canon, staged for reading instead: the `AGENTS.md` coding contract,
the `.claude/AGENTS.md` Claude Code bridge, the `.gemini/GEMINI.md` Antigravity bridge, the `.agents/orchestration.md` agent-operation contract,
the rules under `.claude/rules/` and `.cursor/rules/`, the skills under `.agents/skills/` and
`.claude/skills/`, the templates under `.agents/templates/`, the transport contracts under
`.agents/transports/`, the platform pages under `.agents/platforms/`, the agent roles under `.claude/agents/`, `.codex/agents/`, and `.gemini/agents/`, the
`.codex/config.toml` bench configuration, and the `.mcp.json`, `.cursor/mcp.json`, and `.gemini/mcp_config.json` server
registrations. A release stages every one of them, and a target receives a copy only where the plan
claims the path. At the `AGENTS.md` destination it receives the pointer: different content at the
same path, planned as this package's own template content. At `CATALOG_AGENT_PATH` it receives the
staged bytes themselves, because the `catalog` verb refuses a target that lacks the file. For each
name in `TARGET_SKILL_NAMES` it receives the skill pointer set: the `.claude/skills/<name>/SKILL.md`
bridge and the `.agents/skills/<name>/agents/openai.yaml` sidecar as staged bytes, and at
`.agents/skills/<name>/SKILL.md` a pointer that hydration derives from the staged canonical skill. A
blueprint carrying the `skills` fact ships its own skill canon and receives no pointer set.
Everywhere else in the canon a target holds nothing, and a reader reaches the contracts from a
scaffold checkout sitting beside the repository, or from the
`node_modules/@orkestrel/scaffold/dist/host/` root inside the installed package, which is what the
`AGENTS.md` pointer scaffold plans into a target names.

`REFERENCE_PATHS` is the fleet's guides, staged for reading like the canon and owned like neither
of the other lists. It holds the `guides` directory, so a release stages this repository's mirror of
every published `@orkestrel` guide beside `guides/scaffold.md` itself, each at
`dist/host/guides/<name>.md` inside the installed package. Reference membership grants a target
nothing: it is neither an ownership claim the verbs write and compare, nor canon membership
`isCanonPath` reports. What a target holds at a guide path comes from a claim made elsewhere.
`blueprintToHostArtifacts` claims the mirrors named by `SEED_GUIDE_PATHS`, which is the
seed a generated workspace starts from, and `selectHostPaths` drops the workspace's own guide from
that claim, because that file is the workspace's own product. Every other guide reaches a target
through `catalog`, which fetches the live file and falls back to the staged copy. Baselines states
that fallback.

The hosted set is also what the fleet's name-ownership gate reads. `readSurfaceCollisions` reads
each staged guide's `## Surface` names and reports every bare name distinct guides claim.
`readSurfaceCollisions` requires `@orkestrel/guide` in the server module's resolution path;
Scaffold declares it only for development and reports `ScaffoldError('TARGET', …)` when it
cannot load that module. `stageHost` compares the reading against the baseline during staging.
Staging and the
`surface` rule in Ownership and drift therefore answer from one population.

`HOST_PATHS`, `CANON_PATHS`, and `REFERENCE_PATHS` are disjoint by prefix in every direction: no
member of one equals or sits beneath a member of another. Staging depends on that, because the walk
covers the union and a
path it discovers twice claims one storage name twice, which refuses the stage. `isCanonPath` is the
one reading of canon membership, matching a member and anything beneath a member that is a directory,
so staging, the live overlay, and the executable's fetch list never disagree about what a path is.
Membership says where a path's bytes are staged, not whether a plan claims it:
`blueprintToHostArtifacts` appends `CATALOG_AGENT_PATH` to what `HOST_PATHS` selects rather than
listing it there, and claims the seed guide mirrors the same way, which is what keeps each file
planned without putting a canon or reference path in the vendored list.

The `host.json` file at the repository root is the committed live inventory. Each entry carries the
SHA-256 digest of its file content, and the inventory carries a membership digest over its declared
paths and file digests. Run `npm run build:inventory` whenever a vendored byte or path changes; the
`config` project refuses a stale inventory. Run that gate against a quiescent checkout: its fresh and
committed reads cannot distinguish stale data from a source edit made while the gate runs.

The installed release fixes which paths a target owns. A live inventory can update bytes only for
those paths; it can neither introduce a path nor delete one. A path added upstream is invisible
until a release adds it to the installed manifest. Remove a vendored path in the same change that
ships the release which removes it from that manifest.

Moving a path from `HOST_PATHS` to `CANON_PATHS` is not that removal. The path stays staged, stays in
the installed manifest, and keeps being published; what changes is that no host artifact claims it. A
target generated before the move still holds the copy it received, and that copy sits at a path the
plan does not own, so `audit` reports it `foreign` and exits `1`. `overwrite` deletes it in the run
that repairs the pointers — one candidate list and one transaction, whether the file is a stray
beneath a vendored directory or a superseded copy inside the canon. Membership decides that, never
byte identity: a copy a release behind no longer matches the bytes the canon stages, and matching
bytes is exactly how such a copy would be spared.

At the default `UpstreamOptions.retries` value, an aligned target spends one request on `host.json`,
and each installed path whose live digest differs from the target adds one request for its bytes. A
positive `retries` value can repeat a request after a transport fault. Raw-host propagation lag after
a commit is a property of the content host. Scaffold neither creates that lag nor presents a stale
response as fresher than the host served it.

A canon destination costs no request. The fetch list drops every canon destination and `filesToHost`
keeps the installed floor bytes for each one, claimed or not. The rule covers the destinations a
plan does claim as well: the `AGENTS.md` pointer is written from this package's own templates, the
catalog agent file is claimed by presence, and the skill pointer set reads the installed floor
bytes, so no byte a target holds is taken from a fetched canon path. A fill carrying no row for a
canon path is complete rather than spoiled, which is what lets one `Host` carry live bytes beside
floor bytes without mixing baselines within a surface.

`.claude/settings.json` is in that set, and the artifact planned for it is content-owned. `repair`
and `overwrite` restore its bytes, so an edit made to it inside a target is reverted at the next
visit and reported as drift until then. Put an operator grant in `.claude/settings.local.json`
instead. That path is outside `HOST_PATHS` and matches the vendoring deny-list
`matchesSensitivePath` reads, so `stageHost` never copies it into a host root and no plan carries
it. The staged `.claude/settings.json` sets `CLAUDE_CODE_SUBAGENT_MODEL` to `sonnet` in its `env`
object: the model a Claude Code subagent runs on when no role frontmatter and no dispatch assigns
one; `.claude/AGENTS.md` § Models owns the rule.

`stageHost` fills the root from a real checkout at build time:

```ts
import { stageHost } from '@orkestrel/scaffold/server'

stageHost(process.cwd(), 'dist/host') // one HostManifestEntry per file staged
```

Each staged path is copied to a storage name, and every dot that opens a segment comes off,
because npm's own ignore rules would drop a leading-dot entry from the tarball. A dotted file at the
root moves under `dotfiles/` so it cannot collide with an undotted sibling. `manifest.json` is
written last and declares the whole membership: one entry per file with a digest computed from the
staged destination after its copy, the sorted directory inventory, the sorted `surface` collision
collection, and a SHA-256 digest over that membership.
The membership digest detects an edit that did not update the manifest, and the directory inventory
makes a declared empty directory survive a file walk.

The pointer reads that spelling back. The installed branch of a target's `AGENTS.md` names the
`node_modules/@orkestrel/scaffold/dist/host/AGENTS.md` file, the
`node_modules/@orkestrel/scaffold/dist/host/agents/orchestration.md` file, and the
`node_modules/@orkestrel/scaffold/dist/host/claude/rules/` directory, which are where the dot-stripped
storage names of `AGENTS.md`, `.agents/orchestration.md`, and `.claude/rules/` land. A reader
following a canon path through the installed package types the storage spelling, not the repository
one.

A missing staged path is refused rather than staged around, and the refusal names every missing
path at once. That is why `guides/scaffold.md` — this file — must exist before `npm run build`
completes.

The stage reads the guides it discovered and refuses on what it finds there, failing the build that
produced the fault rather than a consumer's terminal. Every package the catalog table lists must
have a staged guide, because a row whose guide never shipped is a row the offline floor and the
`surface` rule cannot answer for. The copied guides must also carry no Surface collision the
committed inventory does not already record: `stageHost` reads the baseline through
`readSurfaceBaseline` before the build rewrites the inventory, and refuses a name whose staged
owner set differs from the inventory — absent from the record, or not a subset of its recorded
owners — which is what stops a release from widening the set of names more than one package claims.
`HostStageOptions.transfers` declares the transfers, and its default is `SURFACE_TRANSFERS`. A
declared transfer that another staged guide claims admits exactly its keeper beside the
recorded owners, or beside the one owner of a name the record lacks, and the stage records that
keeper whether or not its guide is mirrored; any other added owner is still refused. A transfer
whose keeper alone claims the name is spent, and the stage refuses it with `TARGET`, naming the
name, the keeper, and the item to remove from `SURFACE_TRANSFERS`. A transfer that no staged guide
claims stays inert.
A collision the baseline records and the stage no longer produces, or whose staged owners are a
narrower subset of the recorded set, is accepted, so closing one needs no separate step. `HostStageOptions.inventory` selects the
checkout-relative inventory path, defaulting to `HOST_INVENTORY_PATH` (`host.json`).
`HostStageOptions.report` receives the baseline location or its absence; its default reports
nothing. The `build:host` script passes a sink that writes the report to standard error.
An absent inventory refuses staging unless `HostStageOptions.establish` is `true`. Use that
option to bootstrap a fresh checkout deliberately. An inventory whose `surface` is missing,
malformed, or at odds with its digest is refused even during bootstrap.

`npm run build` is the release path, and it passes none of `HostStageOptions.inventory`,
`HostStageOptions.establish`, and `HostStageOptions.transfers`, so it admits the transfers in
`SURFACE_TRANSFERS`. Its `build:host` step stages
`dist/host`, and its `build:inventory` step stages a temporary root and writes the manifest that
run produced to `host.json`; each reads the committed inventory at the default path, refuses an
absent one, and compares the staged collisions against what that inventory records. Deleting
`host.json` therefore makes the release refuse rather than record a fresh baseline, and the
inventory a release writes is what the checkout committed minus the collisions the stage no longer
produces. `HostStageOptions.inventory` and `HostStageOptions.establish` are the package's own
routes past that refusal: a caller can stage against another checkout-relative record or establish
a fresh one, and `computeManifestDigest` makes such a record self-consistent. Neither route changes
what a release reads until that record is committed as `host.json`, so review reads a widened or
re-established baseline as a diff of that file.

The `Materializer` reads the root once, at construction, and cross-checks the manifest against the
files actually stored. It defaults to the root inside the installed package, resolved from the
module's own location rather than from the caller's working directory. `--from` points it somewhere
else. A root carrying no manifest at all is read as a raw checkout, and artifact paths map onto it
one to one.

### Integrity

HTTPS supplies Transport Layer Security (TLS) for each fetched response, and the reader applies its
per-response and per-call byte budgets before it accepts content. It carries each fetched vendored
response's decoded content as hexadecimal before any character decoding and verifies that content
against the digest in `host.json`, then verifies the inventory against its membership digest.
Transport encoding is transparent and does not enter the comparison. The path never character-
decodes and re-encodes the content.

This posture supplies integrity, not authenticity. Anyone who can serve the files can also
serve a matching inventory. The residual is direct: fetched bytes govern agent behavior in a target
that has no release gate. Run `audit` to preview the change, use the `--offline` option to pin the
distributed floors, and keep operator grants in `.claude/settings.local.json`; scaffold does not
read or write that file.

## Generated workspace

The generated factories name unnamed browser instances after merging the caller's override, using
the merged project label and browser. An override setting the label to `widgets` produces
`widgets (chromium)`, including for an instance added by the override. Explicit instance names stay
unchanged. Vue and journey factories discard inherited instance names before applying their own
labels. Vitest reports the same names when a wrapper runs alone and when the root registers it.

A workspace's file set is a function of its axes, its structural facts, and its extensions.
Nothing is fixed except the manifest.

- One computed artifact: `package.json`, with the entry points, `exports` map, scripts, and
  development dependencies its selection implies. In publishing workspaces, the emitted `prepack`
  script runs `npm run build` so a publish rebuilds `dist/` and cannot ship a stale artifact; the
  hook is publish-time only, and every generated distribution proof passes
  `--ignore-scripts` to `npm pack` so a suite never re-runs the build it already gates.
- One template artifact per configuration file the selection needs: the root `tsconfig.json` and
  `vite.config.ts`, plus a Vite config and a scoped TypeScript config per selected environment and
  for `bin` when it lists a module. The root `tsconfig.json` maps the `@src` and `@app` aliases the selection
  reaches, and beside them the workspace's own published specifiers — `@orkestrel/<name>` and one
  `@orkestrel/<name>/<environment>` entry per environment subpath the `exports` map publishes —
  each to its source entry. A `src/bin` module's subpath and each sheet subpath map no entry. Without them the workspace's own name resolves through that `exports` map to
  `dist/`, and `npm run check` would wait on `npm run build`. Every subpath is written before the
  bare specifier, because `vite.config.ts` derives its `alias` record from these entries in order and
  a bare specifier also matches its own subpaths. An `app` environment publishes nothing and maps no
  such entry. Browser and Vue scoped configurations exclude Node globals. Browser setup helpers
  read CDP sessions as `unknown` and guard the members they use.
- One template artifact, `configs/browsers.ts`, for a workspace selecting `browser` on either
  environment axis or in its setup runtime list.
  It resolves the Chromium the Playwright provider launches, and the root `vite.config.ts` calls it
  once into `browserOptions` and passes that to every `playwright()` provider it configures. Beside
  it, the root configuration resolves one `screenshots` directory, `tmp/captures/screenshots` under
  the workspace root, and every factory that configures a `playwright()` provider passes it as
  `test.browser.screenshotDirectory`, so a `page.screenshot()` capture lands there rather than in a
  `__screenshots__` directory beside its test file. Vitest writes a failure screenshot into its
  attachments directory, `.vitest/attachments` at the workspace root. The
  precedence is `PLAYWRIGHT_EXECUTABLE_PATH`, `PLAYWRIGHT_WS_ENDPOINT`, `PLAYWRIGHT_CHANNEL`, the
  managed Playwright Chromium, the container's bundled Chromium, a verified system channel, then the
  platform default. Set `PLAYWRIGHT_SCROLLBARS=classic` only for runs that measure scrollbar
  compensation, never for a standing gate. Every Chromium launch in that run omits Playwright's
  `--hide-scrollbars` default argument so classic scrollbars can take layout space in every case.
  An empty or unset value preserves the launch defaults; any other value throws an `Error`.
  Pairing `classic` with `PLAYWRIGHT_WS_ENDPOINT` throws an `Error`, even with an executable
  override, because the server owns the launch. Set `PLAYWRIGHT_ADAPTER=software` only for a run on
  a host with no WebGPU adapter, never for a standing gate that must read a hardware adapter. Every
  Chromium launch in that run adds the `--enable-unsafe-webgpu` and
  `--use-webgpu-adapter=swiftshader` arguments. The arguments select a software adapter, so the run
  proves nothing about a hardware adapter. An empty or unset value preserves the launch defaults;
  any other value throws an `Error`. Pairing `software` with `PLAYWRIGHT_WS_ENDPOINT` throws an
  `Error`, even with an executable override, because the server owns the launch. On a Linux x64 host
  with no GPU, Chromium 159.0.8154.6 returned no adapter without the arguments and a SwiftShader
  fallback adapter with them (read on 2026-12-22). Every resolved managed path names the full Chromium
  executable so headless launches retain browser permissions. A pinned revision that is not installed
  falls through to a `chromium` alias or a sibling `chromium-*` revision under the same browsers
  directory, because a managed container ships one usable build for many Playwright versions.
  It is its own file rather than a block in the
  vendored `configs/helpers.ts`, which every workspace receives byte-identical while only a browser
  selection declares the `playwright` this module imports.
- One template artifact, `configs/commands.ts`, for every workspace that receives
  `configs/browsers.ts`. It exports one frozen `commands` record, empty in the seed, and every root
  factory that configures a `playwright()` provider passes that record to Vitest as
  `test.browser.commands`. `appVue` and each `journey:<variant>` project keep it through the
  browser configuration they spread. Scaffold claims the file by presence, so `repair` and
  `overwrite` write the seed into a target that lacks it and keep the commands you register.

The root configuration bundles `configs/commands.ts` into every configuration load, builds
included, and the bundle resolves no workspace alias. A native import of `src/server/index.ts`
from a command body fails with `ERR_MODULE_NOT_FOUND` on that module's own `@src/core` import.
Import only a `node:` module or a package the manifest declares in `dependencies` or
`devDependencies` at the top of the file. Load workspace source inside the command body through
`context.project.vitest.import`, which runs on the root Vite server and its `resolve.alias`, and
narrow the module it returns as `unknown`. The following module registers a `greeting` command
that returns the `message` export of `src/server/index.ts`:

```ts
import type { BrowserCommandContext, BrowserConfigOptions } from 'vitest/node'
import { fileURLToPath } from 'node:url'

const SERVER_ENTRY = fileURLToPath(new URL('../src/server/index.ts', import.meta.url))

export const commands: Readonly<NonNullable<BrowserConfigOptions['commands']>> = Object.freeze({
	greeting: async (context: BrowserCommandContext): Promise<string | undefined> => {
		const loaded = await context.project.vitest.import<unknown>(SERVER_ENTRY)
		if (typeof loaded !== 'object' || loaded === null || !('message' in loaded)) return undefined
		return typeof loaded.message === 'string' ? loaded.message : undefined
	},
})
```

- One template artifact per source and test file the selection needs: an `index.ts` barrel per
  selected environment, `main.ts` and `index.html` for an application browser, `tests/setup.ts`
  plus the host setup modules the selection reaches, and one entry test per axis project. An
  integration selection also emits a birth-owned `tests/integration.test.ts` seed that imports each
  selected public barrel and records its initial empty exports for the consumer to replace with an
  observable cross-environment flow.
- One set of template artifacts per sheet face, and one for the themes target: the birth-owned
  seed, the content-owned wrappers, and the birth-owned entry proof. Surfaces and extensions lists
  each path.
- One set of template artifacts per axis the `vue` extension occupies, and one birth-owned arrival
  journey per application of a journey workspace. Surfaces and extensions lists each face.
- Two template artifacts for a workspace publishing any `src` environment or sheet face: the
  packed-package proof `tests/distribution.test.ts` and its harness `tests/setupDistribution.ts`.
  The proof is claimed by presence rather than birth, so a workspace that replaces it keeps its
  replacement. The harness is claimed by content, so `repair` restores its planned bytes. The
  harness's suite stages its consumer when the proof's `beforeAll` hook starts it; listing the
  project creates no distribution staging directory. The proof registers the harness's case table,
  including the installed source-map scan, the declaration-copy scan, and the manifest fixed point
  under `npm pkg fix`. The source-map scan reads each output's `sourceMappingURL` map, including
  inline data maps, or its sibling map when the comment is absent. Relative map references resolve
  at the output; relative sources and roots resolve at the map, and file URLs become host paths.
  The scan reports sibling sources or a map with no source of its own environment. The declaration scan reads
  top-level declared names, including unexported names, groups declaration formats by face, and
  refuses a roll-up declaring no names when its workspace source entry exports names. A built
  JavaScript output holding code requires its own readable source map. An empty publication passes each scan with
  its reason: no built face holds code, or no source entry exports names. A single declaration
  face passes the copy check after its required-content check. The manifest check runs npm on a
  scratch copy and reports each changed top-level key. A published browser environment adds the
  real-browser stage to both: the harness bundles the installed package with the workspace's own
  `configs/browsers.ts` resolution, serves the bundle over a loopback server, and drives it in
  Playwright Chromium, and the proof registers that stage through `checkDistributionBrowser`.
- One template artifact each for `README.md` and `guides/README.md`.
- One template artifact for `AGENTS.md`. It is a pointer rather than a contract:
  `AGENTS.md` names the coding contract, the orchestration contract, the rules, the skills, and the
  `.claude/AGENTS.md` Claude Code bridge, and resolves each against a sibling scaffold checkout or
  the installed package. It imports nothing, because an `@path` import inlines the imported file
  into every context that loads it. No `CLAUDE.md` is planned: Claude Code reads `AGENTS.md`
  directly, and a `CLAUDE.md` beside it stops that reading, so the path stays canon with no
  claimant, a copy a target still holds reports `foreign`, and `overwrite` deletes it. Scaffold
  owns the pointer's bytes, so a release that moves the wording moves every target's copy at its
  next `repair`.
- One host artifact per vendored path the workspace selects. A vendored directory is one planned
  path that expands into the files the data root stores beneath it.
- Three host artifacts for each name in `TARGET_SKILL_NAMES`, unless the blueprint carries the
  `skills` fact: the Claude bridge and the Codex sidecar as copies of the staged bytes, and the
  `SKILL.md` pointer, which carries the canonical frontmatter over a body that names the canonical
  skill and how to run its scripts from the installed package. A script runs from its built `.js`
  twin under `node_modules/@orkestrel/scaffold/dist/agents/skills/<skill>/scripts/`, because Node
  refuses to strip types for a file under `node_modules`.

Every generated manifest declares the toolchain it is gated on. The `engines.node` field carries
the blueprint's `engines` value, which defaults to the `>=22.18.0` range. The
`devEngines.packageManager` record names npm at the `>=11.6.0` range with its `onFail` key set to
the `error` value, and no blueprint field varies that record. An npm at 10.9.0 or later reads that
record. Such an npm earlier than 11.6.0 refuses the `npm install` command in a generated workspace
with the `EBADDEVENGINES` code, before resolving the dependency graph.
npm 10.9.7 refuses an `npm run` command in such a workspace with the same code. The releases
measured earlier than 10.9.0, npm 10.5.0 and npm 10.8.3, ignore the record and fail inside
dependency resolution instead. Every Node release at 22.18.0 or later bundles an npm at 10.9.0 or
later. A generated workspace on Node 22.18.0 or later therefore meets an npm that ignores the record
only under an npm other than the bundled one. Run a generated workspace on npm 11.6.0 or later:
every release from 10.9.0 up to 11.6.0 refuses it, and 11.6.0 installs it. Read the ambient
version with the `npm --version` command. Raise it with the `npm install --global npm@11.6.0`
command before the first install; that command installs an npm that reports
11.6.0. The npm readings come from a Linux host on Node 22.22.2, on 2026-09-13, and the bundled
versions come from the Node release index read that day.

A workspace publishing a `src` environment rolls each published face's declarations up from that
face's own Vite config. The seeded config calls `declarationRollup` from the vendored
`configs/helpers.ts`, which runs the workspace's own compiler as a command —
`--declaration --emitDeclarationOnly` into a scratch directory outside the tree — and hands the
emitted entry declaration to API Extractor, which rolls the face into the one `index.d.ts` beside
its bundle. The extractor analyses with the compiler engine it bundles rather than the one the
workspace installs, so a publishing workspace declares `@microsoft/api-extractor` and imports no
compiler API of its own. The browser and server faces pass `rewriteCoreSpecifier`: the compiler
emits the `@src/core` specifier unrewritten and the extractor keeps it external, so the rewrite
replaces it with the workspace's own published name and a consumer of the packed face reaches core
through the root export the tarball declares. The seeded `bin` config rolls up each module its
`entries` list names, every `src/bin` module but `main`, because an executable ships no
declarations. It passes `rewriteSourceSpecifier`, which replaces each `@src/<environment>` with
`../src/<environment>/index.js`, so `dist/bin/<name>.d.ts` reads the environment's declarations at
the path `dist/bin/<name>.js` imports. Each roll-up takes its entry's name, so a face ships
`index.d.ts` and a `reporter` module ships `reporter.d.ts`.

`planToSummary` reports the tally rather than a number written down here:

```ts
import { Compiler, createBlueprint, planToSummary } from '@orkestrel/scaffold'

const compiler = new Compiler()
const scaffolding = compiler.compile(createBlueprint('router', { src: ['core', 'server'] }))
const summary = scaffolding.plan === undefined ? undefined : planToSummary(scaffolding.plan)

summary?.host // vendored artifacts
summary?.template // filled artifacts
summary?.computed // the manifest
compiler.destroy()
```

## Library

The entry points split by host. `@orkestrel/scaffold` is host-independent: it compiles, gates,
and compares, and it touches neither the filesystem nor the network.
`@orkestrel/scaffold/server` is Node-only and holds everything that does.

Compare a plan against bytes a caller already read:

```ts
import type { Blueprint, Snapshot } from '@orkestrel/scaffold'
import { Compiler } from '@orkestrel/scaffold'

declare const blueprint: Blueprint
declare const current: Snapshot

const compiler = new Compiler()
const audit = compiler.audit(blueprint, current)

audit.findings.filter(({ drift }) => drift !== 'aligned')
compiler.destroy()
```

Write a compiled plan into a real directory:

```ts
import type { Plan } from '@orkestrel/scaffold'
import { Materializer } from '@orkestrel/scaffold/server'

declare const plan: Plan

const materializer = new Materializer({ host: './dist/host' })
const result = materializer.materialize(plan, './packages/router')

result.written // every path created
materializer.destroy()
```

When a `Materializer` uses a value `Host`, each mutating call stages the host under a private
`#fill` root in the operating system's temporary directory and removes that root in a `finally`
block. A process killed during the mutation can leave the temporary root behind.

`resolveContainedPath` refuses a path whose text resolves outside the root, a physical link out of
the root, and a dangling link whose raw target contains a `..` segment. It returns the lexical join
of `root` and `path` — an absolute path under `root` — after checking the namespace, not an open
filesystem handle. Its shipped example tests that answer's suffix rather than printing the whole
path. Its contract therefore excludes a concurrent rename or link swap during the check or before
the caller finishes using that path. A caller that admits untrusted concurrent namespace mutation
needs a handle-bound operation instead.

`resolveRealPath` answers the caller's own text collapsed lexically, then resolved through every link
in what survives that collapse. A `..` the caller wrote cancels the segment before it as text, so
`<root>/hop/..` answers `<root>` even where `hop` links elsewhere, rather than the directory holding
what `hop` points at. The collapse only ever shortens the path, so nothing reaches outside it this
way; the answer is a lexical location resolved through links, not a physical one.

Read the registry and the repository host:

```ts
import { Upstream } from '@orkestrel/scaffold/server'

const upstream = new Upstream({ registry: { timeout: 5_000 } })
const releases = await upstream.lookup([{ name: '@orkestrel/emitter', range: '^0.0.5' }])

releases.filter((release) => release.lookup === 'found')
upstream.destroy()
```

Every request is unauthenticated, follows no redirect, and is bounded twice: `limit` refuses one
oversized answer and `budget` refuses many small ones. A read that lands exactly on the budget is
accepted, and the call's next read is refused before it is requested. A per-package failure is collected as a
verdict carrying its cause rather than thrown, so one unreachable package never costs the caller the
rest of the answer. The organization package list is the exception, because without it there is no
fleet to report.

A found verdict carries the highest eligible version the declared range admits. `lookup` reads the
packument's version map and selects across it before any collection bound can truncate the map. A
version whose entry carries a non-empty string `deprecated` field is never eligible, under any range;
an empty string, `false`, and an absent field do not mark a version deprecated.

When `dist-tags.latest` reads as a version, it caps a range of `*` and every range in its own major,
so a release published above the tag is not selected. A range on another major is not capped: with
`latest` at `6.0.0` or at `4.2.0`, `^5` reads the top of major 5.

A map that holds an admitted version but no eligible one reads `unmatched`, with a note naming that
cause, and never falls back to the tag. A missing map, or a map that holds no admitted version, falls
back to the `latest` tag only when the range admits that tag.

Each bound counts decoded bytes, and a version lookup asks the registry for the abbreviated
packument — `dist-tags` and a trimmed version map, rather than the full per-version metadata no
verdict reads. That is the smallest form the registry publishes. The default response limit is
`MAX_REGISTRY_BYTES`, and the default call budget is `MAX_TOTAL_REGISTRY_BYTES`. A package that
passes the response limit comes back as a `failed` verdict naming the limit, which is this reader's
bound and not a statement about the package.

A status that carries no representation — a `204` or a `205` — is a `failed` verdict naming the
status, never a `found` answer holding no bytes. A genuinely empty file arrives as a `200` and does
read as found.

Stage and swap a set of files yourself:

```ts
import { WriteTransaction } from '@orkestrel/scaffold/server'

const transaction = new WriteTransaction('./packages/router', ['AGENTS.md'])
try {
	transaction.write('AGENTS.md', '# Agents\n')
	transaction.commit() // ['AGENTS.md']
} finally {
	transaction.discard()
}
```

A transaction owns a private root beside the target on the same volume, so every promotion is a
rename rather than a copy. A failure part way through commit restores every destination it already
promoted and removes every directory it created. No destination ever receives half-written bytes.
It is not a journal: a process killed between promotions leaves a mixed target.
Directory anchors capture native bigint device and inode values without numeric rounding.
The transaction binds each directory's location rather than its lifetime, so an ancestor swapped
for another path, a file, a symlink, or nothing is refused, and one deleted and recreated in place
may not be.

Narrow a refusal by its code:

```ts
import { isScaffoldError, ScaffoldError } from '@orkestrel/scaffold'

try {
	throw new ScaffoldError('TARGET', 'The target carries no readable manifest.')
} catch (error) {
	if (isScaffoldError(error)) error.code // 'TARGET'
}
```

`INVALID` is off-contract input, `BLOCKED` is a refused blueprint, `DESTROYED` is a call after an
entity's teardown, `TARGET` is a destination that is not what the caller's observation said it was,
`WRITE` is a mutation that could not be completed, and `FETCH` is an upstream read that produced no
answer.

`BLOCKED` covers every refusal a blueprint can meet, because they are one fact — this blueprint will
not be built — and the questions say which. The compiler answers its refusal rather than throwing it:
the gate fails closed and records `BLOCKED` on its stage, so a caller reads that refusal from the
value it asked for. A verb that creates a workspace throws it, because it chose the shape and has
nothing to hand back. A blocking question closed the gate; a non-blocking one is a shape the package
can describe and declines to create.

The compiler, the materializer, and the upstream reader each publish an emitter; `WriteTransaction`
publishes none and reports through its `phase` getter (`'open'`, `'committed'`, `'reverted'`, or
`'discarded'`), its `open` flag, its return values, and its thrown errors. The compiler emits
`compile`, `audit`, `block`, `error`, and `destroy`; the materializer emits `write`, `remove`,
`finish`, `error`, and `destroy`; the upstream reader emits `release`, `mirror`, `file`, `error`,
and `destroy`. Every error raised after construction is emitted on `error` immediately before it is
thrown, so an observer sees a refusal even where the caller catches it; a constructor refusal
precedes the emitter and is thrown alone.

## Limits

What a reader will look for and not find.

**Guide parity has a bounded reach.** [`tests/guides.test.ts`](../tests/guides.test.ts) proves that
the Surface tables match the core and server barrels in each direction, the method tables match the
behavioral declarations, relative links resolve, and named imports in TypeScript fences resolve. It
does not resolve arbitrary backticked prose spans or typecheck a whole fence. The same suite keeps
the command reference aligned with the executable and executes the transcribed pure examples for
blueprint defaults, compile refusal, error-code narrowing, extension parsing, and the styles-only
export map. It also drives the marker, creation, advisory, styles-surface, Vue-face, showcase,
stamp, journey, setup-seed, external-resolution, and migration-guard claims of Surfaces and
extensions through the compilers, the vendored `configs/helpers.ts`, scratch trees, and the
executable. The page stamp is driven on page text, so no showcase build runs there; the scratch
adopter in `tests/distribution.test.ts` runs the builds. Other trailing comments remain guide
claims rather than build answers. The verdicts that are measured are the ones a consumer hovers:
[`tests/distribution.test.ts`](../tests/distribution.test.ts) drives every `@example` the built
declarations print against the installed package, scores each verdict it can read as a value, and
names exactly the ones it cannot. Executing the remaining fences would require fixtures for each
ambient value plus isolated filesystem and network drivers for the mutating examples; adding those
drivers is separate test capability rather than name-resolution parity.

**The library does not enforce the creating verb's policy.** `new` refuses a blueprint carrying any
question, and `materialize` writes any plan into any vacant target. The Compile section states the
rule a library caller applies in its place.

**A file a target keeps at a canon path never reports clean.** `overwrite` deletes a superseded
instruction copy in the run that repairs the pointers, and it deletes only what git tracks, from a
tree carrying no uncommitted work. An untracked copy is left standing, and a git-ignored one sits
outside the dirty reading as well, so a target can carry its own file at a canon path through every
visit. The audit reads canon membership by path, so such a copy stays a `foreign` finding and that
target exits `1` on every run. `repair` never closes it either: that verb writes the planned paths a
target is missing or has let drift and deletes nothing, so it restores the `AGENTS.md` pointer and
the skill pointer set and leaves every other copy where it is; a `CLAUDE.md` a target still holds is
a `foreign` finding the same way, and `overwrite` deletes it. A maintainer who wants a local MCP
server registration keeps it outside the repository, in the harness's own local or user scope,
rather than at `.mcp.json`, where the file is drift whoever wrote it.

**`overwrite` takes only the wrappers scaffold can name.** When an environment leaves a target, the
audit reports each wrapper the `listWrapperPaths` function names and the plan no longer claims as
`foreign`, and `overwrite` deletes a tracked one. A named styles extension's wrappers sit outside
that population because their names form an open set, so `configs/src/vite.print.config.ts` stays
after `src/print` leaves, with no finding; delete it by hand. Any other file under `configs/src` or
`configs/app` is yours and draws no finding. A journey wrapper leaves with `app/browser`, and `git show`
returns a committed variant list. `--dirty` waives the refusal for the whole tree, so an uncommitted
edit to a tracked wrapper is lost with the file. A target whose last environment has left compiles
no plan, so `overwrite` removes nothing from it.

**A target holds no dispatchable role beyond the catalog agent.** The canon is staged for reading,
so a target receives the `AGENTS.md` pointer, `.claude/agents/orkestrel.md`, and the skill pointer
set for each canonical skill `TARGET_SKILL_NAMES` lists: the Claude bridge, the Codex sidecar,
and a pointer that names the canonical skill, all content-owned and restored by `repair`. It
receives no other agent role, no bench configuration, and no MCP registration. A harness running in
a target loads none of those from `node_modules` either, so a role, a bench, or a server that target
needs is defined in the harness's own local or user scope — the seam the preceding registration
entry already names. `TARGET_SKILL_NAMES` names every canonical skill, so a target reaches each one
through its pointer set and runs its scripts from their built twins, and a blueprint carrying the
`skills` fact ships its own skill canon and receives no pointer set. A session that dispatches a
role the target's harness scope does not define starts on scaffold, where
`.agents/orchestration.md` and the role files sit, and attaches the target it is working on.

**`isPath` does not prove host portability.** It proves bounded target-relative syntax and rejects
traversal, separators, controls, and reserved syntax characters. It deliberately admits host-specific
segment spellings such as a Windows device name, a trailing dot or space, and a segment beyond a
filesystem's byte ceiling. The compiler emits none of those names. A caller-supplied plan may carry
one, and the writer reports the host's refusal rather than treating logical path syntax as a promise
that every filesystem can create it. `isFilesystemPath` is the separate server guard for target and
vendored-root locations on the host. Both `/` and `\` are separators to every reading in this
package, on every host, including the server's reading of a raw symbolic-link target. A POSIX
filename that legally contains a backslash — `weird\..\name` — is therefore refused as three
segments rather than admitted as one name. That is one separator law with a conservative side, not a
host-dependent second one.

**A face missing one of its markers reads as absent.** Derivation reads a sheet face only from its
complete marker set: `src/styles/index.scss` for the base face, both themes files for the themes
target, and both `index.scss` and `sheet.ts` for a styles extension. A face that lost one of them
reads as no face at all, so the plan carries none of its artifacts, `repair` restores none of them,
and the regenerated root configuration registers no project for it. Restore the missing marker by
hand, then run `repair`.

**A fleet target holding Vue code under `app/browser` cannot repair.** On 2026-09-30 the
`elements`, `mailbox`, and `roughnotes` checkouts each held `.vue` files under
`app/browser`, read by a recursive count in each local checkout. The migration guard refuses
`repair` and `overwrite` in each of them until its components move to `app/vue`, so each moves them
in its own change before it adopts the release that carries the guard.

**No host path is normalized before it is guarded.** `isFilesystemPath` refuses an empty segment, so
`packages//router` is off contract. A trailing separator does not produce one: it terminates a
directory rather than opening a segment, and every Node path API reads `./packages/router/` and
`./packages/router` as one location, so both are admitted. Every server entry point and the
`--target` option guard the text they were handed and resolve it afterwards, so a directory taken
from a shell completion arrives carrying the separator the shell appended and names the directory it
appears to name.

**A generated workspace has empty barrels and no starter entity.** Every emitted `index.ts` exports
nothing. This is deliberate: a generated sample entity is repeatedly mistaken for real
implementation. What a consumer does first is write the module's `types.ts`, then the
implementation that conforms to it, then export both from the barrel — the order `AGENTS.md` fixes.

**Scaffold generates the distribution proof and refuses to generate every other one.** The subject
is what separates them, and it is the whole rule. Generating a file is not the same as writing one:
scaffold also writes `tests/policy.test.ts` and `tests/config.test.ts` into a target, byte for byte
from the shared file set, and the distribution proof is the one it derives from the workspace it is
writing into. A seed is not generation either: scaffold writes `tests/setupGlobal.test.ts` and each
arrival journey at creation, as birth-owned template bytes that prove the modules and applications
it seeds beside them. After creation those files are the
workspace's, so no verb compares or restores them.

A distribution proof's every assertion derives from the artifact the workspace installs: the
`exports` map the packed tarball declares, the built declarations beside it, and the module objects
a Node import, a CommonJS require, and a real browser hand back from that installed tree. Nothing
there has to be named, so one generated file measures every publishing workspace, and it stays true
as that workspace's published surface moves.

A guide, conformance, real-tree, live-service, or authored setup proof asserts something scaffold
cannot read: the API a guide fence claims, the official runner a conformance check measures against,
the laws a package states about its own tree, the service a live proof drives, and what a setup
module does. That subject is what no generated file can reach, and
the claim here is about the subject rather than about every property those files have. A structural
property of the same files can be derivable — whether each root `tests/setup*.ts` module is
reachable from the root configuration is one — and a file asserting it would still leave the
module's behavior unmeasured. A generated file there would read as a proof while measuring nothing,
which is worse than an absent one. So the file a consumer writes is what selects each of those
projects. Scaffold also seeds proofs for its own setup modules, as Root setup mirror describes.

Registration follows the same split. Scaffold registers `conformance`, `tree`, `studies`, and
each `service:<service>` project when their structural facts are set, and registers `distribution` whenever the workspace
publishes at least one `src` environment or sheet face. In a publishing workspace, `distribution`
and each service project run from `prepublishOnly`, and `conformance` and `tree` stay in `test`. In a
`private: true` workspace, `distribution` is absent, each service project runs from `test`, and there is no
`prepublishOnly`. In both kinds of workspace, `studies` runs on demand through `npm run test:studies`
alone, outside every gate and chain. Application and journey suites run on demand outside release
gates and chains in a publishing workspace, and remain in `test` in a private workspace.
The `policy` project reports an exporting root setup module that lacks its sibling proof or an import from `tests/setup.test.ts`.
Separately, a filled, exporting `tests/setup*.ts` module that no `tests/setup*.test.ts`
proof covers raises the non-blocking `setup` question in `audit`, which names the modules and the proof to add.
For setup modules the workspace authors, the workspace supplies the behavior proof; the setup modules scaffold seeds arrive with their sibling proofs.

The harness imported by the generated proof partitions the installed `exports` map rather than sampling it. Every published
subpath lands in exactly one of driven, undeclared, or excluded, and a totality assertion holds that
partition against the map's own subpath list, so a subpath the harness classifies into none of them
reddens instead of disappearing. Another assertion beside it names every driven subpath whose entry
resolves no Node target and no browser target: each drive retires itself for such a subpath, so
membership of the partition alone would leave one measured by nothing. Together they hold that every
published subpath is driven, or is named where the harness cannot drive it.

A subpath is driven when its entry resolves a declaration, and each measurement resolves that entry
under the conditions of the driver taking it rather than under one shared set. The Node ESM runtime
resolves `node-addons`, `node`, `import`, and `module-sync`; the Node CommonJS runtime resolves
`node-addons`, `node`, `require`, and `module-sync`; Vite's production client build resolves
`module`, `browser`, `production`, and `import`. A subpath whose Vite resolution lands under
`dist/src/browser/` is driven in a real browser and the Node drives retire for it; every other
subpath is imported where the Node ESM set resolves a target and required where the Node CommonJS
set resolves one.

The CommonJS compile probe resolves the declaration under `types`, `node`, and `require`, then reads
that declaration's format. TypeScript accepts an existing declaration target directly. Otherwise it
substitutes beside the resolved JavaScript target: `.cjs` maps to `.d.cts`, `.mjs` maps to `.d.mts`,
and `.js` maps to `.d.ts`. A missing target under `types` leaves that condition unresolved, so the
walk continues through the remaining conditions or fallback members. A `.d.cts` declaration admits
the subpath. A `.d.mts` declaration refuses it. A `.d.ts` declaration takes the nearest enclosing
physical `package.json` file from its own directory: a `"type": "module"` field refuses, while
`"type": "commonjs"`, an omitted field, or a manifest that cannot supply a readable field admits.
A directory named `package.json` starts no scope, so the walk continues outward. The runtime target
does not decide compile membership. The runtime drive separately resolves under `node-addons`,
`node`, `require`, and `module-sync`, then loads the subpath whatever declaration format the compile
probe found. An invalid non-list target beside a valid CommonJS declaration therefore reaches Node's
`ERR_INVALID_PACKAGE_TARGET` failure instead of being dropped during classification.

The mirror assertion reports a CommonJS typing defect only when the entry's own mapping declares an
explicit `require` condition, the Node `require` resolver reaches the entry, and the selected
declaration refuses a CommonJS consumer. A `default` branch that merely resolves under the require
condition set makes no CommonJS claim.

Each drive compares against the declaration its own consumer reads, resolved under the conditions
TypeScript applies for that resolution and importing format: `types` first and the format's own
condition after it, with `node` between them for the `node16` and `nodenext` resolutions and left
out for `bundler`, which is the set the browser drive compares against. The import declaration and
the require declaration are resolved independently and kept separately on the entry, so a dual
subpath is compiled against the declaration each consumer format reads rather than against whichever
one answered first. That is what drives a `require`-only subpath declaring its types inside
`require`, and what admits a conventional subpath that publishes no `types` condition but ships the
adjacent declaration TypeScript substitutes from its runtime target.

An entry's published names are checked against its own declarations by the type system rather than
by a walk the harness carries. Each drive writes the runtime's own key list into a generated consumer
module as a literal and lets the workspace's compiler judge that module under the driver's own
resolution, in both directions. `Record<keyof typeof entry, true>` takes the literal, so a name the
declarations carry and the runtime does not lands there. `Record<keyof typeof published, true>`
takes that record back, so a name the runtime carries and the declarations do not, and a name the
declarations publish as a type alone, land there instead. One direction alone passes on a runtime
key the declarations lack, which is why the consumer carries both, and each diagnostic names the
member that moved.

A subpath is undeclared when it resolves no declaration and names a runtime target, which is a
defect, because a consumer importing it compiles against nothing under `node16`. A target is a
runtime target when its own file name carries no extension at all, or carries `.js`, `.mjs`,
`.cjs`, or `.node`. An extensionless target loads, because `require` reads such a file through its
JavaScript handler; a `.wasm` target does not, because it carries an extension that is not a
JavaScript one. A
`.node` target is named beside them because `require` loads a native addon through its own handler
rather than the JavaScript one, and the addon publishes names to whatever loads it. The test is the
extension the name carries rather than a denylist of asset extensions. Reading the
file name rather than the whole path is load-bearing: `./dist/bundle.js/feature` and
`./dist/v1.2/index` are modules, and reading the path gets each of them wrong. What the rule
excludes is stated where the harness is emitted: an extensionless file published for a reader, such as
a `LICENSE` at a subpath, reports undeclared until it is given an extension or a declaration. That
is the safe direction: the harness names a subpath it cannot vouch for rather than passing one it
never measured.

A subpath is excluded when it resolves no declaration and names no runtime target: the
`./package.json` pointer, a published stylesheet, and a WebAssembly binary are read rather than
imported, and the harness names them where it excludes them.

Classification reads every target the entry names under every condition, and the members of a
fallback list with them: Node reads an array in an exports entry as a list of fallbacks, and a
reader taking a later member takes a file the installed tree still owes. Node's package-target rules
apply inside that list, so a member naming a path outside the package or carrying a `.`, `..`, or
`node_modules` segment is skipped rather than resolved or collected: Node falls through to the next
member, and no reader can take the one it passed. A standalone target Node rejects the same way is
still read and reported, because Node throws on one rather than falling through to anything. So a
`require`-only CommonJS subpath carrying no declaration reddens too, and a `.d.ts` or `.d.cts`
target never satisfies the runtime-target test, so a types-only condition cannot stand in for a
missing declaration.

A `./*` subpath pattern is read as an ordinary subpath, with no expansion of the `*`, so a pattern
naming a runtime target reddens rather than landing in excluded. That is deliberate: excluding the
pattern would account for a whole family of published subpaths and measure none of them, which is
the silence this partition exists to close. Measuring the family means expanding the pattern against
the installed tree and driving each match, which this harness does not do. A maintainer meeting that
red is reading the honest answer — the harness does not measure that family — rather than a defect in
the harness.

The proof generated for a workspace publishing no browser face asserts that no browser face exists.
That variant registers the harness's Node import and Node require cases and carries no browser branch, because the
branch follows a published browser face on the `src` axis: the browser drive measures the packed
artifact, and only a published face is packed. A workspace that selects `browser` on its `app` axis
alone declares `playwright` and `@vitest/browser-playwright` and gets `configs/browsers.ts` emitted,
and its proof still carries no branch: the selector reads the `src` axis, and a generated manifest
packs `dist/src`, so an application face is neither selected nor packed. The imports the harness's branch
needs are declared by either axis, so they do not select the branch. The `vite` import selects
nothing either: every workspace declares `vite`, whatever it publishes. In a core-only workspace,
those imports resolve to nothing, and emitting the branch there would fail its own `check` and
`lint:check` gates. The harness's Node cases retire themselves for a browser face, so a face published after
the file was written would leave nothing measuring it. The assertion reddens instead, and names the
subpath a browser branch is owed for. The remedy it carries is to delete the file and run `repair`,
which writes the variant that carries the branch — the same route presence ownership already gives
you for asking for the generated proof back.

The generated distribution proof takes its release contract from the outside. The generated
`prepublishOnly` invokes it as `npm run test:distribution -- --mode release`, and the harness it
imports reads `import.meta.env.MODE === 'release'`, so the proof **fails** on an unreachable
registry rather than skipping.
The project factories the root configuration registers receive the invocation record, and each of
their projects runs in the invocation's mode. Vitest runs a project whose factory returns no mode in
Vitest's own `test` mode, where the proof skips. A journey project is such a project: its
birth-owned wrapper reads the run's mode only to select the application, and the factory it hands
each project takes no record, so the project runs in `test` whatever mode the run names.
An ordinary local run skips that case, because a developer offline is not a defect; a release run
does not, because skipping there passes the publish gate without ever proving the artifact installs.
A workspace that replaces the generated proof takes that contract with it: presence ownership leaves
a replacement alone, so a replacement that ignores the flag reports green on exactly the runs that
matter.

The consequence is one empty-project case per refused proof. A blueprint carrying `conformance` with
no `tests/conformance.test.ts`, or `tree` with no `tests/tree.test.ts`, registers a project whose
include resolves to nothing, and Vitest exits non-zero on it. A blueprint naming a service in
`services` gets `tests/setupServices.ts`, because every service project names that module by path
and an absent one fails the project's load rather than its run. A hand-built blueprint naming a
service with no suite beneath `tests/services/<service>` registers a project whose
`test:service:<service>` script reports no test files; a reading verb never derives that case,
because the suite is what names the service. A blueprint carrying `studies` has no such case, because the fact is
the presence of a collected test file and an include with no file behind it leaves the fact unset.
The `distribution` project no longer has that case: `new` writes the
proof into the workspace it registers the project in, and a target that later lost the file reports
drift that `repair` closes. Every remaining case is visible the first time the script runs, which is
why none is silent.

None of those folds into `integration`, which measures a different axis rather than a smaller
one: the workspace's selected environments compose through their public barrels. The generated seed
proves only that those barrels load together and expose the initial empty surfaces; the consumer
replaces it with an observable cross-environment flow. The seed starts no process and does not pack
or install the workspace, so the project stays in `test`. These fleet packages hold the distinction.
`@orkestrel/ollama` drives a real Ollama daemon through a live-service project, so a real service
answers it and it runs from `prepublishOnly`. `@orkestrel/mcp` measures its server against the
specification's own runner, `@modelcontextprotocol/conformance`, through a `conformance` project. It pins that runner as a development dependency and resolves it out
of `node_modules`, and the server the runner drives is one the fixture starts itself on a loopback
port, so the run drives nothing external and stays in `test`.

## Tests

The generated guide index lists each occupied Vue face with its source, tests, and directory entry, and each selected showcase page.

- [`tests/src/core/Compiler.test.ts`](../tests/src/core/Compiler.test.ts) — the compile stages, the
  fail-closed rule, off-contract input, and teardown.
- [`tests/src/core/compilers.test.ts`](../tests/src/core/compilers.test.ts) — every projection from
  a blueprint to an artifact, and every gate law.
- [`tests/src/core/helpers.test.ts`](../tests/src/core/helpers.test.ts) — the pure leaves, their
  determinism, and their input independence.
- [`tests/src/core/validators.test.ts`](../tests/src/core/validators.test.ts) — every guard against
  the matrix of unexpected values.
- [`tests/src/core/parsers.test.ts`](../tests/src/core/parsers.test.ts) — parse and guard soundness
  in both directions.
- [`tests/src/core/cloners.test.ts`](../tests/src/core/cloners.test.ts) — ownership of a snapshot
  taken from an unexpected value.
- [`tests/src/core/templates.test.ts`](../tests/src/core/templates.test.ts) — the frozen template
  definitions and generated configurations under live Vitest. The isolated `templates` project runs
  through `test:templates` in `prepublishOnly`; its compiler and Chromium processes run apart from
  the `src:core` project.
- [`tests/src/core/constants.test.ts`](../tests/src/core/constants.test.ts) — the seeded rows named
  as a set, the floor form every shared table and this manifest carry, and the emitted TypeScript
  bound.
- [`tests/src/server/Materializer.test.ts`](../tests/src/server/Materializer.test.ts) — every
  mutation verb against a real temporary target and a real vendored root.
- [`tests/src/server/WriteTransaction.test.ts`](../tests/src/server/WriteTransaction.test.ts) —
  staging, promotion, and rollback after a driven failure.
- [`tests/src/server/Upstream.test.ts`](../tests/src/server/Upstream.test.ts) — the bounds, the
  verdicts, and cancellation, against a protocol-faithful loopback server.
- [`tests/src/server/ReadAllowance.test.ts`](../tests/src/server/ReadAllowance.test.ts) — the
  per-call byte allowance, its overshoot, and its refusals.
- [`tests/src/server/helpers.test.ts`](../tests/src/server/helpers.test.ts) — path containment,
  digests, inventories, and the staging producer.
- [`tests/src/server/validators.test.ts`](../tests/src/server/validators.test.ts) — the host-path
  law and every server guard's boundary values.
- [`tests/src/bin/CLI.test.ts`](../tests/src/bin/CLI.test.ts) — every verb driven in process
  through recording output handlers.
- [`tests/src/bin/helpers.test.ts`](../tests/src/bin/helpers.test.ts) — command-line reading, usage
  rendering, and the failure envelope.
- [`tests/src/bin/main.test.ts`](../tests/src/bin/main.test.ts) — the process entry point.
- [`tests/policy.test.ts`](../tests/policy.test.ts) — the path- and text-shaped policy laws:
  mirrors, the root setup mirror, suppressions, imports into `dist/`, the rule map, filenames, manifest
  scripts, skills, bridges, the prose sweep over every authored Markdown file, and the text-integrity sweep over the
  authored and source text. The syntax-shaped laws are the
  rules of the vendored oxlint plugin `configs/policy.ts`, proven in `tests/config.test.ts`.
- [`tests/config.test.ts`](../tests/config.test.ts) — the root configuration's aliases, projects,
  and outputs, every plugin rule against a case pair drawn from inside and outside its membership
  boundary, the declaration roll-up over a real face, and the sheet and framework faces enumerated
  from the tree with a mutation control per behaviour.
- [`tests/distribution.test.ts`](../tests/distribution.test.ts) — the packed package installed and
  resolved through its public exports, and the scratch adopter that generates, installs, builds,
  and repairs the complete selection.
- [`tests/guides.test.ts`](../tests/guides.test.ts) — this guide's bijection with the barrels, its
  transcribed fences, and the executed behaviour behind its prose claims.

## See also

- [`guides/README.md`](README.md) — the concept and directory index.
- [`README.md`](../README.md) — the package front page.
- [`AGENTS.md`](../AGENTS.md) — the coding contract every generated workspace points at.
