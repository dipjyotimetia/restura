/** Which request belongs to which operation, across two versions of a spec. */
import { matchPathTemplate } from '@shared/contracts/operationMatcher';
import type { CollectionItem, HttpRequest, ImportedOperation } from '@/types';

/** `get_1`, `list_2`: numbered by a generator, so the next spec may give it to another path. */
const NUMBERED_ID = /_\d+$/;

const exactPlace = ({ method, path }: ImportedOperation) => `${method} ${path}`;
/** Without parameter names: `/users/{id}` and `/users/{userId}` are one place. */
const place = ({ method, path }: ImportedOperation) =>
  `${method} ${path.replace(/\{[^}]*\}/g, '{}').replace(/(.)\/$/, '$1')}`;
const statedId = ({ operationId }: ImportedOperation) =>
  operationId && !NUMBERED_ID.test(operationId) ? operationId : undefined;

/**
 * Pairs each operation of the new spec with the one it was in the last import.
 * The place wins over the operation ID, since generators rename IDs more often
 * than an API moves. A pair is only made when nothing else has the same key.
 */
export function pairOperations(
  before: readonly ImportedOperation[],
  after: readonly ImportedOperation[]
): Map<ImportedOperation, ImportedOperation> {
  const pairs = new Map<ImportedOperation, ImportedOperation>();
  const paired = new Set<ImportedOperation>();
  for (const keyOf of [exactPlace, place, statedId]) {
    const index = (operations: readonly ImportedOperation[]) => {
      const byKey = new Map<string, ImportedOperation | null>();
      for (const operation of operations) {
        const key = keyOf(operation);
        if (key !== undefined) byKey.set(key, byKey.has(key) ? null : operation);
      }
      return byKey;
    };
    const left = index(before.filter((operation) => !paired.has(operation)));
    for (const [key, next] of index(after.filter((operation) => !pairs.has(operation)))) {
      const previous = left.get(key);
      if (!next || !previous) continue;
      pairs.set(next, previous);
      paired.add(previous);
    }
  }
  return pairs;
}

export type HttpItem = CollectionItem & { request: HttpRequest };

/** The path that a request's URL has below the server, or undefined when it has none. */
function pathBelowServer(url: string, serverPath: string): string | undefined {
  const withoutQuery = url.split(/[?#]/)[0] ?? '';
  const reference = /^\{\{[^{}]+\}\}/.exec(withoutQuery)?.[0];
  if (reference) return withoutQuery.slice(reference.length) || '/';
  const path = /^https?:\/\/[^/]+(.*)$/i.exec(withoutQuery)?.[1];
  if (path === undefined) return undefined;
  return path.startsWith(`${serverPath}/`) ? path.slice(serverPath.length) : path || '/';
}

/**
 * Finds requests for operations that have none, by method and URL: the
 * collection was imported before Restura kept a copy of the spec, or its files
 * came back with other ids. Each request is given to its most exact operation.
 */
export function findRequests(
  operations: readonly ImportedOperation[],
  items: readonly HttpItem[],
  baseUrl: string | undefined
): Map<ImportedOperation, HttpItem> {
  const serverPath = (/^https?:\/\/[^/]+(.*)$/i.exec(baseUrl ?? '')?.[1] ?? '').replace(/\/$/, '');
  const found = new Map<ImportedOperation, HttpItem>();
  // First the requests that still have the URL of the import, then by path.
  const byUrl = new Map(
    operations.map((operation) => [
      `${operation.request.method} ${operation.request.url}`,
      operation,
    ])
  );
  const edited: HttpItem[] = [];
  for (const item of items) {
    const operation = byUrl.get(`${item.request.method} ${item.request.url}`);
    if (!operation) edited.push(item);
    else if (!found.has(operation) || item.name === operation.request.name) {
      found.set(operation, item);
    }
  }
  const open = operations.filter((operation) => !found.has(operation));
  for (const item of edited) {
    const path = pathBelowServer(item.request.url, serverPath);
    if (path === undefined) continue;
    let best: { operation: ImportedOperation; parameters: number } | undefined;
    for (const operation of open) {
      if (operation.request.method !== item.request.method.toUpperCase()) continue;
      if (!matchPathTemplate(operation.path, path)) continue;
      const parameters = operation.path.split('{').length;
      if (!best || parameters < best.parameters) best = { operation, parameters };
    }
    if (best && !found.has(best.operation)) found.set(best.operation, item);
  }
  return found;
}
