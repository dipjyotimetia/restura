# Agent harness audit against "Unhobbling agent harnesses" (2026-12-08)

Source: Anthropic, [Unhobbling agent harnesses](https://claude.dev/blog/unhobbling-agent-harnesses/)
(Lance Martin, 2026-12-08). Its claim: structure that helped an older model can hold a newer one
back, so a harness should give the goal, the reasons and the completion criteria, and drop rules
that no longer earn their cost. The post's benchmark numbers come from a toy support-desk task and
are illustrative, not a measurement of this repo.

Scope: `AGENTS.md` and the nested `AGENTS.md` files, `docs/agents/`, `.agents/skills/`,
`.claude/agents/`, `.claude/hooks/`, `.claude/settings.json`, the unattended Claude workflows
(`claude.yml`, `claude-code-review.yml`, `claude-security-review.yml`, `dependabot-remediate.yml`)
and `evals/`. Manual review: the post's audit commands (`/doctor prompt-audit`,
`/claude-api harness-audit`) were not available where this ran.

## Already in line with the post

- **No boosters or scripted reasoning.** No IMPORTANT / MUST / CRITICAL, "double-check" or forced
  thinking tags anywhere in the agent-facing text. Effort goes through the setting
  (`effort: high` on the security auditor).
- **Short root instructions with reasons**: `AGENTS.md` is about 30 lines, cut on the evidence of
  the 2026-12-04 instruction ablation (`evals/ablation/`).
- **Narrow tools only where they hold a boundary**: CI `--allowedTools` lists, `guard-bash.mjs`
  (each rule names the incident behind it), `guard-generated-files.mjs`. The post keeps these.
- **Capped retries**: three fix rounds and three judge rounds, then ask a human.
- **Measurement exists**: harness, routing, build and ablation evals, and `skill-report`.

## Findings and what this change does

| # | Finding (post's principle) | Outcome |
|---|---|---|
| 1 | The same branch content could be reviewed by `code-review` twice: once as the `verify` judge (Deep), again in `/ship-check` (redundant review steps) | **Changed.** Judge pin and verdict now record a whole-branch signature, the report path and its SHA-256. `npm run verify:changed -- --status` reports `reviewReusable` only for a passing round-1 verdict pinned on a clean working tree, while the branch content and the report file are unchanged; `/ship-check` then uses that report (single-branch runs only). |
| 2 | The Stop hook asked for the judge at the end of any turn once checks passed, including turns that end mid-iteration (intermediate quality gate) | **Changed, only where it is safe.** With `RESTURA_JUDGE_GATE=enforce` the judge reminder waits until the judged files are committed, because the commit gate then asks first (bar its explicit skip and its release after two blocks). Under the default `observe` the reminder is the only prompt before a commit, so it still fires on uncommitted work. The cheap deterministic `verify` reminder is unchanged. |
| 3 | Unattended CI jobs set `--max-turns` and timeouts but never told Claude, and had no way to report a broken environment (hidden resource limits; self-reporting) | **Changed.** Each prompt now states its turn and time budget and asks for a `Harness problems` section (a `Harness problems:` line in the dependabot job's summary) when the environment blocked work. The security review now always posts when the environment blocked it, so silence means only "complete and clean". `claude.yml` has no prompt, so it gets the same through `--append-system-prompt`. |
| 4 | The ablation's prune rule read score only; its review family tied at 4 / 4 / 4, so that verdict was a default, not evidence (measure score and cost) | **Changed.** `scripts/ablation-eval.mjs` reports median cost per arm and family and each step's cost ratio, and flags families whose arms tie. A prereg that sets `pruneRule.maxCostRatio` drops a larger arm that wins on score but costs more than that. The committed 2026-12-04 prereg has no such field, so its result is unchanged. |
| 5 | All-caps emphasis (ONE, ONLY, FIRST, NOT, …) in skill, agent and CI prompt bodies (boosters) | **Changed** in `ship-check`, `batch-ship`, `babysit-prs`, `skill-report`, the parity checker and the Claude CI prompts. `improve-codebase-architecture` is vendored (`skills-lock.json`), so its wording stays upstream's. Skill descriptions were left alone (ADR 0033: description edits change routing). Also fixed a truncated sentence at the top of `batch-ship`. |
| 6 | Rules with no stated reason (say when and why) | **Changed.** `src/AGENTS.md` now says why not `window.localStorage` (`createPersistedStore` and Dexie on both targets, ADR 0014; ratchet in ADR 0028); `batch-ship` says why inline snapshots only. |
| 7 | Security auditor's "Known open gaps" can go stale (remove outdated rules) | **Changed.** See "Auditor gap list" below. |
| 8 | No recurring check against these patterns | **Changed.** `/triage-maintenance --harness-review` now carries this checklist, including running the audit commands when they exist. |

## Eval-gated: not changed here

ADR 0033 requires a before/after eval for any change to reviewer topology, skill descriptions or
routing. `evals/harness/baselines/` holds no committed baseline yet, so the gate cannot be applied
until one exists (`Eval harness` workflow with `save-baseline`, plus the calibration run and judge
read-back in `evals/harness/baselines/README.md`). These stay as they are until then:

| Candidate (post's principle) | Eval to run |
|---|---|
| `code-review` at Deep: one `verify` agent instead of two (redundant review) | Harness regression gate, all cases, 3 runs, `--harness-ref` before vs after; keep only if recall and precision hold and cost falls. |
| `/ship-check` and `verify`: parity checker and docs steward offered when worthwhile rather than required (mandatory delegation) | Same gate; ADR 0032 named this fold as the suite's first use. |
| `code-review`'s fixed Correctness / Standards / Spec sub-agents vs one reviewer that splits work by context (fixed roles) | Same gate, Standard and Deep depths separately. |
| Next ablation: set `pruneRule.maxCostRatio`, replace the review cases that tied | New prereg, committed before any trial. |

## Kept on purpose

- **"Done means verified" appears in `AGENTS.md`, the `verify` skill description and the Stop
  hook.** Each reaches a different moment: the always-loaded rule, the routing trigger, and the
  turn-end reminder. The root line was in the arm that won the ablation, and the description is
  routing text under ADR 0033.
- **`ship-check` re-lists its gates instead of calling `npm run validate`.** `validate` stops at
  the first failure (`&&`); `ship-check` must run every gate so one report shows every blocker.
- **`batch-ship` and `triage-maintenance` step lists.** Their order guards stateful operations
  (pushes, the merge lane, worktree pruning, watermarks), and most steps state their reason,
  which is where the post says prescribed steps still belong.
- **Per-turn `verify` reminder.** It is deterministic, cheap and deduplicated per content state;
  the post's cost argument is about model reviewers, which item 2 addresses.

## Auditor gap list

Checked against the code on 2026-12-08. Two of the five entries had been fixed weeks earlier
and were still listed, so the auditor would have reported fixed code as a known gap:

| Gap | Status | Fixed by |
|---|---|---|
| Body limits on `/api/proxy`, `/api/grpc`, `/api/grpc/reflection`, `/api/mcp` | Mostly fixed: every route streams under a cap; narrowed to the remaining residue (`/api/proxy` on the 64 MB default, no hono `bodyLimit` on `/api/mcp`) | #1338, #1342, #1394 |
| Codegen prints the inline proxy password despite `maskSecrets` | Fixed: removed | #1340 |
| Cookie jar has no size cap | Open: kept, with the append sites named | - |
| OAuth2 editor fetches outside url-validation, token stored inline | Partly fixed: fetches go through the guarded transport (#1341); narrowed to the inline storage | #1341 |
| Mock-server and `deepLink:fetchImport` IPC not rate-limited | Open: kept, with file pointers | - |

Each remaining entry now carries the date it was last checked, and the list says to delete an
entry in the PR that fixes it. Not changed here: the comment at `worker/handlers/grpc.ts` that
says `maxBytes` only pre-checks a declared Content-Length is stale since #1342 (product code, out
of scope for a harness change).

## Independent review of this change

The `code-review` skill judged the branch at Deep depth. Round 1 had 3 Important findings, each confirmed 2/2:
- the first cut edited the vendored `improve-codebase-architecture` skill, which broke `skills:check`;
- the reuse signature counted untracked files that the judge's diff never shows;
- the new `src/AGENTS.md` reason named electron-store for desktop persistence, which contradicts ADR 0014's 2026-12-04 amendment.

Two more were downgraded to Nits 2/2:
- the Stop hook deferral under the default `observe` gate;
- whether reuse counts as a topology change.

All five were fixed as described in the rows above. So were the Nits on round-2 reports, report binding, prompt wording and duplicated code in the ablation runner.

Round 2 reviewed the fixes: 0 Important, 6 Nits, verdict PASS. The Nits are left as follow-ups
rather than looped on, as REVIEW.md asks:
- `reviewReusable` should also require `depth === 'deep'` and `round === 1` exactly;
- the Stop hook should read the judge mode through the same helper as the commit gate;
- under `enforce`, the `verify` skill's "commit first, then pin" route to a reusable report is
  blocked by the commit gate itself;
- the Stop hook comment overstates what the commit gate denies (the docs here are already
  corrected).

The two wording Nits are fixed in the ADR and in this record.

One pre-existing gap was reported and is not fixed here. The judge verdict is keyed to a
`judgeSignature` that also covers untracked high-risk files, but `--include-uncommitted` adds only
`git diff HEAD`, so a new untracked high-risk file can count as judged without being seen. The fix
belongs in `verifyStatus` / `--start-judge`, for example by refusing to pin with untracked judged
files.
