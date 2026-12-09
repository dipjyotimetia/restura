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
 */
type Segment = string | number | { id: string };

interface SecretSlot {
  path: Segment[];
  local: unknown;
  redacted: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function collect(local: unknown, redacted: unknown, path: Segment[], out: SecretSlot[]): void {
  if (Array.isArray(local)) {
    const other = Array.isArray(redacted) ? redacted : [];
    local.forEach((element, index) => {
      const key: Segment =
        isRecord(element) && typeof element.id === 'string' ? { id: element.id } : index;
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
    const found = container.find((element) => isRecord(element) && element.id === segment.id);
    if (found !== undefined) return found;
    return previous === 'items' ? ITEM_MISSING : SLOT_MISSING;
  }
  if (Array.isArray(container) && typeof segment === 'number') return container[segment];
  if (isRecord(container) && typeof segment === 'string') {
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
    if (Array.isArray(parent) && typeof last === 'number') parent[last] = slot.local;
    else if (isRecord(parent) && typeof last === 'string') parent[last] = slot.local;
    else return null;
  }
  return result;
}
