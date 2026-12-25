/**
 * Collection files that exist but cannot be read. A folder still opens without
 * them; until they are fixed nothing Restura does may write or delete them.
 */
export interface UnreadableFile {
  /** Relative POSIX path. A sub-folder that cannot be listed has no extension. */
  path: string;
  /** 1-based. */
  line?: number | undefined;
  reason: string;
  /** `not-loaded`: readable again, but this window still has to load it. */
  kind: 'yaml' | 'schema' | 'io' | 'not-loaded';
}

export const FOLDER_META = '_folder.yaml';

/** The first line of a conflict that Git left in a file. */
export const CONFLICT_MARKER = /^<{7}(?: |$)/m;

/** The reason given for such a file. */
export const CONFLICT_REASON = 'it still has Git conflict markers (<<<<<<<)';

export function hasConflictMarkers(file: UnreadableFile): boolean {
  return file.reason === CONFLICT_REASON;
}

/** One line: file name, line and reason. Never file content. */
export function describeUnreadable({ path, line, reason, kind }: UnreadableFile): string {
  if (kind === 'yaml') {
    return `${path} is not valid YAML${line ? ` (line ${line})` : ''}: ${reason}`;
  }
  if (kind === 'schema') {
    return `${path} is not a valid ${path.endsWith(FOLDER_META) ? 'folder' : 'request'} file: ${reason}`;
  }
  return `Could not read ${path}: ${reason}`;
}

/**
 * The folder an unreadable entry takes with it: the settings (auth, variables,
 * scripts) of `users/_folder.yaml` apply to everything in `users/`.
 */
function blockedFolder(path: string): string | undefined {
  if (path.endsWith(`/${FOLDER_META}`)) return path.slice(0, -FOLDER_META.length);
  return /\.ya?ml$/i.test(path) ? undefined : `${path}/`;
}

/** What the writer must not name anything: the entry itself, or its folder's settings file. */
export function reservedPath(path: string): string {
  const folder = blockedFolder(path);
  return folder ? `${folder}${FOLDER_META}` : path;
}

/** A test for paths that must be left alone while `unreadable` is not fixed. */
export function heldPaths(unreadable: Iterable<string>): (path: string) => boolean {
  const files = new Set<string>();
  const folders: string[] = [];
  for (const path of unreadable) {
    files.add(path);
    const folder = blockedFolder(path);
    if (folder) folders.push(folder);
  }
  return (path) => files.has(path) || folders.some((folder) => path.startsWith(folder));
}
