import { v4 as uuid } from 'uuid';
import type { BodyType, FormDataItem, RequestBody } from '../types';

/**
 * Reads the body shapes of the OpenCollection v1.0.0 schema (`RawBody`,
 * `FormUrlEncodedBody`, `MultipartFormBody`, `FileBody`), which other tools
 * such as Bruno write: `{ type, data }`. Restura's own exports use
 * `raw` / `multipartForm` / `formUrlEncoded` instead (see `bodyToInternal`).
 */

type Obj = Record<string, unknown>;

const isObj = (value: unknown): value is Obj =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const RAW_TYPES: Record<string, BodyType> = {
  json: 'json',
  text: 'text',
  xml: 'xml',
  sparql: 'text',
};

/** Whether an OC row is on: the spec writes `disabled: true`, Restura `enabled: false`. */
export function isOcRowEnabled(row: { enabled?: unknown; disabled?: unknown }): boolean {
  return row.enabled !== false && row.disabled !== true;
}

/** The text of a YAML scalar: an unquoted `8080` or `true` is a number or boolean. */
export function ocText(value: unknown): string {
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return typeof value === 'string' ? value : '';
}

/** A map with its unquoted YAML numbers and booleans as text. */
export function withTextScalars(map: object): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(map).map(([key, value]) => [
      key,
      typeof value === 'number' || typeof value === 'boolean' ? String(value) : value,
    ])
  );
}

/**
 * The value under `key` of the variant in use: an OC `[{ title, selected, … }]`
 * list resolves to its selected entry, else its first. Anything else is returned as is.
 */
export function selectedOcVariant(value: unknown, key: string): unknown {
  if (!Array.isArray(value)) return value;
  const variants = value.filter(isObj);
  return (variants.find((v) => v.selected === true) ?? variants[0])?.[key];
}

export interface SpecBody {
  body: RequestBody;
  /** Part of the body (file contents, the SPARQL media type) can't be read from the document. */
  partial: boolean;
}

/** The internal body for a spec-shaped `{ type, data }` body, or null for any other shape. */
export function specBodyToInternal(body: Obj): SpecBody | null {
  const { type, data } = body;
  if (typeof type !== 'string') return null;
  if (Object.hasOwn(RAW_TYPES, type)) {
    if (data !== undefined && typeof data !== 'string') return null;
    return {
      body: { type: RAW_TYPES[type] ?? 'text', raw: data ?? '' },
      partial: type === 'sparql',
    };
  }
  if (!Array.isArray(data)) return null;
  const rows = data.filter(isObj);
  switch (type) {
    case 'form-urlencoded':
      return {
        body: { type: 'x-www-form-urlencoded', formData: rows.map(textRow) },
        partial: false,
      };
    case 'multipart-form':
      return {
        body: { type: 'form-data', formData: rows.flatMap(multipartRow) },
        partial: rows.some((row) => row.type === 'file'),
      };
    case 'file':
      return { body: { type: 'binary' }, partial: true };
    default:
      return null;
  }
}

function textRow(row: Obj): FormDataItem {
  return {
    id: uuid(),
    key: ocText(row.name),
    value: ocText(row.value),
    enabled: isOcRowEnabled(row),
    type: 'text',
    ...(typeof row.description === 'string' ? { description: row.description } : {}),
    ...(typeof row.contentType === 'string' && row.contentType !== ''
      ? { contentType: row.contentType }
      : {}),
  };
}

/**
 * A file row's internal `value` holds the picked file's base64 bytes, so the
 * document's local paths must never go there: one empty row per path, named
 * after it (same rule as the Bruno and Postman importers).
 */
function multipartRow(row: Obj): FormDataItem[] {
  if (row.type !== 'file') return [textRow(row)];
  const paths = (Array.isArray(row.value) ? row.value : [row.value]).filter(
    (path): path is string => typeof path === 'string' && path !== ''
  );
  const names = paths.length > 0 ? paths.map((path) => path.split(/[\\/]/).pop()) : [undefined];
  return names.map((fileName) => ({
    ...textRow(row),
    id: uuid(),
    value: '',
    type: 'file',
    ...(fileName ? { fileName } : {}),
  }));
}
