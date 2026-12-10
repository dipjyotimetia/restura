/**
 * Applying a pulled collection without destroying or misplacing local
 * secrets (ADR 0047).
 *
 * A pulled collection is parsed from redacted layout files: fresh ids, blank
 * inline secrets, no private variables. This module never tries to work out
 * which pulled slot a local secret "belongs" to; that identity guessing put
 * secrets on the wrong request (same-named siblings, renamed items, duplicate
 * header keys, a URL changed to another host). The rule is fail-closed:
 *
 * - Per request item, per folder (its own fields: auth, variables, …) and for
 *   the collection root, compare redact(local) with the pulled node through
 *   the same redaction and layout round trip the push uses. Equal means the
 *   remote did not touch it, so the LOCAL node is kept verbatim: ids, every
 *   secret slot, private variables.
 * - Changed remotely and the local node holds anything redaction would blank:
 *   not applied silently. It is returned as a conflict; the caller offers
 *   "keep local" or "take remote" (which leaves the secret blank). A local
 *   secret is never grafted onto a remotely changed node.
 * - Changed remotely and the local node holds no secrets: the pulled node
 *   wins. It keeps the local id only when type and name pair one-to-one;
 *   ambiguous duplicates keep the pulled (fresh) ids.
 * - Private variables (per machine, never synced) are re-appended to the
 *   variables of a node that takes the remote version.
 *
 * No value, blank or not, is ever copied from local into a pulled node.
 */
import { internalToOC } from '../opencollection/from-internal';
import { collectionToLayoutFiles } from '../opencollection/layout';
import { OC_STALE_KEY, staleFolderBag } from '../opencollection/stale-bag';
import {
  countCollectionInlineSecrets,
  redactCollectionSecrets,
} from '../secrets/collection-redaction';
import type { Collection, CollectionItem } from '../types';
import { layoutFilesToCollection } from './engine-layout';
import { withoutPrivateVariables } from './prepare-collection';

export type ReconcileChoice = 'local' | 'remote';

export interface ReconcileConflict {
  /** Stable for the same pulled collection; key of the `choices` record. */
  id: string;
  /**
   * `removed`: the remote renamed, moved or deleted a node that holds a local
   * secret. `local` keeps the local copy (re-appended where it was);
   * `remote` accepts the removal.
   */
  kind: 'item' | 'folder' | 'collection' | 'removed';
  /** Display name (item or folder name, or the collection name). */
  label: string;
}

/** A node the user took from the remote although it held local secrets. */
export interface BlankedSecrets {
  /** Id of the node in the reconciled collection (the collection id for the root). */
  itemId: string;
  kind: 'item' | 'folder' | 'collection';
  label: string;
  /** Slots now blank, e.g. `auth.basic.password`, `headers[Authorization].value`. */
  fields: string[];
}

export interface ReconcileResult {
  /**
   * The collection to apply. While `conflicts` is non-empty, each conflicted
   * node is its local version; do not apply before every conflict is chosen.
   */
  collection: Collection;
  conflicts: ReconcileConflict[];
  /** Secret slots left blank by a "take remote" choice; tell the user to re-enter them. */
  blanked: BlankedSecrets[];
}

type Rec = Record<string, unknown>;
type Variable = NonNullable<Collection['variables']>[number];

function stripIds(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripIds);
  if (value === null || typeof value !== 'object') return value;
  const out: Rec = {};
  for (const key of Object.keys(value as Rec).sort()) {
    if (key === 'id') continue;
    out[key] = stripIds((value as Rec)[key]);
  }
  return out;
}

let opaque = 0;
/** The pushed form of a one-node collection, ids removed. */
function canonical(root: Collection): string {
  try {
    const files = collectionToLayoutFiles(internalToOC(root));
    return JSON.stringify(stripIds(layoutFilesToCollection(files, 'canonical')));
  } catch {
    // Unserialisable: never equal to anything (fail closed).
    return `\u0000opaque-${++opaque}`;
  }
}

const redacted = (root: Collection) =>
  canonical(withoutPrivateVariables(redactCollectionSecrets(root)));

/** Holds a value the redactor would blank (inline secret in any slot). */
function holdsSecrets(root: Collection): boolean {
  if (countCollectionInlineSecrets(root) > 0) return true;
  const plain = withoutPrivateVariables(root);
  return canonical(plain) !== canonical(redactCollectionSecrets(plain));
}

const shell = (fields: Rec): Collection =>
  ({ id: 'canonical', name: 'canonical', items: [], ...fields }) as unknown as Collection;

/** Drop children from an OpenCollection passthrough bag (`_oc.items`). */
function withoutBagChildren(node: Rec): Rec {
  const bag = node._oc;
  if (bag === null || typeof bag !== 'object' || !('items' in (bag as Rec))) return node;
  return { ...node, _oc: { ...(bag as Rec), items: [] } };
}

/** A folder's own fields: everything but its children. */
function ownFields(item: CollectionItem): CollectionItem {
  const { items: _items, ...own } = item as CollectionItem & { items?: unknown };
  return withoutBagChildren({ ...own, items: [] }) as unknown as CollectionItem;
}

const isFolder = (item: CollectionItem) => item.type === 'folder';
const nodeShell = (item: CollectionItem) =>
  shell({ items: [isFolder(item) ? ownFields(item) : item] });

function privateVariables(variables: Variable[] | undefined): Variable[] {
  return (variables ?? []).filter((v) => v.private);
}

function withPrivate<T extends { variables?: Variable[] }>(pulled: T, local: T): T {
  const mine = privateVariables(local.variables);
  if (mine.length === 0) return pulled;
  return { ...pulled, variables: [...(pulled.variables ?? []), ...mine] };
}

function setRequestId(item: CollectionItem, id: string): CollectionItem {
  const out = { ...item, id } as CollectionItem & { request?: Rec };
  if (out.request && typeof out.request === 'object') out.request = { ...out.request, id };
  return out;
}

/** Leaf paths that redaction changes in `node` (its secret slots). */
function secretFields(node: unknown): string[] {
  const raw = node as Rec;
  const red = redactCollectionSecrets(shell({ items: [raw] })).items[0] as unknown;
  const out: string[] = [];
  const walk = (a: unknown, b: unknown, path: string) => {
    if (Array.isArray(a)) {
      a.forEach((value, i) => {
        const row = value as Rec | null;
        const label =
          row && typeof row === 'object' && typeof (row.key ?? row.name) === 'string'
            ? `[${String(row.key ?? row.name)}]`
            : `.${i}`;
        walk(value, Array.isArray(b) ? b[i] : undefined, `${path}${label}`);
      });
      return;
    }
    if (a !== null && typeof a === 'object' && (a as Rec).kind === 'inline') {
      // An inline SecretRef is one slot, not its `value` field.
      if (JSON.stringify(a) !== JSON.stringify(b)) out.push(path);
      return;
    }
    if (a !== null && typeof a === 'object') {
      for (const key of Object.keys(a as Rec)) {
        if (key === '_oc' || key === 'id') continue;
        const next = b !== null && typeof b === 'object' ? (b as Rec)[key] : undefined;
        walk((a as Rec)[key], next, path ? `${path}.${key}` : key);
      }
      return;
    }
    if (a !== b) out.push(path);
  };
  walk(raw, red, '');
  return out.map((p) => p.replace(/^request\./, ''));
}

class Reconciler {
  readonly conflicts: ReconcileConflict[] = [];
  readonly blanked: BlankedSecrets[] = [];
  private readonly choices: Readonly<Record<string, ReconcileChoice>>;
  constructor(choices: Readonly<Record<string, ReconcileChoice>>) {
    this.choices = choices;
  }

  /** Decide a changed node: returns the version to use. */
  decide<T>(
    id: string,
    kind: ReconcileConflict['kind'],
    label: string,
    localHoldsSecrets: boolean,
    localVersion: T,
    remoteVersion: T
  ): T {
    if (!localHoldsSecrets) return remoteVersion;
    const choice = this.choices[id];
    if (choice === 'remote') {
      if (kind !== 'removed') {
        const node = localVersion as unknown as Rec;
        this.blanked.push({
          itemId: String((remoteVersion as unknown as Rec).id ?? node.id ?? ''),
          kind,
          label,
          // Own slots only: a folder's or the root's children are decided separately.
          fields:
            kind === 'collection'
              ? secretFields({ ...node, items: [] })
              : kind === 'folder'
                ? secretFields(ownFields(node as unknown as CollectionItem))
                : secretFields(node),
        });
      }
      return remoteVersion;
    }
    if (choice !== 'local') this.conflicts.push({ id, kind, label });
    return localVersion;
  }

  items(pulled: CollectionItem[], local: CollectionItem[], parent: string): CollectionItem[] {
    const used = new Set<number>();
    const pairs = new Map<number, { index: number; same: boolean; ambiguous?: boolean }>();
    const localKeys = local.map((item) => redacted(nodeShell(item)));
    // Pass 1: untouched nodes, matched by content (redacted form, no ids).
    pulled.forEach((item, p) => {
      const key = redacted(nodeShell(item));
      const index = local.findIndex(
        (l, i) => !used.has(i) && l.type === item.type && localKeys[i] === key
      );
      if (index === -1) return;
      used.add(index);
      pairs.set(p, { index, same: true });
    });
    // Pass 2: changed nodes, paired only when type + name is one-to-one.
    const count = (list: CollectionItem[], item: CollectionItem, skip: (i: number) => boolean) =>
      list.filter((x, i) => !skip(i) && x.type === item.type && x.name === item.name).length;
    pulled.forEach((item, p) => {
      if (pairs.has(p)) return;
      const remoteDupes = count(pulled, item, (i) => pairs.has(i));
      const localDupes = count(local, item, (i) => used.has(i));
      if (remoteDupes !== 1 || localDupes !== 1) return;
      const index = local.findIndex(
        (l, i) => !used.has(i) && l.type === item.type && l.name === item.name
      );
      used.add(index);
      pairs.set(p, { index, same: false });
    });
    // Pass 3: ambiguous duplicates. Paired by occurrence only to decide whether
    // a local secret is at stake; the remote version keeps its fresh id and
    // nothing moves between the two.
    pulled.forEach((item, p) => {
      if (pairs.has(p)) return;
      const index = local.findIndex(
        (l, i) => !used.has(i) && l.type === item.type && l.name === item.name
      );
      if (index === -1) return;
      used.add(index);
      pairs.set(p, { index, same: false, ambiguous: true });
    });

    const seen = new Map<string, number>();
    const out = pulled.map((item, p) => {
      // Names are escaped so crafted names (containing / # :) cannot collide.
      const base = `${item.type}:${escapeName(item.name)}`;
      const n = seen.get(base) ?? 0;
      seen.set(base, n + 1);
      const path = `${parent}/${base}#${n}`;
      const pair = pairs.get(p);
      const match = pair ? (local[pair.index] as CollectionItem) : undefined;
      const pulledChildren = childrenOf(item);
      if (!match) return this.withChildren(item, pulledChildren, [], path);
      const localChildren = childrenOf(match);
      if (pair?.same) {
        return isFolder(item)
          ? this.withChildren(match, pulledChildren, localChildren, path)
          : match;
      }
      const remote = pair?.ambiguous ? item : withPrivate(setRequestId(item, match.id), match);
      // An ambiguous twin pairing takes the pulled node as is (no withPrivate),
      // so the match's own private variables would be dropped silently.
      const localHoldsSecrets =
        holdsSecrets(nodeShell(match)) || (pair?.ambiguous === true && ownPrivateVariables(match));
      const chosen = this.decide(
        path,
        isFolder(item) ? 'folder' : 'item',
        item.name,
        localHoldsSecrets,
        match,
        remote
      );
      return this.withChildren(chosen, pulledChildren, localChildren, path);
    });

    // Local nodes the remote renamed, moved or removed: dropping one that
    // holds a secret needs a decision (keep the local copy / accept removal).
    const gone = new Map<string, number>();
    local.forEach((node, i) => {
      if (used.has(i)) return;
      const base = `${node.type}:${escapeName(node.name)}`;
      const n = gone.get(base) ?? 0;
      gone.set(base, n + 1);
      // Private variables never sync, so the remote cannot bring them back:
      // dropping a node that holds one needs a decision as much as a secret.
      if (!holdsSecrets(shell({ items: [node] })) && !hasPrivateVariables(node)) return;
      const keep = this.decide(
        `${parent}/removed:${base}#${n}`,
        'removed',
        node.name,
        true,
        true,
        false
      );
      if (keep) out.push(node);
    });
    return out;
  }

  /**
   * Reconciles `node`'s children (a folder) and stales its `_oc` bag unless
   * the result is exactly the child objects that bag was cached with: a
   * stale bag would make the exporter re-emit the old subtree, and the next
   * sync would revert the peer's change.
   */
  private withChildren(
    node: CollectionItem,
    pulledChildren: CollectionItem[],
    localChildren: CollectionItem[],
    path: string
  ): CollectionItem {
    if (!isFolder(node)) return node;
    const kids = this.items(pulledChildren, localChildren, path);
    const own = childrenOf(node);
    const unchanged = kids.length === own.length && kids.every((kid, i) => kid === own[i]);
    const next = { ...node, items: kids } as CollectionItem & Rec;
    if (unchanged) return node;
    if (next._oc === undefined) return next;
    const stale = staleFolderBag(next._oc);
    if (stale) return { ...next, _oc: stale, [OC_STALE_KEY]: true } as unknown as CollectionItem;
    const { _oc: _dropped, ...rest } = next;
    return rest as unknown as CollectionItem;
  }
}

/** Lone UTF-16 surrogates, which encodeURIComponent rejects with a URIError. */
const LONE_SURROGATE = /([\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF])/;

/**
 * Escapes a name for a conflict-id path segment so `/`, `#` and `:` cannot
 * collide, without throwing: a lone surrogate becomes `%uXXXX`, which no
 * escaped name can produce (encodeURIComponent turns a literal `%` into `%25`).
 */
function escapeName(name: string): string {
  return name
    .split(LONE_SURROGATE)
    .map((part, i) =>
      i % 2 === 1 ? `%u${part.charCodeAt(0).toString(16).toUpperCase()}` : encodeURIComponent(part)
    )
    .join('');
}

function ownPrivateVariables(node: CollectionItem): boolean {
  const variables = (node as CollectionItem & { variables?: Variable[] }).variables ?? [];
  return variables.some((v) => v.private);
}

function hasPrivateVariables(node: CollectionItem): boolean {
  const variables = (node as CollectionItem & { variables?: Variable[] }).variables ?? [];
  return variables.some((v) => v.private) || childrenOf(node).some(hasPrivateVariables);
}

function childrenOf(node: CollectionItem): CollectionItem[] {
  return ((node as CollectionItem & { items?: CollectionItem[] }).items ?? []) as CollectionItem[];
}

/**
 * The root `_oc` bag caches the whole tree; when the reconciled children are
 * not the objects it was built with, rebuild it from them (an empty cached
 * item list defeats the exporter's verbatim shortcut, keeping root metadata).
 */
function refreshRootBag(collection: Collection, cachedWith: CollectionItem[]): Collection {
  const bag = (collection as Collection & { _oc?: Rec })._oc;
  if (bag === undefined || bag === null || typeof bag !== 'object') return collection;
  const items = collection.items;
  if (items.length === cachedWith.length && items.every((it, i) => it === cachedWith[i])) {
    return collection;
  }
  const fresh = internalToOC({ ...collection, _oc: { ...bag, items: [] } } as Collection);
  return { ...collection, _oc: fresh } as Collection;
}

export function reconcilePulledCollection(
  local: Collection,
  pulled: Collection,
  choices: Readonly<Record<string, ReconcileChoice>> = {}
): ReconcileResult {
  const reconciler = new Reconciler(choices);
  const { items: localItems, ...localRoot } = local;
  const { items: pulledItems, ...pulledRoot } = pulled;
  const items = reconciler.items(pulledItems, localItems, '');
  const localRootShell = shell(withoutBagChildren(localRoot as Rec));
  const pulledRootShell = shell(withoutBagChildren(pulledRoot as Rec));
  let root: Rec;
  if (redacted(localRootShell) === redacted(pulledRootShell)) {
    root = localRoot as Rec;
  } else {
    const remote = withPrivate({ ...(pulledRoot as Rec), id: local.id }, localRoot as Rec);
    root = reconciler.decide(
      'collection',
      'collection',
      local.name,
      holdsSecrets(localRootShell),
      localRoot as Rec,
      remote
    );
  }
  const cachedWith = root === (localRoot as Rec) ? localItems : pulledItems;
  const collection = refreshRootBag(
    { ...root, id: local.id, items } as unknown as Collection,
    cachedWith
  );
  return { collection, conflicts: reconciler.conflicts, blanked: reconciler.blanked };
}
