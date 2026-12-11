/**
 * Where an agent edit would send the user's credentials (pure). In
 * "auto-approve edits" mode an edit runs without a card, so an edit that
 * points a credentialed request at a new origin, or places a request under
 * folder/collection auth, must still be asked (review #8): the next send
 * would carry those credentials there.
 */

import { isConfiguredAuth } from '@/features/auth/lib/authInheritance';
import type { AuthConfig, Collection, CollectionItem } from '@/types';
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
