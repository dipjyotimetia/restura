# Codebase map

One line per top-level folder. Folders marked ★ have their own `AGENTS.md`/`CLAUDE.md` with scoped commands, which load when you work there. Start a scoped task in that folder and run its tests, not the full suite.

| Folder | What it is |
| --- | --- |
| `src/` ★ | React renderer shared by web, self-host and Electron. `src/features/<protocol>/` and `src/store/` |
| `shared/` ★ | Runtime-neutral code for every backend. `shared/protocol/` is the single protocol core |
| `worker/` ★ | Hono app: Cloudflare Worker and self-host Node entry (`createApp(deps)`) |
| `electron/` ★ | Desktop main process, preload bridge, IPC channel registry |
| `cli/` ★ | CLI runner workspace. `cli/src/runner/executors/` is the fourth backend |
| `extension/` ★ | Chrome capture extension and VS Code extension workspaces |
| `docs-site/` ★ | Public docs (Astro), with its own install |
| `docs/` | Internal docs: architecture, ADRs (`docs/adr/`), protocol tiers (`docs/PROTOCOL_TIERS.md`), security, release, [ops runbook](../RUNBOOK.md) |
| `tests/` | Cross-cutting Node tests: architecture invariants, parity, harness |
| `e2e/`, `e2e-electron/` | Playwright suites for web and desktop. `e2e/mocks/proto/gen/` is generated |
| `echo/`, `echo-local/` | Echo test server (Worker) and the local protocol stack used by e2e |
| `scripts/` | Build, gate and eval tooling (`scripts/architecture.config.mts` holds the invariant ratchets) |
| `evals/` | Harness, routing and build evals (ADR 0033) |
| `.claude/`, `.agents/` | Agent harness: hooks, settings, subagents, skills (`.claude/skills` links into `.agents/skills`) |
| `vendor/` | Vendored OpenCollection and Postman schemas, the inputs to type generators |
| `public/`, `site/` | Static assets and headers for the web app, and the landing page |
