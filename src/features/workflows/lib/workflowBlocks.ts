/** Pure edits of the workflow canvas model that must keep its names valid. */
import type { WorkflowBlock, WorkflowBlockKind, WorkflowFlowModel } from './owsFlowMapper';

export const BLOCK_LABELS: Record<WorkflowBlockKind, string> = {
  do: 'Sequence',
  for: 'For each',
  set: 'Set value',
  try: 'Try and catch',
  wait: 'Wait',
  call: 'Saved request',
};

/** A saved request's name as the user wrote it, from its percent-encoded id. */
export function boundRequestName(resourceId: string): string {
  return decoded(resourceId.split('/').at(-1) ?? resourceId);
}

/** The saved request with its folders, e.g. `My orders/List`. */
export function boundRequestPath(resourceId: string): string {
  return decoded(resourceId);
}

function decoded(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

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

const PREFIX: Record<WorkflowBlockKind, string> = {
  do: 'sequence',
  for: 'each',
  set: 'set',
  try: 'try',
  wait: 'wait',
  call: 'request',
};

const draft = (name: string, kind: WorkflowBlockKind): WorkflowBlock => ({
  id: `draft-${crypto.randomUUID()}`,
  name,
  kind,
  position: { x: 0, y: 0 },
});

/** A path may not be empty, so a new container holds a step that does nothing useful yet. */
const FILLER = {
  wait: (name: string): WorkflowBlock => ({ ...draft(name, 'wait'), wait: { milliseconds: 0 } }),
  item: (): WorkflowBlock => ({ ...draft('save1', 'set'), set: { last: '${.item}' } }),
  recovery: (): WorkflowBlock => ({ ...draft('recover1', 'set'), set: { recovered: true } }),
};

/** The step `createBlock` put into this path; a block the user added is never one. */
function isFiller(kind: WorkflowBlockKind, path: ContainerPath, block: WorkflowBlock): boolean {
  const filler =
    path === 'catchChildren'
      ? FILLER.recovery()
      : kind === 'for'
        ? FILLER.item()
        : FILLER.wait(kind === 'try' ? 'attempt1' : 'wait1');
  const bare = ({ name, set, wait }: WorkflowBlock) => JSON.stringify({ name, set, wait });
  return bare(filler) === bare(block);
}

function allBlocks(blocks: readonly WorkflowBlock[]): WorkflowBlock[] {
  return blocks.flatMap((block) => [
    block,
    ...allBlocks(block.children ?? []),
    ...allBlocks(block.catchChildren ?? []),
  ]);
}

/** A new block of `kind` with its defaults and a name nothing in `model` uses. */
export function createBlock(model: WorkflowFlowModel, kind: WorkflowBlockKind): WorkflowBlock {
  const block = draft(uniqueBlockName(allBlocks(model.blocks), PREFIX[kind]), kind);
  switch (kind) {
    case 'do':
      return { ...block, children: [FILLER.wait('wait1')] };
    case 'for':
      return {
        ...block,
        for: { each: 'item', at: 'index', in: '${.value}' },
        children: [FILLER.item()],
      };
    case 'try':
      return {
        ...block,
        children: [FILLER.wait('attempt1')],
        catchAs: 'error',
        catchChildren: [FILLER.recovery()],
      };
    case 'set':
      return { ...block, set: { value: null } };
    case 'wait':
      return { ...block, wait: { milliseconds: 0 } };
    default:
      return block;
  }
}

/** `block` as the last step of the workflow. */
export function appendBlock(model: WorkflowFlowModel, block: WorkflowBlock): WorkflowFlowModel {
  const position = { x: 260, y: model.blocks.length * 140 + 100 };
  return { ...model, blocks: [...model.blocks, { ...block, position }] };
}

export type ContainerPath = 'children' | 'catchChildren';

/** The paths inside `block` that other blocks can go into, and how each one runs. */
export function containerPaths(
  block: WorkflowBlock
): ReadonlyArray<{ path: ContainerPath; label: string }> {
  if (block.kind === 'do') return [{ path: 'children', label: 'Runs in order' }];
  if (block.kind === 'for') return [{ path: 'children', label: 'Runs once per item' }];
  if (block.kind !== 'try') return [];
  return [
    { path: 'children', label: 'Attempt' },
    { path: 'catchChildren', label: 'Recovery' },
  ];
}

function changePath(
  model: WorkflowFlowModel,
  id: string,
  path: ContainerPath,
  change: (blocks: WorkflowBlock[], kind: WorkflowBlockKind) => WorkflowBlock[]
): WorkflowFlowModel {
  return {
    ...model,
    blocks: model.blocks.map((block) =>
      block.id === id ? { ...block, [path]: change(block[path] ?? [], block.kind) } : block
    ),
  };
}

/** Adds `block` to a path of the container `id`, in place of the step it started with. */
export function addInside(
  model: WorkflowFlowModel,
  id: string,
  path: ContainerPath,
  block: WorkflowBlock
): WorkflowFlowModel {
  return changePath(model, id, path, (blocks, kind) => [
    ...blocks.filter((item) => !isFiller(kind, path, item)),
    block,
  ]);
}

export function removeInside(
  model: WorkflowFlowModel,
  id: string,
  path: ContainerPath,
  childId: string
): WorkflowFlowModel {
  return changePath(model, id, path, (blocks) => blocks.filter((block) => block.id !== childId));
}
