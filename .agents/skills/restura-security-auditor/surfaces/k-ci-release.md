# K. CI, release and supply chain (`.github/workflows/`, build config)

- **Triggers and secrets:**
  - `pull_request_target` is only for jobs that never check out or run PR code (`merge-lane.yml` checks out only `scripts/merge-lane.mjs` from the default branch). `renovate-auto-approve.yml` requires actor, author and `auto_merge.enabled_by` to be `renovate[bot]`, every commit to be a verified `renovate[bot]` commit, and never merges or checks out code. Renovate PRs are same-repo PRs that receive secrets (unlike Dependabot): secret-bearing PR jobs must exclude them by PR author (`deploy-preview` does).
  - Secret-bearing jobs (`CLAUDE_CODE_OAUTH_TOKEN`, signing) run only when `head.repo.full_name == github.repository`.
  - Workflows start with `permissions: {}` and grant per job.
- **Injection and pinning:**
  - Untrusted `github.event.*` text (titles, bodies, branch names, comments) never goes directly into `run:`; pass it through `env:`.
  - Third-party actions are pinned by SHA.
- **Builds:**
  - Release keeps signing verification, notarisation and SLSA attestations.
  - `npm ci --ignore-scripts` where install scripts aren't needed.
  - No new `postinstall` that fetches remote code.
