import { assertManifestOpens, SyncIntegrityError } from '../engine';
import { assertKdfParamsSafe, deriveSyncKeys } from '../engine-crypto';
import type { S3Client } from './client';
import { S3SyncProvider } from './provider';

/**
 * Checks a passphrase against the collection already in the bucket, so that a
 * mistyped one is refused when it is entered and not at the next sync. A bucket
 * without this collection, or with a plain one, has nothing to check against.
 */
export async function verifySyncPassphrase(input: {
  client: S3Client;
  prefix: string;
  collectionId: string;
  passphrase: string;
}): Promise<void> {
  const { collectionId } = input;
  const provider = new S3SyncProvider(input);
  const remote = await provider.getManifest();
  if (!remote?.value.encryption) return;
  // Hostile-bucket guard: refuse weak or malformed params before deriving.
  const kdf = assertKdfParamsSafe(remote.value.encryption.kdf);
  const encryption = await deriveSyncKeys(input.passphrase, kdf);
  try {
    await assertManifestOpens({ provider, collectionId, encryption }, remote.value);
  } catch (error) {
    if (!(error instanceof SyncIntegrityError)) throw error;
    throw new SyncIntegrityError(
      'This passphrase does not open the collection in the bucket. Enter the one it was encrypted with (wrong passphrase, or the bucket was modified).'
    );
  }
}
