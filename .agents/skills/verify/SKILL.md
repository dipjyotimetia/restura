---
name: verify
description: "Run the change and prove it works before calling it done: run the cheapest checks that cover the changed paths (lint, type-check:related, related tests, boundaries), fix what fails and rerun, then do the manual checks the script lists (desktop launch, cross-backend parity, UI). Use after any code edit, before committing, or when asked 'does this work', 'verify', 'check my change'. Faster and narrower than /ship-check, which is the pre-PR gate."
argument-hint: '[--print] [--fail-fast] (default: verify everything changed on this branch)'
allowed-tools: Bash, Read, Grep, Glob, Edit, Write, Agent
---

You are closing the agentic loop for the current change: gather context, act, **verify**, and loop back on failure. A successful edit is not a result. A passing run of the change is.

## 1. Run the checks

```bash
npm run verify:changed -- $ARGUMENTS
```

`scripts/verify-changed.mjs` reads the branch diff (merge-base with `origin/main`, plus staged, unstaged and untracked files) and runs only the steps that cover those paths, cheapest first: Biome on the changed files, `type-check:related` (every touched tsconfig, not just the renderer), the changed tests, `vitest related` for changed sources, then the CLI, tooling and harness suites and `architecture:check` / `capabilities:check` where their paths changed. Every step runs, so one round shows every failure. Use `--print` to see the plan without running it.

Pass means every step exited 0. On a pass the script stamps the content it checked. The Stop hook and the commit gate read that stamp, and any later edit makes it stale.

## 2. Fix and rerun

For each failing step, read the tail the script prints, find the cause in the code, fix it, and rerun the whole command. Do not narrow the run to dodge a failure.

- **Never weaken the check to get green.** Do not skip, `.only`, retry or add sleeps to a failing test, loosen a type, add a Biome ignore or edit a ratchet baseline to make a step pass. If a test is wrong, say why and fix the test in the open.
- **Three rounds, then stop.** If the same check still fails after three fix-and-rerun rounds, stop editing. Report what fails, what you tried and what you suspect, and ask the user.
- A failure in code this change did not touch is still a failure. Report it as pre-existing, with the evidence, instead of fixing unrelated code silently.

## 3. Do the manual items

The summary lists `MANUAL` items that a script cannot settle here. Do each one, or say why it does not apply:

- **Desktop launch** (Electron paths changed): `npm run electron:compile && npm run electron:smoke:unpacked`.
- **Parity** (`shared/protocol/`, `worker/`, Electron IPC or CLI executors changed): the behaviour must land in the web Worker, self-host Node, Electron IPC **and** the CLI (`cli/src/runner/executors/`), or fail explicitly there. Dispatch the `restura-parity-checker` agent on the diff when more than one backend is in play.
- **UI** (`.tsx` changed): start the app (`npm run dev`), exercise the changed control, and confirm the console has no new errors or warnings. Use the `run` skill if it is available.

Then apply the [reliability checklist](../../../REVIEW.md#reliability-checklist): only the items whose trigger matches a changed path.

## 4. Report

End with one short block: each step ✓/✗, each manual item done or ruled out (and why), and `verify: PASS` or what still fails. Do not claim a change works on the strength of a step you did not run.

## Rules that keep the loop honest

- **A change does not grade itself.** When the diff edits the checks (this skill, `scripts/verify-changed.mjs`, `.claude/hooks/`, `.claude/settings.json`, `REVIEW.md`), the script flags it. Say so in the report: a pass there needs human review of the check change too.
- **Turn misses into rules.** When a defect escapes this loop and the same miss shows up twice and is visible from a diff, encode it so the next run catches it: a step in `scripts/verify-changed.mjs` if a command can catch it, a trigger row in REVIEW.md's reliability checklist if it needs judgement. Do not stop at fixing the one instance. Prune rules that stop firing.
- **The commit gate.** `git commit` goes through `.claude/hooks/guard-bash.mjs`, which checks the stamp. Its mode comes from `RESTURA_COMMIT_GATE`: `observe` (default, logs only), `enforce` (blocks; releases after two blocks in one session) or `off`. An inline `RESTURA_SKIP_VERIFY=1` prefix is for genuine emergencies only: say so if you use it.
