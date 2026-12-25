/**
 * Taking a changed item from the remote without losing the secrets this device
 * holds for it (ADR 0047). Sync leaves secrets out, so the pulled item has them
 * blank; a value goes back only where the remote changed nothing about it:
 *
 * - the slot itself is the same: the same header, param or variable row by its
 *   name, and for auth the whole auth block;
 * - what decides where a secret is sent is the same: the host of the URL and
 *   the scripts that could read it. (A request's own proxy and certificates
 *   never travel, so the remote cannot change those.)
 *
 * Everything else stays blank and is reported, to be entered again.
 */
import { isRecord } from '../object-keys';
import { redactCollectionSecrets } from '../secrets/collection-redaction';
import type { CollectionItem } from '../types';

type Rec = Record<string, unknown>;

/** Requests whose destination is their URL; a broker or an MCP server has more to it. */
const SENT_TO_URL: ReadonlySet<unknown> = new Set([
  'http',
  'graphql',
  'grpc',
  'websocket',
  'sse',
  'socketio',
]);
const SCRIPTS = ['preRequestScript', 'testScript'];

/** A node with every secret blank, as redaction leaves it before it is written. */
function redactNode<T extends object>(node: T): T {
  // A collection root is redacted as if it were an item: same secret slots.
  const shell = { id: '', name: '', items: [node as unknown as CollectionItem] };
  return redactCollectionSecrets(shell).items[0] as unknown as T;
}

/** Leaf paths that redaction changes in `node` (its secret slots). */
export function secretFields(node: object): string[] {
  const out: string[] = [];
  const walk = (a: unknown, b: unknown, path: string) => {
    if (Array.isArray(a)) {
      a.forEach((value, i) => {
        const name = isRecord(value) ? rowName(value) : undefined;
        walk(value, Array.isArray(b) ? b[i] : undefined, `${path}${name ? `[${name}]` : `.${i}`}`);
      });
      return;
    }
    if (isRecord(a) && a.kind !== 'inline') {
      for (const key of Object.keys(a)) {
        if (key === '_oc' || key === 'id') continue;
        walk(a[key], isRecord(b) ? b[key] : undefined, path ? `${path}.${key}` : key);
      }
      return;
    }
    // An inline SecretRef is one slot, not its `value` field.
    if (JSON.stringify(a) !== JSON.stringify(b)) out.push(path);
  };
  walk(node, redactNode(node), '');
  return out.map((p) => p.replace(/^request\./, ''));
}

function rowName(row: Rec): string | undefined {
  const name = row.key ?? row.name;
  return typeof name === 'string' ? name : undefined;
}

/** Content without ids, and without key order. */
function content(value: unknown): string {
  const plain = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(plain);
    if (!isRecord(v)) return v;
    const keys = Object.keys(v).filter((key) => key !== 'id');
    return Object.fromEntries(keys.sort().map((key) => [key, plain(v[key])]));
  };
  return JSON.stringify(plain(value)) ?? '';
}

/** The part of a URL that says which host gets the request, credentials left out. */
function hostOf(url: unknown): string {
  if (typeof url !== 'string') return '';
  const [, scheme = '', authority = ''] = /^([a-z][a-z0-9+.-]*:\/\/)?([^/?#\\]*)/i.exec(url) ?? [];
  // Without a plain host ("https:///x", "https:x") only the same URL is the same place.
  if (!authority || /^[a-z]+:$/i.test(authority)) return url;
  return scheme.toLowerCase() + authority.slice(authority.lastIndexOf('@') + 1);
}

/** What decides where this node's secrets go, or null when that is not known. */
function destination(node: Rec): string | null {
  const request = isRecord(node.request) ? node.request : undefined;
  if (request && !SENT_TO_URL.has(request.type)) return null;
  return content([
    hostOf(request?.url),
    [node, request ?? {}].map((owner) => SCRIPTS.map((key) => owner[key] || '')),
  ]);
}

/**
 * `remote` with this device's own secrets where nothing about the slot changed.
 * `blank` is `local` as it reaches the remote: secrets blank, through the same
 * files. `lost` names the secrets that stay blank.
 */
export function keepOwnSecrets<T extends object>(
  local: T,
  blank: T,
  remote: T
): { node: T; lost: string[] } {
  const own = secretFields(local);
  const to = destination(remote as Rec);
  if (own.length === 0 || to === null || to !== destination(blank as Rec)) {
    return { node: remote, lost: own };
  }
  const node = restore(local as Rec, redactNode(local) as Rec, blank as Rec, remote as Rec) as T;
  const kept = new Set(secretFields(node));
  return { node, lost: own.filter((field) => !kept.has(field)) };
}

function restore(local: Rec, redacted: Rec, blank: Rec, remote: Rec): Rec {
  const out: Rec = { ...remote };
  for (const key of Object.keys(local)) {
    if (key === '_oc' || key === 'items') continue;
    const mine = local[key];
    if (JSON.stringify(mine) === JSON.stringify(redacted[key])) continue;
    const sent = blank[key];
    const theirs = remote[key];
    if (content(sent) === content(theirs)) out[key] = mine;
    else if (Array.isArray(mine) && Array.isArray(sent) && Array.isArray(theirs)) {
      out[key] = restoreRows(mine, sent, theirs);
    } else if (key !== 'auth' && isRecord(mine) && isRecord(sent) && isRecord(theirs)) {
      out[key] = restore(mine, (redacted[key] ?? {}) as Rec, sent, theirs);
    }
  }
  // The same value sits in the URL and in its params: never one without the other.
  if (out.url !== local.url && local.url !== redacted.url && 'params' in out) {
    out.params = remote.params;
  }
  return out;
}

/** Rows by name, where the name occurs once on both sides; whether a row is on is the remote's call. */
function restoreRows(mine: unknown[], sent: unknown[], theirs: unknown[]): unknown[] {
  const only = (rows: unknown[], name: string): Rec | undefined => {
    const found = rows.filter((row): row is Rec => isRecord(row) && rowName(row) === name);
    return found.length === 1 ? found[0] : undefined;
  };
  const switchedOn = (row: Rec) => content({ ...row, enabled: true });
  return theirs.map((row) => {
    const name = isRecord(row) ? rowName(row) : undefined;
    if (!isRecord(row) || !name || only(theirs, name) !== row) return row;
    const own = only(mine, name);
    const before = only(sent, name);
    if (!own || !before || switchedOn(before) !== switchedOn(row)) return row;
    return 'enabled' in row ? { ...own, enabled: row.enabled } : own;
  });
}
