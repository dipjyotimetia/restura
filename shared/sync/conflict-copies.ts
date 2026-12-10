/**
 * Cloud-drive artefacts in a synced collection folder (ADR 0047, phase 1).
 *
 * When two machines edit the same file before the OS sync client reconciles
 * them, the client keeps both and writes the loser next to the original under
 * a provider-specific "conflict copy" name. Clients also leave placeholders
 * (iCloud `.name.icloud` for files not downloaded yet) and partial/temporary
 * files while transferring. With folder sync on, the Electron loader never
 * loads these as collection items: a conflict copy is merged into its original,
 * a placeholder or partial file is skipped until the real file lands.
 *
 * Pure and runtime-neutral: used by the Electron folder watcher and the CLI.
 * The CLI only filters these out of OWS `workflows/` folders; it reads request
 * files (conflict copies included) as an ordinary OpenCollection directory.
 * Paths are relative POSIX paths (Windows separators are normalised).
 */

export type SyncProvider = 'dropbox' | 'nextcloud' | 'syncthing' | 'icloud' | 'onedrive';

export type SyncPathClass =
  | { kind: 'normal' }
  | { kind: 'partial' }
  | { kind: 'placeholder'; provider: 'icloud'; originalPath: string }
  | { kind: 'conflict-copy'; provider: SyncProvider; originalPath: string };

const PARTIAL_PATTERNS: readonly RegExp[] = [
  /\.(?:tmp|temp|part|partial|crdownload|download)$/i,
  /^\.~tmp~/, // Nextcloud / ownCloud in-flight download
  /^\.syncthing\./, // Syncthing in-flight download
  /^~\$/, // Office-style owner/lock files
  /^\.~lock\..*#$/, // LibreOffice-style lock files
];

/** Stem suffixes, checked in order: the first match wins. */
const STEM_PATTERNS: ReadonlyArray<{ provider: SyncProvider; pattern: RegExp }> = [
  // "x (conflicted copy 2026-12-09 123456)" / "x (conflicted copy alice 2026-12-09 123456)"
  {
    provider: 'nextcloud',
    pattern: / \(conflicted copy (?:[^()]+ )?\d{4}-\d{2}-\d{2} \d{6}\)$/,
  },
  // "x (conflicted copy 2026-12-09)" / "x (Alice's conflicted copy 2026-12-09 (1))"
  {
    provider: 'dropbox',
    pattern: / \((?:[^()]+'s )?conflicted copy \d{4}-\d{2}-\d{2}(?: \(\d+\))?\)$/,
  },
  // "x.sync-conflict-20261209-123456-ABCDEFG"
  { provider: 'syncthing', pattern: /\.sync-conflict-\d{8}-\d{6}-[A-Z0-9]{7}$/ },
  // "x 2" (iCloud Drive appends a counter)
  { provider: 'icloud', pattern: / \d+$/ },
  // "x-DESKTOP-ABC123" / "x-LAPTOP-7Q2" / "x-HOSTNAME1" (OneDrive appends the machine name).
  // A bare hostname must be upper case and contain a digit, so "get-API" stays a request.
  {
    provider: 'onedrive',
    pattern: /-(?:(?:DESKTOP|LAPTOP)-[A-Z0-9]+|(?=[A-Z0-9-]*\d)[A-Z][A-Z0-9-]{3,14})$/,
  },
];

function splitPath(relativePath: string): { dir: string; base: string } {
  const normalized = relativePath.replaceAll('\\', '/');
  const slash = normalized.lastIndexOf('/');
  return slash === -1
    ? { dir: '', base: normalized }
    : { dir: normalized.slice(0, slash + 1), base: normalized.slice(slash + 1) };
}

export function classifySyncPath(relativePath: string): SyncPathClass {
  const { dir, base } = splitPath(relativePath);
  if (PARTIAL_PATTERNS.some((pattern) => pattern.test(base))) return { kind: 'partial' };

  const placeholder = /^\.(.+)\.icloud$/.exec(base);
  if (placeholder) {
    return { kind: 'placeholder', provider: 'icloud', originalPath: dir + placeholder[1] };
  }

  const ext = /\.[A-Za-z0-9]+$/.exec(base);
  if (!ext || ext.index === 0) return { kind: 'normal' };
  const stem = base.slice(0, ext.index);
  for (const { provider, pattern } of STEM_PATTERNS) {
    const match = pattern.exec(stem);
    if (!match || match.index === 0) continue;
    return {
      kind: 'conflict-copy',
      provider,
      originalPath: dir + stem.slice(0, match.index) + ext[0],
    };
  }
  return { kind: 'normal' };
}

/** The file a conflict copy was split from, or null when `relativePath` is not one. */
export function originalPathOfConflictCopy(relativePath: string): string | null {
  const classified = classifySyncPath(relativePath);
  return classified.kind === 'conflict-copy' ? classified.originalPath : null;
}

/** True for any sync-client artefact a reader must not load as collection content. */
export function isIgnorableSyncEntry(relativePath: string): boolean {
  return classifySyncPath(relativePath).kind !== 'normal';
}
