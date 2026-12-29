import type { ContractCheck } from '@shared/contracts/check';
import type { LoadedRequest } from '../runner/collectionLoader.js';
import type { GrpcSchemaDriftCheck } from '../runner/executors/grpc-drift.js';
import type { HttpFileReportEntry } from '../runner/httpFileRun.js';
import type { CliPostmanImportReport } from '../runner/postmanImport.js';

export interface RunMeta {
  collectionName: string;
  collectionDir: string;
  startedAt: number;
  /**
   * Estimated total requests to run (filtered × iterations), for progress
   * display. Best-effort: script flow control (`setNextRequest`) can make the
   * actual count differ.
   */
  total?: number;
  /** Total iteration count when `--data` drove the run; absent for single runs. */
  iteration?: number;
}

export interface AssertionResult {
  name: string;
  passed: boolean;
  error?: string;
  /** `pm.test(name)` with no callback: skipped (carries `passed: true`). */
  skipped?: boolean;
}

// Single source of truth lives in the executor layer; re-exported here to avoid drift.
import type { GrpcStatusInfo, GrpcStreamSummary, StreamEvent } from '../runner/executors/types.js';

export type { GrpcStatusInfo, GrpcStreamSummary, StreamEvent };

/** One `console.*` line a pre-request or test script wrote. */
export interface ScriptConsoleLine {
  phase: 'pre-request' | 'test';
  type: 'log' | 'error' | 'warn' | 'info';
  message: string;
}

export interface RequestRunResult {
  request: LoadedRequest;
  status: number;
  passed: boolean;
  durationMs: number;
  bodyBytes: number;
  errorMessage?: string;
  responseHeaders?: Record<string, string>;
  /** Every Set-Cookie field, one entry each (RFC 6265 §3 — never folded). */
  setCookies?: string[];
  /** Populated by test script `pm.test(...)` calls when scripts run. */
  assertions?: AssertionResult[];
  /** SSE / WebSocket events captured during streaming protocol runs. */
  streamEvents?: StreamEvent[];
  /** gRPC status (code 0 = OK). Set only for gRPC requests. */
  grpcStatus?: GrpcStatusInfo;
  /** gRPC server streaming: message counts (the messages themselves stay out of reports). */
  grpcStream?: GrpcStreamSummary;
  /** 0-based iteration when `--data` drove the run. */
  iteration?: number;
  /** The request was never executed (see `LoadedRequest.blocked`); counted as errored. */
  notSent?: boolean;
  /** A pre-request script called `pm.execution.skipRequest()`: nothing was sent. */
  skipped?: boolean;
  /** What this row is when it is not a request: an Arazzo sub-workflow or message step. */
  kind?: 'workflow' | 'kafka' | 'mqtt' | 'sse';
  /**
   * An Arazzo step that failed, for this reason, and that a retry or a goto of the
   * workflow made up for: it counts as passed.
   */
  recovered?: string;
  /** `console.*` output of this request's scripts, pre-request first; absent when none. */
  consoleLogs?: ScriptConsoleLine[];
  /**
   * OpenAPI contract validation of the HTTP response (spec attached to the
   * collection, not `--no-contract`). A `fail` also adds a failed `Contract`
   * assertion and fails the request; absent when no spec applies.
   */
  contract?: ContractCheck;
  /**
   * gRPC `--fail-on-schema-drift` (#1100): the saved schema snapshot against
   * the reflected one. A `fail` or `error` also adds a failed `Schema drift`
   * assertion and fails the request; absent when not checked.
   */
  schemaDrift?: GrpcSchemaDriftCheck;
}

/**
 * An item the CLI did not run because it cannot (a Kafka / MQTT / Socket.IO
 * preset, a Postman placeholder, an unknown item type). Not a request result:
 * it never counts toward `summary.total` or "at least one request ran".
 */
export interface SkippedRunItem {
  name: string;
  /** Slash-joined folder path plus name. */
  path: string;
  /** `kafka`, `mqtt`, `socketio`, `placeholder`, or the unknown item type. */
  type: string;
  status: 'skipped';
  reason: string;
}

/**
 * Version of the JSON reporter's output (`schemaVersion`). Bump it on a
 * breaking change to the shape; adding optional fields is not breaking.
 * Contract: docs/cli/run-result.schema.json.
 */
export const RUN_RESULT_SCHEMA_VERSION = 1;

export interface RunResult {
  meta: RunMeta;
  durationMs: number;
  requests: RequestRunResult[];
  summary: {
    total: number;
    passed: number;
    failed: number;
    errored: number;
    /** Requests refused before execution (subset of `errored`); absent when 0. */
    notSent?: number;
    /** Requests skipped by `pm.execution.skipRequest()` (subset of `passed`); absent when 0. */
    skipped?: number;
    /** Items the CLI cannot run (`skippedItems`); absent when 0. Not part of `total`. */
    skippedItems?: number;
  };
  /** Items the CLI cannot run, each with its reason; absent when none. */
  skippedItems?: SkippedRunItem[];
  /** Postman inputs only: the shared import report (warnings, skipped symlinks). */
  importReport?: CliPostmanImportReport;
  /** `.http` files only: what was not followed (`blocks` stopped its request, `note` did not). */
  httpFileReport?: { entries: HttpFileReportEntry[] };
  /** The run was cancelled (SIGINT / SIGTERM) before every planned request ran. */
  interrupted?: boolean;
}

export interface Reporter {
  onStart?(meta: RunMeta): void | Promise<void>;
  onRequestStart?(request: LoadedRequest): void | Promise<void>;
  onRequestComplete?(result: RequestRunResult): void | Promise<void>;
  onEnd(result: RunResult): void | Promise<void>;
}
