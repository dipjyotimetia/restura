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
  createdAt: number;
  updatedAt: number;
}

interface ArazzoWorkflowState {
  documents: ArazzoStoredDocument[];
  addDocument: (document: ArazzoStoredDocument) => void;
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
