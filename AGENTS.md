# AGENTS.md

Instructions for coding agents in this repository. `CLAUDE.md` imports this file, so there is one copy. It holds only what the automated gates cannot check; everything they can check fails with its own fix message.

## Project

Restura is a multi-protocol API client — HTTP/REST, GraphQL, gRPC, WebSocket, Socket.IO, SSE, Kafka, MQTT, MCP — plus an AI assistant and an Electron-only AI Lab. One React renderer ships to three targets: web (Cloudflare Pages + Worker), self-hosted Node/Docker, and Electron desktop. There is also a CLI runner (`cli/`).

## Commands

```bash
npm run dev                 # Vite (5173) + Worker via Miniflare
npm run type-check:all      # all tsconfigs — what CI runs (`type-check` is renderer only)
npm run lint                # Biome
npx vitest run path/to/file.test.ts
npm run architecture:check  # boundaries, IPC wiring, invariant ratchets
npm run validate            # full gate: static + tests + all builds
npm run electron:dev
npm run worktree:setup      # first command in any linked worktree
```

## Invariants no gate checks

- **Parity is the #1 bug class.** A behaviour change must land in every backend that runs it — web Worker, self-host Node, Electron IPC **and the CLI** (`cli/src/runner/executors/`) — or fail explicitly there. Check each one before calling a fix done. Deliberate platform differences are declared in `src/lib/shared/capabilities.ts`.
- **Protocol logic lives once, in `shared/protocol/`** (SSRF guard, header policy, body builder, wire-level auth signing, gRPC/MCP/SSE orchestrators). Backends supply a thin `Fetcher`; fix the shared core, not one adapter.
- **Secrets**: a `SecretRef` handle means the renderer never sees plaintext (ADR-0007). Do not resolve a handle outside the backend that sends the request, and never write secret material into collections, exports or logs.
- **AI**: the assistant is Electron-first (no `/api/ai` Worker route). AI Lab's `http-exec` target goes through the real `requestExecutor`, never a parallel HTTP path.
- **Worker**: `nodeEntry` must `Object.assign` onto `c.env`, never reassign it.

## Where to read before working on…

| Area | Load |
|---|---|
| Feature / new protocol / auth / importer | `.agents/skills/restura-feature-dev/SKILL.md` |
| Architecture notes | `docs/agents/architecture.md` |
| Shipping and release gates | `.agents/skills/restura-production-checks/SKILL.md`, `.agents/skills/ship-check/SKILL.md` |
| Reviewing a diff / PR | `.agents/skills/code-review/SKILL.md`, `REVIEW.md` |
| UI change | `.agents/skills/verify-ui-change/SKILL.md` |
| Electron main, packaging, launch | `.agents/skills/verify-desktop-change/SKILL.md` |
| Multi-PR / parallel agents | `docs/agents/delivery.md`, `.agents/skills/batch-ship/SKILL.md` |
| Security boundary | `.claude/agents/restura-security-auditor.md`, `tests/security/` |
| Domain terms, decisions | `CONTEXT.md`, `docs/adr/` |
| CLI | `cli/README.md` |

Claude Code reaches the same skills through `.claude/skills/` links. Issues live in GitHub Issues (`gh`).

## Working loop

- **Verify before done.** Compiling is not verified: for a UI change run the app and drive it in a browser; for `electron/` main or packaging, compile and launch with `RESTURA_SMOKE=1`. Iterate against a gate (`npm run validate`) with an attempt cap.
- **Red-first tests**, colocated `*.test.ts(x)`; security regressions go in `tests/security/`.
- **One topic per branch.** Two PRs touching the same file are one PR. Review the combined result of a batch (`npm run integration-check -- <branches>`): seam bugs are invisible per branch.
- **Encode fixes upward**: when something slips through, add a test or a ratchet, not a paragraph here.

## When summarizing this conversation

Keep: the task and its acceptance criteria; which backends are in scope and which still need wiring; security-boundary decisions verbatim; failing gates with `file:line`; whether generated files (`docs/CAPABILITY_MATRIX.md`, OpenCollection types) still need regenerating.
