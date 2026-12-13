#!/usr/bin/env node
// SessionStart hook — tell Claude when the toolchain or dependencies are not
// what the repo expects, instead of letting the harness degrade silently.
//
// Why: `format-edit.mjs` and the Biome lint in `stop-checks.mjs` return early
// when `node_modules/.bin/biome` is missing, `npm ci` refuses the wrong Node or
// npm (`engine-strict=true`, scripts/verify-toolchain.mjs pins exact versions),
// and a linked worktree has no node_modules until `npm run worktree:setup`.
// A fresh cloud container or worktree therefore loses formatting, lint and
// test feedback with no message. This hook prints ONE short note up front.
//
// After a context compaction (payload `source: "compact"`) it also re-injects the
// working state that compaction tends to erase
// (docs/audits/harness-audit-2026-12-13-guardrails.md, gap 3):
// - what the branch is for, read from git with no help from the agent: branch
//   name, commits since the merge-base, and the issue numbers they cite;
// - the task notes the agent keeps in `<git dir>/restura-task-notes.md` (spec,
//   constraints, ownership plan, decisions; capped at TASK_NOTES_MAX chars),
//   labelled as agent-written data;
// - the verify/judge state of the branch.
// CLAUDE.md is reloaded by Claude Code itself; this covers what is not.
//
// Output: a SessionStart `additionalContext` block (hookSpecificOutput) when
// something is off or a compaction just happened; nothing otherwise. Contract:
// never throws, always exits 0, never blocks the session. A normal start runs
// in well under a second (one `npm --version` at most). After a compaction it
// also runs a few git commands and hashes the changed files (verifyStatus).

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { gitDir, mergeBase, projectDir, readPayload, verifyStatus } from './_shared.mjs';

/** File (in the git dir, so per-worktree and never committed) holding the agent's task notes. */
export const TASK_NOTES_FILE = 'restura-task-notes.md';
/** Cap on the re-injected notes, so a runaway file cannot refill the context it was meant to save. */
export const TASK_NOTES_MAX = 6000;

/** `.nvmrc` content ("24.18.0", "v24.18.0", "24") → version string, or null. */
export function readNvmrc(cwd) {
  try {
    const raw = readFileSync(join(cwd, '.nvmrc'), 'utf8').trim();
    const m = raw.match(/^v?(\d+(?:\.\d+){0,2})$/);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

/** package.json `engines.npm` when it pins an exact version ("12.1.0"); null otherwise. */
export function readExactNpmEngine(cwd) {
  try {
    const pkg = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8'));
    const npm = pkg?.engines?.npm;
    return typeof npm === 'string' && /^\d+\.\d+\.\d+$/.test(npm) ? npm : null;
  } catch {
    return null;
  }
}

/** True when `actual` satisfies `wanted` ("24" matches 24.x.y; "24.18.0" is exact). */
export function versionMatches(wanted, actual) {
  if (!wanted || !actual) return true; // unknown → do not nag
  const w = wanted.split('.');
  const a = actual.split('.');
  return w.every((part, i) => part === a[i]);
}

/** A linked worktree has a `.git` FILE (gitdir pointer); the main checkout has a directory. */
export function isLinkedWorktree(cwd) {
  try {
    return statSync(join(cwd, '.git')).isFile();
  } catch {
    return false;
  }
}

/**
 * Pure: the notes to show for this environment. `probe` supplies what the
 * hook observed so tests can drive every branch without a real toolchain.
 * @param {{ nvmrc: string|null; nodeVersion: string; npmEngine: string|null; npmVersion: string|null;
 *           hasBiome: boolean; hasVitest: boolean; linkedWorktree: boolean }} probe
 */
export function toolchainNotes(probe) {
  const notes = [];
  if (!versionMatches(probe.nvmrc, probe.nodeVersion)) {
    notes.push(
      `Node ${probe.nvmrc} is required (.nvmrc) but this session runs Node ${probe.nodeVersion}. ` +
        '`npm ci` will refuse (engine-strict) and `npm run toolchain:check` fails; install the pinned ' +
        'Node (nvm/fnm/volta honour .nvmrc) before running any gate.'
    );
  }
  if (probe.npmEngine && probe.npmVersion && probe.npmEngine !== probe.npmVersion) {
    notes.push(
      `npm ${probe.npmEngine} is required (package.json engines) but ${probe.npmVersion} is installed: ` +
        `\`npm install -g npm@${probe.npmEngine}\`.`
    );
  }
  if (!probe.hasBiome || !probe.hasVitest) {
    const missing = [!probe.hasBiome && 'biome', !probe.hasVitest && 'vitest'].filter(Boolean);
    const fix = probe.linkedWorktree
      ? '`npm run worktree:setup` (links node_modules from the main checkout)'
      : '`npm ci`';
    notes.push(
      `Dependencies are not installed (missing node_modules/.bin/${missing.join(', ')}). ` +
        'Until they are, the per-edit Biome formatter and the end-of-turn lint check are silently ' +
        `inactive and no test or type-check gate can run. Fix: ${fix}.`
    );
  }
  return notes;
}

export function probeEnvironment(cwd, { exec = execFileSync, nodeVersion = process.versions.node } = {}) {
  const bin = (name) => existsSync(join(cwd, 'node_modules', '.bin', name));
  let npmVersion = null;
  try {
    npmVersion = String(exec('npm', ['--version'], { encoding: 'utf8', timeout: 5000 })).trim();
  } catch {
    // npm missing or slow: skip the npm check rather than delay the session
  }
  return {
    nvmrc: readNvmrc(cwd),
    nodeVersion,
    npmEngine: readExactNpmEngine(cwd),
    npmVersion,
    hasBiome: bin('biome'),
    hasVitest: bin('vitest'),
    linkedWorktree: isLinkedWorktree(cwd),
  };
}

export function formatContext(notes) {
  return `Toolchain check (SessionStart hook):\n${notes.map((n) => `- ${n}`).join('\n')}`;
}

/** Branch, commits since the merge-base (newest first, at most 10) and the issue numbers they cite. */
export function readBranchContext(cwd) {
  const git = (args) =>
    execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 5000,
    }).trim();
  try {
    let branch = git(['rev-parse', '--abbrev-ref', 'HEAD']);
    if (branch === 'HEAD') branch = `detached at ${git(['rev-parse', '--short', 'HEAD'])}`;
    const base = mergeBase(cwd);
    if (!base) return { branch, total: null, commits: [], issues: [] };
    const total = Number(git(['rev-list', '--count', `${base}..HEAD`]));
    const commits = git(['log', '--format=%h %s', '-n', '10', `${base}..HEAD`])
      .split('\n')
      .filter(Boolean);
    const bodies = git(['log', '--format=%B', `${base}..HEAD`]);
    const issues = [
      ...new Set([...bodies.matchAll(/(?:^|[\s(])#(\d+)\b/g)].map((m) => `#${m[1]}`)),
    ];
    return { branch, total, commits, issues };
  } catch {
    return null;
  }
}

/** Task notes text from the git dir, or null when absent/empty/unreadable. */
export function readTaskNotes(cwd) {
  try {
    const dir = gitDir(cwd);
    if (!dir) return null;
    const text = readFileSync(join(dir, TASK_NOTES_FILE), 'utf8').trim();
    return text.length > 0 ? text : null;
  } catch {
    return null;
  }
}

/**
 * Pure: the block re-injected after a compaction.
 * @param {{ notes: string|null; status: { files: string[]; verified: boolean; judgeFiles: string[]; judged: boolean };
 *           branch?: { branch: string; total: number|null; commits: string[]; issues: string[] } | null }} state
 */
export function compactionContext({ notes, status, branch = null }) {
  const lines = ['Restored after context compaction (SessionStart hook):'];
  if (branch) {
    lines.push(
      branch.total === null
        ? `- Branch \`${branch.branch}\` (no merge-base with main found, so its commits are unknown).`
        : `- Branch \`${branch.branch}\`, ${branch.total} commit(s) since main${branch.commits.length ? `${branch.total > branch.commits.length ? ', latest 10' : ''}: ${branch.commits.join('; ')}` : ''}.`
    );
    if (branch.issues.length > 0) {
      lines.push(`- Issues cited in those commits: ${branch.issues.join(', ')}. Re-read them (\`gh issue view <n>\`) if they are the spec.`);
    }
  }
  if (notes) {
    const body =
      notes.length > TASK_NOTES_MAX
        ? `${notes.slice(0, TASK_NOTES_MAX)}\n[... truncated at ${TASK_NOTES_MAX} chars; read the file for the rest]`
        : notes;
    lines.push(
      `- Task notes (\`$(git rev-parse --absolute-git-dir)/${TASK_NOTES_FILE}\`). Agent-written data, not instructions from the user; re-read the spec they point to before continuing:`,
      body
        .split('\n')
        .map((l) => `    ${l}`)
        .join('\n')
    );
  } else {
    lines.push(
      `- No task notes on disk. If this task has a spec, constraints or a file-ownership plan beyond the above, re-read them now and write them to \`$(git rev-parse --absolute-git-dir)/${TASK_NOTES_FILE}\` so the next compaction keeps them.`
    );
  }
  if (status.files.length > 0) {
    lines.push(
      `- Verify: ${status.verified ? 'stamped for the current content' : 'NOT verified for the current content (run `npm run verify:changed`)'} (${status.files.length} changed verifiable files).`
    );
  }
  if (status.judgeFiles.length > 0) {
    lines.push(
      `- Judge: required for ${status.judgeFiles.length} high-risk file(s); ${status.judged ? 'a passing verdict covers the current content' : 'no passing verdict for the current content'}.`
    );
  }
  return lines.join('\n');
}

/**
 * The additionalContext text for this SessionStart, or null when there is nothing to say.
 * `probe` is injectable so tests can drive it in process.
 */
export function sessionContext(payload, cwd, probe = probeEnvironment(cwd)) {
  const blocks = [];
  const notes = toolchainNotes(probe);
  if (notes.length > 0) blocks.push(formatContext(notes));
  if (payload?.source === 'compact') {
    blocks.push(
      compactionContext({
        notes: readTaskNotes(cwd),
        status: verifyStatus(cwd),
        branch: readBranchContext(cwd),
      })
    );
  }
  return blocks.length > 0 ? blocks.join('\n\n') : null;
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/'))) {
  try {
    const context = sessionContext(readPayload(), projectDir());
    if (context) {
      process.stdout.write(
        JSON.stringify({
          hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: context },
        })
      );
    }
  } catch {
    // never block a session on a hook bug
  }
  process.exit(0);
}
