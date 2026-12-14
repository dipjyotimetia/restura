# Restura operational runbook

Maintainer and contributor ops entry point. Prefer this page for day-to-day
procedures; deep detail lives in the linked docs. Workflow YAML under
`.github/workflows/` is the source of truth when prose and YAML disagree.

| Topic | Canonical detail |
| --- | --- |
| Architecture | [`ARCHITECTURE.md`](./ARCHITECTURE.md), [`agents/codebase-map.md`](./agents/codebase-map.md) |
| CI / merge lane / one-time repo settings | [`CI_CD.md`](./CI_CD.md) |
| Desktop packaging, signing, auto-update | [`DISTRIBUTION.md`](./DISTRIBUTION.md), [`notary.md`](./notary.md) |
| Supply-chain / incident response | [`SUPPLY_CHAIN_HARDENING.md`](./SUPPLY_CHAIN_HARDENING.md), [`SECURITY.md`](../SECURITY.md) |
| Extensions | [`EXTENSION_RELEASE.md`](./EXTENSION_RELEASE.md) |
| Self-host | [`SELF_HOSTING.md`](./SELF_HOSTING.md) |
| Contributor setup | [`CONTRIBUTING.md`](../CONTRIBUTING.md) |

---

## 1. System overview

Restura is a multi-protocol API client (HTTP/REST, GraphQL, gRPC, WebSocket,
Socket.IO, SSE, Kafka, MQTT, MCP) with one React renderer and several backends.

```text
React SPA (src/)
  ├─ Web: Cloudflare Pages SPA + Worker (worker/) via Hono createApp(deps)
  ├─ Self-host: same Hono app in Node (worker/node-entry.ts) + Docker image
  ├─ Desktop: Electron main (electron/main/) ← preload → renderer
  └─ CLI: cli/ (fourth protocol backend under cli/src/runner/executors/)

shared/protocol/     single protocol core (SSRF, headers, body, orchestrators)
extension/           Chrome capture + VS Code workspaces
docs-site/           Astro docs (own lockfile) → docs.restura.dev
echo / echo-local/   test servers / local protocol stack
```

### Electron processes

| Process | Source | Runtime |
| --- | --- | --- |
| Main | `electron/main/main.ts` | `package.json` `main` → `dist/electron/electron/main/main.js` |
| Preload | `electron/main/preload.ts` | Bundled to `dist/electron/electron/main/preload.js` |
| Renderer | `src/` (shared SPA) | Dev: Vite `:5173`. Packaged: Vite build with `VITE_IS_ELECTRON_BUILD=true` |

IPC is a triple: register in `electron/shared/channels/`, handle in main
(with Zod validators), expose in preload. `npm run architecture:check` enforces
it. Secret handles resolve only in main — never send plaintext to the renderer
(ADR-0007).

### Shipped surfaces

| Surface | Where it lives |
| --- | --- |
| Hosted SPA | Cloudflare Pages project `restura` (`restura.dev`) |
| Hosted API Worker | `api.restura.dev` (deployed from `dist/web/restura/`) |
| Docs | Pages project `restura-docs` (`docs.restura.dev`) |
| In-app release notes feed | Pages project `restura-releases` → `https://restura-releases.pages.dev/releases.json` |
| Desktop installers | GitHub Releases (signed/notarized macOS; Windows signing optional) |
| Docker | `ghcr.io/dipjyotimetia/restura` (opt-in at release) |
| CLI | npm `restura-cli` (OIDC trusted publishing, no npm token) |
| Extensions | VS Code Marketplace / Open VSX / Chrome Web Store (separate tags) |

Protocol logic must stay in `shared/protocol/`; backends supply a thin
`Fetcher`. Platform differences are declared in `src/lib/shared/capabilities.ts`.

---

## 2. Prerequisites and local setup

### Required toolchain

Pinned strictly (compared with `!==` in `scripts/verify-toolchain.mjs`):

- **Node.js** `24.18.0` (`.nvmrc`)
- **npm** `12.1.0` (`package.json` / CI setup action)

```bash
nvm install   # or: nvm use   # reads .nvmrc
npm install --global npm@12.1.0 --ignore-scripts
npm run toolchain:check
```

`package.json` `engines.node` is `>=24` (runtime floor). The install gate is the
exact pin above — a newer Node 24 is refused.

Also useful: Git; Docker + openssl for `echo-local` / desktop Kafka·MQTT e2e
(`make check` / `make setup`).

### Install

```bash
git clone https://github.com/dipjyotimetia/restura.git
cd restura
npm ci
```

Notes from [`CONTRIBUTING.md`](../CONTRIBUTING.md):

- npm 12 blocks dependency install scripts unless listed in root
  `allowScripts`. The allowlist is committed; `npm run lockfile:check` fails if
  a lockfile entry with an install script has no decision.
- `electron` is not in `allowScripts`; the binary downloads on first load
  (`npm run electron:dev`, desktop e2e, `RESTURA_SMOKE=1`).
- Optional stricter path (what CI does): `npm ci --ignore-scripts`, then
  `npm rebuild` only what you need.
- Docs site: `npm --prefix docs-site ci` (separate lockfile).
- Worktrees: after `git worktree add …`, run `npm run worktree:setup`.

### Config / secrets (local)

| File | Purpose |
| --- | --- |
| `.dev.vars` (from `.dev.vars.example`) | Miniflare/Worker local env. Example sets `ENVIRONMENT=development` and `DEV_BYPASS_AUTH=true`. Never set bypass in deployed wrangler config. |
| `.env` (from `.env.example`) | Self-host / Docker. Production needs `WORKER_PROXY_TOKEN` (≥32 chars) or Cloudflare Access (`REQUIRE_CF_ACCESS` + team/AUD). See [`SELF_HOSTING.md`](./SELF_HOSTING.md). |

Do not commit `.dev.vars`, `.env`, certificates, or marketplace tokens. Pre-commit
`scripts/guard-staged.mjs` rejects `.dev.vars` and similar local-only paths.

---

## 3. Build, run, test, lint

`make help` lists thin wrappers; npm scripts are authoritative.

### Day-to-day

| Goal | Command |
| --- | --- |
| Web + local Worker | `npm run dev` → http://localhost:5173 |
| Desktop dev | `npm run electron:dev` |
| Docs site | `npm run docs:dev` |
| Lint | `npm run lint` |
| Format check / CI Biome | `npm run format:check` / `npm run biome:ci` |
| Type-check renderer | `npm run type-check` |
| Type-check everything CI cares about | `npm run type-check:all` |
| Unit/integration (watch / once / coverage) | `npm test` / `npm run test:run` / `npm run test:coverage` |
| Electron critical coverage | `npm run test:electron:critical-coverage` |
| Web e2e | `npm run test:e2e` |
| Desktop e2e | `npm run test:e2e:electron` (needs build + brokers; see CONTRIBUTING) |
| Full local gate (static + tests + builds) | `npm run validate` |
| Architecture / capability ratchets | `npm run architecture:check` / `npm run capabilities:check` |

`validate` = `validate:static` → `validate:test` → `validate:build`. Pre-push
runs a narrower related set; `RESTURA_PREPUSH_FULL=1 git push` runs full
coverage locally.

### Builds

| Target | Command |
| --- | --- |
| Web (SPA + Worker bundle) | `npm run build` |
| Self-host Node bundle | `npm run build:docker` then `npm start` |
| Electron compile (main + preload) | `npm run electron:compile` |
| Electron unpacked | `npm run electron:pack` |
| Electron installers (this OS) | `npm run electron:dist` |
| Explicit OS | `npm run electron:dist:mac` \| `:win` \| `:linux` |
| Docs | `npm run docs:build` / `npm run docs:check` |

Packaging output: `dist/installers/` (`electron-builder.json`). App id:
`com.dipjyotimetia.restura`.

### Deploy scripts (maintainers with Cloudflare credentials)

| Command | What it does |
| --- | --- |
| `npm run deploy` | Production SPA + Worker (`VITE_WORKER_URL=https://api.restura.dev`) |
| `npm run deploy:preview` | Worker version upload + Pages deploy |
| `npm run deploy:docs` | Build docs → Pages project `restura-docs` branch `main` |
| `npm run deploy:echo` | Echo Worker |

Stable product releases should go through `release.yml` (below), not ad-hoc
`deploy`, so versions, SBOM, attestations and desktop stay aligned.

---

## 4. CI jobs and gates

Full table: [`CI_CD.md` → Workflows at a glance](./CI_CD.md#workflows-at-a-glance).

### Required checks on `main` (exact job `name:` values)

| Check | Workflow / job | What it covers |
| --- | --- | --- |
| `validate` | CI / merged Vitest shards + coverage | Unit/integration coverage budget |
| `Static, build, and workspace validation` | CI / `validate-static-build` | `validate:static`, builds, workspace tests |
| `Docs site (type-check + build + production deploy)` | CI / `docs` | Docs type-check/build/claims/samples |
| `Review dependency changes` | Dependency Review | High-severity / disallowed-license deps |
| `Electron pack smoke` | CI / `electron-smoke-gate` | Always runs; passes when `pack=false`, else requires all OS pack legs |

Do **not** require the per-OS names `Electron pack smoke (ubuntu|macos|windows-latest)`
or `Deploy preview` (skipped on forks/bots). Optional-but-useful: Playwright
shards, Electron desktop e2e, extension e2e — see CI_CD.md. Electron desktop
e2e stays optional on purpose (Docker brokers, xvfb, intermittent Electron
`path.txt` download on hosted runners).

### Other workflows maintainers care about

| Workflow | Role |
| --- | --- |
| `ci-runner-retry.yml` | One retry when a hosted runner abandons a job (`cancelled` with zero steps) |
| `merge-lane.yml` | Keeps one auto-merge PR up to date with `main` |
| `release.yml` + `release-{desktop,docker,web,feed}.yml` | Versioned release |
| `release-signing-check.yml` | Weekly/manual macOS Developer ID sign (no notarize/publish) |
| `security-audit.yml` | Non-blocking `npm audit --audit-level=critical` |
| `dependabot-remediate.yml` | Claude + policy gate opens lockfile-only security PRs |
| `renovate-auto-approve.yml` | Approves Renovate patch/minor auto-merge PRs as restura-bot |
| `workflow-lint.yml` | zizmor on workflows |
| `scorecard.yml` | OpenSSF Scorecard |
| Extension `*-release.yml` | Tag-driven extension publish |
| CodeQL | GitHub **default setup** (no committed workflow) |

Change detection (`scripts/change-impact.mjs`): `app` drives Playwright suites;
`pack` = app + packaging paths (`electron-builder.json`, smoke/asar scripts,
root `package.json` / lockfile). Nightly schedule forces both true.

---

## 5. Release procedure

Releases are **never** cut by an ordinary merge to `main`. Detail and recovery
matrix: [`CI_CD.md` → Release runbook](./CI_CD.md#release-runbook).

### Stable release (happy path)

1. Confirm `main` is green and contains everything to ship.
2. Dispatch on `main`:

   ```bash
   gh workflow run release.yml --ref main \
     -f release_bump=patch          # patch | minor | major
     # -f publish_docker=true       # opt-in GHCR publish
   ```

   Or **Actions → Release → Run workflow**.

3. Prepare run opens `chore(release): vX.Y.Z`, restura-bot merges via App
   bypass, then `dispatch-publish` starts a second run with `release_pr=<n>`.
4. Publish run (same commit as the prepare PR merge):

   `release-pr` → `release-secrets` → `preflight` → `sbom` → draft GitHub
   release → **desktop** (sign/notarize/upload) → `attest-desktop` →
   `build-cli` / optional Docker / `deploy-web` → `publish-cli` →
   `publish-release` (draft → public) → release feed.

5. Desktop runs first so signing/notarization failures leave npm, Docker and
   Cloudflare unpublished.
6. Verify:

   ```bash
   gh attestation verify Restura-<version>.dmg --repo dipjyotimetia/restura
   gh attestation verify oci://ghcr.io/dipjyotimetia/restura:<version> \
     --repo dipjyotimetia/restura   # only if publish_docker was true
   npm view restura-cli@<version> --json | jq .dist.attestations
   ```

   macOS after install: `codesign` / `spctl` as in [`SECURITY.md`](../SECURITY.md#verifying-downloads).

### Prerelease (beta)

```bash
gh workflow run release.yml --ref main \
  -f release_bump=patch \
  -f prerelease=true \
  -f prerelease_identifier=beta.1
```

Publishes a GitHub prerelease with `beta*.yml` updater manifests. CLI / Docker /
production web publish gates differ from stable — see `release.yml` job `if:`
conditions and CI_CD.md.

### Versioning

- Versions come from `package.json` via `scripts/release-version.mjs`, not from
  inventing tags by hand.
- Do **not** push the stable app tag yourself; the workflow creates it.
- Prepare PR bumps root + `cli` + `extension/vscode` workspace versions.
  Chrome extension version lives in `extension/chrome/public/manifest.json` and
  is **not** bumped by `release.yml` — ship via [`EXTENSION_RELEASE.md`](./EXTENSION_RELEASE.md).

### Packaging per OS (what release builds)

From `electron-builder.json`:

| OS | Artifacts | Arch |
| --- | --- | --- |
| macOS | DMG + ZIP (updater) | arm64 |
| Windows | NSIS + portable | x64 |
| Linux | AppImage + deb + rpm | x64 |

Stable macOS fails closed without Developer ID for `APPLE_TEAM_ID`, expected
bundle id, hardened runtime, strict `codesign`, and a valid notarization ticket
on the updater ZIP. Windows signing is optional (`WIN_CSC_*`).

#### Windows updater signature check

electron-updater checks each downloaded NSIS update against the
`publisherName` in the installed copy's `resources/app-update.yml`, and refuses
it unless its Authenticode signer matches. electron-builder writes that list
from the Windows certificate, so leave `publisherName` out of
`electron-builder.json`:

- **No `WIN_CSC_*`:** no `publisherName` is written and installed copies skip
  the check (only the SHA-512 in `latest.yml` is checked). This is the state
  from v1.21.0.
- **With `WIN_CSC_*`:** the certificate subject is written and every later
  update must be signed by it. Changing to a certificate with another subject
  strands those installs, the same way as below.

The Windows release leg runs electron-updater's own check on the new installer
(`scripts/verify-windows-update-signature.mjs`) and fails the release when they
disagree. With no certificate it only warns.

**Known issue (RESTURA-6):** v1.20.0 and older shipped `publisherName:
[Restura]` while the Windows build was unsigned, so those installs refuse
every later update with "not signed by the application owner". No release can
fix this from the server side. Those users need to install the current
`Restura-Setup-<version>.exe` from GitHub Releases once; updates work from then
on.

### Code signing / notarisation secrets

Live in the GitHub **`release`** environment (branch rule: `main` only). Full
table: [`CI_CD.md` §6](./CI_CD.md#6-release-secrets). Apple cert export notes:
[`notary.md`](./notary.md).

| Secret | Role |
| --- | --- |
| `CSC_LINK`, `CSC_KEY_PASSWORD` | macOS Developer ID `.p12` (base64) + password |
| `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` | Notarization |
| `WIN_CSC_LINK`, `WIN_CSC_KEY_PASSWORD` | Windows Authenticode (optional) |
| `SENTRY_*` | Desktop crash reporting + source maps |
| `CLOUDFLARE_API_TOKEN` | Production Worker/Pages (environment) |
| `CLOUDFLARE_ACCOUNT_ID`, `WORKER_PROXY_TOKEN` | Repository (also used by CI previews) |
| `CLOUDFLARE_PAGES_API_TOKEN` | Repository; CI preview/docs without Workers scope |
| `RELEASE_PR_APP_ID`, `RELEASE_PR_APP_PRIVATE_KEY` | restura-bot (release PR, merge lane, Renovate approve, Dependabot remediate) |

npm: trusted publishing on npmjs.com for workflow `release.yml`, **no
environment**, no long-lived npm token.

Weekly regression catch: **Actions → Release signing check** (or wait for
Monday cron). Signs with the real cert; skips notarize and publish.

### Auto-update

- Implementation: `electron/main/lifecycle/auto-updater.ts` (`electron-updater`).
- Feed: GitHub Releases via `electron-builder.json` `publish.provider: github`
  (no custom `setFeedURL`).
- Channels: user setting `latest` (default) vs `beta` (`allowPrerelease` +
  `beta*.yml`).
- Checks ~3s after launch, then every 6 hours. Disabled in dev or when
  `RESTURA_DISABLE_AUTO_UPDATE=true`.
- **Published updater assets are immutable.** Never replace a ZIP/installer/
  blockmap/`latest*.yml` under an already-public version. Ship a new patch.

Release notes panel (separate from the updater) prefers
`https://restura-releases.pages.dev/releases.json`.

### Docs site deploy

| Path | When |
| --- | --- |
| CI `docs` job | Every PR/push: type-check + build. |
| CI `docs-deploy` | **Only** when a push to `main` changes `docs-site/` |
| `npm run deploy:docs` | Manual maintainer deploy |
| `release-web` | Redeploys docs (and SPA/Worker/Echo) on a **stable** release |

### Extensions

Separate opt-in tags — follow [`EXTENSION_RELEASE.md`](./EXTENSION_RELEASE.md).

```bash
git tag vscode-vX.Y.Z vX.Y.Z && git push origin vscode-vX.Y.Z
# Chrome: bump extension/chrome/public/manifest.json first, then
git tag chrome-vX.Y.Z && git push origin chrome-vX.Y.Z
```

### Retry a failed release

| Situation | Action |
| --- | --- |
| Transient (notarization timeout, runner flake) before anything public | **Re-run failed jobs** on the same run |
| Desktop (or earlier) failed; needs a code fix; draft+tag only | Merge fix to `main` (no extra version bump), then `gh workflow run release.yml --ref main -f retry_release_tag=vX.Y.Z`. Refuses if the release is already public or `restura-cli@X.Y.Z` is on npm |
| npm / Docker / Cloudflare failed after desktop succeeded | **Re-run failed jobs** (same commit); npm publish is idempotent |
| Automatic `release_pr` dispatch never started | `gh workflow run release.yml --ref main -f release_pr=<n>` |
| Partly public and not recoverable by re-run | Cut a **new patch** release |

### Roll back / yank a bad public release

From [`SUPPLY_CHAIN_HARDENING.md` §5.3](./SUPPLY_CHAIN_HARDENING.md#53-a-shipped-release-is-bad):

1. Mark the GitHub release as a pre-release, warn in the notes, delete its
   assets. Do **not** overwrite updater files in place.
2. Deprecate the npm version (`npm deprecate restura-cli@<bad> "…"`). Within 72h
   and with no dependents, self-service unpublish may work; otherwise ask npm
   support.
3. Delete the GHCR **tag** but keep the digest for forensics.
4. Roll back Cloudflare: Pages → Deployments → Rollback; `wrangler rollback`
   for the Worker.
5. Unpublish or roll back extensions if they shipped with the bad release.
6. Publish a GitHub Security Advisory; rotate credentials; cut a clean patch
   from a known-good commit; write up under `docs/audits/`.

Desktop clients that already cached updater metadata for the bad version need
the next **new** patch version to recover — there is no supported in-place
asset rewrite.

Extension-only recovery: delete release/tag and re-tag
([`EXTENSION_RELEASE.md`](./EXTENSION_RELEASE.md#recovery-after-a-failed-run)).

---

## 6. Common failures and fixes

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `Node.js 24.18.0 is required` / npm pin fail | Wrong toolchain | Install exact `.nvmrc` + npm 12.1.0; `npm run toolchain:check` |
| `install-scripts … blocked` after a dep bump | New package needs `allowScripts` decision | `npm install-scripts ls` → approve/deny → commit `package.json` |
| `lockfile:check` fails | Unreviewed install script or non-npmjs registry entry | See CONTRIBUTING → Adding a dependency |
| Pre-commit rejects commit | Symlink / `.dev.vars` / `*.snap` / absolute local path | Fix staged files; use inline snapshots |
| Required check never appears / PR stuck | Requiring per-OS pack-smoke matrix names | Require only gate name `Electron pack smoke` |
| Electron pack smoke red | Packaging/asar/launch regression | Read OS leg logs; reproduce with `npm run electron:pack` + smoke scripts |
| Electron desktop e2e flake | Missing `path.txt` / Electron download / brokers | Optional check; re-run; prefer pack smoke for launch crashes |
| Hosted runner abandoned (`cancelled`, zero steps) | Infrastructure | `ci-runner-retry.yml` re-runs once; otherwise re-run manually |
| macOS “App is damaged” / Gatekeeper | Bad signature or notarization | `codesign` / `spctl`; do not strip quarantine on release artifacts ([DISTRIBUTION.md](./DISTRIBUTION.md#troubleshooting)) |
| Notarization timeout / fail | Apple ID / team / hardened runtime | Check `APPLE_*` secrets; signing-check workflow; 120m timeout in release desktop job |
| Release mid-flight signing fail (historical) | electron-builder keychain / cert | Signing-check workflow exists because v1.12.0 shipped npm+web while macOS signing failed |
| `Tag … does not match … version` (extensions) | Tag ≠ authoritative version file | Bump or retag; see EXTENSION_RELEASE.md |
| Web Store “version already exists” | Version already uploaded | Bump Chrome manifest, new tag |
| Renovate PR not merging | Missing App approval / red required check / auto-merge off | Check restura-bot secrets, required checks, “Allow auto-merge” |
| Merge lane idle | Missing `RELEASE_PR_APP_*` or PR held | Secrets; remove `merge-lane:hold`; resolve `merge-lane:conflict` |
| Docs claim check fails | Backticked path/script in docs-site does not exist | `npm run docs:claims` |
| Capability / codegen gate fails | Generated files drifted | `npm run capabilities:matrix`, OpenCollection/Postman type generators, commit outputs |

---

## 7. Security handling

### Secrets inventory (ops)

- Prefer GitHub Environments: **`release`** (prod signing + Cloudflare deploy
  token + Sentry) and **`extensions`** (store PATs). Repository secrets for
  values needed outside release (`RELEASE_PR_APP_*`, account id, proxy token,
  Pages-only token).
- Agent workflows that read untrusted PR/issue text must not hold tokens that
  can push `main`, publish, or read release secrets ([CI_CD.md](./CI_CD.md#ai-agent-workflows)).
- Credential rotation cadence: quarterly long-lived tokens; yearly signing cert
  expiry — [`SUPPLY_CHAIN_HARDENING.md` §6](./SUPPLY_CHAIN_HARDENING.md#6-review-cadence).
- Private credential inventory is tracked outside the repo (issue #1285); this
  runbook does not duplicate secret values.

### Dependency and security alerts

| Signal | Response |
| --- | --- |
| Dependabot alerts | `dependabot-remediate.yml` (schedule every 5 days or dispatch). Policy gate → PR. `force` input retries a cached attempt |
| Renovate PRs | Patch/minor auto-merge after restura-bot approve + required checks; majors manual |
| `security-audit.yml` | Visibility only; fix via Renovate / remediation, not by ignoring the audit |
| CodeQL / zizmor SARIF | Code scanning alerts; treat workflow findings like CI |
| Compromised dependency / leaked cred / bad release | Incident steps in [`SUPPLY_CHAIN_HARDENING.md` §5](./SUPPLY_CHAIN_HARDENING.md#5-incident-runbook) |
| Vulnerability report | Private advisory only — [`SECURITY.md`](../SECURITY.md) |

User-facing verification of downloads: [`SECURITY.md` → Verifying downloads](../SECURITY.md#verifying-downloads).

---

## 8. Checklists

### New contributor machine

- [ ] Node `24.18.0` + npm `12.1.0`; `npm run toolchain:check`
- [ ] `npm ci`
- [ ] `cp .dev.vars.example .dev.vars` if running the Worker locally
- [ ] `npm run dev` loads http://localhost:5173
- [ ] Optional desktop: `npm run electron:dev`
- [ ] Optional echo stack: `make setup`

### Before enabling auto-merge on a PR

- [ ] Required checks green on an up-to-date branch
- [ ] Related PRs: `npm run integration-check -- origin/feat/a origin/feat/b`
- [ ] `gh pr merge <n> --auto --squash` (merge lane advances the queue)

### Cutting a stable release

- [ ] `main` green; intended commits present
- [ ] `release` environment secrets present (preflight will fail closed if not)
- [ ] Dispatch `release.yml` with correct `release_bump` / `publish_docker`
- [ ] Watch prepare merge → publish run; desktop before npm/web
- [ ] Attestations + macOS `codesign`/`spctl` + updater `latest*.yml` sanity
- [ ] Optional: N−1 install → download → validate → restart into new version
- [ ] Confirm SPA / Worker / docs / (feed) URLs if web deploy ran

### Weekly maintenance (see also triage-maintenance skill)

- [ ] Security Audit + Scorecard + open code-scanning / Dependabot alerts
- [ ] Signing-check green (or dispatch after electron-builder bumps)
- [ ] Renovate dashboard / stuck auto-merge PRs
- [ ] Stale issues/PRs workflow (Sunday)

### After a security incident

- [ ] Follow SUPPLY_CHAIN_HARDENING §5 in order (revoke → yank → advisory → rotate → patch → audit write-up)

---

## 9. Open questions / gaps

Documented unknowns — do not invent process here:

1. **Public desktop yank vs immutable updater cache:** incident steps say delete
   release assets; clients that already fetched `latest*.yml` for that version
   may still need a **new** patch. Exact client-side cache TTL / failure UX is
   not spelled out beyond “ship a new patch”.
2. **Docker tag rollback detail:** “delete the GHCR tag, keep the digest” does
   not list which mutable tags (`latest`, `x.y`, `x.y.z`) a maintainer must
   move or leave, nor a digest-pin checklist for self-hosters beyond
   SELF_HOSTING.md pinning notes.
3. **Live credential inventory** (owners, expiry dates for Apple cert,
   Cloudflare tokens, marketplace PATs, npm trusted-publisher UI) lives in
   private tracking (#1285), not in-repo.
4. **`docs/notary.md`** is informal chat-style notes; treat CI_CD + DISTRIBUTION
   + this runbook as normative and tidy notary.md later if desired.
5. **Windows production signing** is optional; there is no release gate that
   Windows installers are Authenticode-signed. SmartScreen warnings are
   expected until `WIN_CSC_*` are configured. The release does fail when an
   installer would not pass its own updater's signature check (see
   "Windows updater signature check").
6. **Local “reproduce CI signing” recipe** is piecemeal (`CSC_*` env,
   `RESTURA_REQUIRE_SIGNED_MAC`, `electron:dist`); no single short section yet.
7. **Who may dispatch releases / approve environment protection:** branch and
   environment rules are documented; human on-call roster is not.
8. **Prerelease skip matrix** (what CLI/Docker/web do on beta) is encoded in
   `release.yml` conditionals — read the YAML when dispatching; a one-page
   matrix table would still help.

---

## 10. Verification notes (for this document)

Commands exercised on a Linux cloud agent while writing this runbook
(Node `24.18.0`, npm `12.1.0` after fixing PATH so nvm’s Node wins over a
system Node 22):

| Command | Result |
| --- | --- |
| `npm run toolchain:check` | Pass |
| `npm ci` | Pass |
| `npm run lint` / `npm run biome:ci` | Exit 0 (existing warnings only) |
| `npm run type-check` | Pass |
| `npm run test:tooling` | Pass (348) |
| `npm run architecture:check` | Pass |
| `npm run build` | Pass |
| `npm run electron:compile` | Pass |
| `npx vitest run tests/security/supply-chain-workflows.test.ts` | Pass |
| `npm --prefix docs-site ci` + `npm run docs:check` | Pass |

Not verified here (missing platform certs, Apple notary, Cloudflare/npm
publish credentials, or out of scope for a docs change):

- `npm run electron:dist` / signed or notarized installers
- `npm run electron:dev` GUI launch
- Full `npm run validate` / Playwright e2e / desktop e2e
- `gh workflow run release.yml` or any publish
- `npm run deploy` / `deploy:docs` against production
- Windows or macOS packaging hosts
