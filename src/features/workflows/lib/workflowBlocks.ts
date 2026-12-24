/** Pure edits of the workflow canvas model that must keep its names valid. */
import type { WorkflowBlock } from './owsFlowMapper';

/**
 * `prefixN` with the first number no sibling uses. No separator: a later step
 * reads this one as `${.request1.body}`, and paths take only letters, digits,
 * `_` and `$`. Counting blocks is not enough: deleting an earlier block frees a
 * lower number, and a repeated name is refused when the workflow is saved.
 */
export function uniqueBlockName(siblings: readonly WorkflowBlock[], prefix: string): string {
  const used = new Set(siblings.map((block) => block.name));
  let n = 1;
  while (used.has(`${prefix}${n}`)) n += 1;
  return `${prefix}${n}`;
}

/**
 * `set` with `from` renamed in place. JavaScript lists number-like keys first, so
 * the caller names the key: "the first one" can change between two keystrokes.
 * Undefined when the name is blank or another key already holds it (renaming onto
 * that key would drop its value).
 */
export function renameSetKey(
  set: Record<string, unknown>,
  from: string,
  name: string
): Record<string, unknown> | undefined {
  const nextKey = name.trim();
  if (!nextKey || (nextKey !== from && Object.hasOwn(set, nextKey))) return undefined;
  const entries = Object.entries(set);
  if (entries.length === 0) return { [nextKey]: null };
  return Object.fromEntries(entries.map(([key, value]) => [key === from ? nextKey : key, value]));
}
