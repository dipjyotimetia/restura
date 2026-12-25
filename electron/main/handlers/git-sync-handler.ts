/**
 * One-click Git Sync for a git-backed file collection (ADR 0047, phase 2).
 *
 * Orchestrates the existing hardened primitives (ADR 0043) under ONE directory
 * lock: every command goes through `runGit`, every remote URL is validated
 * with `sanitiseRemoteUrl` before anything is committed or fetched, and
 * diverged history is merged through the resumable structured-merge machinery
 * (git-merge-handler.ts, in-lock variants). Credentials stay with the user's
 * credential manager / SSH agent; Restura stores none.
 *
 *   merge in progress? ─ blocked → refuse · conflicted → {conflicts}
 *                      └ ready-to-commit → commit merge ("Continue sync")
 *   detached → refuse · no remote → {no-remote} · local upstream → refuse
 *   validate every fetch/push URL
 *   changed paths in the collection must be OpenCollection-managed files
 *   (or deleted YAML); inline-secret scan over the collection on disk
 *   fetch → if a merge will be needed, refuse dirty paths outside the collection
 *   commit only those paths (failure → unstage, coded error)
 *   behind only → ff · diverged → structured merge (conflicts → stop)
 *   re-scan every outgoing commit's collection files → push
 *   rejected (non-fast-forward) → re-fetch → {push-rejected}
 */

import type { Stats } from 'node:fs';
import { lstat, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { GitSyncCommit, GitSyncPull, GitSyncResult } from '@shared/git-types';
import { loadCollectionDirectory } from '@shared/opencollection/node/fs-reader';
import {
  assertBoundedDocument,
  folderSchema,
  graphqlRequestSchema,
  grpcRequestSchema,
  httpRequestSchema,
  type OpenCollection,
  websocketRequestSchema,
} from '@shared/opencollection/schemas';
import { parseOpenCollectionYAML } from '@shared/opencollection/serializer';
import { ocToInternal } from '@shared/opencollection/to-internal';
import { describeUnreadable } from '@shared/opencollection/unreadable-files';
import { countCollectionInlineSecrets } from '@shared/secrets/collection-redaction';
import { JSON_SCHEMA, load } from 'js-yaml';
import { completeMergeInLock, mergeStateInLock, startMergeInLock } from './git-merge-handler';
import {
  ensureDirectoryAllowed,
  GitError,
  listPaths,
  MAX_GIT_OUTPUT_BYTES,
  PUSH_REJECTED_RE,
  repositoryPrefix,
  runGit,
  sanitiseRefName,
  sanitiseRemoteUrl,
  withGitLock,
} from './git-runtime';
import { isWorkflowFile } from './git-sync-workflows';

export interface GitSyncOptions {
  /** Optional note appended to the auto-generated commit message. */
  message?: string;
  /** Commit message for a resolved merge that Sync completes ("Continue sync"). */
  mergeMessage?: string;
}

const MAX_ERROR_SUMMARY = 800;
/** Beyond this many outgoing commits, only the collection at HEAD is scanned. */
const MAX_SCANNED_COMMITS = 200;
const YAML_RE = /\.ya?ml$/i;

export function buildSyncCommitMessage(changes: number, userMessage?: string): string {
  const head = `Sync from Restura: ${changes} change${changes === 1 ? '' : 's'}`;
  const note = userMessage?.trim();
  return note ? `${head}\n\n${note}` : head;
}

/**
 * Remove credentials from git output: `user[:password]@` in URLs (up to the
 * last `@` before the host, so a password containing `@` does not leak) and
 * bare GitHub / GitLab tokens. Caps the length.
 */
export function scrubGitOutput(text: string): string {
  const scrubbed = text
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/'"]*@/gi, '$1***@')
    .replace(/(x-access-token:)[^@\s'"]+/gi, '$1***')
    .replace(
      /\b(?:gh[pousr]_[A-Za-z0-9]{10,}|github_pat_[A-Za-z0-9_]+|glpat-[A-Za-z0-9_-]+)/g,
      '***'
    )
    .split('\n')
    .map((line) => line.trimEnd())
    .filter(Boolean)
    .join('\n');
  return scrubbed.length > MAX_ERROR_SUMMARY
    ? `${scrubbed.slice(0, MAX_ERROR_SUMMARY)}…`
    : scrubbed;
}

const AUTH_FAILURE_RE =
  /authentication failed|could not read (username|password)|permission denied \(publickey|terminal prompts disabled|invalid username or password|returned error: 40[13]|access denied/i;

/** Run a network command, turning raw git failures into coded errors. */
async function networkGit(dir: string, args: string[]): Promise<string> {
  try {
    return await runGit(dir, args);
  } catch (error) {
    if (!(error instanceof GitError) || error.code !== 'git-error') throw error;
    if (AUTH_FAILURE_RE.test(error.message)) {
      throw new GitError(
        `Authentication with the remote failed. Check your Git credential manager or SSH agent, then try again.\n${error.message}`,
        'auth-failed'
      );
    }
    if (args[0] === 'push' && PUSH_REJECTED_RE.test(error.message)) {
      throw new GitError(error.message, 'push-rejected');
    }
    throw new GitError(error.message, 'remote-error');
  }
}

async function tryGit(dir: string, args: string[]): Promise<string | null> {
  try {
    return await runGit(dir, args);
  } catch (error) {
    if (error instanceof GitError && error.code === 'git-error') return null;
    throw error;
  }
}

async function configGet(dir: string, key: string): Promise<string | null> {
  const value = (await tryGit(dir, ['config', '--get', key]))?.trim();
  return value ? value : null;
}

async function refExists(dir: string, ref: string): Promise<boolean> {
  return (await tryGit(dir, ['rev-parse', '--verify', '--quiet', ref])) !== null;
}

async function aheadBehind(dir: string, ref: string): Promise<{ ahead: number; behind: number }> {
  const raw = (await runGit(dir, ['rev-list', '--left-right', '--count', `HEAD...${ref}`])).trim();
  const [ahead, behind] = raw.split(/\s+/).map((n) => Number(n) || 0);
  return { ahead: ahead ?? 0, behind: behind ?? 0 };
}

interface ChangedPath {
  /** Repo-root-relative path (git's porcelain output). */
  path: string;
}

/** `git status --porcelain=v2 -z --untracked-files=all` → every changed path. */
function parseChangedPaths(raw: string): ChangedPath[] {
  const out: ChangedPath[] = [];
  const records = raw.split('\0');
  for (let i = 0; i < records.length; i++) {
    const line = records[i] ?? '';
    if (line.startsWith('1 ') || line.startsWith('2 ') || line.startsWith('u ')) {
      const fields = line.split(' ');
      const isRename = line.startsWith('2 ');
      const p = fields.slice(isRename ? 9 : line.startsWith('u ') ? 10 : 8).join(' ');
      if (p) out.push({ path: p });
      if (isRename) {
        const orig = records[++i];
        if (orig) out.push({ path: orig });
      }
    } else if (line.startsWith('? ')) {
      out.push({ path: line.slice(2) });
    }
  }
  return out;
}

interface Layout {
  /** Absolute repository root. */
  top: string;
  /** Collection directory relative to the root, with trailing '/', or ''. */
  prefix: string;
}

function inlineSecretsError(count: number, where: string): GitError {
  return new GitError(
    `Sync blocked: ${where} contains ${count} inline secret${count === 1 ? '' : 's'} (tokens, passwords or secret variables stored as plain values). Move them to the secret vault or an environment, then sync again.`,
    'inline-secrets'
  );
}

const REWRITE_HINT =
  'Rewrite the unpushed history first (amend or interactive rebase, or "git reset --soft" to the remote branch and sync again).';

/** A secret in an already-made commit is not fixed by a later commit removing it. */
function historySecretsError(count: number, rev: string): GitError {
  return new GitError(
    `Sync blocked: unpushed commit ${rev.slice(0, 7)} contains ${count} inline secret${count === 1 ? '' : 's'}. Removing it in a later commit is not enough, because that commit would still be pushed. Rewrite the unpushed history first (amend or interactive rebase, or "git reset --soft" to the remote branch and sync again), with the secret moved out of the collection.`,
    'inline-secrets'
  );
}

/** The writer's ownership manifest: file names and hashes only, safe to commit. */
const MANIFEST_FILE = '.restura-managed-files.json';
const ROOT_FILES = ['opencollection.yml', 'opencollection.yaml'];
const FOLDER_META = '_folder.yaml';

/**
 * A name that is a root file name in another letter case (OpenCollection.yml).
 * On a case-insensitive disk (macOS, Windows) the reader takes it as the root;
 * on Linux it is a stray file. Sync never guesses which: it fails closed.
 */
function caseVariantRoot(names: Iterable<string>): string | null {
  for (const name of names) {
    if (!ROOT_FILES.includes(name) && ROOT_FILES.includes(name.toLowerCase())) return name;
  }
  return null;
}

function caseVariantRootMessage(name: string): string {
  return `${name} differs from a collection root file name only in letter case. Rename it to the lower-case opencollection.yml (or remove it)`;
}

function isRequestItem(value: unknown): boolean {
  try {
    assertBoundedDocument(value);
  } catch {
    return false;
  }
  return [httpRequestSchema, grpcRequestSchema, graphqlRequestSchema, websocketRequestSchema].some(
    (schema) => schema.safeParse(value).success
  );
}

/** Reject tree paths git can store (via mktree) but no checkout should produce. */
function assertSafeTreePath(file: string, rev: string): void {
  const segments = file.split('/');
  if (
    file.startsWith('/') ||
    segments.some((segment) => segment === '' || segment === '.' || segment === '..')
  ) {
    throw new GitError(
      `Sync blocked: unpushed commit ${rev.slice(0, 7)} contains an unsafe path (${JSON.stringify(file)}). Rewrite that history before syncing.`,
      'unsafe-path'
    );
  }
}

/** Read one blob into memory; fail closed when it is too large to scan. */
async function readBlob(dir: string, rev: string, file: string): Promise<string | null> {
  const size = await tryGit(dir, ['cat-file', '-s', `${rev}:${file}`]);
  if (size === null) return null; // not in this commit (deleted)
  if (Number(size.trim()) > MAX_GIT_OUTPUT_BYTES) {
    throw new GitError(
      `Sync blocked: ${file} in unpushed commit ${rev.slice(0, 7)} is too large to scan for secrets.`,
      'blob-too-large'
    );
  }
  return runGit(dir, ['cat-file', '-p', `${rev}:${file}`]);
}

/**
 * Count inline secrets in a commit's collection files, entirely in memory:
 * the root document plus the given YAML files are parsed and assembled the
 * way the directory reader does, then counted. Nothing is written to disk.
 */
async function countSecretsAtRevision(
  dir: string,
  layout: Layout,
  rev: string,
  files: string[]
): Promise<number> {
  for (const file of files) assertSafeTreePath(file, rev);
  const unreadable = (file: string, error: unknown) =>
    new GitError(
      `Sync blocked: ${file} in unpushed commit ${rev.slice(0, 7)} cannot be read as a collection file (${error instanceof Error ? error.message : String(error)}). Fixing it in a later commit is not enough, because this commit would still be pushed. ${REWRITE_HINT}`,
      'invalid-collection-file'
    );
  // Every root-level name in this commit, not only the changed ones.
  const listed = await tryGit(dir, [
    'ls-tree',
    '-z',
    '--name-only',
    rev,
    ...(layout.prefix ? ['--', layout.prefix] : []),
  ]);
  const variant = caseVariantRoot(
    [...(listed ?? '').split('\0'), ...files]
      .filter((p) => p.startsWith(layout.prefix))
      .map((p) => p.slice(layout.prefix.length))
  );
  if (variant !== null) {
    throw new GitError(
      `Sync blocked: unpushed commit ${rev.slice(0, 7)} contains ${layout.prefix}${variant}. ${caseVariantRootMessage(variant)}. Fixing it in a later commit is not enough, because this commit would still be pushed. ${REWRITE_HINT}`,
      'invalid-collection-file'
    );
  }
  // Resolve the root exactly like the reader: .yml first, then .yaml. Only the
  // chosen file is the root; a sibling opencollection.yaml is a request file.
  let root: OpenCollection | null = null;
  let rootRel: string | null = null;
  for (const name of ROOT_FILES) {
    const blob = await readBlob(dir, rev, `${layout.prefix}${name}`);
    if (blob === null) continue;
    try {
      root = parseOpenCollectionYAML(blob);
    } catch (error) {
      throw unreadable(`${layout.prefix}${name}`, error);
    }
    rootRel = name;
    break;
  }
  const items: unknown[] = [];
  for (const file of files) {
    const rel = file.slice(layout.prefix.length);
    if (rel === rootRel) continue;
    const blob = await readBlob(dir, rev, file);
    if (blob === null) continue;
    let parsed: unknown;
    try {
      parsed = load(blob, { schema: JSON_SCHEMA });
    } catch (error) {
      throw unreadable(file, error);
    }
    if (path.posix.basename(rel) === FOLDER_META) {
      if (isFolderMeta(parsed)) items.push({ ...(parsed as object), items: [] });
    } else if (isRequestItem(parsed)) {
      items.push(parsed);
    }
  }
  if (!root) {
    if (items.length === 0) return 0;
    throw unreadable(`${layout.prefix}opencollection.yml`, 'missing root document');
  }
  return countWithRootItems(root, items);
}

/**
 * The directory reader replaces the root document's own `items:` with the
 * item files, so inline root items would never be counted. Count them too.
 */
function countWithRootItems(root: OpenCollection, fileItems: unknown[]): number {
  const inline = Array.isArray(root.items) ? (root.items as unknown[]) : [];
  return countCollectionInlineSecrets(
    ocToInternal({ ...root, items: [...inline, ...fileItems], bundled: false } as OpenCollection)
  );
}

/** Same checks as the reader's folder metadata (bounded first, then schema). */
function isFolderMeta(value: unknown): boolean {
  try {
    assertBoundedDocument(value);
  } catch {
    return false;
  }
  return folderSchema.safeParse(value).success;
}

class CaseVariantRootError extends Error {
  constructor(fileName: string) {
    super(caseVariantRootMessage(fileName));
  }
}

/** Root document on disk, resolved like the reader (.yml first, then .yaml). */
async function readWorkingRoot(dir: string): Promise<OpenCollection> {
  const variant = caseVariantRoot(await readdir(dir));
  if (variant !== null) throw new CaseVariantRootError(variant);
  for (const name of ROOT_FILES) {
    const target = path.join(dir, name);
    try {
      if (!(await lstat(target)).isFile()) continue;
    } catch {
      continue;
    }
    return parseOpenCollectionYAML(await readFile(target, 'utf8'));
  }
  throw new Error('No opencollection.yml or opencollection.yaml');
}

/**
 * The writer's manifest is `{ "version": 1, "files": string[] }` (fs-writer.ts).
 * Accept exactly that shape with safe relative paths, nothing else.
 */
async function isWriterManifest(target: string): Promise<boolean> {
  try {
    const parsed = JSON.parse(await readFile(target, 'utf8')) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
    const keys = Object.keys(parsed).sort();
    if (keys.join(',') !== 'files,version') return false;
    const { version, files } = parsed as { version: unknown; files: unknown };
    return (
      version === 1 &&
      Array.isArray(files) &&
      files.every(
        (f) =>
          typeof f === 'string' &&
          f.length > 0 &&
          f.length <= 1024 &&
          !f.startsWith('/') &&
          !f.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')
      )
    );
  } catch {
    return false;
  }
}

/**
 * Check the collection's working-tree changes before anything is staged and
 * return the paths to commit (relative to the collection directory). Only
 * OpenCollection-managed files, or deleted YAML files, may be committed; any
 * other change is refused with its path so it never reaches the remote.
 */
async function collectCommittablePaths(
  dir: string,
  layout: Layout,
  inside: string[]
): Promise<string[]> {
  if (inside.length === 0) return [];
  let managed: Set<string>;
  let secrets: number;
  let problems: Map<string, string>;
  try {
    // Root first: a case-variant root fails closed before the reader can guess.
    const root = await readWorkingRoot(dir);
    // An unreadable file the remote already has blocks nothing: Sync may bring the fix.
    const loaded = await loadCollectionDirectory(dir, { keepGoing: true });
    problems = new Map(loaded.unreadableFiles.map((f) => [f.path, describeUnreadable(f)]));
    managed = new Set(loaded.managedFiles);
    secrets = countWithRootItems(root, loaded.collection.items ?? []);
  } catch (error) {
    if (error instanceof CaseVariantRootError) {
      throw new GitError(
        `Sync blocked: ${error.message}, then sync again.`,
        'invalid-collection-file'
      );
    }
    throw new GitError(
      `Sync blocked: the collection could not be read as OpenCollection files (${error instanceof Error ? error.message : String(error)}). Fix or remove the invalid file, then sync again.`,
      'invalid-collection-file'
    );
  }
  const invalidYaml: string[] = [];
  const unmanaged: string[] = [];
  const committable: string[] = [];
  for (const rel of inside) {
    // null: deleted.
    const file = path.join(layout.top, layout.prefix, rel);
    const entry: Stats | null = await lstat(file).catch(() => null);
    if (entry?.isSymbolicLink()) unmanaged.push(rel);
    else if (rel === MANIFEST_FILE && (!entry || (await isWriterManifest(file))))
      committable.push(rel);
    else if (entry ? managed.has(rel) : YAML_RE.test(rel)) committable.push(rel);
    else if (await isWorkflowFile(dir, rel, entry !== null)) committable.push(rel);
    else if (entry && YAML_RE.test(rel)) invalidYaml.push(problems.get(rel) ?? rel);
    else unmanaged.push(rel);
  }
  if (invalidYaml.length > 0) {
    throw new GitError(
      `Sync blocked: these YAML files are not valid collection files, so Sync will not commit them: ${listPaths(invalidYaml)}. Move, fix or commit them yourself.`,
      'invalid-collection-file'
    );
  }
  if (unmanaged.length > 0) {
    throw new GitError(
      `Sync blocked: these changed files are not part of the collection, so Sync will not commit them: ${listPaths(unmanaged)}. Remove them, add them to .gitignore, or commit them yourself.`,
      'unmanaged-changes'
    );
  }
  if (secrets > 0) throw inlineSecretsError(secrets, 'the collection');
  return committable;
}

/**
 * Scan the collection files of every commit about to be pushed (including a
 * merge commit's own resolution) for inline secrets, in memory. Fails closed:
 * an unreadable, oversized or unsafely named file blocks the push.
 */
async function assertOutgoingCommitsClean(
  dir: string,
  layout: Layout,
  pushRemote: string
): Promise<void> {
  const revs = (
    await runGit(dir, [
      'rev-list',
      `--max-count=${MAX_SCANNED_COMMITS + 1}`,
      'HEAD',
      '--not',
      `--remotes=${pushRemote}`,
    ])
  )
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
  const collectionYaml = (raw: string) =>
    raw.split('\0').filter((p) => p.startsWith(layout.prefix) && YAML_RE.test(p));
  if (revs.length > MAX_SCANNED_COMMITS) {
    throw new GitError(
      `Sync blocked: more than ${MAX_SCANNED_COMMITS} commits would be pushed, which is more than Sync scans for secrets. Push this history yourself from a terminal (after checking it), then use Sync again.`,
      'too-many-commits'
    );
  }
  for (const rev of revs) {
    const parents = (await runGit(dir, ['rev-list', '--parents', '-n', '1', rev]))
      .trim()
      .split(' ')
      .slice(1);
    const changed = collectionYaml(
      await runGit(dir, [
        'diff-tree',
        '-r',
        '-z',
        '--name-only',
        '--no-commit-id',
        ...(parents.length > 1 ? ['-c'] : parents.length === 0 ? ['--root'] : []),
        rev,
        '--',
        '.',
      ])
    );
    if (changed.length === 0) continue;
    const count = await countSecretsAtRevision(dir, layout, rev, changed);
    if (count > 0) throw historySecretsError(count, rev);
  }
}

function resolveRemote(remotes: string[], configured: string | null): string {
  if (configured === '.') {
    throw new GitError(
      'This branch tracks a local branch, not a remote. Set an upstream on a remote to sync.',
      'local-upstream'
    );
  }
  const remote = configured ?? (remotes.includes('origin') ? 'origin' : remotes[0]);
  if (!remote || !remotes.includes(remote)) {
    throw new GitError(
      `The branch's remote "${configured ?? ''}" is not a configured remote. Use a named remote to sync.`,
      'invalid-remote-url'
    );
  }
  return sanitiseRefName(remote);
}

async function assertRemoteUrls(dir: string, remote: string, push: boolean): Promise<void> {
  const urls = (
    await runGit(dir, ['remote', 'get-url', ...(push ? ['--push'] : []), '--all', remote])
  )
    .split('\n')
    .map((u) => u.trim())
    .filter(Boolean);
  if (urls.length === 0) throw new GitError('The remote has no URL.', 'invalid-remote-url');
  for (const url of urls) sanitiseRemoteUrl(url);
}

export async function gitSync(
  directoryPath: string,
  options: GitSyncOptions = {}
): Promise<GitSyncResult> {
  const dir = ensureDirectoryAllowed(directoryPath);
  try {
    return await withGitLock(dir, () => syncInLock(dir, options));
  } catch (error) {
    // Every error that reaches the renderer is scrubbed, not only network ones.
    if (error instanceof GitError) throw new GitError(scrubGitOutput(error.message), error.code);
    throw new GitError(
      scrubGitOutput(error instanceof Error ? error.message : String(error)),
      'git-error'
    );
  }
}

async function syncInLock(dir: string, options: GitSyncOptions): Promise<GitSyncResult> {
  let pulled: GitSyncPull = 'none';
  const merge = await mergeStateInLock(dir);
  if (merge.phase === 'blocked') {
    throw new GitError(
      `Finish the active ${merge.operation} before syncing.`,
      'operation-in-progress'
    );
  }
  if (merge.phase === 'conflicted') {
    return {
      status: 'conflicts',
      branch: merge.branch,
      remote: null,
      committed: null,
      state: merge,
    };
  }

  const rawBranch = (await runGit(dir, ['branch', '--show-current'])).trim();
  if (!rawBranch) {
    throw new GitError(
      'Cannot sync while HEAD is detached. Check out a branch first.',
      'detached-head'
    );
  }
  const branch = sanitiseRefName(rawBranch);
  const remotes = (await runGit(dir, ['remote']))
    .split('\n')
    .map((r) => r.trim())
    .filter(Boolean);
  if (remotes.length === 0) return { status: 'no-remote', branch };

  // Remotes come from the branch's own config, never from parsing "origin/x".
  const fetchRemote = resolveRemote(remotes, await configGet(dir, `branch.${branch}.remote`));
  const mergeRef = await configGet(dir, `branch.${branch}.merge`);
  const pushRemote = resolveRemote(
    remotes,
    (await configGet(dir, `branch.${branch}.pushRemote`)) ??
      (await configGet(dir, 'remote.pushDefault')) ??
      fetchRemote
  );
  await assertRemoteUrls(dir, fetchRemote, false);
  await assertRemoteUrls(dir, pushRemote, true);

  if (merge.phase === 'ready-to-commit') {
    await completeMergeInLock(dir, options.mergeMessage?.trim() || merge.suggestedMessage);
    pulled = 'merged';
  }

  const layout: Layout = {
    top: (await runGit(dir, ['rev-parse', '--show-toplevel'])).trim(),
    prefix: await repositoryPrefix(dir),
  };
  const changed = parseChangedPaths(
    await runGit(dir, ['status', '--porcelain=v2', '-z', '--untracked-files=all'])
  );
  const inside = [
    ...new Set(
      changed
        .filter((c) => c.path.startsWith(layout.prefix))
        .map((c) => c.path.slice(layout.prefix.length))
    ),
  ];
  const outside = [
    ...new Set(changed.filter((c) => !c.path.startsWith(layout.prefix)).map((c) => c.path)),
  ];
  const toCommit = await collectCommittablePaths(dir, layout, inside);

  await networkGit(dir, ['fetch', '--prune', fetchRemote]);
  if (pushRemote !== fetchRemote) await networkGit(dir, ['fetch', '--prune', pushRemote]);

  const upstreamName = mergeRef?.startsWith('refs/heads/')
    ? mergeRef.slice('refs/heads/'.length)
    : null;
  const trackName = upstreamName ?? branch;
  const track = (await refExists(dir, `refs/remotes/${fetchRemote}/${trackName}`))
    ? `refs/remotes/${fetchRemote}/${sanitiseRefName(trackName)}`
    : null;

  if (track && (await tryGit(dir, ['merge-base', 'HEAD', track])) === null) {
    throw new GitError(
      `Sync cannot combine this collection with ${fetchRemote}/${trackName}: the two have no history in common (for example, the remote was created with a README). Use an empty remote repository, or clone the remote and move the collection into it. Nothing was committed.`,
      'unrelated-histories'
    );
  }
  const before = track ? await aheadBehind(dir, track) : { ahead: 0, behind: 0 };
  const needsMerge = before.behind > 0 && (before.ahead > 0 || toCommit.length > 0);
  if (needsMerge && outside.length > 0) {
    throw new GitError(
      `Sync needs to merge remote changes, but files outside this collection have uncommitted changes: ${listPaths(outside)}. Commit, stash or discard them first. Nothing was committed.`,
      'outside-changes'
    );
  }

  let committed: GitSyncCommit | null = null;
  if (toCommit.length > 0) {
    await runGit(dir, ['add', '-A', '--', ...toCommit]);
    try {
      await runGit(dir, [
        'commit',
        '-m',
        buildSyncCommitMessage(toCommit.length, options.message),
        '--',
        ...toCommit,
      ]);
    } catch (error) {
      await tryGit(dir, ['reset', '-q', '--', ...toCommit]);
      throw new GitError(
        `Sync could not commit (check your Git user.name / user.email and signing setup): ${error instanceof Error ? error.message : String(error)}`,
        'commit-failed'
      );
    }
    const sha = (await runGit(dir, ['rev-parse', 'HEAD'])).trim();
    committed = { sha, abbreviatedSha: sha.slice(0, 7), changes: toCommit.length };
  }

  if (track && before.behind > 0) {
    if (!needsMerge) {
      await runGit(dir, ['merge', '--ff-only', track]);
      pulled = 'fast-forward';
    } else {
      const sha = (await runGit(dir, ['rev-parse', '--verify', `${track}^{commit}`])).trim();
      const outcome = await startMergeInLock(dir, track, sha);
      if (outcome.kind === 'conflicted') {
        if (outcome.state.phase !== 'conflicted') {
          throw new GitError('The merge stopped in an unexpected state.', 'git-error');
        }
        return {
          status: 'conflicts',
          branch,
          remote: fetchRemote,
          committed,
          state: outcome.state,
        };
      }
      if (outcome.kind === 'ready-to-commit') {
        const suggested =
          outcome.state.phase === 'ready-to-commit'
            ? outcome.state.suggestedMessage
            : `Merge ${fetchRemote}/${trackName}`;
        await completeMergeInLock(dir, options.mergeMessage?.trim() || suggested);
        pulled = 'merged';
      } else {
        pulled = 'fast-forward';
      }
    }
  }

  // Push target: the upstream branch when pushing to the fetch remote,
  // otherwise the same-named branch on the push remote.
  const publish = mergeRef === null;
  const pushBranch = !publish && pushRemote === fetchRemote && upstreamName ? upstreamName : branch;
  const pushTrack = (await refExists(dir, `refs/remotes/${pushRemote}/${pushBranch}`))
    ? `refs/remotes/${pushRemote}/${sanitiseRefName(pushBranch)}`
    : null;
  const ahead = pushTrack ? (await aheadBehind(dir, pushTrack)).ahead : 1;
  if (!publish && ahead === 0) {
    return {
      status: 'synced',
      branch,
      remote: pushRemote,
      committed,
      pulled,
      pushed: false,
      publishedUpstream: false,
    };
  }

  await assertOutgoingCommitsClean(dir, layout, pushRemote);
  try {
    await networkGit(
      dir,
      publish
        ? ['push', '--set-upstream', pushRemote, `refs/heads/${branch}`]
        : ['push', pushRemote, `refs/heads/${branch}:refs/heads/${sanitiseRefName(pushBranch)}`]
    );
  } catch (error) {
    if (!(error instanceof GitError) || error.code !== 'push-rejected') throw error;
    await networkGit(dir, ['fetch', '--prune', pushRemote]);
    const behind = pushTrack ? (await aheadBehind(dir, pushTrack)).behind : 0;
    if (behind === 0) throw new GitError(error.message, 'remote-error');
    return { status: 'push-rejected', branch, remote: pushRemote, committed, pulled, behind };
  }
  return {
    status: 'synced',
    branch,
    remote: pushRemote,
    committed,
    pulled,
    pushed: true,
    publishedUpstream: publish,
  };
}

/**
 * Add or replace a remote. Only https://, ssh:// and scp-style git@ URLs are
 * accepted (no file://, ext:: or local paths, no credentials in the URL, no
 * leading '-'), and `--` ends option parsing before the name and URL.
 */
export async function gitSetRemote(
  directoryPath: string,
  url: string,
  name = 'origin'
): Promise<{ remote: string }> {
  const dir = ensureDirectoryAllowed(directoryPath);
  const trimmed = url.trim();
  if (trimmed.startsWith('-') || /[\s\x00-\x1f\x7f]/.test(trimmed)) {
    throw new GitError('Remote URL must be a valid HTTPS or SSH Git URL.', 'invalid-remote-url');
  }
  const safeUrl = sanitiseRemoteUrl(trimmed);
  const remote = sanitiseRefName(name);
  if (remote.includes('/')) throw new GitError(`Invalid remote name: ${name}`, 'invalid-input');
  return withGitLock(dir, async () => {
    const remotes = (await runGit(dir, ['remote']))
      .split('\n')
      .map((r) => r.trim())
      .filter(Boolean);
    await runGit(
      dir,
      remotes.includes(remote)
        ? ['remote', 'set-url', '--', remote, safeUrl]
        : ['remote', 'add', '--', remote, safeUrl]
    );
    return { remote };
  });
}
