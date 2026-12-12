# ADR 0028: TypeScript Architecture Boundaries and Maintainability Gates

**Status:** Accepted, 2026-07-16

## Context

Restura is one TypeScript product compiled into several independent programs: the React renderer, Cloudflare and Node backends, Electron main/preload, the CLI, and extensions. TypeScript project references catch local type errors, but they do not prevent a runtime package from importing in the wrong direction, introducing a cycle, or growing a new monolithic module. Several backend consumers also depended on renderer-owned modules through compatibility paths, which made ownership unclear even when the code happened to compile.

## Decision

The repository has explicit source zones for `shared/`, the renderer, Worker, Electron main/types, CLI, extensions, echo runtimes, and TypeScript tooling. `shared/` is the dependency floor and may not depend on a runtime application. Worker, Electron main, Electron API types, and CLI may not depend on renderer-owned `src/` modules. Renderer compatibility barrels may temporarily re-export shared implementations, but backend consumers import the shared owner directly.

`npm run architecture:check` parses TypeScript syntax and enforces:

- the forbidden zone directions in `scripts/architecture.config.mts`;
- an acyclic runtime import graph (type-only imports do not create runtime cycles);
- an 800-line ceiling for new production TypeScript files;
- exact, non-growing caps for documented legacy oversized modules;
- exact, non-growing repo-wide counts of configured source patterns (`sourcePatternRatchets`) — first used for off-scale font sizes in `src/**/*.tsx` (pixel `text-[Npx]` classes and sub-11px `text-sp-*` tokens), which may only decrease.

The store/connection-manager cycles were replaced with explicit lifecycle coordinators. Cross-runtime types, schemas, secret/redaction helpers, OpenCollection, MCP-server policy, variable helpers, and the QuickJS executor now live in `shared/`; the old renderer paths are compatibility re-exports only.

The Electron boundary is composed by domain:

- `electron/main/preload.ts` assembles APIs from `electron/main/preload/`;
- `electron/main/ipc/ipc-validators.ts` is a compatibility barrel over `ipc/validators/`;
- `electron/types/electron-api.ts` composes type modules under `electron/types/api/`.

Tooling is checked separately through `tsconfig.tooling.json` and the legacy-JavaScript ratchet in `tsconfig.tooling-js.json`. `npm run validate` is the canonical local core-product contract and runs static checks, root/workspace tests, web, self-host, Electron-renderer/main, and extension builds, plus bundle-size checks. Docs, end-to-end, packaging, and deploy jobs remain separate CI surfaces.

## Consequences

- Architectural drift fails deterministically before review instead of depending on convention.
- Shared code has one runtime-neutral owner, while renderer compatibility paths avoid a disruptive one-shot migration.
- Existing large modules remain visible debt and cannot grow; removing a grandfathered entry is part of completing a split.
- Adding a source zone, alias, generated-file convention, or intentional dependency direction requires updating the policy and its tests.

## Verification

- `tests/architecture-policy.test.ts`
- `npm run architecture:check`
- `npm run type-check:all`
- `npm run validate`

### Amendment 2026-10-25

`npm run architecture:check` gained these rules; the Decision above is unchanged.

- **Zone bans:** `electron/main` -> `worker` and `cli` -> `worker` imports fail (the Worker is never bundled into Electron or the CLI).
- **IPC triple:** every `*_IPC` channel declared in `electron/shared/channels/` must be handled in Electron main and exposed by preload, and preload exports must be typed against `ElectronAPI`. Intentional exceptions live in `ipcTriplePolicy` allowlists, each with a reason.
- **Forbidden config key:** `DEV_BYPASS_AUTH` in any `wrangler*.json*` fails.
- **New ratchets:** direct `localStorage` use in renderer and `shared` code, and inline `ipcMain` handlers that do not go through `createValidated*`. Both may only decrease.

### Amendment 2026-11-07

- **New ratchet (max 0):** Ajv imports (`ajv`, `ajv-*`, subpaths; static, dynamic or `require`) in `src/` and `shared/` `.ts`/`.tsx` files. That code runs in the Electron renderer, whose CSP blocks Ajv's `new Function` codegen (ADR 0026); use `checkJsonSchema` from `shared/protocol/json-schema-check.ts`. Node-only code (Electron main, CLI, Worker) may keep Ajv.

### Amendment 2026-12-11

The ceiling for new production TypeScript files is lowered from 800 to 600 lines (`maxNewProductionFileLines` in `scripts/architecture.config.mts`). Many modules had grown to just under 800 (about 30 sat between 750 and 800 lines), so the old ceiling no longer pushed splits.

- The 72 production files above 600 lines on that day are pinned in `grandfatheredFileLines` at their exact size, using the existing exact, non-growing cap mechanism: a file over its pin fails, a file under it is a warning until `npm run architecture:tighten` lowers the pin, and the entry is removed once the file fits under 600.
- A file split out of a grandfathered module is new code and gets the 600-line ceiling.
