const SCRIPT_SEP = '\n\n// --- next script ---\n\n';

/**
 * Group an OpenCollection `Script[]` by lifecycle stage into Restura's
 * `preRequest` / `test` strings. Multiple scripts of the same type concatenate
 * with a clear separator. Unsupported types (`after-response`, `hooks`) are
 * returned in `unrecognized` for the caller to surface — kept side-effect-free
 * so `from-internal.ts` can reuse it for export-time staleness comparison
 * without polluting the import counters. Shared by both the request-level
 * `runtime.scripts` and the collection/folder-level `request.scripts`
 * (RequestDefaults) containers.
 */
export function groupScripts(scripts: unknown): {
  preRequest?: string;
  test?: string;
  unrecognized: string[];
} {
  if (!Array.isArray(scripts)) return { unrecognized: [] };
  const pre: string[] = [];
  const test: string[] = [];
  const unrecognized: string[] = [];
  for (const s of scripts) {
    const script = (s ?? {}) as { type?: string; code?: string; file?: { path?: string } };
    const code = typeof script.code === 'string' ? script.code : '';
    if (!code) continue; // file-ref scripts (script.file.path) deferred to Phase 1
    switch (script.type) {
      case 'before-request':
        pre.push(code);
        break;
      case 'tests':
        test.push(code);
        break;
      case 'after-response':
      case 'hooks':
        unrecognized.push(script.type);
        break;
    }
  }
  return {
    ...(pre.length > 0 ? { preRequest: pre.join(SCRIPT_SEP) } : {}),
    ...(test.length > 0 ? { test: test.join(SCRIPT_SEP) } : {}),
    unrecognized,
  };
}

/**
 * Export-time staleness check for collection/folder scripts, like the
 * auth one in `from-internal.ts`. Converts the cached `_oc` bag's `request.scripts`
 * through the SAME import grouping (`groupScripts`) and compares the resulting
 * pre/test strings against the current internal fields. Equal → cached bytes
 * are still true (emit verbatim); different → scripts were edited in-app and
 * the cached doc must be rebuilt. `groupScripts` is side-effect-free, so this
 * never touches the import-time unrecognized-script counters.
 */
export function scriptsUnchanged(
  cachedNode: unknown,
  preRequest: string | undefined,
  test: string | undefined
): boolean {
  const cachedRequest = (cachedNode as { request?: unknown } | undefined)?.request;
  const cached = groupScripts((cachedRequest as { scripts?: unknown } | undefined)?.scripts);
  return (cached.preRequest ?? '') === (preRequest ?? '') && (cached.test ?? '') === (test ?? '');
}
