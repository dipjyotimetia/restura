# Harness uplift against "Unhobbling agent harnesses", part 2 (2026-12-13)

Source: Anthropic, [Unhobbling agent harnesses](https://claude.dev/blog/unhobbling-agent-harnesses/)
(Lance Martin, 2026-12-08). Follows [harness-audit-2026-12-08.md](./harness-audit-2026-12-08.md),
which reviewed the same post. That audit fixed boosters, hidden CI budgets, the score-only prune
rule and double review of identical content. It held back the reviewer-topology changes because
ADR 0033 gates them on an eval. This change makes those held-back changes and pre-registers the
eval that decides whether they stay. What the 12-08 audit settled is not repeated here.

The post's numbers come from a toy support-desk benchmark. They show the direction of an effect,
not its size in this repo. Its largest effects were on process, not wording: a reviewer at every
step (+89% cost), required delegation of fact-finding (+55%) and undersized budgets.

## Changed

| # | Finding (the post's principle) | Change |
|---|---|---|
| 1 | Under `/ship-check`, Deep `code-review`'s second correctness agent ("seams and combinations") and `restura-parity-checker` ran the same cross-backend consumer sweep on the same diff (duplicated fact-finding) | When ship-check dispatches the parity checker, it adds the literal line `Parity: covered by restura-parity-checker` to `code-review`'s `Extra context`. Deep's seams agent then skips only the per-backend wiring lookups the checker does. It still sweeps renderer, `shared/`, importer/exporter, store-validator and mock consumers, which the checker does not. The agent count is unchanged. Any other wording (the `verify` judge's facts, for example) leaves Deep as it was. ADR 0035 amendment. (Round 1 of the judge rejected a first cut that dropped the seams agent entirely: the parity checker walks a wiring checklist and never sweeps those other consumers.) |
| 2 | `verify` required a parity-checker dispatch whenever more than one backend changed, and `ship-check` ran the docs steward "always" (delegation required, not offered) | `verify`: the main agent checks the four call sites itself, since it already holds the diff. Both skills use one condition for the checker: more than one backend with logic outside `shared/protocol/`, or several branches. `verify-changed.mjs`'s MANUAL line says the same. The docs steward runs on its own trigger list (user-facing behaviour, protocol, security boundary, build/self-host, architecture), runs whenever in doubt, and a skip is reported. `npm run docs:check` still runs every time. |
| 3 | The CI security review started one verifier agent per Must-fix finding, each re-reading the same files (redundant review; ADR 0035 had already rejected one verifier per finding for `code-review`) | One verifier takes the whole finding list, with findings and `file:line` only, not the first agent's reasoning. |
| 4 | The security auditor loaded all eleven surface sections (A–K) on every run. The whole file was about 41 KB, of which the sections were about 24 KB, whatever the diff touched (fixed rulebook) | Core invariants, threat model, residual risks, open gaps, the general pass, the false-positive filter, the test map and the output format stay in `.claude/agents/restura-security-auditor.md` (about 19 KB). Each surface moved verbatim to `.agents/skills/restura-security-auditor/surfaces/<x>.md` behind a table with trigger paths, and the auditor reads the files for the touched surfaces only, plus any file a surface points to. Rule text is unchanged. |
| 5 | The Stop hook's docs-site reminder was keyed on the set of changed feature files, so it re-fired whenever another file changed: 15 blocks over 8 sessions in `stop-outcomes.log` (a nag that stands in for a completion check) | Keyed on the branch name, so it fires once per branch, and again after switching branches (one marker slot per git dir). A detached HEAD falls back to the file set. Its precision was not measured: only 2 of the 8 sessions map to a PR, and one of those changed `docs-site/` and one did not. The completion check stays `/ship-check`'s docs steward. New test in `tests/claude-stop-hook.test.ts`: it fails on the old hook and passes on the new one. |
| 6 | `babysit-prs` and `triage-maintenance` run unattended (`/loop`, scheduled tasks) but were not told their budget and had no way to report a broken environment (hidden resource signals; self-reporting). The CI jobs got this on 12-08 | Both say how long a run has (until the next tick, or the scheduled run's limit), to finish what fits and hand the rest on, and to end with a `Harness problems:` line when the environment blocked work, so an empty status means nothing changed. |

## Measurement (ADR 0033)

- **Pre-registered:** [`evals/ablation/2026-12-13-review-fanout-prereg.json`](../../evals/ablation/2026-12-13-review-fanout-prereg.json),
  committed with this change and before any trial. Arm A is `main` (533f624f) and arm B is this
  branch, which is the smaller arm. B is kept unless A beats it by the stated margins. A cost gap
  never keeps A.
- **New held-out cases**, so the review family can tell the arms apart this time (the 2026-12-04
  review family tied at 4/4/4). Both are real, `split: test`, and outside the MCP and CLI-auth
  fingerprint, and both pass `--dry-run`:
  - `mqtt-empty-payload-ipc`: renderer IPC client vs main-process schema, #1267 → #1268.
  - `postman-nested-oauth2-handle-plaintext`: export redaction vs desktop handle conversion,
    #1238 → #1243.
  The test split is now 12 of 22 cases.
- **What each task decides:**

  | Task | Decides |
  |---|---|
  | Review: harness eval, test split | Rows 1–2 |
  | Build: `grpc-no-deadline` | Row 2 on the authoring side |
  | Security: auditor runs on the two secret-handling defect cases | Row 4 |

  If A wins a task, the rows that task decides are reverted.
- **Not decided by an eval:**
  - **Row 3**, the CI security review's batched verifier. It needs CI to run, and it applies ADR
    0035's alternative 3, which was already accepted for `code-review`. The prereg names the
    revert trigger: a Must-fix dropped by the batched verifier that later proves real.
  - **Rows 5–6.** They change no reviewer.
- **Not yet run.** There is still no committed baseline under `evals/harness/baselines/`, and the
  runs cost model usage, so they happen before merge and not as part of this change. Until then,
  the PR stays a draft.

## Not changed

- **Deep's two `verify` voters.** The 12-08 audit listed "one verifier instead of two" as a
  candidate. The two-voter vote is what keeps Deep's false-alarm rate down on high-risk paths, and
  the post's cost argument is about reviewers between steps, not about one vote on finished work.
  Revisit if the eval shows a cost problem at Deep.
- **The Correctness / Standards / Spec axis split.** The post prefers splitting work by context
  over fixed roles. The axes do split context (each reads different inputs: code and consumers,
  docs and ADRs, the issue), and reporting them separately is what keeps one axis from masking
  another (ADR 0035). Changing this needs its own arm.
- **The verify stamp, judge pin/record and 3-round caps**: completion criteria with bounded
  retries, which the post recommends.
- **The `/doctor prompt-audit` run.** It is an interactive Claude Code command, so it was not run
  here. `/triage-maintenance --harness-review` already says to run it.
