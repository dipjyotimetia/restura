/**
 * Three-way merge of one request field: `base` is what the last import made,
 * `mine` what the user has now, `theirs` what the new spec makes. What only the
 * spec changed is taken. What the user changed always stays, and `keep` says so
 * when the spec changed it too.
 */
import { isInlineSecretRef } from '@shared/secrets/secret-ref';
import { LosslessNumber, parseJsonLossless } from '@/lib/shared/losslessJson';
import type { AuthConfig, KeyValue, RequestBody } from '@/types';

/**
 * Called for each edit that stays although the spec changed there too. `spec` is
 * what the spec has now, null for "nothing any more".
 */
export type Keep = (field: string, spec?: string | null) => void;

type Row = Pick<KeyValue, 'key' | 'value' | 'enabled'> & { description?: string | undefined };
type RowWithId = Row & { id: string };

/** Without ids, and with "empty" and inline secrets written one way. */
function comparable(value: unknown): unknown {
  if (value === null || value === '') return undefined;
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.length > 0 ? value.map((entry) => comparable(entry) ?? null) : undefined;
  }
  if (isInlineSecretRef(value as never)) return comparable((value as { value: unknown }).value);
  const entries = Object.entries(value)
    .filter(([key]) => key !== 'id')
    .map(([key, entry]) => [key, comparable(entry)] as const)
    .filter(([, entry]) => entry !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : 1));
  return entries.length > 0 ? entries : undefined;
}

/** Whether two parts of a request say the same. */
export function sameContent(a: unknown, b: unknown): boolean {
  return a === b || JSON.stringify(comparable(a)) === JSON.stringify(comparable(b));
}

export function mergeText(
  base: string,
  mine: string,
  theirs: string,
  field: string,
  keep: Keep
): string {
  if (mine === base) return theirs;
  if (theirs !== base && theirs !== mine) keep(field, theirs);
  return mine;
}

const SERVER_REFERENCE = /^\{\{(baseUrl\d*)\}\}/;

/** The server variable that a URL starts with. */
export const serverOf = (url: string): string | undefined => SERVER_REFERENCE.exec(url)?.[1];

const SERVER = /^(\{\{[^{}]+\}\}|https?:\/\/[^/?#]+)$/;

/** A URL that differs only in its server (`{{staging}}/users`) still follows the spec's path. */
export function mergeUrl(base: string, mine: string, theirs: string, keep: Keep): string {
  const path = base.replace(SERVER_REFERENCE, '');
  const newPath = theirs.replace(SERVER_REFERENCE, '');
  if (mine !== base && path.length > 1 && newPath !== path && mine.endsWith(path)) {
    const server = mine.slice(0, -path.length);
    if (SERVER.test(server)) {
      if (serverOf(base) !== serverOf(theirs)) keep('server', SERVER_REFERENCE.exec(theirs)?.[0]);
      return server + newPath;
    }
  }
  return mergeText(base, mine, theirs, 'URL', keep);
}

export function mergeAuth(
  base: AuthConfig,
  mine: AuthConfig,
  theirs: AuthConfig,
  keep: Keep
): AuthConfig {
  if (sameContent(mine, theirs) || sameContent(theirs, base)) return mine;
  if (sameContent(mine, base)) return theirs;
  keep('auth', theirs.type);
  return mine;
}

// Rows

interface RowMerge<T extends RowWithId> {
  /** Absent for a collection imported before Restura kept a copy of the spec. */
  base: readonly Omit<T, 'id'>[] | undefined;
  mine: readonly T[];
  theirs: readonly T[];
  /** "header", "parameter": what a message calls the row. */
  noun: string;
  keep: Keep;
  /** Header names say the same in any case. */
  ignoreCase?: boolean;
  /** Rows the new spec leaves out stay: other requests may use them. */
  keepLeftOut?: boolean;
  /** Called for a row that is added switched off, as the user may have deleted it. */
  onAddedOff?: (key: string) => void;
}

function groupByKey<T extends { key: string }>(rows: readonly T[], keyOf: (row: T) => string) {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const key = keyOf(row);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return groups;
}

const single = <T>(rows: readonly T[] | undefined): T | undefined =>
  rows?.length === 1 ? rows[0] : undefined;

/** The user's row, following the spec in each field they left alone. */
function mergeRow<T extends RowWithId>(
  base: Omit<T, 'id'>,
  mine: T,
  theirs: T,
  field: string,
  keep: Keep
): T {
  const merged: T = { ...mine };
  const specFields = new Set([...Object.keys(base), ...Object.keys(theirs)]);
  for (const name of ['id', 'enabled']) specFields.delete(name);
  // What a form field holds is read by its type, a file as base64. So a filled-in
  // one keeps the type it was filled in for.
  const [wasType, willType] = [base, theirs].map((row) => Reflect.get(row, 'type') as unknown);
  if (
    wasType !== willType &&
    !(sameContent(mine.value, base.value) && !Reflect.has(mine, 'fileName'))
  ) {
    keep(field, `a ${String(willType)} field`);
    return mine;
  }
  // A row with a stored secret has its value there, and an empty one here.
  const isSecret = 'secret' in mine || 'secretRef' in mine;
  for (const name of specFields) {
    const [was, is, will] = [base, mine, theirs].map((row) => Reflect.get(row, name) as unknown);
    if (sameContent(was, will) || sameContent(is, will)) continue;
    if (sameContent(is, was) && !(isSecret && name === 'value')) {
      if (will === undefined) Reflect.deleteProperty(merged, name);
      else Reflect.set(merged, name, will);
    } else if (name === 'value') keep(field, theirs.value);
  }
  return merged;
}

const isOffOnly = (own: readonly Row[], was: readonly Row[]) =>
  own.every(({ enabled }) => !enabled) &&
  sameContent(
    own,
    was.map((row) => ({ ...row, enabled: false }))
  );

export function mergeRows<T extends RowWithId>({
  base,
  mine,
  theirs,
  noun,
  keep,
  ignoreCase,
  keepLeftOut,
  onAddedOff,
}: RowMerge<T>): T[] {
  const keyOf = (row: { key: string }) => (ignoreCase ? row.key.toLowerCase() : row.key);
  const mineByKey = groupByKey(mine, keyOf);
  const theirsByKey = groupByKey(theirs, keyOf);
  const added = [...theirsByKey].filter(([key]) => !mineByKey.has(key)).flatMap(([, rows]) => rows);
  if (!base) {
    for (const { key } of added) onAddedOff?.(key);
    return [...mine, ...added.map((row) => (onAddedOff ? { ...row, enabled: false } : row))];
  }

  const baseByKey = groupByKey(base, keyOf);
  const merged = new Map<string, readonly T[]>();
  for (const [key, own] of mineByKey) {
    const was = baseByKey.get(key);
    const will = theirsByKey.get(key) ?? [];
    const field = `${noun} ${own[0]?.key}`;
    const [ownRow, wasRow, willRow] = [single(own), single(was), single(will)];
    if (!was) merged.set(key, own);
    else if (ownRow && wasRow && willRow) {
      merged.set(key, [mergeRow<T>(wasRow, ownRow, willRow, field, keep)]);
    } else if (will.length === 0 && keepLeftOut) merged.set(key, own);
    // Switched off and otherwise as imported: it is not sent, and holds nothing of the user.
    else if (will.length === 0 && isOffOnly(own, was)) merged.set(key, []);
    else if (sameContent(own, was)) {
      merged.set(
        key,
        will.map((row, index) => ({ ...row, id: own[index]?.id ?? row.id }))
      );
    } else {
      merged.set(key, own);
      if (!sameContent(was, will) && !sameContent(own, will)) {
        keep(field, will.length > 0 ? will.map((row) => row.value).join(', ') : null);
      }
    }
  }
  // Each row stays where the user has it, unless the spec changed how many there are.
  const written = new Map<string, number>();
  const rows = mine.flatMap((row) => {
    const key = keyOf(row);
    const index = written.get(key) ?? 0;
    written.set(key, index + 1);
    const group = merged.get(key) ?? [];
    if (group.length === mineByKey.get(key)?.length) return group[index] ?? [];
    return index === 0 ? group : [];
  });
  // A row of the last import that is not there any more was deleted by the user.
  return [...rows, ...added.filter((row) => !baseByKey.has(keyOf(row)))];
}

// Bodies

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  !(value instanceof LosslessNumber);

/** `text` as JSON, or undefined where writing it again would change more than its spacing. */
function readJson(text: string): { value: unknown } | undefined {
  try {
    const value = parseJsonLossless(text);
    return JSON.stringify(value) === withoutSpacing(text) ? { value } : undefined;
  } catch {
    return undefined;
  }
}

const withoutSpacing = (json: string) =>
  json.replace(/("(?:[^"\\]|\\.)*")|\s+/g, (_match, text: string | undefined) => text ?? '');

function jsonKey(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(jsonKey).join()}]`;
  if (!isObject(value)) return JSON.stringify(value) ?? 'undefined';
  const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1));
  return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${jsonKey(entry)}`).join()}}`;
}

function mergeJson(
  base: unknown,
  mine: unknown,
  theirs: unknown,
  path: string,
  keep: Keep
): unknown {
  const [was, is, will] = [base, mine, theirs].map(jsonKey);
  if (is === will || was === will) return mine;
  if (was === is) return theirs;
  if (mine === undefined) return undefined;
  if (isObject(mine) && isObject(theirs) && (isObject(base) || base === undefined)) {
    const merged = new Map<string, unknown>();
    for (const key of new Set([...Object.keys(mine), ...Object.keys(theirs)])) {
      const value = mergeJson(
        ownValue(base, key),
        ownValue(mine, key),
        ownValue(theirs, key),
        path ? `${path}.${key}` : key,
        keep
      );
      if (value !== undefined) merged.set(key, value);
    }
    return Object.fromEntries(merged);
  }
  if (
    Array.isArray(base) &&
    Array.isArray(mine) &&
    Array.isArray(theirs) &&
    mine.length === base.length &&
    mine.length === theirs.length
  ) {
    return mine.map((entry, index) =>
      mergeJson(base[index], entry, theirs[index], `${path}[${index}]`, keep)
    );
  }
  keep(path ? `body field ${path}` : 'body', theirs === undefined ? null : will);
  return mine;
}

const ownValue = (object: unknown, key: string): unknown =>
  isObject(object) && Object.hasOwn(object, key) ? object[key] : undefined;

function sameBody(a: RequestBody, b: RequestBody): boolean {
  if (sameContent(a, b)) return true;
  if (a.type !== 'json' || b.type !== 'json') return false;
  const [left, right] = [readJson(a.raw ?? ''), readJson(b.raw ?? '')];
  return left !== undefined && right !== undefined && jsonKey(left.value) === jsonKey(right.value);
}

const FORM_TYPES: ReadonlySet<string> = new Set(['form-data', 'x-www-form-urlencoded']);

type ImportedBody = Omit<RequestBody, 'formData'> & {
  formData?: Omit<NonNullable<RequestBody['formData']>[number], 'id'>[];
};

export function mergeBody(
  base: ImportedBody,
  mine: RequestBody,
  theirs: RequestBody,
  keep: Keep
): RequestBody {
  const was = base as RequestBody;
  if (sameBody(was, theirs) || sameBody(mine, theirs)) return mine;
  if (sameBody(mine, was)) {
    // Parts of another body type that the user filled in before stay with it.
    const own = Object.entries(mine).filter(([part]) => !Object.hasOwn(was, part));
    return { ...Object.fromEntries(own), ...theirs };
  }
  if (mine.type === was.type && mine.type === theirs.type) {
    if (mine.type === 'json') {
      const [b, m, t] = [was, mine, theirs].map((body) => readJson(body.raw || 'null'));
      if (b && m && t) {
        const value = mergeJson(b.value, m.value, t.value, '', keep);
        return jsonKey(value) === jsonKey(m.value)
          ? mine
          : { ...mine, raw: JSON.stringify(value, null, 2) };
      }
    } else if (FORM_TYPES.has(mine.type)) {
      const formData = mergeRows({
        base: base.formData ?? [],
        mine: mine.formData ?? [],
        theirs: theirs.formData ?? [],
        noun: 'form field',
        keep,
      });
      return { ...mine, formData };
    }
  }
  if (mine.type === theirs.type) keep('body');
  else keep('body', theirs.type === 'none' ? null : theirs.type);
  return mine;
}

/** Fields of a JSON body that the spec has and the user's body lacks. */
export function missingJsonFields(mine: RequestBody, theirs: RequestBody): string[] {
  if (mine.type !== 'json' || theirs.type !== 'json') return [];
  const [own, spec] = [readJson(mine.raw ?? ''), readJson(theirs.raw ?? '')];
  if (!own || !spec) return [];
  const walk = (is: unknown, will: unknown, path: string): string[] =>
    isObject(is) && isObject(will)
      ? Object.entries(will).flatMap(([key, value]) => {
          const at = path ? `${path}.${key}` : key;
          return Object.hasOwn(is, key) ? walk(is[key], value, at) : [at];
        })
      : [];
  return walk(own.value, spec.value, '');
}
