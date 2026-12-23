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
 * is matched against the whole name or path, so each path gets one.
 *
 * That still lets through a request that fits the pattern: `List` at the root
 * also matches `admin/List` by name. Those are excluded by path. An exclude can
 * in turn match a selected request; then that one is skipped, since sending a
 * request nobody picked (a delete, say) is worse.
 */
export function selectRequests(
  selected: readonly NamedRequest[],
  all: readonly NamedRequest[]
): RunSelection {
  const wanted = new Set(selected.map((r) => toRelativePath(r.folderPath, r.name)));
  const include = [...wanted].map(wholeText);
  const matchers = include.map(toRegExp);
  const exclude = new Set<string>();
  for (const request of all) {
    const path = toRelativePath(request.folderPath, request.name);
    if (wanted.has(path)) continue;
    if (matchers.some((re) => re.test(path) || re.test(request.name))) exclude.add(wholeText(path));
  }
  return { include, exclude: [...exclude] };
}

/**
 * A CLI pattern for the whole of `text`. The wildcard goes after the first
 * character: at either end it would match every longer name.
 */
function wholeText(text: string): string {
  const [first = '', ...rest] = text;
  return `${first}*${rest.join('')}`;
}

/** The CLI's own reading of a pattern: `**` is anything, `*` anything but a slash. */
function toRegExp(pattern: string): RegExp {
  const body = pattern
    .split(/(\*\*?)/)
    .map((part) => {
      if (part === '**') return '.*';
      return part === '*' ? '[^/]*' : part.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
    })
    .join('');
  return new RegExp(`^${body}$`);
}
