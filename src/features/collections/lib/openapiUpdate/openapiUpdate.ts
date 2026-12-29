/**
 * Brings a new version of an OpenAPI spec into a collection that was imported
 * from an earlier one. Nothing is deleted and no edit is lost: see ADR 0051.
 */
import { isConfiguredAuth } from '@shared/auth/inheritance';
import { addItem, updateItem } from '@shared/collections/tree-edit';
import type {
  AuthConfig,
  Collection,
  CollectionItem,
  HttpRequest,
  ImportedOperation,
  ImportedRow,
  OpenApiImport,
} from '@/types';
import { alignServerNames, SERVER_VARIABLE } from './alignServerNames';
import { readOpenApiImport } from './importedRequest';
import { findRequests, type HttpItem, pairOperations } from './matchOperations';
import {
  type Keep,
  mergeAuth,
  mergeBody,
  mergeRows,
  mergeText,
  mergeUrl,
  missingJsonFields,
  sameContent,
  serverOf,
} from './mergeValues';

export interface OpenApiUpdate {
  collection: Collection;
  added: number;
  changed: number;
  /** One line for each thing to know before the update is made. */
  notes: string[];
  /** The collection already says what the spec says. */
  isCurrent: boolean;
}

interface Placed {
  item: HttpItem;
  parentId: string | undefined;
  /** The nearest auth set on a folder above it or on the collection. */
  above: AuthConfig | undefined;
}

type Requests = ReadonlyMap<string, Placed>;

function placeRequests(collection: Collection): Requests {
  const placed = new Map<string, Placed>();
  const walk = (
    items: readonly CollectionItem[],
    parentId: string | undefined,
    above: AuthConfig | undefined
  ): void => {
    for (const item of items) {
      if (item.request?.type === 'http') {
        placed.set(item.id, { item: item as HttpItem, parentId, above });
      }
      if (item.items) walk(item.items, item.id, isConfiguredAuth(item.auth) ? item.auth : above);
    }
  };
  walk(
    collection.items,
    undefined,
    isConfiguredAuth(collection.auth) ? collection.auth : undefined
  );
  return placed;
}

const quote = (text: string) => `"${text}"`;
const MAX_VALUE = 60;
/** Names in one line of the review. */
const MAX_NAMES = 5;
const clip = (text: string) =>
  text.length > MAX_VALUE ? `${text.slice(0, MAX_VALUE).trimEnd()}…` : text;

function listNames(names: readonly string[]): string {
  const more = names.length - MAX_NAMES;
  return `${names.slice(0, MAX_NAMES).map(quote).join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
}

function describeKept(field: string, spec: string | null | undefined): string {
  if (spec === undefined) return field;
  if (spec === null) return `${field} (no longer in the spec)`;
  return `${field} (the spec has ${spec === '' ? 'no value' : clip(spec)})`;
}

/** The request after the update, with the edits it keeps against the spec in `keep`. */
function mergeRequest(
  { item, above }: Placed,
  base: ImportedOperation['request'],
  theirs: HttpRequest,
  keep: Keep
): { name: string; request: HttpRequest } {
  const mine = item.request;
  const name = mergeText(base.name, item.name, theirs.name, 'name', keep);
  // Its auth comes from the folder or the collection. A blank one would end that.
  const inherits = above !== undefined && !isConfiguredAuth(mine.auth);
  const next = inherits && isConfiguredAuth(theirs.auth) ? undefined : theirs.auth;
  if (!next && !sameContent(base.auth, theirs.auth)) keep('auth', theirs.auth.type);
  const request: HttpRequest = {
    ...mine,
    ...(name !== item.name && { name }),
    method: mergeText(base.method, mine.method, theirs.method, 'method', keep),
    url: mergeUrl(base.url, mine.url, theirs.url, keep),
    headers: mergeRows({
      base: base.headers,
      mine: mine.headers,
      theirs: theirs.headers,
      noun: 'header',
      keep,
      ignoreCase: true,
    }),
    params: mergeRows({
      base: base.params,
      mine: mine.params,
      theirs: theirs.params,
      noun: 'parameter',
      keep,
    }),
    body: mergeBody(base.body, mine.body, theirs.body, keep),
    auth: next ? mergeAuth(base.auth, mine.auth, next, keep) : mine.auth,
  };
  return { name, request };
}

/**
 * Without a copy of the earlier spec, a difference may be the user's edit. So
 * the request stays as it is, and rows that it lacks are added switched off.
 */
function addMissingRows(mine: HttpRequest, theirs: HttpRequest) {
  const added: string[] = [];
  const rows = (own: HttpRequest['headers'], spec: HttpRequest['headers'], noun: string) => {
    const keys: string[] = [];
    const merged = mergeRows({
      base: undefined,
      mine: own,
      theirs: spec,
      noun,
      keep: () => {},
      ignoreCase: noun === 'header',
      onAddedOff: (key) => keys.push(key),
    });
    if (keys.length > 0) added.push(`${noun}${keys.length > 1 ? 's' : ''} ${keys.join(', ')}`);
    return merged;
  };
  const request: HttpRequest = {
    ...mine,
    headers: rows(mine.headers, theirs.headers, 'header'),
    params: rows(mine.params, theirs.params, 'parameter'),
  };
  return { request, added, bodyFields: missingJsonFields(mine.body, theirs.body) };
}

/** Finds or makes the folder that a new operation's request goes into. */
class Folders {
  readonly #byTag = new Map<string, string | undefined>();
  constructor(theirs: Collection, requestOf: Requests) {
    // Where most requests of a tag are now, so a renamed or moved folder is found.
    for (const folder of theirs.items) {
      if (folder.type !== 'folder') continue;
      const votes = new Map<string | undefined, number>();
      for (const { id } of folder.items ?? []) {
        const placed = requestOf.get(id);
        if (placed) votes.set(placed.parentId, (votes.get(placed.parentId) ?? 0) + 1);
      }
      const [winner] = [...votes].sort(([, a], [, b]) => b - a);
      if (winner) this.#byTag.set(folder.id, winner[0]);
    }
  }

  /** Adds a new request. It inherits its auth when the collection has that kind set already. */
  add(collection: Collection, item: HttpItem, folder: CollectionItem | undefined): Collection {
    const next = this.#place(collection, item, folder);
    const above = placeRequests(next).get(item.id)?.above;
    if (above?.type !== item.request.auth.type) return next;
    return updateItem(next, item.id, { request: { ...item.request, auth: { type: 'none' } } });
  }

  #place(collection: Collection, item: HttpItem, folder: CollectionItem | undefined): Collection {
    if (!folder) return addItem(collection, item);
    if (!this.#byTag.has(folder.id)) {
      const existing = collection.items.find(
        ({ type, name }) => type === 'folder' && name === folder.name
      );
      this.#byTag.set(folder.id, existing?.id ?? folder.id);
      if (!existing) return addItem(collection, { ...folder, items: [item] });
    }
    return addItem(collection, item, this.#byTag.get(folder.id));
  }
}

function mergeVariables(
  collection: Collection,
  base: OpenApiImport | undefined,
  spec: OpenApiImport,
  theirs: Collection,
  notes: Notes
): Collection['variables'] {
  const mine = collection.variables ?? [];
  const kept: string[] = [];
  const variables = mergeRows({
    base: base?.variables,
    mine,
    theirs: (theirs.variables ?? []).filter(
      // A stand-in server never replaces a real one.
      ({ key }) =>
        !(
          spec.placeholderServer &&
          SERVER_VARIABLE.test(key) &&
          mine.some((own) => own.key === key)
        )
    ),
    noun: 'variable',
    keep: (field, value) => kept.push(describeKept(field, value)),
    keepLeftOut: true,
  });
  for (const { key, value } of variables) {
    const before = mine.find((own) => own.key === key);
    if (!SERVER_VARIABLE.test(key) || !before) continue;
    if (before.value !== value) {
      notes.servers.push(`Requests go to ${value} instead of ${before.value} (${key})`);
    }
    const inSpec = spec.variables.find((own) => own.key === key)?.value;
    if (!base && !spec.placeholderServer && inSpec !== undefined && inSpec !== value) {
      kept.push(describeKept(key, inSpec));
    }
  }
  if (kept.length > 0) notes.edits.push(`Kept your ${kept.join(', ')}`);
  return variables;
}

/** What the next import compares with: the new spec, and what is gone from it. */
function nextImport(
  spec: OpenApiImport,
  base: OpenApiImport | undefined,
  itemIds: ReadonlyMap<ImportedOperation, string>,
  gone: ImportedOperation[]
): OpenApiImport {
  // A stand-in server is not news: the earlier import knew the real one.
  const knewServer = spec.placeholderServer && base && !base.placeholderServer;
  const known = (row: ImportedRow) =>
    (SERVER_VARIABLE.test(row.key) && base?.variables.find(({ key }) => key === row.key)) || row;
  return {
    ...spec,
    ...(knewServer && { placeholderServer: false, variables: spec.variables.map(known) }),
    operations: [
      ...spec.operations.map((operation) => ({
        ...operation,
        itemId: itemIds.get(operation) ?? operation.itemId,
      })),
      ...gone.map((operation) => ({ ...operation, gone: true })),
    ],
  };
}

/** Lines for the review, in the order it shows them. */
interface Notes {
  servers: string[];
  edits: string[];
  moved: string[];
}

/** Which request of the user belongs to each operation of the new spec. */
function linkRequests(requests: Requests, base: OpenApiImport | undefined, spec: OpenApiImport) {
  const pairs = pairOperations(base?.operations ?? [], spec.operations);
  const linked = new Set((base?.operations ?? []).map(({ itemId }) => itemId));
  const found = findRequests(
    spec.operations.filter((operation) => !requests.has(pairs.get(operation)?.itemId ?? '')),
    [...requests.values()].map(({ item }) => item).filter(({ id }) => !linked.has(id)),
    spec.variables.find(({ key }) => key === 'baseUrl')?.value
  );
  const itemIds = new Map<ImportedOperation, string>();
  for (const operation of spec.operations) {
    const previous = pairs.get(operation)?.itemId;
    const itemId =
      previous !== undefined && requests.has(previous)
        ? previous
        : (found.get(operation)?.id ?? previous);
    if (itemId !== undefined) itemIds.set(operation, itemId);
  }
  return { pairs, itemIds };
}

/** The items an import made, with the folder each is in: an import nests one level. */
function importedItems(theirs: Collection) {
  const items = new Map<string, { item: HttpItem; folder: CollectionItem | undefined }>();
  for (const entry of theirs.items) {
    const folder = entry.type === 'folder' ? entry : undefined;
    for (const item of folder ? (folder.items ?? []) : [entry]) {
      items.set(item.id, { item: item as HttpItem, folder });
    }
  }
  return items;
}

/** The request that a changed operation leaves, and what the review says about it. */
function updateRequest(
  placed: Placed,
  previous: ImportedOperation | undefined,
  operation: ImportedOperation,
  theirs: HttpRequest,
  notes: Notes
): { name: string; request: HttpRequest } {
  const { item } = placed;
  if (!previous) {
    const { request, added, bodyFields } = addMissingRows(item.request, theirs);
    if (added.length > 0) {
      notes.edits.push(`Added switched off in ${quote(item.name)}: ${added.join(', ')}`);
    }
    if (bodyFields.length > 0) {
      notes.edits.push(`Not added to the body of ${quote(item.name)}: ${bodyFields.join(', ')}`);
    }
    return { name: item.name, request };
  }
  const kept: string[] = [];
  const updated = mergeRequest(placed, previous.request, theirs, (field, value) =>
    kept.push(describeKept(field, value))
  );
  if (kept.length > 0) {
    notes.edits.push(`Kept your edits in ${quote(item.name)}: ${kept.join(', ')}`);
  }
  if (previous.method !== operation.method || previous.path !== operation.path) {
    const [from, to] = [previous, operation].map(({ method, path }) => `${method} ${path}`);
    notes.moved.push(`${quote(updated.name)} moved from ${from} to ${to}`);
  }
  return updated;
}

/**
 * `mine` after the import `imported`, which is not changed. Pure, so the review
 * shows exactly what confirming does.
 */
export function updateFromOpenApi(mine: Collection, imported: Collection): OpenApiUpdate {
  const base = readOpenApiImport(mine);
  const theirs = alignServerNames(imported, base);
  const spec = readOpenApiImport(theirs);
  if (!spec) throw new Error('This import has no OpenAPI spec to update from');

  const notes: Notes = { servers: [], edits: [], moved: [] };
  const variables = mergeVariables(mine, base, spec, theirs, notes);
  const requests = placeRequests(mine);
  const { pairs, itemIds } = linkRequests(requests, base, spec);
  const items = importedItems(theirs);
  const placedBy = new Map<string, Placed>();
  for (const [operation, itemId] of itemIds) {
    const placed = requests.get(itemId);
    if (placed) placedBy.set(operation.itemId, placed);
  }
  const folders = new Folders(theirs, placedBy);

  let collection = mine;
  let changed = 0;
  let added = 0;
  const redirected = new Map<string, string[]>();
  for (const operation of spec.operations) {
    const source = items.get(operation.itemId);
    const placed = placedBy.get(operation.itemId);
    const previous = pairs.get(operation);
    // Known, but without a request: the user deleted it.
    if (!source || (previous && !placed)) continue;
    if (!placed) {
      collection = folders.add(collection, source.item, source.folder);
      added++;
      continue;
    }
    const { item } = placed;
    const { name, request } = updateRequest(
      placed,
      previous,
      operation,
      source.item.request,
      notes
    );
    const server = serverOf(request.url);
    if (server && server !== serverOf(item.request.url)) {
      redirected.set(server, [...(redirected.get(server) ?? []), name]);
    }
    if (name === item.name && sameContent(request, item.request)) continue;
    collection = updateItem(collection, item.id, { name, request });
    changed++;
  }
  for (const [server, names] of redirected) {
    const address = variables?.find(({ key }) => key === server)?.value;
    notes.servers.push(`These go to ${address ?? server} now: ${listNames(names)}`);
  }

  const inSpec = new Set(pairs.values());
  const gone = (base?.operations ?? []).filter(
    (operation) => !inSpec.has(operation) && requests.has(operation.itemId)
  );
  const newlyGone = gone.flatMap((operation) =>
    operation.gone ? [] : [requests.get(operation.itemId)?.item.name ?? '']
  );
  // The sidebar marks each of them.
  if (newlyGone.length > 0) {
    notes.moved.push(`Kept, but not in this spec: ${listNames(newlyGone)}`);
  }

  const description =
    base && (mine.description ?? '') === (base.description ?? '')
      ? spec.description
      : mine.description;
  const { description: _description, ...rest } = collection;
  const lines = [...notes.servers, ...notes.edits, ...notes.moved];
  return {
    collection: {
      ...rest,
      ...(description !== undefined && { description }),
      ...(variables && variables.length > 0 && { variables }),
      openapiImport: nextImport(spec, base, itemIds, gone),
    },
    added,
    changed,
    notes: lines,
    isCurrent:
      added + changed + lines.length === 0 &&
      sameContent(variables, mine.variables) &&
      sameContent(description, mine.description),
  };
}
