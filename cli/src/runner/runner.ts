import { CLI_SCOPE_POLICY, RunScope } from '@shared/collection-run/scope';
import {
  type IterationHost,
  type IterationRow,
  pickNextRequest,
  resolveIterationRows,
  type StepOutcome,
  sequenceCollectionRun,
} from '@shared/collection-run/sequencer';
import { foldScriptPhases, settleVerdict, skipVerdict } from '@shared/collection-run/verdict';
import { applyVarMutations } from '@shared/collections/variable-mutations';
import { formatViolations } from '@shared/contracts/check';
import type { ExternalSecretResolver } from '@shared/secrets/external-secret-resolver';
import { substituteVariables } from '@shared/variables/resolver';
import type {
  Reporter,
  RequestRunResult,
  RunMeta,
  RunResult,
  ScriptConsoleLine,
  SkippedRunItem,
} from '../reporters/types.js';
import { type LoadedRequest, loadCollection, type SkippedItem } from './collectionLoader.js';
import { checkOutcomeContract, loadCliContract } from './contract.js';
import type { CliIterationRow } from './dataLoader.js';
import { executeRequest } from './executors/dispatch.js';
import {
  collectionTlsOverrideWarning,
  keylessClientCertWarning,
} from './executors/http-transport.js';
import type { ExecuteOutcome, OAuth2TokenCache } from './executors/types.js';
import { unavailableVariableRefusal } from './executors/variable-guard.js';
import { applyFilters, type FilterOptions } from './filter.js';
import { CliMcpSessionPool } from './mcpSession.js';
import { formatImportReport, importReportSize } from './postmanImport.js';
import { DEFAULT_RETRY, isIdempotentRequest, type RetryOptions, withRetry } from './retry.js';
import {
  applyPreRequestMetadata,
  type RunScriptResult,
  runPreRequestScript,
  runTestScript,
} from './scriptRunner.js';
import { buildDispatcher, type TlsOptions } from './undiciFetcher.js';

/**
 * The CLI does not apply the per-request HTTP version preference (#864, a
 * desktop-only setting): undici negotiates the protocol as usual. Returns the
 * one warning to print for a run, or undefined when no request forces one.
 */
export function httpVersionWarning(requests: readonly LoadedRequest[]): string | undefined {
  const forced = requests.filter((r) => {
    if (r.type !== 'http') return false;
    const v = r.request.settings?.httpVersion;
    return v !== undefined && v !== 'auto';
  }).length;
  if (forced === 0) return undefined;
  const noun = forced === 1 ? '1 request sets' : `${forced} requests set`;
  return (
    `[restura] WARNING: ${noun} an httpVersion preference that the CLI does not apply; ` +
    'the protocol is negotiated as usual. Use the desktop app to force HTTP/1.1, HTTP/2 or h2c.\n'
  );
}

/**
 * Per-request TLS settings (verifySsl:false, caCert, clientCert, minTlsVersion,
 * cipherSuites, serverCipherOrder) are applied on a dedicated connection — and,
 * like `--ca` without `--proxy`, that connection does not go through the
 * `HTTP(S)_PROXY` env vars. Returns the one warning to print when that applies
 * (an env proxy is set, no `--proxy`), or undefined.
 */
export function requestTransportWarning(
  requests: readonly LoadedRequest[],
  env: Readonly<Record<string, string | undefined>>,
  explicitProxy: string | undefined
): string | undefined {
  if (explicitProxy) return undefined;
  if (!(env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy)) return undefined;
  const direct = requests.filter((r) => {
    if (r.type !== 'http') return false;
    const s = r.request.settings;
    if (!s || s.proxy?.enabled) return false;
    return (
      s.verifySsl === false ||
      !!s.caCert?.pem ||
      !!(s.clientCert?.pfx || (s.clientCert?.cert && s.clientCert.key)) ||
      !!s.minTlsVersion ||
      !!s.cipherSuites ||
      !!s.serverCipherOrder
    );
  }).length;
  if (direct === 0) return undefined;
  const noun = direct === 1 ? '1 request sets' : `${direct} requests set`;
  return (
    `[restura] WARNING: ${noun} ${direct === 1 ? 'its' : 'their'} own TLS options; they connect directly, ` +
    'not through the HTTP_PROXY/HTTPS_PROXY env vars. Pass --proxy to route them through a proxy.\n'
  );
}

export interface RunOptions {
  envVars: Record<string, string>;
  /**
   * The environment file's own values (no globals file), backing
   * `pm.environment` with `overrideVars` on top. Absent: `envVars` stands in.
   */
  environmentVars?: Record<string, string>;
  /**
   * The `--globals` file's values, backing `pm.globals` (and the precedence
   * check that lets a `pm.globals.set` on one of them reach the send). Absent:
   * scripts have no globals scope.
   */
  globalsVars?: Record<string, string>;
  /**
   * `--env-var` values: above collection (and folder) variables, below the
   * iteration row and script writes — a CI override of a collection default.
   */
  overrideVars?: Record<string, string>;
  bail: boolean;
  timeoutMs: number;
  allowLocalhost: boolean;
  /** `--allow-private-ips`: permit RFC1918 / CGNAT / link-local targets (see ExecuteOptions). */
  allowPrivateIps?: boolean;
  /** Subset filters applied before execution. */
  filter?: FilterOptions;
  /** Data-driven iterations. Empty array (or undefined) = single iteration with no row vars. */
  iterations?: CliIterationRow[];
  /** Cap on iterations to run. */
  maxIterations?: number;
  /** Pause between requests (ms), like Newman's `--delay-request`. */
  delayRequestMs?: number;
  /** Retry policy for individual requests. */
  retry?: Partial<RetryOptions>;
  /** SSE: stream open duration (ms). */
  sseDurationMs?: number;
  /** SSE: stop after this many events. */
  sseMaxEvents?: number;
  /** WebSocket: how long to hold a socket open (ms). */
  wsDurationMs?: number;
  /** WebSocket: stop after this many incoming messages. */
  wsMaxMessages?: number;
  /** TLS options for outbound HTTPS (custom CA / client cert / insecure). */
  tls?: TlsOptions;
  /** Explicit HTTP(S) proxy URL. Overrides the HTTP_PROXY env var and composes with `tls`. */
  proxy?: string;
  externalSecretResolver?: ExternalSecretResolver;
  /**
   * Postman inputs: refuse to run (throw before any request) when the import
   * report has any entry — something was dropped, approximated or skipped.
   */
  strictImport?: boolean;
  /**
   * Validate HTTP responses against the OpenAPI spec the collection attaches.
   * Default on; `--no-contract` sets it false. No spec attached: nothing happens.
   */
  contract?: boolean;
  /** `--no-collection-tls-overrides`: ignore collection-level verifySsl:false / caCert / cipherSuites / minTlsVersion. */
  ignoreCollectionTlsOverrides?: boolean;
  /**
   * Cooperative cancel (Ctrl-C / SIGTERM from `restura run`): in-flight sends
   * are aborted, no further item or retry starts, and the partial result is
   * still reported (with `interrupted: true`).
   */
  signal?: AbortSignal;
}

/**
 * A phase's own `console.*` lines. The executor also logs one `✓ name` /
 * `✗ name: error` line per `pm.test` (the app console shows them); those are
 * already reported as assertions, so one such line per assertion is dropped.
 */
function scriptConsoleLines(
  phase: ScriptConsoleLine['phase'],
  result: RunScriptResult | undefined
): ScriptConsoleLine[] {
  if (!result) return [];
  const recorded = new Map<string, number>();
  for (const a of result.assertions) {
    const key = a.skipped
      ? `info\0○ ${a.name} (skipped)`
      : a.passed
        ? `info\0✓ ${a.name}`
        : `error\0✗ ${a.name}: ${a.error}`;
    recorded.set(key, (recorded.get(key) ?? 0) + 1);
  }
  const lines: ScriptConsoleLine[] = [];
  for (const l of result.logs) {
    const key = `${l.type}\0${l.message}`;
    const left = recorded.get(key) ?? 0;
    if (left > 0) {
      recorded.set(key, left - 1);
      continue;
    }
    lines.push({ phase, type: l.type, message: l.message });
  }
  return lines;
}

/**
 * The scripts' `console.*` lines for a request's result (pre-request first),
 * or nothing when the scripts logged none.
 */
function consoleLogsField(
  pre: RunScriptResult | undefined,
  test: RunScriptResult | undefined
): { consoleLogs?: ScriptConsoleLine[] } {
  const lines = [...scriptConsoleLines('pre-request', pre), ...scriptConsoleLines('test', test)];
  return lines.length > 0 ? { consoleLogs: lines } : {};
}

/**
 * Execute every request in a Restura collection (OpenCollection or legacy).
 *
 * High-level orchestration:
 *   1. Load collection → flatten to a request list → apply --folder/--include/--exclude.
 *   2. For each iteration (1 by default; one per row when `--data` is set):
 *      a. For each request: run pre-request script → execute (with retry) → test script.
 *      b. Pass/fail = (assertions all passed when scripts present) AND no script errors.
 *   3. Aggregate all results into a single RunResult; emit reporter callbacks.
 *
 * Variables are layered: env vars → collection vars → iteration-row vars
 * (row-level wins). Variables set inside scripts propagate within the
 * iteration AND back to the run-wide map for subsequent requests.
 */
export async function runCollection(
  collectionDir: string,
  options: RunOptions,
  reporter: Reporter
): Promise<RunResult> {
  // One MCP session per server for the whole run, closed however it ends (#901).
  const mcpSessions = new CliMcpSessionPool();
  try {
    return await runCollectionWithSessions(collectionDir, options, reporter, mcpSessions);
  } finally {
    await mcpSessions.dispose();
  }
}

async function runCollectionWithSessions(
  collectionDir: string,
  options: RunOptions,
  reporter: Reporter,
  mcpSessions: CliMcpSessionPool
): Promise<RunResult> {
  const loaded = await loadCollection(collectionDir);
  if (loaded.importReport && importReportSize(loaded.importReport) > 0) {
    // Human output: the grouped report goes to stderr (stdout stays the
    // reporter's); structured reporters get it on `RunResult.importReport`.
    process.stderr.write(formatImportReport(loaded.importReport));
    if (options.strictImport) {
      throw new Error(
        `--strict-import: the Postman import report has ${importReportSize(loaded.importReport)} ` +
          'entries (see above); refusing to run.'
      );
    }
  }

  // Merge: env vars first, then collection vars override.
  const baseVars: Record<string, string> = { ...options.envVars };
  // Run-scoped `pm.collectionVariables` backing map — separate from
  // `baseVars`/`allVars` (which fold everything together for `{{var}}`
  // substitution). Mutations carry forward within the run (Postman/Newman
  // semantics: transient, not written back to the collection file on disk).
  const collectionVars: Record<string, string> = {};
  for (const v of loaded.meta.variables ?? []) {
    if ((v as { enabled?: boolean }).enabled !== false) {
      baseVars[v.key] = v.value;
      collectionVars[v.key] = v.value;
    }
  }
  Object.assign(baseVars, options.overrideVars);
  const filtered = options.filter ? applyFilters(loaded.requests, options.filter) : loaded.requests;
  // Private names and SecretRef handles refuse the whole run before anything is
  // sent. A blocked request is never sent, and one the filters dropped never
  // runs, so neither one's variables can abort the run. A value a script writes
  // at run time is not on disk and is caught per item by the executor preflight.
  for (const item of filtered) {
    if (item.blocked) continue;
    const refusal = unavailableVariableRefusal(item, baseVars, 'private');
    if (refusal !== undefined) throw new Error(refusal);
  }
  // Loaded once; an attached spec that cannot be read refuses the run (exit 2).
  const contract =
    options.contract === false
      ? undefined
      : await loadCliContract(loaded.meta.contractSpec, collectionDir, (m) =>
          process.stderr.write(m)
        );
  const versionWarning = httpVersionWarning(filtered);
  if (versionWarning) process.stderr.write(versionWarning);
  const transportWarning = requestTransportWarning(
    filtered.filter((r) => !r.blocked),
    process.env,
    options.proxy
  );
  if (transportWarning) process.stderr.write(transportWarning);
  // Blocked items are never sent, so they never warn.
  const httpSettings = filtered.flatMap((r) =>
    r.type === 'http' && !r.blocked ? [{ name: r.request.name, settings: r.request.settings }] : []
  );
  const tlsOverrideWarning = collectionTlsOverrideWarning(
    httpSettings,
    options.ignoreCollectionTlsOverrides === true
  );
  if (tlsOverrideWarning) process.stderr.write(tlsOverrideWarning);
  const clientCertWarning = keylessClientCertWarning(httpSettings, options.tls);
  if (clientCertWarning) process.stderr.write(clientCertWarning);

  // One iteration (with empty row vars) by default; multiple when --data is set.
  const iterations = resolveIterationRows({
    dataRows: options.iterations,
    maxIterations: options.maxIterations,
  });
  const isDataDriven = iterations.length > 1 || (options.iterations?.length ?? 0) > 0;

  const meta: RunMeta = {
    collectionName: loaded.meta.name,
    collectionDir,
    startedAt: Date.now(),
    total: filtered.length * iterations.length,
  };
  await reporter.onStart?.(meta);

  const retry: RetryOptions = {
    ...DEFAULT_RETRY,
    ...(options.retry ?? {}),
  };

  // Dispatcher (TLS + explicit proxy) built once and reused for every request.
  const dispatcher = buildDispatcher(
    options.tls,
    options.proxy,
    options.allowLocalhost,
    options.allowPrivateIps === true
  );
  // client_credentials tokens are reused within this run only.
  const oauth2TokenCache: OAuth2TokenCache = new Map();

  const results: RequestRunResult[] = [];

  // The run-wide variable scope (env, collection, `--env-var`, and the script
  // writes that outlive an iteration), as in Newman and the app's runner: a
  // token fetched in iteration 1 is still set in iteration 2.
  const scope = new RunScope({
    policy: CLI_SCOPE_POLICY,
    environment: options.envVars,
    collection: collectionVars,
    overrides: options.overrideVars,
  });

  // `pm.environment`'s view (Postman: the environment scope only, never
  // collection, folder, globals or data values): the environment plus
  // `--env-var`, and the environment writes scripts made so far in the run.
  const runEnvironment: Record<string, string> = {
    ...(options.environmentVars ?? options.envVars),
    ...options.overrideVars,
  };
  // `pm.globals`' view: the --globals file, plus global writes made so far in the run.
  const runGlobals = options.globalsVars ? { ...options.globalsVars } : undefined;

  const beginIteration = (iter: number, row: IterationRow): IterationHost<LoadedRequest> => {
    const iterScope = scope.beginIteration(row);

    const step = async (item: LoadedRequest): Promise<StepOutcome> => {
      if (item.blocked) {
        // Never executed (no scripts, no network): e.g. a Postman auth type
        // the CLI cannot sign. Reported as a failed "not sent" result.
        const result: RequestRunResult = {
          request: item,
          status: 0,
          passed: false,
          durationMs: 0,
          bodyBytes: 0,
          errorMessage: item.blocked,
          notSent: true,
          ...(isDataDriven ? { iteration: iter } : {}),
        };
        results.push(result);
        await reporter.onRequestComplete?.(result);
        return { failed: true, sent: false };
      }

      const preScript = item.request.preRequestScript;
      const testScript = item.request.testScript;
      // Precedence matches the app's runner except where `CLI_SCOPE_POLICY`
      // says otherwise: env + collection < folder vars < `--env-var` < earlier
      // iterations' script writes < iteration row < script writes this iteration.
      let perRequestVars = iterScope.requestVars(item.folderVariables);
      let preResult: RunScriptResult | undefined;
      let testResult: RunScriptResult | undefined;
      let preThrown: string | undefined;
      let testThrown: string | undefined;

      const runCtx = {
        collectionVars,
        environmentVars: runEnvironment,
        ...(runGlobals ? { globals: runGlobals } : {}),
        iterationData: row,
        iteration: iter,
        iterationCount: iterations.length,
      };

      // The item actually sent: a gRPC pre-request script may edit metadata.
      let sendItem = item;
      if (preScript) {
        try {
          const preVars = perRequestVars;
          const pre = await runPreRequestScript(preScript, item, perRequestVars, runCtx);
          preResult = pre;
          applyVarMutations(runEnvironment, pre.environmentMutations);
          sendItem = applyPreRequestMetadata(item, pre, preVars);
          perRequestVars = pre.variables;
          iterScope.absorb([
            {
              before: preVars,
              after: pre.scriptVariables,
              collectionMutations: pre.collectionMutations,
            },
          ]);
        } catch (err) {
          preResult = undefined;
          preThrown = err instanceof Error ? err.message : String(err);
        }
      }
      const preSlot = {
        label: 'pre-request',
        outcome: preResult,
        thrown: preThrown,
      };

      if (preResult?.execution?.skipRequested) {
        // `pm.execution.skipRequest()`: Postman sends nothing and runs no test
        // script; the request is a pass unless the pre-request script failed.
        const fold = foldScriptPhases([preSlot], { labelErrors: true });
        const result: RequestRunResult = {
          request: item,
          status: 0,
          passed: skipVerdict(fold).passed,
          durationMs: 0,
          bodyBytes: 0,
          skipped: true,
          ...consoleLogsField(preResult, undefined),
          ...(fold.errorText !== undefined ? { errorMessage: fold.errorText } : {}),
          ...(fold.assertions.length > 0 ? { assertions: fold.assertions } : {}),
          ...(isDataDriven ? { iteration: iter } : {}),
        };
        results.push(result);
        await reporter.onRequestComplete?.(result);
        // Unlike the sent path below, a bad jump from a skipped request is
        // silent: an unknown name advances linearly.
        return {
          failed: !result.passed,
          sent: false,
          next: preResult.execution.nextRequest,
          badJump: 'ignore',
        };
      }

      // A secret (collection- or folder-level) variable with no value by now (no
      // `--env`, row or earlier script supplied one) fails this item before
      // anything is sent: never an empty or literal `{{name}}` on the wire. The
      // executor preflight enforces the same rule; here it is reported "not sent".
      const refusal = unavailableVariableRefusal(sendItem, perRequestVars);
      if (refusal !== undefined) {
        const result: RequestRunResult = {
          request: item,
          status: 0,
          passed: false,
          durationMs: 0,
          bodyBytes: 0,
          errorMessage: refusal,
          notSent: true,
          ...(isDataDriven ? { iteration: iter } : {}),
        };
        results.push(result);
        await reporter.onRequestComplete?.(result);
        return { failed: true, sent: false };
      }

      // A refusal thrown while resolving a value written at run time fails this
      // item; the rest of the run and its report carry on.
      // Resolves `{{vars}}` in an MCP method name to decide whether it may be resent.
      const resolveForRetry = (text: string) => substituteVariables(text, [perRequestVars]);
      const outcome = await withRetry(
        () =>
          executeRequest(sendItem, {
            vars: perRequestVars,
            timeoutMs: options.timeoutMs,
            allowLocalhost: options.allowLocalhost,
            ...(options.allowPrivateIps ? { allowPrivateIps: true } : {}),
            ...(options.sseDurationMs !== undefined
              ? { sseDurationMs: options.sseDurationMs }
              : {}),
            ...(options.sseMaxEvents !== undefined ? { sseMaxEvents: options.sseMaxEvents } : {}),
            ...(options.wsDurationMs !== undefined ? { wsDurationMs: options.wsDurationMs } : {}),
            ...(options.wsMaxMessages !== undefined
              ? { wsMaxMessages: options.wsMaxMessages }
              : {}),
            ...(dispatcher ? { dispatcher } : {}),
            ...(options.tls ? { tls: options.tls } : {}),
            ...(options.proxy ? { proxy: options.proxy } : {}),
            ...(options.ignoreCollectionTlsOverrides ? { ignoreCollectionTlsOverrides: true } : {}),
            mcpSessions,
            oauth2TokenCache,
            ...(options.externalSecretResolver
              ? { externalSecretResolver: options.externalSecretResolver }
              : {}),
            ...(options.signal ? { signal: options.signal } : {}),
          }),
        retry,
        options.signal,
        { idempotent: isIdempotentRequest(sendItem, resolveForRetry) }
      ).catch(
        (err: unknown): ExecuteOutcome => ({
          status: 0,
          passed: false,
          durationMs: 0,
          bodyBytes: 0,
          errorMessage: err instanceof Error ? err.message : String(err),
          transportError: true,
        })
      );

      if (testScript) {
        try {
          const test = await runTestScript(testScript, sendItem, outcome, perRequestVars, runCtx);
          testResult = test;
          applyVarMutations(runEnvironment, test.environmentMutations);
          iterScope.absorb([
            {
              before: perRequestVars,
              after: test.scriptVariables,
              collectionMutations: test.collectionMutations,
            },
          ]);
        } catch (err) {
          testResult = undefined;
          testThrown = err instanceof Error ? err.message : String(err);
        }
      }

      const fold = foldScriptPhases(
        [preSlot, { label: 'test', outcome: testResult, thrown: testThrown }],
        { labelErrors: true }
      );
      // Assertions override the protocol's verdict; a transport-level failure
      // can never be a pass, even if the test script has a response-independent
      // assertion that passed. A protocol-level failure (MCP JSON-RPC error /
      // tool isError) is the reason an unasserted item failed.
      // A genuine non-OK server answer (SSE 404, gRPC NOT_FOUND) is not a
      // transport error: assertions on it decide, as in the app's runner. Only
      // "no answer" outcomes (transport failure, refusal, nothing received)
      // force a fail; other messages explain an unasserted failure.
      const transportError = isNoAnswer(outcome) ? outcome.errorMessage : undefined;
      const verdict = settleVerdict({
        protocolPassed: outcome.passed,
        transportError,
        protocolError:
          outcome.protocolError ??
          (transportError === undefined ? outcome.errorMessage : undefined),
        fold,
        errorStyle: 'append',
      });
      let allAssertions = fold.assertions;
      // Validation only ever adds a failure: a pass never rescues a failed verdict.
      const contractCheck = contract
        ? await checkOutcomeContract(contract, item, outcome).catch(
            (err: unknown): RequestRunResult['contract'] => ({
              status: 'skipped',
              violations: [],
              reason: `Contract check failed: ${err instanceof Error ? err.message : String(err)}`,
            })
          )
        : undefined;
      const contractFailed = contractCheck?.status === 'fail';
      if (contractCheck && contractFailed) {
        allAssertions = [
          ...allAssertions,
          {
            name: `Contract: ${contractCheck.operationId ?? 'response'}`,
            passed: false,
            error: formatViolations(contractCheck.violations),
          },
        ];
      }

      const result: RequestRunResult = {
        request: item,
        status: outcome.status,
        passed: verdict.passed && !contractFailed,
        durationMs: outcome.durationMs,
        bodyBytes: outcome.bodyBytes,
        ...(outcome.responseHeaders ? { responseHeaders: outcome.responseHeaders } : {}),
        ...(outcome.setCookies ? { setCookies: outcome.setCookies } : {}),
        ...(verdict.error !== undefined ? { errorMessage: verdict.error } : {}),
        ...(outcome.grpcStatus ? { grpcStatus: outcome.grpcStatus } : {}),
        ...(outcome.streamEvents ? { streamEvents: outcome.streamEvents } : {}),
        ...(allAssertions.length > 0 ? { assertions: allAssertions } : {}),
        ...(contractCheck ? { contract: contractCheck } : {}),
        ...consoleLogsField(preResult, testResult),
        ...(isDataDriven ? { iteration: iter } : {}),
      };

      results.push(result);
      await reporter.onRequestComplete?.(result);

      return {
        failed: !result.passed,
        sent: true,
        next: pickNextRequest(testResult?.execution, preResult?.execution),
      };
    };

    return {
      onStart: async (item) => {
        await reporter.onRequestStart?.(item);
      },
      step,
      onFlowError: (item, errorMessage) => {
        const result: RequestRunResult = {
          request: item,
          status: 0,
          passed: false,
          durationMs: 0,
          bodyBytes: 0,
          errorMessage,
          ...(isDataDriven ? { iteration: iter } : {}),
        };
        results.push(result);
        // Same as every other row: the live reporters must see it, or their
        // list disagrees with the summary.
        // The sequencer's hook is synchronous; reporters' callbacks are in practice.
        void Promise.resolve(reporter.onRequestComplete?.(result)).catch(() => {});
      },
      onEnd: () => iterScope.end(),
    };
  };

  await sequenceCollectionRun(
    {
      items: filtered,
      nameOf: (item) => item.request.name,
      rows: iterations,
      stopOnFailure: options.bail,
      delayMs: options.delayRequestMs,
      delayPlacement: 'before-step-once-sent',
      signal: options.signal,
    },
    beginIteration
  );
  const interrupted = options.signal?.aborted === true;

  const skippedItems = skippedRunItems(loaded.skipped ?? [], options.filter);
  const notSent = results.filter((r) => r.notSent).length;
  const skipped = results.filter((r) => r.skipped).length;
  const summary: RunResult['summary'] = {
    total: results.length,
    passed: results.filter((r) => r.passed).length,
    failed: results.filter((r) => !r.passed && !r.errorMessage).length,
    errored: results.filter((r) => r.errorMessage !== undefined).length,
    ...(notSent > 0 ? { notSent } : {}),
    ...(skipped > 0 ? { skipped } : {}),
    ...(skippedItems.length > 0 ? { skippedItems: skippedItems.length } : {}),
  };

  const final: RunResult = {
    meta: {
      ...meta,
      ...(isDataDriven ? { iteration: iterations.length } : {}),
    },
    durationMs: Date.now() - meta.startedAt,
    requests: results,
    summary,
    ...(skippedItems.length > 0 ? { skippedItems } : {}),
    ...(interrupted ? { interrupted: true } : {}),
    ...(loaded.importReport ? { importReport: loaded.importReport } : {}),
  };
  await reporter.onEnd(final);
  return final;
}

/**
 * The loader's unrunnable items as report entries, narrowed by the same
 * `--folder` / `--include` / `--exclude` rules as requests (a filtered-out
 * item was not asked for, so it is not reported as skipped).
 */
function skippedRunItems(
  skipped: SkippedItem[],
  filter: FilterOptions | undefined
): SkippedRunItem[] {
  const kept = filter
    ? applyFilters(
        skipped.map((s) => ({
          relativePath: s.path,
          folderPath: s.folderPath,
          request: { name: s.name },
        })),
        filter
      )
    : null;
  const keptPaths = kept ? new Set(kept.map((k) => k.relativePath)) : null;
  return skipped
    .filter((s) => keptPaths === null || keptPaths.has(s.path))
    .map((s) => ({
      name: s.name,
      path: s.path,
      type: s.type,
      status: 'skipped',
      reason: s.reason,
    }));
}

/**
 * True when no genuine upstream answer came back: a transport failure, a CLI
 * refusal, or nothing received at all (status 0 / no response metadata).
 */
function isNoAnswer(outcome: ExecuteOutcome): boolean {
  if (outcome.transportError || outcome.refused) return true;
  if (outcome.status === 0) return true;
  return outcome.responseHeaders === undefined && outcome.grpcStatus === undefined;
}
