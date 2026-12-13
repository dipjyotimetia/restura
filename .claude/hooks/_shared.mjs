// Shared helpers for Restura's Claude Code hooks.
//
// Dependency-free and written to never throw at import time, so any hook can
// import it safely. Hooks still own their own try/catch + always-exit-0
// contract; these helpers just remove the duplication (git changed-set,
// project-path checks, binary resolution, dedup markers) that was copy-pasted
// across the reminder/format hooks.

import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';

export const projectDir = () => process.env.CLAUDE_PROJECT_DIR || process.cwd();

// Read & parse the hook's JSON payload from stdin (also drains it). null on any error.
export function readPayload() {
  try {
    return JSON.parse(readFileSync(0, 'utf8'));
  } catch {
    return null;
  }
}

// Absolute file path -> forward-slashed path relative to the project, or null
// if the file is outside the project (e.g. a /tmp scratch file).
export function projectRelative(file, cwd = projectDir()) {
  if (!file) return null;
  const rel = path.relative(cwd, file);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return rel.split(path.sep).join('/');
}

// Local node_modules binary path, or null if dependencies aren't installed.
export function binPath(name, cwd = projectDir()) {
  const p = path.join(cwd, 'node_modules', '.bin', name);
  return existsSync(p) ? p : null;
}

// Files changed on this branch, computed in a SINGLE git pass:
//   committed = merge-base(default branch)..HEAD
//   working   = staged + unstaged + untracked files (porcelain, rename-aware;
//               -uall so a new folder lists its files, not just `dir/`)
//   all       = union
// Returns forward-slashed repo-relative paths.
// The commit this branch forked from: merge-base with origin/main, main,
// origin/master or master, first that resolves. '' when none does (a shallow
// or single-branch clone).
export function mergeBase(cwd = projectDir()) {
  for (const ref of ['origin/main', 'main', 'origin/master', 'master']) {
    try {
      const base = execSync(`git merge-base HEAD ${ref}`, {
        cwd,
        stdio: ['ignore', 'pipe', 'ignore'],
      })
        .toString()
        .trim();
      if (base) return base;
    } catch {
      // try next ref
    }
  }
  return '';
}

export function changedFiles(cwd = projectDir()) {
  const gitRaw = (cmd) =>
    execSync(`git ${cmd}`, { cwd, stdio: ['ignore', 'pipe', 'ignore'] }).toString();
  const git = (cmd) => gitRaw(cmd).trim();

  const base = mergeBase(cwd);

  const committed = new Set();
  try {
    if (base) {
      for (const f of git(`diff --name-only ${base} HEAD`).split('\n')) {
        if (f) committed.add(f);
      }
    }
  } catch {
    // no committed diff available
  }

  const working = new Set();
  try {
    // Not trimmed: porcelain lines start with a status column that may be a
    // space (` M path`); trimming would shift the first line's path.
    const status = gitRaw('status --porcelain --untracked-files=all');
    for (const line of status.split('\n')) {
      if (!line) continue;
      const rest = line.slice(3);
      const name = rest.includes(' -> ') ? rest.split(' -> ').pop() : rest;
      if (name) working.add(name.trim().replace(/^"|"$/g, ''));
    }
  } catch {
    // no working tree changes available
  }

  return { committed, working, all: new Set([...committed, ...working]) };
}

// One-shot dedup: returns true only when `signature` differs from the last time
// this marker fired (and records the new signature). Marker lives in .git, so
// it's per-clone and never committed.
export function firstTimeFor(markerName, signature, cwd = projectDir()) {
  const markerPath = markerPath_(markerName, cwd);
  const hash = createHash('sha1').update(signature).digest('hex');
  let last = '';
  try {
    last = readFileSync(markerPath, 'utf8').trim();
  } catch {
    // no marker yet
  }
  if (last === hash) return false;
  try {
    writeFileSync(markerPath, hash);
  } catch {
    // best-effort; still fire
  }
  return true;
}

// Metrics: append one TSV line to .claude/metrics/<name> (gitignored runtime
// data). Each field is coerced to a single-line, tab-free token; empty/absent
// values become '-'. Best-effort — never throws. Callers pass METADATA ONLY
// (ids, names, counts) — never prompt, transcript, or message content.
export function tsvField(value) {
  if (value === undefined || value === null || value === '') return '-';
  return String(value).replace(/[\t\r\n]+/g, ' ').slice(0, 200);
}

// Path of a metrics log; the one place reader and writer agree on.
export function metricsPath(name, cwd = projectDir()) {
  const runtimeDir = process.env.RESTURA_AGENT_RUNTIME === 'codex' ? '.codex' : '.claude';
  return path.join(cwd, runtimeDir, 'metrics', name);
}

// Dedup marker path in the real git dir (`.git` is a FILE in a linked worktree,
// so `<cwd>/.git/<marker>` would fail there and every reminder would repeat).
function markerPath_(markerName, cwd) {
  return path.join(gitDir(cwd) ?? path.join(cwd, '.git'), markerName);
}
export const markerPath = markerPath_;

export function appendMetric(name, fields, cwd = projectDir()) {
  try {
    const logPath = metricsPath(name, cwd);
    mkdirSync(path.dirname(logPath), { recursive: true });
    appendFileSync(logPath, `${[new Date().toISOString(), ...fields.map(tsvField)].join('\t')}\n`);
  } catch {
    // best-effort; metrics must never break a hook
  }
}

// --- verification stamp -------------------------------------------------------
// `scripts/verify-changed.mjs` (the deterministic half of the `verify` skill)
// writes a stamp after every check it ran passed. The stamp records a signature
// of the CONTENT of every verifiable changed file, so it survives a commit (the
// content is unchanged) and goes stale on any later edit. The Stop hook and the
// commit gate in guard-bash.mjs compare it with the current signature.

// Code the verify loop can check. Docs-only and config-only branches need no stamp.
export const VERIFY_ROOTS = [
  'src/',
  'shared/',
  'electron/',
  'worker/',
  'echo/',
  'echo-local/',
  'cli/',
  'extension/',
  'tests/',
  'scripts/',
  '.claude/hooks/',
];
export const VERIFY_CODE_EXT = /\.(ts|tsx|mts|cts|mjs|cjs|js|jsx)$/;
export const isVerifiable = (p) =>
  VERIFY_CODE_EXT.test(p) && VERIFY_ROOTS.some((r) => p.startsWith(r));

// Absolute git dir (works in linked worktrees, where `.git` is a file). null outside a repo.
export function gitDir(cwd = projectDir()) {
  try {
    return execSync('git rev-parse --absolute-git-dir', {
      cwd,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .toString()
      .trim();
  } catch {
    return null;
  }
}

// Repo top level: changed paths are root-relative, so every read must be too
// (a commit run from a subdirectory passes that subdirectory as its cwd).
export function repoRoot(cwd = projectDir()) {
  try {
    return execSync('git rev-parse --show-toplevel', { cwd, stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim();
  } catch {
    return null;
  }
}

// Text of `git diff <merge-base>` for one path, committed and working changes.
export function branchDiff(file, cwd = projectDir()) {
  const git = (args) =>
    execSync(`git ${args}`, { cwd, stdio: ['ignore', 'pipe', 'ignore'] }).toString();
  for (const ref of ['origin/main', 'main']) {
    try {
      const base = git(`merge-base HEAD ${ref}`).trim();
      if (base) return git(`diff ${base} -- "${file}"`);
    } catch {
      // try the next ref
    }
  }
  return '';
}

// sha256 over each verifiable file's path + content hash ('deleted' when gone).
export function contentSignature(files, cwd = projectDir()) {
  const lines = [...files].sort().map((f) => {
    let digest = 'deleted';
    try {
      digest = createHash('sha1')
        .update(readFileSync(path.join(cwd, f)))
        .digest('hex');
    } catch {
      // deleted or unreadable: still part of the change
    }
    return `${f}\0${digest}`;
  });
  return createHash('sha256').update(lines.join('\n')).digest('hex');
}

export const VERIFY_STAMP = 'restura-verify-stamp';

export function readVerifyStamp(cwd = projectDir()) {
  const dir = gitDir(cwd);
  if (!dir) return null;
  try {
    return JSON.parse(readFileSync(path.join(dir, VERIFY_STAMP), 'utf8'));
  } catch {
    return null;
  }
}

export function writeVerifyStamp(stamp, cwd = projectDir()) {
  const dir = gitDir(cwd);
  if (!dir) return false;
  try {
    writeFileSync(path.join(dir, VERIFY_STAMP), `${JSON.stringify(stamp, null, 2)}\n`);
    return true;
  } catch {
    return false;
  }
}

// { files, signature, verified, judgeFiles, judgeSignature, judged }.
// `files` empty = nothing to verify (verified: true); `judgeFiles` empty = no
// judge needed (judged: true). Never throws: outside a repo nothing is required.
export function verifyStatus(cwd = projectDir(), changed = null) {
  const none = {
    files: [],
    signature: null,
    verified: true,
    judgeFiles: [],
    judgeSignature: null,
    judged: true,
  };
  try {
    const root = repoRoot(cwd);
    if (!root) return none;
    const all = [...(changed ?? changedFiles(root)).all];
    const files = all.filter(isVerifiable).sort();
    const { paths, keywords } = judgePaths(root);
    const judgeFiles = all
      .filter((f) => needsJudge(f, paths) || contentTriggered(f, keywords, root))
      .sort();
    if (files.length === 0 && judgeFiles.length === 0) return none;
    const stamp = readVerifyStamp(root);
    const signature = files.length ? contentSignature(files, root) : null;
    const judgeSignature = judgeFiles.length ? contentSignature(judgeFiles, root) : null;
    return {
      files,
      signature,
      verified: !signature || (stamp?.signature === signature && stamp?.ok === true),
      judgeFiles,
      judgeSignature,
      judged:
        !judgeSignature ||
        (stamp?.judge?.signature === judgeSignature && stamp?.judge?.verdict === 'pass'),
    };
  } catch {
    return none;
  }
}

// --- judge (qualitative review after the checks pass) -------------------------
// High-risk paths need a passing judge verdict as well as a passing verify run.
// The judge is the `code-review` skill (fresh sub-agents, rubric = REVIEW.md);
// `scripts/verify-changed.mjs --record-judge <report>` derives the verdict from
// its report header and stores it in the stamp under `judge`, keyed by a
// signature of the judged files' content.
//
// Which paths need a judge comes from REVIEW.md "Review depth" read from the
// BASE branch (origin/main, then main), never from the working tree, so a
// change cannot relax its own grader. If no base copy is readable, the built-in
// list below (a snapshot of that section; a test keeps it in sync) applies.
// Two additions always apply on top of REVIEW.md:
//   - CHECK_DEFINITION_PATHS: the checks and the judge themselves, so a change
//     to them is judged (the branch's copy runs, so a human must also look).
//   - CONTENT_TRIGGERS: REVIEW.md keywords that name a change, not a path
//     ("any `allowScripts` change"), matched against the file's branch diff.
export const DEFAULT_JUDGE_PATHS = [
  'shared/protocol/',
  'electron/main/security/',
  'electron/main/ipc/',
  'electron/main/storage/userdata-guard.ts',
  'worker/',
  'dns-guard-node.ts',
  'cli/src/runner/executors/',
  'src/lib/shared/capabilities/',
  '.github/workflows/',
  'scripts/merge-lane.mjs',
  '.claude/hooks/',
  '.claude/settings.json',
  'skills-lock.json',
  'scripts/check-lockfile-policy.mjs',
];

export const CHECK_DEFINITION_PATHS = [
  'scripts/verify-changed.mjs',
  '.agents/skills/verify/',
  '.agents/skills/code-review/',
];

export const CONTENT_TRIGGERS = {
  allowScripts: { file: 'package.json', pattern: /^[+-].*"allowScripts"/m },
};
export const DEFAULT_JUDGE_KEYWORDS = Object.keys(CONTENT_TRIGGERS);

function reviewDepthSection(reviewMd) {
  if (typeof reviewMd !== 'string') return null;
  const m = reviewMd.match(/^## Review depth\s*$([\s\S]*?)(?=^## |(?![\s\S]))/m);
  return m ? m[1] : null;
}

// Backticked path tokens in REVIEW.md's "## Review depth" section. null when absent.
export function parseJudgePaths(reviewMd) {
  const section = reviewDepthSection(reviewMd);
  if (!section) return null;
  const paths = [...section.matchAll(/`([^`\s]+)`/g)]
    .map((x) => x[1])
    .filter((t) => t.includes('/') || /\.[a-z]+$/i.test(t));
  return paths.length ? paths : null;
}

// Backticked keywords in that section that name a known content trigger.
export function parseJudgeKeywords(reviewMd) {
  const section = reviewDepthSection(reviewMd);
  if (!section) return [];
  return [...section.matchAll(/`([^`\s]+)`/g)]
    .map((x) => x[1])
    .filter((t) => Object.hasOwn(CONTENT_TRIGGERS, t));
}

export function contentTriggered(file, keywords, cwd = projectDir()) {
  return keywords.some((k) => {
    const t = CONTENT_TRIGGERS[k];
    return t && t.file === file && t.pattern.test(branchDiff(file, cwd));
  });
}

export function judgePaths(cwd = projectDir()) {
  for (const ref of ['origin/main', 'main']) {
    try {
      const md = execSync(`git show ${ref}:REVIEW.md`, {
        cwd,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).toString();
      const parsed = parseJudgePaths(md);
      if (parsed) {
        return {
          paths: [...parsed, ...CHECK_DEFINITION_PATHS],
          keywords: parseJudgeKeywords(md),
          source: `${ref}:REVIEW.md`,
        };
      }
    } catch {
      // try the next ref
    }
  }
  return {
    paths: [...DEFAULT_JUDGE_PATHS, ...CHECK_DEFINITION_PATHS],
    keywords: DEFAULT_JUDGE_KEYWORDS,
    source: 'built-in list',
  };
}

export function needsJudge(file, paths) {
  return paths.some((t) => {
    if (t.endsWith('/')) return file.startsWith(t);
    if (t.includes('/')) return file === t || file.startsWith(`${t}/`);
    return file === t || file.endsWith(`/${t}`);
  });
}
