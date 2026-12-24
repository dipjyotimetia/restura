import { existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Why the generated library bundle has to be (re)built, or null when it is
 * current. It is gitignored, so a pull that changes the bundler or a shim would
 * otherwise leave everyone on their old copy.
 *
 * @param {string} root
 * @returns {string | null}
 */
export function sandboxLibsBuildReason(root = repoRoot) {
  const outFile = path.join(root, 'shared/scripts/sandbox-libraries/bundle.generated.ts');
  if (!existsSync(outFile)) return 'first-time build';
  const built = statSync(outFile).mtimeMs;
  const shims = path.join(root, 'scripts/sandbox-shims');
  const inputs = [
    path.join(root, 'scripts/build-sandbox-libs.mjs'),
    ...readdirSync(shims).map((name) => path.join(shims, name)),
  ];
  return inputs.some((file) => statSync(file).mtimeMs > built) ? 'its sources changed' : null;
}
