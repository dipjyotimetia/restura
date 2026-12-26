import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useFileCollectionStore } from '@/store/useFileCollectionStore';
import { useSyncStore } from '@/store/useSyncStore';
import { CollectionDirectoryPicker } from '../CollectionDirectoryPicker';

const h = vi.hoisted(() => ({ toastError: vi.fn() }));
vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), {
    error: (...a: unknown[]) => h.toastError(...a),
    success: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  }),
}));

const SECRET = 'IN-MEMORY-SEKRET';
const secretCollection = () => ({
  id: 'c1',
  name: 'Demo',
  items: [
    {
      id: 'i1',
      name: 'Users',
      type: 'request' as const,
      request: {
        id: 'r1',
        name: 'Users',
        method: 'GET',
        url: 'https://t0.test/users',
        headers: [],
        params: [],
        body: { type: 'none' },
        auth: { type: 'bearer', bearer: { token: SECRET } },
      },
    },
  ],
});

const loadFromDirectory = vi.fn(async () => ({
  success: true,
  collection: { ...secretCollection(), id: 'fresh-id', items: [] },
}));
const saveToDirectory = vi.fn(async () => ({ success: true }));
const list = vi.fn(async () => ({ ok: true as const, result: [] as { collectionId: string }[] }));

beforeEach(() => {
  (window as unknown as { electron: unknown }).electron = {
    isElectron: true,
    collections: {
      loadFromDirectory,
      saveToDirectory,
      watchDirectory: vi.fn(async () => ({ success: true })),
    },
    s3Sync: { list },
  };
  useFileCollectionStore.setState({ fileCollections: {}, conflicts: [], defaultDirectory: null });
  useCollectionStore.setState({ collections: [secretCollection() as never] });
});

afterEach(() => {
  delete (window as { electron?: unknown }).electron;
  useSyncStore.setState({ bindings: {} });
  loadFromDirectory.mockClear();
  saveToDirectory.mockClear();
  list.mockClear();
  h.toastError.mockClear();
});

function enterFolder(path: string) {
  fireEvent.change(screen.getByLabelText('Folder'), { target: { value: path } });
}

describe('CollectionDirectoryPicker', () => {
  it('says what to do about a file that keeps the folder closed', async () => {
    loadFromDirectory.mockResolvedValueOnce({
      success: false,
      error: 'users/get.yml is not valid YAML (line 6): deficient indentation',
    } as never);
    render(<CollectionDirectoryPicker open mode="open" onOpenChange={vi.fn()} />);
    enterFolder('/tmp/broken');
    fireEvent.click(screen.getByRole('button', { name: 'Open collection' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /^users\/get\.yml is not valid YAML \(line 6\): deficient indentation\. Fix that file in a text editor, or move it out/
    );
  });

  it('Open on a folder already open never raw-reloads over in-memory secrets', async () => {
    useFileCollectionStore.getState().registerFileCollection('c1', '/tmp/demo');
    useFileCollectionStore.getState().updateSyncState('c1', 'synced');
    const onSuccess = vi.fn();
    render(
      <CollectionDirectoryPicker open mode="open" onOpenChange={vi.fn()} onSuccess={onSuccess} />
    );
    enterFolder('/tmp/demo');
    fireEvent.click(screen.getByRole('button', { name: 'Open collection' }));
    await waitFor(() => expect(onSuccess).toHaveBeenCalledWith('c1'));
    expect(loadFromDirectory).not.toHaveBeenCalled();
    expect(JSON.stringify(useCollectionStore.getState().getCollectionById('c1'))).toContain(SECRET);
    expect(useFileCollectionStore.getState().conflicts.at(-1)).toMatchObject({
      collectionId: 'c1',
      unsavedSecrets: true,
    });
  });

  it('Save as files on a bucket-bound collection is refused with a clear message', async () => {
    list.mockResolvedValueOnce({ ok: true, result: [{ collectionId: 'c1' }] });
    const onSuccess = vi.fn();
    render(
      <CollectionDirectoryPicker
        open
        mode="save"
        collectionId="c1"
        onOpenChange={vi.fn()}
        onSuccess={onSuccess}
      />
    );
    enterFolder('/tmp/out');
    fireEvent.click(screen.getByRole('button', { name: 'Save collection' }));
    const message = 'This collection syncs to a bucket. Disconnect it from the bucket first.';
    await waitFor(() => expect(h.toastError).toHaveBeenCalledWith(message));
    expect(screen.getByRole('alert').textContent).toBe(message);
    expect(saveToDirectory).not.toHaveBeenCalled();
    expect(onSuccess).not.toHaveBeenCalled();
    expect(useFileCollectionStore.getState().fileCollections.c1).toBeUndefined();
  });
});
