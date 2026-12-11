/**
 * Credential redaction for persisted WebSocket / Socket.IO connection profiles (#928).
 *
 * Same policy as MCP connections (#896, `mcp-credential-redaction.ts`): the web
 * build stores state in unencrypted IndexedDB, so credential values are blanked
 * before they are written and re-entered after a reload; the in-memory state
 * keeps them for the session. Desktop persistence is encrypted with a
 * keychain-wrapped key and is not routed through here.
 *
 * - Header / query rows: credential-named (or `secret`-flagged) rows are blanked.
 * - Socket.IO handshake `auth` exists to carry credentials, so every literal
 *   value is blanked whatever its key, and the JSON-mode payload follows the
 *   same rule at every depth (`redactAuthJson`).
 * - `{{var}}`-only values are pointers, not secrets, and survive.
 * - The URL loses `user:pass@` userinfo and credential-named query values.
 * - WebSocket `auth` (#894) loses its inline secret fields, as for HTTP requests.
 */
import {
  REFERENCE_ONLY_VALUE,
  redactUrlCredentialsForStorage,
} from '../collections/postman/text-redaction';
import type { AuthConfig } from '../types';
import { redactSecretKeyValues, type SecretableRow } from './key-value-redaction';
import { redactAuthConfigSecrets } from './request-secret-slots';
import { redactAuthJson } from './stream-preset-redaction';

const isReference = (value: string): boolean => REFERENCE_ONLY_VALUE.test(value.trim());

function redactNamedRows<T extends SecretableRow>(rows: readonly T[]): T[] {
  return rows.map((row) =>
    typeof row.value === 'string' && isReference(row.value)
      ? row
      : (redactSecretKeyValues([row])?.[0] ?? row)
  );
}

function blankLiteralRows<T extends SecretableRow>(rows: readonly T[]): T[] {
  return rows.map((row) =>
    typeof row.value === 'string' && row.value !== '' && !isReference(row.value)
      ? { ...row, value: '' }
      : row
  );
}

const rowsOf = <T>(value: T[] | undefined): T[] | undefined =>
  Array.isArray(value) ? value : undefined;

/** Copy of a WebSocket connection with credential values blanked. */
export function redactWebSocketConnectionCredentials<
  T extends { url?: string; headers?: SecretableRow[]; auth?: AuthConfig },
>(connection: T): T {
  const next = { ...connection };
  if (typeof connection.url === 'string') next.url = redactUrlCredentialsForStorage(connection.url);
  const headers = rowsOf(connection.headers);
  if (headers) next.headers = redactNamedRows(headers);
  if (connection.auth && typeof connection.auth === 'object') {
    next.auth = redactAuthConfigSecrets(connection.auth);
  }
  return next;
}

/** Copy of a Socket.IO connection with credential values blanked. */
export function redactSocketIoConnectionCredentials<
  T extends {
    url?: string;
    auth?: SecretableRow[];
    authJson?: string;
    query?: SecretableRow[];
    extraHeaders?: SecretableRow[];
  },
>(connection: T): T {
  const next = { ...connection };
  if (typeof connection.url === 'string') next.url = redactUrlCredentialsForStorage(connection.url);
  const auth = rowsOf(connection.auth);
  if (auth) next.auth = blankLiteralRows(auth);
  if (typeof connection.authJson === 'string') {
    next.authJson = redactAuthJson(connection.authJson).text;
  }
  const query = rowsOf(connection.query);
  if (query) next.query = redactNamedRows(query);
  const extraHeaders = rowsOf(connection.extraHeaders);
  if (extraHeaders) next.extraHeaders = redactNamedRows(extraHeaders);
  return next;
}
