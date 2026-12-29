/** Which request belongs to which operation, across two versions of a spec. */
import type { CollectionItem, HttpRequest, ImportedOperation } from '@/types';
import { serverOf } from './mergeValues';

/** `get_1`, `list_2`: numbered by a generator, so the next spec may give it to another path. */
const NUMBERED_ID = /_\d+$/;

const withoutTrailingSlash = (path: string) => path.replace(/(.)\/$/, '$1');

const exactPlace = ({ method, path }: ImportedOperation) => `${method} ${path}`;
/** Without parameter names: `/users/{id}` and `/users/{userId}` are one place. */
const place = ({ method, path }: ImportedOperation) =>
  `${method} ${withoutTrailingSlash(path.replace(/\{[^}]*\}/g, '{}'))}`;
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

export const httpItems = (items: readonly CollectionItem[]): HttpItem[] =>
  items.flatMap((item) => [
    ...(item.request?.type === 'http' ? [item as HttpItem] : []),
    ...httpItems(item.items ?? []),
  ]);

const ABSOLUTE = /^https?:\/\/[^/]+/i;

/**
 * The path that a URL has below its server, and whether that is a server of the
 * spec. Undefined for a URL that starts with neither a variable nor a host.
 */
function splitServer(
  url: string,
  servers: readonly string[]
): { path: string; isSpecServer: boolean } | undefined {
  const withoutQuery = url.split(/[?#]/)[0] ?? '';
  const reference = /^\{\{[^{}]+\}\}/.exec(withoutQuery)?.[0];
  if (reference) {
    const path = withoutQuery.slice(reference.length) || '/';
    return { path, isSpecServer: serverOf(url) !== undefined };
  }
  const host = ABSOLUTE.exec(withoutQuery)?.[0];
  if (!host) return undefined;
  const server = servers.find(
    (base) => withoutQuery === base || withoutQuery.startsWith(`${base}/`)
  );
  const path = withoutQuery.slice((server ?? host).length) || '/';
  return { path, isSpecServer: server !== undefined };
}

/** `/r/{id}.json` as a pattern: a parameter can be a part of a segment. */
const pathPattern = (template: string) =>
  new RegExp(
    `^${withoutTrailingSlash(template)
      .split(/\{[^}]*\}/)
      .map((text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('[^/]+')}$`
  );
const literalLength = (template: string) => template.replace(/\{[^}]*\}/g, '').length;

const urlKey = ({ method, url }: { method: string; url: string }) =>
  `${method.toUpperCase()} ${url}`;

/** Tells which of `operations` a request is for, by its method and URL alone. */
export class OperationFinder {
  readonly #byUrl = new Map<string, ImportedOperation[]>();
  readonly #patterns: ReadonlyMap<ImportedOperation, RegExp>;
  readonly #servers: readonly string[];

  /** `servers` are the addresses that the operations are at. */
  constructor(operations: readonly ImportedOperation[], servers: readonly string[]) {
    this.#patterns = new Map(operations.map((entry) => [entry, pathPattern(entry.path)]));
    this.#servers = [...servers].sort((a, b) => b.length - a.length);
    for (const operation of operations) {
      const key = urlKey(operation.request);
      this.#byUrl.set(key, [...(this.#byUrl.get(key) ?? []), operation]);
    }
  }

  /** The operations it fits best: more than one only when the spec has them at one URL. */
  operationsFor(item: HttpItem): readonly ImportedOperation[] {
    const sameUrl = this.#byUrl.get(urlKey(item.request));
    if (sameUrl) return sameUrl;
    const place = splitServer(item.request.url, this.#servers);
    if (!place) return [];
    let best: { operation: ImportedOperation; literals: number } | undefined;
    for (const operation of this.#patterns.keys()) {
      if (!this.#isAt(item, operation, place)) continue;
      const literals = literalLength(operation.path);
      if (!best || literals > best.literals) best = { operation, literals };
    }
    return best ? [best.operation] : [];
  }

  /** The request is at another operation of the spec, and not at this one. */
  isElsewhere(item: HttpItem, operation: ImportedOperation): boolean {
    if (urlKey(item.request) === urlKey(operation.request)) return false;
    const place = splitServer(item.request.url, this.#servers);
    if (!place || this.#isAt(item, operation, { ...place, isSpecServer: true })) return false;
    return this.operationsFor(item).length > 0;
  }

  /**
   * Requests for the operations in `open`. All operations compete for a request,
   * so that a copy of one is not taken for another.
   */
  find(
    open: ReadonlySet<ImportedOperation>,
    items: readonly HttpItem[]
  ): Map<ImportedOperation, HttpItem> {
    const found = new Map<ImportedOperation, HttpItem>();
    const used = new Set<HttpItem>();
    const fits = items.map((item) => ({ item, operations: this.operationsFor(item) }));
    for (const byName of [true, false]) {
      for (const { item, operations } of fits) {
        if (used.has(item)) continue;
        const operation = operations.find(
          (candidate) =>
            open.has(candidate) &&
            !found.has(candidate) &&
            (!byName || candidate.request.name === item.name)
        );
        if (!operation) continue;
        found.set(operation, item);
        used.add(item);
      }
    }
    return found;
  }

  /** On another server only a request with the operation's name is taken for it. */
  #isAt(
    { name, request }: HttpItem,
    operation: ImportedOperation,
    { path, isSpecServer }: { path: string; isSpecServer: boolean }
  ): boolean {
    return (
      operation.request.method === request.method.toUpperCase() &&
      (isSpecServer || operation.request.name === name) &&
      this.#patterns.get(operation)?.test(withoutTrailingSlash(path)) === true
    );
  }
}
