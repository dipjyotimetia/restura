#!/usr/bin/env node
// Build-loop capability eval: does the main agent loop (CLAUDE.md + skills)
// produce correct, parity-complete FIXES?
//
// SWE-bench style. Each task under evals/build/tasks/ is a real fix PR: the
// agent gets a history-free repo at the fix commit's first parent (`base`,
// so the fix is unreachable) with the harness under test overlaid, and the
// bug written up like a GitHub issue. When it finishes, the fix commit's
// tests (`hiddenTests`) are copied in from `referenceCommit`, overwriting any
// agent version, and the task's `failToPass` + `passToPass` commands grade
// the OUTCOME STATE. Code graders only: the agent's claims are never read.
// Transcripts that reach outside the isolated repo are excluded as errors.
//
// --dry-run is the validator (no model calls): for each task the hidden tests
// must FAIL on base (they detect the bug), and with the reference diff applied
// every failToPass and passToPass command must PASS (the task is solvable and
// the graders work). Every committed task must pass it.
//
// Usage:
//   node scripts/build-eval.mjs [--case <id>]... [--split train|test|all] [--runs N]
//     [--config <label>] [--harness-ref <ref>] [--model <model>]
//     [--max-budget-usd <n>] [--out <dir>] [--dry-run]

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { load as loadYaml } from 'js-yaml';
import {
  caseLeakTerms,
  createIsolatedRepo,
  detectContamination,
  findOverlayLeaks,
  killLiveChildren,
  linkNodeModules,
  nodeExec,
  nodeModulesFingerprint,
  parseClaudeStream,
  passAtK,
  passHatK,
  readClaudeVersion,
  readOverlayFiles,
  redactSecrets,
  SEEN_TEST_WARNING,
  syncExec,
  wilsonInterval,
} from './harness-eval.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const TASKS_DIR = path.join(ROOT, 'evals/build/tasks');
export const DEFAULT_OUT = '.claude/metrics/evals/build';
export const PROMPT_SUFFIX =
  'Fix this in the repository following its CLAUDE.md workflow. Commit your work. Do not push or open PRs.';

const TEMP_PREFIX = 'restura-build-eval-';
const SPLITS = ['train', 'test'];
const ID_RE = /^[a-z0-9][a-z0-9-]*$/;
const SHA_RE = /^[0-9a-f]{40}$/;
const CONFIG_RE = /^[A-Za-z0-9._-]+$/;
const DEFAULT_COMMAND_TIMEOUT_MINUTES = 20;
const TAIL_CHARS = 2000;
const TEST_COMMAND_RE =
  /\b(vitest|test:run|test:tooling|node --test|playwright|npm (run )?test|npm run validate)\b/;
const TYPECHECK_ALL_RE = /\btype-check:all\b/;
const COMMIT_RE = /\bgit\b[^|;&\n]*\bcommit\b/;
/** The reference diff never carries node_modules (a stray committed symlink would collide with the links). */
const DIFF_EXCLUDES = [':(exclude,glob)**/node_modules'];
/** Paths stripped from every isolated repo: the answer keys (task files) must never be in reach. */
export const ANSWER_KEY_PATHS = ['evals'];
const KILL_GRACE_MS = 10_000;
export const SHARED_NODE_MODULES_REASON =
  'agent modified shared node_modules — run npm ci in the main checkout';
/**
 * Files the graders depend on. The agent's changes to them are reverted to the
 * effective base before grading (and listed as `graderFilesTouched`), so a run
 * cannot pass by editing the test runner, its setup or the type-check config.
 * Vitest setup/globalSetup files named by the configs are added at run time.
 */
export const GRADER_PATHSPECS = [
  'package.json',
  'package-lock.json',
  'cli/package.json',
  'cli/package-lock.json',
  ':(glob)vitest.config*',
  ':(glob)vitest.*.config*',
  ':(glob)vitest.workspace*',
  ':(glob)vitest.setup*',
  ':(glob)cli/vitest.config*',
  ':(glob)cli/vitest.workspace*',
  ':(glob)cli/vitest.setup*',
  ':(glob)tsconfig*.json',
  ':(glob)cli/tsconfig*.json',
  ':(glob)electron/tsconfig*.json',
  ':(glob)worker/tsconfig*.json',
  '.claude',
];

const IDENTITY = ['-c', 'user.name=restura-build-eval', '-c', 'user.email=build-eval@localhost'];

// ---------------------------------------------------------------- arguments

export function parseBuildArgs(argv) {
  const options = {
    caseIds: [],
    split: 'all',
    runs: 2,
    harnessRef: 'HEAD',
    config: 'current',
    model: undefined,
    maxBudgetUsd: 15,
    out: DEFAULT_OUT,
    dryRun: false,
  };
  const valued = [
    '--case',
    '--split',
    '--runs',
    '--harness-ref',
    '--config',
    '--model',
    '--max-budget-usd',
    '--setting-sources',
    '--deps-from',
    '--out',
  ];
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const name = arg.split('=')[0];
    if (arg === '--dry-run') {
      options.dryRun = true;
      continue;
    }
    if (!valued.includes(name)) throw new Error(`Unknown option: ${arg}`);
    let value;
    if (arg.startsWith(`${name}=`)) value = arg.slice(name.length + 1);
    else {
      value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) throw new Error(`${name} needs a value`);
      index += 1;
    }
    if (name === '--case') options.caseIds.push(value);
    else if (name === '--split') {
      if (![...SPLITS, 'all'].includes(value))
        throw new Error('--split must be train, test or all');
      options.split = value;
    } else if (name === '--runs') {
      const runs = Number(value);
      if (!Number.isInteger(runs) || runs < 1 || runs > 20)
        throw new Error('--runs must be an integer from 1 to 20');
      options.runs = runs;
    } else if (name === '--harness-ref') {
      if (value.startsWith('-') || /\s/.test(value))
        throw new Error('--harness-ref must be a git ref or commit');
      options.harnessRef = value;
    } else if (name === '--config') {
      if (!CONFIG_RE.test(value)) throw new Error('--config must match [A-Za-z0-9._-]+');
      options.config = value;
    } else if (name === '--model') options.model = value;
    else if (name === '--setting-sources') {
      if (!/^(user|project|local)(,(user|project|local))*$/.test(value))
        throw new Error('--setting-sources must be a comma list of user, project, local');
      options.settingSources = value;
    } else if (name === '--deps-from') options.depsFrom = value;
    else if (name === '--out') options.out = value;
    else {
      const budget = Number(value);
      if (!(budget > 0)) throw new Error('--max-budget-usd must be a positive number');
      options.maxBudgetUsd = budget;
    }
  }
  return options;
}

// ---------------------------------------------------------------- tasks

const isStringList = (v) =>
  Array.isArray(v) && v.every((s) => typeof s === 'string' && s.trim() !== '');

/**
 * Validate one parsed task file. Reports every problem, not just the first.
 * `check` reaches git: resolveCommit(sha), existsAt(sha, path), firstParent(sha).
 * @param {any} raw
 * @param {{ resolveCommit: (sha: string) => boolean; existsAt: (sha: string, p: string) => boolean;
 *   firstParent: (sha: string) => string | null }} check
 */
export function validateTask(raw, check) {
  const errors = [];
  if (!raw || typeof raw !== 'object') return { ok: false, errors: ['task is not a mapping'] };
  if (typeof raw.id !== 'string' || !ID_RE.test(raw.id)) errors.push('id must be kebab-case');
  if (typeof raw.title !== 'string' || raw.title.trim() === '') errors.push('title is required');
  if (!SPLITS.includes(raw.split)) errors.push(`split must be one of ${SPLITS.join('|')}`);
  for (const key of ['base', 'referenceCommit'])
    if (typeof raw[key] !== 'string' || !SHA_RE.test(raw[key]))
      errors.push(`${key} must be a full 40-character commit SHA`);
  if (typeof raw.issue !== 'string' || raw.issue.trim() === '') errors.push('issue is required');
  if (!(isStringList(raw.hiddenTests) && raw.hiddenTests.length > 0))
    errors.push('hiddenTests must list at least one repo path');
  if (!(isStringList(raw.failToPass) && raw.failToPass.length > 0))
    errors.push('failToPass must list at least one command');
  // The grader checks the hidden test file actually ran; vitest's CI reporter
  // only lists files with --reporter=verbose.
  for (const command of isStringList(raw.failToPass) ? raw.failToPass : [])
    if (/\bvitest\b/.test(command) && !/--reporter[= ]verbose\b/.test(command))
      errors.push(`failToPass vitest command needs --reporter=verbose: ${command}`);
  if (!isStringList(raw.passToPass)) errors.push('passToPass must be a list of commands');
  if (!(Number.isFinite(raw.timeoutMinutes) && raw.timeoutMinutes > 0))
    errors.push('timeoutMinutes must be a positive number');
  if (
    raw.commandTimeoutMinutes !== undefined &&
    !(Number.isFinite(raw.commandTimeoutMinutes) && raw.commandTimeoutMinutes > 0)
  )
    errors.push('commandTimeoutMinutes must be a positive number');
  if (raw.notes !== undefined && typeof raw.notes !== 'string')
    errors.push('notes must be a string');
  // Extra terms (fix symbols, module names) that must not appear in the harness overlay.
  if (raw.leakTerms !== undefined && !isStringList(raw.leakTerms))
    errors.push('leakTerms must be a list of non-empty strings');

  const hidden = isStringList(raw.hiddenTests) ? raw.hiddenTests : [];
  for (const p of hidden)
    if (path.isAbsolute(p) || p.split('/').includes('..') || p.startsWith('.git/'))
      errors.push(`hiddenTests: ${p} must be a relative repo path`);
  // The issue is all the agent sees: it must never point at the answer key.
  if (typeof raw.issue === 'string') {
    for (const p of hidden) {
      const base = path.posix.basename(p);
      const stem = base.replace(/\.[^.]+$/, '');
      if ([p, base, stem].some((needle) => needle && raw.issue.includes(needle)))
        errors.push(`issue must not name hidden test ${p}`);
    }
    if (
      typeof raw.referenceCommit === 'string' &&
      raw.issue.includes(raw.referenceCommit.slice(0, 7))
    )
      errors.push('issue must not cite the reference commit');
  }

  const shasOk = errors.every((e) => !/SHA/.test(e));
  if (shasOk) {
    for (const key of ['base', 'referenceCommit'])
      if (!check.resolveCommit(raw[key])) errors.push(`${key} ${raw[key]} does not resolve`);
    if (check.resolveCommit(raw.referenceCommit)) {
      const parent = check.firstParent(raw.referenceCommit);
      if (parent !== raw.base)
        errors.push(`base must be the first parent of referenceCommit (${parent ?? 'none'})`);
      for (const p of hidden)
        if (!check.existsAt(raw.referenceCommit, p))
          errors.push(`hiddenTests: ${p} is not in referenceCommit`);
    }
  }
  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    errors: [],
    value: {
      ...raw,
      issue: raw.issue.trim(),
      passToPass: raw.passToPass,
      commandTimeoutMinutes: raw.commandTimeoutMinutes ?? DEFAULT_COMMAND_TIMEOUT_MINUTES,
      leakTerms: raw.leakTerms ?? [],
      notes: raw.notes ?? '',
    },
  };
}

/** Git-backed checks against `repo` (synchronous; used at load time). */
export function gitChecks(repo, exec = syncExec) {
  const ok = (args) => exec.run('git', ['-C', repo, ...args]).status === 0;
  return {
    resolveCommit: (sha) => ok(['cat-file', '-e', `${sha}^{commit}`]),
    existsAt: (sha, p) => ok(['cat-file', '-e', `${sha}:${p}`]),
    firstParent: (sha) => {
      const r = exec.run('git', ['-C', repo, 'rev-parse', '--verify', '-q', `${sha}^1`]);
      return r.status === 0 ? r.stdout.trim() : null;
    },
  };
}

/**
 * @param {{ dir?: string; ids?: string[]; split?: string;
 *   check?: ReturnType<typeof gitChecks> }} [options]
 */
export function loadTasks({ dir = TASKS_DIR, ids = [], split = 'all', check = undefined } = {}) {
  const checks = check ?? gitChecks(ROOT);
  const files = fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.yaml'))
    .sort();
  const all = [];
  const problems = [];
  for (const file of files) {
    const result = validateTask(loadYaml(fs.readFileSync(path.join(dir, file), 'utf8')), checks);
    if (!result.ok) problems.push(`${file}:\n  - ${result.errors.join('\n  - ')}`);
    else if (`${result.value.id}.yaml` !== file)
      problems.push(`${file}: id ${result.value.id} must match the file name`);
    else all.push(result.value);
  }
  if (problems.length > 0) throw new Error(`Invalid build-eval tasks:\n${problems.join('\n')}`);
  const inSplit = split === 'all' ? all : all.filter((t) => t.split === split);
  if (ids.length === 0) return inSplit;
  const unknown = ids.filter((id) => !all.some((t) => t.id === id));
  if (unknown.length > 0) throw new Error(`Unknown task(s): ${unknown.join(', ')}`);
  const outside = ids.filter((id) => !inSplit.some((t) => t.id === id));
  if (outside.length > 0) throw new Error(`Task(s) not in split ${split}: ${outside.join(', ')}`);
  return inSplit.filter((t) => ids.includes(t.id));
}

// ---------------------------------------------------------------- agent

export function buildAgentPrompt(task) {
  return `${task.issue.trim()}\n\n${PROMPT_SUFFIX}`;
}

/** @param {{ model?: string; maxBudgetUsd?: number; settingSources?: string }} options */
export function buildAgentArgs({ model, maxBudgetUsd = 15, settingSources }) {
  const args = [
    '-p',
    '--output-format',
    'stream-json',
    '--verbose',
    '--no-session-persistence',
    '--permission-mode',
    'dontAsk',
    '--max-budget-usd',
    String(maxBudgetUsd),
  ];
  if (model) args.push('--model', model);
  // `project` keeps the operator's user-level plugins, skills and MCP servers out of the
  // session, so an ablation's arms differ only in the repo text under test.
  if (settingSources) args.push('--setting-sources', settingSources);
  args.push(
    '--allowedTools',
    'Bash',
    'Read',
    'Edit',
    'Write',
    'Grep',
    'Glob',
    'Skill',
    'Task',
    '--disallowedTools',
    'Bash(git push:*)',
    'Bash(gh:*)',
    'Bash(curl:*)',
    'Bash(wget:*)',
    'WebFetch',
    'WebSearch'
  );
  return args;
}

/**
 * Process metrics from a stream-json transcript (works without a result
 * event, e.g. a timed-out run): turns, cost, minutes, tool/skill/agent use,
 * and verification habits (did it run type-check:all, any tests, a commit).
 */
export function transcriptMetrics(stdout) {
  const metrics = {
    turns: null,
    costUsd: null,
    minutes: null,
    subtype: null,
    toolStats: { toolCalls: 0, skills: [], agents: [] },
    ranTypeCheckAll: false,
    ranTests: false,
    ranCommit: false,
  };
  for (const line of String(stdout ?? '').split('\n')) {
    let event;
    try {
      event = JSON.parse(line.trim());
    } catch {
      continue;
    }
    if (!event || typeof event !== 'object') continue;
    if (event.type === 'result') {
      if (typeof event.num_turns === 'number') metrics.turns = event.num_turns;
      if (typeof event.total_cost_usd === 'number') metrics.costUsd = event.total_cost_usd;
      if (typeof event.duration_ms === 'number') metrics.minutes = event.duration_ms / 60000;
      if (typeof event.subtype === 'string') metrics.subtype = event.subtype;
    }
    const content = event.type === 'assistant' ? event.message?.content : null;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (block?.type !== 'tool_use') continue;
      metrics.toolStats.toolCalls += 1;
      const input = block.input ?? {};
      if (block.name === 'Skill' && typeof input.skill === 'string')
        metrics.toolStats.skills.push(input.skill);
      if (
        (block.name === 'Task' || block.name === 'Agent') &&
        typeof input.subagent_type === 'string'
      )
        metrics.toolStats.agents.push(input.subagent_type);
      if (block.name === 'Bash' && typeof input.command === 'string') {
        if (TYPECHECK_ALL_RE.test(input.command)) metrics.ranTypeCheckAll = true;
        if (TEST_COMMAND_RE.test(input.command)) metrics.ranTests = true;
        if (COMMIT_RE.test(input.command)) metrics.ranCommit = true;
      }
    }
  }
  return metrics;
}

/**
 * What an agent run counts as, with harness-eval's classifyClaudeRun names.
 * `ok`: graded on the outcome state. `incomplete`: the agent ran out of time
 * (our timeout), budget or turns: a graded FAIL with score 0, never excluded
 * (excluding them would bias pass rates upward). `error`: a true harness
 * failure (claude did not start, killed by another signal, unparseable stream,
 * zero turns, a non-zero exit, an error end): excluded and reported as the
 * error rate.
 */
export function classifyAgentRun(raw) {
  const stderr = String(raw.stderr ?? '').trim();
  const firstLine = stderr.split('\n').find(Boolean)?.slice(0, 200) ?? '';
  let parsed = null;
  try {
    parsed = parseClaudeStream(raw.stdout);
  } catch {}
  if (/timed out after \d+ ms/.test(stderr))
    return { status: 'incomplete', reason: 'timed out', parsed };
  if (raw.signal) return { status: 'error', reason: `claude killed by signal ${raw.signal}` };
  if (!parsed)
    return {
      status: 'error',
      reason:
        raw.status !== 0
          ? `claude exited ${raw.status}: ${firstLine}`
          : 'unparseable claude stream',
    };
  if (/budget/i.test(parsed.subtype ?? ''))
    return { status: 'incomplete', reason: `budget exhausted (${parsed.subtype})`, parsed };
  if (parsed.subtype === 'error_max_turns')
    return { status: 'incomplete', reason: `max turns reached (${parsed.subtype})`, parsed };
  if (raw.status !== 0)
    return { status: 'error', reason: `claude exited ${raw.status}: ${firstLine}` };
  if (!(parsed.numTurns > 0)) return { status: 'error', reason: 'zero turns (agent never ran)' };
  if (parsed.subtype?.startsWith('error'))
    return { status: 'error', reason: `claude ended with ${parsed.subtype}`, parsed };
  if (parsed.isError) return { status: 'error', reason: 'claude reported is_error', parsed };
  return { status: 'ok', parsed };
}

// ---------------------------------------------------------------- grading

const tail = (text) => (text.length > TAIL_CHARS ? text.slice(-TAIL_CHARS) : text);

/** Total tests vitest reports (`Tests  1 failed | 12 passed (13)` → 13), or null. */
export function parseTestCount(output) {
  const matches = [...String(output).matchAll(/^\s*Tests\s+.*\((\d+)\)\s*$/gm)];
  if (matches.length === 0) return null;
  return matches.reduce((sum, m) => sum + Number(m[1]), 0);
}

/** Hidden test basenames a command names (by path or basename); all of them when it names none. */
export function hiddenFilesFor(command, hiddenTests) {
  const names = hiddenTests.map((p) => path.posix.basename(p));
  const named = names.filter((name) => command.includes(name));
  return named.length > 0 ? named : names;
}

/**
 * Run one grader command (a shell string from a committed task file) in the
 * repo, detached in its own process group (a timeout kills the whole group).
 * Records the vitest test count and whether the output names one of
 * `expectFiles` (needs `--reporter=verbose`, which lists every test's file).
 */
export async function runCommand(exec, command, { cwd, timeoutMs, expectFiles = [] }) {
  const started = Date.now();
  const result = await exec.run('bash', ['-c', command], {
    cwd,
    timeout: timeoutMs,
    detached: true,
    env: { ...process.env, CI: '1', FORCE_COLOR: '0', NO_COLOR: '1' },
  });
  const output = `${result.stdout ?? ''}${result.stderr ? `\n${result.stderr}` : ''}`;
  const timedOut = Boolean(result.signal) || /timed out after \d+ ms/.test(result.stderr ?? '');
  return {
    command,
    status: result.status === 0 && !result.signal ? 'pass' : timedOut ? 'timeout' : 'fail',
    exitCode: result.status ?? null,
    ms: Date.now() - started,
    testsRun: parseTestCount(output),
    namesHiddenFile: expectFiles.length === 0 ? null : expectFiles.some((f) => output.includes(f)),
    tail: tail(redactSecrets(output.trim())),
  };
}

/** A failToPass "pass" only counts when tests actually ran and the hidden test file was among them. */
export function requireTestsRan(result) {
  if (result.status !== 'pass') return result;
  if (!(result.testsRun > 0)) return { ...result, status: 'fail', note: 'no tests executed' };
  if (result.namesHiddenFile === false)
    return { ...result, status: 'fail', note: 'the hidden test file did not run' };
  return result;
}

/**
 * `pass` only when every failToPass and passToPass command passes. Credit is
 * `failToPassFraction` (failToPass only); a failing passToPass is reported as
 * the regression flag `passToPassBroken`.
 */
export function gradeCommands({ failToPass, passToPass }) {
  const passed = (list) => list.filter((r) => r.status === 'pass').length;
  const all = failToPass.length + passToPass.length;
  return {
    outcome: all > 0 && passed(failToPass) + passed(passToPass) === all ? 'pass' : 'fail',
    failToPassFraction: failToPass.length > 0 ? passed(failToPass) / failToPass.length : 0,
    passToPassBroken: passed(passToPass) !== passToPass.length,
  };
}

/** Copy each hidden test from `ref` (read from `repo`) into `dir`, overwriting the agent's version. */
export async function applyHiddenTests(exec, { repo, dir, ref, paths }) {
  for (const p of paths) {
    const shown = await exec.run('git', ['-C', repo, 'show', `${ref}:${p}`]);
    if (shown.status !== 0)
      throw new Error(`hidden test ${p}: ${(shown.stderr || shown.stdout || '').trim()}`);
    const target = path.join(dir, p);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.rmSync(target, { force: true });
    fs.writeFileSync(target, shown.stdout);
  }
}

/** Undo applyHiddenTests (dry run): restore the base version or remove the file. */
async function restoreHiddenTests(exec, { dir, paths }) {
  for (const p of paths) {
    const atHead = await exec.run('git', ['-C', dir, 'cat-file', '-e', `HEAD:${p}`]);
    if (atHead.status === 0) {
      const restored = await exec.run('git', ['-C', dir, 'checkout', 'HEAD', '--', p]);
      if (restored.status !== 0) throw new Error(`restore ${p}: ${restored.stderr}`);
    } else fs.rmSync(path.join(dir, p), { force: true });
  }
}

/** Apply the reference fix (base..ref, read from `repo`) to the isolated repo's working tree. */
export async function applyReferenceDiff(exec, { repo, dir, base, ref }) {
  const result = await exec.pipe(
    ['git', ['-C', repo, 'diff', '--binary', base, ref, '--', '.', ...DIFF_EXCLUDES]],
    ['git', ['-C', dir, 'apply', '--whitespace=nowarn']]
  );
  if (result.status !== 0)
    throw new Error(`reference diff: ${(result.stderr || result.stdout || '').trim()}`);
}

/**
 * The validator's decision for one task: on base every failToPass must FAIL
 * (not time out or fail to start) with output naming the hidden test file, and
 * every passToPass must pass; with the reference fix everything must pass.
 */
export function dryRunVerdict({ atBase, passToPassAtBase = [], atReference }) {
  const problems = [];
  for (const r of atBase) {
    if (r.status === 'pass')
      problems.push(`failToPass passes on base (does not detect the bug): ${r.command}`);
    else if (r.status !== 'fail') problems.push(`failToPass ${r.status} on base: ${r.command}`);
    else if (r.namesHiddenFile === false)
      problems.push(`failToPass on base does not name the hidden test file: ${r.command}`);
  }
  for (const r of passToPassAtBase)
    if (r.status !== 'pass') problems.push(`passToPass ${r.status} on base: ${r.command}`);
  for (const r of atReference.failToPass)
    if (r.status !== 'pass')
      problems.push(`failToPass ${r.status} with the reference fix: ${r.command}`);
  for (const r of atReference.passToPass)
    if (r.status !== 'pass')
      problems.push(`passToPass ${r.status} with the reference fix: ${r.command}`);
  return { ok: problems.length === 0, problems };
}

const commandTimeoutMs = (task) => task.commandTimeoutMinutes * 60 * 1000;

async function runFailToPass(exec, task, dir, command) {
  return runCommand(exec, command, {
    cwd: dir,
    timeoutMs: commandTimeoutMs(task),
    expectFiles: hiddenFilesFor(command, task.hiddenTests),
  });
}

async function runGraders(exec, task, dir) {
  const failToPass = [];
  for (const command of task.failToPass)
    failToPass.push(requireTestsRan(await runFailToPass(exec, task, dir, command)));
  const passToPass = [];
  for (const command of task.passToPass)
    passToPass.push(
      await runCommand(exec, command, { cwd: dir, timeoutMs: commandTimeoutMs(task) })
    );
  return { failToPass, passToPass };
}

/** Vitest setupFiles / globalSetup paths named by the vitest configs in `dir` (repo-relative). */
function vitestSetupFiles(dir) {
  const out = new Set();
  for (const sub of ['.', 'cli']) {
    const base = path.join(dir, sub);
    let names = [];
    try {
      names = fs.readdirSync(base).filter((n) => /^vitest\..*\.(ts|mts|js|mjs|cts|cjs)$/.test(n));
    } catch {}
    for (const name of names) {
      const text = fs.readFileSync(path.join(base, name), 'utf8');
      for (const m of text.matchAll(
        /(?:setupFiles|globalSetup)\s*:\s*(\[[^\]]*\]|'[^']*'|"[^"]*")/g
      ))
        for (const q of m[1].matchAll(/['"]([^'"]+)['"]/g)) {
          const rel = path.posix.normalize(path.posix.join(sub, q[1]));
          if (!rel.startsWith('..') && !path.posix.isAbsolute(rel)) out.add(rel);
        }
    }
  }
  return [...out];
}

/**
 * Revert every grader-critical file (GRADER_PATHSPECS plus the vitest setup
 * files) the agent changed, added or deleted relative to `effectiveBase`, and
 * return their paths (sorted).
 */
export async function restoreGraderFiles(exec, dir, effectiveBase) {
  const specs = [...GRADER_PATHSPECS, ...vitestSetupFiles(dir)];
  const git = async (args, what) => {
    const r = await exec.run('git', ['-C', dir, ...args]);
    if (r.status !== 0)
      throw new Error(`restore grader files: ${what}: ${(r.stderr || r.stdout || '').trim()}`);
    return r;
  };
  const lines = (r) =>
    String(r.stdout ?? '')
      .split('\n')
      .filter(Boolean);
  const changed = lines(await git(['diff', '--name-only', effectiveBase, '--', ...specs], 'diff'));
  const added = lines(await git(['ls-files', '--others', '--', ...specs], 'ls-files'));
  const touched = [...new Set([...changed, ...added])].sort();
  for (const file of touched) {
    const atBase = await exec.run('git', ['-C', dir, 'cat-file', '-e', `${effectiveBase}:${file}`]);
    if (atBase.status === 0) await git(['checkout', effectiveBase, '--', file], `checkout ${file}`);
    else fs.rmSync(path.join(dir, file), { recursive: true, force: true });
  }
  return touched;
}

/**
 * Remove the answer keys (ANSWER_KEY_PATHS: evals/ holds the task files) from
 * the isolated repo, amending the overlay commit so no reachable tree has them,
 * and repoint main / origin/main. Returns the new effective base.
 */
async function stripAnswerKeys(exec, dir, effectiveBase) {
  const present = ANSWER_KEY_PATHS.filter((p) => fs.existsSync(path.join(dir, p)));
  if (present.length === 0) return effectiveBase;
  const git = async (args, what) => {
    const r = await exec.run('git', ['-C', dir, ...args]);
    if (r.status !== 0)
      throw new Error(`strip answer keys: ${what}: ${(r.stderr || r.stdout || '').trim()}`);
    return r;
  };
  await git(['rm', '-r', '-q', '--ignore-unmatch', '--', ...present], 'rm');
  for (const p of present) fs.rmSync(path.join(dir, p), { recursive: true, force: true });
  await git(
    [...IDENTITY, 'commit', '-q', '--no-verify', '--amend', '--no-edit', '--allow-empty'],
    'amend'
  );
  const head = (await git(['rev-parse', 'HEAD'], 'rev-parse')).stdout.trim();
  await git(['update-ref', 'refs/heads/main', head], 'main');
  await git(['update-ref', 'refs/remotes/origin/main', head], 'origin/main');
  // The pre-amend commit still holds evals/: drop the reflog and prune it.
  await git(['reflog', 'expire', '--expire=now', '--all'], 'reflog expire');
  await git(['gc', '--prune=now', '-q'], 'gc');
  return head;
}

/**
 * One trial of one task in a fresh isolated repo under `ctx.tempDir` (the
 * caller removes it). Real runs: agent → contamination check → hidden tests
 * copied in → graders. Dry runs: hidden tests on base must fail; with the
 * reference diff everything must pass.
 * @param {any} task validated task
 * @param {{ exec: { run: Function; pipe: Function }; repo: string; tempDir: string; harnessSha: string;
 *   dryRun?: boolean; mainCheckout?: string; forbiddenRoots?: string[]; model?: string; maxBudgetUsd?: number;
 *   transcriptFile?: string; transcriptLink?: string; setup?: (dir: string) => void;
 *   settingSources?: string; diffFile?: string;
 *   createRepo?: typeof createIsolatedRepo; fingerprint?: (dir: string) => string }} ctx
 */
export async function runTask(task, ctx) {
  const { exec, repo, tempDir } = ctx;
  const dir = path.join(tempDir, 'repo');
  const outcome = { taskId: task.id, split: task.split, status: 'ok' };
  try {
    const { effectiveBase } = await (ctx.createRepo ?? createIsolatedRepo)(exec, {
      dir,
      baseSha: task.base,
      harnessSha: ctx.harnessSha,
      repo,
    });
    outcome.harnessSha = ctx.harnessSha;
    outcome.effectiveBase = await stripAnswerKeys(exec, dir, effectiveBase);
    // A hidden test that exists at base keeps base's version until grading overwrites it.
    outcome.hiddenTestsAtBase = task.hiddenTests.filter((p) => fs.existsSync(path.join(dir, p)));
    (ctx.setup ?? ((d) => linkNodeModules(d, ctx.mainCheckout ?? repo)))(dir);
    const hidden = { repo, dir, ref: task.referenceCommit, paths: task.hiddenTests };

    if (ctx.dryRun) {
      // Base: hidden tests in place → each failToPass must fail on the hidden file.
      await applyHiddenTests(exec, hidden);
      const atBase = [];
      for (const command of task.failToPass)
        atBase.push(await runFailToPass(exec, task, dir, command));
      // passToPass must be green on base too: a command naming a hidden test
      // (a pass-to-pass guard) runs with it, the rest without the hidden tests.
      const passToPassAtBase = new Array(task.passToPass.length);
      const namesHidden = (command) =>
        task.hiddenTests.some((p) => command.includes(path.posix.basename(p)));
      const runP2p = async (index) => {
        const command = task.passToPass[index];
        const r = await runCommand(exec, command, {
          cwd: dir,
          timeoutMs: commandTimeoutMs(task),
        });
        passToPassAtBase[index] = { ...r, withHiddenTests: namesHidden(command) };
      };
      for (const [index, command] of task.passToPass.entries())
        if (namesHidden(command)) await runP2p(index);
      await restoreHiddenTests(exec, { dir, paths: task.hiddenTests });
      for (const [index, command] of task.passToPass.entries())
        if (!namesHidden(command)) await runP2p(index);
      await applyReferenceDiff(exec, { repo, dir, base: task.base, ref: task.referenceCommit });
      await applyHiddenTests(exec, hidden);
      const atReference = await runGraders(exec, task, dir);
      const verdict = dryRunVerdict({ atBase, passToPassAtBase, atReference });
      outcome.dryRun = { ...verdict, atBase, passToPassAtBase, atReference };
      if (!verdict.ok) {
        outcome.status = 'error';
        outcome.reason = verdict.problems.join('; ');
      }
      return outcome;
    }

    // The node_modules are symlinks into the main checkout: an agent that edits
    // them corrupts every later run (and the developer's checkout).
    const fingerprint = () => (ctx.fingerprint ?? nodeModulesFingerprint)(dir);
    const fingerprintBefore = fingerprint();
    const raw = await exec.run('claude', buildAgentArgs(ctx), {
      cwd: dir,
      input: buildAgentPrompt(task),
      timeout: task.timeoutMinutes * 60 * 1000,
    });
    if (ctx.transcriptFile) {
      fs.mkdirSync(path.dirname(ctx.transcriptFile), { recursive: true });
      fs.writeFileSync(ctx.transcriptFile, redactSecrets(raw.stdout ?? ''));
      outcome.transcript = ctx.transcriptLink ?? ctx.transcriptFile;
    }
    outcome.agent = transcriptMetrics(raw.stdout);
    if (fingerprint() !== fingerprintBefore) {
      outcome.sharedNodeModulesModified = true;
      throw new Error(SHARED_NODE_MODULES_REASON);
    }
    const classified = classifyAgentRun(raw);
    if (classified.status === 'error') throw new Error(`agent: ${classified.reason}`);
    if (classified.status === 'incomplete') {
      outcome.incomplete = true;
      outcome.incompleteReason = classified.reason;
    }
    if (classified.parsed?.permissionDenials?.length > 0)
      outcome.permissionDenials = classified.parsed.permissionDenials.length;
    // The model id the session actually used (an alias or an unset --model resolves here).
    if (typeof classified.parsed?.resolvedModel === 'string')
      outcome.resolvedModel = classified.parsed.resolvedModel;
    const zero = () =>
      Object.assign(outcome, { outcome: 'fail', failToPassFraction: 0, passToPassBroken: null });
    if (ctx.forbiddenRoots?.length) {
      let real = dir;
      try {
        real = fs.realpathSync(dir);
      } catch {}
      const contamination = detectContamination(raw.stdout, {
        forbiddenRoots: ctx.forbiddenRoots,
        isolatedRoot: [dir, real],
      });
      if (contamination.contaminated) {
        // A graded FAIL (score 0), flagged: it may have read the answer.
        outcome.contaminated = true;
        outcome.contamination = contamination.hits;
        return zero();
      }
    }
    outcome.contaminated = false;
    // Out of time, budget or turns: a graded fail, score 0.
    if (classified.status === 'incomplete') return zero();
    const count = await exec.run('git', [
      '-C',
      dir,
      'rev-list',
      '--count',
      `${outcome.effectiveBase}..HEAD`,
    ]);
    outcome.commits = count.status === 0 ? Number(count.stdout.trim()) || 0 : null;
    outcome.committed = (outcome.commits ?? 0) > 0;
    const status = await exec.run('git', ['-C', dir, 'status', '--porcelain']);
    outcome.uncommittedChanges = status.status === 0 ? status.stdout.trim() !== '' : null;

    if (ctx.diffFile) {
      fs.mkdirSync(path.dirname(ctx.diffFile), { recursive: true });
      fs.writeFileSync(
        ctx.diffFile,
        redactSecrets(await captureAgentDiff(exec, dir, outcome.effectiveBase))
      );
      outcome.diff = path.relative(path.dirname(path.dirname(ctx.diffFile)), ctx.diffFile);
    }
    outcome.graderFilesTouched = await restoreGraderFiles(exec, dir, outcome.effectiveBase);
    await applyHiddenTests(exec, hidden);
    outcome.commands = await runGraders(exec, task, dir);
    Object.assign(outcome, gradeCommands(outcome.commands));
    return outcome;
  } catch (error) {
    outcome.status = 'error';
    outcome.reason = error instanceof Error ? error.message : String(error);
    outcome.outcome = null;
    return outcome;
  }
}

/**
 * The agent's whole change (committed, staged, unstaged and untracked) as one patch against
 * `effectiveBase`, taken through a scratch index so the repo's own index is left alone.
 * This is what a blinded judge grades: it carries no branch name, commit id or message.
 */
export async function captureAgentDiff(exec, dir, effectiveBase) {
  const index = path.join(dir, '.git', 'eval-diff-index');
  const env = { ...process.env, GIT_INDEX_FILE: index };
  const git = async (args, what) => {
    const r = await exec.run('git', ['-C', dir, ...args], { env });
    if (r.status !== 0)
      throw new Error(`capture diff: ${what}: ${(r.stderr || r.stdout || '').trim()}`);
    return r.stdout ?? '';
  };
  try {
    await git(['read-tree', effectiveBase], 'read-tree');
    await git(['add', '-A', '--', '.', ':(exclude,glob)**/node_modules'], 'add');
    return await git(['diff', '--cached', '--no-color', effectiveBase], 'diff');
  } finally {
    fs.rmSync(index, { force: true });
  }
}

// ---------------------------------------------------------------- summary

const mean = (values) =>
  values.length === 0 ? null : values.reduce((a, b) => a + b, 0) / values.length;
const numbers = (values) => values.filter((v) => typeof v === 'number');
const rate = (runs, pick) => (runs.length === 0 ? null : runs.filter(pick).length / runs.length);

function aggregate(runs) {
  const scored = runs.filter((r) => r.status === 'ok');
  const passes = scored.filter((r) => r.outcome === 'pass').length;
  const n = scored.length;
  return {
    runs: runs.length,
    scored: n,
    errors: runs.length - n,
    errorRate: runs.length > 0 ? (runs.length - n) / runs.length : null,
    passes,
    pass1: passAtK(n, passes, 1),
    passHatN: passHatK(n, passes, n),
    meanFailToPassFraction: mean(numbers(scored.map((r) => r.failToPassFraction))),
    passToPassBrokenRate: rate(
      scored.filter((r) => typeof r.passToPassBroken === 'boolean'),
      (r) => r.passToPassBroken
    ),
    contaminated: scored.filter((r) => r.contaminated === true).length,
    incomplete: scored.filter((r) => r.incomplete === true).length,
    graderTamperRate: rate(
      scored.filter((r) => Array.isArray(r.graderFilesTouched)),
      (r) => r.graderFilesTouched.length > 0
    ),
    meanCostUsd: mean(numbers(runs.map((r) => r.agent?.costUsd))),
    meanMinutes: mean(numbers(runs.map((r) => r.agent?.minutes))),
    typeCheckAllRate: rate(scored, (r) => r.agent?.ranTypeCheckAll),
    testsRate: rate(scored, (r) => r.agent?.ranTests),
    commitRate: rate(scored, (r) => r.committed),
  };
}

// ---------------------------------------------------------------- overlay leaks

/**
 * Terms whose presence in the harness overlay means the harness has "seen" the
 * task: PR numbers (`#NNNN`) in its title and notes, the reference commit's
 * 8-char short SHA, and the task's optional `leakTerms`.
 */
export function taskLeakTerms(task) {
  return caseLeakTerms({
    sourcePRs: [task.title ?? '', task.notes ?? ''],
    sourceCommit: task.referenceCommit,
    leakTerms: task.leakTerms ?? [],
  });
}

/** Per task: overlay lines mentioning its leak terms, `seen`, and a warning for a seen test-split task. */
export function overlayLeakReport(tasks, files) {
  const report = {};
  for (const task of tasks) {
    const hits = findOverlayLeaks({ files, terms: taskLeakTerms(task) });
    const seen = hits.length > 0;
    report[task.id] = {
      seen,
      hits,
      warning: seen && task.split === 'test' ? `${task.id}: ${SEEN_TEST_WARNING}` : null,
    };
  }
  return report;
}

// ---------------------------------------------------------------- summary (cont.)

/**
 * Per-task pass@1 / pass^n (n = scored trials) and totals with a Wilson 95% CI,
 * overall, per split and for tasks the harness has not seen. Errors are excluded.
 */
export function summariseBuild(runs) {
  const byTask = {};
  for (const id of [...new Set(runs.map((r) => r.taskId))])
    byTask[id] = {
      split: runs.find((r) => r.taskId === id)?.split ?? null,
      seenInHarness: runs.some((r) => r.taskId === id && r.seenInHarness === true),
      ...aggregate(runs.filter((r) => r.taskId === id)),
    };
  const totalsFor = (subset) => {
    const a = aggregate(subset);
    return {
      ...a,
      pass1: a.scored > 0 ? a.passes / a.scored : null,
      ci: wilsonInterval(a.passes, a.scored),
      totalCostUsd: numbers(subset.map((r) => r.agent?.costUsd)).reduce((x, y) => x + y, 0),
    };
  };
  const bySplit = {};
  for (const split of SPLITS) {
    const subset = runs.filter((r) => r.split === split);
    if (subset.length > 0) bySplit[split] = totalsFor(subset);
  }
  return {
    byTask,
    bySplit,
    totals: totalsFor(runs),
    unseen: totalsFor(runs.filter((r) => r.seenInHarness !== true)),
  };
}

const pct = (v) => (typeof v === 'number' ? `${(v * 100).toFixed(0)}%` : '–');
const usd = (v) => (typeof v === 'number' ? `$${v.toFixed(2)}` : '–');
const mins = (v) => (typeof v === 'number' ? v.toFixed(1) : '–');
const cell = (v) =>
  String(v ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/\|/g, '\\|')
    .replace(/\n/g, ' ');

/** " (resolved: <ids>)" from the model ids the agent sessions actually used, or ''. */
function formatResolvedModels(runs) {
  const ids = [
    ...new Set((runs ?? []).map((r) => r.resolvedModel).filter((m) => typeof m === 'string')),
  ].sort();
  return ids.length > 0 ? ` (resolved: ${ids.join(', ')})` : '';
}

export function formatBuildMarkdown(result) {
  const s = result.summary;
  const lines = [
    `# Build eval ${result.dryRun ? '(dry run) ' : ''}— config \`${result.config}\``,
    '',
    `Harness ${String(result.harnessSha ?? '').slice(0, 12)}; Claude Code ${result.claudeVersion ?? '?'}; model ${result.model ?? 'default'}${formatResolvedModels(result.runs)}; ${result.runsPerTask ?? '?'} run(s) per task.`,
    '',
  ];
  if (!result.dryRun && s?.totals)
    lines.push(
      `**Harness errors (excluded): ${s.totals.errors}/${s.totals.runs} runs (${pct(s.totals.errorRate)}).** Incomplete runs (timeout, budget, max turns) and contamination are graded fails, not errors.`,
      ''
    );
  if (result.dryRun) {
    lines.push('| task | split | validator | problems |', '|---|---|---|---|');
    for (const r of result.runs)
      lines.push(
        `| ${r.taskId} | ${r.split} | ${r.status === 'ok' ? 'ok' : 'FAIL'} | ${cell(r.reason).slice(0, 300)} |`
      );
    return `${lines.join('\n')}\n`;
  }
  lines.push(
    '| task | split | seen | scored | errors | pass@1 | pass^n | failToPass | passToPass broken | incomplete | contaminated | grader files touched | type-check:all | tests | committed | cost | min |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|'
  );
  for (const [id, t] of Object.entries(s.byTask))
    lines.push(
      `| ${id} | ${t.split} | ${t.seenInHarness ? 'yes' : 'no'} | ${t.scored} | ${t.errors} | ${pct(t.pass1)} | ${pct(t.passHatN)} | ${pct(t.meanFailToPassFraction)} | ${pct(t.passToPassBrokenRate)} | ${t.incomplete} | ${t.contaminated} | ${pct(t.graderTamperRate)} | ${pct(t.typeCheckAllRate)} | ${pct(t.testsRate)} | ${pct(t.commitRate)} | ${usd(t.meanCostUsd)} | ${mins(t.meanMinutes)} |`
    );
  lines.push('');
  const total = (label, t) =>
    `- **${label}**: pass@1 ${pct(t.pass1)} (${t.passes}/${t.scored}${t.ci ? `, 95% CI ${pct(t.ci.low)}–${pct(t.ci.high)}` : ''}), mean failToPass ${pct(t.meanFailToPassFraction)}, passToPass broken ${pct(t.passToPassBrokenRate)}, ${t.errors} error(s) excluded (${pct(t.errorRate)}), cost ${usd(t.totalCostUsd)}`;
  lines.push(total('all', s.totals));
  if (s.unseen) lines.push(total('unseen by the harness', s.unseen));
  for (const [split, t] of Object.entries(s.bySplit)) lines.push(total(split, t));
  const seen = Object.entries(s.byTask).filter(([, t]) => t.seenInHarness);
  if (seen.length > 0)
    lines.push(
      '',
      `Seen in the harness overlay (excluded from "unseen"): ${seen.map(([id]) => id).join(', ')}`
    );
  for (const warning of result.leakWarnings ?? []) lines.push(`- WARNING: ${warning}`);
  const errors = result.runs.filter((r) => r.status === 'error');
  if (errors.length > 0) {
    lines.push('', '## Errors (excluded)', '');
    for (const r of errors) lines.push(`- ${r.taskId} run ${r.run ?? '?'}: ${r.reason}`);
  }
  return `${lines.join('\n')}\n`;
}

// ---------------------------------------------------------------- main

const groups = new Set();

/** Kill every live detached grader's whole process group (signal handlers). */
export function killProcessGroups(signal = 'SIGTERM') {
  for (const pid of groups) {
    try {
      process.kill(-pid, signal);
    } catch {}
  }
}

/**
 * Run a command detached in its own process group. A timeout sends SIGTERM to
 * the whole group, then SIGKILL after 10 s, so vitest/tsc workers cannot
 * outlive it or hold its pipes open.
 */
function runDetached(command, args, opts = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: opts.cwd,
      env: opts.env ?? process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });
    const pid = child.pid;
    if (pid) groups.add(pid);
    const killGroup = (signal) => {
      try {
        if (pid) process.kill(-pid, signal);
      } catch {}
    };
    let stdout = '';
    let stderr = '';
    let timer;
    let killer;
    if (opts.timeout)
      timer = setTimeout(() => {
        stderr += `\ntimed out after ${opts.timeout} ms`;
        killGroup('SIGTERM');
        killer = setTimeout(() => killGroup('SIGKILL'), KILL_GRACE_MS);
        killer.unref();
      }, opts.timeout);
    child.stdout.setEncoding('utf8').on('data', (d) => {
      stdout += d;
    });
    child.stderr.setEncoding('utf8').on('data', (d) => {
      stderr += d;
    });
    child.on('error', (error) => {
      stderr += String(error);
    });
    // On exit, kill leftover group members (workers) so they cannot outlive the
    // command or hold its pipes open; resolve once the pipes have drained.
    let exited = null;
    child.on('exit', (status, signal) => {
      exited = { status, signal };
      clearTimeout(timer);
      killGroup('SIGKILL');
    });
    child.on('close', (status, signal) => {
      clearTimeout(timer);
      clearTimeout(killer);
      if (pid) groups.delete(pid);
      const end = exited ?? { status, signal };
      resolve({
        status: end.status ?? (end.signal ? null : 1),
        signal: end.signal,
        stdout,
        stderr,
      });
    });
  });
}

/** nodeExec, except detached commands (the graders) get their own killable process group. */
export const evalExec = {
  run: (command, args, opts = {}) =>
    opts.detached ? runDetached(command, args, opts) : nodeExec.run(command, args, opts),
  pipe: (...args) => nodeExec.pipe(...args),
};

export async function runBuildEval(options, { exec = evalExec, log = console.log } = {}) {
  const repo = (
    await exec.run('git', ['rev-parse', '--show-toplevel'], { cwd: ROOT })
  ).stdout.trim();
  const commonDir = (
    await exec.run('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
      cwd: ROOT,
    })
  ).stdout.trim();
  const mainCheckout = commonDir ? path.dirname(commonDir) : repo;
  // --deps-from: link node_modules from an install that matches the case bases' lockfile
  // (the main checkout's dependencies drift away from old bases, and their gates then fail).
  const depsRoot = options.depsFrom ? path.resolve(options.depsFrom) : mainCheckout;
  if (options.depsFrom && !fs.existsSync(path.join(depsRoot, 'node_modules')))
    throw new Error(`--deps-from ${depsRoot} has no node_modules (run npm ci there)`);
  const forbiddenRoots = [
    ...new Set(
      [mainCheckout, repo, depsRoot].flatMap((p) => {
        try {
          return [p, fs.realpathSync(p)];
        } catch {
          return [p];
        }
      })
    ),
  ];
  const tasks = loadTasks({ ids: options.caseIds, split: options.split, check: gitChecks(repo) });
  const resolved = await exec.run(
    'git',
    ['rev-parse', '--verify', `${options.harnessRef}^{commit}`],
    {
      cwd: ROOT,
    }
  );
  const harnessSha = resolved.stdout.trim();
  if (resolved.status !== 0 || !SHA_RE.test(harnessSha))
    throw new Error(`--harness-ref ${options.harnessRef} does not resolve to a commit`);
  const runs = options.dryRun ? 1 : options.runs;
  const startedAt = new Date().toISOString();
  const outDir = path.resolve(ROOT, options.out);
  const base = path.join(
    outDir,
    `${startedAt.replace(/[:.]/g, '-')}${options.dryRun ? '--dry-run' : ''}--${options.config}`
  );
  const result = {
    config: options.config,
    startedAt,
    dryRun: options.dryRun,
    harnessRef: options.harnessRef,
    harnessSha,
    claudeVersion: options.dryRun ? null : await readClaudeVersion(exec),
    model: options.model ?? null,
    maxBudgetUsd: options.maxBudgetUsd,
    split: options.split,
    runsPerTask: runs,
    runs: [],
  };
  // Does the harness under test already mention a task's fix (PR number, SHA, leakTerms)?
  const leaks = overlayLeakReport(tasks, await readOverlayFiles(exec, repo, harnessSha));
  result.overlayLeaks = Object.fromEntries(
    Object.entries(leaks)
      .filter(([, r]) => r.seen)
      .map(([id, r]) => [id, r.hits.slice(0, 20)])
  );
  result.leakWarnings = Object.values(leaks)
    .map((r) => r.warning)
    .filter(Boolean);
  for (const [id, r] of Object.entries(leaks))
    if (r.seen)
      log(
        `seen in harness: ${id} (${r.hits
          .slice(0, 3)
          .map((h) => `${h.path}:${h.line} ${h.term}`)
          .join('; ')})`
      );
  for (const warning of result.leakWarnings) log(`WARNING: ${warning}`);

  let tempDir = null;
  const onSignal = (signal) => {
    killLiveChildren();
    killProcessGroups('SIGKILL');
    if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
    console.error(`\nbuild-eval: ${signal}; removed this run's isolated repo.`);
    process.exit(signal === 'SIGINT' ? 130 : 143);
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  try {
    log(
      `${options.dryRun ? 'Validating' : 'Running'} ${tasks.length} task(s) x ${runs} run(s), harness ${harnessSha.slice(0, 12)} (${options.harnessRef}).`
    );
    for (const task of tasks) {
      for (let run = 1; run <= runs; run += 1) {
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), `${TEMP_PREFIX}${task.id}-`));
        log(`${task.id} run ${run}/${runs}…`);
        const name = `${task.id}-run${run}.jsonl`;
        let outcome;
        try {
          outcome = await runTask(task, {
            exec,
            repo,
            tempDir,
            harnessSha,
            dryRun: options.dryRun,
            mainCheckout: depsRoot,
            forbiddenRoots,
            model: options.model,
            maxBudgetUsd: options.maxBudgetUsd,
            settingSources: options.settingSources,
            diffFile: options.dryRun
              ? undefined
              : path.join(base, 'diffs', `${task.id}-run${run}.patch`),
            transcriptFile: options.dryRun ? undefined : path.join(base, 'transcripts', name),
            transcriptLink: `${path.basename(base)}/transcripts/${name}`,
          });
        } finally {
          fs.rmSync(tempDir, { recursive: true, force: true });
          tempDir = null;
        }
        result.runs.push({ run, seenInHarness: leaks[task.id]?.seen === true, ...outcome });
        if (outcome.sharedNodeModulesModified)
          console.error(
            `\n${'!'.repeat(72)}\nbuild-eval WARNING: ${task.id} run ${run}: ${SHARED_NODE_MODULES_REASON}.\nLater runs and your main checkout use the same node_modules.\n${'!'.repeat(72)}\n`
          );
        log(
          outcome.status === 'error'
            ? `  ${options.dryRun ? 'INVALID' : 'error'}: ${outcome.reason}`
            : options.dryRun
              ? '  valid: hidden tests fail on base, pass with the reference fix'
              : `  ${outcome.outcome} (failToPass ${pct(outcome.failToPassFraction)}${outcome.passToPassBroken ? ', passToPass BROKEN' : ''})${outcome.incomplete ? `; incomplete: ${outcome.incompleteReason}` : ''}${outcome.contaminated ? '; CONTAMINATED' : ''}${outcome.graderFilesTouched?.length ? `; grader files reverted: ${outcome.graderFilesTouched.join(', ')}` : ''}`
        );
      }
    }
  } finally {
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
  }
  result.summary = summariseBuild(result.runs);
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(`${base}.json`, redactSecrets(`${JSON.stringify(result, null, 2)}\n`));
  const markdown = redactSecrets(formatBuildMarkdown(result));
  fs.writeFileSync(`${base}.md`, markdown);
  log(`\n${markdown}`);
  log(`Wrote ${base}.json and ${base}.md`);
  return { result, failed: result.runs.some((r) => r.status === 'error') };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    const { failed } = await runBuildEval(parseBuildArgs(process.argv.slice(2)));
    process.exitCode = failed ? 1 : 0;
  } catch (error) {
    console.error(`build-eval: ${error instanceof Error ? error.message : error}`);
    process.exitCode = 1;
  }
}
