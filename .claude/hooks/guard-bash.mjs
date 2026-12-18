#!/usr/bin/env node
// PreToolUse(Bash) — hard gates for rules that used to live only in prose
// (CLAUDE.md "Agent brief checklist", the batch-ship command):
//
//   1. `git add -A | --all | .`      → stage explicit paths (a stray
//                                       node_modules symlink once reached main).
//                                       Allowed when -u/--update, -n/--dry-run or
//                                       -p/--patch is present (tracked-only or
//                                       non-staging). Globs (`*`, `:/`) allowed.
//   2. `gh pr merge … --admin`        → use the merge lane; --admin bypasses the
//                                       required checks. Override: an inline
//                                       `RESTURA_ALLOW_ADMIN=1` prefix on that
//                                       command segment, or the variable in the env.
//   3. `git push` / `gh pr create`    → denied inside .claude/worktrees/: worktree
//      from a .claude/worktrees/ dir    subagents report branch/SHA to the
//                                       orchestrator, which owns pushes and PRs.
//   4. Discarding uncommitted work   → `git reset --hard`, `git checkout` of paths
//                                       (`-- <path>`, `.`, `<tree-ish> <path>`, a glob or
//                                       a file on disk, `--ours/--theirs`, `-p`, `-f`),
//                                       `git restore` of the worktree, `git switch -f` /
//                                       `--discard-changes`, `git clean` (not -n),
//                                       `git stash drop|clear`, `git worktree remove -f`.
//                                       Long-option prefixes (`--har`) count. Not
//                                       covered: `rebase/merge --abort`, scripts.
//                                       None of these can be undone (no reflog for
//                                       unstaged edits; /rewind does not cover shell
//                                       changes). `git restore --staged` alone is
//                                       allowed. Override: an inline
//                                       `RESTURA_ALLOW_DISCARD=1` prefix on that
//                                       segment, or the variable in the env.
//   5. `git commit` (commit gate)     → needs a passing `verify` run for the
//                                       current content of the changed code
//                                       (stamp written by scripts/verify-changed.mjs),
//                                       plus a passing judge verdict on high-risk paths.
//                                       Mode from RESTURA_COMMIT_GATE:
//                                       off | observe (default: log only) | enforce.
//                                       Enforce releases the next commit after two
//                                       blocks in one session; an inline
//                                       `RESTURA_SKIP_VERIFY=1` prefix skips it.
//
// Parsing: heredoc bodies are stripped first (a body fed to sh/bash/zsh is
// checked as a script). The rest is tokenised shell-style (quotes, escapes,
// comments) and split on `&&`, `||`, `;`, `|`, `&`, newlines, parens and
// backticks, so quoted text such as `echo "git add -A"` is not a false positive.
// `$(…)` / backticks (also inside double quotes), `eval`, `sh -c`, here-strings
// and wrappers (env, timeout, xargs, nice, nohup, command, sudo, exec, time) are
// checked recursively. `cd X` and `git -C X` move the effective directory for
// rule 3. If the tokenizer fails (e.g. an unbalanced quote) a conservative scan
// with quoted strings removed runs instead of failing open.
//
// Output (per code.claude.com/docs/en/hooks): on deny, a PreToolUse JSON
// decision on stdout with exit 0. Contract: never throws; on unexpected input it
// allows (exit 0, no output).

import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import * as path from 'node:path';
import { appendMetric, metricsPath, readPayload, verifyStatus } from './_shared.mjs';

const REASONS = {
  gitAddAll:
    'Blocked: `git add -A` / `--all` / `.` stages everything, including stray files ' +
    '(a node_modules symlink once reached main this way). Stage explicit paths instead: ' +
    '`git add <path> <path>…`, then check `git show --stat` after committing.',
  adminMerge:
    'Blocked: `gh pr merge --admin` bypasses the required checks and the up-to-date rule. ' +
    'Use the merge lane instead: `gh pr merge <n> --auto --squash`. For a genuine emergency, ' +
    'prefix the command with `RESTURA_ALLOW_ADMIN=1` (or set it in the environment).',
  worktreePush:
    'Blocked: `git push` / `gh pr create` from a .claude/worktrees/ checkout. Worktree ' +
    'subagents do not push or open PRs — commit locally and report the branch, worktree ' +
    'path and HEAD SHA to the orchestrator, which owns pushes and PRs.',
  discard:
    'Blocked: this git command throws away uncommitted work, and nothing can bring it back ' +
    '(unstaged edits have no reflog, and /rewind does not undo shell commands). To set changes ' +
    'aside, use `git stash push -- <path>` (recoverable with `git stash list`). To unstage, use ' +
    '`git restore --staged <path>`. If discarding is really what the user asked for, prefix the ' +
    'command with `RESTURA_ALLOW_DISCARD=1`.',
  commitGate: (n) =>
    `Blocked by the commit gate: ${n} changed code file(s) have no passing verify run for ` +
    'their current content. Run the `verify` skill (`npm run verify:changed`), fix what ' +
    'fails, then commit. The gate releases the next commit after two blocks in one session; ' +
    'for a genuine emergency prefix the commit with `RESTURA_SKIP_VERIFY=1`.',
  judgeGate: (n) =>
    `Blocked by the commit gate: the checks pass, but ${n} high-risk file(s) (REVIEW.md ` +
    '"Review depth") have no passing judge verdict for their current content. Run the ' +
    '`code-review` skill, save its report, and record it with ' +
    '`npm run verify:changed -- --record-judge <report>`. The gate releases the next commit ' +
    'after two blocks in one session; for a genuine emergency prefix the commit with ' +
    '`RESTURA_SKIP_VERIFY=1`.',
};

const MAX_DEPTH = 4;

// --- heredocs -------------------------------------------------------------------
// True when position `idx` of a single line sits inside a quoted string.
function quotedAt(line, idx) {
  let q = '';
  for (let i = 0; i < idx; i++) {
    const c = line[i];
    if (q === "'") {
      if (c === "'") q = '';
    } else if (c === '\\') {
      i++;
    } else if (q === '"') {
      if (c === '"') q = '';
    } else if (c === "'" || c === '"') {
      q = c;
    }
  }
  return q !== '';
}

const HEREDOC = /(?<!<)<<(?!<)(-?)[ \t]*(['"]?)([A-Za-z_][\w.-]*)\2/g;
// Is the command that owns a heredoc (line text before `<<`) a shell, possibly
// behind env assignments, reserved words or wrappers (`sudo bash <<EOF`)?
// Uses the quote-aware tokenizer so `FOO="a b" bash <<EOF` keeps `FOO=a b` as
// one word; if the prefix can't be tokenized, conservatively treat the body as
// a shell script.
function shellBeforeHeredoc(prefix) {
  let words;
  try {
    words = splitCommand(prefix).segments.at(-1) ?? [];
  } catch {
    return true;
  }
  const cmd = words[peelPrefix(words)];
  return typeof cmd === 'string' && SHELLS.has(path.basename(cmd));
}

// Removes heredoc bodies (and terminator lines). Bodies whose command is a
// shell are returned separately so they can be checked as scripts.
export function stripHeredocs(cmd) {
  const out = [];
  const shellBodies = [];
  const pending = [];
  for (const line of cmd.split('\n')) {
    const cur = pending[0];
    if (cur) {
      const cmp = cur.dash ? line.replace(/^\t+/, '') : line;
      if (cmp.trim() === cur.tag) {
        pending.shift();
        if (cur.toShell) shellBodies.push(cur.body.join('\n'));
      } else {
        cur.body.push(line);
      }
      continue;
    }
    out.push(line);
    for (const m of line.matchAll(HEREDOC)) {
      if (quotedAt(line, m.index)) continue;
      pending.push({
        dash: m[1] === '-',
        tag: m[3],
        body: [],
        toShell: shellBeforeHeredoc(line.slice(0, m.index)),
      });
    }
  }
  for (const p of pending) if (p.toShell) shellBodies.push(p.body.join('\n'));
  return { text: out.join('\n'), shellBodies };
}

// --- tokenizer -------------------------------------------------------------------
// Returns { segments: string[][], nested: string[] } where `nested` holds command
// substitutions found inside double quotes. Throws on unbalanced quotes.
export function splitCommand(cmd) {
  const segments = [];
  const nested = [];
  let words = [];
  let word = '';
  let inWord = false;
  const endWord = () => {
    if (inWord) words.push(word);
    word = '';
    inWord = false;
  };
  const endSegment = () => {
    endWord();
    if (words.length) segments.push(words);
    words = [];
  };

  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (c === "'") {
      const end = cmd.indexOf("'", i + 1);
      if (end === -1) throw new Error('unterminated single quote');
      word += cmd.slice(i + 1, end);
      inWord = true;
      i = end;
    } else if (c === '"') {
      let j = i + 1;
      for (; j < cmd.length && cmd[j] !== '"'; j++) {
        const d = cmd[j];
        if (d === '\\' && j + 1 < cmd.length) {
          word += cmd[++j];
        } else if (d === '`') {
          const end = cmd.indexOf('`', j + 1);
          if (end === -1) throw new Error('unterminated backtick');
          nested.push(cmd.slice(j + 1, end));
          j = end;
        } else if (d === '$' && cmd[j + 1] === '(') {
          let depth = 0;
          let k = j + 1;
          for (; k < cmd.length; k++) {
            if (cmd[k] === '(') depth++;
            else if (cmd[k] === ')' && --depth === 0) break;
          }
          if (k >= cmd.length) throw new Error('unterminated $(');
          nested.push(cmd.slice(j + 2, k));
          j = k;
        } else {
          word += d;
        }
      }
      if (j >= cmd.length) throw new Error('unterminated double quote');
      inWord = true;
      i = j;
    } else if (c === '\\') {
      if (cmd[i + 1] === '\n') {
        i++; // line continuation
      } else if (i + 1 < cmd.length) {
        word += cmd[++i];
        inWord = true;
      }
    } else if (c === ' ' || c === '\t') {
      endWord();
    } else if (c === '#' && !inWord) {
      const nl = cmd.indexOf('\n', i);
      i = nl === -1 ? cmd.length : nl - 1;
    } else if (c === '&' && (cmd[i - 1] === '>' || cmd[i + 1] === '>')) {
      word += c; // redirection like 2>&1 or &>file, not a separator
      inWord = true;
    } else if ('\n;&|()`'.includes(c)) {
      if (c === '(' && word.endsWith('$')) word = word.slice(0, -1); // $( … )
      endSegment();
    } else {
      word += c;
      inWord = true;
    }
  }
  endSegment();
  return { segments, nested };
}

// Conservative fallback when the tokenizer fails: drop quoted strings (and any
// stray quote characters), then split on separators.
function fallbackSegments(text) {
  const s = text
    .replace(/'[^'\n]*'/g, ' ')
    .replace(/"(?:\\.|[^"\\\n])*"/g, ' ')
    .replace(/['"]/g, ' ');
  return s
    .split(/&&|\|\||[;&|\n()`]/)
    .map((x) => x.trim().split(/\s+/).filter(Boolean))
    .filter((a) => a.length > 0);
}

// --- decision -------------------------------------------------------------------
const ENV_ASSIGN = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s;
const SHELLS = new Set(['sh', 'bash', 'zsh']);
// Wrapper commands that execute their trailing argv, with the flags that take a
// separate value argument.
const WRAPPERS = {
  env: new Set(['-u', '--unset', '-C', '--chdir', '-S', '--split-string']),
  timeout: new Set(['-s', '--signal', '-k', '--kill-after']),
  xargs: new Set([
    '-n',
    '-I',
    '-P',
    '-L',
    '-d',
    '-s',
    '-E',
    '-a',
    '--max-args',
    '--max-procs',
    '--max-lines',
    '--delimiter',
    '--arg-file',
    '--replace',
    '--max-chars',
    '--eof',
  ]),
  nice: new Set(['-n', '--adjustment']),
  nohup: new Set(),
  command: new Set(),
  sudo: new Set(['-u', '-g', '-C', '-h', '-p', '-U']),
  exec: new Set(['-a']),
  time: new Set(['-o', '-f']),
};
const GH_VALUE_FLAGS = new Set(['-R', '--repo', '--hostname']);

const expandHome = (p) => (p === '~' || p.startsWith('~/') ? homedir() + p.slice(1) : p);
const resolveDir = (base, target) => path.resolve(base || '/', expandHome(target));
const inWorktree = (dir) =>
  /(^|\/)(?:\.claude|\.codex)\/worktrees\/[^/]+/.test(String(dir).replace(/\\/g, '/'));

const isShortFlags = (a) => /^-[a-zA-Z]+$/.test(a);
function isAddAllArg(a) {
  if (a === '-A' || a === '--all' || a === '.' || a === './') return true;
  return isShortFlags(a) && a.includes('A');
}
// -u/--update and -p/--patch only touch tracked files; -n/--dry-run stages nothing.
const ADD_SAFE_LONG = new Set(['--update', '--dry-run', '--patch']);
const isAddSafeArg = (a) => ADD_SAFE_LONG.has(a) || (isShortFlags(a) && /[unp]/.test(a));

// Does this git subcommand discard uncommitted work? (rule 4)
// Long options match unique prefixes too, as git accepts them (`--har`).
const hasLong = (args, full, min) =>
  args.some((a) => a.length >= min && a.length <= full.length && full.startsWith(a));
// Short flags, also inside clusters (`-fd`). Stops at a value-taking letter so
// `-e<pattern>` is not read as flags; `valued` letters also consume the next arg.
function shortFlags(args, valued = '') {
  const out = new Set();
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') break;
    if (!/^-[a-zA-Z]/.test(a)) continue;
    for (let k = 1; k < a.length; k++) {
      const c = a[k];
      if (valued.includes(c)) {
        if (k === a.length - 1) i++; // value is the next argument
        break;
      }
      out.add(c);
    }
  }
  return out;
}
const PATHSPEC_ALL = new Set(['.', './', ':/', ':']);
const afterDashDash = (args) => {
  const i = args.indexOf('--');
  return i === -1 ? [] : args.slice(i + 1);
};
// Redirections stay in the word list (`2>/dev/null`, `>`, `&>f`); they are not arguments.
const REDIRECT = /^(?:\d*|&)(?:>>?|<<?|>&|<&|>\|)/;
// Positional words before `--`, skipping redirections and the values of the given flags.
function positionals(args, valueFlags) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') break;
    const redirect = REDIRECT.exec(a);
    if (redirect) {
      if (redirect[0].length === a.length) i++; // bare `>`: the target is the next word
    } else if (valueFlags.has(a)) i++;
    else if (!a.startsWith('-')) out.push(a);
  }
  return out;
}
// A word git reads as a pathspec, not a branch: a glob, a magic pathspec (`:/x`,
// `:!x`), a trailing slash, a file on disk, or a folder with no branch of that name
// (git prefers a branch over a same-named folder: `git checkout docs`).
function isPathspec(word, dir) {
  if (/[*?[]/.test(word) || word.startsWith(':') || word.endsWith('/')) return true;
  if (!dir) return false;
  let stat;
  try {
    stat = statSync(path.resolve(dir, word));
  } catch {
    return false;
  }
  if (stat.isFile()) return true;
  if (!stat.isDirectory()) return false;
  try {
    execFileSync('git', ['-C', dir, 'rev-parse', '--verify', '--quiet', `refs/heads/${word}`], {
      stdio: 'ignore',
      timeout: 2000,
    });
    return false; // a branch of that name exists
  } catch {
    return true;
  }
}
const CHECKOUT_VALUE_FLAGS = new Set(['-b', '-B', '--orphan', '--conflict']);
const CHECKOUT_BRANCH_FLAGS = new Set(['-b', '-B', '--orphan']);
const CHECKOUT_DISCARD_LONG = ['--force', '--ours', '--theirs', '--patch', '--pathspec-from-file'];

export function discardsWork(sub, args, dir = '') {
  switch (sub) {
    case 'reset':
      return hasLong(args, '--hard', 4);
    case 'checkout': {
      if (afterDashDash(args).length > 0) return true;
      if (args.some((a) => PATHSPEC_ALL.has(a))) return true;
      const flags = shortFlags(args, 'bB');
      if (flags.has('f') || flags.has('p')) return true;
      if (CHECKOUT_DISCARD_LONG.some((o) => hasLong(args.map((a) => a.split('=')[0]), o, 4))) {
        return true;
      }
      if (args.some((a) => CHECKOUT_BRANCH_FLAGS.has(a))) return false; // creates a branch
      const pos = positionals(args, CHECKOUT_VALUE_FLAGS);
      if (pos.length >= 2) return true; // <tree-ish> <path>…
      return pos.length === 1 && isPathspec(pos[0], dir);
    }
    case 'switch':
      return (
        hasLong(args, '--discard-changes', 4) ||
        hasLong(args, '--force', 4) ||
        shortFlags(args, 'cC').has('f')
      );
    case 'restore': {
      const flags = shortFlags(args, 's');
      const worktree = hasLong(args, '--worktree', 4) || flags.has('W');
      const staged = hasLong(args, '--staged', 4) || flags.has('S');
      return worktree || !staged;
    }
    case 'clean': {
      // `--exclude <pattern>` takes a value too; drop it so a pattern of `-n` is not a dry run.
      const own = args.filter((a, i) => a !== '--exclude' && args[i - 1] !== '--exclude');
      return !(hasLong(own, '--dry-run', 4) || shortFlags(own, 'e').has('n'));
    }
    case 'stash': {
      const cmd = args.find((a) => !a.startsWith('-'));
      return cmd === 'drop' || cmd === 'clear';
    }
    case 'worktree':
      return (
        args.find((a) => !a.startsWith('-')) === 'remove' &&
        (hasLong(args, '--force', 4) || shortFlags(args).has('f'))
      );
    default:
      return false;
  }
}

// Shell reserved words / grouping tokens that can precede a command in a
// segment (`do git add -A`, `then git push`, `{ git add -A; }`, `! git add -A`).
// Closers are listed so a segment that is just `fi`/`done`/`}` is a no-op.
const RESERVED = new Set([
  'if',
  'then',
  'else',
  'elif',
  'fi',
  'while',
  'until',
  'do',
  'done',
  'esac',
  '!',
  '{',
  '}',
  '(',
  ')',
]);

// Skips leading env assignments, reserved words and wrapper commands (with
// their flags/values). Returns the index of the real command word.
function peelPrefix(seg, inlineEnv = {}) {
  let i = 0;
  while (i < seg.length) {
    const m = ENV_ASSIGN.exec(seg[i]);
    if (m) {
      inlineEnv[m[1]] = m[2];
      i++;
      continue;
    }
    if (RESERVED.has(seg[i])) {
      i++;
      continue;
    }
    const wrapper = path.basename(seg[i]);
    const valueFlags = Object.hasOwn(WRAPPERS, wrapper) ? WRAPPERS[wrapper] : null;
    if (!valueFlags) break;
    i++;
    while (i < seg.length && seg[i].startsWith('-') && seg[i] !== '-') {
      if (seg[i] === '--') {
        i++;
        break;
      }
      i += valueFlags.has(seg[i]) ? 2 : 1;
    }
    if (wrapper === 'timeout') i++; // duration
  }
  return i;
}

// Returns a deny reason, or null. `state.dir` carries `cd` across segments.
function checkSegment(seg, state, env, depth) {
  // Inline assignments (`X=1 bash -c '…'`) reach the nested shell, as they would at runtime.
  const recurse = (cmd, dir) =>
    checkCommand(cmd, dir, { ...env, ...inlineEnv }, depth + 1, state.commits);
  const inlineEnv = {};
  const [cmd, ...rest] = seg.slice(peelPrefix(seg, inlineEnv));
  if (!cmd) return null;
  const base = path.basename(cmd);

  if (cmd === 'eval') {
    return rest.length ? recurse(rest.join(' '), state.dir) : null;
  }

  if (SHELLS.has(base)) {
    const cIdx = rest.findIndex((w) => /^-[a-z]*c[a-z]*$/.test(w));
    if (cIdx !== -1 && typeof rest[cIdx + 1] === 'string') {
      return recurse(rest[cIdx + 1], state.dir);
    }
    const hsIdx = rest.indexOf('<<<');
    const hereString =
      hsIdx !== -1 ? rest[hsIdx + 1] : rest.find((w) => w.startsWith('<<<'))?.slice(3);
    return hereString ? recurse(hereString, state.dir) : null;
  }

  if (cmd === 'cd') {
    // Only follow targets we can resolve statically. Bare `cd`, `cd -`, empty
    // targets (e.g. `cd "$(pwd)"` after substitution), `$VAR`, backticks and
    // `~user` leave the directory UNCHANGED — conservative, never "home".
    const target = rest.find((w) => !w.startsWith('-'));
    if (target && !/[$`]/.test(target) && !/^~[^/]/.test(target)) {
      state.dir = resolveDir(state.dir, target);
    }
    return null;
  }

  if (base === 'git') {
    let gitDir = state.dir;
    let j = 0;
    for (; j < rest.length; j++) {
      const w = rest[j];
      if (w === '-C') gitDir = resolveDir(gitDir, rest[++j] ?? '.');
      else if (w === '-c' || w === '--git-dir' || w === '--work-tree' || w === '--namespace') j++;
      else if (!w.startsWith('-')) break;
    }
    const sub = rest[j];
    const args = rest.slice(j + 1);
    if (sub === 'add' && !args.some(isAddSafeArg) && args.some(isAddAllArg)) {
      return REASONS.gitAddAll;
    }
    if (sub === 'push' && inWorktree(gitDir)) return REASONS.worktreePush;
    if (discardsWork(sub, args, gitDir)) {
      const allowed =
        inlineEnv.RESTURA_ALLOW_DISCARD === '1' || env.RESTURA_ALLOW_DISCARD === '1';
      if (!allowed) return REASONS.discard;
    }
    if (sub === 'commit' && !args.includes('--dry-run')) {
      state.commits.push({ dir: gitDir, skip: inlineEnv.RESTURA_SKIP_VERIFY === '1' });
    }
    return null;
  }

  if (base === 'gh') {
    let k = 0;
    while (k < rest.length && rest[k].startsWith('-')) k += GH_VALUE_FLAGS.has(rest[k]) ? 2 : 1;
    if (rest[k] !== 'pr') return null;
    const sub = rest[k + 1];
    const args = rest.slice(k + 2);
    if (sub === 'merge') {
      const admin = args.some(
        (a) => a === '--admin' || (a.startsWith('--admin=') && a !== '--admin=false')
      );
      if (!admin) return null;
      const allowed = inlineEnv.RESTURA_ALLOW_ADMIN === '1' || env.RESTURA_ALLOW_ADMIN === '1';
      return allowed ? null : REASONS.adminMerge;
    }
    if (sub === 'create' && inWorktree(state.dir)) return REASONS.worktreePush;
  }
  return null;
}

// `commits` collects every `git commit` found (with its effective directory) for
// the commit gate, which runs only when no hard rule denied the command.
export function checkCommand(command, cwd, env = process.env, depth = 0, commits = []) {
  if (typeof command !== 'string' || !command.trim() || depth > MAX_DEPTH) return null;
  const state = { dir: typeof cwd === 'string' && cwd ? cwd : process.cwd(), commits };
  const { text, shellBodies } = stripHeredocs(command);

  let parsed;
  try {
    parsed = splitCommand(text);
  } catch {
    parsed = { segments: fallbackSegments(text), nested: [] };
  }

  for (const seg of parsed.segments) {
    const reason = checkSegment(seg, state, env, depth);
    if (reason) return reason;
  }
  for (const sub of [...parsed.nested, ...shellBodies]) {
    const reason = checkCommand(sub, state.dir, env, depth + 1, commits);
    if (reason) return reason;
  }
  return null;
}

// --- commit gate ------------------------------------------------------------------
// Rolled out off → observe → enforce: observe logs what enforce would block, so
// the gate's false-positive rate is known before it can stop anyone. Outcomes go
// to .claude/metrics/commit-gate.log (timestamp, session, mode, outcome, file
// count, missing = verify | judge | -): names and counts only. Commits with
// nothing to verify or judge are not logged. High-risk paths also need a
// passing judge verdict (see _shared.mjs judgePaths).
const GATE_LOG = 'commit-gate.log';
const RELEASE_AFTER = 2;

// Blocks for this session since its last release: a release lets ONE commit
// through, then the gate counts afresh.
function blocksSinceRelease(sessionId) {
  if (!sessionId) return 0;
  try {
    const log = readFileSync(metricsPath(GATE_LOG), 'utf8');
    let blocks = 0;
    for (const line of log.split('\n')) {
      const c = line.split('\t');
      if (c[1] !== sessionId) continue;
      if (c[3] === 'blocked') blocks++;
      else if (c[3] === 'released') blocks = 0;
    }
    return blocks;
  } catch {
    return 0;
  }
}

const MODES = ['off', 'observe', 'enforce'];
const modeOf = (value, fallback) => (MODES.includes(value) ? value : fallback);

// RESTURA_COMMIT_GATE sets the mode for the checks; RESTURA_JUDGE_GATE for the
// judge, defaulting to observe, so enforcing the checks never enforces a judge
// whose verdicts have not been measured (ADR 0033: run the eval harness on the
// judge before setting it to enforce). The judge never runs looser than `off`
// on the main switch.
export function commitGate(commits, sessionId, env = process.env) {
  const mode = modeOf(env.RESTURA_COMMIT_GATE, 'observe');
  if (mode === 'off') return null;
  const judgeMode = modeOf(env.RESTURA_JUDGE_GATE, 'observe');
  for (const c of commits) {
    const status = verifyStatus(c.dir);
    if (status.files.length === 0 && status.judgeFiles.length === 0) continue;
    const missing = !status.verified ? 'verify' : !status.judged ? 'judge' : '-';
    const count = missing === 'judge' ? status.judgeFiles.length : status.files.length;
    const effective = missing === 'judge' ? judgeMode : mode;
    const log = (outcome) =>
      appendMetric(GATE_LOG, [sessionId, effective, outcome, count, missing]);
    if (missing === '-') {
      log('pass');
    } else if (effective === 'off') {
      // judge switched off on its own: checks passed, nothing else to require
    } else if (c.skip) {
      log('skipped');
    } else if (effective === 'observe') {
      log('would-block');
    } else if (blocksSinceRelease(sessionId) >= RELEASE_AFTER) {
      log('released');
    } else {
      log('blocked');
      return missing === 'judge' ? REASONS.judgeGate(count) : REASONS.commitGate(count);
    }
  }
  return null;
}

try {
  const payload = readPayload();
  const commits = [];
  const reason =
    checkCommand(payload?.tool_input?.command, payload?.cwd, process.env, 0, commits) ||
    (commits.length ? commitGate(commits, payload?.session_id) : null);
  if (reason) {
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason: reason,
        },
      })
    );
  }
} catch {
  // fail open — an internal hook error must never block the session
}

process.exit(0);
