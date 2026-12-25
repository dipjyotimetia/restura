/** The order of the files in one directory: `info.seq`, then the file name. */

export interface Sibling {
  /** `info.seq` in the file, when it has one. */
  seq?: number | undefined;
  /** File or directory name. */
  sortName: string;
}

/** Readdir order differs between file systems, so ties are broken by name. */
export function compareSiblings(a: Sibling, b: Sibling): number {
  const bySeq = (a.seq ?? Number.MAX_SAFE_INTEGER) - (b.seq ?? Number.MAX_SAFE_INTEGER);
  return bySeq || a.sortName.localeCompare(b.sortName);
}

export interface PlacedSibling extends Sibling {
  /** It has a file already, whose `seq` is worth keeping. */
  onDisk: boolean;
}

/**
 * The `seq` of each sibling so that the reader gives them back in this order,
 * leaving files on disk alone where possible: adding or deleting one request
 * must not rewrite the others. `undefined` leaves `seq` out of the file.
 */
export function assignSequence(siblings: readonly PlacedSibling[]): (number | undefined)[] {
  let highest = 0;
  let previousHasNone = false;
  const kept = siblings.map(({ onDisk, seq }): number | undefined => {
    const next = onDisk ? seq : previousHasNone ? undefined : highest + 1;
    previousHasNone = next === undefined;
    if (next !== undefined) highest = Math.max(highest, next);
    return next;
  });
  const isInOrder = siblings.every(({ sortName }, index) => {
    const before = siblings[index - 1];
    return (
      !before ||
      compareSiblings(
        { seq: kept[index - 1], sortName: before.sortName },
        { seq: kept[index], sortName }
      ) < 0
    );
  });
  return isInOrder ? kept : siblings.map((_, index) => index + 1);
}
