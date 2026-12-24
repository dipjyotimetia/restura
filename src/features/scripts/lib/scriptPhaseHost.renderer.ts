/**
 * The renderer's script host: what a pre-request / test script can reach from the
 * app. One definition for every Protocol (HTTP, gRPC, MCP), so `rs.sendRequest`,
 * `rs.cookies`, `rs.vault`, the optional `rs.judge` and the app's globals behave
 * the same wherever a script runs.
 *
 * `rs.vault` and the cookie jar beyond the current request's host are gated by
 * the owning collection's script permissions (see `scriptPermissions.ts`).
 */
import type { ScriptPhaseHost } from '@shared/scripts/script-phase';
import { useCookieStore } from '@/features/http/store/useCookieStore';
import { injectString } from '@/features/workflows/lib/variableHelpers';
import { makeRendererJudge } from '@/lib/shared/judgeBridge';
import { withoutSecretNames } from '@/lib/shared/resolveRequestScope';
import { makeVaultAdapter } from '@/lib/shared/vaultClient';
import { useGlobalsStore } from '@/store/useGlobalsStore';
import { useSettingsStore } from '@/store/useSettingsStore';
import { makeCookieAdapter } from './pmCookieAdapter.renderer';
import { makeRendererSendRequest } from './pmSendRequestHost';
import {
  blockedVaultAdapter,
  cookiesForHosts,
  hostOf,
  scopeCookieAdapter,
} from './scriptPermissions';
import { effectiveCollectionScriptPermissions } from './scriptPermissionsStore';
import type { ScriptCookieView } from './worker/protocol';
import { scriptWorkerRunner } from './worker/scriptWorkers';

export interface RendererScriptHostOptions {
  /** The variable map `{{var}}` in a sub-request resolves against. */
  variables: Record<string, string>;
  /** Default headers inherited by `rs.sendRequest` sub-requests; a call's own headers win. */
  inheritedHeaders?: Record<string, string> | undefined;
  /** The parent's URL as sent. Headers are inherited only on its origin. */
  parentUrl?: string | undefined;
  /** The parent's URL before it is built, for `inheritedHeaderTemplates`. */
  parentUrlTemplate?: string | undefined;
  /** Parent headers not resolved yet (a pre-request script runs before the parent is built). */
  inheritedHeaderTemplates?: Record<string, string> | undefined;
  /** Names sub-requests never resolve. */
  secretNames?: readonly string[] | undefined;
  /** The parent send's abort signal: cancelling it cancels in-flight sub-requests. */
  signal?: AbortSignal | undefined;
  /**
   * Wire `rs.judge` (only where a response exists to judge). It is bound only
   * when the user has enabled and configured a judge provider; otherwise
   * `rs.judge` rejects with a clean "not wired in" error.
   */
  judge?: boolean | undefined;
  /**
   * The collection the request is saved in. Its script permissions decide
   * whether `rs.vault` works and whether the cookie jar reaches other hosts.
   * Absent (an unsaved request, or a caller that does not know): both are off.
   */
  collectionId?: string | undefined;
}

export function makeRendererScriptHost(options: RendererScriptHostOptions): ScriptPhaseHost {
  const judgeConfig = options.judge ? useSettingsStore.getState().settings.judge : undefined;
  const inCollection = options.collectionId !== undefined;
  const permissions = effectiveCollectionScriptPermissions(options.collectionId);
  // A pre-request script sees the URL template; compare hosts on it resolved.
  const secretFree = withoutSecretNames(options.variables, options.secretNames ?? []);
  const resolveUrl = (url: string | undefined) =>
    url === undefined ? undefined : injectString(url, secretFree);
  // What the worker may read of the jar: never more than the script may.
  const cookieView = (currentUrl: string | undefined): ScriptCookieView => {
    const { cookies } = useCookieStore.getState();
    if (permissions.fullCookieJar) return { cookies };
    const resolved = resolveUrl(currentUrl);
    return {
      cookies: cookiesForHosts(cookies, [hostOf(currentUrl), hostOf(resolved)]),
      limit: { currentUrl: resolved, inCollection },
    };
  };
  return {
    run: scriptWorkerRunner(cookieView),
    signal: options.signal,
    bridges: {
      sendRequest: makeRendererSendRequest({
        variables: options.variables,
        ...(options.inheritedHeaders ? { inheritedHeaders: options.inheritedHeaders } : {}),
        ...(options.parentUrl !== undefined ? { parentUrl: options.parentUrl } : {}),
        ...(options.parentUrlTemplate !== undefined
          ? { parentUrlTemplate: options.parentUrlTemplate }
          : {}),
        ...(options.inheritedHeaderTemplates
          ? { inheritedHeaderTemplates: options.inheritedHeaderTemplates }
          : {}),
        ...(options.secretNames ? { secretNames: options.secretNames } : {}),
        ...(options.signal ? { signal: options.signal } : {}),
      }),
      cookies: (currentUrl) => {
        const adapter = makeCookieAdapter(currentUrl);
        return permissions.fullCookieJar
          ? adapter
          : scopeCookieAdapter(adapter, resolveUrl(currentUrl), inCollection);
      },
      vault: permissions.vault ? makeVaultAdapter() : blockedVaultAdapter(inCollection),
      ...(judgeConfig?.enabled ? { judge: makeRendererJudge(judgeConfig) } : {}),
    },
    globals: () => useGlobalsStore.getState().vars,
    applyGlobalsMutations: (mutations) => useGlobalsStore.getState().applyMutations(mutations),
  };
}
