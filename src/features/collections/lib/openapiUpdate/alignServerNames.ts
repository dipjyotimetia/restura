/** Keeps `baseUrl2`, `baseUrl3`, … pointing at the same servers from one import to the next. */
import type { Collection, CollectionItem, OpenApiImport } from '@/types';

/** The variables an OpenAPI import makes for servers. */
export const SERVER_VARIABLE = /^baseUrl\d*$/;
const EXTRA_SERVER = /^baseUrl\d+$/;

/**
 * An import numbers the extra servers in the order it meets them. When a new one
 * comes first, the name `baseUrl2` would move to it, and requests would go to
 * another server than the one the user set up, with their credentials. So a
 * server keeps the name it had, and a new one gets a free name.
 */
export function alignServerNames(
  imported: Collection,
  previous: OpenApiImport | undefined
): Collection {
  const spec = imported.openapiImport;
  if (!spec || !previous) return imported;
  const extra = (variables: OpenApiImport['variables']) =>
    variables.filter(({ key }) => EXTRA_SERVER.test(key));
  const before = new Map(extra(previous.variables).map(({ key, value }) => [value, key]));
  const servers = extra(spec.variables);
  const names = new Map<string, string>();
  const taken = new Set(previous.variables.map(({ key }) => key));
  const stillUsed = new Set(servers.map(({ value }) => before.get(value)));
  for (const { key, value } of servers) {
    const known = before.get(value);
    if (known) names.set(key, known);
    // The one server of that name got another address.
    else if (taken.has(key) && !stillUsed.has(key)) names.set(key, key);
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
