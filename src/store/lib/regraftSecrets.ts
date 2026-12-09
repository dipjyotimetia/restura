import { redactCollectionSecrets } from '@shared/secrets/collection-redaction';
import type { Collection } from '@/types';

/**
 * Folder sync (ADR 0047): the in-memory merge comes back from main built from
 * redacted content, so inline secrets that only exist in the renderer (an
 * unsaved bearer token, an Authorization header) are blank in it. Put them
 * back here, in the renderer, so plaintext never crosses IPC or reaches disk.
 *
 * Every slot `redactCollectionSecrets` blanks in the local collection is
 * located in the merged one by the same path (array elements with an `id` are
 * matched by id). A slot is restored only while it still holds the redacted
 * value. If a slot cannot be matched, or the other side changed it, the result
 * is null and the caller must fall back to the keep-local / load-disk choice
 * instead of adopting a merge that would silently drop a secret. Items deleted
 * on the other side drop their secrets with them.
 *
 * Ids alone are not identity: `reconcileCollectionIds` hands a renamed row or a
 * replaced request the old id by position. So every array element on the path
 * must also keep its identity (item type, name, request URL origin, row key),
 * and the result must redact to exactly the merged collection; a value grafted
 * under a key that redaction does not blank would otherwise be saved in
 * plaintext or sent to another host.
 */
type Segment = string | { id?: string; index: number; identity: string };

interface SecretSlot {
  path: Segment[];
  local: unknown;
  redacted: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function originOf(url: unknown): unknown {
  if (typeof url !== 'string') return url ?? null;
  try {
    const origin = new URL(url).origin;
    if (origin !== 'null') return origin;
  } catch {
    // Templated (`{{baseUrl}}/users`) or relative: compare the leading host part.
  }
  return /^([^/]*\/\/[^/]*|[^/]*)/.exec(url)?.[1] ?? url;
}

/** What makes an array element "the same one" beyond its (possibly reassigned) id. */
function identityOf(element: unknown): string {
  if (!isRecord(element)) return JSON.stringify(typeof element);
  const request = isRecord(element.request) ? element.request : undefined;
  return JSON.stringify([
    element.type ?? null,
    element.name ?? null,
    element.key ?? null,
    originOf(request ? request.url : element.url),
  ]);
}

function collect(local: unknown, redacted: unknown, path: Segment[], out: SecretSlot[]): void {
  if (Array.isArray(local)) {
    const other = Array.isArray(redacted) ? redacted : [];
    local.forEach((element, index) => {
      const id = isRecord(element) && typeof element.id === 'string' ? element.id : undefined;
      const key: Segment = { id, index, identity: identityOf(element) };
      collect(element, other[index], [...path, key], out);
    });
    return;
  }
  if (isRecord(local)) {
    const other = isRecord(redacted) ? redacted : {};
    for (const [key, value] of Object.entries(local)) {
      // The `_oc` provenance bag is redacted on every save anyway; the typed fields send.
      if (key === '_oc') continue;
      collect(value, other[key], [...path, key], out);
    }
    return;
  }
  if (local !== redacted) out.push({ path, local, redacted });
}

const ITEM_MISSING = Symbol('item-missing');
const SLOT_MISSING = Symbol('slot-missing');

function step(container: unknown, segment: Segment, previous: Segment | undefined): unknown {
  if (typeof segment === 'object') {
    if (!Array.isArray(container)) return SLOT_MISSING;
    const found =
      segment.id === undefined
        ? container[segment.index]
        : container.find((element) => isRecord(element) && element.id === segment.id);
    if (found === undefined) {
      return previous === 'items' && segment.id !== undefined ? ITEM_MISSING : SLOT_MISSING;
    }
    // Same id but another request, header or variable: never graft onto it.
    return identityOf(found) === segment.identity ? found : SLOT_MISSING;
  }
  if (isRecord(container)) {
    return segment in container ? container[segment] : SLOT_MISSING;
  }
  return SLOT_MISSING;
}

export function regraftLocalSecrets(local: Collection, merged: Collection): Collection | null {
  const slots: SecretSlot[] = [];
  collect(local, redactCollectionSecrets(local), [], slots);
  const result = structuredClone(merged);
  for (const slot of slots) {
    let parent: unknown = result;
    let missing: symbol | null = null;
    for (let i = 0; i < slot.path.length - 1; i += 1) {
      parent = step(parent, slot.path[i] as Segment, slot.path[i - 1]);
      if (parent === ITEM_MISSING || parent === SLOT_MISSING) {
        missing = parent;
        break;
      }
    }
    if (missing === ITEM_MISSING) continue;
    if (missing === SLOT_MISSING) return null;
    const last = slot.path.at(-1) as Segment;
    const current = step(parent, last, slot.path.at(-2));
    if (current === slot.local) continue;
    if (current !== slot.redacted || typeof last === 'object') return null;
    if (isRecord(parent)) parent[last] = slot.local;
    else return null;
  }
  // Every grafted value must sit where redaction blanks it again on save.
  const same =
    JSON.stringify(redactCollectionSecrets(result)) ===
    JSON.stringify(redactCollectionSecrets(merged));
  return same ? result : null;
}
