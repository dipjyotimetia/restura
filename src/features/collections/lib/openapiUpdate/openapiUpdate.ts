/**
 * Brings a new version of an OpenAPI spec into a collection that was imported
 * from an earlier one. Nothing is deleted and no edit is lost: see ADR 0051.
 */
import { isConfiguredAuth, isNoAuth, NO_AUTH } from '@shared/auth/inheritance';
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
import { alignServerNames, referencedNames, SERVER_VARIABLE } from './alignServerNames';
import { readOpenApiImport } from './importedRequest';
import { type HttpItem, OperationFinder, pairOperations } from './matchOperations';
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
  // "No Auth" on a folder keeps what is above it away.
  const handDown = (node: Collection | CollectionItem, above?: AuthConfig) =>
    isConfiguredAuth(node.auth) ? node.auth : isNoAuth(node) ? undefined : above;
  const walk = (
    items: readonly CollectionItem[],
    parentId: string | undefined,
    above: AuthConfig | undefined
  ): void => {
    for (const item of items) {
      if (item.request?.type === 'http') {
        placed.set(item.id, { item: item as HttpItem, parentId, above });
      }
      if (item.items) walk(item.items, item.id, handDown(item, above));
    }
  };
  walk(collection.items, undefined, handDown(collection));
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

const isContentType = ({ key }: { key: string }) => key.toLowerCase() === 'content-type';

/** Whether a credential for `a` is one for `b`: an API key goes by its name and place. */
const isSameScheme = (a: AuthConfig, b: AuthConfig) =>
  a.type === b.type && a.apiKey?.key === b.apiKey?.key && a.apiKey?.in === b.apiKey?.in;

interface Updated {
  name: string;
  request: HttpRequest;
  /** The spec wants no auth, which the update writes as "No Auth". */
  isPublic?: boolean;
}

/** The request after the update, with the edits it keeps against the spec in `keep`. */
function mergeRequest(
  { item, above }: Placed,
  base: ImportedOperation['request'],
  theirs: HttpRequest,
  keep: Keep
): Updated {
  const mine = item.request;
  let bodyStays = false;
  const body = mergeBody(base.body, mine.body, theirs.body, (field, spec) => {
    bodyStays ||= field === 'body';
    keep(field, spec);
  });
  // A body that stays needs the Content-Type it was sent with, not that of the spec's body.
  bodyStays ||= body.type !== theirs.body.type;
  const headers = bodyStays
    ? [
        ...theirs.headers.filter((row) => !isContentType(row)),
        ...base.headers.filter(isContentType).map((row) => ({ ...row, id: '' })),
      ]
    : theirs.headers;
  const name = mergeText(base.name, item.name, theirs.name, 'name', keep);
  // Its auth comes from the folder or the collection. A blank one would end that.
  const inherits =
    above !== undefined && !isConfiguredAuth(mine.auth) && !isNoAuth({ auth: mine.auth });
  const next = inherits && isConfiguredAuth(theirs.auth) ? undefined : theirs.auth;
  if (!next && !sameContent(base.auth, theirs.auth)) keep('auth', theirs.auth.type);
  // The reverse: a request without auth of its own would start to send the one above.
  const isPublicNow =
    !isConfiguredAuth(theirs.auth) &&
    (isNoAuth({ auth: base.auth }) || (above !== undefined && isConfiguredAuth(base.auth)));
  const theirAuth = isPublicNow ? { ...NO_AUTH } : next;
  const request: HttpRequest = {
    ...mine,
    ...(name !== item.name && { name }),
    method: mergeText(base.method, mine.method, theirs.method, 'method', keep),
    url: mergeUrl(base.url, mine.url, theirs.url, keep),
    headers: mergeRows({
      base: base.headers,
      mine: mine.headers,
      theirs: headers,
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
    body,
    auth: theirAuth ? mergeAuth(base.auth, mine.auth, theirAuth, keep) : mine.auth,
  };
  return { name, request, isPublic: isPublicNow };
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
  readonly #isKnownServer: (url: string) => boolean;

  constructor(theirs: Collection, requestOf: Requests, isKnownServer: (url: string) => boolean) {
    this.#isKnownServer = isKnownServer;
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

  /**
   * Adds a new request. It inherits its auth when the collection has that kind set
   * already, but never on a server that the credential was not meant for.
   */
  add(collection: Collection, item: HttpItem, folder: CollectionItem | undefined): Collection {
    const next = this.#place(collection, item, folder);
    const above = placeRequests(next).get(item.id)?.above;
    if (!above) return next;
    const { request } = item;
    const setAuth = (auth: AuthConfig) =>
      updateItem(next, item.id, { request: { ...request, auth } });
    if (!this.#isKnownServer(request.url)) {
      return isConfiguredAuth(request.auth) ? next : setAuth({ ...NO_AUTH });
    }
    return isSameScheme(above, request.auth) ? setAuth({ type: 'none' }) : next;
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

/** A server that the import made up, because the spec names no absolute one. */
function isStandIn(spec: OpenApiImport, { key, value }: ImportedRow): boolean {
  if (!spec.placeholderServer || !SERVER_VARIABLE.test(key)) return false;
  const root = spec.variables.find((row) => row.key === 'baseUrl')?.value ?? '';
  const [origin, own] = [root, value].map((url) => /^[a-z]+:\/\/[^/]+/i.exec(url)?.[0]);
  return origin === own;
}

function mergeVariables(
  collection: Collection,
  base: OpenApiImport | undefined,
  spec: OpenApiImport,
  theirs: Collection,
  notes: Notes
): Collection['variables'] {
  const mine = collection.variables ?? [];
  const isMine = (key: string) => mine.some((own) => own.key === key);
  const isKnown = (key: string) =>
    isMine(key) || base?.variables.some((row) => row.key === key) === true;
  const kept: string[] = [];
  const merged = mergeRows({
    base: base?.variables,
    mine,
    // A stand-in server never replaces a real one.
    theirs: (theirs.variables ?? []).filter((row) => !(isStandIn(spec, row) && isMine(row.key))),
    noun: 'variable',
    keep: (field, value) => kept.push(describeKept(field, value)),
    keepLeftOut: true,
  });
  // A request that uses the name already gets it from an environment, which a
  // variable of the collection would hide: the request could go to another server.
  const referenced = referencedNames(collection);
  const off = merged.filter(({ key }) => !isKnown(key) && referenced.has(key));
  const variables = merged.map((row) => (off.includes(row) ? { ...row, enabled: false } : row));
  if (off.length > 0) {
    const names = off.map(({ key }) => key).join(', ');
    notes.edits.push(`Added switched off, as your requests use the name already: ${names}`);
  }
  for (const { key, value } of variables) {
    const before = mine.find((own) => own.key === key);
    if (!SERVER_VARIABLE.test(key) || !before) continue;
    if (before.value !== value && !before.enabled) {
      kept.push(describeKept(`${key} switched off`, value));
    } else if (before.value !== value) {
      notes.servers.push(`Requests go to ${value} instead of ${before.value} (${key})`);
    }
    const inSpec = spec.variables.find((own) => own.key === key)?.value;
    const isNews = inSpec !== undefined && !isStandIn(spec, { key, value: inSpec, enabled: true });
    if (!base && isNews && inSpec !== value) {
      kept.push(describeKept(key, inSpec));
    }
  }
  for (const row of base ? spec.variables : []) {
    if (!SERVER_VARIABLE.test(row.key) || isStandIn(spec, row) || isMine(row.key)) continue;
    const was = base?.variables.find(({ key }) => key === row.key);
    if (was && was.value !== row.value) kept.push(describeKept(row.key, row.value));
  }
  if (kept.length > 0) notes.edits.push(`Kept your ${kept.join(', ')}`);
  return variables;
}

/** An operation whose request the user deleted: no item has this id. */
const DELETED = '';

/** What the next import compares with: the new spec, and what is gone from it. */
function nextImport(
  spec: OpenApiImport,
  base: OpenApiImport | undefined,
  itemIds: ReadonlyMap<ImportedOperation, string>,
  publicOperations: ReadonlySet<ImportedOperation>,
  gone: ImportedOperation[]
): OpenApiImport {
  // A stand-in server is not news: the earlier import knew the real one.
  const knewServer = spec.placeholderServer && base && !base.placeholderServer;
  const known = (row: ImportedRow) =>
    (isStandIn(spec, row) && base?.variables.find(({ key }) => key === row.key)) || row;
  return {
    ...spec,
    ...(knewServer && { placeholderServer: false, variables: spec.variables.map(known) }),
    operations: [
      ...spec.operations.map((operation) => ({
        ...operation,
        itemId: itemIds.get(operation) ?? operation.itemId,
        // As the update wrote it, so that the next one does not take it for an edit.
        ...(publicOperations.has(operation) && {
          request: { ...operation.request, auth: { ...NO_AUTH } },
        }),
      })),
      ...gone,
    ],
  };
}

/** Lines for the review, in the order it shows them. */
interface Notes {
  servers: string[];
  edits: string[];
  moved: string[];
}

/**
 * The user's request for each operation of the last import, or of the new spec
 * where there is no copy. An id alone is not enough: a collection folder that is
 * read again gives it to the request of that name, which may be another one.
 */
function linkRequests(
  collection: Collection,
  requests: Requests,
  base: OpenApiImport | undefined,
  spec: OpenApiImport
): Map<ImportedOperation, Placed> {
  const operations = (base ?? spec).operations;
  const servers = [...spec.variables, ...(base?.variables ?? []), ...(collection.variables ?? [])]
    .filter(({ key, value }) => SERVER_VARIABLE.test(key) && value)
    .map(({ value }) => value);
  const finder = new OperationFinder(operations, servers);
  const linked = new Map<ImportedOperation, Placed>();
  const elsewhere = new Map<ImportedOperation, Placed>();
  for (const operation of base?.operations ?? []) {
    const placed = requests.get(operation.itemId);
    if (!placed) continue;
    (finder.isElsewhere(placed.item, operation) ? elsewhere : linked).set(operation, placed);
  }
  // The other operation has its own request, so this is an edit of the user.
  for (const [operation, placed] of elsewhere) {
    if (finder.operationsFor(placed.item).every((other) => linked.has(other))) {
      linked.set(operation, placed);
    }
  }
  const taken = new Set([...linked.values()].map(({ item }) => item.id));
  const open = new Set(operations.filter((entry) => !entry.gone && !linked.has(entry)));
  const free = [...requests.values()].map(({ item }) => item).filter(({ id }) => !taken.has(id));
  for (const [operation, { id }] of finder.find(open, free)) {
    const placed = requests.get(id);
    if (placed) linked.set(operation, placed);
  }
  return linked;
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
): Updated {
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
  const theirs = alignServerNames(imported, base, mine);
  const spec = readOpenApiImport(theirs);
  if (!spec) throw new Error('This import has no OpenAPI spec to update from');

  const notes: Notes = { servers: [], edits: [], moved: [] };
  const variables = mergeVariables(mine, base, spec, theirs, notes);
  const requests = placeRequests(mine);
  const linked = linkRequests(mine, requests, base, spec);
  const pairs = pairOperations(base?.operations ?? [], spec.operations);
  const items = importedItems(theirs);
  const placedBy = new Map<string, Placed>();
  const itemIds = new Map<ImportedOperation, string>();
  for (const operation of spec.operations) {
    const previous = pairs.get(operation);
    const placed = linked.get(previous ?? operation);
    if (placed) placedBy.set(operation.itemId, placed);
    if (placed || previous) itemIds.set(operation, placed?.item.id ?? DELETED);
  }
  const servers = new Set([
    ...(mine.variables ?? []).map(({ key }) => key),
    ...referencedNames(mine),
  ]);
  const isKnownServer = (url: string) => servers.has(serverOf(url) ?? '');
  const folders = new Folders(theirs, placedBy, isKnownServer);

  const publicOperations = new Set<ImportedOperation>();
  let collection = mine;
  let changed = 0;
  let added = 0;
  const redirected = new Map<string, string[]>();
  const elsewhere = new Map<string, string[]>();
  const note = (at: Map<string, string[]>, server: string, name: string) =>
    at.set(server, [...(at.get(server) ?? []), name]);
  for (const operation of spec.operations) {
    const source = items.get(operation.itemId);
    const placed = placedBy.get(operation.itemId);
    const previous = pairs.get(operation);
    // Known, but without a request: the user deleted it.
    if (!source || (previous && !placed)) continue;
    if (!placed) {
      collection = folders.add(collection, source.item, source.folder);
      added++;
      const server = serverOf(source.item.request.url);
      if (server && !isKnownServer(source.item.request.url)) {
        note(elsewhere, server, source.item.name);
        const written = placeRequests(collection).get(source.item.id);
        if (written && isNoAuth(written.item)) publicOperations.add(operation);
      }
      continue;
    }
    const { item } = placed;
    const { name, request, isPublic } = updateRequest(
      placed,
      previous,
      operation,
      source.item.request,
      notes
    );
    if (isPublic) publicOperations.add(operation);
    const server = serverOf(request.url);
    if (server && server !== serverOf(item.request.url)) {
      note(redirected, server, name);
    }
    if (name === item.name && sameContent(request, item.request)) continue;
    collection = updateItem(collection, item.id, { name, request });
    changed++;
  }
  const addressOf = (server: string) =>
    variables?.find(({ key, enabled }) => key === server && enabled)?.value ?? `{{${server}}}`;
  for (const [server, names] of redirected) {
    notes.servers.push(`These go to ${addressOf(server)} now: ${listNames(names)}`);
  }
  for (const [server, names] of elsewhere) {
    notes.servers.push(`New requests to ${addressOf(server)}: ${listNames(names)}`);
  }

  // One that the user deleted is remembered too, so that it stays deleted when it comes back.
  const inSpec = new Set(pairs.values());
  const gone = (base?.operations ?? []).filter((operation) => !inSpec.has(operation));
  const newlyGone = gone.flatMap((operation) =>
    operation.gone ? [] : (linked.get(operation)?.item.name ?? [])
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
      openapiImport: nextImport(
        spec,
        base,
        itemIds,
        publicOperations,
        gone.map((operation) => ({
          ...operation,
          itemId: linked.get(operation)?.item.id ?? DELETED,
          gone: true,
        }))
      ),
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
