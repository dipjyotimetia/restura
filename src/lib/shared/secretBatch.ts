import { MAX_SECRETS_PER_CALL } from '../../../electron/shared/secret-batch';
import type { ElectronSecretsAPI } from '../../../electron/types/electron-api';

export interface SecretToStore {
  value: string;
  label: string;
}

export type SecretsStore = (
  secret: SecretToStore
) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;

type StoreResult = Awaited<ReturnType<SecretsStore>>;

/**
 * Collects the secrets asked for in the same turn into few calls. Main limits
 * how often it is called and rewrites its whole file per call, so storing a
 * large import one secret at a time left most of them out.
 */
export function createSecretBatcher(storeMany: ElectronSecretsAPI['storeMany']): {
  store: SecretsStore;
  /** Secrets that could not be stored so far. */
  refused: () => number;
} {
  const waiting: Array<{ secret: SecretToStore; resolve: (result: StoreResult) => void }> = [];
  let refused = 0;

  const flush = async () => {
    const batch = waiting.splice(0, MAX_SECRETS_PER_CALL);
    if (waiting.length > 0) setTimeout(() => void flush(), 0);
    let ids: Array<string | null> = [];
    let error = 'The secret was refused';
    try {
      const result = await storeMany(batch.map(({ secret }) => secret));
      if (result.ok) ids = result.ids;
      else error = result.error;
    } catch (thrown) {
      error = thrown instanceof Error ? thrown.message : String(thrown);
    }
    for (const [index, { resolve }] of batch.entries()) {
      const id = ids[index];
      if (id) {
        resolve({ ok: true, id });
        continue;
      }
      refused += 1;
      resolve({ ok: false, error });
    }
  };

  return {
    store: (secret) =>
      new Promise((resolve) => {
        waiting.push({ secret, resolve });
        if (waiting.length === 1) setTimeout(() => void flush(), 0);
      }),
    refused: () => refused,
  };
}

/** What an import says about secrets the keychain store refused. */
export function refusedSecretsMessage(count: number): string {
  return `${count} ${count === 1 ? 'secret' : 'secrets'} could not be stored in the OS keychain and stayed in the collection.`;
}
