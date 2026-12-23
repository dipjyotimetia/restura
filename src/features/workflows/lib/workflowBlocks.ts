/** Pure edits of the workflow canvas model that must keep its names valid. */
import type { WorkflowBlock } from './owsFlowMapper';

/**
 * `prefix-N` with the first number no sibling uses. Counting blocks is not
 * enough: deleting an earlier block frees a lower number, and a repeated name is
 * refused when the workflow is saved.
 */
export function uniqueBlockName(siblings: readonly WorkflowBlock[], prefix: string): string {
  const used = new Set(siblings.map((block) => block.name));
  let n = 1;
  while (used.has(`${prefix}-${n}`)) n += 1;
  return `${prefix}-${n}`;
}

/**
 * `set` with its first key renamed in place, so the key being edited stays first.
 * Undefined when the name is blank or another key already holds it (renaming onto
 * that key would drop its value).
 */
export function renameFirstSetKey(
  set: Record<string, unknown>,
  name: string
): Record<string, unknown> | undefined {
  const nextKey = name.trim();
  const [first, ...rest] = Object.entries(set);
  if (!nextKey || rest.some(([key]) => key === nextKey)) return undefined;
  return Object.fromEntries([[nextKey, first ? first[1] : null], ...rest]);
}
