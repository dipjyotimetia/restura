import { parse, print } from 'graphql';

/** True when the document holds a `#` comment (a `#` inside a string doesn't count). */
export function hasComments(query: string): boolean {
  let i = 0;
  while (i < query.length) {
    const ch = query[i];
    if (ch === '#') return true;
    if (ch === '"') {
      if (query.startsWith('"""', i)) {
        const end = query.indexOf('"""', i + 3);
        i = end === -1 ? query.length : end + 3;
      } else {
        i++;
        while (i < query.length && query[i] !== '"' && query[i] !== '\n') {
          i += query[i] === '\\' ? 2 : 1;
        }
        i++;
      }
      continue;
    }
    i++;
  }
  return false;
}

// Format/prettify a GraphQL query. `print()` drops `#` comments, so a document
// that has any is returned unchanged rather than silently losing them.
export function formatQuery(query: string): string {
  if (!query.trim() || hasComments(query)) {
    return query;
  }

  try {
    const ast = parse(query);
    return print(ast);
  } catch {
    // If parsing fails, return original query
    return query;
  }
}
