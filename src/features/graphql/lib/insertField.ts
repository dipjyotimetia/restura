/**
 * Insert a field (picked in the schema explorer) into a query document.
 *
 * The field goes inside the innermost selection set — the last `{ … }` that
 * contains no further selection set — never after the document's closing brace.
 * Braces inside `#` comments, string literals and argument lists are ignored.
 * Returns `null` when the document has no selection set to put it in.
 */
export function insertFieldIntoSelection(query: string, field: string): string | null {
  let parenDepth = 0;
  // Stack of open selection sets: index of `{` and whether a nested set opened.
  const stack: { open: number; hasChild: boolean }[] = [];
  let target: { open: number; close: number } | null = null;
  let i = 0;
  while (i < query.length) {
    const ch = query[i] as string;
    if (ch === '#') {
      while (i < query.length && query[i] !== '\n' && query[i] !== '\r') i++;
      continue;
    }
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
    if (ch === '(') parenDepth++;
    else if (ch === ')') parenDepth = Math.max(0, parenDepth - 1);
    else if (parenDepth === 0 && ch === '{') {
      const parent = stack[stack.length - 1];
      if (parent) parent.hasChild = true;
      stack.push({ open: i, hasChild: false });
    } else if (parenDepth === 0 && ch === '}' && stack.length > 0) {
      const set = stack.pop();
      if (set && !set.hasChild) target = { open: set.open, close: i };
    }
    i++;
  }
  if (!target) return null;

  const body = query.slice(target.open + 1, target.close);
  if (!body.includes('\n')) {
    // `{ a b }` / `{}` — keep it inline.
    const trimmed = body.trim();
    return `${query.slice(0, target.open + 1)} ${trimmed ? `${trimmed} ` : ''}${field} ${query.slice(target.close)}`;
  }
  const lineStart = query.lastIndexOf('\n', target.close - 1) + 1;
  const closeIndent = /^[ \t]*/.exec(query.slice(lineStart, target.close))?.[0] ?? '';
  const bodyIndent = /\n([ \t]*)\S/.exec(body)?.[1] ?? `${closeIndent}  `;
  const before = query.slice(0, target.close).replace(/[ \t]+$/, '');
  return `${before.endsWith('\n') ? before : `${before}\n`}${bodyIndent}${field}\n${closeIndent}${query.slice(target.close)}`;
}
