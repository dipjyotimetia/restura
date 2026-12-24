/**
 * useRequestRunner — protocol-agnostic request execution hook.
 *
 * Centralizes the `script -> resolve variables -> execute -> history -> test`
 * pipeline that each Builder used to re-implement. Builders look up a
 * `ProtocolModule` by id from the registry and invoke `run()` here; the hook
 * handles AbortController lifecycle, environment variable extraction,
 * history persistence, and (Task 4.4) forwarding script results from the
 * protocol to the originating tab so the Console panel renders pre-request and
 * test script logs.
 *
 * Protocols opt into the script-result side-channel by calling
 * `ctx.onScriptResult(...)` from inside their `runRequest`. The HTTP
 * executor runs both scripts inline today (see `requestExecutor.ts`), so
 * the HTTP protocol simply passes the executor's `scriptResult` through.
 * Protocols that don't have a script pipeline may omit the call entirely.
 */

import { useCallback } from 'react';
import { withEffectiveAuth } from '@/features/auth/lib/authInheritance';
import { resolveInheritedAuthForSend } from '@/features/auth/lib/resolveInheritedAuthFor';
import {
  mergeEnvironmentMutations,
  saveScriptEnvironmentWrites,
  scriptEnvironmentTargetId,
} from '@/features/environments/lib/scriptEnvironmentMutations';
import { scriptOutcomeOf } from '@/features/http/lib/requestScriptPhases';
import { buildActiveRequestVariableResolution } from '@/lib/shared/activeRequestScopes';
import { buildValueMap } from '@/lib/shared/variableScopes';
import { tabScopeItemId } from '@/store/lib/tabs';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useHistoryStore } from '@/store/useHistoryStore';
import { useRequestStore } from '@/store/useRequestStore';
import { useRuntimeVariablesStore } from '@/store/useRuntimeVariablesStore';
import type { AuthConfig, Request, Response } from '@/types';
import { protocolRegistry } from './registry';
import type { ProtocolScriptResult, StreamRunHooks } from './types';

export interface RegistryRunResult {
  response: Response;
  durationMs: number;
  /**
   * Pre-request and test script results produced by the protocol, if any.
   * Mirrors `useRequestStore.setScriptResult`'s payload — the runner has
   * already forwarded these to the originating tab, this field exists so
   * Builders can react to them (e.g. early-exit on test failure) without
   * subscribing to the store.
   */
  scriptResult?: ProtocolScriptResult;
}

export interface RegistryRunOptions {
  /**
   * Per-protocol options forwarded to `ProtocolModule.runRequest` via
   * `RunContext.protocolOptions`. Used by gRPC for transient proto content
   * (which doesn't live on the Request shape) and reserved for future
   * protocol extensions. Cross-protocol callers can omit it.
   */
  protocolOptions?: Record<string, unknown>;
  /**
   * Live stream hooks forwarded as `RunContext.stream` (gRPC streams). `run()`
   * still resolves once, after the stream ends, and records one history entry.
   */
  stream?: StreamRunHooks;
}

/** Run key for a send with no originating tab (tests, headless callers). */
const NO_TAB_KEY = '';

/**
 * In-flight runs, tracked PER TAB: a send from tab B must not abort tab A's
 * request, and cancelling A must not cancel B. Module-scoped (like
 * `inFlightSends` in http/hooks/inFlightSends) so a run keeps its controller across a
 * builder remount: switching to another protocol's tab and back must still let
 * Cancel reach the run, and closing the tab must still abort it.
 */
const controllers = new Map<string, AbortController>();

// Closing a tab aborts its in-flight run: its scripts, history entry and
// environment writes must not land for a tab the user already dismissed.
// Module-scoped (installed once, on the first run) so it also fires while no
// builder using this hook is mounted — e.g. the tab is closed from an HTTP tab.
let tabCloseWatcherInstalled = false;
function ensureTabCloseWatcher(): void {
  if (tabCloseWatcherInstalled) return;
  tabCloseWatcherInstalled = true;
  useRequestStore.subscribe((state) => {
    for (const [tabId, controller] of controllers) {
      if (tabId === NO_TAB_KEY) continue;
      if (!state.tabs.some((tab) => tab.id === tabId)) controller.abort();
    }
  });
}

export function useRequestRunner() {
  const run = useCallback(
    async (
      rawRequest: Request,
      protocolId: string,
      options?: RegistryRunOptions
    ): Promise<RegistryRunResult> => {
      const protocol = protocolRegistry.get(protocolId);
      if (!protocol) {
        throw new Error(`Unknown protocol: ${protocolId}`);
      }
      const originTabId = useRequestStore.getState().activeTabId;
      const runKey = originTabId ?? NO_TAB_KEY;

      // Folder/collection auth inheritance for single sends. A request whose
      // own auth is 'none' picks up the nearest configured ancestor auth —
      // the same rule collection runs apply via flattenRunnables. Only this
      // runner resolves it: the collection runner and workflow executor
      // bypass run() and thread inherited auth themselves, so there is no
      // double application.
      // Refuses a Postman-guard-blocked request (#1232), like an unknown protocol.
      const inherited = resolveInheritedAuthForSend(rawRequest);
      const request = inherited ? withEffectiveAuth(rawRequest, inherited.auth) : rawRequest;

      // Cancel any prior in-flight request from THIS TAB. A tab that fires a
      // second `run()` before the first resolves gets the latest result; the
      // older promise rejects with AbortError. Other tabs' runs are untouched.
      controllers.get(runKey)?.abort();
      const ctrl = new AbortController();
      controllers.set(runKey, ctrl);
      ensureTabCloseWatcher();
      // Forget this run's controller once it settles, unless a newer run of
      // the same tab already replaced it.
      const release = () => {
        if (controllers.get(runKey) === ctrl) controllers.delete(runKey);
      };

      // Build the variables map from every scope the sending tab's request can resolve:
      // active environment + workspace globals + the request's collection vars
      // (precedence globals < env < collection). gRPC unary substitution reads
      // this map directly, so collection/global vars must live here, not only in
      // the store resolver.
      const {
        values: variables,
        environmentValues,
        secretVariables,
        sendSecretNames,
        runtimeKey,
      } = buildActiveRequestVariableResolution(originTabId ?? undefined);

      // Capture script results emitted by the protocol so we can both push
      // them to the originating tab (so the Console panel updates) AND surface
      // them on `RegistryRunResult` for callers that want to react synchronously.
      let collectedScripts: ProtocolScriptResult | undefined;
      const onScriptResult = (result: ProtocolScriptResult) => {
        // A cancelled run reports nothing: its script output is not this send's.
        if (ctrl.signal.aborted) return;
        collectedScripts = result;
        // Push to the store immediately so Console/Tests panels render as
        // soon as scripts finish — even if the caller never inspects
        // `RegistryRunResult.scriptResult`. Mirrors the inline pipeline that
        // useHttpRequest used to drive directly.
        if (originTabId) {
          useRequestStore.getState().setScriptResultForTab(originTabId, result);
        }
      };

      // Write a refreshed OAuth2 token back only when the request owns that
      // auth; a refreshed *inherited* auth must not be materialised onto it.
      const onAuthRefreshed = (auth: AuthConfig) => {
        if (originTabId && rawRequest.type === 'http' && rawRequest.auth?.type === 'oauth2') {
          useRequestStore.getState().updateRequestForTab(originTabId, { auth });
        }
      };

      // Script env writes go to the environment this request runs against:
      // captured now, so switching environment mid-request cannot redirect them.
      const savedRequestId = originTabId
        ? tabScopeItemId(useRequestStore.getState().tabs.find((tab) => tab.id === originTabId))
        : undefined;
      const scriptCollection = savedRequestId
        ? useCollectionStore.getState().getCollectionByItemId(savedRequestId)
        : undefined;
      const scriptCollectionId = scriptCollection?.id;
      const scriptEnvironmentId = scriptEnvironmentTargetId(scriptCollectionId);
      // `pm.collectionVariables` for the owning collection, as the HTTP send
      // gives it (`useHttpRequestPage`). A caller's own protocolOptions win.
      const protocolOptions: Record<string, unknown> = {
        ...(scriptCollection
          ? { collectionVars: buildValueMap({ collection: scriptCollection.variables }) }
          : {}),
        // The owning collection's script permissions gate rs.vault and the jar.
        ...(scriptCollectionId ? { collectionId: scriptCollectionId } : {}),
        // `pm.environment` reads the environment scope only (Postman parity).
        environmentVars: { ...environmentValues },
        ...(options?.protocolOptions ?? {}),
      };

      const startedAt = performance.now();
      let response: Response;
      try {
        response = await protocol.runRequest(request, {
          signal: ctrl.signal,
          variables,
          secretVariables,
          secretNames: sendSecretNames,
          onScriptResult,
          onAuthRefreshed,
          ...(Object.keys(protocolOptions).length > 0 ? { protocolOptions } : {}),
          ...(options?.stream ? { stream: options.stream } : {}),
        });
      } catch (error) {
        // A send that failed before the wire (URL validation, refused secret…)
        // still ran its pre-request script: surface its logs on the origin tab
        // and persist its variable writes, as the HTTP page does.
        const failed = ctrl.signal.aborted ? undefined : scriptOutcomeOf(error);
        if (failed) {
          if (originTabId && failed.scriptResult?.preRequest) {
            useRequestStore.getState().setScriptResultForTab(originTabId, failed.scriptResult);
          }
          saveScriptEnvironmentWrites({
            environmentId: scriptEnvironmentId,
            collectionId: scriptCollectionId,
            mutations: failed.environmentMutations,
          });
          if (scriptCollectionId && failed.collectionVarsMutations) {
            useCollectionStore
              .getState()
              .applyCollectionVarMutations(scriptCollectionId, failed.collectionVarsMutations);
          }
        }
        throw error;
      } finally {
        release();
      }
      const durationMs = performance.now() - startedAt;

      // Cancelled while the transport was finishing (a gRPC unary call that
      // resolved anyway): the run is abandoned, so nothing it did is recorded
      // (no history entry, no environment or collection writes).
      if (ctrl.signal.aborted) {
        throw new DOMException('Request aborted', 'AbortError');
      }

      // Persist to history. addHistoryItem honors user settings
      // (autoSaveHistory / maxHistoryItems) internally — no need to re-check.
      // The RAW request is stored: inherited auth is a send-time resolution,
      // and persisting it would copy ancestor credentials into history.
      useHistoryStore.getState().addHistoryItem(rawRequest, response);

      // `pm.environment.set/unset` from either script persist to the active
      // environment when it applies to the request's collection — the same
      // for every protocol sent through this runner.
      const environmentMutations = mergeEnvironmentMutations(
        collectedScripts?.preRequest,
        collectedScripts?.test
      );
      saveScriptEnvironmentWrites({
        environmentId: scriptEnvironmentId,
        collectionId: scriptCollectionId,
        mutations: environmentMutations,
      });

      useRuntimeVariablesStore.getState().absorb(
        {
          runtimeKey,
          environmentId: scriptEnvironmentId,
          collectionId: scriptCollectionId ?? undefined,
        },
        collectedScripts?.test
      );

      // `pm.collectionVariables.set/unset` from either script persist to the
      // owning collection (pre-request first, then test), as for HTTP.
      const collectionMutations: Record<string, string | null> = {
        ...(collectedScripts?.preRequest?.collectionMutations ?? {}),
        ...(collectedScripts?.test?.collectionMutations ?? {}),
      };
      if (scriptCollectionId && Object.keys(collectionMutations).length > 0) {
        useCollectionStore
          .getState()
          .applyCollectionVarMutations(scriptCollectionId, collectionMutations);
      }

      const result: RegistryRunResult = { response, durationMs };
      if (collectedScripts) {
        result.scriptResult = collectedScripts;
      }
      return result;
    },
    []
  );

  /**
   * Cancel the in-flight run of one tab — `tabId`, or the ACTIVE tab when
   * omitted (the Builder's Cancel button / Cmd+Enter act on what is shown).
   */
  const abort = useCallback((tabId?: string) => {
    const key = tabId ?? useRequestStore.getState().activeTabId ?? NO_TAB_KEY;
    controllers.get(key)?.abort();
    controllers.delete(key);
  }, []);

  return { run, abort };
}
