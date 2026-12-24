import { getPostmanSidecar, POSTMAN_SIDECAR_KEY } from '@shared/collections/postman/sidecar';
import { withKey } from '@shared/object-keys';
import type { Collection } from '@/types';

/**
 * Root fields a file collection persists on disk. The loader omits a field
 * that is absent on disk, so a reload must clear it explicitly: the merge in
 * `updateRoot` would otherwise keep the stale in-memory value (e.g. auth or a
 * root script deleted by a `git pull`), keep running it and write it back on
 * the next save.
 */
const DISK_BACKED_ROOT_KEYS = [
  'description',
  'auth',
  'variables',
  'contractSpec',
  'preRequestScript',
  'testScript',
] as const satisfies readonly (keyof Collection)[];

/** The incoming disk collection as root updates that also clear removed fields. */
export function diskReloadUpdates(collection: Collection): Partial<Collection> {
  const updates: Partial<Collection> = { ...collection };
  for (const key of DISK_BACKED_ROOT_KEYS) {
    if (updates[key] === undefined) updates[key] = undefined;
  }
  // An unsupported auth on the root is held here; disk decides whether it still is one.
  return withKey(updates, POSTMAN_SIDECAR_KEY, getPostmanSidecar(collection));
}
