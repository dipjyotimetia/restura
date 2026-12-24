import { getPostmanSidecar } from '../collections/postman/sidecar';
import type { AuthConfig, Collection, CollectionItem, Request } from '../types';

export type ConfiguredAuth = AuthConfig & { type: Exclude<AuthConfig['type'], 'none'> };

/**
 * The inheritance predicate: an auth block participates in folder/collection
 * inheritance only when it's actually configured — `type: 'none'` (or absent)
 * never masks an ancestor's auth. Every place that walks the tree (runner
 * threading in `flattenRunnables`, `findInheritedAuth`, the Postman importer)
 * consumes this so Postman's nearest-ancestor-wins semantics stay in one spot.
 * Deliberately sending no auth is {@link isNoAuth}.
 */
export function isConfiguredAuth(auth: AuthConfig | undefined): auth is ConfiguredAuth {
  return auth !== undefined && auth.type !== 'none';
}

/** "No Auth": sends no credential and takes none from the folders above. */
export const NO_AUTH: Readonly<AuthConfig> = Object.freeze({ type: 'none', inherit: false });

/** The auth stored on a collection, a folder or a request item. */
export function storedAuth(node: object): AuthConfig | undefined {
  const n = node as { auth?: AuthConfig; request?: { auth?: AuthConfig } };
  return n.request && typeof n.request === 'object' ? n.request.auth : n.auth;
}

/**
 * Whether `node` (collection, folder or request item) is set to "No Auth",
 * by the user (`inherit: false`) or by an import (`_postman.noauth`). `ownAuth`
 * is the live auth of an open tab; one that says nothing follows the saved item.
 */
export function isNoAuth(node: object, ownAuth: AuthConfig | undefined = storedAuth(node)) {
  if (isConfiguredAuth(ownAuth)) return false;
  const inherit = ownAuth?.inherit ?? storedAuth(node)?.inherit;
  return inherit === undefined ? getPostmanSidecar(node)?.noauth === true : !inherit;
}

export function resolveEffectiveAuth(
  requestAuth: AuthConfig,
  inheritedAuth?: AuthConfig
): AuthConfig {
  if (requestAuth.type && requestAuth.type !== 'none') return requestAuth;
  if (requestAuth.inherit === false) return requestAuth;
  return inheritedAuth ?? requestAuth;
}

/** Inherited auth plus where it came from — `sourceName` feeds UI hints. */
export interface InheritedAuth {
  auth: AuthConfig;
  /** Name of the folder (or collection) providing the auth. */
  sourceName: string;
}

/** What the folders above a request offer it, and whether it takes that. */
export interface AuthPlacement {
  /** The saved item. */
  item: CollectionItem;
  /** Nearest configured auth above. */
  above?: InheritedAuth;
  /** The folder set to "No Auth" that keeps anything above it away. */
  noAuthFolder?: string;
  /** The request itself is set to "No Auth", so it takes none of it. */
  noAuth: boolean;
}

type Above = Pick<AuthPlacement, 'above' | 'noAuthFolder'>;

function handDown(node: Collection | CollectionItem, above: Above): Above {
  if (isConfiguredAuth(node.auth)) return { above: { auth: node.auth, sourceName: node.name } };
  // With nothing configured above it, a "No Auth" folder keeps nothing away.
  return isNoAuth(node) && above.above ? { noAuthFolder: node.name } : above;
}

/**
 * Where the request with this `request.id` stands in `collection`, or
 * `undefined` when it is not in it. `ownAuth` is a tab's live auth.
 */
export function findAuthPlacement(
  collection: Collection,
  requestId: string,
  ownAuth?: AuthConfig
): AuthPlacement | undefined {
  const visit = (items: CollectionItem[], above: Above): AuthPlacement | undefined => {
    for (const item of items) {
      if (item.type === 'request' && item.request?.id === requestId) {
        return { ...above, item, noAuth: isNoAuth(item, ownAuth) };
      }
      const found = item.items && visit(item.items, handDown(item, above));
      if (found) return found;
    }
    return undefined;
  };
  return visit(collection.items, handDown(collection, {}));
}

/**
 * Resolve the auth a request inherits when its own auth is 'none' — the
 * nearest ancestor folder's auth, falling back to the collection-level auth
 * (Postman folder-auth semantics) — along with the providing node's name.
 *
 * Returns undefined when the request isn't in this collection, when no
 * ancestor has a configured auth, OR when "No Auth" on the request or on a
 * folder in between keeps that auth away.
 *
 * Note: the collection runner does NOT call this — `flattenRunnables` threads
 * the same rule in its single tree pass. This per-request lookup serves
 * single sends (see `resolveInheritedAuthFor`).
 */
export function findInheritedAuthWithSource(
  collection: Collection,
  requestId: string,
  ownAuth?: AuthConfig
): InheritedAuth | undefined {
  const placement = findAuthPlacement(collection, requestId, ownAuth);
  return placement?.noAuth ? undefined : placement?.above;
}

/** Auth-only variant of `findInheritedAuthWithSource` (legacy shape). */
export function findInheritedAuth(
  collection: Collection,
  requestId: string
): AuthConfig | undefined {
  return findInheritedAuthWithSource(collection, requestId)?.auth;
}

export function withEffectiveAuth<T extends Request>(request: T, inheritedAuth?: AuthConfig): T {
  return {
    ...request,
    auth: resolveEffectiveAuth(request.auth, inheritedAuth),
  };
}
