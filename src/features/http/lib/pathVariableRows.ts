import { syncPathVariableRows } from '@shared/protocol/path-variables';
import { applyUrlInput } from '@/features/http/lib/urlQuery';
import type { HttpRequest, KeyValue } from '@/types';

/**
 * The `pathVariables` update that keeps a request's rows in step with `url`
 * (new `:name` → empty row, removed name → row dropped, remaining names keep
 * value/description/enabled). Empty when nothing changes, so a URL edit on a
 * request with no path variables writes no field.
 */
export function pathVariablesPatch(
  url: string,
  current: readonly KeyValue[] | undefined,
  makeId: () => string
): Partial<Pick<HttpRequest, 'pathVariables'>> {
  const next = syncPathVariableRows(url, current, makeId);
  if (next === current || (current === undefined && next.length === 0)) return {};
  return { pathVariables: next };
}

/**
 * The request patch for a URL typed or set as a whole: the query moves into
 * `params` (so the stored url keeps none and the Params table stays in sync)
 * and `:name` path segments keep the path-variable rows in step. Every path
 * that sets an HTTP request's URL from text goes through this, not
 * `updateRequest({ url })`.
 */
export function httpUrlPatch(
  request: Pick<HttpRequest, 'url' | 'params' | 'pathVariables'>,
  text: string,
  makeId: () => string
): Pick<HttpRequest, 'url' | 'params'> & Partial<Pick<HttpRequest, 'pathVariables'>> {
  const next = applyUrlInput(text, request.params, makeId, request.url);
  return { ...next, ...pathVariablesPatch(next.url, request.pathVariables, makeId) };
}
