#!/usr/bin/env node
/**
 * Inject Sentry debug IDs into the built bundles and upload their source maps.
 * Chained inside `electron:publish` — after `electron:build:all`, before
 * `electron-builder` packages — so the exact JS that ships carries the same
 * debug IDs as the uploaded maps (the only way crash stacks reliably
 * symbolicate). The release must match the SDK's `restura@<version>`
 * (electron/main/lifecycle/sentry.ts), so we derive it from package.json.
 *
 * No-ops when SENTRY_AUTH_TOKEN is unset (local builds, or before a Sentry
 * project is provisioned). Each release runs this on every desktop OS leg;
 * debug IDs are content-derived, so re-uploading the identical renderer/main
 * maps is idempotent (Sentry dedups by debug ID + release).
 *
 * @sentry/cli 4 ships a pure-JS `sentry` bin (no native binary, no install
 * script) whose `sourcemaps inject|upload` take ONE directory each, so we
 * run the package's bin with this Node once per directory. Org/project still
 * come from SENTRY_ORG / SENTRY_PROJECT.
 *
 * `--no-wait`: in CI, `sourcemaps upload` otherwise waits up to five minutes
 * for Sentry's server-side processing and exits non-zero if it fails, which
 * would stop the `electron:publish` chain before the installer is published.
 * Uploads stay best-effort: a Sentry-side failure must not block a release.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

if (!process.env['SENTRY_AUTH_TOKEN']) {
  console.log('SENTRY_AUTH_TOKEN not set — skipping Sentry source map injection/upload.');
  process.exit(0);
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { version } = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
const release = `restura@${version}`;
const paths = ['dist/web', 'dist/electron'];

// Read the bin from the package manifest (its `exports` hides package.json
// from require.resolve) so a renamed or moved bin is picked up, not guessed.
const cliDir = path.join(repoRoot, 'node_modules', '@sentry', 'cli');
const cliPkg = JSON.parse(readFileSync(path.join(cliDir, 'package.json'), 'utf8'));
const cliBin = typeof cliPkg.bin === 'string' ? cliPkg.bin : Object.values(cliPkg.bin ?? {})[0];
if (!cliBin) {
  console.error(`@sentry/cli@${cliPkg.version} declares no bin.`);
  process.exit(1);
}

function sentryCli(...args) {
  const result = spawnSync(process.execPath, [path.join(cliDir, cliBin), ...args], {
    stdio: 'inherit',
    cwd: repoRoot,
  });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

for (const dir of paths) sentryCli('sourcemaps', 'inject', dir);
for (const dir of paths) sentryCli('sourcemaps', 'upload', '--no-wait', '--release', release, dir);
