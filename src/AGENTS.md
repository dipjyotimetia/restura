# src/

The React renderer, shared by web, self-host and Electron. Features are in `src/features/<protocol>/` and state is in `src/store/`.

- Type-check: `npm run type-check` (renderer only) or `npm run type-check:related`
- Tests: `npx vitest run src/features/<feature>` (jsdom project)

Gotchas:
- Declare deliberate web/desktop differences in `src/lib/shared/capabilities.ts` and its area modules, then run `npm run capabilities:matrix`. Gate a feature with `hasCapability('<key>')` (`capabilityHere.ts`), not `isElectron()`, which is for transport only and ratcheted (ADR 0017).
- The renderer holds `SecretRef` handles, never plaintext secrets (ADR-0007). New persisted state goes through `createPersistedStore` (Dexie on web and desktop; electron-store holds only the secret vault), never `window.localStorage` (ADR 0014); direct `localStorage` use is a ratchet that may only decrease (ADR 0028).
- Anything a user sees: use the `restura-ui` skill first. Surfaces, colours and spacing: `docs/agents/glass-ui.md`.
