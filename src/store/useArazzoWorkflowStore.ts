import type { ArazzoBrokerLogin } from '@shared/arazzo/broker-login';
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
   * Desktop broker logins keyed by `<source>.<server>`. Only the user name and
   * SASL mechanism are stored here; the password lives in Electron main's
   * secret-handle store (`arazzoLoginStorageKey`), never in this row.
   */
  brokerLogins?: Record<string, ArazzoStoredBrokerLogin>;
  createdAt: number;
  updatedAt: number;
}

export interface ArazzoStoredBrokerLogin extends ArazzoBrokerLogin {
  /** A password is stored in main for this login. */
  hasPassword: boolean;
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

function hydrate(persisted: unknown): ArazzoStoredDocument[] {
  const documents = (persisted as { documents?: unknown } | undefined)?.documents;
  if (!Array.isArray(documents)) return [];
  return documents.filter(
    (entry): entry is ArazzoStoredDocument =>
      typeof entry === 'object' &&
      entry !== null &&
      typeof (entry as ArazzoStoredDocument).id === 'string' &&
      typeof (entry as ArazzoStoredDocument).collectionId === 'string' &&
      looksLikeArazzo((entry as ArazzoStoredDocument).document)
  );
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
