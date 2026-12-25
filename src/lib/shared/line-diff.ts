/**
 * Line diff (Myers) for the compare dialog, in-tree on purpose (no `diff`
 * dependency). Lines both texts start or end with cost nothing; time and memory
 * grow with the number of changed lines, so it gives up after MAX_EDITS of them.
 */

export type LineDiffOp = 'equal' | 'added' | 'removed';

export interface LineDiffEntry {
  op: LineDiffOp;
  text: string;
}

export interface LineDiff {
  entries: LineDiffEntry[];
  /** Too many changes to line up: all removed lines are followed by all added ones. */
  gaveUp: boolean;
}

/** The search keeps about MAX_EDITS² integers: 4 MB. */
export const MAX_EDITS = 1000;

function toLines(s: string): string[] {
  // Treat empty input as zero lines (avoid a spurious "1 line" diff for "").
  if (!s) return [];
  return s.split(/\r?\n/);
}

const entries = (op: LineDiffOp, lines: string[]): LineDiffEntry[] =>
  lines.map((text) => ({ op, text }));

/** The shortest edit from `a` to `b`, or undefined past MAX_EDITS. */
function shortestEdit(a: string[], b: string[]): LineDiffEntry[] | undefined {
  const max = Math.min(a.length + b.length, MAX_EDITS);
  // Per diagonal k = x - y, the furthest x reached; and what it was before each round.
  const mid = max + 1;
  const furthest = new Int32Array(2 * max + 3);
  const rounds: Int32Array[] = [];
  const at = (reached: Int32Array, center: number, k: number) => reached[center + k] ?? 0;
  const fromAbove = (reached: Int32Array, center: number, k: number, d: number) =>
    k === -d || (k !== d && at(reached, center, k - 1) < at(reached, center, k + 1));

  for (let d = 0; d <= max; d++) {
    rounds.push(furthest.slice(mid - d - 1, mid + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x = fromAbove(furthest, mid, k, d)
        ? at(furthest, mid, k + 1)
        : at(furthest, mid, k - 1) + 1;
      while (x < a.length && x - k < b.length && a[x] === b[x - k]) x++;
      furthest[mid + k] = x;
      if (x >= a.length && x - k >= b.length) return walkBack(d);
    }
  }
  return undefined;

  function walkBack(edits: number): LineDiffEntry[] {
    const out: LineDiffEntry[] = [];
    let x = a.length;
    let y = b.length;
    for (let d = edits; d >= 0; d--) {
      const reached = rounds[d] as Int32Array;
      const k = x - y;
      const added = fromAbove(reached, d + 1, k, d);
      const prevX = at(reached, d + 1, added ? k + 1 : k - 1);
      const prevY = prevX - (added ? k + 1 : k - 1);
      while (x > prevX && y > prevY) {
        x--;
        y--;
        out.push({ op: 'equal', text: a[x] as string });
      }
      if (d === 0) break;
      out.push(
        added
          ? { op: 'added', text: b[prevY] as string }
          : { op: 'removed', text: a[prevX] as string }
      );
      x = prevX;
      y = prevY;
    }
    return out.reverse();
  }
}

export function diffLines(left: string, right: string): LineDiff {
  const a = toLines(left);
  const b = toLines(right);
  if (left === right) return { entries: entries('equal', a), gaveUp: false };

  const shorter = Math.min(a.length, b.length);
  let head = 0;
  while (head < shorter && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < shorter - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const [midA, midB] = [a.slice(head, a.length - tail), b.slice(head, b.length - tail)];
  const middle = shortestEdit(midA, midB);
  return {
    entries: [
      ...entries('equal', a.slice(0, head)),
      ...(middle ?? [...entries('removed', midA), ...entries('added', midB)]),
      ...entries('equal', a.slice(a.length - tail)),
    ],
    gaveUp: middle === undefined,
  };
}
