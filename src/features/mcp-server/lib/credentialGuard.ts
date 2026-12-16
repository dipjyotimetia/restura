/**
 * Where an agent edit would send the user's credentials (pure). In
 * "auto-approve edits" mode an edit runs without a card, so an edit that
 * points a credentialed request at a new origin, or places a request under
 * folder/collection auth, must still be asked (review #8): the next send
 * would carry those credentials there.
 */

import { CREDENTIAL_HEADER_NAMES } from '@shared/protocol/credential-header-names';
import { expandVariablesInOrder } from '@shared/variables/resolver';
import { isConfiguredAuth } from '@/features/auth/lib/authInheritance';
import type { AuthConfig, Collection, CollectionItem, Environment, ScopedVariable } from '@/types';
import { ancestorFolders, locateItem } from './tree';

/**
 * Scheme + host[:port] of a URL as written, lower-cased and without userinfo.
 * Works on templates too: `{{baseUrl}}/a` and `{{baseUrl}}/b` share an origin,
 * `{{baseUrl}}/a` and `https://other.test/a` do not. Text-based on purpose: a
 * different spelling of the same origin only costs one extra card.
 */
export function urlOriginKey(url: string | undefined): string {
  const raw = (url ?? '').trim();
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(raw);
  const rest = scheme ? raw.slice(scheme[0].length) : raw;
  const authorityEnd = rest.search(/[/?#\\]/);
  const authority = authorityEnd === -1 ? rest : rest.slice(0, authorityEnd);
  const host = authority.slice(authority.lastIndexOf('@') + 1);
  return `${scheme ? `${scheme[1]}://` : ''}${host}`.toLowerCase();
}

/** The auth a request placed directly in `folderId` (or the root) would inherit. */
export function authAt(
  collection: Collection,
  folderId: string | undefined
): AuthConfig | undefined {
  let found = isConfiguredAuth(collection.auth) ? collection.auth : undefined;
  if (folderId === undefined) return found;
  const folder = locateItem([collection], folderId)?.item;
  const chain: CollectionItem[] = [
    ...(ancestorFolders(collection.items, folderId) ?? []),
    ...(folder ? [folder] : []),
  ];
  for (const node of chain) {
    if (isConfiguredAuth(node.auth)) found = node.auth;
  }
  return found;
}

/** A request's own configured auth, else what it inherits; undefined = no credentials. */
export function effectiveAuth(
  own: AuthConfig | undefined,
  inherited: AuthConfig | undefined
): AuthConfig | undefined {
  return isConfiguredAuth(own) ? own : inherited;
}

/** Any request in this subtree that would pick up inherited auth (own auth unset). */
export function subtreeInheritsAuth(item: CollectionItem): boolean {
  if (item.type === 'request') {
    const own = (item.request as { auth?: AuthConfig } | undefined)?.auth;
    return !isConfiguredAuth(own);
  }
  // A folder with its own auth hands that down, whatever it is moved under.
  if (isConfiguredAuth(item.auth)) return false;
  return (item.items ?? []).some(subtreeInheritsAuth);
}

/** Card line naming the credentials a send would carry. */
export function credentialLine(auth: AuthConfig, origin: string): string {
  return `Sends ${auth.type} credentials to ${origin || '(no host)'}`;
}

/** Whether any auth is set anywhere in a collection (collection, folders, requests). */
export function collectionHasAuth(collection: Collection): boolean {
  const walk = (items: CollectionItem[]): boolean =>
    items.some(
      (item) =>
        isConfiguredAuth(item.auth) ||
        isConfiguredAuth((item.request as { auth?: AuthConfig } | undefined)?.auth) ||
        walk(item.items ?? [])
    );
  return isConfiguredAuth(collection.auth) || walk(collection.items);
}

const credentialHeaderNames = new Set(CREDENTIAL_HEADER_NAMES);

/** A saved request whose send carries credentials: effective auth or a credential header. */
export interface CredentialedRequest {
  collectionId: string;
  name: string;
  url: string;
  /** What the send carries, phrased for a card line. */
  carries: string;
}

function credentialHeader(request: unknown): string | undefined {
  const headers = (request as { headers?: unknown } | undefined)?.headers;
  if (!Array.isArray(headers)) return undefined;
  for (const row of headers as Array<{ key?: unknown; enabled?: unknown } | undefined>) {
    if (row?.enabled === false || typeof row?.key !== 'string') continue;
    const key = row.key.trim();
    if (credentialHeaderNames.has(key.toLowerCase())) return key;
  }
  return undefined;
}

/** Every request in `collections` whose next send would carry credentials. */
export function credentialedRequests(collections: readonly Collection[]): CredentialedRequest[] {
  const found: CredentialedRequest[] = [];
  for (const collection of collections) {
    const walk = (items: readonly CollectionItem[], inherited: AuthConfig | undefined) => {
      for (const item of items) {
        if (item.type !== 'request') {
          walk(item.items ?? [], isConfiguredAuth(item.auth) ? item.auth : inherited);
          continue;
        }
        const request = item.request as { auth?: AuthConfig; url?: unknown } | undefined;
        if (typeof request?.url !== 'string') continue;
        const auth = effectiveAuth(request.auth, inherited);
        const header = auth ? undefined : credentialHeader(request);
        if (!auth && !header) continue;
        found.push({
          collectionId: collection.id,
          name: item.name,
          url: request.url,
          carries: auth ? `${auth.type} credentials` : `the ${header} header`,
        });
      }
    };
    walk(collection.items, isConfiguredAuth(collection.auth) ? collection.auth : undefined);
  }
  return found;
}

/** Environments and which one is active: what the user's next Send resolves with. */
export interface EnvironmentState {
  environments: readonly Environment[];
  activeEnvironmentId: string | null;
}

/** The active environment and its base, as `useEnvironmentStore.getActiveEnvironmentChain`. */
function activeChain(state: EnvironmentState): Environment[] {
  const active = state.environments.find((e) => e.id === state.activeEnvironmentId);
  if (!active) return [];
  if (!active.parentId) return [active];
  const parent = state.environments.find((e) => e.id === active.parentId);
  return parent && parent.collectionId === active.collectionId ? [parent, active] : [active];
}

/**
 * The environment entries a request in `collectionId` resolves its URL with, in
 * the store's order (a child's row wins over its base's). Secret rows stay
 * unresolved so their values never reach a card.
 */
function urlEntries(chain: readonly Environment[], collectionId: string) {
  const rows = new Map<string, ScopedVariable>();
  for (const environment of chain) {
    if (environment.collectionId !== undefined && environment.collectionId !== collectionId) {
      continue;
    }
    for (const variable of environment.variables) {
      const key = variable.key?.trim();
      if (variable.enabled && key) rows.set(key, { ...variable, key });
    }
  }
  return [...rows.values()]
    .filter((v) => v.secret !== true && v.secretRef === undefined)
    .map((v) => [v.key, v.value] as const);
}

const MAX_MOVED_LINES = 5;

/**
 * Card lines for credentialed requests whose resolved origin differs between
 * two environment states. An environment edit runs without a card in
 * "auto-approve edits" mode, so one that points a credentialed request at a new
 * origin (`{{baseUrl}}` → attacker) must still be asked. Empty when no
 * credentialed origin moves.
 */
export function movedCredentialLines(
  collections: readonly Collection[],
  before: EnvironmentState,
  after: EnvironmentState
): string[] {
  const beforeChain = activeChain(before);
  const afterChain = activeChain(after);
  const lines: string[] = [];
  for (const request of credentialedRequests(collections)) {
    if (!request.url.includes('{{')) continue;
    const resolved = (chain: Environment[]) =>
      urlOriginKey(expandVariablesInOrder(request.url, urlEntries(chain, request.collectionId)));
    const origin = resolved(afterChain);
    if (resolved(beforeChain) === origin) continue;
    lines.push(`${request.name}: Sends ${request.carries} to ${origin || '(no host)'}`);
  }
  return lines.length > MAX_MOVED_LINES
    ? [...lines.slice(0, MAX_MOVED_LINES), `…and ${lines.length - MAX_MOVED_LINES} more request(s)`]
    : lines;
}
