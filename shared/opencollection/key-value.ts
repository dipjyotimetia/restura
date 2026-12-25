import { v4 as uuid } from 'uuid';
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

/** OC `http.params` → query rows and (spec `type: path`) path-variable rows. */
export function splitParams(raw: unknown): Pick<HttpRequest, 'params' | 'pathVariables'> {
  const rows = Array.isArray(raw) ? raw : [];
  const isPath = (row: unknown) => (row as { type?: unknown } | null)?.type === 'path';
  const pathVariables = rows.filter(isPath).map(kvToInternal);
  return {
    params: rows.filter((row) => !isPath(row)).map(kvToInternal),
    ...(pathVariables.length > 0 ? { pathVariables } : {}),
  };
}

/**
 * A request's URL and rows. A query written in the URL becomes rows, as it does for
 * one typed in the app: rows can be edited, and a variable's value in them is
 * escaped. A pair the file lists in both places is one row. A query with a name
 * alone (`?flag`) stays in the URL, since a row would send it as `flag=`.
 */
export function urlAndParams(
  rawUrl: unknown,
  rawParams: unknown
): Pick<HttpRequest, 'url' | 'params' | 'pathVariables'> {
  const text = typeof rawUrl === 'string' ? rawUrl : '';
  const rows = splitParams(rawParams);
  const [, base = text, query = '', fragment = ''] = /^([^?#]*)\?([^#]*)(#.*)?$/s.exec(text) ?? [];
  const pairs = query.split('&').filter(Boolean);
  if (pairs.length === 0 || pairs.some((pair) => !/^[^=]+=/.test(pair))) {
    return { url: text, ...rows };
  }
  const listed = rows.params.filter((row) => row.enabled);
  const fromUrl = pairs.flatMap((pair) => {
    const at = pair.indexOf('=');
    const row = kvToInternal({ name: pair.slice(0, at), value: pair.slice(at + 1) });
    const same = listed.findIndex((item) => item.key === row.key && item.value === row.value);
    if (same === -1) return [row];
    listed.splice(same, 1);
    return [];
  });
  return { url: base + fragment, ...rows, params: [...fromUrl, ...rows.params] };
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
    ...(request.params ?? []).map(kvFromInternal),
    ...(request.pathVariables ?? []).map((row) => ({
      ...(kvFromInternal(row) as Record<string, unknown>),
      type: 'path',
    })),
  ];
}
