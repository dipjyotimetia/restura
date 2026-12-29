/**
 * What a save leaves of a file that is there already. A folder collection is
 * edited by hand and by other tools too: a file whose item did not change is not
 * rewritten, and an edit in the app keeps the keys that Restura does not model.
 */
import { JSON_SCHEMA, load } from 'js-yaml';
import { unreadSettingsFile } from '../collections/postman/auth-guard';
import { isRecord } from '../object-keys';
import { redactOcBag } from '../secrets/collection-redaction';
import type { Collection, CollectionItem } from '../types';
import { internalToOC } from './from-internal';
import type { PlacedItem } from './item-files';
import { type CollectionLayout, compact } from './layout';
import { mergeOAuth2Block, oauth2ToOC } from './oauth2-from-internal';
import {
  OAUTH2_SETTINGS_BEFORE_134,
  oauth2ToInternal,
  oauth2ToInternalBefore134,
} from './oauth2-to-internal';
import type { OpenCollection } from './schemas';
import { ocText } from './spec-body';
import { ocToInternal } from './to-internal';
import { authHolder } from './unset-auth';

type Document = Record<string, unknown>;

/** JSON with the keys sorted, and without the position of the item among its siblings. */
function contentKey(document: unknown): string {
  const sorted = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(sorted);
    if (!isRecord(value)) return value;
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, sorted(value[key])])
    );
  };
  const { info, bundled: _bundled, ...rest } = isRecord(document) ? document : {};
  const { seq: _seq, ...own } = isRecord(info) ? info : {};
  return JSON.stringify(sorted(compact({ ...rest, info: own })));
}

export const isSameContent = (a: unknown, b: unknown): boolean => contentKey(a) === contentKey(b);

/** A request document as Restura writes it once the request was edited. */
function asResturaWritesIt(document: Document): Document | undefined {
  try {
    const loaded = ocToInternal({
      opencollection: '1.0.0',
      info: { name: 'c' },
      items: [document],
    } as OpenCollection);
    const [{ _oc, ...item }] = loaded.items as [CollectionItem & { _oc?: unknown }];
    const { items } = internalToOC({ id: 'c', name: 'c', items: [item] });
    return items?.[0] as Document | undefined;
  } catch {
    return undefined;
  }
}

/** `next` with the keys in the order of `onDisk`, so that a diff shows the edit alone. */
function inOrderOf(onDisk: unknown, next: unknown): unknown {
  if (Array.isArray(next) && Array.isArray(onDisk)) {
    return next.map((entry, index) => inOrderOf(onDisk[index], entry));
  }
  if (!isRecord(next) || !isRecord(onDisk)) return next;
  const keys = [...Object.keys(onDisk).filter((key) => key in next), ...Object.keys(next)];
  return Object.fromEntries(
    [...new Set(keys)].map((key) => [key, inOrderOf(onDisk[key], next[key])])
  );
}

const isSame = (a: unknown, b: unknown): boolean =>
  JSON.stringify([a]) === JSON.stringify([b]) || contentKey({ a }) === contentKey({ a: b });

/** `onDisk` with what differs between `before` and `after`, both as Restura writes them. */
function applyEdit(onDisk: unknown, before: unknown, after: unknown): unknown {
  if (isSame(before, after)) return onDisk;
  if (Array.isArray(onDisk) && Array.isArray(before) && Array.isArray(after)) {
    if (onDisk.length !== after.length || before.length !== after.length) return after;
    return after.map((entry, index) => applyEdit(onDisk[index], before[index], entry));
  }
  if (!isRecord(onDisk) || !isRecord(before) || !isRecord(after)) return after;
  // Another kind of auth or body: nothing of the old one belongs in it.
  if (before.type !== after.type) return after;
  // The file says the same in another form (the spec's `{ type, data }` body).
  const known = Object.keys(before);
  if (known.length > 0 && !known.some((key) => key in onDisk)) return after;
  const result: Document = {};
  // The spec's `disabled` says the same as Restura's `enabled`: not both of them.
  const isSwitched = before.enabled !== after.enabled;
  for (const key of new Set([...Object.keys(onDisk), ...Object.keys(after)])) {
    if (key in after) result[key] = applyEdit(onDisk[key], before[key], after[key]);
    else if (!(key in before) && !(key === 'disabled' && isSwitched)) result[key] = onDisk[key];
  }
  return result;
}

/** The params of the file as they are read: a row per query pair, with the keys the file has on it. */
function splitRows(onDisk: unknown, read: unknown): unknown {
  if (!Array.isArray(onDisk) || !Array.isArray(read)) return read;
  const left = onDisk.filter(isRecord);
  // From the end: the rows of the URL's query come before those of the file.
  return read
    .toReversed()
    .map((row: Document) => {
      const index = left.findLastIndex(
        ({ name, type }) => ocText(name) === row.name && (type === 'path') === (row.type === 'path')
      );
      const own = left[index];
      if (!own) return row;
      left.splice(index, 1);
      const { value, nameOnly } = row;
      return {
        ...own,
        value: ocText(own.value) === value ? own.value : value,
        ...(nameOnly === true && { nameOnly }),
      };
    })
    .toReversed();
}

/**
 * `onDisk` with the query where Restura writes it, once that or the rest of the
 * URL was edited: `url` and `params` say it together, so they cannot be merged one by one.
 */
function withSplitQuery(onDisk: Document, before: Document, after: Document): Document {
  const kind = 'graphql' in before ? 'graphql' : 'http';
  const [own, was, next] = [onDisk[kind], before[kind], after[kind]];
  if (!isRecord(own) || !isRecord(was) || !isRecord(next)) return onDisk;
  if (isSame([was.url, was.params], [next.url, next.params])) return onDisk;
  const { params, ...rest } = own;
  const split = 'params' in was && { params: splitRows(params, was.params) };
  return { ...onDisk, [kind]: { ...rest, url: was.url, ...split } };
}

/**
 * `edited` with the OAuth 2.0 settings that versions up to 1.33 did not read. A
 * request opened there and saved here never had them, so they were not removed.
 */
function withUnreadOAuth2(onDisk: Document, edited: Document): Document {
  const file = oauth2BlockOf(onDisk);
  const block = oauth2BlockOf(edited);
  if (!file || !block) return edited;
  const settings = oauth2ToInternal(block);
  if (!Object.keys(settings).every((key) => OAUTH2_SETTINGS_BEFORE_134.has(key))) return edited;
  const readBefore = oauth2ToInternalBefore134(file);
  const unread = Object.entries(oauth2ToInternal(file)).filter(
    ([key]) => !(key in readBefore) && !(key in settings)
  );
  if (unread.length === 0) return edited;
  const { auth: kept } = redactOcBag({ auth: Object.fromEntries(unread) }) as { auth: Document };
  return withAuth(edited, oauth2ToOC({ ...settings, ...kept }));
}

/** The OAuth 2.0 block of a request document. */
function oauth2BlockOf(document: Document): Document | undefined {
  const auth = authHolder(document)?.auth;
  return isRecord(auth) && auth.type === 'oauth2' ? auth : undefined;
}

/** `document` with another `auth` in its protocol block. */
function withAuth(document: Document, auth: Document): Document {
  const holder = authHolder(document);
  const kind = Object.keys(document).find((key) => document[key] === holder);
  return holder && kind ? { ...document, [kind]: { ...holder, auth } } : document;
}

/** `merged` with its OAuth 2.0 block, if that was edited, in the shape that Restura writes. */
function withEditedOAuth2(
  merged: Document,
  { onDisk, before, edited }: Record<'onDisk' | 'before' | 'edited', Document>
): Document {
  const [file, was, now] = [onDisk, before, edited].map(oauth2BlockOf);
  if (!file || !now || isSame(was, now)) return merged;
  return withAuth(merged, mergeOAuth2Block(file, now));
}

/** An edited request, with the keys its file has and Restura does not model. */
function keepUnknownKeys(onDisk: Document, request: Document): Document {
  const before = asResturaWritesIt(onDisk);
  if (!before) return request;
  const edited = withUnreadOAuth2(onDisk, request);
  // The rest of the file may hold a credential in a key Restura does not know.
  const merged = redactOcBag(
    withEditedOAuth2(
      applyEdit(withSplitQuery(onDisk, before, edited), before, edited) as Document,
      { onDisk, before, edited }
    )
  ) as Document;
  const read = asResturaWritesIt(merged);
  return read && isSameContent(read, edited) ? merged : edited;
}

export interface SettledFile {
  document: Document;
  /** It says what the file said, position among its siblings aside. */
  unchanged: boolean;
}

interface SettleInput {
  layout: CollectionLayout;
  placed: readonly PlacedItem[];
  /** The same layout with the secrets in: a literal that is in the file already is no change. */
  withSecrets: CollectionLayout;
  /** The root document on disk, and what Restura makes of the folder without any edit. */
  root?: { path: string; document: Document; rewritten: Document } | undefined;
}

/** What each file of `layout` should hold, given what its item's file held before. */
export function settleFiles({
  layout,
  placed,
  withSecrets,
  root,
}: SettleInput): Map<string, SettledFile> {
  const settled = new Map<string, SettledFile>();
  const settle = (
    path: string,
    onDisk: Document,
    rewritten: () => unknown,
    { isEdited = false, isUnread = false } = {}
  ) => {
    const document = layout.documents[path];
    if (!document) return;
    const versions = isUnread ? [onDisk] : [document, withSecrets.documents[path]];
    const matches = (disk: unknown) => versions.some((version) => isSameContent(version, disk));
    if (matches(onDisk) || matches(rewritten())) {
      settled.set(path, { document: withSeqOf(document, onDisk), unchanged: true });
      return;
    }
    const kept = isEdited ? keepUnknownKeys(onDisk, document) : document;
    settled.set(path, { document: inOrderOf(onDisk, kept) as Document, unchanged: false });
  };
  for (const { item, node } of placed) {
    const onDisk = node.source?.document;
    if (!onDisk) continue;
    // An item keeps its verbatim copy until it is edited; a folder's is always merged in.
    const isEdited = !node.children && !('_oc' in item);
    // Settings that the window could not read, and that were fixed since: not its to replace.
    const isUnread = unreadSettingsFile(item) !== undefined;
    const rewritten = () => (node.children ? onDisk : asResturaWritesIt(onDisk));
    settle(node.path, onDisk, rewritten, { isEdited, isUnread });
  }
  if (root) settle(root.path, root.document, () => root.rewritten);
  return settled;
}

/** `onDisk`, at the position that `document` gives it. */
function withSeqOf(document: Document, onDisk: Document): Document {
  if (!isRecord(document.info) || !isRecord(onDisk.info)) return onDisk;
  const { seq: _seq, ...info } = onDisk.info;
  const { seq } = document.info;
  return { ...onDisk, info: { ...info, ...(seq !== undefined && { seq }) } };
}

/** The root document of an unedited folder, after the rebuild that any edit causes. */
export function rewrittenRoot(onDisk: Collection): Document {
  // An item without a request is not written, but it makes the cached document stale.
  const marker: CollectionItem = { id: '', name: '', type: 'request' };
  const { items: _items, ...root } = internalToOC({ ...onDisk, items: [...onDisk.items, marker] });
  return root;
}

/**
 * `text` with another `info.seq` and everything else, comments included, as it
 * is. Undefined when its `info` is not a plain block that can be edited in place.
 */
export function withSequence(text: string, seq: number | undefined): string | undefined {
  const lines = text.split('\n');
  const info = lines.findIndex((line) => /^info:\s*(?:#.*)?$/.test(line));
  const first = lines.findIndex((line, index) => index > info && /^\s*[^\s#]/.test(line));
  const indent = /^\s+/.exec(lines[first] ?? '')?.[0];
  if (info === -1 || !indent) return undefined;
  const eol = lines[first]?.endsWith('\r') ? '\r' : '';
  const isSeq = (line: string) => line.startsWith(`${indent}seq:`);
  const end = lines.findIndex((line, index) => index > info && /^[^\s#]/.test(line));
  const current = lines.findIndex(
    (line, index) => index > info && (end === -1 || index < end) && isSeq(line)
  );
  const entry = seq === undefined ? [] : [`${indent}seq: ${seq}${eol}`];
  if (current === -1) lines.splice(first, 0, ...entry);
  else lines.splice(current, 1, ...entry);
  const patched = lines.join('\n');
  try {
    const before = load(text, { schema: JSON_SCHEMA });
    const after = load(patched, { schema: JSON_SCHEMA });
    const isRight = isRecord(after) && isRecord(after.info) && after.info.seq === seq;
    return isRight && isSameContent(before, after) ? patched : undefined;
  } catch {
    return undefined;
  }
}
