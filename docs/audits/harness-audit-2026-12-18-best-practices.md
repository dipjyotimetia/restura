# Harness audit against "Rethinking Claude Code best practices" (2026-12-18)

Source: [Rethinking Claude Code best practices](https://claude.dev/blog/rethinking-claude-code-best-practices/).
The post argues that best practice has moved from prompt wording to setup: let the model
steer, let auto mode approve, put what must never happen in deny rules, hooks and the
environment, and let tests, hooks, CI and a fresh reviewer do the checking.
Follows [harness-audit-2026-12-14-sdlc.md](./harness-audit-2026-12-14-sdlc.md).

## Already covered

| Recommendation | Where Restura has it |
|---|---|
| Lean `CLAUDE.md`: no folder tours, no shouted MUST/IMPORTANT, no "think hard" | `CLAUDE.md` is one import; `AGENTS.md` keeps only invariants no gate checks, under a 2200-byte budget (`tests/agent-docs-parity.test.ts`). None of the agent docs or skills use all-caps rules |
| Procedures live in skills, not prose | `verify`, `ship-check`, `batch-ship`, `babysit-prs`, `triage-maintenance`, … |
| Anything a tool can check goes to a tool | Biome per edit (`format-edit.mjs`), `architecture:check` ratchets, codegen freshness |
| Deny reads of secret files | `.claude/settings.json` `permissions.deny` (root `.env*`, `.dev.vars`, `~/.ssh`, `~/.aws`, gh and npm credentials) |
| A `verify` skill that runs the change | `.agents/skills/verify` + `scripts/verify-changed.mjs` (ADR 0032) |
| Run checks in a Stop hook | Partly. `stop-checks.mjs` sends Claude back once per distinct change when no passing verify run (or judge verdict on high-risk paths) covers it. It does not run the checks itself, and a second stop on the same content is let through |
| Protect files that decide what passes | Partly. `CODEOWNERS` lists `.github/`, `.claude/`, `REVIEW.md` and lockfiles, but the ruleset does not require code-owner review (single maintainer, so it would block every PR). This change adds the merge lane, `verify-changed.mjs`, the ratchet config and `cloud-setup.sh` to the list |
| Same CI on every PR, required checks by name | `main` ruleset requires `validate`, the static/build job, the docs job and dependency review, strict up-to-date |
| Short `REVIEW.md` with a nit cap | `REVIEW.md` caps Nits at 5 and Pre-existing at 3, and stops after three rounds |
| Fresh reviewer, separate from the author | `code-review` skill (fresh sub-agents), `claude-code-review.yml` reads `REVIEW.md` from the default branch |
| Separate security review | `restura-security-auditor`, `claude-security-review.yml` |
| Recurring bugs become rules | Escaped defects become eval cases (`triage-maintenance` stream 6); `verify`'s "turn misses into rules" |

## Gaps closed in this change

1. **Discarding uncommitted work was not blocked.** The post's test is "if Claude gets this
   wrong once, can you take it back?". `git reset --hard`, `git checkout -- <path>`,
   `git checkout .` or `git checkout <tree-ish> <path>`, `git restore` of the worktree,
   `git switch -f`, `git clean`, `git stash drop|clear` and `git worktree remove --force`
   fail it: unstaged edits have no reflog and `/rewind` does not
   undo shell commands. The post suggests plain `Bash(...)` deny rules, but those match
   command text only and miss `sh -c '…'`, `git -C dir …` and `cd x && …`. The rule went
   into `guard-bash.mjs` instead, which already parses those forms. It allows the safe
   variants (`git restore --staged`, `git clean -n`, `git stash pop`), points to
   `git stash push -- <path>` as the recoverable alternative, and has the same
   `RESTURA_ALLOW_DISCARD=1` escape hatch as the admin-merge rule. Long-option prefixes
   (`--har`) and flag clusters (`-qf`) count. A lone `git checkout <word>` is treated as a
   path only when that word exists on disk. Not covered: `rebase`/`merge --abort`, and
   anything run from a script, which the sandbox is for.
2. **Nested secret files were readable.** `Read(./.env)` covers only the root file. Added
   `**/` variants for `.env`, `.env.local`, `.env.*.local`, `.env.development`,
   `.env.production` and `.dev.vars`.
3. **Cloud sessions could not run the checks.** The cloud image puts Node 22 first on PATH.
   Restura pins Node 24.18.0 in `.nvmrc` and npm 12.1.0 exactly in `packageManager`
   (engine-strict), so `npm ci`, `verify:changed` and vitest failed in every cloud session
   and project thread, and the Stop hook's verify reminder could not be satisfied there.
   `scripts/cloud-setup.sh` installs the pinned toolchain (checksum checked against
   nodejs.org's `SHASUMS256.txt`), points the image's `node`/`npm`/`npx` at it while
   leaving its other global tools in place, and runs `npm ci --ignore-scripts`. The cloud
   environment's setup script calls it.
4. **Personal and project-level settings were undocumented.** Auto mode's trust list,
   the sandbox and project-thread instructions live outside the repo, so nothing told a
   contributor what to set. [`docs/agents/claude-code-setup.md`](../agents/claude-code-setup.md)
   now does.

## Recommended, not changed here (settings outside the repo)

- **Branch ruleset.** The `main` ruleset lets the Repository admin role bypass `always`.
  The post recommends taking yourself off the bypass list (the release bot's
  `pull_request` bypass can stay). Pin the required checks to the GitHub Actions app
  (`integration_id` 15368) so a status set by anyone with write access cannot satisfy
  them, and turn on "Require conversation resolution".
- **Cloud network.** The `dev` cloud environment allows every host. The post recommends
  Limited with package managers allowed, plus only the hosts sessions need (at least
  `nodejs.org` for `cloud-setup.sh`).
- **Code-owner review.** Turn on "Require review from Code Owners" once a second trusted
  maintainer joins, as `CODEOWNERS` already says. Until then the sensitive list only
  requests review.
- **Project-thread instructions.** Project threads in the cloud do not load the repo's
  deny rules and hooks, so CI is the only hard gate there. Suggested instructions are in
  the setup doc.

## Considered and skipped

- **Deny `gh pr merge *`.** The merge lane relies on `gh pr merge <n> --auto --squash`, which
  waits for required checks; `--admin` is already blocked by `guard-bash.mjs`.
- **Deny edits to `.claude/hooks/**` and `.claude/settings*.json`.** Harness work edits
  these routinely, and a deny rule cannot be lifted for one session. What covers them today
  is weaker than a deny rule: the Deep review tier in `REVIEW.md`, the judge reminder in the
  Stop hook, and the commit gate, which only logs unless `RESTURA_COMMIT_GATE=enforce`.
  Revisit if an agent is ever seen loosening its own checks.
- **A separate `scripts/check.sh`.** `npm run verify:changed` (per change) and
  `npm run validate` (full gate) already fill that role, and the Stop hook sends Claude back to run the former when no passing run covers the change.
- **Protected acceptance-test folder.** Red-first evidence in `batch-ship` and the
  no-weaken rule in `verify` serve the same purpose without a fixed folder.
