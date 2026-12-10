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
npm run validate            # full gate: static + tests + all builds
npm run electron:dev
npm run worktree:setup      # first command in any linked worktree
```

Folder map: `docs/agents/codebase-map.md`. The main folders have their own `AGENTS.md` with scoped commands.

## Invariants no gate checks

- **Done means verified**: run the `verify` skill after code changes (ADR 0032).
- **Parity is the #1 bug class.** A behaviour change must land in every backend that runs it — web Worker, self-host Node, Electron IPC **and the CLI** (`cli/src/runner/executors/`) — or fail explicitly there. Check each one before calling a fix done. Deliberate platform differences are declared in `src/lib/shared/capabilities.ts`.
- **Protocol tiers**: check `docs/PROTOCOL_TIERS.md` before adding a protocol, transport or protocol feature. New protocols start desktop-only; frozen items take fixes only.
- **Protocol logic lives once, in `shared/protocol/`** (SSRF guard, header policy, body builder, wire-level auth signing, gRPC/MCP/SSE orchestrators). Backends supply a thin `Fetcher`; fix the shared core, not one adapter.
- **Secrets**: a `SecretRef` handle means the renderer never sees plaintext (ADR-0007). Do not resolve a handle outside the backend that sends the request, and never write secret material into collections, exports or logs.
- **AI**: the assistant is Electron-first (no `/api/ai` Worker route). AI Lab's `http-exec` target goes through the real `requestExecutor`, never a parallel HTTP path.
- **Worker**: `nodeEntry` must `Object.assign` onto `c.env`, never reassign it.
