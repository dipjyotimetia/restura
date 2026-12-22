# ADR 0032: Agent Harness — Evals First, Hook-Enforced Rules, Progressive Disclosure

**Status:** Accepted, 2026-10-25

## Context

[ADR 0021](./0021-maintenance-harness.md) gave Restura an agent harness of skills, three reviewer subagents, slash commands and one measurement hook. Two weeks of agent-driven delivery (72 PRs) then showed where it fell short:

- **Seam bugs got through.** PRs that were green individually broke `main` together: two MCP PRs collapsed a panel, a second auth path overwrote the first, two branches both added `{{var}}` resolution, and the CLI shipped without parity. Each was invisible in a per-branch review.
- **Rules were prose.** "Never `git add -A`", "subagents don't push", "`--admin` is emergencies only" and "inline snapshots only" lived in CLAUDE.md and agent briefs. A stray `node_modules` symlink reached `main`, and `--admin` became routine.
- **The harness was never measured.** `skill-usage.log` recorded invocations, not outcomes. The structured loops (`/batch-ship`, `/ship-check`, `/fix-until-green`) did not appear in the log at all, and each `/ship-check` started four review agents per branch (about 20 for a five-PR batch).
- **Context cost.** CLAUDE.md had grown to 310 lines, mostly subsystem detail loaded on every turn, and AGENTS.md mirrored it.
- **Worktrees accumulated:** 73 linked worktrees by 2026-10-25.

Anthropic's guidance on agent design ("when to fold subagents into your main agent loop") recommends one loop with progressive disclosure, hard limits in tools and hooks rather than prompts, subagents only where a fresh context pays (parallel work, black-box verification), and task-completion evals **before** restructuring agents.

## Decision

1. **Evals first.** `evals/harness/` holds about 10 seam-bug cases, most rebuilt from real incidents as minimal patch fixtures, plus a runner (`npm run eval:harness`) that drives the review entry point headlessly in throwaway worktrees. Each case runs at least twice and is graded by deterministic checks plus a rubric judge. The output is a per-case **flip report**, not just an aggregate score. Runs are on demand only, never per-PR CI. No reviewer subagent is folded or removed without a before/after score on this set.
2. **Hard rules are hooks.** A `PreToolUse` Bash guard (`.claude/hooks/guard-bash.mjs`) denies, with a readable reason: `git add -A`/`.`/`--all`; `gh pr merge --admin` unless `RESTURA_ALLOW_ADMIN=1`; `git push`/`gh pr create` from inside `.claude/worktrees/`; and, since 2026-12-18, commands that discard uncommitted work (`git reset --hard`, path checkouts, worktree `git restore`, `git clean`, `git stash drop`, `git worktree remove --force`) unless `RESTURA_ALLOW_DISCARD=1`. The generated-files guard also blocks `*.snap` files. Worker reports are checked by a script (`npm run verify:agent-report`) against git, red-first run included, instead of being trusted. Metrics hooks log outcomes (subagent stops, stop-check verdicts), and log names and verdicts only, never content.
3. **Progressive disclosure.** CLAUDE.md and AGENTS.md keep only invariants, a routing table and the short playbook (about 100 lines each). Detail loads on demand from `docs/agents/architecture.md` and `docs/agents/delivery.md` and from skills. The old `.claude/commands/*` became skills with descriptions that state when to use them.
4. **Review the combined result.** For multiple branches, correctness, parity and docs review run once on the `integration-check` combined diff. The security review stays per branch. A `/ship-check` READY marker bound to the head sha lets `claude-code-review.yml` skip its duplicate automatic run.
5. **Worktree lifecycle.** `npm run worktree:prune` (dry run by default) removes only clean, merged worktrees. It runs at the end of `/batch-ship` and in `/triage-maintenance`.

### Alternatives considered

- **Fold the parity and docs reviewers into main-loop skills now.** Deferred. The decision depends on the eval baseline; folding without one is the regression the guidance warns about.
- **Keep rules as prose and add more emphasis.** Rejected. The rules were already explicit and were still broken.
- **A shared `@restura/core` or an external eval service.** Out of scope. The eval runner reuses `claude -p` and local worktrees.

## Consequences

- The harness now has a measurable quality signal. Folding a reviewer means comparing the current configuration with the folded one on the same cases.
- This partly supersedes ADR 0021's "prompt/skill content, not executable gates" consequence: the delivery rules above are now executable hooks for agent sessions. CI remains the gate for humans.
- Eval runs cost model usage, so they run on demand only.
- More tooling to maintain (hooks, three scripts, fixtures). Fixtures are pinned to historical base SHAs, so they don't drift with `main`.
- `--admin` merges now need an explicit, visible override.

### Amendment 2026-10-25

The eval tooling shipped as follows; the Decision above is unchanged.

- **On demand for the gate.** The 3-run harness regression starts from a manual dispatch or the `eval-harness` label on a same-repo PR (`.github/workflows/eval-harness.yml`), never on push. Routing is dispatch-only (`suite: routing`). A same-repo, non-draft, non-bot PR that touches `REVIEW.md`, `eval-harness.yml`, or the `code-review` skill also starts a non-blocking observe run (one test-split pass, or no model call when no baseline JSON is committed). The workflow is not a required check; it uploads `.claude/metrics/evals/`. See [ADR 0033](./0033-evals-gate-harness-changes.md).
- **History-free, overlaid harness.** The harness under test (`--harness-ref`) is overlaid onto each case in a fresh one-commit repo, so the model cannot read git history for the fix.
- **Method.** Cases carry a train/test split. Results report pass@1, pass@k and pass^k with confidence intervals and can be compared against committed baselines (`--save-baseline`, `--compare`). The case count is no longer fixed at about 10. A routing suite (`evals/routing/`, `npm run eval:routing`) checks that realistic prompts load the right skill, `npm run eval:new-case` scaffolds a case from a fix PR, and a build-loop suite (`evals/build/`, `node scripts/build-eval.mjs`) covers implementation rather than review.
- **Governance** of changes to the harness is decided in [ADR 0033](./0033-evals-gate-harness-changes.md).

### Amendment 2026-12-08: verification loop

A verification loop closes each change before it is committed. Rule 2 is unchanged.

- **`verify` skill + script.** `scripts/verify-changed.mjs` (`npm run verify:changed`) maps the branch diff to the cheapest checks that cover it: Biome on changed files, `type-check:related`, changed tests, `vitest related`, and the CLI, tooling, harness, `architecture:check` and `capabilities:check` suites where their paths changed. It prints the steps no script can settle (desktop launch, cross-backend parity, UI) as manual items. The `verify` skill drives the loop: fix and rerun, never weaken a check, and stop to ask a human after three failed rounds on the same check. `babysit-prs` and `batch-ship` run it before they push or commit.
- **Content stamp.** A full pass writes `<git dir>/restura-verify-stamp`, holding a signature of the content of every changed code file. A commit does not change that content, so the stamp survives it, and any later edit makes it stale.
- **Stop reminder.** The Stop hook's verify check replaces the type-check reminder. It fires once for each distinct content state while the stamp is stale.
- **Commit gate.** `guard-bash.mjs` checks the stamp on `git commit`. `RESTURA_COMMIT_GATE` selects the mode: `off`, `observe` (the default, which logs `would-block` to `.claude/metrics/commit-gate.log`) or `enforce`. In `enforce` it denies the commit and releases the next one after two blocks in a session, so the gate cannot trap an agent. An inline `RESTURA_SKIP_VERIFY=1` skips the gate and is logged. Turn on `enforce` once the observe log shows few false positives.
- **Self-grading is flagged.** When a diff edits the checks themselves (the skill, the script, `.claude/hooks/`, `.claude/settings.json` or `REVIEW.md`), the script says so, and its pass is not taken as proof that the checks are right.
- **Judge on high-risk paths.** Passing the checks is not enough on the paths in REVIEW.md's "Review depth" list. Those paths are read from `origin/main`, falling back to `main` and then a built-in snapshot, never from the branch under review. After the checks pass, the `verify` skill runs the `code-review` skill as an independent judge: fresh sub-agents with REVIEW.md as the rubric and a confirmation vote on Important findings. `npm run verify:changed -- --record-judge <report>` takes the verdict from the report's own header (pass = 0 Important) and rejects a Quick-depth report on these paths. It stores the verdict in the stamp under a signature of the judged files' content, and logs it to `.claude/metrics/judge.log`. A failing verdict loops back through fix, then the checks, then re-judging with `--round`/`--prior`. After round 3 the loop stops and asks a human. The Stop hook asks for the judge only once the checks pass. The commit gate requires the verdict in `enforce` mode and logs which part was missing (`verify` or `judge`). When a diff edits REVIEW.md, `code-review` grades it against the fixed point's copy.
- **Judge hardening, after the loop judged itself.** The first judge run of this branch found 5 Important defects, and they were fixed as follows. Changed paths are read from the repo root, so a commit made from a subdirectory matches the stamp. `--no-errors-on-unmatched` stops Biome failing on lists made only of ignored files (`.claude/`). A step now runs `tests/agent-docs-parity.test.ts` when agent guidance changes. REVIEW.md keywords that name a change rather than a path (`allowScripts`) are matched against the file's diff. The verdict is bound to the content the judge saw: `--start-judge` pins the judged files' signature, and `--record-judge` accepts only a report written after the pin while that content is unchanged, then consumes the pin. Recording still cannot tell a hand-written report from a real one, and the skill forbids writing one. The checks and the judge themselves (`scripts/verify-changed.mjs`, the `verify` and `code-review` skills) always need a judge, because the branch's own copy runs. `RESTURA_JUDGE_GATE` sets the judge's mode separately from `RESTURA_COMMIT_GATE` and defaults to `observe`, so enforcing the checks does not enforce a judge that has not been measured. Set it to `enforce` only after an eval-harness run of `code-review` in the judge role (ADR 0033). `RESTURA_COMMIT_GATE=off` also silences the Stop reminders. Dedup markers live in the real git dir, so reminders also stop repeating in linked worktrees.

### Amendment 2026-12-08 (b): fewer repeat reviews, visible limits

An audit against Anthropic's "Unhobbling agent harnesses" (2026-12-08) found that the same content
could be reviewed twice, and that a model reviewer could run on unfinished work. The record is in
`docs/audits/harness-audit-2026-12-08.md`. Changes:

- **Judge on finished work, where the gate allows it.** With `RESTURA_JUDGE_GATE=enforce`, the
  Stop hook asks for the judge only once the checks pass **and** the judged files are committed,
  because the commit gate then asks first (bar its explicit `RESTURA_SKIP_VERIFY=1` skip and its
  release after two blocks). Under the default `observe` the gate only
  logs, so the Stop reminder stays the prompt before a commit and fires on uncommitted work as
  before.
- **One review per content state.** The judge pin and verdict also record a signature of the whole
  branch, the report's path and its SHA-256. `npm run verify:changed -- --status` reports
  `reviewReusable` only for a passing round-1 verdict whose pin saw a clean working tree (the
  judge's diff never shows untracked files), while the branch content and the report file are
  unchanged. `/ship-check` then uses that report as its code-review result. Multi-branch runs
  always review the combined diff. Why this is not a topology change under ADR 0033 rule 1: no
  reviewer agent or skill is folded, removed or forked; the reused result comes from the same
  `code-review` skill, never at Quick on these paths (Deep unless the caller forced a depth), with
  the rubric from `origin/main`, over the same whole-branch diff. The folds the audit proposes (one Deep verifier,
  optional parity and docs reviewers) do change topology and wait for a committed baseline.
- **Unattended jobs see their limits.** The Claude CI prompts state their turn and time budgets and
  ask for a `Harness problems` section (in the dependabot job, a `Harness problems:` line in its
  summary) when the environment blocked work. The security review posts
  whenever it was blocked, so no comment means a complete review that found nothing.
- **Cost in the ablation.** The ablation runner reports median cost per arm, and flags task
  families whose arms tie. A prereg may set `pruneRule.maxCostRatio`.

### Amendment 2026-12-22: ablation runner removed

The script behind the 2026-12-04 instruction ablation (`ablation-eval`) had been used once and is gone.
Its pre-registrations and results stay in `evals/ablation/`; git history has the script if another
ablation is planned.

## References

- Code: `.claude/hooks/guard-bash.mjs`, `.claude/hooks/log-subagent.mjs`, `.claude/settings.json`, `scripts/verify-agent-report.mjs`, `scripts/verify-changed.mjs`, `scripts/worktree-prune.mjs`, `scripts/harness-eval.mjs`, `scripts/routing-eval.mjs`, `scripts/eval-new-case.mjs`, `scripts/build-eval.mjs`, `evals/harness/`, `evals/routing/`, `evals/build/`, `docs/agents/`, `.claude/skills/{batch-ship,ship-check,triage-maintenance,code-review,verify}/SKILL.md`, `.github/workflows/claude-code-review.yml`, `.github/workflows/eval-harness.yml`
- Related: [ADR 0021 (maintenance harness)](./0021-maintenance-harness.md), [ADR 0028 (architecture boundaries and ratchets)](./0028-typescript-architecture-boundaries.md), [ADR 0033 (evals gate harness changes)](./0033-evals-gate-harness-changes.md)
