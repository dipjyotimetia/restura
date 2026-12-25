/**
 * Per-file 3-way merge of two collection layouts (ADR 0047).
 *
 * Every file stores its position among its siblings (`info.seq`), stamped from
 * the array order when the layout is written. Deleting or inserting one request
 * therefore rewrites every sibling after it, on both devices. Positions are
 * derived, so they are merged as an order per folder and never as content:
 * otherwise a delete on one side and an insert on the other would conflict on
 * every later request, and a request whose position merely shifted would look
 * edited when the other side deleted it.
 */
import { JSON_SCHEMA, load } from 'js-yaml';
import { LAYOUT_ROOT_FILE } from '../opencollection/layout';
import type { OpenCollection } from '../opencollection/schemas';
import { serializeOpenCollectionYAML } from '../opencollection/serializer';
import { alignRenames } from './engine-renames';
import type { SyncFileConflict } from './engine-types';
import { createStructuredMerge } from './structured-merge';

type Files = ReadonlyMap<string, string>;
type Doc = Record<string, unknown>;

const FOLDER_META = '/_folder.yaml';

function parseYaml(text: string | undefined): unknown {
  if (text === undefined) return undefined;
  return load(text, { schema: JSON_SCHEMA });
}

/** A document's `info` record, when it has one. */
function infoOf(doc: unknown): Doc | undefined {
  const info = doc !== null && typeof doc === 'object' ? (doc as Doc).info : undefined;
  return info !== null && typeof info === 'object' && !Array.isArray(info)
    ? (info as Doc)
    : undefined;
}

function seqOf(text: string): number {
  const seq = infoOf(parseYaml(text))?.seq;
  return typeof seq === 'number' ? seq : Number.MAX_SAFE_INTEGER;
}

function withSeq(doc: unknown, seq: number | undefined): unknown {
  const info = infoOf(doc);
  return info && seq !== undefined ? { ...(doc as Doc), info: { ...info, seq } } : doc;
}

function sameExceptSeq(a: string, b: string): boolean {
  if (a === b) return true;
  const content = (text: string) => JSON.stringify(withSeq(parseYaml(text), 0));
  return content(a) === content(b);
}

/** The folder a positioned file belongs to; a folder's own metadata sits among its siblings. */
function siblingGroup(path: string): string | null {
  if (path === LAYOUT_ROOT_FILE) return null;
  const node = path.endsWith(FOLDER_META) ? path.slice(0, -FOLDER_META.length) : path;
  return node.slice(0, node.lastIndexOf('/') + 1);
}

/** The merge keeps `path`: neither side deleted it, or the other side edited it. */
function survives(base: string | undefined, local?: string, remote?: string): boolean {
  if (local !== undefined && remote !== undefined) return true;
  const kept = local ?? remote;
  return kept !== undefined && (base === undefined || !sameExceptSeq(kept, base));
}

const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((value, i) => value === b[i]);

/**
 * One folder's merged order, or null when both sides reordered the same
 * requests differently. The side that moved something (else the remote) gives
 * the order; what only the other side has goes after its neighbour there.
 */
function mergeOrder(base: string[], local: string[], remote: string[]): string[] | null {
  const shared = new Set(local.filter((path) => remote.includes(path)));
  const only = (list: string[]) => list.filter((path) => shared.has(path));
  let spine = remote;
  let other = local;
  if (!sameList(only(local), only(remote))) {
    if (sameList(only(remote), only(base))) [spine, other] = [local, remote];
    else if (!sameList(only(local), only(base))) return null;
  }
  const merged = [...spine];
  other.forEach((path, i) => {
    if (shared.has(path)) return;
    const before = i === 0 ? -1 : merged.indexOf(other[i - 1] as string);
    merged.splice(before + 1, 0, path);
  });
  return merged;
}

/** Merged position per path, for the folders both sides changed. */
function mergePositions(base: Files, local: Files, remote: Files): Map<string, number> {
  const groups = new Map<string, Set<string>>();
  for (const path of [...base.keys(), ...local.keys(), ...remote.keys()]) {
    const group = siblingGroup(path);
    if (group === null) continue;
    const paths = groups.get(group) ?? new Set<string>();
    groups.set(group, paths.add(path));
  }
  const positions = new Map<string, number>();
  for (const paths of groups.values()) {
    const changed = (a: Files, b: Files) => [...paths].some((p) => a.get(p) !== b.get(p));
    if (!changed(local, base) || !changed(remote, base) || !changed(local, remote)) continue;
    const kept = [...paths].filter((p) => survives(base.get(p), local.get(p), remote.get(p)));
    // Same order as the layout reader: position, then file name.
    const ordered = (files: Files) =>
      kept
        .flatMap((path) => {
          const text = files.get(path);
          return text === undefined ? [] : [{ path, seq: seqOf(text) }];
        })
        .sort((a, b) => a.seq - b.seq || a.path.localeCompare(b.path))
        .map(({ path }) => path);
    mergeOrder(ordered(base), ordered(local), ordered(remote))?.forEach((path, i) => {
      positions.set(path, i + 1);
    });
  }
  return positions;
}

function serialize(doc: unknown): string {
  return serializeOpenCollectionYAML(doc as OpenCollection);
}

/**
 * Merges `local` and `remote` against `base`. `remoteSha256` identifies the
 * remote version a conflict was raised against (see `SyncFileConflict`).
 */
export function mergeFiles(
  baseFiles: Files,
  localFiles: Files,
  remoteFiles: Files,
  remoteSha256: (path: string) => string | null
): {
  merged: Map<string, string>;
  conflicts: SyncFileConflict[];
  /** Both sides under the paths of `merged` (renames followed). */
  local: Files;
  remote: Files;
} {
  const { base, local, remote, remotePath } = alignRenames(baseFiles, localFiles, remoteFiles);
  const merged = new Map<string, string>();
  const conflicts: SyncFileConflict[] = [];
  const positions = mergePositions(base, local, remote);
  // Local emission order first so the layout stays stable.
  const rest = new Set([...base.keys(), ...remote.keys()].filter((path) => !local.has(path)));
  for (const path of [...local.keys(), ...[...rest].sort()]) {
    const b = base.get(path);
    const l = local.get(path);
    const r = remote.get(path);
    const seq = positions.get(path);
    const conflict = (): SyncFileConflict => ({
      path,
      ...(b !== undefined ? { base: b } : {}),
      ...(l !== undefined ? { local: l } : {}),
      ...(r !== undefined ? { remote: r } : {}),
      remoteSha256: remoteSha256(remotePath(path)),
      localSha256: null,
    });
    let result: string | undefined;
    if (l === r || r === b) result = l;
    else if (l === b) result = r;
    else if (l === undefined || r === undefined) {
      if (survives(b, l, r)) conflicts.push(conflict());
      continue;
    } else {
      const structured = createStructuredMerge(
        parseYaml(b),
        withSeq(parseYaml(l), seq),
        withSeq(parseYaml(r), seq)
      );
      if (structured.conflicts.length > 0) {
        conflicts.push({ ...conflict(), structured });
        continue;
      }
      result = serialize(structured.result);
    }
    if (result === undefined) continue;
    const moved = seq !== undefined && seqOf(result) !== seq;
    merged.set(path, moved ? serialize(withSeq(parseYaml(result), seq)) : result);
  }
  return { merged, conflicts, local, remote };
}

/**
 * One device deleted a folder in which the other added or changed a request:
 * the request stays, and so must the folder's own file. Without it the folder
 * is named after its directory and its auth, variables and scripts are gone.
 */
export function keepFolderFiles(merged: Map<string, string>, sides: readonly Files[]): void {
  for (const path of [...merged.keys()]) {
    for (let end = path.lastIndexOf('/'); end > 0; end = path.lastIndexOf('/', end - 1)) {
      const file = path.slice(0, end) + FOLDER_META;
      if (merged.has(file)) continue;
      const kept = sides.map((side) => side.get(file)).find((text) => text !== undefined);
      if (kept !== undefined) merged.set(file, kept);
    }
  }
}
