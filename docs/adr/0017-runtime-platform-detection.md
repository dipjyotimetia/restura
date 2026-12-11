# ADR 0017: Runtime Platform Detection

**Status:** Accepted, 2026-04-08

## Context

The same renderer bundle runs as a Cloudflare Pages SPA and inside Electron. The two differ only in _transport_: on the web, protocol executors call `/api/*` over HTTP; on desktop, they call Electron main-process handlers over the IPC bridge. We need a way for shared renderer code to pick the right transport. Two broad options: compile-time platform builds (separate bundles with dead-code elimination) or a single bundle that branches at runtime.

## Decision

Detect the platform **at runtime** via `isElectron()` in `src/lib/shared/platform.ts` (it checks for the `window.electron` bridge that the context-isolated preload exposes). Each feature's executor branches on `isElectron()` to choose IPC vs. HTTP; there is no behavioural difference beyond transport. This keeps a single bundle and a single code path, with the platform seam isolated to the executor boundary.

## Consequences

**Positive**

- One bundle to build, test, and ship; no per-platform build matrix for the renderer.
- The platform seam is explicit and centralized (`isElectron()` + per-executor branch), easy to reason about.

**Negative**

- A small amount of dead transport code ships to each platform (the unused branch), though it's negligible.
- Renderer code can be tempted to sprinkle `isElectron()` checks widely; the discipline is to confine them to executors/transport selection, not feature logic — capability differences belong in `capabilities.ts` ([ADR 0012](./0012-capability-matrix-source-of-truth.md)).

## Amendment (2026-12-11): capability questions go through the registry; isElectron() is ratcheted

- **"Can this platform do X?" is a registry lookup.** Renderer code calls `hasCapability('<key>')` from `src/lib/shared/capabilityHere.ts`, which reads the current Target's column of the row in `src/lib/shared/capabilities/` ([ADR 0012](./0012-capability-matrix-source-of-truth.md)). The UI gate, the "Desktop only" badge and the generated matrix then come from one row. A platform difference with no row gets one first (and `npm run capabilities:matrix`), rather than a bare `isElectron()`. `capabilities.ts` itself stays free of renderer imports because the matrix generator bundles it, so the helper lives beside it.
- **`isElectron()` is for transport and plumbing.** Picking IPC vs `/api/*` in an executor, subscribing to preload events, and checks that are genuinely about the runtime (window chrome, keyboard shortcut sets, Sentry, telemetry, persistence redaction) keep calling it.
- **Ratchet.** `scripts/architecture.config.mts` counts `isElectron(` in renderer production code under `src/` (tests and the definition in `src/lib/shared/platform.ts` excluded; comments count, so the cap is stable). `npm run architecture:check` fails above the cap and warns below it; `npm run architecture:tighten` lowers it. The first slice moved 39 call sites onto the registry (150 → 112).

## References

- Code: `src/lib/shared/platform.ts`, `src/lib/shared/capabilityHere.ts`, per-feature executors in `src/features/*/lib/`; ratchet in `scripts/architecture.config.mts`
- Related: [ADR 0012 (capability matrix)](./0012-capability-matrix-source-of-truth.md), [ADR 0001 (shared protocol layer)](./0001-shared-protocol-layer.md)
