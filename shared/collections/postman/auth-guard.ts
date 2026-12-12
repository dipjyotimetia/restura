import { isConfiguredAuth } from '../../auth/inheritance';
import type { AuthConfig, Collection, CollectionItem } from '../../types';
import { getPostmanSidecar, type PostmanSidecar } from './sidecar';

/**
 * THE Postman send guard (#1228, #1232), shared by every send path: the CLI
 * loader, the app's single send (`executeRequest`) and its collection runner
 * (`flattenRunnables`).
 *
 * Restura's `{ type: 'none' }` means *inherit*, so two imported Postman
 * shapes would otherwise pick up a credential at send time that Postman
 * itself would never send:
 *  - an explicit Postman `noauth` (marked `_postman.noauth`) on the request,
 *    or on the nearest auth-bearing container, below a configured auth;
 *  - an unsupported Postman auth (hawk, jwt, edgegrid, …) on the request or
 *    on its nearest auth-bearing container, imported as `none`.
 * Such a request is refused (never sent), with a reason naming the source.
 * A `noauth` request with no configured auth above it is sendable: there is
 * nothing to leak.
 */

/**
 * The OpenCollection auth type of a WebSocket item whose typed auth is unset
 * while its verbatim `_oc` bag holds a configured `websocket.auth`: an item
 * imported before WebSocket auth was modelled (#894), or a type Restura can't
 * map. Without this it would silently inherit its folder's auth instead.
 */
function ocWebSocketAuthType(node: object): string | undefined {
  const n = node as { _oc?: unknown; request?: { type?: string; auth?: AuthConfig } };
  if (n.request?.type !== 'websocket' || isConfiguredAuth(n.request.auth)) return undefined;
  const oc = n._oc as { websocket?: { auth?: unknown } } | undefined;
  const auth = oc && typeof oc === 'object' ? oc.websocket?.auth : undefined;
  const type = auth && typeof auth === 'object' ? (auth as { type?: unknown }).type : undefined;
  return typeof type === 'string' && type !== '' && type !== 'none' && type !== 'inherit'
    ? type
    : undefined;
}

/**
 * THE predicate for "this node's Postman auth could not be imported"
 * (#1202; also used by the CLI runner and the #1201 exporter — keep the name
 * and signature stable).
 *
 * `node` is an imported collection, folder or request item (or any object
 * with `auth` / `request.auth` and a `_postman` sidecar). Returns the Postman
 * auth type (e.g. `"hawk"`) when the node carries a `_postman.auth` sidecar
 * that is NOT bag-only (bag-only = broker presets / placeholders, whose auth
 * never had a typed model; a WebSocket item's bag-only auth predates its typed
 * auth and does count) and its own auth is not configured — i.e. the
 * unsupported type was imported as `none`. Approximated types (OAuth2
 * implicit, OAuth1 RSA, …) also keep a sidecar but map to a configured auth,
 * so they return `undefined`. Never returns credential values.
 */
export function hasUnsupportedPostmanAuth(node: object): string | undefined {
  const sidecar = getPostmanSidecar(node);
  const oc = ocWebSocketAuthType(node);
  if (oc) return `opencollection:${oc}`;
  const n = node as { auth?: AuthConfig; request?: { auth?: AuthConfig; type?: string } };
  // A WebSocket item imported before it had typed auth (#894) kept its Postman
  // auth bag-only: it now inherits folder auth, so its own is unsupported, not ignored.
  const bagOnlyIgnored = sidecar?.authBagOnly && n.request?.type !== 'websocket';
  if (!sidecar?.auth || bagOnlyIgnored) return undefined;
  const own = n.request && typeof n.request === 'object' ? n.request.auth : n.auth;
  if (isConfiguredAuth(own)) return undefined;
  const type =
    sidecar.auth && typeof sidecar.auth === 'object'
      ? (sidecar.auth as { type?: unknown }).type
      : undefined;
  // Postman `inherit` / `noauth` kept bag-only means "use the folder's auth".
  if (sidecar.authBagOnly && (type === 'inherit' || type === 'noauth' || type === 'none')) {
    return undefined;
  }
  return typeof type === 'string' && type !== '' ? type : 'unknown';
}

/** What a container hands its children while walking the tree. */
export interface PostmanAuthGuard {
  /** The nearest auth-bearing container is an unsupported Postman auth. */
  unsupported?: { type: string; owner: string };
  /** The nearest auth-bearing container is an explicit Postman `noauth`. */
  noauth?: { owner: string; origin?: NoauthOrigin };
  /** The nearest container with a configured auth (what Restura would substitute). */
  configured?: { owner: string };
}

function hasNoauthMarker(node: object): boolean {
  return getPostmanSidecar(node)?.noauth === true;
}

type NoauthOrigin = NonNullable<PostmanSidecar['noauthOrigin']>;

/** `{ origin }` when a non-Postman importer set the explicit-noauth marker. */
function noauthOriginOf(node: object): { origin?: NoauthOrigin } {
  const origin = getPostmanSidecar(node)?.noauthOrigin;
  return origin ? { origin } : {};
}

const ORIGIN_LABEL: Record<NoauthOrigin, string> = {
  hoppscotch: 'Hoppscotch',
  bruno: 'Bruno',
  insomnia: 'Insomnia',
};

/** Tool label + bare type for an unsupported type; importers namespace theirs (`bruno:x`). */
function sourceOfType(type: string): { label: string; type: string } {
  if (type.startsWith('opencollection:')) {
    return { label: 'OpenCollection', type: type.slice('opencollection:'.length) };
  }
  for (const origin of Object.keys(ORIGIN_LABEL) as NoauthOrigin[]) {
    const prefix = `${origin}:`;
    if (type.startsWith(prefix) && type.length > prefix.length) {
      return { label: ORIGIN_LABEL[origin], type: type.slice(prefix.length) };
    }
  }
  return { label: 'Postman', type };
}

/** The guard a container (collection / folder) hands its children. */
export function nextPostmanAuthGuard(
  guard: PostmanAuthGuard,
  node: Collection | CollectionItem,
  name: string = node.name
): PostmanAuthGuard {
  const configured = guard.configured ? { configured: guard.configured } : {};
  const type = hasUnsupportedPostmanAuth(node);
  if (type) return { unsupported: { type, owner: name }, ...configured };
  if (isConfiguredAuth((node as { auth?: AuthConfig }).auth))
    return { configured: { owner: name } };
  if (hasNoauthMarker(node))
    return { noauth: { owner: name, ...noauthOriginOf(node) }, ...configured };
  return guard;
}

/** Why a request must not be sent, as a machine-readable cause. */
export type PostmanAuthBlock =
  | { kind: 'unsupported'; type: string; owner?: string }
  | { kind: 'noauth'; source: string; owner?: string; origin?: NoauthOrigin };

/**
 * Why `item` must not be sent, or `undefined`. `ownAuth` overrides the
 * item's stored auth (a tab's live auth at send time).
 */
export function postmanAuthBlock(
  item: CollectionItem,
  guard: PostmanAuthGuard,
  ownAuth: AuthConfig | undefined = (item.request as { auth?: AuthConfig } | undefined)?.auth
): PostmanAuthBlock | undefined {
  if (isConfiguredAuth(ownAuth)) return undefined;
  const own = hasUnsupportedPostmanAuth(item);
  if (own) return { kind: 'unsupported', type: own };
  // Fail-safe: any request without its own configured auth below an
  // unsupported container is refused (an explicit `noauth` one included).
  if (guard.unsupported) {
    return { kind: 'unsupported', type: guard.unsupported.type, owner: guard.unsupported.owner };
  }
  if (!guard.configured) return undefined;
  if (hasNoauthMarker(item)) {
    return { kind: 'noauth', source: guard.configured.owner, ...noauthOriginOf(item) };
  }
  if (guard.noauth) {
    const { owner, origin } = guard.noauth;
    return { kind: 'noauth', source: guard.configured.owner, owner, ...(origin ? { origin } : {}) };
  }
  return undefined;
}

/** The user-facing reason for a block; `sender` names who refuses ("the CLI", "Restura"). */
export function describePostmanAuthBlock(block: PostmanAuthBlock, sender: string): string {
  const from = block.owner ? ` (inherited from "${block.owner}")` : '';
  if (block.kind === 'unsupported') {
    const { label, type } = sourceOfType(block.type);
    return (
      `not sent: ${label} auth type "${type}"${from} is not supported by Restura (imported as no auth); ` +
      `${sender} will not send it unauthenticated. Configure a supported auth or exclude the request.`
    );
  }
  const label = block.origin ? ORIGIN_LABEL[block.origin] : 'Postman';
  return (
    `not sent: ${label} auth is "No Auth"${from}, but Restura would substitute the auth of "${block.source}"; ` +
    `${sender} will not send a credential ${label} would not send. Configure this request's auth or exclude the request.`
  );
}

/** {@link postmanAuthBlock} + {@link describePostmanAuthBlock}. */
export function postmanBlockedReason(
  item: CollectionItem,
  guard: PostmanAuthGuard,
  sender: string,
  ownAuth?: AuthConfig
): string | undefined {
  const block =
    ownAuth === undefined ? postmanAuthBlock(item, guard) : postmanAuthBlock(item, guard, ownAuth);
  return block ? describePostmanAuthBlock(block, sender) : undefined;
}

/**
 * Tree-walk form for single sends: the reason the request whose
 * `request.id` is `requestId` must not be sent from `collection`, or
 * `undefined` (also when the request is not in the collection).
 */
export function postmanBlockedReasonFor(
  collection: Collection,
  requestId: string,
  sender: string,
  ownAuth?: AuthConfig
): string | undefined {
  const visit = (items: CollectionItem[], guard: PostmanAuthGuard): string | null => {
    for (const item of items) {
      if (item.type === 'request' && item.request?.id === requestId) {
        return postmanBlockedReason(item, guard, sender, ownAuth) ?? '';
      }
      if (item.items) {
        const found = visit(item.items, nextPostmanAuthGuard(guard, item));
        if (found !== null) return found;
      }
    }
    return null;
  };
  const reason = visit(collection.items ?? [], nextPostmanAuthGuard({}, collection));
  return reason ? reason : undefined;
}

/**
 * The part of a node's `_postman` sidecar the send guard depends on: the
 * explicit-`noauth` marker and the TYPE of an unsupported auth (never its
 * credentials). The store keeps these when it strips a stale bag from an
 * ANCESTOR of an edited node, so editing one request cannot silently
 * re-enable inheritance for its siblings. Returns `undefined` when the node
 * carries neither (or its own auth is now configured).
 */
export function postmanGuardMarkers(node: object): PostmanSidecar | undefined {
  const sidecar = getPostmanSidecar(node);
  // An OpenCollection WebSocket item's unsupported auth lives in `_oc`, not in
  // a sidecar: keep it as a marker too, or the first edit drops the refusal.
  const unsupported = hasUnsupportedPostmanAuth(node);
  if (!sidecar && !unsupported) return undefined;
  const configured = isConfiguredAuth(
    (node as { auth?: AuthConfig; request?: { auth?: AuthConfig } }).request?.auth ??
      (node as { auth?: AuthConfig }).auth
  );
  const markers: PostmanSidecar = {
    ...(unsupported ? { auth: { type: unsupported } } : {}),
    ...(sidecar?.noauth === true && !configured
      ? {
          noauth: true as const,
          ...(sidecar?.noauthOrigin ? { noauthOrigin: sidecar.noauthOrigin } : {}),
        }
      : {}),
  };
  return Object.keys(markers).length > 0 ? markers : undefined;
}
