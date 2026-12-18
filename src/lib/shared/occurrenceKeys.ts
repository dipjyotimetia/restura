/**
 * Stable React keys for a list that can hold equal items: the item's own key,
 * plus how many equal ones came before it.
 */
export function occurrenceKeys<T>(
  items: readonly T[],
  keyOf: (item: T) => string
): Array<[string, T, number]> {
  const seen = new Map<string, number>();
  return items.map((item, index) => {
    const base = keyOf(item);
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return [`${base}#${n}`, item, index];
  });
}
