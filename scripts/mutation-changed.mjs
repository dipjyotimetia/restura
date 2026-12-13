#!/usr/bin/env node
// Mutation testing for the shared core this branch changed: does the test
// suite notice when the changed code is subtly broken?
//
// Why (docs/audits/harness-audit-2026-12-13-guardrails.md, gap 2): tests an
// agent writes share the agent's blind spots, so "the tests pass" says little
// about whether they would catch a bug. A mutant is a small deliberate edit
// (`<` to `<=`, a dropped condition, an emptied block); a surviving mutant is
// a concrete, checkable hole in the tests. The list of survivors is a repair
// list: kill each one with a test, or say why it is equivalent.
//
// Scope: changed, non-test `.ts` files under `shared/` (protocol logic lives
// there once: the AGENTS.md invariant), capped by --max-files. Only the tests
// that import a mutated file run (any tracked test in the repo, each in its
// own Vitest project's environment), via a generated Vitest config, so a run
// takes seconds to minutes rather than the whole suite per mutant.
//
// Only survivors on lines this branch changed block (exit 1); survivors on
// untouched lines are listed as context. Files over --max-files also fail the
// run, so a partial run never reads as a pass.
//
//   node scripts/mutation-changed.mjs                  # changed shared/ files vs merge-base
//   node scripts/mutation-changed.mjs --files shared/protocol/binary.ts
//   node scripts/mutation-changed.mjs --print          # show files and tests, run nothing
//   node scripts/mutation-changed.mjs --max-files 3
//
// Output: a summary, and the survivors (file:line, mutator, replacement) in
// `<git dir>/restura-mutants.md` for the fix round, changed lines first.
// Exit: 0 no survivor on a changed line (or no shared/ change) / 1 survivors on
// changed lines, files left unmutated, or no runnable test imports the files /
// 2 the run failed or could not scope.

import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, posix, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { changedFiles, mergeBase } from '../.claude/hooks/_shared.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const GENERATED_VITEST_CONFIG = 'vitest.mutation.config.mts';
export const REPORT_PATH = '.stryker-tmp/mutation-report.json';
export const DEFAULT_MAX_FILES = 6;

/** A changed path worth mutating: product `.ts` under `shared/`, not a test, type or generated file. */
export function isMutable(p) {
  return (
    p.startsWith('shared/') &&
    /\.tsx?$/.test(p) &&
    !/\.(test|spec|property\.test)\.tsx?$/.test(p) &&
    !/\.d\.ts$/.test(p) &&
    !/(^|\/)(__tests__|__fixtures__|types)\//.test(p) &&
    !/\.generated\.ts$/.test(p)
  );
}

/** Module specifier stem for a source path: `shared/protocol/binary.ts` -> `binary`. */
export function moduleStem(p) {
  return basename(p).replace(/\.tsx?$/, '');
}

const escapeRe = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Test roots the root `vitest.config.ts` projects run. Tests elsewhere (`cli/`
 * has its own config, `extension/`, `docs-site/`, `e2e*`) cannot run under the
 * generated config, so they are listed as not run instead of silently dropped.
 * Keep in step with the `include` globs in vitest.config.ts.
 */
export const ROOT_TEST_ROOTS = ['src/', 'tests/', 'shared/', 'electron/main/', 'worker/', 'echo/'];
export const runsInRootConfig = (p) => ROOT_TEST_ROOTS.some((r) => p.startsWith(r));

/** Pure: path without a `.ts`/`.tsx`/`.js`/`.mjs` extension. */
const stripExt = (p) => p.replace(/\.(tsx?|m?js)$/, '');

/**
 * Pure: the test files that exercise `sources`. A test counts when:
 * - it sits next to the source (or in a sibling `__tests__/`) and its name
 *   starts with the source's stem (not for barrels);
 * - one of its relative specifiers (`./x`, `../index.js`, `..`) resolves to
 *   the source, or for a barrel (`index.ts`) to its folder; or
 * - one of its bare/alias specifiers (`@shared/protocol/binary`) ends in
 *   `/<stem>`, or for a barrel in `/<folder>` or `/<folder>/index`.
 * @param {string[]} sources
 * @param {{ path: string; text: string }[]} tests
 */
export function findTests(sources, tests) {
  const out = new Set();
  for (const src of sources) {
    const stem = moduleStem(src);
    const dir = dirname(src);
    const barrel = stem === 'index';
    const targets = new Set(barrel ? [dir, `${dir}/index`] : [stripExt(src)]);
    const tail = barrel ? escapeRe(basename(dir)) : escapeRe(stem);
    const aliasRe = new RegExp(
      `['"](?!\\.)[^'"\\s]*/${tail}${barrel ? '(/index)?' : ''}(\\.(js|ts))?['"]`
    );
    for (const t of tests) {
      const tDir = dirname(t.path);
      const sameDir = tDir === dir || tDir === `${dir}/__tests__`;
      if (!barrel && sameDir && basename(t.path).startsWith(`${stem}.`)) {
        out.add(t.path);
        continue;
      }
      if (aliasRe.test(t.text)) {
        out.add(t.path);
        continue;
      }
      for (const m of t.text.matchAll(/['"](\.\.?(?:\/[^'"\s]*)?)['"]/g)) {
        if (targets.has(stripExt(posix.normalize(posix.join(tDir, m[1]))).replace(/\/$/, ''))) {
          out.add(t.path);
          break;
        }
      }
    }
  }
  return [...out].sort();
}

/** Pure: added or changed line numbers (new side) from `git diff -U0` output. */
export function changedLines(diffText) {
  const lines = new Set();
  for (const m of diffText.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    const start = Number(m[1]);
    const count = m[2] === undefined ? 1 : Number(m[2]);
    for (let i = 0; i < count; i++) lines.add(start + i);
  }
  return lines;
}

/** Pure: mark each survivor `onChange` when its line is in `changed[file]` (`'all'` = new file). */
export function markChanged(list, changed) {
  return list.map((s) => {
    const c = changed[s.file];
    return { ...s, onChange: c === 'all' || (c instanceof Set && c.has(s.line)) };
  });
}

/**
 * Pure: survivors from a Stryker JSON report (mutation-testing-report-schema).
 * `NoCoverage` counts: no test reaches the line at all.
 */
export function survivors(report, root = ROOT) {
  const list = [];
  for (const [file, entry] of Object.entries(report?.files ?? {})) {
    const rel = file.startsWith('/') ? relative(root, file) : file;
    for (const m of entry.mutants ?? []) {
      if (m.status !== 'Survived' && m.status !== 'NoCoverage') continue;
      list.push({
        file: rel,
        line: m.location?.start?.line ?? 0,
        column: m.location?.start?.column ?? 0,
        mutator: m.mutatorName,
        replacement: m.replacement ?? '',
        status: m.status,
      });
    }
  }
  return list.sort(
    (a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.column - b.column
  );
}

/** Pure: mutation score as Stryker defines it (killed + timeout over valid mutants). */
export function score(report) {
  let detected = 0;
  let valid = 0;
  for (const entry of Object.values(report?.files ?? {})) {
    for (const m of entry.mutants ?? []) {
      if (m.status === 'CompileError' || m.status === 'RuntimeError' || m.status === 'Ignored')
        continue;
      valid++;
      if (m.status === 'Killed' || m.status === 'Timeout') detected++;
    }
  }
  return valid === 0 ? null : Math.round((detected / valid) * 1000) / 10;
}

/** Pure: the repair list written to the git dir. */
export function formatSurvivors(list, pct, skipped = []) {
  const line = (s) => {
    const repl = s.replacement.replace(/\s+/g, ' ').slice(0, 80);
    const why = s.status === 'NoCoverage' ? ' (no test reaches this line)' : '';
    return `- \`${s.file}:${s.line}:${s.column}\` ${s.mutator}${why}: \`${repl}\``;
  };
  const blocking = list.filter((s) => s.onChange);
  const context = list.filter((s) => !s.onChange);
  const out = [
    `# Surviving mutants (mutation score ${pct ?? 'n/a'}%)`,
    '',
    'Each line is a change to the code that no test noticed. Kill each one on a changed line with a',
    'test that fails on the mutant, or say in the PR why it is equivalent (behaves the same). At most',
    'two fix rounds; then report what is left.',
    '',
    `## On lines this branch changed (${blocking.length}, blocking)`,
    ...blocking.map(line),
    '',
    `## On unchanged lines (${context.length}, context only)`,
    ...context.map(line),
  ];
  if (skipped.length > 0) {
    out.push('', `## Not mutated (over --max-files): run again with --files ${skipped.join(' ')}`);
  }
  return `${out.join('\n')}\n`;
}

/**
 * Pure: the generated Vitest config. The root config's projects are kept, each
 * narrowed to the selected tests its own include/exclude globs match, so every
 * test runs once, in the environment it normally gets.
 */
export function vitestConfigSource(tests) {
  return `// Generated by scripts/mutation-changed.mjs; do not edit or commit.
import { matchesGlob } from 'node:path';
import { defineConfig } from 'vitest/config';
import base from './vitest.config';

const selected = ${JSON.stringify(tests)};
const { coverage: _coverage, projects = [], ...test } = base.test ?? {};
const hit = (file, globs = []) => globs.some((g) => matchesGlob(file, g));
const narrowed = projects
  .map((p) => ({
    ...p,
    test: {
      ...p.test,
      include: selected.filter((f) => hit(f, p.test?.include) && !hit(f, p.test?.exclude)),
    },
  }))
  .filter((p) => p.test.include.length > 0);
export default defineConfig({ ...base, test: { ...test, projects: narrowed } });
`;
}

function git(args) {
  return execFileSync('git', args, {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
}

/** Per file: the changed line numbers vs `base`, or 'all' for a file not in the base. */
function changedLineMap(files, base) {
  const map = {};
  for (const f of files) {
    try {
      if (!base) throw new Error('no base');
      execFileSync('git', ['cat-file', '-e', `${base}:${f}`], { cwd: ROOT, stdio: 'ignore' });
      map[f] = changedLines(git(['diff', '-U0', base, '--', f]));
    } catch {
      map[f] = 'all'; // new on this branch (or no base to compare with): every line is new
    }
  }
  return map;
}

/** Tracked and untracked (not ignored) test files: a test written to kill a survivor counts before it is committed. */
function candidateTests() {
  const globs = ['*.test.ts', '*.test.tsx', '*.spec.ts', '*.spec.tsx'];
  const tracked = git(['ls-files', ...globs]).split('\n');
  const untracked = git(['ls-files', '--others', '--exclude-standard', ...globs]).split('\n');
  return [...new Set([...tracked, ...untracked])]
    .filter((p) => p && existsSync(join(ROOT, p)))
    .map((p) => ({ path: p, text: readFileSync(join(ROOT, p), 'utf8') }));
}

function parseArgs(argv) {
  const o = { files: null, print: false, maxFiles: DEFAULT_MAX_FILES };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--print') o.print = true;
    else if (a === '--max-files') o.maxFiles = Number(argv[++i]);
    else if (a === '--files') {
      o.files = [];
      while (argv[i + 1] && !argv[i + 1].startsWith('--')) o.files.push(argv[++i]);
      if (o.files.length === 0) throw new Error('--files needs at least one path');
    } else throw new Error(`unknown argument: ${a}`);
  }
  if (!Number.isInteger(o.maxFiles) || o.maxFiles < 1)
    throw new Error('--max-files must be a positive integer');
  return o;
}

function main(argv) {
  const o = parseArgs(argv);
  const base = mergeBase(ROOT) || null;
  if (!o.files && !base) {
    console.error(
      'mutation: no merge-base with origin/main or main (shallow clone?). Fetch main, or pass --files.'
    );
    return 2;
  }
  const given = o.files ?? [...changedFiles(ROOT).all].filter((f) => existsSync(join(ROOT, f)));
  const all = given.filter(isMutable).sort();
  if (all.length === 0) {
    if (o.files) {
      console.error(`mutation: none of --files is a shared/ source file: ${o.files.join(', ')}`);
      return 2;
    }
    console.log('mutation: no changed shared/ source files; nothing to mutate.');
    return 0;
  }
  const files = all.slice(0, o.maxFiles);
  const skipped = all.slice(files.length);
  if (skipped.length > 0) {
    console.log(
      `mutation: ${all.length} files in scope, mutating ${files.length} (--max-files). The run fails until the rest are done: ${skipped.join(', ')}`
    );
  }
  const found = findTests(files, candidateTests());
  const tests = found.filter(runsInRootConfig);
  const notRun = found.filter((t) => !runsInRootConfig(t));
  console.log(`mutation: files: ${files.join(', ')}`);
  console.log(`mutation: tests: ${tests.length ? tests.join(', ') : 'none'}`);
  if (notRun.length > 0) {
    console.log(
      `mutation: not run (outside the root Vitest config, e.g. cli/ has its own): ${notRun.join(', ')}. Mutants only these kill show as survivors; say so when justifying them.`
    );
  }
  if (o.print) return 0;
  if (tests.length === 0) {
    console.log(
      'mutation: no test in the root Vitest config imports these files, so every mutant would survive. Add tests first.'
    );
    return 1;
  }

  if (existsSync(join(ROOT, '.stryker-no-tsconfig.json'))) {
    console.error('mutation: .stryker-no-tsconfig.json must not exist (see stryker.config.mjs).');
    return 2;
  }
  writeFileSync(join(ROOT, GENERATED_VITEST_CONFIG), vitestConfigSource(tests));
  rmSync(join(ROOT, REPORT_PATH), { force: true });
  let res;
  try {
    res = spawnSync(
      join(ROOT, 'node_modules', '.bin', 'stryker'),
      ['run', '--mutate', files.join(',')],
      {
        cwd: ROOT,
        stdio: 'inherit',
        env: { ...process.env, RESTURA_MUTATION_VITEST_CONFIG: GENERATED_VITEST_CONFIG },
      }
    );
  } finally {
    rmSync(join(ROOT, GENERATED_VITEST_CONFIG), { force: true });
  }
  if (!existsSync(join(ROOT, REPORT_PATH))) {
    console.error(
      `mutation: Stryker did not write a report (exit ${res?.status}). Fix the run before reading anything into it.`
    );
    return 2;
  }
  const report = JSON.parse(readFileSync(join(ROOT, REPORT_PATH), 'utf8'));
  const list = markChanged(survivors(report), changedLineMap(files, base));
  const pct = score(report);
  const blocking = list.filter((s) => s.onChange).length;
  const out = join(git(['rev-parse', '--absolute-git-dir']), 'restura-mutants.md');
  writeFileSync(out, formatSurvivors(list, pct, skipped));
  console.log(
    `mutation: score ${pct ?? 'n/a'}%, ${blocking} surviving mutant(s) on changed lines, ${list.length - blocking} on unchanged lines. Repair list: ${out}`
  );
  return blocking > 0 || skipped.length > 0 ? 1 : 0;
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/'))) {
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (err) {
    console.error(`mutation: ${err.message}`);
    process.exit(2);
  }
}
