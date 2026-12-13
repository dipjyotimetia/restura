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
// there once, ADR "Protocol logic lives once"), capped by --max-files because
// each file costs minutes. Only the tests that import a mutated file run, via
// a generated Vitest config, so a run takes minutes rather than the whole
// suite per mutant.
//
//   node scripts/mutation-changed.mjs                  # changed shared/ files vs merge-base
//   node scripts/mutation-changed.mjs --files shared/protocol/binary.ts
//   node scripts/mutation-changed.mjs --print          # show files and tests, run nothing
//   node scripts/mutation-changed.mjs --max-files 3
//
// Output: a summary, and the survivors (file:line, mutator, replacement) in
// `<git dir>/restura-mutants.md` for the fix round.
// Exit: 0 no survivors (or nothing in scope) / 1 survivors / 2 the run failed.

import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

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

/**
 * Pure: the test files that exercise `sources`. A test counts when its path
 * starts with the source's stem next to it (or in a sibling `__tests__/`), or
 * when its text imports a specifier ending in `/<stem>` (with or without `.js`/`.ts`).
 * @param {string[]} sources
 * @param {{ path: string; text: string }[]} tests
 */
export function findTests(sources, tests) {
  const out = new Set();
  for (const src of sources) {
    const stem = moduleStem(src);
    const dir = dirname(src);
    const esc = stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const importRe = new RegExp(`['"][^'"]*/${esc}(\\.(js|ts))?['"]`);
    for (const t of tests) {
      const tDir = dirname(t.path);
      const sameDir = tDir === dir || tDir === `${dir}/__tests__`;
      if ((sameDir && basename(t.path).startsWith(`${stem}.`)) || importRe.test(t.text)) {
        out.add(t.path);
      }
    }
  }
  return [...out].sort();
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
export function formatSurvivors(list, pct) {
  const lines = [
    `# Surviving mutants (mutation score ${pct ?? 'n/a'}%)`,
    '',
    'Each line is a change to the code that no test noticed. Kill it with a test that fails on the',
    'mutant, or say in the PR why it is equivalent (behaves the same). At most two fix rounds; then',
    'report what is left.',
    '',
  ];
  for (const s of list) {
    const repl = s.replacement.replace(/\s+/g, ' ').slice(0, 80);
    lines.push(
      `- \`${s.file}:${s.line}:${s.column}\` ${s.mutator}${s.status === 'NoCoverage' ? ' (no test reaches this line)' : ''}: \`${repl}\``
    );
  }
  return `${lines.join('\n')}\n`;
}

/** Pure: the generated Vitest config, the root config narrowed to `tests` in Node. */
export function vitestConfigSource(tests) {
  return `// Generated by scripts/mutation-changed.mjs; do not edit or commit.
import { defineConfig } from 'vitest/config';
import base from './vitest.config';

const { projects: _projects, coverage: _coverage, ...test } = base.test ?? {};
export default defineConfig({
  ...base,
  test: { ...test, environment: 'node', include: ${JSON.stringify(tests)} },
});
`;
}

function git(args) {
  return execFileSync('git', args, {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
}

function changedPaths() {
  let base = '';
  for (const ref of ['origin/main', 'main']) {
    try {
      base = git(['merge-base', 'HEAD', ref]);
      if (base) break;
    } catch {
      // try next ref
    }
  }
  const set = new Set();
  const add = (out) => {
    for (const f of out.split('\n')) if (f) set.add(f);
  };
  if (base) add(git(['diff', '--name-only', '--diff-filter=ACMR', base]));
  add(git(['ls-files', '--others', '--exclude-standard']));
  return [...set].filter((f) => existsSync(join(ROOT, f)));
}

function candidateTests() {
  return git(['ls-files', 'shared', 'tests'])
    .split('\n')
    .filter((p) => /\.(test|spec)\.tsx?$/.test(p))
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
    } else throw new Error(`unknown argument: ${a}`);
  }
  if (!Number.isInteger(o.maxFiles) || o.maxFiles < 1)
    throw new Error('--max-files must be a positive integer');
  return o;
}

function main(argv) {
  const o = parseArgs(argv);
  const all = (o.files ?? changedPaths()).filter(isMutable).sort();
  if (all.length === 0) {
    console.log('mutation: no changed shared/ source files; nothing to mutate.');
    return 0;
  }
  const files = all.slice(0, o.maxFiles);
  if (all.length > files.length) {
    console.log(
      `mutation: ${all.length} files in scope, mutating the first ${files.length} (--max-files). Skipped: ${all.slice(files.length).join(', ')}`
    );
  }
  const tests = findTests(files, candidateTests());
  console.log(`mutation: files: ${files.join(', ')}`);
  console.log(`mutation: tests: ${tests.length ? tests.join(', ') : 'none'}`);
  if (o.print) return 0;
  if (tests.length === 0) {
    console.log(
      'mutation: no test imports these files, so every mutant would survive. Add tests first.'
    );
    return 1;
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
  const list = survivors(report);
  const pct = score(report);
  const out = join(git(['rev-parse', '--absolute-git-dir']), 'restura-mutants.md');
  writeFileSync(out, formatSurvivors(list, pct));
  console.log(
    `mutation: score ${pct ?? 'n/a'}%, ${list.length} surviving mutant(s). Repair list: ${out}`
  );
  return list.length > 0 ? 1 : 0;
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/'))) {
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (err) {
    console.error(`mutation: ${err.message}`);
    process.exit(2);
  }
}
