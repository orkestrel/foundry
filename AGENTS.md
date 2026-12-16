# AGENTS.md

The `@orkestrel/scaffold` package is this repository's coding and orchestration authority. This
file points at it and carries the work loop and the refusals every task meets. The scaffold
`AGENTS.md` file owns each law and wins on any difference.

## Read first

Read the `AGENTS.md` coding contract, the `.agents/orchestration.md` agent-operation contract,
each rule its rule map names under `.claude/rules/` for the paths you touch, and the
dispatch-named skill under `.agents/skills/` with its references. Resolve every path a
scaffold-supplied file names against scaffold, never against this repository:

- Beside a scaffold checkout, read the `../scaffold/AGENTS.md` file, the
  `../scaffold/.agents/orchestration.md` file, the `../scaffold/.claude/rules/` directory, and
  the `../scaffold/.agents/skills/` directory.
- Otherwise read the installed copy, whose paths drop the dot that opens each segment: the
  `node_modules/@orkestrel/scaffold/dist/host/AGENTS.md` file, the
  `node_modules/@orkestrel/scaffold/dist/host/agents/orchestration.md` file, the
  `node_modules/@orkestrel/scaffold/dist/host/claude/rules/` directory, and the
  `node_modules/@orkestrel/scaffold/dist/host/agents/skills/` directory.

In Claude Code, also read the `../scaffold/.claude/AGENTS.md` file, or the
`node_modules/@orkestrel/scaffold/dist/host/claude/AGENTS.md` file from the installed copy. Keep
no `CLAUDE.md` file here; one stops Claude Code from reading this file. In Antigravity, also read
the `../scaffold/.gemini/GEMINI.md` file, or the
`node_modules/@orkestrel/scaffold/dist/host/gemini/GEMINI.md` file from the installed copy.

## Work loop

Size the change, then take these steps in order.

1. **Probe.** Run the real command on real data before designing; update the plan on disproof.
2. **Types.** Write the contract in `*/types.ts` first; on a medium or large change, stop at
   Checkpoint A.
3. **Implement.** Conform to the ratified types; a class exposes exactly the methods of the
   interface it implements.
4. **Centralize.** Move each declaration to its kind file; delete wrappers and nested functions.
5. **Test.** Prove each claim against real implementations; record a defect red, then green.
6. **Verify.** Climb narrow to wide: the instrument, the touched file, the touched project, and
   the tree-wide gates once.
7. **Pivot.** At the stop set for a seam, end the depth search: census the defect class across
   its callers and packages, and open a design question.

**Checkpoint A.** The type check and the `scaffold surface` command pass, and an agent that did
not write the names ratifies them, before any implementation.

**Document.** Comments, TSDoc, and guides follow the final implementation.

**Realign.** Reassess plans at milestones and probes; stop superseded runs, and escalate stale goals.

## Refusals

Refuse each on sight; the scaffold `AGENTS.md` file states the whole list.

- `any`, `as`, a non-null `!`, a `@ts-ignore` or `@ts-expect-error` comment, a lint-disable
  directive, and a default export.
- `public`, `protected`, `private`, and a parameter property; write `#` fields.
- A compound member name such as `addTool`.
- A synonym for a lifecycle verb the `.claude/rules/names.md` file fixes, such as `cancel`.
- A type, constant, or helper outside its kind file, and a function nested inside another.
- An npm package the user did not request, and logic an `@orkestrel` package provides.
- Per-class constructor option defaulting or key checking where `@orkestrel/contract`'s `resolveOptions`, option field builders, and `pickDefined` apply.
- A bash, PowerShell, or Python script, and a file written through a shell redirection; write a
  script as TypeScript run by `node`.

## Tools

Run a script a scaffold-supplied file names through its built twin: replace
`node .agents/skills/` with `node node_modules/@orkestrel/scaffold/dist/agents/skills/` and the
`.ts` extension with `.js`, because Node runs no `.ts` file under `node_modules`.

- `orkestrel-dispatch/scripts/brief.ts`: writes a brief and, with `--check`, refuses a malformed one.
- `orkestrel-dispatch/scripts/launch.ts`: runs a long command under a cap.
- `orkestrel-dispatch/scripts/result.ts`: reads a bench answer from its journal.
- `orkestrel-parallel/scripts/lane.ts`: serializes process-running commands per host.
- `orkestrel-dispatch/scripts/receipt.ts`: reuses passing read-only gate receipts.
- `scaffold surface`: checks a public name against the fleet before adding it.

## Ownership

The `.claude/agents/orkestrel.md` catalog, the `.claude/settings.json` permissions, the bench
scripts under `scripts/`, and the skill pointers under `.agents/skills/` and `.claude/skills/` are
this repository's own copies. Edit no scaffold-owned file here; the `scaffold repair` command
restores it, so change it in the scaffold repository and release.
