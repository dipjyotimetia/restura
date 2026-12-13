# J. Extensions

- **Browser capture (ADR-0024):**
  - MV3 permissions stay `debugger`, `sidePanel`, `storage` and `tabs`, with `host_permissions` only `http://127.0.0.1/*`.
  - No content scripts and no `externally_connectable`.
  - `onMessage` input is Zod-validated.
  - Every exchange is redacted before it is persisted or exported.
- **VS Code (ADR-0025):**
  - `untrustedWorkspaces` and `virtualWorkspaces` stay unsupported.
  - The CLI is launched with `execFile` and an argument array, never a shell.
  - Webviews keep `enableScripts:false`, a nonce CSP with `default-src 'none'`, and escaping on every interpolated value.
  - Inline Send goes through `executeHttpProxy` with the DNS-guarded `nodeFetcher` on every hop.
