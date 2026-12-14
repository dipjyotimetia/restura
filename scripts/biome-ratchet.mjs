#!/usr/bin/env node
// Ratchet for Biome findings below error level. Warnings never fail `biome ci`,
// so without this the backlog in biome.json can only grow. Counts per rule may
// only go down: `--update` lowers the baseline and refuses to raise it.
//
// It also counts suppression comments (`biome-ignore`, `@ts-expect-error`,
// `eslint-disable`, ...) in every source file git tracks or would track (not
// ignored), tests included, under
// `suppression:<rule>` keys. A suppressed finding is not a warning, so the
// warning count alone cannot see it, and agents copy the suppression along with
// the code around it ("Reinvent the SDLC around superintelligence", xAI,
// docs/audits/harness-audit-2026-12-14-sdlc.md). Same rule: counts only go down.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASELINE_PATH = fileURLToPath(new URL('./biome-ratchet.json', import.meta.url));

export function countByRule(diagnostics) {
  const counts = {};
  for (const { category, severity } of diagnostics) {
    if (severity === 'error') continue;
    counts[category] = (counts[category] ?? 0) + 1;
  }
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));
}

const SOURCE_EXTENSIONS = /\.(?:[cm]?[jt]sx?)$/;
// The comment opener is part of each pattern, so a regex or a plain mention of
// a directive does not count. A string that holds a whole directive comment
// does: the generator scripts' banner templates are the known cases, and they
// are counted on purpose so a new blanket `biome-ignore-all` is still seen.
// Group 1 is the counted rule.
const SUPPRESSION_PATTERNS = [
  // `biome-ignore lint/x/y`, `biome-ignore-all lint`, `biome-ignore-start ...`;
  // `-end` closes a `-start` and is not counted again.
  /(?:\/\/|\/\*)\s*biome-ignore(?:-all|-start)?\s+((?:lint|assist|format|syntax)(?:\/[\w-]+)*)/g,
  /(?:\/\/|\/\*)\s*(@ts-(?:expect-error|ignore|nocheck))\b/g,
  // Biome is the only linter: an eslint directive suppresses nothing and only
  // teaches the next reader that suppressing is the local habit.
  /(?:\/\/|\/\*)\s*(eslint-disable)(?:-next-line|-line)?\b/g,
];

// Generated output carries its generator's blanket directive; a regeneration
// must not trip the ratchet, and nobody copies code out of it by hand. Only the
// file's leading comment block decides, and only a generator banner counts, so
// prose such as "ignoring auto-generated ids" further down cannot exempt a file.
const LEADING_COMMENTS = /^(?:\s*(?:\/\/[^\n]*|\/\*[\s\S]*?\*\/))+/;
const GENERATED_BANNER = /@generated\b|\bAUTO-GENERATED\b[\s\S]*\bDO NOT EDIT\b/;

/** Pure: whether `text` opens with a generator banner. */
export function isGenerated(text) {
  const head = text.replace(/^#![^\n]*\n/, '').match(LEADING_COMMENTS);
  return head !== null && GENERATED_BANNER.test(head[0]);
}

/** Pure: `suppression:<rule>` counts across `files` ({ path, text }), keys sorted. Skips generated files. */
export function countSuppressions(files) {
  const counts = {};
  for (const { path, text } of files) {
    if (!SOURCE_EXTENSIONS.test(path) || isGenerated(text)) continue;
    for (const re of SUPPRESSION_PATTERNS) {
      for (const m of text.matchAll(re)) {
        const key = `suppression:${m[1]}`;
        counts[key] = (counts[key] ?? 0) + 1;
      }
    }
  }
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));
}

function trackedSources() {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const out = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (out.status !== 0) throw new Error(`git ls-files failed:\n${out.stderr}`);
  return out.stdout
    .split('\0')
    .filter((p) => SOURCE_EXTENSIONS.test(p) && existsSync(join(root, p)))
    .map((p) => ({ path: p, text: readFileSync(join(root, p), 'utf8') }));
}

export function compareToBaseline(counts, baseline) {
  const regressions = [];
  const improvements = [];
  for (const rule of new Set([...Object.keys(counts), ...Object.keys(baseline)])) {
    const current = counts[rule] ?? 0;
    const allowed = baseline[rule] ?? 0;
    if (current > allowed) regressions.push({ rule, current, allowed });
    else if (current < allowed) improvements.push({ rule, current, allowed });
  }
  return { regressions, improvements };
}

function lintDiagnostics() {
  const require = createRequire(import.meta.url);
  const pkg = require.resolve('@biomejs/biome/package.json');
  const bin = join(dirname(pkg), 'bin', 'biome');
  const result = spawnSync(
    process.execPath,
    [bin, 'lint', '.', '--reporter=json', '--max-diagnostics=none', '--colors=off'],
    { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }
  );
  const start = result.stdout.indexOf('{');
  if (start === -1) throw new Error(`biome produced no JSON report:\n${result.stderr}`);
  return JSON.parse(result.stdout.slice(start)).diagnostics;
}

function main() {
  if (process.argv.includes('--suppressions-only')) return suppressionsOnly();
  const counts = Object.fromEntries(
    Object.entries({
      ...countByRule(lintDiagnostics()),
      ...countSuppressions(trackedSources()),
    }).sort(([a], [b]) => a.localeCompare(b))
  );
  const baseline = JSON.parse(readFileSync(BASELINE_PATH, 'utf8'));
  const { regressions, improvements } = compareToBaseline(counts, baseline);

  failOnRegressions(
    regressions,
    'Biome ratchet: warnings or suppression comments increased. Fix the finding instead of suppressing it; `npx biome lint .` shows warnings, `git grep -n <directive>` shows suppressions.'
  );

  if (process.argv.includes('--update')) {
    writeFileSync(BASELINE_PATH, `${JSON.stringify(counts, null, 2)}\n`);
    console.log(`Biome ratchet: baseline lowered for ${improvements.length} rule(s).`);
    return;
  }

  if (improvements.length > 0) {
    console.error(
      'Biome ratchet: warnings or suppressions decreased. Lock it in with `npm run lint:ratchet -- --update`.'
    );
    for (const { rule, current, allowed } of improvements) {
      console.error(`  ${rule}: ${current} (baseline ${allowed})`);
    }
    process.exit(1);
  }
  console.log('Biome ratchet: within baseline.');
}

function failOnRegressions(regressions, message) {
  if (regressions.length === 0) return;
  console.error(message);
  for (const { rule, current, allowed } of regressions) {
    console.error(`  ${rule}: ${current} (allowed ${allowed})`);
  }
  process.exit(1);
}

// The verify loop's fast path: no Biome run. It fails on a lower count too,
// like the full run in CI, because the verify runner shows output only for a
// failing step and the fix is one `--update` away.
function suppressionsOnly() {
  const baseline = Object.fromEntries(
    Object.entries(JSON.parse(readFileSync(BASELINE_PATH, 'utf8'))).filter(([rule]) =>
      rule.startsWith('suppression:')
    )
  );
  const { regressions, improvements } = compareToBaseline(
    countSuppressions(trackedSources()),
    baseline
  );
  failOnRegressions(
    regressions,
    'Suppression ratchet: a new suppression comment. Fix the finding instead; if it truly cannot be fixed, say why in the PR and let a human raise the baseline.'
  );
  if (improvements.length > 0) {
    console.error(
      'Suppression ratchet: suppressions decreased. Lock it in with `npm run lint:ratchet -- --update`.'
    );
    for (const { rule, current, allowed } of improvements) {
      console.error(`  ${rule}: ${current} (baseline ${allowed})`);
    }
    process.exit(1);
  }
  console.log('Suppression ratchet: within baseline.');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
