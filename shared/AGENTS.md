# shared/

Platform-neutral code that every backend imports: renderer, Worker, Electron and CLI.

- Tests: `npx vitest run shared/<area>`
- Type-check: `npm run type-check:all`. Every tsconfig includes `shared/`, so the renderer-only `type-check` is not enough.

Gotchas:
- `shared/protocol/` holds the protocol logic (SSRF guard, header policy, body builder, auth signing, gRPC/MCP/SSE orchestrators). Fix bugs here, not in one adapter.
- No backend-only imports (`electron`, `undici`, `node:net`, `node:tls`). Backends inject those through a `Fetcher`.
- `shared/opencollection/spec-types.ts` is generated. Run `npm run gen:opencollection-types` to regenerate it.
