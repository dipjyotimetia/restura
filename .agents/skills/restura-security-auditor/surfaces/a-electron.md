# A. Electron desktop shell (`electron/main/`)

- **Window.** `webPreferences` keep `nodeIntegration:false, contextIsolation:true, sandbox:true, webSecurity:true` (`window-manager.ts`). Never embed `<webview>`: `will-attach-webview` is always prevented.
- **Navigation.** In production, `will-navigate` and `will-redirect` always `preventDefault`. Dev allows only `http://localhost:5173`.
  - `setWindowOpenHandler` always returns `{action:'deny'}` and may `shell.openExternal` only `SAFE_OPEN_PROTOCOLS` (`http:`, `https:`, `mailto:`).
  - Every `openExternal` uses a constant or a validated URL (`ShellUrlSchema`; MCP OAuth runs `assertOAuthEndpointUrl` first). Opening a `file:`, custom-scheme or attacker-built URL is a must-fix.
- **CSP and permissions (ADR-0026).** The production CSP (`main.ts`, which must stay identical to `ELECTRON_RENDERER_CSP` in `vite.config.mts`) never gains `'unsafe-eval'`.
  - It keeps `object-src 'none'`, `frame-ancestors 'none'`, `base-uri 'self'` and `form-action 'self'`.
  - The permission request/check handlers default-deny. Only `clipboard-sanitized-write` is allowed. A new permission needs an ADR update.
- **Preload.** One `contextBridge.exposeInMainWorld` of the typed API. Every method is bound to a fixed `IPC.*` constant through the `invoke`/`send` factories (`preload/invoke.ts`), so the renderer never chooses a channel and there is no generic invoke.
  - Listeners go through `channelEventBridge(prefix)` with prefixes registered in `CHANNEL_PREFIXES`.
- **Local listeners.** Every server main opens (capture bridge, mock server, MCP OAuth loopback, any future MCP HTTP transport) must:
  - bind `127.0.0.1`, never `0.0.0.0`;
  - check a loopback `Host` header (anti-rebind);
  - require an unguessable per-start token (`randomBytes(32)`, constant-time compare, empty token always fails) returned only over trusted IPC, never HTTP;
  - cap body size and validate with Zod;
  - time out.

  The capture bridge accepts only `POST /ingest` (16 MB cap). The OAuth loopback is one-shot, checks `state` with `timingSafeEqual`, and times out after 5 minutes.
- **Deep links (`restura://`).** Any app or web page can invoke these. `parseDeepLink` (`shared/deep-link.ts`) enforces:
  - ≤ 4096 chars, `restura:` only, no userinfo or hash;
  - a strict, non-duplicated param allowlist and an id regex.

  The `deepLink:fetchImport` download is https-only with no private/localhost targets or credentials, pins each redirect hop, rejects binary bodies and returns only generic errors. A deep link may only open or prefill the import dialog: never import silently, never carry OAuth codes (ADR-0031), never trigger a send or script.
- **Child processes.**
  - **git** (`git-runtime.ts`): `execFile('git')`, no shell, `-c core.fsmonitor= -c core.sshCommand=`, inherited `GIT_*` stripped, `GIT_ALLOW_PROTOCOL=https:ssh`, `GIT_LITERAL_PATHSPECS=1`, output/time caps.
    - Every operation passes `ensureDirectoryAllowed` (default-deny, registered collection directories only).
    - User paths go after `--` through `resolveWithin`. Ref names can't start with `-` or contain `..`, `@{` or `:`.
    - Remotes are https/ssh/scp only, with no embedded password. Clone is `['clone','--',url,dest]`.
  - **MCP stdio (ADR-0030):** nothing spawns before a main-owned native consent dialog, where default and cancel both mean deny.
    - Consent is keyed by an HMAC over the full canonical spec (program, args, cwd, env, handle digests); with no MAC key nothing is remembered.
    - The child env is a minimal allowlist plus user-declared vars. Execution-sensitive names (`NODE_OPTIONS`, `LD_*`, `DYLD_*`, `GIT_*`, proxies, CA bundles) must be plain and shown in full.
    - Commands: relative paths are rejected, PATH lookup never uses cwd, UNC/device/automount paths are refused, `shell:false`.
  - Any new `child_process` / `spawn` / `exec` use with a shell, or with argv built from collection or response data, is a must-fix.
  - External secret providers use the AWS/Azure SDKs only: no custom endpoints, Azure vault name `^[a-zA-Z0-9-]{3,24}$`, fixed `*.vault.azure.net` host.
- **Filesystem.** Renderer file ops pass `isPathSafe` (`storage/file-operations.ts`):
  - system roots denied;
  - only under userData, documents or home;
  - home denylist (`.ssh`, `.aws`, keychains, browser profiles…).

  The userData guard (`storage/userdata-guard.ts`) keeps renderer fs channels away from main-owned dotfiles and `*.json`, compared in canonical form (realpath, Win32 dot/space/ADS stripped, case-folded).
  - Prefer `isPathRealSafe` (symlink-resolved) for anything new.
  - Directory exports (Bruno, Postman v3 folders) open with `O_NOFOLLOW` at every level, refuse hardlinks, reject NUL/control/reserved/dot segments, cap files and bytes up front, and replace atomically.
  - Main never reads a file path that came from collection data. Imported form-data file rows arrive empty.
- **Encrypted storage.** Every store key is 32 random bytes sealed with safeStorage. With no keyring, the fallback is a `0o600` key file, a warning and `plaintext` keychain status.
  - Every new encrypted store registers in `ALL_STORE_KEYS`, and `primeStoreKeys()` runs before any IPC, including headless `--mcp-server` mode.
  - Renderer secure-storage routes `auth|token|password|passphrase|apiKey|secret|credential` keys to the encrypted store.
- **TLS and proxies.** `verifySsl` defaults to `true`; only explicit user config turns it off. The SOCKS/HTTP proxy host is resolved through `createSecureLookup`, which runs `assertResolvedAddressAllowed` on every address. Cloud metadata is refused even for IP literals.
- **Updates and signing.** `allowDowngrade` stays `false`. Windows `verifyUpdateCodeSignature` stays `true`. macOS keeps `hardenedRuntime` and `notarize`. Release keeps `RESTURA_REQUIRE_SIGNED_MAC`, `verify-electron-signature.mjs` and SLSA attestations. Widening mac entitlements or disabling fuses is a finding.
