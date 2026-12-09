/**
 * Applying a pulled collection without destroying local state (ADR 0047).
 *
 * A pulled collection is parsed from redacted layout files, so it has fresh
 * ids, blank inline secrets and no private variables. Every backend's apply
 * path runs it through {@link reconcilePulledCollection} first:
 *
 * - items match local ones by their layout position (folder chain, type and
 *   name, with an occurrence index for same-named siblings: the same key the
 *   layout serializer slugs into a path) and keep the local ids;
 * - a credential slot (auth fields, header values, variable values) that the
 *   pull left blank gets the local value back, so redaction never erases a
 *   secret that only this machine holds;
 * - private variables (never synced) are re-appended.
 *
 * A slot the peer really changed (non-blank) wins: only blanks are restored.
 */
import type { Collection, CollectionItem } from '../types';

type Rec = Record<string, unknown>;

function isRec(value: unknown): value is Rec {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Restore blank strings in `pulled` from the same position in `local`. */
function restoreBlanks(pulled: unknown, local: unknown): unknown {
  if (pulled === '' && typeof local === 'string' && local !== '') return local;
  if (pulled === undefined && local !== undefined && isRec(local) && local.kind === 'handle') {
    return local;
  }
  if (Array.isArray(pulled) && Array.isArray(local)) {
    return pulled.map((value, i) => restoreBlanks(value, local[i]));
  }
  if (isRec(pulled) && isRec(local)) {
    const out: Rec = { ...pulled };
    for (const [key, value] of Object.entries(pulled)) out[key] = restoreBlanks(value, local[key]);
    // A secret value the redactor dropped entirely (inline SecretRef → absent).
    if (pulled.kind === 'inline' && local.kind === 'inline' && pulled.value === undefined) {
      out.value = local.value;
    }
    return out;
  }
  if (pulled === undefined && isRec(local) && local.kind === 'inline') return local;
  return pulled;
}

interface KeyedRow {
  id?: string;
  key?: string;
  name?: string;
  value?: unknown;
  private?: boolean;
}

function rowKey(row: KeyedRow): string {
  return String(row.key ?? row.name ?? '').toLowerCase();
}

/** Header / param / variable rows: keep local ids, restore blank values. */
function reconcileRows<T extends KeyedRow>(
  pulled: T[] | undefined,
  local: T[] | undefined,
  options: { keepPrivate?: boolean } = {}
): T[] | undefined {
  if (!pulled && !local) return undefined;
  const localRows = local ?? [];
  const used = new Set<number>();
  const out = (pulled ?? []).map((row) => {
    const index = localRows.findIndex((l, i) => !used.has(i) && rowKey(l) === rowKey(row));
    if (index === -1) return row;
    used.add(index);
    const match = localRows[index] as T;
    return {
      ...row,
      ...(match.id !== undefined ? { id: match.id } : {}),
      value: restoreBlanks(row.value, match.value),
    } as T;
  });
  if (options.keepPrivate) {
    for (const row of localRows) {
      if (row.private && !out.some((r) => rowKey(r) === rowKey(row))) out.push(row);
    }
  }
  return out;
}

function itemKey(item: CollectionItem, seen: Map<string, number>): string {
  const base = `${item.type}:${item.name}`;
  const n = seen.get(base) ?? 0;
  seen.set(base, n + 1);
  return `${base}#${n}`;
}

function reconcileRequest(pulled: unknown, local: unknown): unknown {
  if (!isRec(pulled) || !isRec(local)) return pulled;
  const out: Rec = { ...pulled };
  if (local.id !== undefined) out.id = local.id;
  if ('auth' in pulled || 'auth' in local) out.auth = restoreBlanks(pulled.auth, local.auth);
  for (const list of ['headers', 'params', 'metadata'] as const) {
    if (Array.isArray(pulled[list])) {
      out[list] = reconcileRows(pulled[list] as KeyedRow[], local[list] as KeyedRow[] | undefined);
    }
  }
  return out;
}

function reconcileItems(pulled: CollectionItem[], local: CollectionItem[]): CollectionItem[] {
  const localByKey = new Map<string, CollectionItem>();
  const localSeen = new Map<string, number>();
  for (const item of local) localByKey.set(itemKey(item, localSeen), item);
  const pulledSeen = new Map<string, number>();
  return pulled.map((item) => {
    const match = localByKey.get(itemKey(item, pulledSeen));
    if (!match) return item;
    const out = { ...item, id: match.id } as CollectionItem & Rec;
    const p = item as unknown as Rec;
    const l = match as unknown as Rec;
    if ('request' in p) out.request = reconcileRequest(p.request, l.request) as never;
    if ('auth' in p || 'auth' in l) out.auth = restoreBlanks(p.auth, l.auth) as never;
    if (Array.isArray(p.variables) || Array.isArray(l.variables)) {
      out.variables = reconcileRows(
        p.variables as KeyedRow[] | undefined,
        l.variables as KeyedRow[] | undefined,
        { keepPrivate: true }
      ) as never;
    }
    if (Array.isArray(p.items)) {
      out.items = reconcileItems(p.items as CollectionItem[], (l.items as CollectionItem[]) ?? []);
    }
    return out;
  });
}

export function reconcilePulledCollection(local: Collection, pulled: Collection): Collection {
  const out: Collection = {
    ...pulled,
    id: local.id,
    items: reconcileItems(pulled.items, local.items),
  };
  if (pulled.auth || local.auth) {
    out.auth = restoreBlanks(pulled.auth, local.auth) as Collection['auth'] & object;
  }
  const variables = reconcileRows(pulled.variables, local.variables, { keepPrivate: true });
  if (variables) out.variables = variables;
  return out;
}
