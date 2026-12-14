# Harness audit against "Reinvent the SDLC around superintelligence" (2026-12-14)

Source: xAI, [Reinvent the SDLC around superintelligence](https://grok.com/news/reinvent-the-sdlc-around-superintelligence).
The post argues for shaping the environment agents work in, rather than checking each change
by hand. Its ranking of guidance from strongest to weakest is: the codebase itself, then
static analysis, verification, prose rules, and human review last. A correction lower down
has to be repeated more often.
Follows [harness-audit-2026-12-13-guardrails.md](./harness-audit-2026-12-13-guardrails.md).

## Already covered

| Lesson | Where Restura has it |
|---|---|
| Turn judgement into mechanical constraints, enforced in CI | `sourcePatternRatchets` in `scripts/architecture.config.mts`, `scripts/biome-ratchet.mjs`, `architecture:check` |
| Give agents a feedback loop from the running software | `verify` skill and `scripts/verify-changed.mjs`, Electron smoke runs, the `run` skill |
| Decide on the evidence before the fix | Red-first commands in `batch-ship`, checked by `scripts/verify-agent-report.mjs` |
| Ablate rules: remove one, rerun tasks, compare | `scripts/ablation-eval.mjs` with pre-registered prune rules (`evals/ablation/`), ADR 0033 |
| Rule lists go stale, so review them | `triage-maintenance --harness-review` (quarterly) |
| Recurring failures change the environment | Escaped defects become eval cases (`triage-maintenance` stream 6); `verify`'s "turn misses into rules" |

## Gaps closed in this change

1. **Suppressions were invisible.** The post warns that agents copy a suppression along with
   the code around it, until it looks like the local norm. `biome-ratchet.mjs` counted Biome
   warnings, but a suppressed finding is not a warning, so `biome-ignore` and
   `@ts-expect-error` comments could grow without limit. That included 65
   `noExplicitAny` ignores, almost all in tests, which are what agents copy most. The ratchet
   now also counts suppression comments in every source file git tracks or would track, tests
   included, under `suppression:<rule>` keys. Counts may only go down. A file is skipped as
   generated only when its leading comment block carries a generator banner (`@generated`, or
   AUTO-GENERATED with DO NOT EDIT), so prose lower in a hand-written file cannot exempt it.
   `verify-changed` runs a fast `--suppressions-only` pass whenever lintable files change, so
   the loop flags a new suppression before CI does. Like the full run, it also fails when a
   count goes down until the baseline is lowered with `npm run lint:ratchet -- --update`.
   `suppression:lint` starts at 4: those are banner templates in the generator scripts
   (`scripts/gen-*-types.mjs`, `scripts/build-sandbox-libs.mjs`), counted on purpose so a new
   blanket `biome-ignore-all` is still noticed.
2. **Dead directives removed.** Biome is the only linter, so the five `eslint-disable` comments
   in the renderer, and five in one test, suppressed nothing. They only taught the next reader
   that suppressing was the habit. They are now plain comments, or deleted where they gave no
   reason. The ratchet holds `eslint-disable` at zero outside generated code.
3. **"Turn misses into rules" went straight to prose or a verify step.** `verify` now says to
   fix the example the agent copied first. It then names the layers in order of strength: a
   code or API change, then a ratchet, lint rule, type or test, then a verify step. A REVIEW.md
   prose row comes last. The quarterly harness review now asks, for each prose rule, whether a
   check could enforce it. It also reads the suppression rows against the code.

None of this changes a skill description, routing or reviewer topology, so ADR 0033's eval
gate does not apply.

## Not taken

- **Formal methods (TLA+, Alloy, Lean and others).** The post keeps them for state-heavy flows
  and intricate algorithms. The candidates here are the sync merge and conflict states
  (`src/features/sync/`) and the OAuth2 and refresh flows. Modelling one is a product
  decision, not a harness change.
- **A map and CLI for driving each feature.** The post suggests a small CLI and a map of how to
  reach each feature, tested by an agent new to the setup. Restura has the `run` skill and
  Playwright e2e, but no per-feature reachability map. Writing a correct one needs the app
  running, so it is left as a follow-up.
- **A bot that turns user reports into fixes.** It would need production feedback channels
  and write access beyond this repo. The escaped-defect eval loop covers the part that fits.
- **Open items from 2026-12-13.** The cross-model second-seat eval and mutation-test selection
  through transitive imports are not covered by this post's lessons. Both stay open.
