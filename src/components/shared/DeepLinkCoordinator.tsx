import type { DeepLinkPayload } from '@shared/deep-link';
import type { CollectionItem } from '@shared/types/collection';
import { useEffect, useRef } from 'react';
import { toast } from 'sonner';
import { openCollectionItem } from '@/features/collections/lib/openCollectionItem';
import { revealCollection } from '@/features/collections/lib/treeEvents';
import { showEnvironment } from '@/features/environments/lib/showEnvironment';
import { requestShareImport } from '@/features/share/lib/shareEvents';
import { getElectronAPI, isElectron } from '@/lib/shared/platform';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import { useRequestStore } from '@/store/useRequestStore';

function findRequest(items: CollectionItem[], id: string): CollectionItem | undefined {
  for (const item of items) {
    if (item.id === id && item.type === 'request' && item.request) return item;
    if (item.items) {
      const found = findRequest(item.items, id);
      if (found) return found;
    }
  }
  return undefined;
}

function dispatch(name: string, detail?: unknown): void {
  window.dispatchEvent(new CustomEvent(name, detail === undefined ? undefined : { detail }));
}

function applyDeepLink(payload: DeepLinkPayload): boolean {
  switch (payload.kind) {
    case 'unreadable':
      toast.error('This link could not be read', {
        description: 'It may be incomplete, or made for a newer version. Nothing was opened.',
      });
      return true;
    case 'import':
      dispatch('restura:deep-link-import', { url: payload.url, format: payload.format });
      return true;
    case 'environment': {
      const { environments } = useEnvironmentStore.getState();
      if (!environments.some((environment) => environment.id === payload.id)) return false;
      // Shown, not made active: that would change what the next Send uses.
      showEnvironment(payload.id);
      return true;
    }
    case 'collection': {
      const state = useCollectionStore.getState();
      if (!state.getCollectionById(payload.id)) return false;
      state.setActiveCollection(payload.id);
      revealCollection(payload.id);
      return true;
    }
    case 'request': {
      const collection = useCollectionStore.getState().getCollectionByItemId(payload.id);
      const item = collection ? findRequest(collection.items, payload.id) : undefined;
      return item ? openCollectionItem(item) : false;
    }
    case 'settings':
      dispatch('restura:open-settings', payload.section);
      return true;
    case 'share':
      // Review-gated: opens the import dialog; nothing downloads until confirmed.
      // A deep link downloads from public HTTPS origins only.
      requestShareImport(
        {
          origin: payload.origin,
          ...(payload.api ? { api: payload.api } : {}),
          id: payload.id,
          key: payload.key,
        },
        'deep-link'
      );
      return true;
  }
}

/** Mount once: translate typed, acknowledged OS links into existing UI actions. */
export function DeepLinkCoordinator() {
  const seen = useRef(new Set<string>());
  useEffect(() => {
    if (!isElectron()) return;
    const api = getElectronAPI();
    if (!api?.deepLinks) return;
    return api.deepLinks.subscribe((payload) => {
      if (seen.current.has(payload.deliveryId)) {
        void api.deepLinks.acknowledge(payload.deliveryId);
        return;
      }
      seen.current.add(payload.deliveryId);
      // The root is mounted after Router initialization. Persisted state may
      // still hydrate, so wait until EVERY store a link resolves against
      // (collections, environments, request tabs) has hydrated rather than
      // accepting IDs against an incomplete in-memory store.
      const stores = [useCollectionStore, useEnvironmentStore, useRequestStore];
      let delivered = false;
      const unsubs: Array<() => void> = [];
      const deliver = () => {
        if (delivered || !stores.every((store) => store.persist.hasHydrated())) return;
        delivered = true;
        for (const unsub of unsubs) unsub();
        let applied = false;
        try {
          applied = applyDeepLink(payload);
        } catch (error) {
          console.error('[deep-link] failed to apply link', error);
        }
        if (!applied) {
          toast.error('Could not open link', {
            description: 'The target no longer exists or has not been imported on this device.',
          });
        }
        void api.deepLinks.acknowledge(payload.deliveryId);
      };
      for (const store of stores) unsubs.push(store.persist.onFinishHydration(deliver));
      deliver();
    });
  }, []);
  return null;
}
