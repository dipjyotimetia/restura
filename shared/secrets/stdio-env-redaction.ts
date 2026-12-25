import { isSecretFieldName } from './key-value-redaction';
import { isLiteralText, isLiteralValue, isReferenceOnly } from './reference-only';
import {
  holdsPlaintext,
  isInlineSecretRef,
  isSecretHandle,
  redactSecret,
  type SecretValue,
} from './secret-ref';

/**
 * MCP stdio launch env rows (`McpRequest.stdio.env`) before a collection is
 * exported, written to a git-backed folder, or shared (ADR 0007, ADR 0030).
 *
 * - A plain value is blanked (and the row flagged `secret`) when the row is
 *   already flagged secret or its NAME looks like a credential.
 * - A value of only `{{variable}}` references is kept: it names the secret.
 * - A `secretRef` keeps handle references (opaque ids) and blanks inline
 *   plaintext, exactly like auth fields.
 *
 * Non-secret rows (LOG_LEVEL, PATH, …) pass through so the launch still
 * round-trips; the recipient re-enters the credentials.
 */

export interface StdioEnvRow {
  key: string;
  value: string;
  secret?: boolean;
  secretRef?: SecretValue;
}

function holdsPlainSecret(row: StdioEnvRow): boolean {
  return isLiteralValue(row.value) && (row.secret === true || isSecretFieldName(row.key));
}

export function redactStdioEnvRows<T extends StdioEnvRow>(rows: readonly T[]): T[] {
  return rows.map((row) => {
    let next = row;
    if (holdsPlainSecret(row)) next = { ...next, value: '', secret: true };
    if (row.secretRef !== undefined && !isSecretHandle(row.secretRef)) {
      next = { ...next, secretRef: redactSecret(row.secretRef) };
    }
    return next;
  });
}

function isInlineReference(ref: SecretValue): boolean {
  return isReferenceOnly(typeof ref === 'string' ? ref : isInlineSecretRef(ref) && ref.value);
}

/** Count rows that still carry plaintext credential material. */
export function countStdioEnvInlineSecrets(rows: readonly StdioEnvRow[] | undefined): number {
  if (!rows) return 0;
  let count = 0;
  for (const row of rows) {
    if (holdsPlainSecret(row)) count++;
    if (holdsPlaintext(row.secretRef)) count++;
  }
  return count;
}

/**
 * The same policy for the OpenCollection wire shape (`{ name, value, secret?,
 * secretRef? }`) inside cached `_oc` passthrough bags, so a re-export of an
 * imported item cannot replay plaintext from its original file.
 */
export function redactOcStdioEnv(env: readonly unknown[]): unknown[] {
  return env.map((entry) => {
    if (!entry || typeof entry !== 'object') return entry;
    const e = entry as Record<string, unknown>;
    const name = typeof e.name === 'string' ? e.name : typeof e.key === 'string' ? e.key : '';
    const next: Record<string, unknown> = { ...e };
    if (isLiteralText(e.value) && (e.secret === true || isSecretFieldName(name))) {
      next.value = '';
      next.secret = true;
    }
    const ref = e.secretRef as SecretValue | undefined;
    if (ref !== undefined && !isSecretHandle(ref) && !isInlineReference(ref)) {
      delete next.secretRef;
    }
    return next;
  });
}

/** The `stdio.env` rows of an untyped request object, if any. */
export function stdioEnvOf(request: Record<string, unknown>): StdioEnvRow[] | undefined {
  const stdio = request.stdio;
  if (!stdio || typeof stdio !== 'object') return undefined;
  const env = (stdio as { env?: unknown }).env;
  return Array.isArray(env) ? (env as StdioEnvRow[]) : undefined;
}
