/**
 * Where a response variable is written:
 * - `runtime`: in memory. The app keeps it for later sends until it is closed; a
 *   collection run keeps it for the rest of the run.
 * - `request`: only this request's own test script sees it.
 * - `environment` / `collection`: saved, as `rs.environment.set` /
 *   `rs.collectionVariables.set` are.
 */
export type ResponseVariableScope = 'runtime' | 'request' | 'environment' | 'collection';

/** One "set a variable from the response" row (see `shared/scripts/response-variables.ts`). */
export interface ResponseVariable {
  id: string;
  name: string;
  /** JavaScript over `res`, e.g. `res.body.token`. */
  expression: string;
  scope: ResponseVariableScope;
  enabled: boolean;
  description?: string;
}

/** What one row did. Never carries the value: it is often a credential. */
export interface ResponseVariableOutcome {
  /** The {@link ResponseVariable} row's id. */
  id: string;
  name: string;
  scope: ResponseVariableScope;
  set: boolean;
  /** Why it was not set. */
  error?: string;
}

export interface ScriptResult {
  success: boolean;
  logs: Array<{ type: 'log' | 'error' | 'warn' | 'info'; message: string; timestamp: number }>;
  errors: string[];
  variables: Record<string, string>;
  /** `skipped`: `pm.test(name)` without a callback (reported with `passed: true`). */
  tests?: Array<{ name: string; passed: boolean; error?: string; skipped?: boolean }>;
  /** `pm.globals.set/unset` mutations the script applied (Phase A). */
  globalsMutations?: Record<string, string | null>;
  /** `pm.collectionVariables.set/unset` mutations (Phase A). */
  collectionMutations?: Record<string, string | null>;
  /** What each response variable did, in order. Absent when the request sets none. */
  responseVariables?: ResponseVariableOutcome[];
  /** Values set by `runtime` response variables; a single send keeps them for the session. */
  runtimeWrites?: Record<string, string>;
  /** Runner flow control from `pm.execution.setNextRequest / skipRequest` (Phase A/C). */
  execution?: {
    nextRequest?: string | null;
    skipRequested?: boolean;
  };
  /**
   * Final `rs.request.metadata` after a pre-request script — present only when
   * the context supplied metadata (gRPC) AND the script changed it (#910).
   */
  requestMetadata?: Record<string, string>;
  /** `pm.visualizer.set(template, data)` payload (Phase D). */
  visualization?: {
    template: string;
    data: unknown;
  };
}
