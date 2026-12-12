// Launch the compiled, unpackaged desktop app and require it to reach a loaded
// window. Same contract as scripts/smoke-packaged-electron.mjs (RESTURA_SMOKE=1
// prints `restura-smoke-ready` and exits 0) without electron-builder, so the
// desktop verify skill can run it locally.
//
// Prerequisite: `npm run electron:compile` and `npm run electron:build:web`.
// Usage: node scripts/smoke-unpacked-electron.mjs

import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { smokeElectron } from './smoke-electron.mjs';

const root = process.cwd();

function fail(message) {
  console.error(`::error::${message}`);
  process.exit(1);
}

const mainJs = path.join(root, 'dist', 'electron', 'electron', 'main', 'main.js');
const renderer = path.join(root, 'dist', 'web', 'index.html');
if (!existsSync(mainJs)) {
  fail('compiled main is missing. Run npm run electron:compile first.');
}
if (!existsSync(renderer)) {
  fail('Electron renderer is missing. Run npm run electron:build:web first.');
}

// A unit-test stub (ELECTRON_OVERRIDE_DIST_PATH) must not hide the real binary.
delete process.env.ELECTRON_OVERRIDE_DIST_PATH;
const electronBinary = createRequire(import.meta.url)('electron');
if (typeof electronBinary !== 'string' || !existsSync(electronBinary)) {
  fail(
    `electron binary is not installed (${String(electronBinary)}). The package downloads it on first launch; check network access.`
  );
}

const userData = mkdtempSync(path.join(tmpdir(), 'restura-unpacked-smoke-'));
try {
  await smokeElectron(electronBinary, 'unpackaged', [root], {
    NODE_ENV: 'production',
    RESTURA_USER_DATA_DIR: userData,
  });
} finally {
  rmSync(userData, { recursive: true, force: true, maxRetries: 3 });
}
