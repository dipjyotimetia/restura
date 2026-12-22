#!/usr/bin/env node
// Release version helpers for the release workflows. Node built-ins only: the
// job that runs this can merge to main, so it installs no dependencies.
//
//   node scripts/release-version.mjs current
//     Prints the version in package.json; fails if cli/package.json differs.
//   node scripts/release-version.mjs next <patch|minor|major> [prerelease-id]
//     Prints the next version computed from the root package.json.
//   node scripts/release-version.mjs set <version>
//     Writes <version> to the root, cli and VS Code extension manifests and to
//     package-lock.json. The Chrome extension is versioned on its own
//     (docs/EXTENSION_RELEASE.md).

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const STABLE = /^(\d+)\.(\d+)\.(\d+)$/;
const VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$/;
const IDENTIFIER = /^[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*$/;

/** Workspaces released with the app, as keyed in package-lock.json. */
const WORKSPACES = ['cli', 'extension/vscode'];

export function nextVersion(current, bump, prereleaseIdentifier = '') {
  const match = STABLE.exec(current);
  if (!match) throw new Error(`Current version must be stable X.Y.Z; got '${current}'.`);
  let [major, minor, patch] = match.slice(1).map(Number);
  if (bump === 'major') [major, minor, patch] = [major + 1, 0, 0];
  else if (bump === 'minor') [minor, patch] = [minor + 1, 0];
  else if (bump === 'patch') patch += 1;
  else throw new Error(`Release bump must be patch, minor, or major; got '${bump}'.`);
  const next = `${major}.${minor}.${patch}`;
  if (!prereleaseIdentifier) return next;
  if (!IDENTIFIER.test(prereleaseIdentifier)) {
    throw new Error(`Invalid prerelease identifier '${prereleaseIdentifier}'.`);
  }
  return `${next}-${prereleaseIdentifier}`;
}

// `io` is injected so the CLI paths are unit-testable without touching disk.
export function runCli(argv, io) {
  const [command, ...args] = argv;
  const readJson = (file) => JSON.parse(io.read(file));
  if (command === 'current') {
    const { version } = readJson('package.json');
    const cli = readJson('cli/package.json').version;
    if (!STABLE.test(version)) throw new Error(`Version must be stable X.Y.Z; got '${version}'.`);
    if (version !== cli) throw new Error(`Root version ${version} does not match CLI ${cli}.`);
    io.log(version);
  } else if (command === 'next') {
    io.log(nextVersion(readJson('package.json').version, args[0], args[1]));
  } else if (command === 'set') {
    const version = args[0] ?? '';
    if (!VERSION.test(version)) throw new Error(`Not a semver version: '${version}'.`);
    const writeJson = (file, json) => io.write(file, `${JSON.stringify(json, null, 2)}\n`);
    for (const file of ['package.json', ...WORKSPACES.map((dir) => `${dir}/package.json`)]) {
      writeJson(file, { ...readJson(file), version });
    }
    const lock = readJson('package-lock.json');
    lock.version = version;
    for (const key of ['', ...WORKSPACES]) lock.packages[key].version = version;
    writeJson('package-lock.json', lock);
  } else {
    throw new Error('Usage: release-version.mjs current | next <bump> [id] | set <version>');
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  runCli(process.argv.slice(2), {
    read: (file) => readFileSync(file, 'utf8'),
    write: (file, text) => writeFileSync(file, text),
    log: (line) => console.log(line),
  });
}
