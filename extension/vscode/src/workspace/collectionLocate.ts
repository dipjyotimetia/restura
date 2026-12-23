import { existsSync } from 'node:fs';
import { dirname, join, parse as parsePath } from 'node:path';
import { ROOT_FILENAMES } from '../util/oc';

/**
 * Walk up from a request file to the directory containing the OpenCollection
 * root file. Returns undefined if none is found before the filesystem root.
 */
export function findCollectionRoot(filePath: string): string | undefined {
  let dir = dirname(filePath);
  const { root } = parsePath(dir);
  // Bounded by the filesystem root.
  for (;;) {
    if (ROOT_FILENAMES.some((f) => existsSync(join(dir, f)))) return dir;
    if (dir === root) return undefined;
    dir = dirname(dir);
  }
}
