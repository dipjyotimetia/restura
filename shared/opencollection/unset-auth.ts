import { isNoAuth } from '../auth/inheritance';
import { hasUnsupportedPostmanAuth } from '../collections/postman/auth-guard';
import { attachPostmanSidecar, getPostmanSidecar } from '../collections/postman/sidecar';
import { isRecord } from '../object-keys';
import type { AuthConfig } from '../types';

/**
 * A node without a configured auth, in its own `auth` block:
 *
 * ```yaml
 * auth: { type: none }                     # No Auth: sends none, inherits none
 * auth: { type: none, unsupported: hawk }  # an auth Restura cannot sign: not sent
 * ```
 *
 * No block (or `inherit`) means inherit, as every older Restura file has it.
 * The OpenCollection schema has no word for the first two; `none` is what
 * Restura always accepted there, and Bruno reads it as No Auth. It stands in the item itself, so a
 * rename or a file moved by git cannot separate the two. `unsupported` holds
 * the type name, never a credential.
 */
export interface UnsetOcAuth {
  type: 'none';
  unsupported?: string;
}

/** The block for `node`, or `undefined` when it has a configured auth or inherits. */
export function unsetAuthToOC(node: object): UnsetOcAuth | undefined {
  const unsupported = hasUnsupportedPostmanAuth(node);
  if (unsupported) return { type: 'none', unsupported };
  return isNoAuth(node) ? { type: 'none' } : undefined;
}

/**
 * The same for a collection root. Nothing is above it to inherit, so an
 * imported "No Auth" there says nothing and is not written.
 */
export function unsetRootAuthToOC(root: { auth?: AuthConfig | undefined }) {
  const unset = unsetAuthToOC(root);
  return unset?.unsupported || root.auth?.inherit === false ? unset : undefined;
}

const MAPPED_TYPES = new Set([
  'basic',
  'bearer',
  'apikey',
  'awsv4',
  'digest',
  'oauth1',
  'oauth2',
  'ntlm',
  'wsse',
]);

/** The type name when `auth` is one Restura cannot sign: a stored marker, or a type it has no model for. */
export function unsupportedOcAuth(auth: unknown): string | undefined {
  if (!isRecord(auth) || typeof auth.type !== 'string' || auth.type === '') return undefined;
  if (auth.type === 'none') {
    return typeof auth.unsupported === 'string' && auth.unsupported ? auth.unsupported : undefined;
  }
  return MAPPED_TYPES.has(auth.type) ? undefined : `opencollection:${auth.type}`;
}

/** Mark an imported `node` whose `auth` block is unsupported, so the send guard refuses it. */
export function markUnsupportedOcAuth<T extends object>(node: T, auth: unknown): T {
  const type = unsupportedOcAuth(auth);
  return type ? attachPostmanSidecar(node, { ...getPostmanSidecar(node), auth: { type } }) : node;
}

const AUTH_KINDS = new Set(['http', 'graphql', 'grpc', 'websocket', 'sse', 'mcp']);

/** The protocol block (`http`, `grpc`, …) of an OC item that can hold `auth`. */
export function authHolder(ocItem: unknown): Record<string, unknown> | undefined {
  const kind = isRecord(ocItem) && isRecord(ocItem.info) ? ocItem.info.type : undefined;
  if (typeof kind !== 'string' || !AUTH_KINDS.has(kind)) return undefined;
  const block = (ocItem as Record<string, unknown>)[kind];
  return isRecord(block) ? block : undefined;
}

/** Add what `item`'s unset auth means to its freshly built `ocItem`; returns `ocItem`. */
export function withUnsetAuth(item: object, ocItem: unknown): unknown {
  const holder = authHolder(ocItem);
  const auth = holder && holder.auth === undefined ? unsetAuthToOC(item) : undefined;
  if (holder && auth) holder.auth = auth;
  return ocItem;
}
