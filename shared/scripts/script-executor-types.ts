import type { JudgeRequestInput, JudgeVerdict } from '@shared/protocol/ai/judge';
import type { ScriptResult as BaseScriptResult } from '../types';
import type { PmCookieAdapter, PmCookieRecord } from './cookie-adapter';

export type { PmCookieAdapter, PmCookieRecord };

/** What one script run did, as the sandbox reports it. */
export interface ScriptResult extends BaseScriptResult {
  /**
   * `pm.environment.set/unset` writes (also the top-level `environment` and the
   * legacy `postman.*Environment*` aliases): `null` removes the key. Hosts
   * persist these to the active environment, as Postman does. `pm.variables`
   * writes are local to the request (and the run) and are not listed.
   */
  environmentMutations?: Record<string, string | null>;
  /**
   * The outgoing headers after a pre-request script, present only when the
   * request had no gRPC metadata AND the script changed them
   * (`pm.request.headers.add/upsert/remove` or a direct property write).
   */
  requestHeaders?: Record<string, string>;
}

export interface PmRequestInfo {
  requestName?: string;
  requestId?: string;
  iteration?: number;
  iterationCount?: number;
  /** Postman-compatible: which script phase is running. */
  eventName?: 'prerequest' | 'test';
}

/**
 * Postman-compatible execution-location context bound onto `pm.execution.location`.
 * Populated by the collection runner; absent for one-off requests.
 */
export interface PmExecutionLocation {
  currentRequestName: string;
  folderPath: string[];
  collectionName: string;
}

/** Host-side capabilities injected by the harness. */
export interface ScriptHostBridges {
  /** Must use the same SSRF-guarded path as a top-level request. `signal`: the script was stopped. */
  sendRequest?: (input: PmSendRequestInput, signal?: AbortSignal) => Promise<PmSubResponse>;
  /** Produces a URL-scoped cookie adapter for the active request. */
  cookies?: (currentUrl: string | undefined) => PmCookieAdapter;
  /** Vault key-value store for `pm.vault`. */
  vault?: PmVaultAdapter;
  /** LLM-as-judge bridge for `rs.judge(output, opts)`. */
  judge?: (input: JudgeRequestInput) => Promise<JudgeVerdict>;
}

export interface PmSendRequestInput {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
}

export interface PmSubResponse {
  code: number;
  status: string;
  headers: Record<string, string>;
  /** Every Set-Cookie field, one entry each (the flat map can't hold them all). */
  setCookies?: string[];
  body: string;
  responseTime: number;
  responseSize: number;
}

export interface PmVaultAdapter {
  get(key: string): Promise<string | undefined>;
  set(key: string, value: string): Promise<void>;
  unset(key: string): Promise<void>;
}

/** Full constructor shape for `new ScriptExecutor({...})`. */
export interface ScriptExecutorOptions {
  /**
   * False skips the `require()` libraries and `pm.expect`, which take most of the
   * start-up time. `atob`, `btoa` and `Buffer` stay.
   */
  libraries?: boolean;
  /** The merged variable map (every scope); backs `pm.variables`. */
  envVars?: Record<string, string>;
  /**
   * The active environment's own values. When given, `pm.environment.get/has`
   * (and the top-level `environment`) read only this scope, as in Postman;
   * absent, they read the merged `envVars` (legacy behaviour).
   */
  environmentVars?: Record<string, string>;
  globalVars?: Record<string, string>;
  collectionVars?: Record<string, string>;
  iterationData?: Record<string, unknown>;
  info?: PmRequestInfo;
  location?: PmExecutionLocation;
  host?: ScriptHostBridges;
}

export interface ScriptContext {
  request?: {
    url: string;
    method: string;
    headers: Record<string, string>;
    /**
     * gRPC outgoing metadata. When supplied, `request.headers` is bound as a
     * live alias of it and a pre-request script's edits are reported back on
     * `ScriptResult.requestMetadata` (#910).
     */
    metadata?: Record<string, string>;
    body?: unknown;
  };
  response?: {
    status: number;
    statusText: string;
    headers: Record<string, string>;
    /** Every Set-Cookie field, one entry each (the flat map can't hold them all). */
    setCookies?: string[];
    /** gRPC trailing metadata (`rs.response.trailers`). */
    trailers?: Record<string, string>;
    /** gRPC streams: every inbound message, parsed (`rs.response.messages`). */
    messages?: unknown[];
    body: unknown;
    time: number;
    size: number;
    /** gRPC only: decoded google.rpc.Status error details (`pm.response.statusDetails`). */
    statusDetails?: unknown[];
  };
  environment: {
    get: (key: string) => string | undefined;
    set: (key: string, value: string) => void;
  };
  globals: {
    get: (key: string) => string | undefined;
    set: (key: string, value: string) => void;
  };
  console: {
    log: (...args: unknown[]) => void;
    error: (...args: unknown[]) => void;
    warn: (...args: unknown[]) => void;
    info: (...args: unknown[]) => void;
  };
  pm: {
    test: (name: string, fn: () => void) => void;
    expect: (actual: unknown) => {
      to: {
        equal: (expected: unknown) => void;
        be: { a: (type: string) => void; true: () => void; false: () => void };
        have: { property: (prop: string) => void; length: (len: number) => void };
      };
    };
    response: {
      to: {
        have: {
          status: (code: number) => void;
          header: (key: string, value?: string) => void;
          body: (value?: unknown) => void;
          jsonBody: (path?: string, value?: unknown) => void;
        };
        be: { ok: () => void; json: () => void; html: () => void };
      };
      time: { below: (ms: number) => void };
    };
    variables: {
      get: (key: string) => string | undefined;
      set: (key: string, value: string) => void;
    };
  };
}
