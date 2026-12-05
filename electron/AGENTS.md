# electron/

Electron main process (`electron/main/`), the preload bridge, and the IPC channel registry (`electron/shared/channels/`).

- Type-check: `npx tsc --noEmit -p electron/tsconfig.json`
- Tests: `npx vitest run electron`, then `npm run test:electron:critical-coverage` for handlers, IPC validators, security or lifecycle
- Compile: `npm run electron:compile`
- IPC wiring: `npm run architecture:check`

Gotchas:
- IPC triple: register a new channel in `electron/shared/channels/`, handle it in main, and expose it in `electron/main/preload.ts`. Validate its input with Zod.
- Secret handles resolve only in main (`electron/main/security/secret-handle-store.ts`). Never send plaintext to the renderer.
