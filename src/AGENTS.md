# src/

The React renderer, shared by web, self-host and Electron. Features are in `src/features/<protocol>/` and state is in `src/store/`.

- Type-check: `npm run type-check` (renderer only) or `npm run type-check:related`
- Tests: `npx vitest run src/features/<feature>` (jsdom project)

Gotchas:
- Declare deliberate web/desktop differences in `src/lib/shared/capabilities.ts` and its area modules, then run `npm run capabilities:matrix`. Gate a feature with `hasCapability('<key>')` (`capabilityHere.ts`), not `isElectron()`, which is for transport only and ratcheted (ADR 0017).
- The renderer holds `SecretRef` handles, never plaintext secrets (ADR-0007). New persisted state goes through `createPersistedStore` (Dexie on web and desktop; electron-store holds only the secret vault), never `window.localStorage` (ADR 0014); direct `localStorage` use is a ratchet that may only decrease (ADR 0028).

Glass surfaces (tokens in `src/styles/globals.css`):
- Panes on the canvas are `<Floater>` / `.sp-floater`: translucent, with no live blur because the backdrop picture is already soft. A Floater inside a pane or dialog turns into a flat raised card by itself, so don't add `bg-sp-surface` to one.
- Menus, dialogs, drawers and tooltips use `.sp-overlay` or `.sp-menu`, the only surfaces with `backdrop-filter`. Don't add blur elsewhere.
- `bg-sp-surface`, `-hi` and `-lo` are see-through tints. Anything that content scrolls or sits under (sticky headers, hover actions) needs `bg-sp-solid`.
- On the bare canvas use `text-sp-text` or `text-sp-muted` only; coloured text needs a pane behind it (`glassContrast.test.ts`).
- Selected tabs and segments use `.sp-tab` / `.sp-lozenge`, keyed to `aria-selected`, not an underline.
