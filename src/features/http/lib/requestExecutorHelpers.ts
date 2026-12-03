/** Helpers for the HTTP request executor (split out of requestExecutor.ts). */

import { isSendableRow } from '@shared/protocol/request-spec';
import { type CookieHop, responseSetCookies } from '@shared/protocol/set-cookie';
import { responseCookieHops } from '@/features/http/lib/cookieJar';
import { useCookieStore } from '@/features/http/store/useCookieStore';
import type { ScriptResult } from '@/features/scripts/lib/scriptExecutor';
import { mutationFields, type ScriptMutations } from './requestScriptPhases';

/**
 * Sendable rows with `{{vars}}` resolved in their names. Rows that need no
 * resolution (disabled, unkeyed, no token, or `skip`) are returned as they are, so
 * identity-keyed lookups on the originals keep working; `original` maps a resolved
 * view back to its source row.
 */
export function withResolvedNames<T extends { enabled?: boolean; key: string }>(
  rows: readonly T[],
  skip: (row: T) => boolean,
  resolveName: (key: string) => string
): { views: T[]; original: (view: T) => T } {
  const origin = new Map<T, T>();
  const views = rows.map((row) => {
    if (!isSendableRow(row) || skip(row) || !row.key.includes('{{')) return row;
    const view = { ...row, key: resolveName(row.key) };
    origin.set(view, row);
    return view;
  });
  return { views, original: (view) => origin.get(view) ?? view };
}

/**
 * Store a response's cookies. Each redirect hop's cookies go against the URL
 * that set them and the final response's against the final URL (the proxy
 * reports both as `cookieHops` / `finalUrl`); see cookieJar.ts for the rules.
 */
export function persistResponseCookies(
  response: {
    headers: Record<string, string | string[]>;
    setCookies?: string[] | undefined;
    cookieHops?: CookieHop[] | undefined;
    finalUrl?: string | undefined;
  },
  requestedUrl: string
): void {
  const setCookies = responseSetCookies(response);
  const hops = responseCookieHops(
    {
      setCookies,
      ...(response.cookieHops ? { cookieHops: response.cookieHops } : {}),
      ...(response.finalUrl ? { finalUrl: response.finalUrl } : {}),
    },
    requestedUrl
  );
  useCookieStore.getState().storeResponseCookies(hops);
}

export function normalizeBody(data: unknown): string {
  if (typeof data === 'string') return data;
  if (data === undefined || data === null) return '';
  try {
    return JSON.stringify(data, null, 2);
  } catch {
    return String(data);
  }
}

/** What a pre-request script produced before the send failed (see `scriptOutcomeOf`). */
export interface FailedSendScriptOutcome {
  scriptResult?: { preRequest?: ScriptResult };
  collectionVarsMutations?: Record<string, string | null>;
  environmentMutations?: Record<string, string | null>;
}

const SCRIPT_OUTCOME = Symbol.for('restura.failedSendScriptOutcome');

/**
 * The pre-request script's logs, errors and variable writes ride on the error
 * thrown when the send fails before the wire (URL validation, refused secret…),
 * so the caller can still surface and persist them.
 */
export function scriptOutcomeOf(error: unknown): FailedSendScriptOutcome | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  return (error as Record<symbol, FailedSendScriptOutcome | undefined>)[SCRIPT_OUTCOME];
}

export function attachScriptOutcome(
  error: unknown,
  preRequest: ScriptResult | undefined,
  mutations: ScriptMutations
): void {
  if (typeof error !== 'object' || error === null) return;
  const outcome: FailedSendScriptOutcome = {
    ...(preRequest ? { scriptResult: { preRequest } } : {}),
    ...mutationFields(mutations),
  };
  if (Object.keys(outcome).length === 0) return;
  try {
    Object.defineProperty(error, SCRIPT_OUTCOME, { value: outcome, configurable: true });
  } catch {
    // A frozen error cannot carry it; the send still fails with its own message.
  }
}
