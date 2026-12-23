import { toRelativePath } from './cliResult';

interface NamedRequest {
  folderPath: string[];
  name: string;
}

export interface RunSelection {
  /** CLI --include patterns. */
  include: string[];
  /** CLI --exclude patterns. */
  exclude: string[];
}

/**
 * The CLI filter that runs just `selected`. A plain `--include users` is a
 * substring match and would also send `users-delete`. A pattern with a wildcard
 * is matched against the whole name or path, so each path gets a leading `*`
 * (which also keeps a name starting with `-` from reading as an option).
 *
 * That still lets through a request whose name or path ends the same way: `List`
 * at the root also matches `admin/List` by name. Those are excluded by path.
 */
export function selectRequests(
  selected: readonly NamedRequest[],
  all: readonly NamedRequest[]
): RunSelection {
  const wanted = new Set(selected.map((r) => toRelativePath(r.folderPath, r.name)));
  const include = [...wanted];
  const exclude = new Set<string>();
  for (const request of all) {
    const path = toRelativePath(request.folderPath, request.name);
    if (wanted.has(path)) continue;
    const matches = include.some(
      (p) => endsWithPattern(path, p) || endsWithPattern(request.name, p)
    );
    // Never at the cost of a selected request that ends like this one.
    if (matches && !include.some((p) => endsWithPattern(p, path))) exclude.add(path);
  }
  return { include: include.map((p) => `*${p}`), exclude: [...exclude].map((p) => `*${p}`) };
}

/** Whether the CLI pattern `*<path>` may match `text`; a `*` inside a name is a wildcard too. */
function endsWithPattern(text: string, path: string): boolean {
  const body = path
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  return new RegExp(`^[^/]*${body}$`).test(text);
}
