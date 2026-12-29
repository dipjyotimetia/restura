/** Keeps `baseUrl2`, `baseUrl3`, … pointing at the same servers from one import to the next. */
import type { Collection, CollectionItem, ImportedRow, OpenApiImport } from '@/types';
import { httpItems } from './matchOperations';
import { serverOf } from './mergeValues';

/** The variables an OpenAPI import makes for servers. */
export const SERVER_VARIABLE = /^baseUrl\d*$/;
const EXTRA_SERVER = /^baseUrl\d+$/;

/** The variables that requests, folders and the collection's auth refer to. */
export function referencedNames({ items, auth }: Collection): ReadonlySet<string> {
  const text = JSON.stringify([items, auth]);
  return new Set([...text.matchAll(/\{\{\s*([^{}\s]+)\s*\}\}/g)].map(([, name = '']) => name));
}

/**
 * An import numbers the extra servers in the order it meets them. When a new one
 * comes first, the name `baseUrl2` would move to it, and requests would go to
 * another server than the one the user set up, with their credentials. So a
 * server keeps the name it had, and a new one gets a name that nothing in the
 * user's collection has or refers to.
 */
export function alignServerNames(
  imported: Collection,
  previous: OpenApiImport | undefined,
  mine: Collection
): Collection {
  const spec = imported.openapiImport;
  if (!spec) return imported;
  const isExtra = ({ key }: ImportedRow) => EXTRA_SERVER.test(key);
  const own = mine.variables ?? [];
  const taken = new Set([...(previous?.variables ?? []), ...own].map(({ key }) => key));
  for (const name of referencedNames(mine)) taken.add(name);

  // What the last import said wins: the user may have changed the value.
  const known = [...(previous?.variables ?? [])];
  for (const row of own) {
    if (row.enabled && !known.some(({ key }) => key === row.key)) known.push(row);
  }
  const before = new Map(
    known
      .filter(isExtra)
      .reverse()
      .map(({ key, value }) => [value, key])
  );
  const servers = spec.variables.filter(isExtra);
  const stillUsed = new Set(servers.map(({ value }) => before.get(value)));
  const places = new Set(
    previous
      ? previous.operations.map(({ request }) => `${request.method} ${request.url}`)
      : httpItems(mine.items).map(({ request }) => `${request.method} ${request.url}`)
  );
  const names = new Map<string, string>();
  for (const { key, value } of servers) {
    const name = before.get(value);
    // The server of an operation that was there already got another address.
    const isSameServer = () =>
      !stillUsed.has(key) &&
      // One that an earlier spec left out is only the user's by now.
      (!previous || previous.variables.some((row) => row.key === key)) &&
      spec.operations.some(
        ({ request }) =>
          serverOf(request.url) === key && places.has(`${request.method} ${request.url}`)
      );
    if (name) names.set(key, name);
    else if (isSameServer()) names.set(key, key);
  }
  let next = 2;
  for (const { key } of servers) {
    if (names.has(key)) continue;
    while (taken.has(`baseUrl${next}`) || [...names.values()].includes(`baseUrl${next}`)) next++;
    names.set(key, `baseUrl${next}`);
  }
  if ([...names].every(([key, name]) => key === name)) return imported;

  const rename = <T extends { key: string }>(variable: T): T => ({
    ...variable,
    key: names.get(variable.key) ?? variable.key,
  });
  const renameUrl = <T extends { url: string }>(request: T): T => ({
    ...request,
    url: request.url.replace(/^\{\{(baseUrl\d+)\}\}/, (all, key: string) =>
      names.has(key) ? `{{${names.get(key)}}}` : all
    ),
  });
  const renameItem = (item: CollectionItem): CollectionItem => ({
    ...item,
    ...(item.items && { items: item.items.map(renameItem) }),
    ...(item.request?.type === 'http' && { request: renameUrl(item.request) }),
  });
  return {
    ...imported,
    items: imported.items.map(renameItem),
    ...(imported.variables && { variables: imported.variables.map(rename) }),
    openapiImport: {
      ...spec,
      variables: spec.variables.map(rename),
      operations: spec.operations.map((operation) => ({
        ...operation,
        request: renameUrl(operation.request),
      })),
    },
  };
}
