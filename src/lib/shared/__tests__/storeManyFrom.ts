import type { ElectronSecretsAPI } from '../../../../electron/types/electron-api';
import type { SecretsStore } from '../secretBatch';

/** The bulk call main offers, answered by one mocked store per secret. */
export function storeManyFrom(store: SecretsStore): ElectronSecretsAPI['storeMany'] {
  const one = async (secret: { value: string; label?: string }) => {
    try {
      const result = await store({ value: secret.value, label: secret.label ?? '' });
      return result.ok ? result.id : null;
    } catch {
      return null;
    }
  };
  return async (secrets) => ({ ok: true, ids: await Promise.all(secrets.map(one)) });
}
