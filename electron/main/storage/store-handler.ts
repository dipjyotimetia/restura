/**
 * Electron store handler for secure persistent storage
 * Uses electron-store with built-in encryption for sensitive data
 */

import { createLogger } from '@shared/runtime/logger';
import { ipcMain } from 'electron';
import { IPC } from '../../shared/channels';
import {
  createValidatedHandler,
  NoInputSchema,
  StoreKeySchema,
  StoreSetSchema,
} from '../ipc/ipc-validators';
import { getOrCreateEncryptedKey } from '../security/encrypted-key';
import { CREDENTIAL_STORE_KEY } from '../security/store-keys';
import { createResilientStore } from './resilient-store';

const log = createLogger('store');

// Store type definition
interface ElectronStoreInstance {
  get: (key: string) => string | undefined;
  set: (key: string, value: string) => void;
  delete: (key: string) => void;
  clear: () => void;
  has: (key: string) => boolean;
  path: string;
}

/**
 * The store is created LAZILY on first use, not at module import.
 *
 * safeStorage only reports the keychain as available AFTER the app emits
 * 'ready' (the key is derived by primeStoreKeys() at that point). This module is
 * imported by main.ts before app.whenReady(), so eager creation here would run
 * before the key exists / with the keychain "unavailable" — forcing a plaintext-key fallback, the misleading
 * "Secrets are stored without OS-keychain protection" banner, and an unstable
 * key that made previously-encrypted data fail to decrypt. Deferring creation to
 * first use (which always happens after the app is ready) lets safeStorage back
 * the key. Mirrors the lazy pattern in secret-handle-store.ts.
 */
let store: ElectronStoreInstance | null = null;

function getStoreInstance(): ElectronStoreInstance {
  if (!store) {
    // Unreadable data is backed up to *.corrupt-<ts>.json, then reset (conf 16
    // overwrites on read, so plain clearInvalidConfig would lose it).
    store = createResilientStore<ElectronStoreInstance>({
      name: 'restura-encrypted-store',
      encryptionKey: getOrCreateEncryptedKey(CREDENTIAL_STORE_KEY),
    });
  }
  return store;
}

/**
 * Register all electron-store IPC handlers
 */
export function registerStoreHandlerIPC(): void {
  ipcMain.handle(
    IPC.store.get,
    createValidatedHandler(
      IPC.store.get,
      StoreKeySchema,
      async (key): Promise<string | undefined> => {
        try {
          return getStoreInstance().get(key) as string | undefined;
        } catch (error) {
          log.error('store get failed', {
            key,
            error: error instanceof Error ? error.message : String(error),
          });
          // Rethrow so an unopenable store is not mistaken for a missing key.
          throw error;
        }
      }
    )
  );

  // store:set takes two args (key, value); createValidatedHandler validates
  // them as a tuple and enforces assertTrustedSender — same pattern as fs:writeFile.
  ipcMain.handle(
    IPC.store.set,
    createValidatedHandler(IPC.store.set, StoreSetSchema, async ([key, value]): Promise<void> => {
      try {
        getStoreInstance().set(key, value);
      } catch (error) {
        log.error('store set failed', {
          key,
          error: error instanceof Error ? error.message : String(error),
        });
        throw error;
      }
    })
  );

  ipcMain.handle(
    IPC.store.delete,
    createValidatedHandler(IPC.store.delete, StoreKeySchema, async (key): Promise<void> => {
      try {
        getStoreInstance().delete(key);
      } catch (error) {
        log.error('store delete failed', {
          key,
          error: error instanceof Error ? error.message : String(error),
        });
        throw error;
      }
    })
  );

  ipcMain.handle(
    IPC.store.clear,
    createValidatedHandler(IPC.store.clear, NoInputSchema, async (): Promise<void> => {
      try {
        getStoreInstance().clear();
      } catch (error) {
        log.error('store clear failed', {
          error: error instanceof Error ? error.message : String(error),
        });
        throw error;
      }
    })
  );

  ipcMain.handle(
    IPC.store.has,
    createValidatedHandler(IPC.store.has, StoreKeySchema, async (key): Promise<boolean> => {
      try {
        return getStoreInstance().has(key);
      } catch (error) {
        // Rethrow: a store that cannot be opened must not read as "key absent".
        // The renderer treats any rejection as StorageKeyUnavailableError.
        log.error('store has-check failed', {
          key,
          error: error instanceof Error ? error.message : String(error),
        });
        throw error;
      }
    })
  );
}

/**
 * Get the store instance for direct access in main process.
 * Lazily initialized so the encryption key is derived after the app is ready
 * (when safeStorage / the OS keychain is available).
 */
export function getStore(): ElectronStoreInstance {
  return getStoreInstance();
}
