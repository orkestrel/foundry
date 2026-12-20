---
name: orkestrel-matrix
description: Scan codebases for implicit state machines and author, audit, and verify explicit state-transition models and multi-axis domain specifications as Markdown decision matrices under tests/fixtures/matrices/, using @orkestrel/test's matrix parser, evaluator, scanners, StateScenario runner, and optional @orkestrel/reason parity bridge. Use when extracting scattered boolean flags, nullable phase fields, or guarded lifecycles into explicit state machines, or when designing, changing, or reviewing multi-axis domain rules (statuses, relations, permissions, entry doors, entity lifecycles, or ranking consequences), rather than single-axis unit assertions or multi-actor asynchronous interleavings, which orkestrel-tla owns.
---

# Load the canonical skill

This file is a pointer the `@orkestrel/scaffold` package writes into every fleet workspace; the
skill itself ships with that package. Read the canonical `SKILL.md` completely and follow it:

- beside a scaffold checkout, `../scaffold/.agents/skills/orkestrel-matrix/SKILL.md`;
- otherwise, `node_modules/@orkestrel/scaffold/dist/host/agents/skills/orkestrel-matrix/SKILL.md`.

Resolve every path the canonical skill names against the same root; under `node_modules` each
segment drops its opening dot. Run a script the skill names through its built twin, as this
repository's `AGENTS.md` states. This pointer carries no process of its own; the authority order is
`.agents/orchestration.md` § Authority.
