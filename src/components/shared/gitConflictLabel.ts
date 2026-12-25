import { isRecord } from '@shared/object-keys';

/** Collection variables live here in the file; the user knows them only as variables. */
const VARIABLES_PREFIX = /^\/config\/environments\/[^/]*(?=\/variables)/;

/**
 * A conflict's JSON pointer in words the user has seen: the name of the
 * variable, header or param in place of its position in the list.
 */
export function gitConflictLabel(document: unknown, pointer: string): string {
  if (!pointer) return '/';
  let at: unknown = document;
  const names = pointer
    .split('/')
    .slice(1)
    .map((segment) => {
      const key = segment.replaceAll('~1', '/').replaceAll('~0', '~');
      const inList = Array.isArray(at);
      at = inList || isRecord(at) ? (at as Record<string, unknown>)[key] : undefined;
      if (!inList) return key;
      const name = isRecord(at) ? (at.name ?? at.key) : undefined;
      return typeof name === 'string' && name ? name : `#${Number(key) + 1}`;
    });
  return `/${names.join('/')}`.replace(VARIABLES_PREFIX, '');
}
