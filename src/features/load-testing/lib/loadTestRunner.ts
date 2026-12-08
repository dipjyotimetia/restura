/**
 * In-app load test runner. Fires a chosen HTTP request `iterations` times with
 * a bounded `concurrency`, reusing the normal `executeRequest` path so auth,
 * variable resolution, and the proxy round-trip all match a real send. Collects
 * per-request latency + outcome for `computeLoadStats`.
 *
 * Note: on web the browser caps concurrent connections per origin (~6), so
 * effective concurrency is lower there than on desktop.
 */
import { v4 as uuidv4 } from 'uuid';
import { withEffectiveAuth } from '@/features/auth/lib/authInheritance';
import { persistRefreshedSendAuth } from '@/features/auth/lib/persistInheritedAuth';
import { resolveInheritedAuthForSend } from '@/features/auth/lib/resolveInheritedAuthFor';
import { shouldRefreshOAuth2 } from '@/features/auth/lib/tokenRefresh';
import { executeRequest } from '@/features/http/lib/requestExecutor';
import { buildActiveRequestVariableResolution } from '@/lib/shared/activeRequestScopes';
import { computeLoadStats } from '@/lib/shared/loadStats';
import { buildValueMap } from '@/lib/shared/variableScopes';
import { useCollectionStore } from '@/store/useCollectionStore';
import { createProtocolConsoleEntry, useConsoleStore } from '@/store/useConsoleStore';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import { useRequestStore } from '@/store/useRequestStore';
import { useSettingsStore } from '@/store/useSettingsStore';
import type { AuthConfig, HttpRequest } from '@/types';

export interface LoadTestOptions {
  iterations: number;
  concurrency: number;
}

/** Upper bounds the dialog states; the runner enforces them too. */
export const MAX_LOAD_ITERATIONS = 100_000;
export const MAX_LOAD_CONCURRENCY = 500;

const clampInt = (value: number, max: number) =>
  Math.min(max, Math.max(1, Number.isFinite(value) ? Math.floor(value) : 1));

/** Clamp a run's options to `1..MAX_*` (whole numbers; NaN → 1). */
export function clampLoadTestOptions(options: LoadTestOptions): LoadTestOptions {
  return {
    iterations: clampInt(options.iterations, MAX_LOAD_ITERATIONS),
    concurrency: clampInt(options.concurrency, MAX_LOAD_CONCURRENCY),
  };
}

export interface LoadSample {
  timeMs: number;
  status: number;
  ok: boolean;
}

export interface LoadProgress {
  samples: LoadSample[];
  completed: number;
  total: number;
  elapsedMs: number;
  done: boolean;
}

/**
 * Snapshot everything a send needs, resolved exactly as the interactive Send
 * (`useHttpRequestPage.sendRequest`) does: every variable scope of the active
 * request (globals, the parent/sub environment chain, collection and folder
 * variables, SecretRef handles and the names that must stay secret), the
 * owning collection's `pm.collectionVariables`, and folder/collection auth
 * inheritance. Taken once per run so a tab switch mid-run cannot change what
 * later iterations send.
 *
 * Throws for a Postman-guard-blocked request (#1232); see runLoadTest.
 */
function buildExecutorOptions(request: HttpRequest, signal: AbortSignal) {
  // `executeRequest` does NOT resolve inheritance itself; without this, a load
  // test of a request that inherits ancestor auth would fire unauthenticated.
  const inherited = resolveInheritedAuthForSend(request);
  const effectiveRequest = withEffectiveAuth(request, inherited?.auth);
  const { values, environmentValues, secretVariables, sendSecretNames } =
    buildActiveRequestVariableResolution();
  const activeTab = useRequestStore.getState().getActiveTab();
  const savedRequestId = activeTab?.savedRequestId;
  const collection = savedRequestId
    ? useCollectionStore.getState().getCollectionByItemId(savedRequestId)
    : undefined;
  const collectionVars = buildValueMap({ collection: collection?.variables });
  const envStore = useEnvironmentStore.getState();
  // The store pass answers for this request's collection for the whole run,
  // not whichever tab is active when a later iteration resolves.
  const storeScope = { collectionId: collection?.id ?? null };
  const globalSettings = useSettingsStore.getState().settings;
  // Fresh maps per iteration: the executor mutates `envVars` (and the
  // collection map) with pre-request script writes.
  const build = (sendRequest: HttpRequest) => ({
    request: sendRequest,
    envVars: { ...values },
    // `pm.environment` reads the environment scope only (Postman).
    ...(environmentValues ? { environmentVars: { ...environmentValues } } : {}),
    secretVariables,
    secretNames: sendSecretNames,
    globalSettings,
    resolveVariables: (text: string) => envStore.resolveVariables(text, storeScope),
    collectionVars: { ...collectionVars },
    // Stop must cancel requests already on the wire, not just stop launching.
    signal,
  });
  /** Save a refreshed token where an interactive send would (useHttpRequestPage). */
  const persistRefreshedAuth = (refreshed: AuthConfig) =>
    persistRefreshedSendAuth(request, inherited !== undefined, refreshed, (auth) => {
      if (activeTab?.id) useRequestStore.getState().updateRequestForTab(activeTab.id, { auth });
    });
  return { effectiveRequest, build, persistRefreshedAuth };
}

/**
 * One OAuth2 refresh per run, however many workers hit the expiry window: the
 * first iteration that would refresh goes alone while the others wait, and its
 * refreshed auth is what every later iteration sends. Otherwise each concurrent
 * request fires its own refresh grant, and with rotating refresh tokens all but
 * one fail and the stored refresh token is burned. A refresh that fails is not
 * retried this run: later iterations send the existing token (its expiry is
 * dropped for the run only, so the executor does not refresh again).
 */
class SingleFlightAuth {
  private refreshing: Promise<void> | null = null;
  private request: HttpRequest;
  private readonly persist: (refreshed: AuthConfig) => void;

  constructor(request: HttpRequest, persist: (refreshed: AuthConfig) => void) {
    this.request = request;
    this.persist = persist;
  }

  /** Wait out an in-flight refresh; then claim the next one if this send would refresh. */
  async acquire(): Promise<{ request: HttpRequest; settle?: (refreshed?: AuthConfig) => void }> {
    while (this.refreshing) await this.refreshing;
    const request = this.request;
    if (!shouldRefreshOAuth2(request.auth)) return { request };
    let release!: () => void;
    this.refreshing = new Promise<void>((resolve) => {
      release = resolve;
    });
    const settle = (refreshed?: AuthConfig) => {
      if (refreshed) {
        this.request = { ...this.request, auth: refreshed };
        this.persist(refreshed);
      } else if (this.request.auth.oauth2) {
        const { expiresAt: _expiring, ...oauth2 } = this.request.auth.oauth2;
        this.request = { ...this.request, auth: { ...this.request.auth, oauth2 } };
      }
      this.refreshing = null;
      release();
    };
    return { request, settle };
  }
}

export async function runLoadTest(
  request: HttpRequest,
  options: LoadTestOptions,
  onProgress: (progress: LoadProgress) => void,
  signal: AbortSignal
): Promise<LoadProgress> {
  // Fail fast: a Postman-guard-blocked request (#1232) throws here, before any
  // iteration, instead of being swallowed per-iteration as status-0 samples.
  const { effectiveRequest, build, persistRefreshedAuth } = buildExecutorOptions(request, signal);
  const auth = new SingleFlightAuth(effectiveRequest, persistRefreshedAuth);
  const samples: LoadSample[] = [];
  const { iterations: total, concurrency } = clampLoadTestOptions(options);
  const start = performance.now();
  let launched = 0;

  const emit = (done: boolean) =>
    onProgress({
      samples,
      completed: samples.length,
      total,
      elapsedMs: performance.now() - start,
      done,
    });

  const worker = async () => {
    // Single-threaded JS: the read + increment happen before any await, so two
    // workers never claim the same slot.
    while (launched < total && !signal.aborted) {
      launched++;
      const { request: sendRequest, settle } = await auth.acquire();
      let refreshed: AuthConfig | undefined;
      try {
        const result = await executeRequest(build(sendRequest));
        refreshed = result.refreshedAuth;
        const { response } = result;
        samples.push({
          timeMs: response.time,
          status: response.status,
          ok: response.status >= 200 && response.status < 400,
        });
      } catch {
        // A request cancelled by Stop is not a failure sample.
        if (signal.aborted) break;
        samples.push({ timeMs: 0, status: 0, ok: false });
      } finally {
        settle?.(refreshed);
      }
      emit(false);
    }
  };

  await Promise.all(Array.from({ length: concurrency }, worker));
  const final: LoadProgress = {
    samples,
    completed: samples.length,
    total,
    elapsedMs: performance.now() - start,
    done: true,
  };
  onProgress(final);
  pushSummaryToConsole(request, options, final);
  return final;
}

/**
 * Mirror ONE summary entry per load-test run into the unified console.
 * Per-request capture is deliberately not done — at load-test rates it would
 * instantly evict the whole console window (MAX_ENTRIES) with near-identical
 * rows; the aggregate is what's useful after the fact.
 */
function pushSummaryToConsole(
  request: HttpRequest,
  options: LoadTestOptions,
  final: LoadProgress
): void {
  const ok = final.samples.filter((s) => s.ok).length;
  const failed = final.samples.length - ok;
  // Same samples and percentile math as the dialog's stats.
  const stats = computeLoadStats(
    final.samples.filter((s) => s.ok).map((s) => s.timeMs),
    final.elapsedMs,
    failed
  );
  const summary = {
    url: request.url,
    method: request.method,
    iterations: options.iterations,
    concurrency: options.concurrency,
    completed: final.completed,
    ok,
    failed,
    elapsedMs: Math.round(final.elapsedMs),
    latencyMs:
      stats.count > 0 ? { min: stats.min, p50: stats.p50, p95: stats.p95, max: stats.max } : null,
  };
  const body = JSON.stringify(summary, null, 2);
  useConsoleStore.getState().addEntry(
    createProtocolConsoleEntry({
      protocol: 'http',
      method: `LOAD ${request.method}`,
      url: request.url,
      body,
      response: {
        id: uuidv4(),
        requestId: request.id,
        status: failed === 0 ? 200 : 0,
        statusText: `${ok}/${final.samples.length} ok`,
        headers: {},
        body,
        size: new TextEncoder().encode(body).length,
        time: Math.round(final.elapsedMs),
        timestamp: Date.now(),
      },
      extra: { runLabel: `Load test: ${request.name || request.url}` },
    })
  );
}
