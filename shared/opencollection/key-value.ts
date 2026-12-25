import { v4 as uuid } from 'uuid';
import { appendQueryPairs, collectQueryPairs } from '../protocol/request-spec';
import type { HttpRequest, KeyValue } from '../types';
import { isOcRowEnabled, ocText } from './spec-body';

/** `T` with every key optional and `undefined` removed (sound under exactOptionalPropertyTypes). */
export type Defined<T> = { [K in keyof T]?: Exclude<T[K], undefined> };

/** Copy only the defined keys of `src` — keeps exported YAML free of `undefined`s. */
export function defined<T extends object>(src: T): Defined<T> {
  return Object.fromEntries(Object.entries(src).filter(([, v]) => v !== undefined)) as Defined<T>;
}

/** Internal `KeyValue` → OC header/param/metadata row (`{ name, value }`). */
export function kvFromInternal(k: KeyValue): unknown {
  const out: Record<string, unknown> = {
    name: k.key,
    value: k.value,
  };
  // Emit `enabled: false` so a disabled header/param/metadata round-trips as
  // disabled rather than vanishing on re-import. (The OC httpHeader/httpParam
  // schema carries `enabled`, defaulting to true.)
  if (k.enabled === false) out.enabled = false;
  if (k.description) out.description = k.description;
  return out;
}

/**
 * OC row → internal `KeyValue`; tolerates the legacy `key` spelling and reads both
 * the spec's `disabled` and Restura's `enabled`. Ids are minted fresh.
 */
export function kvToInternal(kv: unknown): KeyValue {
  const k = (kv ?? {}) as Record<string, unknown>;
  const out: KeyValue = {
    id: uuid(),
    // An item Restura could not validate still gets here with YAML numbers in its rows.
    key: ocText(k.name ?? k.key),
    value: ocText(k.value),
    enabled: isOcRowEnabled(k),
  };
  if (typeof k.description === 'string') out.description = k.description;
  return out;
}

/** OC row list → internal rows; anything but a list reads as empty. */
export function kvListToInternal(rows: unknown): KeyValue[] {
  return Array.isArray(rows) ? rows.map(kvToInternal) : [];
}

/** Inverse of {@link urlFromInternal}: a query of plain names only becomes rows again. */
function splitUrlFlags(url: string): Pick<HttpRequest, 'url' | 'params'> {
  const [, base, query, fragment = ''] = /^([^?#]*)\?([\w.&-]+)(#.*)?$/.exec(url) ?? [];
  if (base === undefined || query === undefined) return { url, params: [] };
  const names = query.split('&').filter(Boolean);
  return {
    url: base + fragment,
    params: names.map((key) => ({ id: uuid(), key, value: '', enabled: true, nameOnly: true })),
  };
}

/** OC `http.url` and `http.params` → URL, query rows and (spec `type: path`) path-variable rows. */
export function splitParams(
  fileUrl: unknown,
  raw: unknown
): Pick<HttpRequest, 'url' | 'params' | 'pathVariables'> {
  const { url, params } = splitUrlFlags(typeof fileUrl === 'string' ? fileUrl : '');
  const rows = Array.isArray(raw) ? raw : [];
  const isPath = (row: unknown) => (row as { type?: unknown } | null)?.type === 'path';
  const pathVariables = rows.filter(isPath).map(kvToInternal);
  return {
    url,
    params: [...params, ...rows.filter((row) => !isPath(row)).map(kvToInternal)],
    ...(pathVariables.length > 0 ? { pathVariables } : {}),
  };
}

/** A query name without `=`: a params row cannot say so, so the file keeps it in the URL. */
const isUrlFlag = (row: KeyValue) => row.enabled && row.nameOnly === true && row.value === '';

/** The URL of the file: `url` with the query names typed without `=`. */
export function urlFromInternal(request: Pick<HttpRequest, 'url' | 'params'>): string {
  const flags = collectQueryPairs((request.params ?? []).filter(isUrlFlag), () => '');
  return appendQueryPairs(request.url, flags);
}

/**
 * Inverse of {@link splitParams}. Path variables travel as spec `type: path`
 * params; query rows keep the untyped shape (spec default `query`) earlier
 * exports wrote.
 */
export function paramsFromInternal(
  request: Pick<HttpRequest, 'params' | 'pathVariables'>
): unknown[] {
  return [
    ...(request.params ?? []).filter((row) => !isUrlFlag(row)).map(kvFromInternal),
    ...(request.pathVariables ?? []).map((row) => ({
      ...(kvFromInternal(row) as Record<string, unknown>),
      type: 'path',
    })),
  ];
}
