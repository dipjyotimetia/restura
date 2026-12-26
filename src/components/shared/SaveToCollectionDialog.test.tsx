import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { findAuthPlacement } from '@/features/auth/lib/authInheritance';
import { resolveInheritedAuthFor } from '@/features/auth/lib/resolveInheritedAuthFor';
import { deleteCollectionItems } from '@/features/collections/lib/deleteItems';
import { openHistoryEntry } from '@/features/collections/lib/openHistoryEntry';
import { useKafkaStore } from '@/features/kafka/store/useKafkaStore';
import { useWebSocketStore } from '@/features/websocket/store/useWebSocketStore';
import { useCollectionStore } from '@/store/useCollectionStore';
import { defaultRequestForType, useRequestStore } from '@/store/useRequestStore';
import type { HttpRequest } from '@/types';
import { SaveToCollectionDialog } from './SaveToCollectionDialog';

vi.mock('@/lib/shared/platform', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/shared/platform')>();
  return { ...actual, isElectron: () => true };
});
vi.mock('@/lib/shared/secure-storage', () => ({
  secureStorage: {
    get: () => null,
    getAsync: async () => null,
    set: () => {},
    remove: () => {},
  },
}));

describe('SaveToCollectionDialog', () => {
  beforeEach(() => {
    useRequestStore.setState({ tabs: [], activeTabId: null, isLoading: false });
    useCollectionStore.setState({ collections: [] });
  });

  it('opens with the suggested name selected, so typing replaces it', async () => {
    const tabId = useRequestStore.getState().createNewRequest('http');
    useRequestStore.getState().updateRequestForTab(tabId, { url: 'https://api.test/users' });
    render(<SaveToCollectionDialog tabId={tabId} open onOpenChange={() => {}} />);
    const name = screen.getByLabelText('Request name');
    expect(name).toHaveValue('api.test/users');
    expect(name).toHaveFocus();
    await userEvent.keyboard('List users');
    expect(name).toHaveValue('List users');
  });

  it('saves a WebSocket tab as a WebSocket collection item, not its HTTP placeholder (#1209)', async () => {
    const user = userEvent.setup();
    const tabId = useRequestStore.getState().openTabWithMode('websocket');
    const connectionId = useWebSocketStore
      .getState()
      .ensureConnectionForTab(tabId, 'wss://{{host}}/feed');
    useWebSocketStore.getState().setProtocols(connectionId, ['json']);
    render(<SaveToCollectionDialog tabId={tabId} open onOpenChange={() => {}} />);

    expect(screen.queryByRole('alert')).toBeNull();
    await user.clear(screen.getByLabelText('Request name'));
    await user.type(screen.getByLabelText('Request name'), 'Feed');
    await user.type(screen.getByLabelText('New collection name'), 'Sockets');
    await user.click(screen.getByRole('button', { name: 'Save request' }));

    const saved = useCollectionStore.getState().collections[0]?.items[0];
    expect(saved).toMatchObject({
      name: 'Feed',
      type: 'request',
      request: { type: 'websocket', name: 'Feed', url: 'wss://{{host}}/feed', protocols: ['json'] },
    });
    expect(useRequestStore.getState().tabs[0]?.savedRequestId).toBe(saved?.id);
  });

  it('suggests the tab title and the only collection, and saves on Enter', async () => {
    const user = userEvent.setup();
    const collections = useCollectionStore.getState();
    collections.addCollection(collections.createNewCollection('API'));
    const tabId = useRequestStore.getState().createNewRequest('http');
    useRequestStore.getState().updateRequest({ url: 'https://api.dev/users' });
    const onOpenChange = vi.fn();
    render(<SaveToCollectionDialog tabId={tabId} open onOpenChange={onOpenChange} />);

    const name = screen.getByLabelText('Request name');
    expect(name).toHaveValue('api.dev/users');
    await user.type(name, '{Enter}');
    expect(useCollectionStore.getState().collections[0]?.items[0]?.name).toBe('api.dev/users');
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('refuses a Socket.IO tab whose panel never created a connection', async () => {
    const user = userEvent.setup();
    const tabId = useRequestStore.getState().openTabWithMode('socketio');
    render(<SaveToCollectionDialog tabId={tabId} open onOpenChange={() => {}} />);
    await user.type(screen.getByLabelText('New collection name'), 'Sockets');
    await user.click(screen.getByRole('button', { name: 'Save request' }));
    expect(useCollectionStore.getState().collections).toHaveLength(0);
  });

  it('saves a Kafka tab as a secret-free connection preset (#984)', async () => {
    const user = userEvent.setup();
    const tabId = useRequestStore.getState().openTabWithMode('kafka');
    const connectionId = useKafkaStore.getState().ensureConnectionForTab(tabId);
    useKafkaStore.getState().updateConnection(connectionId, {
      bootstrapBrokers: ['{{host}}:9092'],
      defaultTopic: 'orders',
    });
    render(<SaveToCollectionDialog tabId={tabId} open onOpenChange={() => {}} />);

    expect(screen.queryByRole('alert')).toBeNull();
    await user.clear(screen.getByLabelText('Request name'));
    await user.type(screen.getByLabelText('Request name'), 'Orders');
    await user.type(screen.getByLabelText('New collection name'), 'Brokers');
    await user.click(screen.getByRole('button', { name: 'Save request' }));

    const saved = useCollectionStore.getState().collections[0]?.items[0];
    expect(saved).toMatchObject({
      name: 'Orders',
      request: {
        type: 'kafka',
        name: 'Orders',
        connection: { bootstrapBrokers: ['{{host}}:9092'] },
        produce: { topic: 'orders' },
      },
    });
    expect(useRequestStore.getState().tabs[0]?.savedRequestId).toBe(saved?.id);
  });

  it('asks to open the panel first when a Kafka tab has no connection yet', async () => {
    const user = userEvent.setup();
    const tabId = useRequestStore.getState().openTabWithMode('kafka');
    render(<SaveToCollectionDialog tabId={tabId} open onOpenChange={() => {}} />);
    await user.type(screen.getByLabelText('New collection name'), 'Brokers');
    await user.click(screen.getByRole('button', { name: 'Save request' }));
    expect(useCollectionStore.getState().collections).toHaveLength(0);
  });

  it('saves a collectable tab', async () => {
    const user = userEvent.setup();
    const tabId = useRequestStore.getState().createNewRequest('http');
    render(<SaveToCollectionDialog tabId={tabId} open onOpenChange={() => {}} />);

    expect(screen.queryByRole('alert')).toBeNull();
    await user.type(screen.getByLabelText('New collection name'), 'APIs');
    await user.click(screen.getByRole('button', { name: 'Save request' }));
    expect(useCollectionStore.getState().collections[0]?.items).toHaveLength(1);
    expect(useRequestStore.getState().tabs[0]?.savedRequestId).toBeDefined();
  });

  it('associates every field label with its control', () => {
    useCollectionStore.setState({
      collections: [
        {
          id: 'c1',
          name: 'APIs',
          items: [{ id: 'f1', name: 'Users', type: 'folder', items: [] }],
        },
      ] as never,
    });
    const tabId = useRequestStore.getState().createNewRequest('http');
    render(<SaveToCollectionDialog tabId={tabId} open onOpenChange={() => {}} />);
    expect(screen.getByLabelText('Request name')).toHaveValue('New request');
    // The collection picker is a Radix Select trigger (role combobox).
    expect(screen.getByLabelText('Collection')).toHaveAttribute('role', 'combobox');
  });

  it('saves into no folder by default, and can go back to it', async () => {
    Element.prototype.scrollIntoView ??= () => {}; // jsdom has no layout
    const user = userEvent.setup();
    useCollectionStore.setState({
      collections: [
        {
          id: 'c1',
          name: 'APIs',
          items: [{ id: 'f1', name: 'Users', type: 'folder', items: [] }],
        },
      ] as never,
    });
    const tabId = useRequestStore.getState().createNewRequest('http');
    render(<SaveToCollectionDialog tabId={tabId} open onOpenChange={() => {}} />);
    const folder = screen.getByRole('combobox', { name: 'Folder' });
    expect(folder).toHaveTextContent('No folder');
    const pick = async (name: string) => {
      folder.focus();
      await user.keyboard('{Enter}');
      screen.getByRole('option', { name }).focus();
      await user.keyboard('{Enter}');
      expect(folder).toHaveTextContent(name);
    };
    await pick('Users');
    await pick('No folder');
    await user.click(screen.getByRole('button', { name: 'Save request' }));
    const items = useCollectionStore.getState().collections[0]?.items ?? [];
    expect(items.map((item) => item.type)).toEqual(['folder', 'request']);
  });

  it('labels the new-collection name input', async () => {
    const user = userEvent.setup();
    const tabId = useRequestStore.getState().createNewRequest('http');
    render(<SaveToCollectionDialog tabId={tabId} open onOpenChange={() => {}} />);
    await user.type(screen.getByLabelText('New collection name'), 'APIs');
    expect(screen.getByLabelText('New collection name')).toHaveValue('APIs');
  });

  it('renames the open tab to the saved name, so the tab shows it instead of the URL', async () => {
    const user = userEvent.setup();
    const tabId = useRequestStore.getState().createNewRequest('http');
    useRequestStore.getState().updateRequestForTab(tabId, {
      method: 'PUT',
      url: 'https://api.example.com/items/1',
    });
    render(<SaveToCollectionDialog tabId={tabId} open onOpenChange={() => {}} />);
    await user.clear(screen.getByLabelText('Request name'));
    await user.type(screen.getByLabelText('Request name'), 'My Saved PUT');
    await user.type(screen.getByLabelText('New collection name'), 'APIs');
    await user.click(screen.getByRole('button', { name: 'Save request' }));

    const tab = useRequestStore.getState().tabs.find((t) => t.id === tabId);
    expect(tab?.request.name).toBe('My Saved PUT');
    expect(tab?.isDirty).toBe(false);
    expect(tab?.savedRequestId).toBe(useCollectionStore.getState().collections[0]?.items[0]?.id);
  });

  it('gives a copy saved from History its own id, so it never sends the original credential', async () => {
    const user = userEvent.setup();
    const request = structuredClone(defaultRequestForType('http')) as HttpRequest;
    const bearer = (token: string) => ({ type: 'bearer' as const, bearer: { token } });
    const store = useCollectionStore.getState();
    store.addCollection({
      id: 'work',
      name: 'Work',
      auth: bearer('work-token'),
      items: [{ id: 'original', name: 'Me', type: 'request', request }],
    });
    const tabId = await openHistoryEntry({ id: 'h', request, timestamp: 0 });
    const tab = () => useRequestStore.getState().tabs.find((t) => t.id === tabId);
    const inherited = () => {
      const current = tab();
      if (!current || !('auth' in current.request)) throw new Error('no tab');
      return resolveInheritedAuthFor(current.request)?.sourceName;
    };
    expect(inherited()).toBe('Work');

    render(<SaveToCollectionDialog tabId={tabId} open onOpenChange={() => {}} />);
    await user.click(screen.getByRole('radio', { name: 'New' }));
    await user.type(screen.getByLabelText('New collection name'), 'Mine');
    await user.click(screen.getByRole('button', { name: 'Save request' }));

    const mine = useCollectionStore.getState().collections[1];
    const [copy] = mine?.items ?? [];
    store.updateCollection(mine?.id ?? '', { auth: bearer('my-token') });
    expect(copy?.request?.id).not.toBe(request.id);
    expect(tab()).toMatchObject({
      savedRequestId: copy?.id,
      isDirty: false,
      request: { id: copy?.request?.id },
    });
    expect(inherited()).toBe('Mine');

    // Deleting the copy does not hand the tab back to the original's collection.
    deleteCollectionItems(mine?.id ?? '', [copy?.id ?? '']);
    expect(tab()?.savedRequestId).toBeUndefined();
    expect(inherited()).toBeUndefined();
  });

  it.each([
    ['"No Auth"', { noauth: true }],
    ['an unsupported auth', { auth: { type: 'hawk' } }],
  ])('a copy of a request imported with %s does not start to inherit', async (_label, _postman) => {
    const user = userEvent.setup();
    const request = structuredClone(defaultRequestForType('http')) as HttpRequest;
    const auth = { type: 'bearer' as const, bearer: { token: 'work-token' } };
    const item = { id: 'original', name: 'Me', type: 'request' as const, request, _postman };
    // As an older version stored it: the mark is on the item only.
    useCollectionStore.setState({
      collections: [{ id: 'work', name: 'Work', auth, items: [item] }],
    });
    useRequestStore.getState().openTab(request, { savedRequestId: 'original' });
    const source = useRequestStore.getState().activeTabId ?? '';
    useRequestStore.getState().duplicateTab(source);
    const tabId = useRequestStore.getState().activeTabId ?? '';
    render(<SaveToCollectionDialog tabId={tabId} open onOpenChange={() => {}} />);
    await user.clear(screen.getByLabelText('Request name'));
    await user.type(screen.getByLabelText('Request name'), 'Copy');
    await user.click(screen.getByRole('button', { name: 'Save request' }));

    const [work] = useCollectionStore.getState().collections;
    const copy = work?.items.find((entry) => entry.name === 'Copy');
    if (!work || !copy?.request) throw new Error('not saved');
    expect(findAuthPlacement(work, copy.request.id)?.above?.auth.type).toBe('bearer');
    expect(resolveInheritedAuthFor(copy.request as HttpRequest)).toBeUndefined();
  });
});
