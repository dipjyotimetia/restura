/**
 * Persistence for MCP OAuth credentials (#856, ADR 0031).
 *
 * One record per (MCP server resource, client id | dynamic registration):
 * the access + refresh tokens, a DCR registration (client id / secret /
 * registered redirect URI) and the token expiry. The whole record is one
 * `internal:mcp-oauth` handle in the encrypted, OS-keychain-keyed secret
 * handle store (ADR-0007) — never Dexie, never the renderer's electron-store
 * slice, never the renderer. `resolveSecretHandle` (the path renderer-supplied
 * handle refs take) refuses internal records, and `secret:store` can't
 * overwrite them; the renderer can delete one (Settings → Secrets, or the MCP
 * auth panel's "Sign out" via `mcp:oauth:signOut`).
 *
 * Statically configured client secrets are NOT copied here: they stay in the
 * user's own SecretRef handle and are resolved at connect time.
 */

import * as crypto from 'node:crypto';
import type { StoredOAuthClientInformation, StoredOAuthTokens } from '@modelcontextprotocol/client';
import { z } from 'zod';
import {
  deleteSecretHandle,
  resolveInternalSecretHandle,
  storeInternalSecretHandle,
} from './secret-handle-store';

export const MCP_OAUTH_SECRET_SCOPE = 'internal:mcp-oauth';

export interface McpOAuthRecord {
  v: 1;
  /** Canonical resource URL (origin + path) the credentials are bound to. */
  resource: string;
  /** Static client id, or absent for a dynamically registered client. */
  staticClientId?: string;
  /** DCR registration (RFC 7591 response), stamped with its issuer. */
  registration?: StoredOAuthClientInformation;
  /** Static public client: issuer pinned on the first successful sign-in. */
  staticClientIssuer?: string;
  /** Redirect URI the DCR registration was made with (port reuse). */
  registeredRedirectUrl?: string;
  tokens?: StoredOAuthTokens;
  /** Epoch ms the access token expires at, from `expires_in` when saved. */
  expiresAt?: number;
  updatedAt: number;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// The token / registration payloads are SDK-owned shapes (their Zod schemas are
// internal to `@modelcontextprotocol/core`), so check only the field every
// stored value must carry and keep the SDK's own type.
const StoredOAuthTokensSchema = z.custom<StoredOAuthTokens>(
  (value) => isPlainObject(value) && typeof value.access_token === 'string'
);
const StoredOAuthClientInformationSchema = z.custom<StoredOAuthClientInformation>(
  (value) => isPlainObject(value) && typeof value.client_id === 'string'
);

const McpOAuthRecordSchema = z.object({
  v: z.literal(1),
  resource: z.string(),
  staticClientId: z.string().optional(),
  registration: StoredOAuthClientInformationSchema.optional(),
  staticClientIssuer: z.string().optional(),
  registeredRedirectUrl: z.string().optional(),
  tokens: StoredOAuthTokensSchema.optional(),
  expiresAt: z.number().optional(),
  updatedAt: z.number(),
}) satisfies z.ZodType<McpOAuthRecord>;

/** Credentials bind to the resource: origin + path, no query / fragment. */
export function canonicalMcpResource(serverUrl: string): string {
  const url = new URL(serverUrl);
  return `${url.origin}${url.pathname}`;
}

/**
 * Deterministic, UUID-shaped (version 8, RFC 9562 custom) handle id so the
 * record can be found again on the next connect without an index, and so the
 * Settings → Secrets UI can delete it through the uuid-validated channel.
 *
 * This is a lookup key, not a password hash: only the public resource URL and
 * the public OAuth client id are hashed — the client secret and tokens never
 * reach it. Changing the derivation orphans every stored sign-in.
 */
export function mcpOAuthHandleId(serverUrl: string, clientId: string | undefined): string {
  const hex = crypto
    .createHash('sha256')
    .update(JSON.stringify(['mcp-oauth', canonicalMcpResource(serverUrl), clientId ?? '']))
    .digest('hex');
  const variant = ((parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function label(serverUrl: string): string {
  return `MCP OAuth · ${new URL(serverUrl).host}`;
}

export function loadMcpOAuthRecord(
  serverUrl: string,
  clientId: string | undefined
): McpOAuthRecord | undefined {
  const raw = resolveInternalSecretHandle(
    mcpOAuthHandleId(serverUrl, clientId),
    MCP_OAUTH_SECRET_SCOPE
  );
  if (!raw) return undefined;
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return undefined;
  }
  // A malformed record is treated like an unreadable one: no stored sign-in.
  const result = McpOAuthRecordSchema.safeParse(json);
  if (!result.success) return undefined;
  const parsed = result.data;
  if (parsed.resource !== canonicalMcpResource(serverUrl)) return undefined;
  if ((parsed.staticClientId ?? '') !== (clientId ?? '')) return undefined;
  return parsed;
}

export function saveMcpOAuthRecord(
  serverUrl: string,
  clientId: string | undefined,
  patch: Partial<Omit<McpOAuthRecord, 'v' | 'resource' | 'staticClientId' | 'updatedAt'>>
): McpOAuthRecord {
  const current = loadMcpOAuthRecord(serverUrl, clientId);
  const next: McpOAuthRecord = {
    ...(current ?? {}),
    ...patch,
    v: 1,
    resource: canonicalMcpResource(serverUrl),
    ...(clientId ? { staticClientId: clientId } : {}),
    updatedAt: Date.now(),
  };
  for (const key of Object.keys(next) as Array<keyof McpOAuthRecord>) {
    if (next[key] === undefined) delete next[key];
  }
  storeInternalSecretHandle({
    id: mcpOAuthHandleId(serverUrl, clientId),
    value: JSON.stringify(next),
    scope: MCP_OAUTH_SECRET_SCOPE,
    label: label(serverUrl),
  });
  return next;
}

export function clearMcpOAuthRecord(serverUrl: string, clientId: string | undefined): void {
  deleteSecretHandle(mcpOAuthHandleId(serverUrl, clientId));
}

/** Plaintext-free status for the renderer. */
export interface McpOAuthStatus {
  signedIn: boolean;
  /** A refresh token is held (the session can renew without the browser). */
  canRefresh: boolean;
  expiresAt?: number;
  scope?: string;
  /** Client registered dynamically with the AS (RFC 7591). */
  dynamicallyRegistered: boolean;
}

export function mcpOAuthStatus(serverUrl: string, clientId: string | undefined): McpOAuthStatus {
  const record = loadMcpOAuthRecord(serverUrl, clientId);
  return {
    signedIn: Boolean(record?.tokens?.access_token),
    canRefresh: Boolean(record?.tokens?.refresh_token),
    ...(record?.expiresAt !== undefined ? { expiresAt: record.expiresAt } : {}),
    ...(record?.tokens?.scope ? { scope: record.tokens.scope } : {}),
    dynamicallyRegistered: Boolean(record?.registration),
  };
}
