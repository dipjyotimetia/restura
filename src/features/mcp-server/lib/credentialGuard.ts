/**
 * Where an agent edit would send the user's credentials (pure). In
 * "auto-approve edits" mode an edit runs without a card, so an edit that
 * points a credentialed request at a new origin, or places a request under
 * folder/collection auth, must still be asked (review #8): the next send
 * would carry those credentials there.
 */

import { isConfiguredAuth, isNoAuth, storedAuth } from '@shared/auth/inheritance';
import { CREDENTIAL_HEADER_NAMES } from '@shared/protocol/credential-header-names';
import { isMcpOAuthFlow } from '@shared/protocol/mcp-auth';
import { expandVariablesInOrder } from '@shared/variables/resolver';
import { renewableLogin } from '@/features/auth/lib/loginSessions';
import { buildValueMap } from '@/lib/shared/variableScopes';
import type {
  AuthConfig,
  Collection,
  CollectionItem,
  Environment,
  KeyValue,
  ScopedVariable,
} from '@/types';
import { type CardText, cardOrigin, line } from './cardText';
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

/**
 * The auth `node` is sent with (a request item) or hands down (a collection or
 * folder): its own, else `inherited`, but nothing when it is set to "No Auth".
 */
export function effectiveAuth(
  node: object,
  inherited: AuthConfig | undefined
): AuthConfig | undefined {
  const own = storedAuth(node);
  if (isConfiguredAuth(own)) return own;
  return isNoAuth(node) ? undefined : inherited;
}

/** The auth a request placed directly in `folderId` (or the root) would inherit. */
export function authAt(
  collection: Collection,
  folderId: string | undefined
): AuthConfig | undefined {
  const root = effectiveAuth(collection, undefined);
  if (folderId === undefined) return root;
  const folder = locateItem([collection], folderId)?.item;
  const chain: CollectionItem[] = [
    ...(ancestorFolders(collection.items, folderId) ?? []),
    ...(folder ? [folder] : []),
  ];
  return chain.reduce<AuthConfig | undefined>((above, node) => effectiveAuth(node, above), root);
}

/** Any request in this subtree that would pick up inherited auth (own auth unset). */
export function subtreeInheritsAuth(item: CollectionItem): boolean {
  // Its own auth, or "No Auth", holds for it and all below, wherever it is moved.
  if (isConfiguredAuth(storedAuth(item)) || isNoAuth(item)) return false;
  return item.type === 'request' || (item.items ?? []).some(subtreeInheritsAuth);
}

/** The host of `origin`, as a card names it. */
const hostOf = (origin: string): CardText => (origin ? cardOrigin(origin) : line`(no host)`);

/** Card line naming the credentials a send would carry. */
export function credentialLine(auth: AuthConfig, origin: string): CardText {
  return line`Sends ${auth.type} credentials to ${hostOf(origin)}`;
}

/**
 * The login servers a send with this (effective) auth can contact before the
 * request itself: the token URL it renews an expired login at (`renews`), and
 * the issuer of an MCP sign-in, which is empty when the MCP server names it.
 */
export function loginServers(
  auth: AuthConfig,
  requestType: string
): Array<{ url: string; renews: boolean }> {
  const login = renewableLogin(auth);
  return [
    ...(login ? [{ url: login.tokenUrl, renews: true }] : []),
    ...(requestType === 'mcp' && isMcpOAuthFlow(auth)
      ? [{ url: auth.oauth2?.issuer ?? '', renews: false }]
      : []),
  ];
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

/** Somewhere the send of a saved request carries credentials to: its URL, or a login server. */
export interface CredentialedRequest {
  collectionId: string;
  name: string;
  url: string;
  /** What the send carries, phrased for a card line. */
  carries: string;
  /** The collection's variables: a send resolves the URL with them too. */
  collectionVariables: readonly ScopedVariable[];
  /** Ancestor folders' variables, outermost first. */
  folderVariables: readonly (readonly ScopedVariable[])[];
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

/**
 * Card lines for an edit that sends credentials somewhere they did not go
 * before: a new origin for a request with (inherited) auth or a credential
 * header, or auth it did not send yet. Empty when there is nothing to ask.
 */
export function redirectedCredentialLines(
  before: { auth: AuthConfig | undefined; url: string | undefined },
  after: { auth: AuthConfig | undefined; url: string | undefined; request: unknown }
): CardText[] {
  const origin = urlOriginKey(after.url);
  const moves = urlOriginKey(before.url) !== origin;
  const header = moves ? credentialHeader(after.request) : undefined;
  const changesAuth = JSON.stringify(before.auth) !== JSON.stringify(after.auth);
  return [
    ...(after.auth && (moves || changesAuth) ? [credentialLine(after.auth, origin)] : []),
    ...(header ? [line`Sends the ${header} header to ${hostOf(origin)}`] : []),
  ];
}

/** Every place the next send of a request in `collections` would carry credentials to. */
export function credentialedRequests(collections: readonly Collection[]): CredentialedRequest[] {
  const found: CredentialedRequest[] = [];
  for (const collection of collections) {
    const walk = (
      items: readonly CollectionItem[],
      inherited: AuthConfig | undefined,
      folderVariables: readonly (readonly ScopedVariable[])[]
    ) => {
      for (const item of items) {
        if (item.type !== 'request') {
          walk(
            item.items ?? [],
            effectiveAuth(item, inherited),
            item.variables ? [...folderVariables, item.variables] : folderVariables
          );
          continue;
        }
        const request = item.request as { type?: string; url?: unknown } | undefined;
        if (typeof request?.url !== 'string') continue;
        const auth = effectiveAuth(item, inherited);
        const header = auth ? undefined : credentialHeader(request);
        if (!auth && !header) continue;
        const add = (url: string, carries: string) =>
          found.push({
            collectionId: collection.id,
            name: item.name,
            url,
            carries,
            collectionVariables: collection.variables ?? [],
            folderVariables,
          });
        add(request.url, auth ? `${auth.type} credentials` : `the ${header} header`);
        if (auth?.type !== 'oauth2') continue;
        // The token URL also where only the user can renew the login: the client secret goes there.
        const logins = loginServers(auth, request.type ?? '').map(({ url }) => url);
        for (const url of new Set([...logins, auth.oauth2?.tokenUrl])) {
          if (url) add(url, 'its OAuth 2.0 login');
        }
      }
    };
    walk(collection.items, effectiveAuth(collection, undefined), []);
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

/** Enabled, non-secret rows: secret values stay unresolved so they never reach a card. */
function plainRows(rows: readonly ScopedVariable[] | undefined): KeyValue[] {
  return (rows ?? []).filter(
    (v) => v.enabled && v.key?.trim() && v.secret !== true && v.secretRef === undefined
  );
}

/**
 * The values a request's URL resolves with on its next send, in send order
 * (globals < environment < collection < folders, as `buildValueMap`). An
 * environment value can reach the URL through a collection or folder variable
 * (`baseUrl = https://{{host}}`), so every scope a send uses is included.
 */
function urlEntries(
  chain: readonly Environment[],
  request: CredentialedRequest,
  globals: Record<string, string> | undefined
): Array<readonly [string, string]> {
  const scoped = chain.filter(
    (e) => e.collectionId === undefined || e.collectionId === request.collectionId
  );
  const [baseEnvironment, subEnvironment] = scoped;
  return Object.entries(
    buildValueMap({
      globals,
      baseEnvironment: plainRows(baseEnvironment?.variables),
      subEnvironment: plainRows(subEnvironment?.variables),
      collection: plainRows(request.collectionVariables),
      folders: request.folderVariables.map((rows) => plainRows(rows)),
    })
  );
}

/** Nested references (`{{baseUrl}}` → `https://{{host}}`) need more than one pass. */
const MAX_EXPANSION_PASSES = 8;

function resolveUrl(url: string, entries: Array<readonly [string, string]>): string {
  let current = url;
  for (let pass = 0; pass < MAX_EXPANSION_PASSES && current.includes('{{'); pass++) {
    const next = expandVariablesInOrder(current, entries);
    if (next === current) break;
    current = next;
  }
  return current;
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
  after: EnvironmentState,
  globals?: Record<string, string>
): CardText[] {
  const beforeChain = activeChain(before);
  const afterChain = activeChain(after);
  const lines: CardText[] = [];
  for (const request of credentialedRequests(collections)) {
    if (!request.url.includes('{{')) continue;
    const resolved = (chain: Environment[]) =>
      urlOriginKey(resolveUrl(request.url, urlEntries(chain, request, globals)));
    const origin = resolved(afterChain);
    if (resolved(beforeChain) === origin) continue;
    lines.push(line`“${request.name}”: Sends ${request.carries} to ${hostOf(origin)}`);
  }
  return lines.length > MAX_MOVED_LINES
    ? [
        ...lines.slice(0, MAX_MOVED_LINES),
        line`…and ${lines.length - MAX_MOVED_LINES} more credential(s)`,
      ]
    : lines;
}
