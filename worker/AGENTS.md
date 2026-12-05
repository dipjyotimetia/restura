# worker/

Hono app shared by the Cloudflare Worker (`worker/index.ts`) and the self-host Node server (`worker/node-entry.ts`) through `createApp(deps)`.

- Type-check: `npx tsc --noEmit -p worker/tsconfig.json`
- Tests: `npx vitest run worker`
- Self-host bundle: `npm run build:server`

Gotchas:
- `nodeEntry` adds env with `Object.assign(c.env, …)`. Never reassign `c.env`.
- Protocol logic (SSRF guard, header policy, proxying) belongs in `shared/protocol/`. Handlers here are thin adapters.
- A behaviour change here also needs Electron IPC and the CLI executors (parity).
