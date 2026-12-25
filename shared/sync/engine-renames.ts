/**
 * Renames, before the per-file merge (ADR 0047). Files carry no id, so a
 * renamed request or folder is one path gone and another one new. Merged by
 * path alone, the other device's edit then reads as "deleted here, changed
 * there", and what it added to the folder lands in a second folder without the
 * first one's auth, variables and scripts.
 *
 * Each device's renames and moves are found by content against the last synced
 * version, and all three versions are brought to one set of paths: where only
 * one device moved something, its path counts for both.
 */
import { JSON_SCHEMA, load } from 'js-yaml';
import { isRecord } from '../object-keys';
import { LAYOUT_ROOT_FILE } from '../opencollection/layout';

type Files = ReadonlyMap<string, string>;
/** Path in the last synced version → path on one device, for files and folders. */
type Moves = Map<string, string>;

const FOLDER_META = '_folder.yaml';
/** At least this much of the content must be the same. */
const SAME_CONTENT = 0.5;
/** The same in too many unrelated requests to say anything, or different after any move. */
const NOT_TELLING = /^\/(?:info\/(?:name|seq|type)$|http\/method$|settings\/)/;
/** More pairs than this are not compared: the merge is then by path alone. */
const MAX_COMPARISONS = 1_000_000;

const parentOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')));
const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1);
const join = (folder: string, name: string) => (folder ? `${folder}/${name}` : name);

function foldersOf(paths: Iterable<string>): Set<string> {
  const folders = new Set<string>();
  for (const path of paths) {
    for (let at = parentOf(path); at; at = parentOf(at)) folders.add(at);
  }
  return folders;
}

/** Every value in a file with where it stands: what two versions of it share. */
function valuesIn(text: string): Set<string> {
  const values = new Set<string>();
  const walk = (value: unknown, at: string) => {
    if (Array.isArray(value)) value.forEach((entry, i) => walk(entry, `${at}/${i}`));
    else if (isRecord(value)) {
      for (const key of Object.keys(value)) walk(value[key], `${at}/${key}`);
    } else if (value !== '' && value !== null && typeof value !== 'boolean') {
      if (!NOT_TELLING.test(at)) values.add(`${at}=${String(value)}`);
    }
  };
  try {
    walk(load(text, { schema: JSON_SCHEMA }), '');
  } catch {
    // Not YAML: it is like nothing else.
  }
  return values;
}

const urlIn = (values: ReadonlySet<string>) =>
  [...values].find((value) => /^\/[a-z]+\/url=/i.test(value));

function shared(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  let count = 0;
  for (const value of a) if (b.has(value)) count += 1;
  return count;
}

/** Pairs that fit best on both sides; two that fit equally well are no answer. */
function bestPairs(
  gone: readonly string[],
  added: readonly string[],
  likeness: (gone: string, added: string) => number
): Array<[string, string]> {
  if (gone.length * added.length > MAX_COMPARISONS) return [];
  const rows = gone.map((from) => added.map((to) => likeness(from, to)));
  const best = (scores: number[]) => {
    const top = Math.max(0, ...scores);
    return top >= SAME_CONTENT && scores.filter((score) => score === top).length === 1
      ? scores.indexOf(top)
      : -1;
  };
  return rows.flatMap((row, i): Array<[string, string]> => {
    const j = best(row);
    if (j < 0 || best(rows.map((other) => other[j] ?? 0)) !== i) return [];
    return [[gone[i] as string, added[j] as string]];
  });
}

/** What one device renamed or moved since `base`. */
function movesOf(base: Files, side: Files): Moves {
  const values = new Map<string, Set<string>>();
  const contentOf = (text: string) => {
    const known = values.get(text) ?? valuesIn(text);
    values.set(text, known);
    return known;
  };
  /** Files still to place: original path → path once its folders are placed. */
  const at = new Map([...base.keys()].map((path) => [path, path]));
  const folders = new Map([...foldersOf(base.keys())].map((path) => [path, path]));
  const inFolder = (paths: Iterable<string>, folder: string) =>
    [...paths].filter((path) => path.startsWith(`${folder}/`));

  const sideFolders = foldersOf(side.keys());
  // One level at a time: a folder can be renamed inside a renamed folder.
  for (let depth = 1; ; depth += 1) {
    const level = [...new Set(folders.values())].filter((path) => path.split('/').length >= depth);
    if (level.length === 0) break;
    const gone = level.filter((path) => path.split('/').length === depth && !sideFolders.has(path));
    const placed = new Set(folders.values());
    const added = [...sideFolders].filter((path) => !placed.has(path));
    const byPlace = new Map([...at].map(([from, to]) => [to, base.get(from) as string]));
    // Every file name that is still there counts as one thing in common, but not alone:
    // unrelated folders hold a "Get" and a "List" too.
    const pairs = bestPairs(gone, added, (from, to) => {
      let names = 0;
      let same = 0;
      let all = 0;
      for (const path of inFolder(byPlace.keys(), from)) {
        const before = contentOf(byPlace.get(path) as string);
        const now = side.get(to + path.slice(from.length));
        all += before.size + 1;
        if (now === undefined) continue;
        names += 1;
        same += shared(before, contentOf(now));
      }
      return same === 0 ? 0 : (names + same) / all;
    });
    for (const [from, to] of pairs) {
      for (const map of [at, folders]) {
        for (const [original, path] of map) {
          if (path === from || path.startsWith(`${from}/`)) {
            map.set(original, to + path.slice(from.length));
          }
        }
      }
    }
  }

  const placed = new Set(at.values());
  const isRequest = (path: string) => path !== LAYOUT_ROOT_FILE && nameOf(path) !== FOLDER_META;
  const goneFiles = [...at].filter(([, path]) => isRequest(path) && !side.has(path));
  const addedFiles = [...side.keys()].filter((path) => isRequest(path) && !placed.has(path));
  for (const [from, to] of bestPairs(
    goneFiles.map(([original]) => original),
    addedFiles,
    (original, path) => {
      const before = contentOf(base.get(original) as string);
      const now = contentOf(side.get(path) as string);
      // Another address is another request, however much else is alike.
      if (urlIn(before) !== urlIn(now)) return 0;
      return shared(before, now) / Math.max(before.size, now.size, 1);
    }
  )) {
    at.set(from, to);
  }

  const moves: Moves = new Map();
  for (const [original, path] of at) if (side.has(path)) moves.set(original, path);
  for (const [original, path] of folders) if (sideFolders.has(path)) moves.set(original, path);
  return moves;
}

export interface AlignedFiles {
  base: Files;
  local: Files;
  remote: Files;
  /** The path the remote stores a file of `remote` under. */
  remotePath: (path: string) => string;
}

/** The three versions under one set of paths; unchanged when nothing was renamed. */
export function alignRenames(base: Files, local: Files, remote: Files): AlignedFiles {
  const same: AlignedFiles = { base, local, remote, remotePath: (path) => path };
  const mine = movesOf(base, local);
  const theirs = movesOf(base, remote);
  if (![...mine, ...theirs].some(([from, to]) => from !== to)) return same;

  const origin = (moves: Moves) => new Map([...moves].map(([from, to]) => [to, from]));
  const sides = [
    { moves: mine, from: origin(mine) },
    { moves: theirs, from: origin(theirs) },
  ] as const;
  const placing = new Set<string>();
  const known = new Map<string, string>();

  /** Where a path of the last synced version belongs now. */
  const target = (path: string): string => {
    if (!path) return '';
    const done = known.get(path);
    if (done !== undefined) return done;
    // Each device moved one folder into the other: leave them where they were.
    if (placing.has(path)) return path;
    placing.add(path);
    const parent = parentOf(path);
    const [folder, name] = sides.reduceRight<[string | undefined, string | undefined]>(
      ([lastFolder, lastName], side) => {
        const now = side.moves.get(path);
        if (now === undefined) return [lastFolder, lastName];
        const stays = parentOf(now) === (side.moves.get(parent) ?? parent);
        return [
          stays ? lastFolder : place(parentOf(now), side),
          nameOf(now) === nameOf(path) ? lastName : nameOf(now),
        ];
      },
      [undefined, undefined]
    );
    placing.delete(path);
    // Moved by both: this device's place wins, as a conflict on the name then asks.
    const result = join(folder ?? target(parent), name ?? nameOf(path));
    known.set(path, result);
    return result;
  };
  /** Where a path of one device belongs: its folder may have been renamed on the other. */
  const place = (path: string, side: (typeof sides)[number]): string => {
    if (!path) return '';
    const original = side.from.get(path);
    return original === undefined
      ? join(place(parentOf(path), side), nameOf(path))
      : target(original);
  };

  const move = (files: Files, to: (path: string) => string): Map<string, string> =>
    new Map([...files].map(([path, text]) => [to(path), text]));
  const remotePaths = new Map([...remote.keys()].map((path) => [place(path, sides[1]), path]));
  const aligned = {
    base: move(base, target),
    local: move(local, (path) => place(path, sides[0])),
    remote: move(remote, (path) => place(path, sides[1])),
    remotePath: (path: string) => remotePaths.get(path) ?? path,
  };
  // Two files on one path (each device made the same new name): keep to the plain merge.
  const complete =
    aligned.base.size === base.size &&
    aligned.local.size === local.size &&
    aligned.remote.size === remote.size;
  return complete ? aligned : same;
}
