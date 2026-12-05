# src/

The React renderer, shared by web, self-host and Electron. Features are in `src/features/<protocol>/` and state is in `src/store/`.

- Type-check: `npm run type-check` (renderer only) or `npm run type-check:related`
- Tests: `npx vitest run src/features/<feature>` (jsdom project)

Gotchas:
- Declare deliberate web/desktop differences in `src/lib/shared/capabilities.ts` and its area modules, then run `npm run capabilities:matrix`.
- The renderer holds `SecretRef` handles, never plaintext secrets (ADR-0007). Never use `window.localStorage` for new persistence.
