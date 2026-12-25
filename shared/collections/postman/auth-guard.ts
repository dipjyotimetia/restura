import { isConfiguredAuth, isNoAuth, storedAuth } from '../../auth/inheritance';
import type { AuthConfig, Collection, CollectionItem } from '../../types';
import { getPostmanSidecar, type PostmanSidecar } from './sidecar';

/**
 * THE send guard for auth Restura cannot sign (#1228, #1232), shared by every
 * send path: the CLI loader, the app's single send (`executeRequest`) and its
 * collection runner (`flattenRunnables`).
 *
 * An unsupported auth (hawk, jwt, edgegrid, …) is imported as `none`, on the
 * request or on its nearest auth-bearing container. The request would then go
 * out with an ancestor's credential or with none, and neither is what the
 * collection says, so it is refused with a reason naming the source.
 *
 * "No Auth" is not refused: the request is sent, and the inheritance walks
 * (`shared/auth/inheritance.ts`) give it no credential from above.
 */

/** The user picked an auth, "No Auth" or "Inherit" over what was imported. */
function choosesAuth(auth: AuthConfig | undefined): boolean {
  return isConfiguredAuth(auth) || auth?.inherit !== undefined;
}

/**
 * The OpenCollection auth type of a WebSocket item whose typed auth is unset
 * while its verbatim `_oc` bag holds a configured `websocket.auth`: an item
 * imported before WebSocket auth was modelled (#894), or a type Restura can't
 * map. Without this it would silently inherit its folder's auth instead.
 */
function ocWebSocketAuthType(node: object): string | undefined {
  const n = node as { _oc?: unknown; request?: { type?: string; auth?: AuthConfig } };
  if (n.request?.type !== 'websocket' || choosesAuth(n.request.auth)) return undefined;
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
  const n = node as { request?: { type?: string } };
  // A WebSocket item imported before it had typed auth (#894) kept its Postman
  // auth bag-only: it now inherits folder auth, so its own is unsupported, not ignored.
  const bagOnlyIgnored = sidecar?.authBagOnly && n.request?.type !== 'websocket';
  if (!sidecar?.auth || bagOnlyIgnored) return undefined;
  if (choosesAuth(storedAuth(node))) return undefined;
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
  /** The nearest container that says anything about auth has an unsupported one. */
  unsupported?: { type: string; owner: string };
}

const ORIGIN_LABEL: Readonly<Record<string, string>> = {
  hoppscotch: 'Hoppscotch',
  bruno: 'Bruno',
  insomnia: 'Insomnia',
  opencollection: 'OpenCollection',
};

const UNREADABLE_FILE = 'unreadable-file:';

/** The "type" for the auth of a folder whose settings file could not be read: it is not known. */
export function unknownAuthType(settingsFile: string): string {
  return `${UNREADABLE_FILE}${settingsFile}`;
}

/** The settings file that could not be read, when that is why the auth of `node` is not known. */
export function unreadSettingsFile(node: object): string | undefined {
  return unreadFileOf(hasUnsupportedPostmanAuth(node) ?? '');
}

function unreadFileOf(type: string): string | undefined {
  return type.startsWith(UNREADABLE_FILE) ? type.slice(UNREADABLE_FILE.length) : undefined;
}

/** Tool label + bare type for an unsupported type; importers namespace theirs (`bruno:x`). */
function sourceOfType(type: string): { label: string; type: string } {
  for (const [origin, label] of Object.entries(ORIGIN_LABEL)) {
    const prefix = `${origin}:`;
    if (type.startsWith(prefix) && type.length > prefix.length) {
      return { label, type: type.slice(prefix.length) };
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
  const type = hasUnsupportedPostmanAuth(node);
  if (type) return { unsupported: { type, owner: name } };
  return isConfiguredAuth((node as { auth?: AuthConfig }).auth) || isNoAuth(node) ? {} : guard;
}

/** Why a request must not be sent, as a machine-readable cause. */
export interface PostmanAuthBlock {
  type: string;
  /** The container it is inherited from; absent when it is the request's own. */
  owner?: string;
}

/**
 * Why `item` must not be sent, or `undefined`. `ownAuth` overrides the
 * item's stored auth (a tab's live auth at send time).
 */
export function postmanAuthBlock(
  item: CollectionItem,
  guard: PostmanAuthGuard,
  ownAuth: AuthConfig | undefined = storedAuth(item)
): PostmanAuthBlock | undefined {
  if (isConfiguredAuth(ownAuth) || isNoAuth(item, ownAuth)) return undefined;
  const own = choosesAuth(ownAuth) ? undefined : hasUnsupportedPostmanAuth(item);
  return own ? { type: own } : guard.unsupported;
}

/** The user-facing reason for a block; `sender` names who refuses ("the CLI", "Restura"). */
export function describePostmanAuthBlock(block: PostmanAuthBlock, sender: string): string {
  const from = block.owner ? ` (inherited from "${block.owner}")` : '';
  const unreadFile = unreadFileOf(block.type);
  if (unreadFile) {
    return (
      `not sent: ${unreadFile} cannot be read, so the auth of the folder "${block.owner ?? ''}" is not ` +
      `known; ${sender} will not send another credential in its place. Fix the file, or choose an ` +
      'auth or "No Auth" for the request.'
    );
  }
  const { label, type } = sourceOfType(block.type);
  return (
    `not sent: ${label} auth type "${type}"${from} is not supported by Restura (imported as no auth); ` +
    `${sender} will not send it unauthenticated. Choose a supported auth or "No Auth", or exclude the request.`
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
 * The part of a node's `_postman` sidecar that sending depends on: the
 * explicit-`noauth` marker and the TYPE of an unsupported auth (never its
 * credentials). The store keeps these when it strips a stale bag from an
 * ANCESTOR of an edited node, so editing one request cannot silently
 * re-enable inheritance for its siblings. Returns `undefined` when the node
 * carries neither (or its own auth has been chosen since).
 */
export function postmanGuardMarkers(node: object): PostmanSidecar | undefined {
  if (choosesAuth(storedAuth(node))) return undefined;
  // An OpenCollection WebSocket item's unsupported auth lives in `_oc`, not in
  // a sidecar: keep it as a marker too, or the first edit drops the refusal.
  const type = hasUnsupportedPostmanAuth(node);
  const markers: PostmanSidecar = {
    ...(type ? { auth: { type } } : {}),
    ...(getPostmanSidecar(node)?.noauth === true ? { noauth: true as const } : {}),
  };
  return Object.keys(markers).length > 0 ? markers : undefined;
}
