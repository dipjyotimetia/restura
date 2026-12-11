/**
 * Read and write a collection's script permissions in local app settings
 * (`AppSettings.collectionScriptPermissions`). See `scriptPermissions.ts`.
 */
import { useCollectionStore } from '@/store/useCollectionStore';
import { useSettingsStore } from '@/store/useSettingsStore';
import type { CollectionScriptPermissions } from '@/types';
import { scriptPermissionsFor } from './scriptPermissions';

/**
 * The permissions a script in `collectionId` runs with. Everything is off when
 * the id is absent, or when it does not name exactly one collection (an
 * imported copy that kept an existing collection's id must not share its grant).
 */
export function effectiveCollectionScriptPermissions(
  collectionId: string | undefined
): CollectionScriptPermissions {
  if (!collectionId) return {};
  const { collections } = useCollectionStore.getState();
  if (collections.filter((c) => c.id === collectionId).length !== 1) return {};
  return readCollectionScriptPermissions(collectionId);
}

/** The stored permissions for `collectionId` (everything off when none). */
export function readCollectionScriptPermissions(collectionId: string): CollectionScriptPermissions {
  return scriptPermissionsFor(
    useSettingsStore.getState().settings.collectionScriptPermissions,
    collectionId
  );
}

/** Store `next` for `collectionId`; an all-off entry is removed. */
export function writeCollectionScriptPermissions(
  collectionId: string,
  next: CollectionScriptPermissions
): void {
  const { settings, updateSettings } = useSettingsStore.getState();
  const all: Record<string, CollectionScriptPermissions> = {
    ...(settings.collectionScriptPermissions ?? {}),
  };
  const entry: CollectionScriptPermissions = {
    ...(next.vault ? { vault: true } : {}),
    ...(next.fullCookieJar ? { fullCookieJar: true } : {}),
  };
  if (Object.keys(entry).length === 0) delete all[collectionId];
  else all[collectionId] = entry;
  updateSettings({ collectionScriptPermissions: all });
}
