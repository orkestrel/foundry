---
name: orkestrel-tla
description: Model multi-actor asynchronous protocols as bounded const-state TLA-ts specifications under tests/fixtures/tla/ and model-check every interleaving with @orkestrel/test's scanTLASource, scanTLACitations, and scanTLA against the opt-in tla engine, pairing each invariant with a planted negative control. Use when abort, teardown, or a second caller can interleave between a check and its effect across a suspension point (await, generator leases, worker or MessagePort calls, FIFO queues, retry journals, locks, or Atomics), rather than for synchronous decision tables or single-step transition catalogs, which orkestrel-matrix owns.
---

# Load the canonical workflow

Read `.agents/skills/orkestrel-tla/SKILL.md` completely, then read every reference it requires. Follow that canonical workflow before acting.

Apply `AGENTS.md` § Authority and loading.
