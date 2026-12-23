/**
 * Which `{ name, value }` rows of a cached OpenCollection bag hold plaintext
 * credentials. Used by the bag walks in `collection-redaction.ts`.
 */
import { REFERENCE_ONLY_VALUE } from '../collections/postman/text-redaction';
import { isSecretFieldName } from './key-value-redaction';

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
 * A value that is entirely one `{{var}}` reference is left alone — it names
 * where the secret lives, and blanking it would needlessly rewrite the
 * git-native files of opaque (WebSocket / Socket.IO) items. Bag-only policy;
 * the typed model's `redactSecretKeyValues` is unchanged.
 */
export function isPlaintextSecretOcRow(row: Record<string, unknown>): boolean {
  const name = typeof row.name === 'string' ? row.name : typeof row.key === 'string' ? row.key : '';
  return (
    typeof row.value === 'string' &&
    row.value !== '' &&
    // A file row holds a path or picked bytes; the typed form slot skips it too.
    row.type !== 'file' &&
    !REFERENCE_ONLY_VALUE.test(row.value.trim()) &&
    (row.secret === true || isSecretFieldName(name))
  );
}

export function countOcRowSecrets(rows: unknown[]): number {
  return rows.reduce<number>(
    (n, row) => (isPlainObject(row) && isPlaintextSecretOcRow(row) ? n + 1 : n),
    0
  );
}
