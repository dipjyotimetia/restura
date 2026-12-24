/** Helpers for the HTTP request executor (split out of requestExecutor.ts). */

import { isSendableRow } from '@shared/protocol/request-spec';
import { type CookieHop, responseSetCookies } from '@shared/protocol/set-cookie';
import { hasResponseVariables } from '@shared/scripts/response-variable-rows';
import type { ResponseDownload } from '@shared/types/http';
import { v4 as uuidv4 } from 'uuid';
import { responseCookieHops } from '@/features/http/lib/cookieJar';
import { useCookieStore } from '@/features/http/store/useCookieStore';
import type { ProxyJsonResponse } from '@/lib/shared/transport';
import type { Response as ApiResponse, HttpRequest } from '@/types';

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

/** The proxied answer as the app's `Response`. `elapsedMs` is the wire time as seen here. */
export function toApiResponse(
  request: HttpRequest,
  proxied: ProxyJsonResponse,
  elapsedMs: number
): ApiResponse {
  const body = normalizeBody(proxied.data);
  const { setCookies, bodyEncoding, negotiatedAlpn, bodyNotice, timings, download } = proxied;
  return {
    id: uuidv4(),
    requestId: request.id,
    status: proxied.status,
    statusText: proxied.statusText,
    headers: proxied.headers,
    ...(setCookies !== undefined ? { setCookies } : {}),
    body,
    size: proxied.size ?? new Blob([body]).size,
    time: elapsedMs - (download?.pausedMs ?? 0),
    timestamp: Date.now(),
    ...(bodyEncoding !== undefined ? { bodyEncoding } : {}),
    ...(negotiatedAlpn !== undefined ? { negotiatedAlpn } : {}),
    ...(bodyNotice !== undefined ? { bodyNotice } : {}),
    ...(timings !== undefined ? { timings } : {}),
    ...(download ? { download: withSkippedScripts(download, request) } : {}),
  };
}

function withSkippedScripts(download: ResponseDownload, request: HttpRequest): ResponseDownload {
  return request.testScript || hasResponseVariables(request)
    ? { ...download, scriptsSkipped: true }
    : download;
}

export {
  attachScriptOutcome,
  type FailedSendScriptOutcome,
  scriptOutcomeOf,
} from './requestScriptPhases';
