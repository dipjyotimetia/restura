# CI/CD & Release Pipeline

This document describes Restura's continuous-integration and release pipeline,
the supply-chain security layers it ships with, and the **one-time repository
settings a maintainer must enable** to make the whole thing enforceable.

Day-to-day maintainer procedures (setup, release steps, retry/rollback,
checklists) start in the [operations runbook](./RUNBOOK.md). Keep this file for
pipeline detail and one-time GitHub settings.

The workflow files themselves are the source of truth; this doc explains the
intent and the manual steps that can't live in a file (branch protection,
secret scanning, required reviewers, secrets).

---

## Workflows at a glance

| Workflow                  | File                                             | Trigger                                  | Purpose                                                                                                                                                                 |
| ------------------------- | ------------------------------------------------ | ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **CI**                    | `.github/workflows/ci.yml`                       | PR + push to `main`, plus nightly `17 3 * * *` (forces app and pack smoke) | Type-check, lint, format, codegen gates, unit/integration tests, build, bundle size, e2e (web + Electron), docs build, PR preview deploy.                               |
| **CI runner retry**       | `.github/workflows/ci-runner-retry.yml`          | CI completion (`workflow_run`)           | When a first-attempt CI run fails and a job was abandoned by its hosted runner (concluded `cancelled` with zero steps, seen on the macOS pack-smoke leg), re-runs that job (and the jobs that depend on it, such as the gate) once. Other failed jobs stay failed, so real failures, timeouts and user cancels never get a free retry. Skips a run whose branch already has a newer CI run, so the re-run cannot cancel it through CI's concurrency group. Checks out nothing; calls the Actions API only. |
| **CodeQL**                | _GitHub default setup_ (no workflow file)        | PR + push to `main`, weekly              | SAST over `javascript-typescript`. Managed in **Settings → Code security → Code scanning**, not a committed workflow.                                                   |
| **Scorecard**             | `.github/workflows/scorecard.yml`                | push to `main`, weekly, branch-prot edit | OpenSSF supply-chain posture score + badge.                                                                                                                             |
| **Merge lane**            | `.github/workflows/merge-lane.yml`               | push to `main`, CI completion, `pull_request_target` (`auto_merge_enabled`, `unlabeled`, `reopened`), every 30 min, manual | Keeps one auto-merge PR at a time up to date with `main` so its required checks run on the real tip (see [Merging](#merging-the-merge-lane)). `pull_request_target` is a wake-up only; the workflow checks out `main`. |
| **Claude Code Review**    | `.github/workflows/claude-code-review.yml`       | `pull_request_target`: PR opened / ready / reopened; `claude-review` label | Sonnet review of the PR. The workflow file, `REVIEW.md`, and `.agents/skills/code-review/` are taken from the default branch, so a PR cannot loosen the rules it is judged by. The plugin job never checks out PR code (it reads the diff through `gh`). The skill job also checks out only the default branch. It fetches the PR merge commit as git objects (`pr/merge`, never checked out) and the model reads it through `git diff` / `git show`. So the project config Claude Code loads (`CLAUDE.md`, `.mcp.json`, `.claude/`, rules) is never the PR's (Scorecard Dangerous-Workflow). No PR package scripts run. The plugin job skips drafts, bots, forks, and docs/lockfile-only PRs. A `REVIEW.md`, code-review skill, or `.github/workflows/claude-code-review.yml` edit is still reviewed. The skill job runs only on the `claude-review` label, and only when the scope check is true, the PR is same-repo, and the author is not a bot. It does not skip drafts. PRs whose body carries a `/ship-check` READY marker for the exact head sha (`<!-- restura:ship-check verdict=READY sha=<sha> -->`, the local review already ran) are skipped by the plugin job. The label forces the plugin job when the scope check is already true (a docs-only or lockfile-only PR stays skipped). It is the only way the Correctness/Standards/Spec `code-review` skill job starts. Both jobs follow `REVIEW.md` (evidence rule, Important / Nit / Pre-existing tags, nit cap, skip paths). The plugin prompt treats the fourth round as a rethink; `REVIEW.md` and the skill cap findings after three rounds. |
| **Eval harness**          | `.github/workflows/eval-harness.yml`             | manual dispatch (harness or routing); `eval-harness` label runs the harness test split only; observe mode on a same-repo, non-draft, non-bot PR that touches `REVIEW.md`, `.github/workflows/eval-harness.yml`, or the `code-review` skill | **Costs money** (real model calls). The label path is suite `harness`, split `test`, 3 runs. Routing is `workflow_dispatch` input `suite: routing` only. Observe mode is not a gate: one harness test-split run, $4 cap, judge once, compared with the latest `evals/harness/baselines/*.json`, `continue-on-error`, and it skips the model call when no baseline JSON is committed (ADR 0033). Events are `opened`, `synchronize`, `reopened`, and `labeled` — marking a draft ready does not start it until the next push. Forks never get the secret. The reviewer's Bash runs in the Claude Code sandbox with egress limited to the Claude API hosts and the npm registry (`sandbox: off` only to diagnose the sandbox). `save-baseline` also uploads a summary-only baseline to commit under `evals/harness/baselines/`. Uploads `.claude/metrics/evals/`. Never runs on push; not a required check. |
| **Dependency Review**     | `.github/workflows/dependency-review.yml`        | PR                                       | Blocks PRs that add high-severity-vulnerable or disallowed-license deps; warns on new deps with an OpenSSF Scorecard below 3.                                            |
| **Formal models**         | `.github/workflows/formal-models.yml`            | PR / push touching `docs/learning/models/**`, the checker or `.github/tools/quint/**`, manual | Runs `npm run models:check`: typechecks, tests and exhaustively model-checks the Quint learning models (TLC through `quint verify --backend tlc`), including two negative controls that must fail. |
| **Workflow lint**         | `.github/workflows/workflow-lint.yml`            | PR / push touching `.github/**`, weekly, manual | [zizmor](https://docs.zizmor.sh) static analysis of every workflow and action; SARIF to code scanning (category `zizmor`); fails on medium+ findings. |
| **Security Audit**        | `.github/workflows/security-audit.yml`           | weekly, manual                           | Non-blocking `npm audit --audit-level=critical` (visibility net; Renovate and alert remediation are the fix path).                                                                           |
| **Renovate auto-approve** | `.github/workflows/renovate-auto-approve.yml`    | PR (Renovate only, auto-merge queued by Renovate) | Approves (as restura-bot) the patch/minor updates Renovate queued for auto-merge; GitHub merges once required checks pass (see §4).                                  |
| **Dependabot alert remediation** | `.github/workflows/dependabot-remediate.yml` | Every 5 days + manual | Claude fixes open Dependabot alerts; a policy gate checks the patch and restura-bot opens and auto-merges the PR (see §4). |
| **Release**               | `.github/workflows/release.yml`                  | manual only (`workflow_dispatch` on `main`) | One run: check CI is green → bump the version on `main` → tag, notes, SBOM → desktop installers and provenance → Docker (only if `publish_docker` is ticked) → Cloudflare → npm CLI → publish. Also cuts betas and retries a failed version. |
| **Release targets**       | `.github/workflows/release-{desktop,docker,web}.yml`| Called by `release.yml` only | Desktop installers and their provenance; Docker image and its provenance; Cloudflare Worker, Pages and docs deploy. |
| **Release signing check** | `.github/workflows/release-signing-check.yml`    | weekly, manual, signing config on `main` | Signs the macOS app with the real Developer ID cert (no notarize, no publish) so signing regressions surface before release day.                                        |
| **VS Code extension**     | `.github/workflows/extension-vscode-release.yml` | tag `vscode-v*.*.*` + manual dry-run     | Package + publish `restura-vscode` to the VS Code Marketplace + Open VSX; attach `.vsix` to a GitHub release.                                                           |
| **Chrome extension**      | `.github/workflows/extension-chrome-release.yml` | tag `chrome-v*.*.*` + manual dry-run     | Build + zip the MV3 bundle, upload to the Chrome Web Store; attach `.zip` to a GitHub release.                                                                          |
| **Claude Code**           | `.github/workflows/claude.yml`                   | issue and PR comments, `@claude` from OWNER/MEMBER/COLLABORATOR | Interactive Claude on an issue or PR thread. |
| **Claude Security Review** | `.github/workflows/claude-security-review.yml`  | `pull_request` opened / ready / reopened / `claude-security-review` label | Security review. Checks out the PR merge ref. This workflow is `pull_request`, not `pull_request_target`. |
| **Deep Review**           | `.github/workflows/deep-review.yml`              | `pull_request` opened / pushed / reopened / ready | Runs [deep-review](https://github.com/dipjyotimetia/deep-review) on the owner's pull requests, on the Claude subscription. Posts only findings that survive a second check and keeps one summary comment current. Runs on every push, but reviews only what changed since its last review (all of it again when `main` was merged in). Red when a critical finding is open or part of the change was not reviewed. Not a required check: it skips bots, forks and drafts, and GitHub counts a skipped job as passed. Settings: `.github/ai-review.yml`, read from the target branch. Built from a pinned commit until deep-review has a release. |
| **Stale issues and PRs**  | `.github/workflows/stale-management.yml`         | weekly Sunday `0 0 * * 0`, plus manual   | Closes stale issues and PRs. |
| **Release feed**          | `.github/workflows/release-feed.yml`             | called from `release.yml`, plus manual   | Builds `releases.json` for the in-app release notes and deploys the `restura-releases` Pages project. |
| **Download stats**        | `.github/workflows/download-stats.yml`           | weekly Sunday `0 22 * * 0`, plus manual  | Counts installer downloads on GitHub Releases (total, by platform, newest releases, most downloaded files, weekly history) and keeps them in one open issue labelled `download-stats`, which the stale workflow leaves alone. |

> Releases are **never** cut on an ordinary merge to `main`. One manual run of the Release workflow does everything, for a stable release, a beta or a retry. Extensions publish from a pushed `*-v*` tag. See the [release runbook](#release-runbook) below and the dedicated [extension release runbook](./EXTENSION_RELEASE.md).

---

## Supply-chain security layers

The threat model, the incident runbook and the review cadence live in
[`SUPPLY_CHAIN_HARDENING.md`](./SUPPLY_CHAIN_HARDENING.md); user-facing
verification steps are in [`SECURITY.md`](../SECURITY.md#verifying-downloads).

| Layer                          | Where                                  | What it gives you                                                                    |
| ------------------------------ | -------------------------------------- | ------------------------------------------------------------------------------------ |
| **SAST**                       | CodeQL (default setup)                 | Code-scanning alerts on the app source.                                              |
| **Workflow lint**              | zizmor (`workflow-lint.yml`)           | Template injection, excessive permissions, credential persistence, cache poisoning, unpinned/impostor actions. |
| **Supply-chain scoring**       | OpenSSF Scorecard                      | Public score + SARIF; backs the README badge.                                        |
| **Dependency gate**            | `dependency-review-action`, Renovate   | High-severity / disallowed-license deps blocked at PR; weekly update + vulnerability PRs. |
| **No install scripts in CI**   | `npm ci --ignore-scripts` for repo deps | A dependency's install script never runs in CI or release jobs; jobs `npm rebuild` only the approved packages they need. Pinned tools under `.github/tools/` follow their own `allowScripts`. |
| **Install-script review**      | `allowScripts` + `npm run lockfile:check` | Every lockfile entry with an install script needs a reviewed `true`/`false` decision in `package.json`. |
| **Lockfile sources**           | `npm run lockfile:check`               | Every committed lockfile resolves only from `registry.npmjs.org` with an `integrity` hash. |
| **Registry signatures**        | `npm audit signatures`                 | Release `desktop`, `build-cli`, `build-web` and `deploy-web`. PR/push CI (`ci.yml`) no longer runs it: the npm attestations endpoint kept returning non-JSON to runners. |
| **Imported skill integrity**   | `npm run skills:check`                 | `.agents/skills/*` must match the hashes in `skills-lock.json`.                      |
| **Build provenance (npm)**     | npm trusted publishing (OIDC)          | `restura-cli` published without any npm token; provenance attached automatically.    |
| **Build provenance (desktop)** | `actions/attest-build-provenance`      | Signed provenance for every installer, minted in `attest-desktop` (no npm code).     |
| **Build provenance (image)**   | `actions/attest-build-provenance`      | Signed provenance for the GHCR image, minted in `attest-image` and pushed alongside it. |
| **Container CVE scan**         | `aquasecurity/trivy-action`            | Image scanned on publish; results in code scanning (report-only, `ignore-unfixed`).  |
| **SBOM**                       | `@cyclonedx/cyclonedx-npm`             | CycloneDX SBOM (JSON + XML) attached to every GitHub release.                        |
| **Signed + notarized desktop** | electron-builder + Apple notary        | macOS/Windows code signing when certs are configured.                                |

### Verifying attestations

```bash
# Desktop installer (download from the release first)
gh attestation verify Restura-<version>.dmg --repo dipjyotimetia/restura

# GHCR image
gh attestation verify oci://ghcr.io/dipjyotimetia/restura:<version> \
  --repo dipjyotimetia/restura

# npm CLI provenance
npm view restura-cli --json | jq .dist.attestations
npm audit signatures   # in a project that depends on restura-cli
```

---

## One-time maintainer setup

These cannot be committed to the repo — enable them in the GitHub UI / CLI.

### 1. Branch protection on `main`

**Settings → Branches → Add branch ruleset** (or classic _Branch protection
rules_) for `main`:

- ✅ **Require a pull request before merging** (≥ 1 approval; _Require review
  from Code Owners_ — `CODEOWNERS` already routes to `@dipjyotimetia`).
- ✅ **Require status checks to pass before merging** + **Require branches to be
  up to date**. Select these checks (names must match exactly — these are the
  job `name:` values that run on **pull requests**):

  | Required check                                       | From                         |
  | ---------------------------------------------------- | ---------------------------- |
  | `validate` (merged Vitest shards + coverage)         | CI / `validate`              |
  | `Static, build, and workspace validation`            | CI / `validate-static-build` |
  | `Docs site (type-check + build + production deploy)` | CI / `docs`                  |
  | `Review dependency changes`                          | Dependency Review            |
  | `Electron pack smoke`                                | CI / `electron-smoke-gate`   |

  `validate` alone is **not** enough: type-check, lint, format, codegen and the
  production builds run in `validate-static-build`, and Renovate auto-merge
  waits only on required checks.

  **Skipped jobs count as passing** only when GitHub still publishes the check
  under the exact required name. A job skipped by its job-level `if:` (for
  example the e2e jobs when `Detect app changes` reports `app=false`) usually
  does. A **matrix** skipped the same way does not reliably publish
  `Electron pack smoke (ubuntu-latest)` / `(macos-latest)` / `(windows-latest)`
  as skipped successes, and a required name that never appears blocks the PR.
  That is why pack smoke's required check is the single gate job
  `Electron pack smoke`, which **always runs**:

  - `pack=false` (no app path and no packaging file changed) → the gate exits 0.
    The per-OS legs are skipped. The required check is a pass.
  - `pack=true` → the gate fails unless every OS leg succeeded.
  - `Detect app changes` itself failed → the gate fails. A broken detector must
    not look like "nothing to smoke".

  `pack` is `app` plus packaging-only paths (`electron-builder.json`, the
  smoke / asar verifier scripts, and the root `package.json` /
  `package-lock.json`). A dependency-only edit runs pack smoke and does not
  run the Playwright suites. `docs-site/package-lock.json` is not the desktop
  app. Web e2e and Electron desktop e2e stay on `app` alone. The nightly
  schedule sets both outputs to true.

  Do **not** also require the three per-OS names. They are the legs the gate
  reads. Requiring them brings back the skipped-matrix name problem.

  ### Mark `Electron pack smoke` required (maintainer, once)

  Repo settings cannot be changed from a pull request. After the gate has gone
  green on `main` at least once (a required check that has never reported on
  the default branch is rejected by the ruleset API):

  1. **Settings → Rules → Rulesets** (or classic **Branches**) and open the
     ruleset that protects `main` — the one described below as **Main
     protection with release-bot bypass**.
  2. Under **Require status checks to pass**, add the check whose name is
     exactly `Electron pack smoke` (capital E, no OS suffix). It comes from
     the CI workflow job `electron-smoke-gate`.
  3. Leave these names **off** the required list:
     `Electron pack smoke (ubuntu-latest)`,
     `Electron pack smoke (macos-latest)`,
     `Electron pack smoke (windows-latest)`.
  4. Save. Open a docs-only PR and confirm `Electron pack smoke` is green
     without the three OS legs running. Open an app-path PR and confirm the
     gate stays pending until all three legs finish, and fails if any leg fails.

  `gh api` equivalent (edit the existing ruleset; do not create a second one).
  List rulesets, then PATCH the `main` ruleset's required checks to include
  `"Electron pack smoke"` next to `validate` and the other names in the table
  above. The check context is the job `name:`, not the job id.

  Recommended-but-heavier (enable once you're comfortable with their runtime /
  flakiness budget):

  | Optional check (exact check name)      | From                           |
  | -------------------------------------- | ------------------------------ |
  | `Playwright E2E (shard 1/4)`           | CI / `e2e`                     |
  | `Playwright E2E (shard 2/4)`           | CI / `e2e`                     |
  | `Playwright E2E (shard 3/4)`           | CI / `e2e`                     |
  | `Playwright E2E (shard 4/4)`           | CI / `e2e`                     |
  | `Electron desktop E2E`                 | CI / `e2e-electron`            |
  | `Electron critical-path coverage`      | CI / `electron-critical-coverage` |
  | `Extension build + E2E`                | CI / `e2e-extension`           |

  **Electron desktop E2E stays optional on purpose.** It is the right test for
  protocol behaviour in the unpacked app, and it is not a reliable merge gate:
  it needs Docker (Kafka/MQTT), xvfb, and an Electron binary whose postinstall
  download has left `path.txt` missing on hosted runners. A required check that
  flakes trains people to re-run it. Pack smoke is the launch-crash gate
  (#1353): one window, `RESTURA_SMOKE=1`, three OSes, no broker stack. Revisit
  making `Electron desktop E2E` required only after the binary-download flake
  is gone and a few weeks of nightlies are clean. Until then, read a red
  desktop e2e on an app-path PR; do not click through it.

  This job is also where the live proxy suites run: Kafka through a proxy,
  Arazzo broker logins with `--broker-proxy`, and Kerberos sign-in from the
  desktop, CLI and self-host against a Squid + KDC container
  (`echo-local/kerberos-proxy`). Pack smoke additionally loads the packaged
  `kerberos` module on all three OSes. NTLM, PAC and secret-store proxy tests
  need no containers and run in the ordinary Vitest shards.

  `Vitest (shard 1/4)` … `(4/4)` need not be required: `validate` fails when
  any shard fails. Leave `VS Code extension integration` optional (it
  downloads VS Code and can flake).

  > Do **not** require `Deploy preview` — it is skipped on forked PRs by design,
  > and a required check that never runs blocks the merge.

- ✅ **Require conversation resolution before merging.**
- ✅ Configure the **Main protection with release-bot bypass** repository
  ruleset: it requires the checks above and one approval, with a
  pull-request-only bypass for the `restura-bot` GitHub App. Do not recreate a
  legacy branch-protection rule for `main`: personal repositories cannot scope
  that rule's review bypass to an App.
- ✅ **Require signed commits** (optional, recommended).
- ⛔ Block force-pushes and deletions of `main`.

> The Release workflow opens a version-only `release/prepare` PR with the
> `restura-bot` GitHub App token and merges it right away through the App's
> pull-request bypass. It does not wait for that PR's CI: CI already passed on
> the commit it is based on, and the workflow releases the merge commit only if
> its parent is that commit. GitHub's generic auto-merge cannot use an App's
> bypass, which is why the workflow merges the PR itself.
> Do not add a bypass for `github-actions[bot]`.

### 2. Code scanning (CodeQL)

CodeQL runs via GitHub **default setup** (enabled in **Settings → Code security
→ Code scanning**), not a committed workflow. Default setup and an advanced
`codeql.yml` are mutually exclusive — enabling both makes the advanced run fail
to upload (`analyses from advanced configurations cannot be processed when the
default setup is enabled`), which is why there is no `codeql.yml` here.

- **Recommended (#1295):** edit default setup, add the **GitHub Actions**
  (`actions`) language and switch the query suite to **`security-extended`**.
  The `actions` language catches script injection and unsafe
  `pull_request_target` / `workflow_run` use in workflows, complementing zizmor.
- To switch to an advanced workflow instead (e.g. for `security-extended` +
  `actions` + a weekly schedule in code), first **disable default setup**, then
  add a `codeql.yml`. Don't run both.

### 3. Secret scanning + push protection

**Settings → Code security:**

- ✅ **Secret scanning** — on.
- ✅ **Push protection** — on (blocks commits that contain a recognized secret).
- ✅ **Validity checks** (where available).

### 4. Renovate auto-merge

Version updates come from [Renovate](https://docs.renovatebot.com/) (the hosted
Mend Renovate GitHub App), configured in `.github/renovate.json5`. Updates are
**grouped**. Each weekly npm run (Tuesday, Melbourne time) opens one PR for all
patch/minor bumps to the root and workspaces, and one for `docs-site`. GitHub
Actions, the root Dockerfile and the CI tools under `.github/tools/*` are
checked monthly. Majors come in separate PRs and always need a manual review.
Families that move together (React, Vite/Vitest, Radix, protobuf, Astro) share
one PR each. The **Dependency Dashboard** issue lists every pending, held, or
rate-limited update.

For patch/minor groups only, Renovate turns on GitHub auto-merge itself
(`automerge: true`, `platformAutomerge`). `renovate-auto-approve.yml` then
approves as **restura-bot**. The merge lane keeps the PR up to date, and GitHub
merges once the required status checks (step 1) go green. The approval
requires all of these:

- the actor and PR author are `renovate[bot]`
- the head branch is in `renovate/`
- `auto_merge.enabled_by` is `renovate[bot]`
- every commit is authored by `renovate[bot]` and committed and signed by
  GitHub (`web-flow`) or `renovate[bot]`

The review is pinned to the head SHA that was checked (`commit_id`). If a person
turns on auto-merge for a major, or pushes a commit, the PR is not approved.
Turn on "Dismiss stale pull request approvals when new commits are pushed" in
the `main` ruleset, so that a commit pushed after approval doesn't inherit it.
The trade-off: a merge-lane `update-branch` then dismisses the approval too, and
that PR needs a manual approval.

To make it work:

- ✅ **Install the Mend Renovate App** on the repository
  (github.com/apps/renovate). Renovate reads its config from `main`.
- ✅ **Settings → Advanced Security → "Dependabot security updates"**: off.
  Renovate opens the vulnerability PRs now (`vulnerabilityAlerts`).
  **Dependabot alerts** stay on, because `dependabot-remediate.yml` reads them.
- ✅ **Settings → General → Pull Requests → "Allow auto-merge"**: on. Without
  it, Renovate can't queue the merge.
- ✅ **Branch protection with required status checks** (step 1). Auto-merge
  waits on _required_ checks only. A red required check holds the merge.
- ✅ **Actions secrets `RELEASE_PR_APP_ID` + `RELEASE_PR_APP_PRIVATE_KEY`**: the
  restura-bot App the release flow already uses. Renovate can't approve its own
  PRs, and `GITHUB_TOKEN` can't approve PRs at all. Without the App, the
  workflow warns and the PR waits for a person to approve it. The workflow runs
  on `pull_request_target`, which always uses `main`'s copy of the file and
  never PR code. It scopes the minted token to `pull-requests: write`, so a
  Renovate PR that bumps an action can't hand the App key to unreviewed code.

How dependency-bot runs are hardened:

- **`--ignore-scripts`** on every `npm ci`. This covers every CI run, not just
  the bots', so an updated package's lifecycle scripts never run in the jobs
  that gate merges. A bump that adds a new install script fails
  `npm run lockfile:check` until someone records an `allowScripts` decision.
  Renovate also generates lockfiles with scripts disabled.
- **Cooldowns** (`minimumReleaseAge` + `internalChecksFilter: strict`): routine
  bumps wait until a release has been public for 3–7 days. npm patches wait 3,
  minors 5, and majors 7. Every GitHub Actions, Docker and CI-tool bump waits 7.
  That is long enough for most malicious releases to be yanked. Vulnerability
  fixes skip the cooldown. Any update without a release timestamp stays held
  (`timestamp-required`) and shows on the dashboard.
- **Majors are never auto-merged.** Only patch/minor groups (plus first-time
  action digest pins) qualify. Two kinds of update are always left for a person
  to review. One is a same-version action `digest` change, which is what a
  repointed tag looks like. The other is a vulnerability PR, which skips the
  cooldown and so also skips auto-merge.
- **Secrets:** Renovate PRs are ordinary same-repo PRs, so unlike Dependabot's
  they **do** get repository secrets. `deploy-preview` skips them by PR author:
  it would build the bumped code with the Cloudflare token. A new PR job that
  uses secrets must skip `renovate[bot]` too. Every Claude review job skips
  bot authors, including the label-only `claude-skill-review`. Renovate PR
  bodies embed upstream release notes, so they are a prompt-injection channel.
- **Toolchain stays manual.** Node/npm (`engines`, `packageManager`, `.nvmrc`,
  and Node majors in the Dockerfile) are excluded. They move together with
  `scripts/verify-toolchain.mjs` and `.github/actions/setup-node-npm`.

To change the auto-merge scope (for example, patch only), edit the
`automerge: true` package rules in `.github/renovate.json5`. Check a config
change with
`npx -p renovate renovate-config-validator --strict .github/renovate.json5`.

#### Dependabot alert remediation

`dependabot-remediate.yml` handles what grouped version updates don't: open
security alerts, including transitive ones that need a parent bump or an override.
Actions has no Dependabot-alert event, so it polls every 5 days (`workflow_dispatch`
to run now). The cron is `17 3 */5 * *` (the 1st, 6th, 11th, 16th, 21st, and 26th), so the gap from the 26th to the 1st of a 31-day month is 6 days. A poll with nothing to do makes no model calls.

1. **Detect** lists open npm alerts, reduced to validated fields so advisory prose
   never reaches the agent. It stops if a remediation PR is open, or if this exact
   alert set was already attempted (dispatch with `force` to retry; the marker
   expires with the Actions cache after about a week without use).
2. **Remediate** runs Claude with the `dependabot-remediate` skill, a read-only
   `GITHUB_TOKEN`, no App key, and tools limited to the manifests and lock-only npm
   commands. Its only output is a patch.
3. **Publish** runs `scripts/dependabot-remediate.mjs verify` from the commit on
   `main`, then mints the restura-bot token, pushes `deps/dependabot-remediate` and
   opens the PR.

| Verdict  | When                                                                                                                        | Result                    |
| -------- | --------------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| `reject` | Touches anything but dependency versions and overrides, a lock entry isn't that package's npm tarball, or no alert is fixed | No PR, the workflow fails |
| `hold`   | Runtime or direct major bump, a new install script, or more than 25 new packages                                            | PR without auto-merge     |
| `merge`  | Everything else                                                                                                             | PR with `--auto --squash` |

Auto-merge is the normal lane, so all required checks apply on an up-to-date branch.
It never uses `--admin`. CI skips the deploy preview and the VS Code extension
integration job for `dependabot[bot]` and for `head_ref == deps/dependabot-remediate`
(every CI install already uses `--ignore-scripts`). Electron pack smoke is not
skipped: a root `package.json` or lockfile change sets `pack=true`, and
`Electron critical-path coverage` always runs. Security fixes skip the Renovate
cooldown by design, so this branch can bring in a release that has not aged.

Prerequisites:

- ✅ Secrets `RELEASE_PR_APP_ID`, `RELEASE_PR_APP_PRIVATE_KEY` and
  `CLAUDE_CODE_OAUTH_TOKEN`.
- ⚠️ The restura-bot App needs **Dependabot alerts: read**, on top of the contents
  and pull-request access the release flow uses. Add it in the App's settings, then
  accept the change on its installation. Without it, the `detect` job fails when
  minting its token.

### 5. OpenSSF Scorecard

- No token needed for a **public** repo — `scorecard.yml` uses OIDC
  (`id-token: write`) and `publish_results: true`.
- The README badge (`api.securityscorecards.dev/...`) resolves after the first
  scheduled/`main` run completes.
- Scorecard will score higher once branch protection (step 1) is in place.

### 6. Release secrets

The Release **preflight** job fails fast if a stable release is missing any of
these. The signing, notarization, Sentry and production Cloudflare credentials
belong in the **`release`** environment (§7). A few stay repository secrets,
because workflows outside the release flow read them too. Repository secrets
keep working until you move them:

| Secret                                                     | Lives in   | Required for            | Notes                                                   |
| ---------------------------------------------------------- | ---------- | ----------------------- | ------------------------------------------------------- |
| `CLOUDFLARE_API_TOKEN`                                     | `release`  | web deploy              | Pages + Workers deploy scope. Production only.          |
| `CLOUDFLARE_ACCOUNT_ID`                                    | repository | web deploy, previews    | An account identifier, not a credential. Also read by PR previews and the docs deploy in `ci.yml`. |
| `WORKER_PROXY_TOKEN`                                       | repository | web build/deploy        | Injected into the production build + Worker auth gate. It ships in the public bundle, and PR preview builds in `ci.yml` read it too. |
| `CSC_LINK`, `CSC_KEY_PASSWORD`                             | `release`  | macOS signing           | Required for stable releases; base64 `.p12` + password. |
| `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` | `release`  | macOS notarization      | Required for stable releases.                           |
| `WIN_CSC_LINK`, `WIN_CSC_KEY_PASSWORD`                     | `release`  | Windows signing         | Optional until a Windows certificate is available.      |
| `SENTRY_DSN`                                               | `release`  | desktop crash reporting | Required for stable releases; public ingest id.         |
| `SENTRY_AUTH_TOKEN`, `SENTRY_ORG`, `SENTRY_PROJECT`        | `release`  | source-map upload       | Required for stable releases; symbolicated stacks.      |
| `RELEASE_PR_APP_ID`, `RELEASE_PR_APP_PRIVATE_KEY`          | repository | release PR, merge bots  | restura-bot App. Also read by `merge-lane.yml`, `renovate-auto-approve.yml` and `dependabot-remediate.yml`, which run outside the environment. |

A separate Pages-only token keeps the production Cloudflare token out of
pull-request runs:

| Secret                       | Lives in   | Used by                                             | Scope                                                       |
| ---------------------------- | ---------- | --------------------------------------------------- | ----------------------------------------------------------- |
| `CLOUDFLARE_PAGES_API_TOKEN` | repository | `ci.yml` `deploy-preview` and `docs-deploy`         | *Account → Cloudflare Pages → Edit* only, no Workers scope. |

Add `CLOUDFLARE_PAGES_API_TOKEN` **before** you delete the repository copy of
`CLOUDFLARE_API_TOKEN`. Until it exists, those two `ci.yml` jobs fall back to
`CLOUDFLARE_API_TOKEN`; once the production token lives only in `release`,
they would otherwise fail. `tests/security/supply-chain-workflows.test.ts`
fails if a workflow outside the release flow reads a `release`-only secret
without such a fallback.

> `GITHUB_TOKEN` is automatic. `GHCR` publish uses it (`packages: write`).
>
> **No npm token.** `restura-cli` publishes through
> [npm trusted publishing](https://docs.npmjs.com/trusted-publishers): on
> npmjs.com → `restura-cli` → *Settings → Trusted publishing*, add GitHub
> Actions with owner `dipjyotimetia`, repository `restura`, workflow
> `release.yml` and no environment. Configure it **before** the first stable
> release on this workflow (otherwise `publish-cli` fails with 403/404 and can
> be re-run once it's set). After one successful publish, set *Publishing
> access → Require two-factor authentication and disallow tokens* and revoke any
> remaining npm automation token.

The **extension** release workflows use a separate set of secrets, read only by
their `publish` jobs, which run in the **`extensions`** environment (§7). They
are all optional — each publish step self-skips when its secrets are absent, so
a tagged run still builds, packages, and attaches the artifact to a GitHub
release:

| Secret                                                                                    | Required for        | Notes                                           |
| ----------------------------------------------------------------------------------------- | ------------------- | ----------------------------------------------- |
| `VSCE_PAT`                                                                                | VS Code Marketplace | Azure DevOps PAT, Marketplace **Manage** scope. |
| `OVSX_PAT`                                                                                | Open VSX (optional) | Open VSX access token.                          |
| `CHROME_EXTENSION_ID`, `CHROME_CLIENT_ID`, `CHROME_CLIENT_SECRET`, `CHROME_REFRESH_TOKEN` | Chrome Web Store    | OAuth2 creds; see the extension runbook.        |

> Full step-by-step in the [extension release runbook](./EXTENSION_RELEASE.md).

### 7. Deployment environments

- ✅ **`extensions`** (**Settings → Environments → New environment**). The
  `publish` jobs of both extension release workflows declare
  `environment: extensions`. Under *Deployment branches and tags* choose
  *Selected* and add the **tag** rules `vscode-v*` and `chrome-v*`, then move
  `VSCE_PAT`, `OVSX_PAT` and the four `CHROME_*` secrets from repository to
  environment secrets. Required reviewers are optional. Until you create it,
  GitHub auto-creates an unprotected `extensions` environment on the first run
  and the jobs keep reading the repository secrets, so nothing breaks in the
  meantime.
- ✅ **`release`** (#1286). Every `release.yml` run is a dispatch on `main`,
  so the jobs that read release secrets declare `environment: release`:
  `preflight` and `version` in `release.yml`, `desktop` in
  `release-desktop.yml`, `build-web` and `deploy-web` in `release-web.yml`,
  `publish-feed` in `release-feed.yml` and `sign-mac` in
  `release-signing-check.yml`. Create the environment, set *Deployment branches
  and tags* to *Selected* with the **branch** rule `main` only, then add the §6
  secrets marked `release` as environment secrets. Add
  `CLOUDFLARE_PAGES_API_TOKEN` as a repository secret, run one release, then
  delete the repository-level copies of the `release` secrets only. Leave
  `RELEASE_PR_APP_*`, `CLOUDFLARE_ACCOUNT_ID` and `WORKER_PROXY_TOKEN` at
  repository level: the merge lane, Renovate auto-approve, Dependabot
  remediation, PR previews and the docs deploy read them outside the
  environment. Until you create it, GitHub auto-creates an unprotected
  `release` environment and the jobs keep reading the repository secrets.
  Required reviewers are optional, but each job that enters the environment
  waits for its own approval (about eight per stable release, plus the weekly
  signing check), so a branch rule alone is the recommended setup.
  `publish-cli` stays outside it: npm trusted publishing is registered with no
  environment.

### 8. CI-only tools

CI-only tools installed outside the root lockfile (the Claude Code
CLI in `eval-harness.yml`, the CycloneDX SBOM generator in `release.yml`, the
marketplace publishers in the extension workflows, and Quint in
`formal-models.yml`) are pinned by lockfile under
`.github/tools/<tool>/` and installed with `npm ci --prefix`, so every
transitive package is integrity-checked (OpenSSF Scorecard
*Pinned-Dependencies*) and covered by `npm run lockfile:check`. Each tool's
`package.json` carries its own `allowScripts` decisions. To bump one, edit its
`package.json` and run `npm install --package-lock-only --ignore-scripts` in
that folder. Renovate proposes monthly, cooled-down bumps for every
`.github/tools/*` folder (`ci-tools` group).

### AI-agent workflows

**Rule:** an agent that reads untrusted input (issue or PR text, diffs, commit
messages, advisory text, web pages) never holds a token that can push to
`main`, publish, deploy or read release secrets. Anything an agent produces
lands as a PR that goes through the same required checks and human review as
any other PR. Neither the Claude GitHub App nor the GitHub Actions identity has
a bypass on the `main` ruleset (check this when you edit the ruleset);
restura-bot's bypass is used only by `release.yml` and the merge lane, which
run no agent.

**Required repository setting:** GitHub blocks `pull_request_target` in public
repositories by default (the run ends in `startup_failure`). Settings → Actions
→ Policies must hold an active policy that targets `claude-code-review.yml`,
`merge-lane.yml` and `renovate-auto-approve.yml`, and allows
`pull_request_target`, `push`, `schedule`, `workflow_dispatch` and
`workflow_run`. Update it when a workflow gains or loses that trigger, or one
of these three gains another event.

| Workflow | Untrusted input it reads | Gating | Tokens it holds | Agent tools |
|---|---|---|---|---|
| `claude.yml` | Issue / PR / review text in the thread | `@claude` from OWNER, MEMBER or COLLABORATOR only; no bots | `GITHUB_TOKEN` read-only; Claude App token via OIDC (comments, branch pushes, never `main`) | `claude-code-action` defaults (no `--allowedTools` override), 30 turns |
| `claude-code-review.yml` | PR diff and description | `pull_request_target`. Plugin job: same-repo, non-draft, non-bot. Skill job: `claude-review` label plus a true scope check, same-repo, non-bot (no draft skip) | Review jobs: `GITHUB_TOKEN` with `pull-requests: write`, everything else read-only (Anthropic's OIDC exchange rejects `pull_request_target`) | Two allowlists, no general `Bash`. Plugin job: `gh pr view/diff/comment/list`, `gh issue view/list`, `gh search`, inline comments. Skill job: `Skill`, `Agent`, `Read`, `Glob`, `Grep`, `Write`, `git diff/log/rev-parse/show/ls-tree`, `gh pr view/comment`, `gh issue view`; working tree is the default branch |
| `claude-security-review.yml` | PR diff | `pull_request` (checks out the merge ref; not `pull_request_target`). Same-repo, non-draft, non-bot; label to re-run | `GITHUB_TOKEN` read-only; Claude App token via OIDC | `Agent`, `Read`, `Glob`, `Grep`, `Write`, `git diff/log/show`, `gh pr view/diff/comment`; no general `Bash` |
| `deep-review.yml` | PR diff, title and description, replies to its comments | `pull_request`, same-repo, non-draft, opened by the repository owner. Checks out the default branch and the pinned deep-review commit, never the PR | `GITHUB_TOKEN` with `pull-requests: write`, everything else read-only; Claude OAuth token in the review step only | None. Claude Code runs with every tool turned off and answers in JSON |
| `dependabot-remediate.yml` | Dependabot alert and advisory text | Schedule / dispatch, `main` only | Remediate job: `contents: read`; the restura-bot token exists only in the later `publish` job, after a policy gate checks the patch | `Read/Glob/Grep`, `Edit` of `package.json` files only, `npm install/update --package-lock-only --ignore-scripts`, `npm ls/explain/view/audit` |
| `eval-harness.yml` | Eval cases (repo content) and a same-repo PR | Dispatch (harness or routing), `eval-harness` label (harness test split only), or observe mode on a same-repo non-draft non-bot PR that touches `REVIEW.md`, `eval-harness.yml`, or the `code-review` skill | `contents: read`; Claude OAuth token | `Bash` inside the Claude Code sandbox, egress limited to the Claude API and the npm registry |

Agent configuration (`.claude/`, `.agents/`, `AGENTS.md`, `CLAUDE.md`,
`skills-lock.json`) is a sensitive path in `.github/CODEOWNERS`. Review hook and
skill changes like CI changes. Imported skills must match `skills-lock.json`
(`npm run skills:check`).

---

## Merging: the merge lane

GitHub's merge queue is only available to organization-owned repositories, so
Restura uses a **serialized merge lane** instead. The goal is the same: no PR
merges unless its required checks ran on top of everything merged before it.
PRs that were green alone used to break `main` together because each PR's CI
had run against an older `main`.

How it works:

1. The `main` ruleset requires checks to pass **and the branch to be up to
   date** with `main` (strict required checks).
2. You merge with **`gh pr merge <n> --auto --squash`** (or the "Enable
   auto-merge" button). Nothing merges until the required checks are green on
   an up-to-date branch.
3. `merge-lane.yml` runs `scripts/merge-lane.mjs` on every push to `main`, when
   CI completes, on `pull_request_target` (`auto_merge_enabled`, `unlabeled`,
   `reopened` — removing `merge-lane:hold` or reopening a PR wakes the lane),
   every 30 minutes, and on manual
   dispatch. It picks **one** PR at a time:
   - If an auto-merge PR is already up to date and its checks are still running
     (or it is mergeable and about to land), it waits.
   - Otherwise it updates the oldest auto-merge PR (by when auto-merge was
     enabled) that is behind `main` (`PUT /pulls/{n}/update-branch`), so its CI
     re-runs on the current tip. PRs whose review is still required, drafts,
     fork PRs, and PRs labelled `merge-lane:hold` are skipped.
   - A PR that conflicts with `main` is labelled `merge-lane:conflict` and
     gets one comment asking for a manual rebase. The label is removed when it
     no longer conflicts.
4. Auto-merge squash-merges the PR once green. The push to `main` triggers the
   lane again and the next PR is updated.

A PR whose checks fail on the updated branch stays open (with auto-merge
still enabled) and the lane moves on; push a fix and it rejoins.

Requirements and safety:

- Uses the **restura-bot** GitHub App token (`RELEASE_PR_APP_ID` /
  `RELEASE_PR_APP_PRIVATE_KEY`), scoped to `contents: write` +
  `pull-requests: write`. A push made with `GITHUB_TOKEN` would not trigger CI
  on the updated PR. Without the secrets the lane logs a warning and does
  nothing.
- It never checks out or runs PR code: the only checkout is
  `scripts/merge-lane.mjs` from the default branch, without persisted
  credentials. `pull_request_target` is used only as a wake-up signal.
- Preview the plan without acting: **Actions → Merge lane → Run workflow** with
  `dry_run`, or locally `node scripts/merge-lane.mjs --repo dipjyotimetia/restura --dry-run`
  (needs `gh auth`).

**`gh pr merge --admin` bypasses the required checks and the up-to-date
requirement.** Use it only in an emergency (for example, a broken `main` that
blocks every PR), and expect to run `npm run integration-check` or wait for the
next `main` CI run to confirm the result.

### Before you queue related PRs

Run the combined gates locally on the branches you plan to merge:

```bash
npm run integration-check -- origin/feat/a origin/feat/b [--base origin/main] [--e2e] [--keep]
```

See [CONTRIBUTING.md](../CONTRIBUTING.md#testing-several-branches-together) for
the output and options.

## Local hooks and guardrails

| Guardrail | Where | What it does |
| --- | --- | --- |
| Staged-file guard | `.husky/pre-commit` → `scripts/guard-staged.mjs` | Rejects new symlinks (relative `.claude/skills/*` links allowed), `node_modules` paths, `.dev.vars`, `*.snap` (gitignored, so absent in CI), and added lines containing a machine-local absolute repo path. |
| lint-staged | `.husky/pre-commit` | `biome check --write` on staged files; `--no-errors-on-unmatched` so commits that only stage Biome-ignored files pass. |
| Fast pre-push | `.husky/pre-push` | `type-check:related` (`scripts/type-check-related.mjs`: the tsconfig projects the branch touched, every project when `shared/` or a root config changed), `architecture:check`, `capabilities:check`, `biome:ci`, and `vitest related` for files changed since the merge-base with `origin/main`. `RESTURA_PREPUSH_FULL=1 git push` runs the full `test:coverage` instead. Full coverage is enforced by CI on every PR and re-run on the up-to-date branch by the merge lane. |
| Worktree setup | `npm run worktree:setup [-- <path>] [--hooks]` | Links every installed `node_modules` from the main checkout, copies `.dev.vars`, checks the links are gitignored, and reports (or with `--hooks`, fixes) worktrees that run the main checkout's hooks. |
| Integration check | `npm run integration-check -- <branch...>` | Merges branches onto a fresh base in a throwaway worktree, prints the file-overlap matrix, runs the gates on the result. Never pushes. |
| Architecture caps | `npm run architecture:check` / `architecture:tighten` | Caps fail only when exceeded; looser-than-code caps are warnings. `architecture:tighten` lowers them to the code (never raises). Also hard-fails on the IPC triple and forbidden config keys. |

---

## Release runbook

1. Make sure `main` has everything you want to ship and its CI run is green.
2. **Actions → Release → Run workflow** (on `main`), or:
   ```bash
   gh workflow run release.yml --ref main -f release_bump=patch   # patch | minor | major
     # -f publish_docker=true                                     # also publish the image
     # -f prerelease=true -f prerelease_identifier=beta.1         # a beta instead
   ```
3. Check the published files with the `gh attestation verify` commands above.

That is the whole procedure. The one run does this:

| Job | What it does |
| --- | --- |
| `preflight` | Checks the inputs, that the required secrets are set (stable only), and that CI passed on this commit. It does not run `npm run validate` again. |
| `version` | Stable: restura-bot opens and merges the `chore(release): vX.Y.Z` PR (root, `cli`, `extension/vscode` and the lockfile). Beta: leaves `main` alone. Versions come from `package.json` (`scripts/release-version.mjs`), not from tags. |
| `sbom`, `release` | SBOM, tag, release notes and a **draft** GitHub release. |
| `desktop` | Builds, signs and attests the installers and uploads them to the draft. |
| `publish-docker` → `deploy-web` → `publish-cli` | Stable only. Docker only when ticked. npm goes last, because a version on npm can't be retried. `deploy-web` ends with a native gRPC call to the echo Worker; a failure there is a warning and does not stop the release. |
| `publish-release`, `publish-release-feed` | Makes the draft public, then refreshes the in-app release notes. |

- Desktop comes first because signing and notarization fail most often. Until
  it succeeds, nothing public has shipped.
- Later merges to `main` are never included. If one lands while the version PR
  is being merged, the run stops before tagging: wait for CI, then use
  `release_bump=retry`.
- Provenance, and the Docker image's revision label, record the commit the run
  was dispatched on. For a stable release
  that is the parent of the tagged commit; the two differ only by the version
  fields.
- The stable macOS leg fails unless the app is signed for `APPLE_TEAM_ID`, uses
  the configured bundle identifier and hardened runtime, passes strict
  `codesign` verification, and keeps a valid notarization ticket in the updater
  ZIP.
- Desktop, Docker and web each run in their own reusable workflow
  (`release-desktop.yml`, `release-docker.yml`, `release-web.yml`). Jobs that
  hold `id-token: write` install no dependencies.
- The version PR needs the restura-bot GitHub App, installed only on this
  repository with **Contents** and **Pull requests** read/write, and its
  `RELEASE_PR_APP_ID` and `RELEASE_PR_APP_PRIVATE_KEY` secrets.

### Recovery after a failed run

| What happened | What to do |
| --- | --- |
| Flake or outage after the draft release exists (notarization timeout, npm, Docker, Cloudflare) | **Re-run failed jobs** on the same run. Every target ships from the same commit, and the npm step skips a version it already published. |
| Needs a code fix, or the run stopped after bumping the version but before the draft, and nothing is public yet | Merge any fix to `main` without bumping the version, wait for CI, then run `gh workflow run release.yml --ref main -f release_bump=retry`. Add `-f publish_docker=true` again if the failed run had it. It releases the version already in `package.json` from the new `main`, replacing the failed draft and tag. It refuses if the release is public or `restura-cli` has that version on npm. |
| A failed beta | Release the next identifier (`beta.2`). |
| Partly public and a re-run can't finish it | Cut a new patch release. |

Once a release is public, its updater assets are immutable. Do not replace a
ZIP, installer, blockmap, or `latest*.yml` file under the same version: clients
may already have cached the original metadata or payload. Fix the release path,
publish a new patch version, and verify an N-1 installation can download,
validate, install, and relaunch into that patch.

---

## Performance notes

- All `npm ci` steps run with `--prefer-offline --no-audit --no-fund` to skip
  the audit round-trip and prefer the restored npm cache.
- Playwright browsers are cached against `package-lock.json`; e2e runs in 4
  shards on separate runners. Playwright's `--shard` splits by test count, which
  left one shard at ~230 s of test time and the others at 40-90 s, so CI runs
  whole spec files assigned by `scripts/e2e-shard.mjs` from a per-spec duration
  table (longest-first packing, ~110 s each). A new spec still runs (default
  weight); refresh `SPEC_SECONDS` from the `list` report in the CI log when
  specs change a lot. `scripts/__tests__/e2e-shard.test.mjs` fails if the table
  and `e2e/` drift apart.
- The Electron desktop E2E, Electron pack smoke legs and VS Code integration
  jobs do not wait for `validate` (they build the app themselves), so they
  start with the Vitest shards instead of ~4.5 minutes later. The
  `Electron pack smoke` gate waits only on change detection and those legs. A
  red unit run still blocks merge through the required `validate` check.
- Vitest runs two projects (`vitest.config.ts`): `dom` (jsdom) for `src/**` and
  `node` for `shared/`, Electron main, Worker, echo and `tests/`. Only the two
  DOM suites in `tests/security/` are pinned to jsdom (`domTests`). jsdom setup
  was ~45% of each shard's time.
- `setup-node` caches the npm download cache on every job.
- CodeQL and Scorecard run as standalone workflows in parallel with CI — they
  do not lengthen the CI critical path (they only gate merges if you mark them
  required in step 1).
