# Harness uplift against "Unhobbling agent harnesses", part 2 (2026-12-13)

Source: Anthropic, [Unhobbling agent harnesses](https://claude.dev/blog/unhobbling-agent-harnesses/)
(Lance Martin, 2026-12-08). Follows [harness-audit-2026-12-08.md](./harness-audit-2026-12-08.md),
which reviewed the same post. That audit fixed boosters, hidden CI budgets, the score-only prune
rule and double review of identical content. It held back three changes because ADR 0033 gates
them on an eval:
- one Deep verifier instead of two;
- optional parity-checker and docs-steward dispatch;
- context-split review roles.

This change takes up the parts that survived review and pre-registers the eval that decides
them. What the 12-08 audit settled is not repeated here.

The post's numbers come from a toy support-desk benchmark. They show the direction of an effect,
not its size in this repo. Its largest effects were on process, not wording:
- a reviewer at every step: +89% cost;
- required delegation of fact-finding: +55%;
- undersized budgets.

## Changed

| # | Finding (the post's principle) | Change |
|---|---|---|
| 1 | Examined, not changed: under `/ship-check`, Deep `code-review`'s seams agent and `restura-parity-checker` look like the same sweep (duplicated fact-finding) | Two judge rounds showed the overlap is small. The parity checker confirms each backend's wiring exists. The seams agent reads validators and schemas against the changed wire shape, and sweeps renderer, `shared/`, importer and mock consumers. The new `mqtt-empty-payload-ipc` case is exactly that kind of defect: the validator exists, but its shape no longer matches. The ADR 0035 amendment records why the depth tiers stay. |
| 2 | `ship-check` ran the docs steward "always". `verify` required a parity-checker dispatch whenever more than one backend was touched, including refactors (delegation required, not offered) | **Docs steward:** it runs on its own trigger list (user-facing behaviour, protocol, security boundary, build/self-host, architecture), always runs when in doubt, and a skip is reported. `npm run docs:check` still runs every time. **Parity checker:** it is dispatched on its own trigger, a protocol, auth method or networked feature added or changed, including a renderer-only diff, because the backend it forgot is what the checker finds. For other backend-touching changes the main agent checks the call sites itself. `ship-check`'s parity trigger is unchanged. `verify-changed.mjs`'s MANUAL line says the same. |
| 3 | The CI security review started one verifier agent per Must-fix finding, each re-reading the same files (redundant review). ADR 0035 had already rejected one verifier per finding for `code-review` | One verifier takes the whole finding list, given findings and `file:line` only, not the first agent's reasoning. |
| 4 | The security auditor loaded all eleven surface sections (A–K) on every run, whatever the diff touched (fixed rulebook). The file was about 41 KB, of which the sections were about 24 KB | Core invariants, threat model, residual risks, open gaps, the general pass, the false-positive filter, the test map and the output format stay in `.claude/agents/restura-security-auditor.md` (about 20 KB). Each surface moved verbatim to `.agents/skills/restura-security-auditor/surfaces/<x>.md`, listed in a table with trigger paths. The auditor reads the files for the touched surfaces, plus any file a surface points to. Rule text is unchanged. |
| 5 | The Stop hook's docs-site reminder was keyed on the set of changed feature files, so it re-fired whenever another file changed: 15 blocks over 8 sessions in `stop-outcomes.log` (a nag standing in for a completion check) | It is now keyed on the branch name. It fires once per branch, and again after switching branches (one marker slot per git dir). A detached HEAD falls back to the file set. Its precision was not measured: only 2 of the 8 sessions map to a PR, and one of those changed `docs-site/` while the other did not. With the docs steward now conditional, an internal refactor under `src/features/` gets this reminder once and may get no steward run. That is the accepted trade. New test in `tests/claude-stop-hook.test.ts`: it fails on the old hook and passes on the new one. |
| 6 | `babysit-prs` and `triage-maintenance` run unattended (`/loop`, scheduled tasks) but were not told their budget and had no way to report a broken environment (hidden resource signals; no self-reporting). The CI jobs got this on 12-08 | Both state how long a run has (until the next tick, the scheduled run's limit, or one pass when self-paced). They finish what fits and hand the rest on. They end with a `Harness problems:` line when the environment blocked work, so an empty status means nothing changed. |

## Measurement (ADR 0033)

- **Pre-registered:** [`evals/ablation/2026-12-13-review-fanout-prereg.json`](../../evals/ablation/2026-12-13-review-fanout-prereg.json),
  committed with this change and before any trial. It is the regression gate exactly as
  `evals/harness/README.md` defines it:
  - all cases, 3 runs;
  - the noise pre-flight's half-width as the margin;
  - arm A (`main`) saved as the baseline ADR 0033 asks for;
  - arm B compared against it.

  A manipulation check counts a trial toward a row only if the transcript shows that row's path
  ran. Otherwise the row is reported as not decided.
- **New cases.** Both are real defects from outside the MCP and CLI-auth fingerprint, and both
  pass `--dry-run`:
  - `mqtt-empty-payload-ipc` (#1267 → #1268) is held out: a renderer IPC client against a
    main-process schema.
  - `postman-nested-oauth2-handle-plaintext` (#1238 → #1243) goes in train, with
    `leakTerms: ['nested OAuth2']`. The auditor's exporter rules already mention nested OAuth2
    params, so the harness has seen half of its lesson.

  The held-out split is 11 of 22 cases.
- **Not decided by an eval:**
  - **Row 3.** It needs CI. Before merge, run the `claude-security-review` label on 2 merged PRs
    that had Must-fix findings and compare with the original verdicts.
  - **Rows 5–6.** They change no reviewer.
  - **The `verify` parity wording.** The build eval does not invoke `verify`.
  - **Outside the eval overlay:** `scripts/verify-changed.mjs`, the Stop hook and workflows.
- **Not yet run.** The runs cost model usage, so they happen before merge, not in this change.
  Until they pass, the PR stays a draft.

## Not changed

- **Deep's two `verify` voters.** The two-voter vote is what keeps Deep's false-alarm rate down on
  high-risk paths. The post's cost argument is about reviewers between steps, not about one vote
  on finished work.
- **The Correctness / Standards / Spec axis split.** The post prefers splitting work by context
  over fixed roles. These axes do split by context: each reads different inputs (code and
  consumers, docs and ADRs, the issue). Reporting them separately keeps one axis from masking
  another (ADR 0035). Changing this needs its own arm.
- **`batch-ship`'s reviewer dispatch on the combined diff.** Seam bugs across branches are what it
  exists for.
- **The verify stamp, judge pin/record and 3-round caps.** These are completion criteria with
  bounded retries, which the post recommends.
- **The `/doctor prompt-audit` run.** It is an interactive Claude Code command, so it was not run
  here. `/triage-maintenance --harness-review` already says to run it.

## Review of this change

The `code-review` skill judged the branch at Deep depth.

**Round 1** found 3 Important findings, each confirmed 2/2:
- the docs cited a prereg file and cases that did not exist yet;
- a first cut dropped the Deep seams agent whenever the parity checker ran;
- the prereg could not decide most rows.

**Round 2** found that the narrowed seams scope and a footprint-based parity trigger still lost
coverage, and that the prereg departed from the ADR 0033 gate without saying so. Both changes
were reverted, and the prereg was rewritten to the gate as written. Round 2's Important findings
were accepted without a verifier vote.

Not recordable on this machine: `npm run verify:changed` cannot stamp a pass because
`scripts/__tests__/harness-eval.test.mjs:1594` fails on unmodified `main` here. A
`refs/notes/ai` ref appears in its temp repos, and other checkouts pass it. So
`--record-judge` refuses, and the verdicts are reported here rather than recorded.
