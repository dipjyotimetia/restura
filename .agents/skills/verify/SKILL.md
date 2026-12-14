---
name: verify
description: "Run the change and prove it works before calling it done: run the cheapest checks that cover the changed paths (lint, type-check:related, related tests, boundaries), fix what fails and rerun, do the manual checks the script lists (desktop launch, cross-backend parity, UI), and on high-risk paths get an independent judge verdict from code-review. Use after any code edit, before committing, or when asked 'does this work', 'verify', 'check my change'. Faster and narrower than /ship-check, which is the pre-PR gate."
argument-hint: '[--print] [--fail-fast] (default: verify everything changed on this branch)'
allowed-tools: Bash, Read, Grep, Glob, Edit, Write, Agent, Skill
---

You are closing the agentic loop for the current change: gather context, act, **verify**, and loop back on failure. A successful edit is not a result. A passing run of the change is. Order matters: deterministic checks first (cheap, certain), then a judge (costly, qualitative) only where the risk pays for it.

## 1. Run the checks

```bash
npm run verify:changed -- $ARGUMENTS
```

`scripts/verify-changed.mjs` reads the branch diff (merge-base with `origin/main`, plus staged, unstaged and untracked files) and runs only the steps that cover those paths, cheapest first: Biome on the changed files, the suppression ratchet, `type-check:related` (every touched tsconfig, not just the renderer), the changed tests, `vitest related` for changed sources, then the CLI, tooling and harness suites and `architecture:check` / `capabilities:check` where their paths changed. Every step runs, so one round shows every failure. Use `--print` to see the plan without running it.

Pass means every step exited 0. On a pass the script stamps the content it checked. The Stop hook and the commit gate read that stamp, and any later edit makes it stale.

## 2. Fix and rerun

For each failing step, read the tail the script prints, find the cause in the code, fix it, and rerun the whole command. Do not narrow the run to dodge a failure.

- **Never weaken the check to get green.** Do not skip, `.only`, retry or add sleeps to a failing test, loosen a type, add a Biome ignore or `@ts-expect-error`, or edit a ratchet baseline to make a step pass. The `suppression ratchet` step counts those comments: the next agent copies a suppression along with the code around it. If a test is wrong, say why and fix the test in the open.
- **Three rounds, then stop.** If the same check still fails after three fix-and-rerun rounds, stop editing. Report what fails, what you tried and what you suspect, and ask the user.
- A failure in code this change did not touch is still a failure. Report it as pre-existing, with the evidence, instead of fixing unrelated code silently.

## 3. Do the manual items

The summary lists `MANUAL` items that a script cannot settle here. Do each one, or say why it does not apply:

- **Desktop launch** (Electron paths changed): `npm run electron:compile && npm run electron:smoke:unpacked`.
- **Parity** (`shared/protocol/`, `worker/`, Electron IPC or CLI executors changed): the behaviour must land in the web Worker, self-host Node, Electron IPC **and** the CLI (`cli/src/runner/executors/`), or fail explicitly there. You already hold the diff, so check the four call sites yourself. Dispatch the `restura-parity-checker` agent when the diff adds or changes a protocol, auth method or networked feature (its own trigger), including a renderer-only diff, because the backend it forgot is what the checker finds. For other changes that touch a backend (a refactor, a shared helper), checking the call sites yourself is enough.
- **UI** (`.tsx` changed): start the app (`npm run dev`), exercise the changed control, and confirm the console has no new errors or warnings. Use the `run` skill if it is available.

Then apply the [reliability checklist](../../../REVIEW.md#reliability-checklist): only the items whose trigger matches a changed path.

## 4. Judge (high-risk paths only)

When the summary shows `JUDGE required`, the change touches a path in REVIEW.md's "Review depth" list, read from `origin/main` so a branch cannot relax its own grader. Checks passing is not enough there. Only after section 1 passes:

1. Pin the content: `npm run verify:changed -- --start-judge`. From here until you record, do not edit the judged files: the verdict counts only for the content the judge saw.
2. Invoke the `code-review` skill on the branch with no `--depth`. It picks Deep for these paths, and a Quick report is rejected. Pass the issue or spec with `--spec` when there is one, and `--include-uncommitted` when the work is not committed yet. Under `Extra context`, give it the verify summary as facts: each step ✓/✗, and each MANUAL item done or ruled out and how. The judge is a fresh set of sub-agents that sees the diff, the spec, REVIEW.md and those facts, not your reasoning. Do not argue with it in its prompt, and do not summarise your intent for it.
3. Save the report it returns, unedited, in the git dir (`"$(git rev-parse --absolute-git-dir)/restura-judge-report.md"`, which also works in linked worktrees, where `.git` is a file). Then run `npm run verify:changed -- --record-judge <that path>`. The verdict comes from the report's own header: **pass = 0 Important findings**. Recording checks that the report was written after the pin and that the judged files are unchanged. It cannot tell a hand-written report from a real one, so never write, trim or reword a report to change its counts.
4. On `FAIL`, fix each Important finding at its cause, rerun section 1, pin again, then re-judge with `--round <n> --prior <file of file:line — summary lines>`, so the judge reviews only the new diff plus the lines it flagged. Nits and Pre-existing findings are reported, not looped on.
5. **Three judge rounds, then stop.** At round 3 with Important findings left, the approach needs rethinking, not a fourth patch: report the open findings and ask the user.

A judge verdict is keyed to the content it judged. Any later edit to a judged file makes it stale, and the Stop hook and the commit gate ask for it again. With `RESTURA_JUDGE_GATE=enforce` the Stop hook waits until the judged files are committed, since the commit gate then denies an unjudged commit. To let `/ship-check` use this report instead of running `code-review` again, pin the judge on a clean working tree (commit first: `code-review`'s diff never shows untracked files); a round-1 pass on unchanged content is then reusable (`npm run verify:changed -- --status`). A round 2 or later report reviews only the delta, so it is never reused.

## 5. Report

End with one short block: each step ✓/✗, each manual item done or ruled out (and why), the judge verdict and round (when required), and `verify: PASS` or what still fails. Do not claim a change works on the strength of a step you did not run.

## Rules that keep the loop honest

- **A change does not grade itself.** When the diff edits the checks (this skill, `scripts/verify-changed.mjs`, `.claude/hooks/`, `.claude/settings.json`, `REVIEW.md`), the script flags it. Say so in the report: a pass there needs human review of the check change too.
- **Turn misses into rules, at the strongest layer that holds them.** When a defect escapes this loop and the same miss shows up twice and is visible from a diff, first find the code the change copied it from: agents extend the patterns they read, so fix that example too. Then encode the miss so the next run catches it, choosing the first layer that can: a code or API change that makes the wrong version hard to write; a source-pattern ratchet in `scripts/architecture.config.mts`, a Biome rule, a type or a test; a step in `scripts/verify-changed.mjs`; and only if it needs judgement, a trigger row in REVIEW.md's reliability checklist. Prose is the weakest layer: a correction there has to be repeated. Do not stop at fixing the one instance. Prune rules that stop firing.
- **The judge is not yours to grade.** Do not dismiss, merge away or reword an Important finding to get to 0. If you believe a finding is wrong, say so in the report with evidence, and leave the verdict as the judge gave it: the user decides.
- **The commit gate.** `git commit` goes through `.claude/hooks/guard-bash.mjs`, which checks the stamp, and on high-risk paths the judge verdict too. `RESTURA_COMMIT_GATE` sets the mode for the checks: `observe` (default, logs only), `enforce` (blocks; releases one commit after two blocks in a session) or `off` (no gate and no Stop reminders). `RESTURA_JUDGE_GATE` sets the judge's mode separately, and defaults to `observe` until the judge has been measured on the eval harness (ADR 0033). An inline `RESTURA_SKIP_VERIFY=1` prefix is for genuine emergencies only: say so if you use it.
