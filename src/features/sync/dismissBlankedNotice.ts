import { useSyncStore } from '@/store/useSyncStore';
import { clearBlankedNotice } from './syncBaseDb';

/**
 * Dismisses the "re-enter secrets" notice for a collection, for good. Kept
 * light (no S3 stack) so the notice in the entry chunk can call it directly.
 */
export async function dismissBlankedSecretsNotice(collectionId: string): Promise<void> {
  useSyncStore.getState().dismissBlankedSecrets(collectionId);
  await clearBlankedNotice(collectionId);
}
