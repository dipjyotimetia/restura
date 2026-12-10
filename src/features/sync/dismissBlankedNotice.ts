import { useSyncStore } from '@/store/useSyncStore';
import { clearBlankedNotice } from './syncBaseDb';

/**
 * Dismisses the "re-enter secrets" notice for a collection, for good. Kept
 * light (no S3 stack) so the lazily loaded notice does not pull the S3 sync
 * service into its chunk.
 */
export async function dismissBlankedSecretsNotice(collectionId: string): Promise<void> {
  useSyncStore.getState().dismissBlankedSecrets(collectionId);
  await clearBlankedNotice(collectionId);
}
