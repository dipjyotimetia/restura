# AGENTS.md

Instructions for coding agents in this repository. `CLAUDE.md` imports this file.

## Project

Restura is a multi-protocol API client — HTTP/REST, GraphQL, gRPC, WebSocket, Socket.IO, SSE, Kafka, MQTT, MCP — plus an AI assistant and an Electron-only AI Lab. One React renderer ships to three targets: web (Cloudflare Pages + Worker), self-hosted Node/Docker, and Electron desktop. There is also a CLI runner (`cli/`).

## Commands

```bash
npm run dev                 # Vite (5173) + Worker via Miniflare
npm run type-check:all      # all tsconfigs — what CI runs (`type-check` is renderer only)
npm run lint                # Biome
npx vitest run path/to/file.test.ts
npm run architecture:check  # boundaries, IPC wiring, invariant ratchets
npm run verify:changed      # checks for exactly what changed; run before calling work done (`verify` skill)
npm run validate            # full gate: static + tests + all builds
npm run electron:dev
npm run worktree:setup      # first command in any linked worktree
```

Folder map: `docs/agents/codebase-map.md`. The main folders have their own `AGENTS.md` with scoped commands.

## Verification loop

A successful edit is not a result; a passing run is. After any code change, run the `verify` skill (`npm run verify:changed`), fix and rerun until it passes, and do or rule out every MANUAL item it prints. After three failed rounds on the same check, stop and ask. Never weaken a check to get green. On high-risk paths (REVIEW.md "Review depth") a passing run also needs an independent judge: run the `code-review` skill and record its report with `npm run verify:changed -- --record-judge <report>` (pass = 0 Important). A pass stamps the content it checked, and the Stop hook and the commit gate read that stamp (ADR 0032, verification-loop amendment).

## Invariants no gate checks

- **Parity is the #1 bug class.** A behaviour change must land in every backend that runs it — web Worker, self-host Node, Electron IPC **and the CLI** (`cli/src/runner/executors/`) — or fail explicitly there. Check each one before calling a fix done. Deliberate platform differences are declared in `src/lib/shared/capabilities.ts`.
- **Protocol logic lives once, in `shared/protocol/`** (SSRF guard, header policy, body builder, wire-level auth signing, gRPC/MCP/SSE orchestrators). Backends supply a thin `Fetcher`; fix the shared core, not one adapter.
- **Secrets**: a `SecretRef` handle means the renderer never sees plaintext (ADR-0007). Do not resolve a handle outside the backend that sends the request, and never write secret material into collections, exports or logs.
- **AI**: the assistant is Electron-first (no `/api/ai` Worker route). AI Lab's `http-exec` target goes through the real `requestExecutor`, never a parallel HTTP path.
- **Worker**: `nodeEntry` must `Object.assign` onto `c.env`, never reassign it.
