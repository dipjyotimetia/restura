/**
 * The JSON Pointer of the first integer too large for a JavaScript number, which
 * was rounded when the file was read; undefined when there is none.
 */
export function roundedInteger(root: unknown): string | undefined {
  const seen = new Set<object>();
  const visit = (value: unknown, path: string): string | undefined => {
    if (typeof value === 'number') {
      return Number.isInteger(value) && !Number.isSafeInteger(value) ? path : undefined;
    }
    if (typeof value !== 'object' || value === null || seen.has(value)) return undefined;
    seen.add(value);
    for (const [key, child] of Object.entries(value)) {
      const found = visit(child, `${path}/${key.replace(/~/g, '~0').replace(/\//g, '~1')}`);
      if (found !== undefined) return found;
    }
    return undefined;
  };
  return visit(root, '');
}
