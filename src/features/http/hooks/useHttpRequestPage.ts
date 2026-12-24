import { useCallback } from 'react';
import { toast } from 'sonner';
import { v4 as uuidv4 } from 'uuid';
import { useRequestAnnouncements } from '@/components/shared/AriaLiveAnnouncer';
import { markCancelledSend, useCancelledSendStore } from '@/components/shared/lib/cancelledSends';
import { resolveEffectiveAuth } from '@/features/auth/lib/authInheritance';
import { persistRefreshedSendAuth } from '@/features/auth/lib/persistInheritedAuth';
import { resolveInheritedAuthFor } from '@/features/auth/lib/resolveInheritedAuthFor';
import { parseCurlCommand } from '@/features/collections/lib/importers/curl';
import type { ImportWarning } from '@/features/collections/lib/importers/types';
import { checkResponseContract } from '@/features/contracts/lib/contractCheck';
import {
  saveScriptEnvironmentWrites,
  scriptEnvironmentTargetId,
} from '@/features/environments/lib/scriptEnvironmentMutations';
import { failureTitle } from '@/features/http/lib/classifyRequestError';
import { curlImportToast } from '@/features/http/lib/curlImportToast';
import { delayedLoadingToast } from '@/features/http/lib/delayedLoadingToast';
import { httpConsoleEntry } from '@/features/http/lib/httpConsoleEntry';
import { httpUrlPatch, pathVariablesPatch } from '@/features/http/lib/pathVariableRows';
import { proxyOverrideSeed } from '@/features/http/lib/proxyHelper';
import {
  clearRegressionCapture,
  markRegressionCapture,
} from '@/features/http/lib/regressionCapture';
import { removeRowWithUndo } from '@/features/http/lib/removeRowWithUndo';
import {
  executeRequest,
  executeStreamingRequest,
  isStreamingAccept,
  type RequestExecutionResult,
  resolveEffectiveSettings,
  scriptOutcomeOf,
} from '@/features/http/lib/requestExecutor';
import { withoutDownloadPath } from '@/features/http/lib/savedDownload';
import { applySettingsPatch, type RequestSettingsPatch } from '@/features/http/lib/settingsPatch';
import type { HttpStreamEvent } from '@/features/http/lib/streamingResponseReader';
import { useActiveStreamStore } from '@/features/http/store/useActiveStreamStore';
import { useKeyValueCollection } from '@/hooks/useKeyValueCollection';
import {
  buildActiveRequestVariableResolution,
  collectionScopedResolver,
} from '@/lib/shared/activeRequestScopes';
import { isElectron } from '@/lib/shared/platform';
import { replayableAsyncIterable } from '@/lib/shared/replayableAsyncIterable';
import { type RequestScope, resolveRequestScopeText } from '@/lib/shared/resolveRequestScope';
import { urlEncodedRaw } from '@/lib/shared/urlEncodedBody';
import { buildValueMap } from '@/lib/shared/variableScopes';
import { tabScopeItemId } from '@/store/lib/tabs';
import { readActiveHttpRequest, useActiveRequest } from '@/store/selectors';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useConsoleStore } from '@/store/useConsoleStore';
import { useHistoryStore } from '@/store/useHistoryStore';
import { useRequestStore } from '@/store/useRequestStore';
import { useRuntimeVariablesStore } from '@/store/useRuntimeVariablesStore';
import { useSettingsStore } from '@/store/useSettingsStore';
import { useUiStore } from '@/store/useUiStore';
import type {
  Response as ApiResponse,
  AppSettings,
  AuthConfig,
  FormDataItem,
  HttpMethod,
  HttpRequest,
  KeyValue,
  RequestBody,
  RequestSettings,
  ResponseVariable,
} from '@/types';
import { ensureTabCloseWatcher, inFlightSends } from './inFlightSends';

/**
 * The required request-settings fields, taken from the global defaults. Used
 * when a request with no override of its own gains one (e.g. from a pasted
 * cURL flag), without freezing global-only fields like the proxy into it.
 */
function coreSettings(globalSettings: AppSettings): RequestSettings {
  const { timeout, followRedirects, maxRedirects, verifySsl } = resolveEffectiveSettings(
    undefined,
    globalSettings
  );
  return { timeout, followRedirects, maxRedirects, verifySsl };
}

/**
 * True when the request, as it will be sent, asks for an SSE / NDJSON / JSON
 * Lines stream: its enabled Accept row resolved in the send scope (so
 * `Accept: {{accept}}` counts). A value that can't be resolved here is left to
 * the executor, which refuses it with the real reason.
 */
function wantsStream(request: HttpRequest, scope: RequestScope): boolean {
  const headers: Record<string, string> = {};
  for (const h of request.headers) {
    if (!h.enabled || h.key.trim().toLowerCase() !== 'accept') continue;
    try {
      headers.Accept = resolveRequestScopeText(h.value, scope);
    } catch {
      return false;
    }
  }
  return isStreamingAccept(headers);
}

// The visible tab's failure shows in its response panel, so screen readers get
// its classified title ("Connection refused"); another tab's failure toasts.
function reportFailure(originTabId: string, message: string, announce: (error: string) => void) {
  if (useRequestStore.getState().activeTabId !== originTabId) {
    toast.error(`Request failed: ${message}`, { id: 'request', duration: 5000 });
    return;
  }
  toast.dismiss('request');
  announce(failureTitle(message, isElectron()));
}

/**
 * `raw` set aside when a body type switch crosses the binary boundary, keyed
 * by request id and side (text / binary), so switching back restores it.
 * In-memory only: the request itself never carries both.
 */
const crossBinaryStash = new Map<string, string>();
const stashKey = (requestId: string, binary: boolean) =>
  `${requestId}:${binary ? 'binary' : 'text'}`;
/** Binary sides hold base64 file contents: keep only the most recent few. */
export const MAX_BODY_STASH_ENTRIES = 16;
export function stashCrossBinaryBody(key: string, raw: string): void {
  crossBinaryStash.delete(key); // re-insert as most recent
  crossBinaryStash.set(key, raw);
  while (crossBinaryStash.size > MAX_BODY_STASH_ENTRIES) {
    const oldest = crossBinaryStash.keys().next().value;
    if (oldest === undefined) break;
    crossBinaryStash.delete(oldest);
  }
}
/** Test seam. */
export function bodyStashSize(): number {
  return crossBinaryStash.size;
}

const isStreamTerminal = (event: HttpStreamEvent) => event.type === 'end' || event.type === 'error';

type ScriptOutcome = Pick<
  RequestExecutionResult,
  'scriptResult' | 'collectionVarsMutations' | 'environmentMutations'
>;

/** Where a send's script and response-variable writes go, captured when it starts. */
interface ScriptTarget {
  collectionId: string | undefined;
  environmentId: string | undefined;
  /** The session's runtime variables for this collection and environment. */
  runtimeKey: string | undefined;
}

/**
 * A finished send's script output (Tests / Visualize tabs) and its
 * `pm.collectionVariables` / `pm.environment` writes — buffered or streamed.
 */
function applyScriptOutcome(tabId: string, outcome: ScriptOutcome, target: ScriptTarget): void {
  const { scriptResult } = outcome;
  if (scriptResult && (scriptResult.preRequest || scriptResult.test)) {
    useRequestStore.getState().setScriptResultForTab(tabId, scriptResult);
  }
  const { runtimeKey } = target;
  if (runtimeKey !== undefined) {
    useRuntimeVariablesStore.getState().absorb({ ...target, runtimeKey }, scriptResult?.test);
  }
  if (target.collectionId && outcome.collectionVarsMutations) {
    useCollectionStore
      .getState()
      .applyCollectionVarMutations(target.collectionId, outcome.collectionVarsMutations);
  }
  // `pm.environment.set/unset` persist to the active environment (Postman
  // semantics), so the next request sees them. Secret handles are left alone.
  if (outcome.environmentMutations) {
    saveScriptEnvironmentWrites({
      environmentId: target.environmentId,
      collectionId: target.collectionId,
      mutations: outcome.environmentMutations,
    });
  }
}

/** The history entry and Console line for a completed send. */
function recordSend(
  request: HttpRequest,
  response: ApiResponse,
  evidence: RequestExecutionResult['evidence'],
  scriptResult: RequestExecutionResult['scriptResult'],
  resolvedUrl: string
): void {
  // `request.url` (kept as-is) preserves the `{{var}}` template so
  // reopening/replaying this entry still targets whichever environment is
  // active; `resolvedUrl` is recorded alongside for accurate history/
  // console display (see HistoryItem.resolvedUrl / ConsoleEntry.resolvedUrl).
  useHistoryStore.getState().addHistoryItem(request, response, resolvedUrl);
  const logs = [...(scriptResult?.preRequest?.logs ?? []), ...(scriptResult?.test?.logs ?? [])];
  const tests = scriptResult?.test?.tests;
  useConsoleStore
    .getState()
    .addEntry(httpConsoleEntry({ request, response, evidence, resolvedUrl, logs, tests }));
}

export function useHttpRequestPage() {
  const httpRequest = useActiveRequest('http');
  const updateRequest = useRequestStore((s) => s.updateRequest);
  const updateRequestForTab = useRequestStore((s) => s.updateRequestForTab);
  const setLoading = useRequestStore((s) => s.setLoading);
  const setCurrentResponseForTab = useRequestStore((s) => s.setCurrentResponseForTab);
  const isLoading = useRequestStore((s) => s.isLoading);
  const setScriptResultForTab = useRequestStore((s) => s.setScriptResultForTab);
  const setStreamingEventsForTab = useRequestStore((s) => s.setStreamingEventsForTab);
  const clearStreamingEventsForTab = useRequestStore((s) => s.clearStreamingEventsForTab);
  const addHistoryItem = useHistoryStore((s) => s.addHistoryItem);
  const globalSettings = useSettingsStore((s) => s.settings);
  const addEntry = useConsoleStore((s) => s.addEntry);

  const { handleAdd: addParam, handleUpdate: updateParam } = useKeyValueCollection(
    httpRequest?.params ?? [],
    (params) => updateRequest({ params })
  );
  const removeParam = useCallback((id: string) => removeRowWithUndo('params', id, 'parameter'), []);

  const { handleAdd: addHeader, handleUpdate: updateHeader } = useKeyValueCollection(
    httpRequest?.headers ?? [],
    (headers) => updateRequest({ headers })
  );
  const removeHeader = useCallback((id: string) => removeRowWithUndo('headers', id, 'header'), []);

  const getEffectiveSettings = useCallback(
    (): RequestSettings => resolveEffectiveSettings(httpRequest?.settings, globalSettings),
    [httpRequest?.settings, globalSettings]
  );

  // Responses and failures are announced; "sent" is not (the skeleton is a status region).
  const { announceRequestComplete, announceRequestFailed } = useRequestAnnouncements();

  // Cancels the active tab's send in flight, or else its running stream. The
  // executor honours the abort signal end to end.
  const cancelRequest = useCallback(() => {
    const tabId = useRequestStore.getState().activeTabId;
    if (!tabId) return;
    const controller = inFlightSends.get(tabId);
    if (controller) {
      controller.abort();
      return;
    }
    useActiveStreamStore.getState().stop(tabId);
  }, []);

  // The interactive Send delegates to the shared `executeRequest` — the same
  // pipeline the collection runner / workflows / load-testing use. This is
  // deliberate convergence: the page used to build its own spec (and on web,
  // send direct browser axios), which silently dropped sign-at-wire auth,
  // form-data/binary bodies, the cookie jar, OAuth2 refresh, redirect policy,
  // and renderer URL validation. Everything protocol-shaped now lives in the
  // executor; this hook owns only page concerns (toasts, response panel,
  // history, console, persisting refreshed auth / collection var mutations).
  const send = useCallback(
    async (options: { download?: boolean } = {}) => {
      // The store's request now, not this render's: an edit committed by the same key press counts.
      const request = readActiveHttpRequest() ?? httpRequest;
      if (!request?.url) return;
      const originTabId = useRequestStore.getState().activeTabId;
      if (!originTabId) return;
      // `inFlightSends` is the synchronous per-tab in-flight latch: `isLoading`
      // is the render closure's value, so two sends fired before a re-render
      // would both pass it and the second would orphan the first's controller.
      if (inFlightSends.has(originTabId)) return;
      clearRegressionCapture(originTabId);
      // A new send replaces this tab's response, so end a stream still running.
      useActiveStreamStore.getState().stop(originTabId);
      useCancelledSendStore.getState().clear(originTabId); // and its "Cancelled after" notice

      ensureTabCloseWatcher();
      const controller = new AbortController();
      inFlightSends.set(originTabId, controller);
      setLoading(true, originTabId);
      useUiStore.getState().setInFlight({
        tabId: originTabId,
        startedAt: Date.now(),
        cancel: () => controller.abort(),
      });
      // Give this tab's loading state back (once). A streamed send does this as
      // soon as its stream starts, so a long-lived stream never blocks a new
      // send; it is then stopped from its panel instead.
      let released = false;
      const cancelLoadingToast = delayedLoadingToast();
      const release = () => {
        cancelLoadingToast();
        if (released) return;
        released = true;
        // Only the send that still owns the tab's loading state may clear it.
        if (inFlightSends.get(originTabId) !== controller) return;
        inFlightSends.delete(originTabId);
        setLoading(false, originTabId);
        useUiStore.getState().clearInFlight(originTabId);
      };
      // Drop the previous run's script output so the Tests/Visualize tabs never
      // show stale results next to a send that ran no scripts or failed.
      setScriptResultForTab(originTabId, null);
      const startTime = Date.now();
      // Hoisted out of the try block, seeded with the raw URL, so the catch
      // handler can log a resolved URL even if resolution itself throws before
      // reassigning it below.
      let resolvedUrl: string = request.url;
      // Hoisted for the catch handler: a send that fails before the wire still applies
      // its pre-request script's variable writes.
      let scriptTarget: ScriptTarget = {
        collectionId: undefined,
        environmentId: undefined,
        runtimeKey: undefined,
      };

      try {
        // Active environment + workspace globals + collection vars (precedence
        // globals < env < collection). The executor layers pre-request-script
        // mutations on top and mutates this map in place.
        const {
          values: envVars,
          environmentValues: environmentVars,
          secretVariables,
          sendSecretNames,
          collectionId,
          runtimeKey,
        } = buildActiveRequestVariableResolution(originTabId);

        // Resolve the owning collection (if this request is saved in one) so
        // scripts get a real `pm.collectionVariables` namespace + `pm.info`,
        // and mutations can be persisted back after the run.
        const originTab = useRequestStore.getState().tabs.find((tab) => tab.id === originTabId);
        const scopeItemId = tabScopeItemId(originTab);
        const collection = scopeItemId
          ? useCollectionStore.getState().getCollectionByItemId(scopeItemId)
          : undefined;
        // Captured at send time: a mid-request environment switch must not
        // redirect this request's script writes to the newly active one.
        const scriptEnvironmentId = scriptEnvironmentTargetId(collection?.id);
        const collectionVars = buildValueMap({ collection: collection?.variables });

        // Folder/collection auth inheritance: a request with no auth of its own
        // picks up the nearest configured ancestor auth — same rule the
        // collection runner applies. Resolved at send time, never persisted.
        const inherited = resolveInheritedAuthFor(request);
        const effectiveAuth = resolveEffectiveAuth(request.auth, inherited?.auth);
        const requestForExec =
          effectiveAuth === request.auth ? request : { ...request, auth: effectiveAuth };

        scriptTarget = {
          collectionId: collection?.id,
          environmentId: scriptEnvironmentId,
          runtimeKey,
        };
        // The store pass is pinned to the SENDING tab's collection, captured now.
        // The executor resolves after awaiting the pre-request script; unscoped,
        // it would read whichever tab is active by then and let another
        // collection's environment (secrets included) answer this request.
        const resolveForSend = collectionScopedResolver(collectionId);

        // Web: an SSE / NDJSON / JSON Lines Accept streams into the response
        // panel (the proxy answers it with a raw pass-through). Desktop's HTTP
        // IPC has no streaming channel, so it stays on the buffered path. The
        // stream path runs the same scripts as a buffered send: the pre-request
        // script before anything is sent, the test script (and the history
        // entry) once the stream ends, against the captured stream text. Once
        // the stream starts the send stops blocking other sends; the panel's
        // Stop button (or a new send / closing the tab) ends it with no tests run.
        const scope: RequestScope = {
          values: envVars,
          secretVariables,
          secretNames: sendSecretNames,
          resolveVariables: resolveForSend,
        };
        if (!isElectron() && wantsStream(requestForExec, scope)) {
          const streaming = await executeStreamingRequest({
            request: requestForExec,
            envVars,
            environmentVars,
            secretVariables,
            secretNames: sendSecretNames,
            globalSettings,
            resolveVariables: resolveForSend,
            collectionVars,
            ...(collection ? { scriptCollectionId: collection.id } : {}),
            signal: controller.signal,
          });
          resolvedUrl = streaming.sentUrl;
          for (const warning of streaming.warnings ?? []) {
            toast.warning(warning, { id: 'oauth2-refresh', duration: 6000 });
          }
          if (streaming.skipped) {
            // `pm.execution.skipRequest()`: nothing was sent, so no stream and
            // no history entry; the pre-request output and writes still count.
            clearStreamingEventsForTab(originTabId);
            applyScriptOutcome(originTabId, await streaming.finish(undefined), scriptTarget);
            toast.info('Request skipped by the pre-request script', {
              id: 'request',
              duration: 3000,
            });
            return;
          }
          // Replaces any buffered response so the panel shows the stream. The
          // response stream is single-use; buffer it so a viewer that remounts
          // (StrictMode, switching tabs and back) replays it from the start —
          // and so this send can read it to the end alongside the viewer.
          const replay = replayableAsyncIterable(streaming.events, {
            isTerminal: isStreamTerminal,
          });
          setStreamingEventsForTab(originTabId, replay);
          if (streaming.scriptResult?.preRequest) {
            setScriptResultForTab(originTabId, streaming.scriptResult);
          }
          toast.dismiss('request');
          announceRequestComplete(streaming.responseMeta.status, Date.now() - startTime);

          const stopStream = () => controller.abort();
          useActiveStreamStore.getState().start(originTabId, stopStream);
          release();
          // The tab stays registered until the test script has run and its
          // outcome is applied, so Stop / a new send / closing the tab also
          // reach the test phase and a stale run never writes over a newer one.
          try {
            let terminal: HttpStreamEvent | undefined;
            for await (const event of replay) {
              if (isStreamTerminal(event)) terminal = event;
            }
            // Stopped mid-stream: like a buffered cancel, no tests or history.
            controller.signal.throwIfAborted();
            const done = await streaming.finish(terminal);
            controller.signal.throwIfAborted();
            persistRefreshedSendAuth(request, !!inherited, streaming.refreshedAuth, (auth) =>
              updateRequestForTab(originTabId, { auth })
            );
            applyScriptOutcome(originTabId, done, scriptTarget);
            recordSend(request, done.response, streaming.evidence, done.scriptResult, resolvedUrl);
          } finally {
            useActiveStreamStore.getState().end(originTabId, stopStream);
          }
          return;
        }
        // A buffered send replaces a previous run's stream.
        clearStreamingEventsForTab(originTabId);

        const result = await executeRequest({
          request: requestForExec,
          envVars,
          environmentVars,
          secretVariables,
          secretNames: sendSecretNames,
          globalSettings,
          resolveVariables: resolveForSend,
          collectionVars,
          ...(collection ? { scriptCollectionId: collection.id } : {}),
          signal: controller.signal,
          honorSkipRequest: true,
          ...(options.download
            ? {
                download: (progress) => {
                  if (progress.phase === 'choosing') {
                    cancelLoadingToast();
                    toast.dismiss('request');
                  }
                  useUiStore.getState().setDownloadProgress(originTabId, progress);
                },
              }
            : {}),
        });

        // History, console and HAR record what the executor sent.
        resolvedUrl = result.sentUrl;
        for (const warning of result.warnings ?? []) {
          toast.warning(warning, { id: 'oauth2-refresh', duration: 6000 });
        }

        const { scriptResult } = result;
        applyScriptOutcome(originTabId, result, scriptTarget);

        if (scriptResult?.preRequest?.execution?.skipRequested) {
          // `pm.execution.skipRequest()`: nothing was sent, so no response and
          // no history entry (as a streamed send); the pre-request output and
          // writes still count.
          toast.info('Request skipped by the pre-request script', {
            id: 'request',
            duration: 3000,
          });
          return;
        }

        // Persist a refreshed OAuth2 token (own auth → request; inherited → its owner).
        persistRefreshedSendAuth(request, !!inherited, result.refreshedAuth, (auth) =>
          updateRequestForTab(originTabId, { auth })
        );

        const { regressionToken, response: responseData } = result;
        if (!controller.signal.aborted && inFlightSends.get(originTabId) === controller) {
          markRegressionCapture(originTabId, originTab?.savedRequestId, collection, {
            ...responseData,
            ...(regressionToken ? { regressionToken } : {}),
          });
        }
        setCurrentResponseForTab(originTabId, responseData);
        recordSend(
          request,
          withoutDownloadPath(responseData),
          result.evidence,
          scriptResult,
          resolvedUrl
        );
        // Contract: validate against the spec attached to the owning collection or
        // folder (nothing when none is attached) and add the result to the shown
        // response once ready, so a slow spec fetch never delays the response. A
        // newer send that already replaced this response is left alone.
        void checkResponseContract({
          collection,
          itemId: scopeItemId,
          request: request,
          sentUrl: result.sentUrl,
          response: responseData,
        }).then((contract) => {
          if (!contract) return;
          const tab = useRequestStore.getState().tabs.find((t) => t.id === originTabId);
          if (tab?.response?.id !== responseData.id) return;
          setCurrentResponseForTab(originTabId, { ...tab.response, contract });
        });
        // Transport-level failures surface as a status-0 response from the
        // executor rather than a throw. For real responses the panel already
        // shows the outcome, so just clear the in-flight toast rather than
        // stacking a redundant success one.
        if (responseData.status === 0) {
          reportFailure(originTabId, responseData.body, announceRequestFailed);
        } else {
          toast.dismiss('request');
          announceRequestComplete(responseData.status, responseData.time);
        }
      } catch (error: unknown) {
        // User cancelled: not a failure, so no error response or history entry.
        if (controller.signal.aborted) {
          // A stream replaced by a newer send: that send owns the toast now.
          const owner = inFlightSends.get(originTabId);
          const tabClosed = !useRequestStore.getState().tabs.some((tab) => tab.id === originTabId);
          if (!tabClosed && (owner === undefined || owner === controller)) {
            toast.info('Request cancelled', { id: 'request', duration: 2000 });
            // A buffered send keeps the previous response on screen: say so (a
            // stream already released the tab, and its panel shows "Stopped").
            if (!released) markCancelledSend(originTabId, Date.now() - startTime);
          }
          return;
        }
        // executeRequest throws before anything is sent (URL failed validation,
        // SecretRef handle unsupported on this platform, …).
        const endTime = Date.now();
        const errorMessage = error instanceof Error ? error.message : 'Request failed';
        // The pre-request script ran before the failure: keep its logs, errors and
        // variable writes (Tests tab, environment, collection variables).
        const failedOutcome = scriptOutcomeOf(error);
        if (failedOutcome) applyScriptOutcome(originTabId, failedOutcome, scriptTarget);
        const errorResponse = {
          id: uuidv4(),
          requestId: request.id,
          status: 0,
          statusText: 'Error',
          headers: {} as Record<string, string | string[]>,
          body: errorMessage,
          size: new Blob([errorMessage]).size,
          time: endTime - startTime,
          timestamp: Date.now(),
        };
        setCurrentResponseForTab(originTabId, errorResponse);
        // Same as the success path: log the resolved URL alongside the
        // template-preserving `request`, not in place of it.
        addHistoryItem(request, errorResponse, resolvedUrl);
        addEntry(
          httpConsoleEntry({
            request,
            response: errorResponse,
            resolvedUrl,
            logs: failedOutcome?.scriptResult?.preRequest?.logs ?? [],
          })
        );
        reportFailure(originTabId, errorMessage, announceRequestFailed);
      } finally {
        release();
      }
    },
    [
      httpRequest,
      setLoading,
      setScriptResultForTab,
      setStreamingEventsForTab,
      clearStreamingEventsForTab,
      setCurrentResponseForTab,
      addHistoryItem,
      globalSettings,
      addEntry,
      announceRequestComplete,
      announceRequestFailed,
      updateRequestForTab,
    ]
  );

  const sendRequest = useCallback(() => send(), [send]);
  const downloadRequest = useCallback(() => send({ download: true }), [send]);

  const changeSettings = useCallback(
    (updates: RequestSettingsPatch) => {
      const current = httpRequest?.settings || getEffectiveSettings();
      updateRequest({ settings: applySettingsPatch(current, updates) });
    },
    [httpRequest?.settings, getEffectiveSettings, updateRequest]
  );

  const toggleSettingsOverride = useCallback(
    (enabled: boolean) => {
      if (enabled) {
        changeSettings({});
      } else {
        // EOPT(maintainability): updateRequest treats `undefined` as a clear
        // signal — Partial<T> can't model that under EOPT, so cast through to
        // preserve the existing contract. TODO: replace with an explicit reset
        // action on the store.
        updateRequest({ settings: undefined } as Parameters<typeof updateRequest>[0]);
      }
    },
    [changeSettings, updateRequest]
  );

  const changeProxyOverride = useCallback(
    (useOverride: boolean) => {
      if (useOverride) {
        changeSettings({ proxy: proxyOverrideSeed(globalSettings.proxy) });
      } else {
        const current = httpRequest?.settings;
        if (current) {
          const { proxy: _omit, ...rest } = current;
          void _omit;
          // EOPT(maintainability): omit the `proxy` key rather than set undefined.
          updateRequest({ settings: rest });
        }
      }
    },
    [changeSettings, globalSettings.proxy, httpRequest?.settings, updateRequest]
  );

  const counts = {
    activeParams: httpRequest?.params.filter((p) => p.enabled && p.key).length ?? 0,
    activeHeaders: httpRequest?.headers.filter((h) => h.enabled && h.key).length ?? 0,
  };

  const handlers = {
    sendRequest,
    downloadRequest,
    cancelRequest,
    changeMethod: (method: HttpMethod) => updateRequest({ method }),
    replaceParams: (params: KeyValue[]) => updateRequest({ params }),
    replaceHeaders: (headers: KeyValue[]) => updateRequest({ headers }),
    // The URL bar shows url + enabled params; split edits back into both so
    // the stored url keeps no query and the params table stays in sync.
    // `:name` path segments keep the path-variable rows in step with the URL.
    changeUrl: (text: string) => {
      if (!httpRequest) return;
      updateRequest(httpUrlPatch(httpRequest, text, uuidv4));
    },
    // Path-variable rows (key derived from the URL; value / description / enabled edited).
    replacePathVariables: (pathVariables: KeyValue[]) => updateRequest({ pathVariables }),
    // Paste a cURL command into the URL bar → fill the request (false: paste it as text).
    importCurl: (command: string): boolean => {
      const tabId = useRequestStore.getState().activeTabId; // Undo targets this tab.
      if (!httpRequest || !tabId) return false;
      let imported: HttpRequest | undefined;
      let explicitSettings: Partial<RequestSettings> = {};
      let warnings: ImportWarning[] = [];
      try {
        const parsed = parseCurlCommand(command);
        const item = parsed.result.collection.items[0];
        if (item?.request?.type === 'http') imported = item.request;
        explicitSettings = parsed.explicitSettings;
        warnings = parsed.result.warnings;
      } catch (error) {
        toast.error(error instanceof Error ? error.message : 'Could not parse cURL command');
        return false;
      }
      if (!imported) return false;
      const { method, url, headers, params, pathVariables, body, auth, settings } = httpRequest;
      const previous = {
        method,
        url,
        headers,
        params,
        ...(pathVariables !== undefined && { pathVariables }),
        body,
        auth,
        settings,
      };
      const applied = updateRequest({
        method: imported.method,
        url: imported.url,
        ...pathVariablesPatch(imported.url, pathVariables, uuidv4),
        headers: imported.headers,
        params: imported.params,
        body: imported.body,
        auth: imported.auth,
        // Keep the request's own settings; apply only what the command's
        // flags set (-L, --max-time, -k, …), never the importer's defaults.
        ...(Object.keys(explicitSettings).length > 0 && {
          settings: { ...(settings ?? coreSettings(globalSettings)), ...explicitSettings },
        }),
      });
      if (!applied) {
        toast.error('Could not apply the cURL command to this request');
        return false;
      }
      // The response on screen was for the replaced request: clear it (Undo restores it).
      const previousResponse =
        useRequestStore.getState().tabs.find((t) => t.id === tabId)?.response ?? null;
      setCurrentResponseForTab(tabId, null);
      const undo = () => {
        updateRequestForTab(tabId, previous);
        setCurrentResponseForTab(tabId, previousResponse);
      };
      curlImportToast(warnings, undo);
      return true;
    },
    changeAuth: (auth: AuthConfig) => updateRequest({ auth }),
    changeBodyType: (type: RequestBody['type']) => {
      if (!httpRequest) return;
      // `raw` is reused for binary base64; reset it crossing the binary boundary
      // so base64 never renders in the text editor and text is never base64-decoded.
      const wasBinary = httpRequest.body.type === 'binary';
      const crossesBinary = type !== httpRequest.body.type && (type === 'binary' || wasBinary);
      if (!crossesBinary) {
        updateRequest({ body: { ...httpRequest.body, type } });
        return;
      }
      // Set the outgoing content aside so switching back restores it, and let
      // the user undo a switch that cleared something.
      const previousBody = httpRequest.body;
      const previousRaw = previousBody.raw ?? '';
      if (previousRaw) stashCrossBinaryBody(stashKey(httpRequest.id, wasBinary), previousRaw);
      const restored = crossBinaryStash.get(stashKey(httpRequest.id, type === 'binary')) ?? '';
      const tabId = useRequestStore.getState().activeTabId;
      const applied = updateRequest({ body: { ...previousBody, type, raw: restored } });
      if (applied && previousRaw && tabId) {
        toast.success(wasBinary ? 'Binary file cleared' : 'Body text cleared for binary', {
          description: 'Switch back to restore it.',
          action: {
            label: 'Undo',
            onClick: () => updateRequestForTab(tabId, { body: previousBody }),
          },
        });
      }
    },
    changeBodyContent: (raw: string) => {
      if (!httpRequest) return;
      updateRequest({ body: { ...httpRequest.body, raw } });
    },
    // GraphQL body: the variables JSON the executor sends in the envelope.
    changeGraphQLVariables: (graphqlVariables: string) => {
      if (!httpRequest) return;
      updateRequest({ body: { ...httpRequest.body, graphqlVariables } });
    },
    // urlencoded fields are the source of truth; keep `raw` in sync for the
    // text view and older consumers.
    changeUrlEncoded: (formData: FormDataItem[]) => {
      if (!httpRequest) return;
      updateRequest({ body: { ...httpRequest.body, formData, raw: urlEncodedRaw(formData) } });
    },
    changeFormData: (formData: FormDataItem[]) => {
      if (!httpRequest) return;
      updateRequest({ body: { ...httpRequest.body, formData } });
    },
    changePreRequestScript: (script: string) => updateRequest({ preRequestScript: script }),
    changeTestScript: (script: string) => updateRequest({ testScript: script }),
    changeResponseVariables: (responseVariables: ResponseVariable[]) =>
      updateRequest({ responseVariables }),
    addParam,
    updateParam,
    removeParam,
    addHeader,
    updateHeader,
    removeHeader,
    changeSettings,
    toggleSettingsOverride,
    changeProxyOverride,
  };

  return { httpRequest, isLoading, globalSettings, handlers, counts };
}
