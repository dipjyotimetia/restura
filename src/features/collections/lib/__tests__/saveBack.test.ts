import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useRequestStore } from '@/store/useRequestStore';
import type { HttpRequest } from '@/types';
import { useReplaceNewerPrompt } from '../replaceNewerPrompt';
import { saveTabBackToCollection } from '../saveBack';

const request: HttpRequest = {
  id: 'request',
  name: 'Detached',
  type: 'http',
  method: 'GET',
  url: 'https://example.com',
  headers: [],
  params: [],
  body: { type: 'none' },
  auth: { type: 'none' },
};

describe('saveTabBackToCollection', () => {
  beforeEach(() => useCollectionStore.setState({ collections: [] }));

  it('refuses to overwrite a Kafka preset with the tab placeholder (#984)', () => {
    useCollectionStore.setState({
      collections: [
        {
          id: 'c',
          name: 'C',
          items: [
            {
              id: 'folder',
              name: 'F',
              type: 'folder',
              items: [
                {
                  id: 'preset',
                  name: 'Orders',
                  type: 'request',
                  request: {
                    id: 'k',
                    name: 'Orders',
                    type: 'kafka',
                    connection: {
                      bootstrapBrokers: [],
                      clientId: '',
                      securityProtocol: 'PLAINTEXT',
                      acks: 1,
                      compression: 'none',
                      idempotent: false,
                    },
                    produce: {
                      topic: '',
                      key: '',
                      keyEncoding: 'utf8',
                      value: '',
                      valueEncoding: 'utf8',
                      headers: [],
                    },
                    consume: { groupId: '', topics: [], mode: 'committed' },
                  },
                },
              ],
            },
          ],
        },
      ],
    });
    expect(saveTabBackToCollection(request, 'preset')).toBe(false);
    const saved = useCollectionStore.getState().collections[0]?.items[0]?.items?.[0];
    expect(saved?.request?.type).toBe('kafka');
  });

  it('fails closed when the owning collection item was deleted', () => {
    expect(saveTabBackToCollection(request, 'missing-item')).toBe(false);
  });

  it('asks before it replaces a version that changed underneath the tab', () => {
    const saved = { ...request, url: 'https://newer.test' };
    useCollectionStore.setState({
      collections: [
        {
          id: 'c',
          name: 'C',
          items: [{ id: 'item', name: 'Detached', type: 'request', request: saved }],
        },
      ],
    });
    const tab = {
      id: 'tab',
      request,
      isDirty: true,
      savedRequestId: 'item',
      savedItemChanged: true,
    };
    useRequestStore.setState({ tabs: [tab], activeTabId: 'tab' });
    const urlOnDisk = () => useCollectionStore.getState().collections[0]?.items[0]?.request;
    const onReplaced = vi.fn();

    expect(saveTabBackToCollection(request, 'item', tab, onReplaced)).toBe(false);
    expect(urlOnDisk()).toMatchObject({ url: 'https://newer.test' });

    useReplaceNewerPrompt.getState().prompt?.onReplace();
    expect(urlOnDisk()).toMatchObject({ url: 'https://example.com' });
    expect(onReplaced).toHaveBeenCalledTimes(1);
    const after = useRequestStore.getState().tabs[0];
    expect(after?.isDirty).toBe(false);
    expect(after?.savedItemChanged).toBeUndefined();
  });

  it('keeps the unsaved edits when the replacing save is refused', () => {
    const saved = { ...request, url: 'https://newer.test' };
    const item = (id: string, name: string) => ({
      id,
      name,
      type: 'request' as const,
      request: { ...saved, id, name },
    });
    useCollectionStore.setState({
      collections: [
        { id: 'c', name: 'C', items: [item('item', 'Old'), item('other', 'Detached')] },
      ],
    });
    const tab = {
      id: 'tab',
      request,
      isDirty: true,
      savedRequestId: 'item',
      savedItemChanged: true,
    };
    useRequestStore.setState({ tabs: [tab], activeTabId: 'tab' });
    const onReplaced = vi.fn();

    expect(saveTabBackToCollection(request, 'item', tab, onReplaced)).toBe(false);
    useReplaceNewerPrompt.getState().prompt?.onReplace();

    // Another item took the name, so nothing was saved.
    expect(useCollectionStore.getState().collections[0]?.items[0]?.name).toBe('Old');
    expect(useRequestStore.getState().tabs[0]?.isDirty).toBe(true);
    expect(onReplaced).not.toHaveBeenCalled();
  });
});
