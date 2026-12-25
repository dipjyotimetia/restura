# ADR 0043: Electron Git Runtime Hardening

**Status:** Accepted, 2026-11-07. Extends the renderer-compromise threat model of [ADR 0004](./0004-security-hardening.md) and [ADR 0026](./0026-electron-csp-and-permission-hardening.md) to the desktop Git integration.

## Context

The desktop Git dialog runs the user's installed `git` from Electron main (`runGit` in `electron/main/handlers/git-runtime.ts`) inside registered OpenCollection directories. Git reads repo-local config (`.git/config`) and hook scripts (`.git/hooks/*`), and several config keys name programs Git executes: hooks, `core.fsmonitor`, `core.sshCommand`, `diff.external`, and filter / merge / textconv drivers.

Two things make that a code-execution path:

- **Collection repos are untrusted.** A user clones a collection someone else wrote. A bare repository embedded in the working tree, or config shipped alongside it, must not be able to run a program when Restura runs `status`, `diff` or `commit`.
- **The renderer could write into `.git/`.** The renderer file API (`electron/main/storage/file-operations.ts`) allows reads and writes under registered collection directories. A compromised renderer (XSS in a response viewer, a malicious import) could write a `.git/config` filter driver or a hook, then trigger a Git operation and have main execute it — a renderer-to-main escape.

`runGit` already stripped `GIT_*` environment variables and emptied `core.fsmonitor` and `core.sshCommand`; hooks and `diff.external` were still honoured.

## Decision

- **Command-line overrides on every Git call.** `GIT_HARDENING_ARGS` prefixes each command with `-c` settings, which take precedence over every config file:
  - `core.hooksPath=<null device>` (`/dev/null`, `NUL` on Windows) — no repo hook runs;
  - `diff.external=` — no external diff program;
  - `core.fsmonitor=` and `core.sshCommand=` — kept from before;
  - `safe.bareRepository=explicit` — Git ignores a bare repository it discovers in the tree;
  - `merge.directoryRenames=true` (not hardening, added 2026-12-25) — a request one person adds to a folder the other renamed lands in the renamed folder;
  - Credential programs are not reset with `-c` (an empty `credential.helper=` would also drop the user's own keychain / Git Credential Manager helper). Instead, before any network command (`clone`, `fetch`, `pull`, `push`, `ls-remote`) main runs `git config --show-scope --get-regexp '^(credential\..*helper|core\.askpass)$'` and refuses with `repo-credential-program` when any match comes from the `local` or `worktree` scope, so a repo-configured credential helper or askpass program never runs while system/global helpers keep working. `SSH_ASKPASS` is stripped from the child environment alongside `GIT_*`.
- **Absolute git path.** `runGit` no longer spawns a bare `git`: on Windows libuv searches the child's cwd before `PATH`, so a cloned repo containing `git.exe`/`git.com` would run. `electron/main/security/git-resolve.ts` resolves git once through `resolveStdioCommand` (absolute `PATH` entries only, never the cwd; `.exe`/`.com` only, no `.cmd`/`.bat`), caches it, and spawns the absolute path. If git is not found, `runGit` fails with the `git-missing` error.
- **No renderer access to Git metadata.** `isPathSafe` and `isPathRealSafe` refuse any path with a `.git` component, for reads and writes (`hasGitMetadataSegment`). NTFS aliases (trailing dots/spaces, 8.3 names such as `GIT~1`) and symlinks that resolve into a `.git` directory are refused too. Reads are refused because `.git/config` can embed remote credentials. This narrows the drivers that `-c` cannot blanket-disable (their names are arbitrary) but does not remove the risk; see Consequences.
- Signing configuration (`commit.gpgSign`, `gpg.program`) is not overridden; signed commits keep working.

## Alternatives considered

- **Allowlist known-safe hooks.** Rejected: a hook is an arbitrary script, and whether it is "safe" depends on its contents, which the attacker controls. There is no allowlist that keeps husky working and blocks a planted `pre-commit`.
- **Per-repo trust prompt** (run hooks after the user trusts the repo, like an editor's workspace trust). Rejected for now: the renderer-write path means a trusted repo can still be modified by a compromised renderer after the prompt, and the prompt UI would itself need to live outside the renderer. Could be revisited once `.git/` writes are impossible from the renderer, which this ADR provides.
- **`GIT_CONFIG_*` environment variables** (`GIT_CONFIG_COUNT` / `GIT_CONFIG_KEY_n` / `GIT_CONFIG_VALUE_n`). Equivalent precedence to `-c`, but `runGit` deliberately strips every `GIT_*` variable inherited from the environment; mixing in some set by Restura makes that filter harder to audit. `-c` arguments are visible in the argv and in tests.

## Consequences

**Positive**

- A cloned repo or a compromised renderer can no longer get main to run a hook, external diff, credential helper or askpass program, or a planted `git.exe`, through Restura's Git dialog.
- The renderer cannot read `.git/config` credentials or plant config.

**Negative**

- User hooks (husky, commitlint, lint-staged, `post-merge` installers) do not run for commits, merges or pulls made in Restura. Users who rely on them commit from a terminal. `docs-site/.../guides/collections.mdx` says so.
- Filter / merge / textconv / gpg drivers configured in the repo still run (they cannot be blanket-disabled). The renderer cannot write them, but they remain a residual risk when the user opens a folder whose `.git/` came from elsewhere (a cloned or downloaded repo, an archive).
- A collection that the user intentionally keeps inside a bare repository needs an explicit `--git-dir`, which Restura does not pass.

## References

- Code: `electron/main/handlers/git-runtime.ts` (`GIT_HARDENING_ARGS`, `runGit`), `electron/main/storage/file-operations.ts` (`hasGitMetadataSegment`, `isPathSafe`, `isPathRealSafe`)
- Tests: `electron/main/__tests__/git-runtime-hardening.test.ts`, `electron/main/__tests__/file-operations.test.ts`
- Docs: [`docs/security.md` § Git on desktop](../security.md#git-on-desktop-electron)
- Related: [ADR 0004](./0004-security-hardening.md), [ADR 0026](./0026-electron-csp-and-permission-hardening.md)
