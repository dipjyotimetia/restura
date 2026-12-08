#!/usr/bin/env node
// Deterministic half of the `verify` skill: run the cheapest checks that cover
// what this branch changed, report each as pass/fail, and stamp the result.
//
// "Running a script is cheaper than reasoning through the steps": the skill
// decides what to fix, this script decides what to run. Steps run cheap-first
// (lint → types → tests → boundaries) and all of them run, so one round shows
// every failure. Steps a script cannot run here (desktop launch, cross-backend
// parity review) are printed as MANUAL items for the agent to do or rule out.
//
// On a full pass it writes a stamp (`<git dir>/restura-verify-stamp`) holding a
// signature of the content of every verifiable changed file. The Stop hook and
// the commit gate (.claude/hooks/guard-bash.mjs) read it: any later edit makes
// it stale. See .claude/hooks/_shared.mjs (verifyStatus).
//
//   node scripts/verify-changed.mjs              # changed vs merge-base + working tree
//   node scripts/verify-changed.mjs --print      # show the plan, run nothing
//   node scripts/verify-changed.mjs --fail-fast  # stop at the first failing step
//   node scripts/verify-changed.mjs --files a.ts b.ts   # explicit list; never stamps
//
// Exit: 0 all steps passed (or nothing to verify), 1 a step failed.

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  binPath,
  changedFiles,
  contentSignature,
  isVerifiable,
  writeVerifyStamp,
} from '../.claude/hooks/_shared.mjs';

const ROOT = join(fileURLToPath(import.meta.url), '..', '..');

const isTest = (f) => /\.(test|spec)\.(ts|tsx|mts|cts|js|mjs)$/.test(f);
const isTyped = (f) => /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|json)$/.test(f);
// Paths the root vitest config collects (cli/ and extension/ have their own runners).
const VITEST_ROOTS = ['src/', 'shared/', 'electron/', 'worker/', 'echo/', 'echo-local/', 'tests/'];
const inVitest = (f) => VITEST_ROOTS.some((r) => f.startsWith(r));
const ARCH_ROOTS = ['src/', 'shared/', 'electron/', 'worker/', 'cli/', 'echo/', 'echo-local/'];
// Files that define a check. A change that edits them is reviewing itself.
const CHECK_DEFINITIONS = [
  'scripts/verify-changed.mjs',
  '.claude/hooks/',
  '.claude/settings.json',
  '.agents/skills/verify/',
  'REVIEW.md',
];

/**
 * Pure: the plan for a set of changed repo-relative paths.
 * @param {string[]} changed every changed path (deleted ones included)
 * @param {(f: string) => boolean} [exists]
 * @returns {{ steps: {name: string, command: string[]}[], manual: string[], selfModifying: string[] }}
 */
export function planSteps(changed, exists = (f) => existsSync(join(ROOT, f))) {
  const files = [...new Set(changed.map((f) => f.replace(/\\/g, '/')))].sort();
  const present = files.filter(exists);
  const steps = [];
  const manual = [];

  const lintable = present.filter(isVerifiable);
  if (lintable.length) {
    const biome = binPath('biome', ROOT);
    steps.push({
      name: 'lint (changed files)',
      command: [...(biome ? [biome] : ['npx', 'biome']), 'lint', ...lintable],
    });
  }

  if (files.some(isTyped)) {
    steps.push({
      name: 'type-check:related',
      command: ['node', 'scripts/type-check-related.mjs', '--files', ...files],
    });
  }

  const testFiles = present.filter((f) => inVitest(f) && isTest(f));
  if (testFiles.length) {
    steps.push({
      name: 'vitest (changed tests)',
      command: ['npx', 'vitest', 'run', '--passWithNoTests', ...testFiles],
    });
  }
  const sources = present.filter((f) => inVitest(f) && !isTest(f) && isVerifiable(f));
  if (sources.length) {
    steps.push({
      name: 'vitest related (tests importing changed sources)',
      command: ['npx', 'vitest', 'related', '--run', '--passWithNoTests', ...sources],
    });
  }

  if (files.some((f) => f.startsWith('cli/') && isVerifiable(f))) {
    steps.push({ name: 'cli tests', command: ['npm', 'run', '--workspace', 'cli', 'test'] });
  }
  if (files.some((f) => f.startsWith('scripts/') && isVerifiable(f))) {
    steps.push({ name: 'tooling tests', command: ['npm', 'run', 'test:tooling'] });
  }
  if (files.some((f) => f.startsWith('.claude/') || f.startsWith('.agents/skills/'))) {
    steps.push({
      name: 'agent harness tests',
      command: ['npx', 'vitest', 'run', 'tests/claude-'],
    });
  }

  if (files.some((f) => /\.(ts|tsx|mts|cts)$/.test(f) && ARCH_ROOTS.some((r) => f.startsWith(r)))) {
    steps.push({ name: 'architecture:check', command: ['npm', 'run', 'architecture:check'] });
  }
  if (
    files.some(
      (f) => f.startsWith('src/lib/shared/capabilities') || f === 'docs/CAPABILITY_MATRIX.md'
    )
  ) {
    steps.push({ name: 'capabilities:check', command: ['npm', 'run', 'capabilities:check'] });
  }

  if (files.some((f) => f.startsWith('electron/') && !f.endsWith('.md'))) {
    manual.push(
      'Desktop launch: `npm run electron:compile && npm run electron:smoke:unpacked` (type-check does not launch the app).'
    );
  }
  if (
    files.some(
      (f) =>
        f.startsWith('shared/protocol/') ||
        f.startsWith('cli/src/runner/executors/') ||
        f.startsWith('worker/') ||
        f.startsWith('electron/main/ipc/')
    )
  ) {
    manual.push(
      'Parity: the behaviour must land in web Worker, self-host Node, Electron IPC and the CLI, or fail explicitly there (use the `restura-parity-checker` agent).'
    );
  }
  if (files.some((f) => f.startsWith('src/') && /\.tsx$/.test(f))) {
    manual.push(
      'UI: run the app (`npm run dev`), exercise the changed control, and check the console has no new errors.'
    );
  }

  const selfModifying = files.filter((f) => CHECK_DEFINITIONS.some((d) => f.startsWith(d)));
  return { steps, manual, selfModifying };
}

function run(step) {
  const started = Date.now();
  const res = spawnSync(step.command[0], step.command.slice(1), {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, FORCE_COLOR: '0', CI: process.env.CI ?? '1' },
  });
  const output = `${res.stdout ?? ''}${res.stderr ?? ''}${res.error ? String(res.error) : ''}`;
  return { ok: res.status === 0, ms: Date.now() - started, output };
}

// What a failing step printed, error lines first: a plain tail of a long TAP or
// vitest run is all passing tests and hides the failure.
const FAILURE_LINE = /^\s*(not ok\b|FAIL\b|×|✗|error:)|Error:|AssertionError|error TS\d+/;
export function failureExcerpt(text, maxErrors = 40, tailLines = 15) {
  const lines = text.trimEnd().split('\n');
  const errors = lines.filter((l) => FAILURE_LINE.test(l)).slice(0, maxErrors);
  const tail = lines.slice(-tailLines);
  if (errors.length === 0) return lines.slice(-60).join('\n');
  return [...errors, '…', ...tail].join('\n');
}

function main(argv) {
  const print = argv.includes('--print');
  const failFast = argv.includes('--fail-fast');
  const filesIdx = argv.indexOf('--files');
  const explicit = filesIdx !== -1;

  const changed = explicit ? null : changedFiles(ROOT);
  const files = explicit ? argv.slice(filesIdx + 1) : [...changed.all];
  const plan = planSteps(files);

  if (plan.steps.length === 0 && plan.manual.length === 0) {
    console.log('verify: nothing to verify (no code changed on this branch).');
    return 0;
  }

  console.log(`verify: ${files.length} changed file(s), ${plan.steps.length} step(s)`);
  if (plan.selfModifying.length) {
    console.log(
      `\n⚠️  This change edits the checks themselves (${plan.selfModifying.join(', ')}). ` +
        'A passing run here does not prove the checks are right: flag it for human review.'
    );
  }
  if (print) {
    for (const s of plan.steps) console.log(`  - ${s.name}: ${s.command.join(' ')}`);
    for (const m of plan.manual) console.log(`  - MANUAL: ${m}`);
    return 0;
  }

  const signatureBefore = explicit ? null : verifiableSignature(changed);
  const results = [];
  for (const step of plan.steps) {
    process.stdout.write(`\n▶ ${step.name} … `);
    const r = run(step);
    results.push({ name: step.name, ok: r.ok, ms: r.ms });
    console.log(`${r.ok ? 'PASS' : 'FAIL'} (${(r.ms / 1000).toFixed(1)}s)`);
    if (!r.ok) {
      console.log(
        `  $ ${step.command.slice(0, 6).join(' ')}${step.command.length > 6 ? ' …' : ''}`
      );
      console.log(failureExcerpt(r.output).replace(/^/gm, '  │ '));
      if (failFast) break;
    }
  }

  const failed = results.filter((r) => !r.ok);
  console.log('\n── verify summary ──');
  for (const r of results) console.log(`  ${r.ok ? '✓' : '✗'} ${r.name}`);
  for (const m of plan.manual) console.log(`  ☐ MANUAL ${m}`);

  if (failed.length) {
    console.log(
      `\nverify: FAIL (${failed.length} step(s)). Fix the cause, then rerun. ` +
        'After three failed rounds on the same check, stop and ask a human.'
    );
    return 1;
  }

  if (!explicit) {
    // Only stamp the state that was actually checked.
    const signatureAfter = verifiableSignature(changedFiles(ROOT));
    if (signatureAfter && signatureAfter === signatureBefore) {
      writeVerifyStamp(
        {
          ok: true,
          signature: signatureAfter,
          at: new Date().toISOString(),
          steps: results.map((r) => r.name),
          manual: plan.manual.length,
        },
        ROOT
      );
    } else if (signatureAfter !== signatureBefore) {
      console.log('\nverify: files changed while checks ran; not stamped. Rerun.');
      return 1;
    }
  }
  console.log(
    `\nverify: PASS${plan.manual.length ? ` (${plan.manual.length} manual item(s) above still to do or rule out)` : ''}.`
  );
  return 0;
}

function verifiableSignature(changed) {
  const files = [...changed.all].filter(isVerifiable);
  return files.length ? contentSignature(files, ROOT) : null;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exit(main(process.argv.slice(2)));
}
