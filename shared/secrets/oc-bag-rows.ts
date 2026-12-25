/**
 * Which `{ name, value }` rows of a cached OpenCollection bag hold plaintext
 * credentials. Used by the bag walks in `collection-redaction.ts`.
 */
import { isSecretFieldName } from './key-value-redaction';
import { isLiteralText } from './reference-only';

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);

/** OC key/value row lists whose credential-named rows are blanked (typed-model parity). */
const OC_ROW_LIST_KEYS = new Set(['headers', 'params', 'metadata']);

/** Spec body types whose `data` is a list of form rows. */
const OC_FORM_BODY_TYPES = new Set(['form-urlencoded', 'multipart-form']);

/**
 * Whether `node[key]` lists credential-carrying rows: headers / params /
 * metadata, or form rows (the spec's `{ type, data }` body, Restura's
 * `multipartForm.parts` / `formUrlEncoded.parts`).
 */
export function isOcRowList(node: Record<string, unknown>, key: string): boolean {
  if (!Array.isArray(node[key])) return false;
  if (OC_ROW_LIST_KEYS.has(key) || key === 'parts') return true;
  return key === 'data' && OC_FORM_BODY_TYPES.has(String(node.type));
}

/**
 * A cached OC `{ name, value }` row holding plaintext credential material.
 * A value of only `{{var}}` references is left alone, as in the typed model's
 * `redactSecretKeyValues`: it names where the secret lives.
 */
export function isPlaintextSecretOcRow(row: Record<string, unknown>): boolean {
  const name = typeof row.name === 'string' ? row.name : typeof row.key === 'string' ? row.key : '';
  return (
    isLiteralText(row.value) &&
    // A file row holds a path or picked bytes; the typed form slot skips it too.
    row.type !== 'file' &&
    (row.secret === true || isSecretFieldName(name))
  );
}

export function countOcRowSecrets(rows: unknown[]): number {
  return rows.reduce<number>(
    (n, row) => (isPlainObject(row) && isPlaintextSecretOcRow(row) ? n + 1 : n),
    0
  );
}
