# Harness audit against "Designing better loops" (2026-12-13)

Source: Google Cloud, [Designing better loops: how to build reliable guardrails for multi-agent coding](https://cloud.google.com/blog/topics/developers-practitioners/designing-better-loops-how-to-build-reliable-guardrails-for-multi-agent-coding)
(Shirey, Fitch et al., 2026-12-12). It reports 1,300+ graded runs on self-contained Python repos and
a compute-marketplace simulation. The numbers show the direction of an effect, not its size here.
Follows [harness-audit-2026-12-13-unhobbling.md](./harness-audit-2026-12-13-unhobbling.md).

## Already covered

| Lesson | Where Restura has it |
|---|---|
| Builder-written tests share the builder's blind spots; grade against a hidden answer key | `evals/build` copies `hiddenTests` from the reference commit and grades `failToPass`/`passToPass`; held-out split and `leakTerms` in `evals/harness` |
| Prompting agents to "double-check" yields over-claims (8x in the post) | `scripts/verify-agent-report.mjs` checks worker reports against git and reruns the red-first command (`batch-ship`) |
| Seal the shortcut routes (web search for upstream patches, mocked credentials) | Eval runs deny WebFetch, WebSearch, `gh`, `curl`; `verify`'s "never weaken the check" rule |
| Ratchet gate: block regressions of passing tests | Ratchet baselines, `passToPass`, the commit gate in `.claude/hooks/guard-bash.mjs` |
| One lead, three or four specialists, fresh context per task | `batch-ship`: at most 5 worktree agents under a file-ownership plan |
| A judge from another model family | `eval-harness.yml` judges Sonnet runs with Opus |

## Gaps closed in this change

1. **Same-model second seat.** The post's strongest result: a same-family second reviewer passed
   87–100% of the first reviewer's misses, and mixing families or tiers with a hard-to-convince
   second seat fixed it. All in-loop reviewers ran on `model: inherit`. Now, at Deep depth,
   `code-review`'s seams correctness agent and its second verifier run on a different tier
   (`sonnet` under Opus/Fable, `opus` under Sonnet/Haiku). The second-seat brief treats commit
   text, comments and test names as claims, not evidence. This changes reviewer topology, so ADR
   0033 applies: pre-registered in
   [`evals/ablation/2026-12-13-cross-model-seat-prereg.json`](../../evals/ablation/2026-12-13-cross-model-seat-prereg.json),
   not yet run.
2. **No mutation testing.** In the post, 86% of runs left surviving mutants, and feeding survivors
   back as a repair list (two rounds) was what improved the tests. `npm run mutation:changed`
   (`scripts/mutation-changed.mjs`, Stryker with the Vitest runner) mutates changed `shared/`
   sources and runs only the tests that import them (about 15 s for `shared/protocol/binary.ts`).
   `ship-check` runs it when `shared/` source changes. Survivors on changed lines are killed
   or justified as equivalent, in two rounds at most. First run on `binary.ts`: score 73.3%,
   24 survivors, for example `bytes > maxBytes` → `bytes >= maxBytes` at line 147.
3. **Compaction erased working constraints.** The post kept rules across autocompaction by
   writing them to disk. `log-compaction.mjs` only logged. Now `session-start.mjs`, when
   `source` is `compact`, re-injects `$(git rev-parse --absolute-git-dir)/restura-task-notes.md`
   and the verify/judge state. When there are no notes yet, it asks the agent to write them
   there. `batch-ship` saves its ownership plan to that file up front. `AGENTS.md` is not
   changed, because it is at its always-loaded budget (`tests/agent-docs-parity.test.ts`).

## Not taken

- **Personality-trait personas (OCEAN).** The second-seat brief states the behaviour wanted
  (check claims, do not assume coverage) rather than a persona name.
- **Zero-mock gate.** `vi.mock` is legitimate across Electron and Worker tests. The risk the
  post saw, a mocked module standing in for the code under test, is what mutation testing
  exposes: a mutant survives when the real code is never run.
- **AST outlines instead of raw source.** The typescript-lsp plugin already serves symbol
  lookups.

## Dependency note

`@stryker-mutator/core` and `@stryker-mutator/vitest-runner` 10.1.1 are new dev dependencies:
about 9.3M weekly downloads, 3 maintainers, repo `stryker-mutator/stryker-js`, no install scripts,
no npm provenance attestations, 155 new transitive lockfile entries. `typed-rest-client` (the
dashboard reporter's client, unused here) pinned an old `qs` with moderate advisories. An
override lifts it to `^6.17.1`, so `npm audit` counts match `main`. Stryker's tsconfig
preprocessor needs the TypeScript JS API, which TypeScript 7 lacks, so `stryker.config.mjs`
points `tsconfigFile` at a missing file. Vitest transpiles on its own.
