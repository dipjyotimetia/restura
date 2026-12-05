# extension/

Two npm workspaces: `extension/chrome` (`@restura/extension`, a capture extension) and `extension/vscode` (`restura-vscode`).

- Chrome: `npm -w @restura/extension run type-check`, `npm -w @restura/extension run build`, e2e `npm run test:e2e:extension`
- VS Code: `npm -w restura-vscode run type-check`, `npm -w restura-vscode run test:unit`

Gotchas:
- Captured traffic can hold credentials. It is redacted with `shared/capture/secret-extractor.ts` before it is persisted. Keep that true, and never log raw exchanges.
