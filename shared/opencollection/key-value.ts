import { v4 as uuid } from 'uuid';
import { dropRepeatedQuery } from '../collections/query-rows';
import { appendQueryPairs, type QueryPair } from '../protocol/request-spec';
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
  if (k.nameOnly && k.value === '') out.nameOnly = true;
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
  if (k.nameOnly === true && out.value === '') out.nameOnly = true;
  if (typeof k.description === 'string') out.description = k.description;
  return out;
}

/** OC row list → internal rows; anything but a list reads as empty. */
export function kvListToInternal(rows: unknown): KeyValue[] {
  return Array.isArray(rows) ? rows.map(kvToInternal) : [];
}

/**
 * A query name without `=` that a URL holds as it is, `{{…}}` included: writing it
 * escapes nothing, so reading it back gives the same name.
 */
const PLAIN_NAME = /^(?:[^&=#{}%\s]|%[0-9A-Fa-f]{2}|\{\{[^{}&=#\r\n]+\}\})+$/;

interface Query {
  url: string;
  params: KeyValue[];
}

/** `url` without its query, and that query as rows. */
function queryToRows(url: string): Query {
  const [, base = url, query = '', fragment = ''] = /^([^?#]*)\?([^#]*)(#.*)?$/s.exec(url) ?? [];
  const params = query
    .split('&')
    .filter(Boolean)
    .map((part): KeyValue => {
      const at = part.indexOf('=');
      return at === -1
        ? kvToInternal({ name: part, nameOnly: true })
        : kvToInternal({ name: part.slice(0, at), value: part.slice(at + 1) });
    });
  return { url: base + fragment, params };
}

/**
 * A query written in the URL as rows, as for one typed in the app: rows can be
 * edited, and a variable's value in them is escaped. Pairs, or plain names alone
 * (the inverse of {@link queryFromInternal}); a mix of both stays in the URL.
 */
function urlQueryToRows(url: string): Query {
  const split = queryToRows(url);
  const isPairs = split.params.every((row) => !row.nameOnly && row.key);
  const isNames = split.params.every((row) => row.nameOnly && PLAIN_NAME.test(row.key));
  return split.params.length > 0 && (isPairs || isNames) ? split : { url, params: [] };
}

/**
 * OC `url` and `params` → the URL, its query rows and (spec `type: path`) path-variable
 * rows. A pair the file has in both places, as Bruno writes them, is one row.
 */
export function splitParams(
  fileUrl: unknown,
  raw: unknown
): Pick<HttpRequest, 'url' | 'params' | 'pathVariables'> {
  const rows = Array.isArray(raw) ? raw : [];
  const isPath = (row: unknown) => (row as { type?: unknown } | null)?.type === 'path';
  const pathVariables = rows.filter(isPath).map(kvToInternal);
  const listed = dropRepeatedQuery(
    typeof fileUrl === 'string' ? fileUrl : '',
    rows.filter((row) => !isPath(row)).map(kvToInternal)
  );
  const typed = urlQueryToRows(listed.url);
  return {
    url: typed.url,
    params: [...typed.params, ...listed.params],
    ...(pathVariables.length > 0 ? { pathVariables } : {}),
  };
}

/** A query name without `=`: other tools know it only from the URL, so the file has it there. */
const isUrlName = (row: KeyValue) =>
  row.enabled && row.nameOnly === true && row.value === '' && PLAIN_NAME.test(row.key);

/**
 * Inverse of {@link splitParams}: the `url` and `params` of the file. Path variables
 * travel as spec `type: path` params; query rows keep the untyped shape (spec
 * default `query`) earlier exports wrote.
 */
export function queryFromInternal(request: Pick<HttpRequest, 'url' | 'params' | 'pathVariables'>): {
  url: string;
  params: unknown[];
} {
  const rows = request.params ?? [];
  const names = rows.filter(isUrlName).map(({ key }): QueryPair => [key, '', 'name-only']);
  let url = appendQueryPairs(request.url, names, { encode: false });
  let listed = rows.filter((row) => !isUrlName(row));
  // A name in both places reads as one row (see `dropRepeatedQuery`): list all of them.
  if (dropRepeatedQuery(url, listed).url !== url) {
    const own = queryToRows(request.url);
    url = own.url;
    listed = [...own.params, ...rows];
  }
  const pathRows = (request.pathVariables ?? []).map((row) => ({
    ...(kvFromInternal(row) as Record<string, unknown>),
    type: 'path',
  }));
  return { url, params: [...listed.map(kvFromInternal), ...pathRows] };
}
