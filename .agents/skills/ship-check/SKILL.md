---
name: ship-check
description: "Run Restura's full ship-readiness gate (what `npm run validate` covers plus what it misses: reviewers, docs parity, combined-diff integration for multiple branches) and triage failures to file:line. Use before opening/merging a PR, 'is this ready to ship', or 'review my branch(es)'."
argument-hint: '[--quick | --full] (default: scope to the current diff)'
allowed-tools: Bash, Read, Grep, Glob, Agent, Skill
---

You are running the Restura ship-readiness gate: run the gates below, collect results, and produce one consolidated checklist. Run every gate even after a failure, so one report shows everything that blocks the ship.

Scope: `$ARGUMENTS`. If `--quick`, skip builds, e2e, and bundle size. If `--full`, include them. Default: run the core gate + builds, skip e2e unless the diff touches protocol/transport code.

**Multiple branches/PRs**: if `$ARGUMENTS` names more than one branch or PR, start with `npm run integration-check -- <branches> --keep` (add `--e2e` if protocol/transport/UI is touched). Report merge conflicts and the file-overlap matrix up front; any overlap on a non-registry file is a planning defect (those PRs should be one PR). Then review the **combined** result, because seam bugs are invisible per branch: the security auditor runs per branch (only where a branch touches a boundary), while `/code-review`, the parity checker and the docs steward run once on the combined diff (`git diff <base>..HEAD` in the kept worktree) with the overlap matrix as context. Remove the kept worktree afterwards. `/ship-check` only reviews; it never merges or opens PRs, so it works before any PR exists. Merging is a separate, later step through the merge lane (`gh pr merge <n> --auto --squash`), which updates each PR onto current `main` one at a time and re-runs CI on the combined result.

Determine the diff under review: `git diff --stat main...HEAD` and `git status --porcelain`.

## Gates (run all; capture pass/fail + output)

1. **Type-check (all projects)** — `npm run type-check:all`. NOTE: plain `type-check` only covers the renderer; this is the real gate. If it fails but renderer is clean, the error is in worker/electron-main/cli/echo/http.
2. **Lint** — `npm run lint`.
3. **Codegen freshness** — `npm run verify:opencollection-types` and `npm run capabilities:check`. On failure, the fix is to regenerate (`gen:opencollection-types` / `capabilities:matrix`), not hand-edit.
4. **Unit/integration + coverage** — `npm run test:run`.
   **Mutation (only when the diff changes non-test source under `shared/`)**: after the tests pass, `npm run mutation:changed`. It mutates the changed files (up to 6) and runs only the tests that import them, so it takes seconds to minutes. It writes a repair list to `$(git rev-parse --absolute-git-dir)/restura-mutants.md`, with survivors on lines this branch changed listed first. Those block (exit 1): kill each one with a test that fails on the mutant, or name it in the PR as equivalent (same behaviour) with one line of why. Survivors on unchanged lines are context only. Over 6 files it also exits 1 and names the rest; run it again with `--files <rest>`. It also exits 1 when no test in the root Vitest config imports a file: add one. CLI tests (`cli/` has its own config) are listed as not run; a survivor only they would kill can be justified by naming that test. Two fix rounds at most, then report what is left. Exit 2 means the run itself failed: fix that first, never read it as a pass. Tests that pass are not evidence that they catch bugs (docs/audits/harness-audit-2026-12-13-guardrails.md).
5. **Agent review fan-out** — dispatch every applicable reviewer in parallel (one message, several Agent calls: they are independent, and serializing them wastes the wall-clock of every faster agent):
   - `restura-security-auditor` — if the diff touches `shared/protocol/`, `electron/main/security/` (DNS/broker guards, secret-handle store), `electron/main/storage/userdata-guard.ts`, `electron/main/ipc/` (validators, rate limiter), `worker/shared/dns-guard-node.ts`, secret stores, sandboxes, or adds a `*-handler.ts`. Also confirm the relevant `tests/security/*` passed in step 4.
   - `restura-parity-checker` — if the diff adds/changes a protocol, auth, or networked feature (it also reviews `cli/` executors). With several branches, pass it every branch's diff so duplicate transforms across branches are visible.
   - `restura-docs-steward` — when the diff changes user-facing behaviour, a protocol, a security boundary, build or self-host, or makes an architectural decision (its own trigger list). CI has no content-parity gate, so when in doubt run it. For refactors, tests, tooling and internal renames, skip it and say so in the checklist. Run `npm run docs:check` every time.
   - **Fresh-context code review** — first run `npm run verify:changed -- --status`. When it reports `"reviewReusable": true`, the `verify` judge already ran this same `code-review` skill (rubric from `origin/main`, never Quick on those paths) as a round-1, whole-branch review of exactly the current content, pinned on a clean tree, and recorded a pass: use the report at the `report` path it prints as this gate's result and say so in the checklist, instead of reviewing the same content twice. This applies to a single-branch run only: a combined multi-branch diff always gets its own review. Otherwise, for any non-trivial diff, invoke the repo's `code-review` skill (`.claude/skills/code-review`, three parallel axes: Correctness, Standards, Spec) against the same base. A reviewer that did not write the code is not influenced by the authoring session's reasoning; the agents above check domain properties, its Correctness axis checks bugs, edge cases, error paths and cross-harness seams, picks Quick/Standard/Deep from the diff (`REVIEW.md`) and verifies Important findings before posting them. Treat its **Important (blocking)** Correctness findings as ship blockers; `Nit` and `Pre-existing` never block.
6. **Builds** (unless `--quick`) — `npm run build` and `npm run electron:compile`. Start these as **background Bash** in the same message as the agent dispatch so they overlap the fan-out — running them afterwards serializes the two slowest gates. `electron:compile` includes `verify-packaged-main-requires.mjs --check-dev-dependencies`.
7. **Desktop launch** (unless `--quick`, and only when the diff touches `electron/`, `electron-builder.json`, or `scripts/smoke-electron.mjs` / `scripts/smoke-packaged-electron.mjs` / `scripts/smoke-unpacked-electron.mjs` / `scripts/verify-packaged-main-requires.mjs` / `scripts/verify-asar-renderer.mjs`): `npm run electron:build:web` if `dist/web/index.html` is missing, then `npm run electron:smoke:unpacked`. That is the unpackaged `RESTURA_SMOKE=1` launch. If `dist/installers` already contains an `app.asar`, run the two asar verifiers and `node scripts/smoke-packaged-electron.mjs` as well. On `--quick`, say the launch was not run.
8. **Bundle size** (only `--full`) — `npm run size`.
9. **e2e** (only `--full`, or if protocol/transport changed) — `npm run test:e2e`.

## Output

Produce a checklist. For each gate: ✅/❌ and a one-line result. For every failure, give the `file:line` (parsed from the tool output) and the minimal fix. End with a verdict: **READY** (all green) or **NOT READY** (list the blocking items). If there are failures, offer to fix them — start with type-check and codegen, which are usually mechanical.

```
## Ship-check — <branch>
| Gate | Result |
|------|--------|
| type-check:all | ✅ / ❌ <first error file:line> |
| lint | … |
| codegen freshness | … |
| tests + coverage | … |
| mutation | … / skipped (no `shared/` source changed) |
| security audit | … |
| parity | … |
| docs parity | … |
| code review | … |
| build | … |
| desktop smoke | … / skipped (diff does not touch Electron launch paths, or `--quick`) |
Verdict: READY / NOT READY — <blockers>
```

## PR marker

When the verdict is **READY**, print this line for the PR body (one per branch, using the branch's current HEAD sha):

```
<!-- restura:ship-check verdict=READY sha=<full HEAD sha> -->
```

`claude-code-review.yml` skips its automatic review when the PR body carries a READY marker for the PR's exact head sha — the local fan-out already covered it. The CI review only triggers on open/ready/reopen, so the sha must be the HEAD you push before opening the PR; if you push more commits first, re-run `/ship-check` and update the marker. The `claude-review` label always forces a run. Never write the marker for a NOT READY verdict or a sha you did not check.
