import type { PaletteItem } from '@/components/shared/CommandPaletteParts';
import { fuzzyScore } from '@/lib/shared/fuzzy';

const SCATTERED = 1;

/** How well an item answers the query: its name, then its path, then loose letters. */
function match(item: PaletteItem, query: string): { tier: number; score: number } | null {
  const name = item.name.toLowerCase();
  const text = `${name} ${item.path ?? ''} ${item.keywords ?? ''}`.toLowerCase();
  const score = fuzzyScore(query, text);
  const words = query.split(/\s+/);
  if (name === query) return { tier: 5, score: score ?? 0 };
  if (name.includes(query)) return { tier: 4, score: score ?? 0 };
  if (words.every((word) => name.includes(word))) return { tier: 3, score: score ?? 0 };
  if (words.every((word) => text.includes(word))) return { tier: 2, score: score ?? 0 };
  return score === null ? null : { tier: SCATTERED, score };
}

/**
 * Items for the typed query, group by group: the group with the best match comes
 * first, and Enter runs the first item. Items that only contain the letters
 * somewhere are left out when others contain the words.
 */
export function rankPaletteItems(items: readonly PaletteItem[], typed: string): PaletteItem[] {
  const query = typed.trim().toLowerCase();
  if (!query) return [...items];
  const matches = items.flatMap((item) => {
    const found = match(item, query);
    return found ? [{ item, ...found }] : [];
  });
  const best = matches.reduce((top, m) => Math.max(top, m.tier), 0);
  const kept = best > SCATTERED ? matches.filter((m) => m.tier > SCATTERED) : matches;
  const groups = new Map<PaletteItem['group'], typeof kept>();
  for (const found of kept) {
    const group = groups.get(found.item.group);
    if (group) group.push(found);
    else groups.set(found.item.group, [found]);
  }
  // Both sorts are stable: equal items and groups keep the order of the list.
  return [...groups.values()]
    .map((group) => group.sort((a, b) => b.tier - a.tier || b.score - a.score))
    .sort((a, b) => (b[0]?.tier ?? 0) - (a[0]?.tier ?? 0))
    .flatMap((group) => group.map((m) => m.item));
}
