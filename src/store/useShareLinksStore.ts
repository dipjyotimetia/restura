/**
 * Share links this device created (ADR 0047 phase 3), so they can be revoked
 * later. Holds the server's delete token, NEVER the decryption key: once the
 * consent dialog closes, the full link exists only where the user pasted it.
 */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import {
  createPersistedStore,
  syncPersistedStoreAcrossTabs,
} from '@/lib/shared/persistence/createPersistedStore';

export interface ShareLinkEntry {
  /** Server share id. */
  id: string;
  /** Server origin the ciphertext lives on. */
  origin: string;
  collectionId: string;
  collectionName: string;
  createdAt: string;
  expiresAt: string;
  /** Revocation capability for `DELETE /api/share/:id`. Not a decryption key. */
  deleteToken: string;
}

interface ShareLinksState {
  links: ShareLinkEntry[];
  add: (entry: ShareLinkEntry) => void;
  remove: (origin: string, id: string) => void;
  /** Drop entries whose expiry has passed (the server already refuses them). */
  pruneExpired: (now?: number) => void;
}

const live = (links: ShareLinkEntry[], now: number) =>
  links.filter((link) => Date.parse(link.expiresAt) > now);

// No count cap: every live entry holds the only delete token for its link, so
// evicting one would leave a readable link that can never be revoked. Entries
// leave the list when revoked or expired (30 days at most), which bounds it.

export const useShareLinksStore = create<ShareLinksState>()(
  persist(
    (set) => ({
      links: [],
      add: (entry) =>
        set((state) => ({
          links: [entry, ...live(state.links, Date.now())],
        })),
      remove: (origin, id) =>
        set((state) => ({
          links: state.links.filter((link) => !(link.origin === origin && link.id === id)),
        })),
      pruneExpired: (now = Date.now()) =>
        set((state) => {
          const next = live(state.links, now);
          return next.length === state.links.length ? state : { links: next };
        }),
    }),
    createPersistedStore<ShareLinksState>({
      store: 'shareLinks',
      persistName: 'share-links-storage',
      version: 1,
      steps: [],
    })
  )
);

syncPersistedStoreAcrossTabs(useShareLinksStore);
