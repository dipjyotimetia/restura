import {
  type ArazzoBrokerLogin,
  type ArazzoBrokerTls,
  isKafkaLoginMechanism,
} from '@shared/arazzo/broker-login';
import type { ArazzoDocument } from '@shared/arazzo/document';
import { looksLikeArazzo } from '@shared/arazzo/document';
import type { ArazzoSources } from '@shared/arazzo/sources';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import {
  createPersistedStore,
  syncPersistedStoreAcrossTabs,
} from '@/lib/shared/persistence/createPersistedStore';

/**
 * An imported Arazzo Description (issue #1512), kept exactly as parsed so an
 * export round-trips, with the OpenAPI / AsyncAPI documents it names. Stored
 * beside OWS workflows (same Dexie table, its own row).
 */
export interface ArazzoStoredDocument {
  id: string;
  collectionId: string;
  /** File name it was imported from (export uses its stem). */
  fileName: string;
  document: ArazzoDocument;
  sources: ArazzoSources;
  /**
   * Desktop broker logins keyed by `<source>.<server>`. Only what is not secret
   * is stored here (user name, mechanism, AWS region and profile, TLS file
   * paths); the password or OAuth token and the key passphrase live in
   * Electron main's secret-handle store (`arazzoLoginStorageKey`), never in
   * this row.
   */
  brokerLogins?: Record<string, ArazzoStoredBrokerLogin>;
  createdAt: number;
  updatedAt: number;
}

export interface ArazzoStoredBrokerLogin extends ArazzoBrokerLogin {
  /** A secret (password, or OAUTHBEARER token) is stored in main for this login. */
  hasPassword: boolean;
  /** A passphrase for the client key is stored in main for this login. */
  hasTlsPassphrase?: boolean;
}

interface ArazzoWorkflowState {
  documents: ArazzoStoredDocument[];
  addDocument: (document: ArazzoStoredDocument) => void;
  /** Sets (or, with `undefined`, removes) one broker login of a document. */
  setBrokerLogin: (id: string, key: string, login: ArazzoStoredBrokerLogin | undefined) => void;
  removeDocument: (id: string) => void;
  removeDocumentsByCollectionId: (collectionId: string) => void;
}

const ARAZZO_PERSIST_NAME = 'arazzo-workflow-storage';
const ARAZZO_VERSION = 1;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Copies the named string fields of `from` that hold a string. */
function strings<K extends string>(
  from: Record<string, unknown>,
  keys: readonly K[]
): Partial<Record<K, string>> {
  const out: Partial<Record<K, string>> = {};
  for (const key of keys) {
    const value = from[key];
    if (typeof value === 'string') out[key] = value;
  }
  return out;
}

const TLS_KEYS = ['caPath', 'certPath', 'keyPath'] as const;

/** One persisted login with only the fields a login has; undefined when it is not one. */
function hydrateLogin(raw: unknown): ArazzoStoredBrokerLogin | undefined {
  if (!isRecord(raw)) return undefined;
  const { mechanism } = raw;
  const tls: ArazzoBrokerTls | undefined = isRecord(raw.tls)
    ? strings(raw.tls, TLS_KEYS)
    : undefined;
  return {
    ...strings(raw, ['username', 'region', 'profile'] as const),
    ...(typeof mechanism === 'string' && isKafkaLoginMechanism(mechanism) ? { mechanism } : {}),
    ...(tls && Object.keys(tls).length > 0 ? { tls } : {}),
    hasPassword: raw.hasPassword === true,
    ...(raw.hasTlsPassphrase === true ? { hasTlsPassphrase: true } : {}),
  };
}

function hydrateLogins(raw: unknown): Record<string, ArazzoStoredBrokerLogin> | undefined {
  if (!isRecord(raw)) return undefined;
  const out: Record<string, ArazzoStoredBrokerLogin> = {};
  for (const [key, value] of Object.entries(raw)) {
    const login = hydrateLogin(value);
    if (login) out[key] = login;
  }
  return out;
}

function hydrate(persisted: unknown): ArazzoStoredDocument[] {
  const documents = (persisted as { documents?: unknown } | undefined)?.documents;
  if (!Array.isArray(documents)) return [];
  return documents
    .filter(
      (entry): entry is ArazzoStoredDocument =>
        typeof entry === 'object' &&
        entry !== null &&
        typeof (entry as ArazzoStoredDocument).id === 'string' &&
        typeof (entry as ArazzoStoredDocument).collectionId === 'string' &&
        looksLikeArazzo((entry as ArazzoStoredDocument).document)
    )
    .map((entry) => {
      if (entry.brokerLogins === undefined) return entry;
      const { brokerLogins, ...rest } = entry;
      const logins = hydrateLogins(brokerLogins);
      return logins ? { ...rest, brokerLogins: logins } : rest;
    });
}

export const useArazzoWorkflowStore = create<ArazzoWorkflowState>()(
  persist(
    (set) => ({
      documents: [],
      addDocument: (document) => set((state) => ({ documents: [...state.documents, document] })),
      setBrokerLogin: (id, key, login) =>
        set((state) => ({
          documents: state.documents.map((document) => {
            if (document.id !== id) return document;
            const brokerLogins = { ...document.brokerLogins };
            if (login) brokerLogins[key] = login;
            else delete brokerLogins[key];
            return { ...document, brokerLogins, updatedAt: Date.now() };
          }),
        })),
      removeDocument: (id) =>
        set((state) => ({ documents: state.documents.filter((document) => document.id !== id) })),
      removeDocumentsByCollectionId: (collectionId) =>
        set((state) => ({
          documents: state.documents.filter((document) => document.collectionId !== collectionId),
        })),
    }),
    {
      ...createPersistedStore<ArazzoWorkflowState>({
        store: 'workflows',
        persistName: ARAZZO_PERSIST_NAME,
        version: ARAZZO_VERSION,
        steps: [],
        partialize: (state) => ({ documents: state.documents }),
      }),
      merge: (persisted, current) => ({ ...current, documents: hydrate(persisted) }),
    }
  )
);

syncPersistedStoreAcrossTabs(useArazzoWorkflowStore);
