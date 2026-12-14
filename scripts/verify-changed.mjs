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
//   node scripts/verify-changed.mjs --start-judge      # pin the content the judge will see
//   node scripts/verify-changed.mjs --record-judge <code-review report.md>
//   node scripts/verify-changed.mjs --status           # JSON: verified, judged, reviewReusable
//
// Judge: on high-risk paths (REVIEW.md "Review depth", read from the base
// branch) a passing run is not enough. After the checks pass, the `verify`
// skill runs the `code-review` skill as an independent judge, saves its report,
// and records it with --record-judge. The verdict is derived from the report's
// own header (pass = 0 Important findings). --start-judge pins the content
// signature first; --record-judge only accepts a report written after that and
// only while the content is unchanged, and consumes the pin. That stops an old
// report being replayed against new content. It cannot prove a report came
// from code-review rather than being typed by hand: that rests on the skill's
// rules and on review of the branch.
//
// The judge reviews the whole branch, but its verdict is keyed to the high-risk
// files only. So the pin and the verdict also carry a signature of the whole
// branch, and `--status` reports `reviewReusable` so /ship-check can use the
// judge's report instead of running code-review on the same content again. That
// holds only when the report covers everything ship-check would review: the
// pin was taken on a clean working tree (code-review's diff never shows
// untracked files), it is a round-1 report (later rounds review only the
// delta), nothing changed since, and the report file is the one recorded.
//
// Exit: 0 all steps passed (or nothing to verify) / judge passed, 1 otherwise.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  appendMetric,
  binPath,
  changedFiles,
  contentSignature,
  isVerifiable,
  judgePaths,
  readVerifyStamp,
  verifyStatus,
  writeVerifyStamp,
} from '../.claude/hooks/_shared.mjs';
import { classifyChanges } from './change-impact.mjs';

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
  'scripts/change-impact.mjs',
  '.github/workflows/ci.yml',
  '.claude/hooks/',
  '.claude/settings.json',
  '.agents/skills/verify/',
  '.agents/skills/code-review/',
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
      // biome.json ignores some roots (.claude, fixtures): without the flag a
      // list made only of ignored files exits 1 with "No files were processed".
      command: [
        ...(biome ? [biome] : ['npx', 'biome']),
        'lint',
        '--no-errors-on-unmatched',
        ...lintable,
      ],
    });
  }

  if (lintable.length) {
    // Agents copy a suppression along with the code around it, and a suppressed
    // finding never shows as a warning (docs/audits/harness-audit-2026-12-14-sdlc.md).
    steps.push({
      name: 'suppression ratchet',
      command: ['node', 'scripts/biome-ratchet.mjs', '--suppressions-only'],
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
  // Agent guidance has a byte budget and parity rules (tests/agent-docs-parity.test.ts).
  if (
    files.some(
      (f) =>
        /(^|\/)(AGENTS|CLAUDE)\.md$/.test(f) ||
        f === 'CONTRIBUTING.md' ||
        f.startsWith('docs/agents/')
    )
  ) {
    steps.push({
      name: 'agent docs budget and parity',
      command: ['npx', 'vitest', 'run', 'tests/agent-docs-parity.test.ts'],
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
  if (classifyChanges(files).parity) {
    manual.push(
      'Parity: the behaviour must land in web Worker, self-host Node, Electron IPC and the CLI, or fail explicitly there (check the four call sites; use the `restura-parity-checker` agent when a protocol, auth method or networked feature was added or changed).'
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

// The `code-review` report header:
//   # Review — <total> findings (<i> Important, <n> Nit, <p> Pre-existing) · depth <tier> · round <r>
const REPORT_HEADER =
  /^# Review\s+[—-]\s+(\d+) findings? \((\d+) Important, (\d+) Nits?, (\d+) Pre-existing\)\s+·\s+depth (\w+)\s+·\s+round (\d+)/im;

/** Pure: the counts in a code-review report, or null when it is not one. */
export function parseReviewReport(text) {
  const m = typeof text === 'string' ? text.match(REPORT_HEADER) : null;
  if (!m) return null;
  return {
    total: Number(m[1]),
    important: Number(m[2]),
    nit: Number(m[3]),
    preExisting: Number(m[4]),
    depth: m[5].toLowerCase(),
    round: Number(m[6]),
  };
}

/**
 * Pure: the judge verdict for a parsed report. A Quick review of a high-risk
 * path is not accepted: code-review itself picks Deep for those paths, so a
 * Quick report means the depth was forced down.
 * @returns {{ verdict: 'pass' | 'fail' | 'invalid', reason: string }}
 */
export function judgeVerdict(report, { judgeRequired }) {
  if (!report)
    return { verdict: 'invalid', reason: 'not a code-review report (no "# Review —" header)' };
  if (judgeRequired && report.depth === 'quick') {
    return {
      verdict: 'invalid',
      reason: 'a Quick review cannot judge a high-risk path; rerun code-review without --depth',
    };
  }
  if (report.important > 0) {
    return {
      verdict: 'fail',
      reason:
        `${report.important} Important finding(s): fix them, rerun verify, then re-judge ` +
        `with --round ${report.round + 1} --prior <findings>.` +
        (report.round >= 3 ? ' Round cap reached: stop and ask a human.' : ''),
    };
  }
  return {
    verdict: 'pass',
    reason: `0 Important (${report.nit} Nit, ${report.preExisting} Pre-existing)`,
  };
}

// The pin --start-judge writes into the stamp: which content the judge sees.
function startJudge() {
  const status = verifyStatus(ROOT);
  if (!status.verified) {
    console.log('judge: the checks have not passed for the current content. Run verify first.');
    return 1;
  }
  if (status.judgeFiles.length === 0) {
    console.log('judge: no high-risk path changed; a judge is optional here.');
    return 0;
  }
  writeVerifyStamp(
    {
      ...readVerifyStamp(ROOT),
      judgePin: {
        signature: status.judgeSignature,
        // Only a clean tree is fully visible to code-review's diff.
        branchSignature: changedFiles(ROOT).working.size === 0 ? branchSignature() : null,
        startedAt: Date.now(),
      },
    },
    ROOT
  );
  console.log(
    `judge: pinned ${status.judgeFiles.length} file(s) (${status.judgeSignature.slice(0, 12)}). ` +
      'Run the `code-review` skill now, without editing these files, then ' +
      '`npm run verify:changed -- --record-judge <report>`.'
  );
  return 0;
}

function recordJudge(reportPath) {
  let text;
  let mtimeMs;
  try {
    text = readFileSync(reportPath, 'utf8');
    mtimeMs = statSync(reportPath).mtimeMs;
  } catch {
    console.log(`judge: cannot read ${reportPath}`);
    return 1;
  }
  const status = verifyStatus(ROOT);
  if (!status.verified) {
    console.log(
      'judge: the checks have not passed for the current content. Run verify first, then judge.'
    );
    return 1;
  }
  if (status.judgeFiles.length === 0) {
    console.log(
      'judge: no high-risk path changed; a judge is optional here and nothing was recorded.'
    );
    return 0;
  }
  const stamp =
    readVerifyStamp(ROOT) ?? /** @type {import('../.claude/hooks/_shared.mjs').VerifyStamp} */ ({});
  const pinError = pinProblem(stamp.judgePin, status.judgeSignature, mtimeMs);
  if (pinError) {
    console.log(`judge: rejected: ${pinError}`);
    return 1;
  }
  const report = parseReviewReport(text);
  const { verdict, reason } = judgeVerdict(report, { judgeRequired: true });
  appendMetric('judge.log', [verdict, report?.important, report?.depth, report?.round], ROOT);
  if (verdict === 'invalid') {
    console.log(`judge: rejected: ${reason}`);
    return 1;
  }
  const { judgePin: pin, ...rest } = stamp;
  // Reusable by /ship-check only if the pin saw a clean tree and no file at
  // all changed between pin and record.
  const branchNow = branchSignature();
  const reusableBranch =
    typeof pin?.branchSignature === 'string' && pin.branchSignature === branchNow
      ? branchNow
      : null;
  writeVerifyStamp(
    {
      ...rest,
      judge: {
        verdict,
        signature: status.judgeSignature,
        branchSignature: reusableBranch,
        reportPath: resolve(reportPath),
        reportSha256: sha256(text),
        important: report.important,
        depth: report.depth,
        round: report.round,
        rubric: judgePaths(ROOT).source,
        at: new Date().toISOString(),
      },
    },
    ROOT
  );
  console.log(`judge: ${verdict.toUpperCase()}: ${reason}`);
  return verdict === 'pass' ? 0 : 1;
}

/** Pure: why a report may not be recorded against this pin, or null. */
export function pinProblem(pin, judgeSignature, reportMtimeMs) {
  if (!pin) return 'no judge run is pinned: run `--start-judge` before the code-review skill';
  if (pin.signature !== judgeSignature) {
    return 'the judged files changed after the judge started: rerun verify, --start-judge and the judge';
  }
  if (!(reportMtimeMs > pin.startedAt)) {
    return 'the report predates this judge run: save the report this run produced';
  }
  return null;
}

/** Signature of every changed file's content, docs included. */
function branchSignature() {
  const files = [...changedFiles(ROOT).all];
  return files.length ? contentSignature(files, ROOT) : null;
}

const sha256 = (text) => createHash('sha256').update(text).digest('hex');

/**
 * Pure: may /ship-check use the recorded judge report instead of running
 * code-review again? Only a passing round-1 (whole-branch) verdict whose pin
 * saw a clean tree, recorded for this exact branch content, and only while the
 * report file is the one that was recorded.
 */
export function reviewReusable(stamp, currentBranchSignature, currentReportSha256) {
  const judge = stamp?.judge;
  return (
    judge?.verdict === 'pass' &&
    (judge.round === undefined || judge.round === null || judge.round === 1) &&
    typeof judge.branchSignature === 'string' &&
    judge.branchSignature === currentBranchSignature &&
    typeof judge.reportSha256 === 'string' &&
    judge.reportSha256 === currentReportSha256
  );
}

function printStatus() {
  const status = verifyStatus(ROOT);
  const stamp = readVerifyStamp(ROOT);
  let reportSha = null;
  try {
    if (stamp?.judge?.reportPath) reportSha = sha256(readFileSync(stamp.judge.reportPath, 'utf8'));
  } catch {
    // report moved or deleted: not reusable
  }
  const reusable = reviewReusable(stamp, branchSignature(), reportSha);
  console.log(
    JSON.stringify(
      {
        verified: status.verified,
        judgeRequired: status.judgeFiles.length > 0,
        judged: status.judged,
        reviewReusable: reusable,
        report: reusable ? stamp.judge.reportPath : null,
      },
      null,
      2
    )
  );
  return 0;
}

function main(argv) {
  if (argv.includes('--status')) return printStatus();
  const judgeIdx = argv.indexOf('--record-judge');
  if (judgeIdx !== -1) return recordJudge(argv[judgeIdx + 1] ?? '');
  if (argv.includes('--start-judge')) return startJudge();
  const print = argv.includes('--print');
  const failFast = argv.includes('--fail-fast');
  const filesIdx = argv.indexOf('--files');
  const explicit = filesIdx !== -1;

  const changed = explicit ? null : changedFiles(ROOT);
  const files = explicit ? argv.slice(filesIdx + 1) : [...changed.all];
  const plan = planSteps(files);
  const judge = explicit ? null : judgePaths(ROOT);
  // verifyStatus also applies content triggers (e.g. a package.json allowScripts change).
  const judgeFiles = explicit ? [] : verifyStatus(ROOT, changed).judgeFiles;
  const judgeLine =
    `JUDGE required (${judgeFiles.slice(0, 3).join(', ')}${judgeFiles.length > 3 ? ', …' : ''}; ` +
    `rubric ${judge?.source}): after the checks pass, run \`--start-judge\`, then the ` +
    '`code-review` skill, save its report, then `npm run verify:changed -- --record-judge <report>`.';

  if (plan.steps.length === 0 && plan.manual.length === 0 && judgeFiles.length === 0) {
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
    if (judgeFiles.length) console.log(`  - ${judgeLine}`);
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
  if (judgeFiles.length) console.log(`  ☐ ${judgeLine}`);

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
          // Keep a judge verdict: it is keyed by its own signature, so a stale
          // one simply stops matching.
          ...readVerifyStamp(ROOT),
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
  if (judgeFiles.length && !verifyStatus(ROOT).judged) {
    console.log(
      'Next: the judge (see JUDGE above). The commit gate needs its verdict on these paths.'
    );
  }
  return 0;
}

function verifiableSignature(changed) {
  const files = [...changed.all].filter(isVerifiable);
  return files.length ? contentSignature(files, ROOT) : null;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exit(main(process.argv.slice(2)));
}
