// Resource ceilings shared by every QuickJS runtime Restura creates (request
// scripts, eval script scorers and the agent sandbox provider), so a change to
// one cap cannot silently leave another sandbox looser than the rest.

/** Wall-clock ceiling for sync-only scripts. */
export const QUICKJS_MAX_EXECUTION_TIME_MS = 5000;
/**
 * Ceiling for scripts that await host-resolved promises (`pm.sendRequest`,
 * `pm.vault.*`): a sub-request itself takes seconds.
 */
export const QUICKJS_MAX_EXECUTION_TIME_MS_ASYNC = 30000;
/** Total for one run's libraries: all of them take about 0.35 s, or a few on a slow device. */
export const MAX_LIBRARY_LOAD_MS = 5_000;
/**
 * 64MB — the library bundle (~600KB raw) plus a cheerio DOM tree for a
 * moderate HTML page comfortably exceeds the legacy 10MB ceiling. Per-runtime
 * allocator, freed on dispose().
 */
export const QUICKJS_MAX_MEMORY_BYTES = 64 * 1024 * 1024;
/**
 * Native (WASM) stack ceiling for sandboxed recursion. It must stay well below
 * the stack the WASM build itself has: QuickJS then reports a catchable
 * "stack overflow", where running out of the real stack aborts the sandbox.
 */
export const QUICKJS_MAX_STACK_BYTES = 256 * 1024;
