// Dependency-free so the CI selector can run before npm ci.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const APP_ROOTS = [
  'src/',
  'public/',
  'shared/',
  'worker/',
  'electron/',
  'echo/',
  'echo-local/',
  'e2e/',
  'e2e-electron/',
];
export const APP_INPUTS = new Set([
  '.github/workflows/ci.yml',
  'index.html',
  'playwright.config.ts',
  'scripts/change-impact.mjs',
  'scripts/e2e-shard.mjs',
  'vite.config.mts',
  'wrangler.jsonc',
]);
export const PACK_INPUTS = new Set([
  'package.json',
  'package-lock.json',
  'electron-builder.json',
  'scripts/smoke-electron.mjs',
  'scripts/smoke-packaged-electron.mjs',
  'scripts/smoke-unpacked-electron.mjs',
  'scripts/verify-packaged-main-requires.mjs',
  'scripts/verify-asar-renderer.mjs',
  'scripts/verify-electron-runtime-imports.mjs',
  'scripts/clean-electron-dist.mjs',
]);
const PARITY_ROOTS = [
  'shared/protocol/',
  'shared/sync/',
  'src/features/sync/',
  'src/lib/shared/persistence/',
  'src/store/useCollectionStore.ts',
  'cli/src/runner/executors/',
  'worker/',
  'electron/main/ipc/',
  'electron/main/sync/',
];

/** @param {string[]} paths Repository-relative paths, including deleted/moved paths. */
export function classifyChanges(paths) {
  const files = paths.map((file) => file.replaceAll('\\', '/'));
  const app = files.some(
    (file) => APP_INPUTS.has(file) || APP_ROOTS.some((root) => file.startsWith(root))
  );
  return {
    app,
    pack: app || files.some((file) => PACK_INPUTS.has(file)),
    parity: files.some((file) => PARITY_ROOTS.some((root) => file.startsWith(root))),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const paths = readFileSync(process.argv[2] ?? 0, 'utf8')
    .split('\0')
    .filter(Boolean);
  const { app, pack } = classifyChanges(paths);
  process.stdout.write(`app=${app}\npack=${pack}\n`);
}
