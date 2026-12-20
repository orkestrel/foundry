---
name: orkestrel-tla
description: Model multi-actor asynchronous protocols as bounded const-state TLA-ts specifications under tests/fixtures/tla/ and model-check every interleaving with @orkestrel/test's scanTLASource, scanTLACitations, and scanTLA against the opt-in tla engine, pairing each invariant with a planted negative control. Use when abort, teardown, or a second caller can interleave between a check and its effect across a suspension point (await, generator leases, worker or MessagePort calls, FIFO queues, retry journals, locks, or Atomics), rather than for synchronous decision tables or single-step transition catalogs, which orkestrel-matrix owns.
---

# Load the canonical skill

This file is a pointer the `@orkestrel/scaffold` package writes into every fleet workspace; the
skill itself ships with that package. Read the canonical `SKILL.md` completely and follow it:

- beside a scaffold checkout, `../scaffold/.agents/skills/orkestrel-tla/SKILL.md`;
- otherwise, `node_modules/@orkestrel/scaffold/dist/host/agents/skills/orkestrel-tla/SKILL.md`.

Resolve every path the canonical skill names against the same root; under `node_modules` each
segment drops its opening dot. Run a script the skill names through its built twin, as this
repository's `AGENTS.md` states. This pointer carries no process of its own; the authority order is
`.agents/orchestration.md` § Authority.
