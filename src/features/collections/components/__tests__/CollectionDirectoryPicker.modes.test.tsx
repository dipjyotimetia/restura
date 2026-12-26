import { SyncChannelInUseError } from '@shared/sync/types';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCollectionStore } from '@/store/useCollectionStore';
import {
  BUCKET_BOUND_EXPORT_MESSAGE,
  CollectionDirectoryPicker,
} from '../CollectionDirectoryPicker';

const h = vi.hoisted(() => ({
  toastError: vi.fn(),
  isElectron: true,
  select: vi.fn(async (): Promise<string | null> => null),
  open: vi.fn(),
  load: vi.fn(),
  exportFiles: vi.fn(),
}));

vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), {
    error: (...a: unknown[]) => h.toastError(...a),
    success: vi.fn(),
  }),
}));

vi.mock('@/store/lib/fileCollectionShell', () => ({
  selectCollectionDirectory: () => h.select(),
}));
vi.mock('@/store/lib/relinkFolder', () => ({ openFolder: (p: string) => h.open(p) }));
vi.mock('@/store/useFileCollectionStore', () => ({
  isElectronEnvironment: () => h.isElectron,
  loadCollectionFromDirectory: (p: string) => h.load(p),
  exportCollectionToFiles: (id: string, p: string) => h.exportFiles(id, p),
}));

beforeEach(() => {
  h.isElectron = true;
  useCollectionStore.setState({ collections: [{ id: 'c1', name: 'Demo', items: [] } as never] });
});

afterEach(() => {
  for (const fn of [h.toastError, h.select, h.open, h.load, h.exportFiles]) fn.mockReset();
  delete (window as { electron?: unknown }).electron;
});

const folder = () => screen.getByLabelText('Folder');
const enterFolder = (path: string) => fireEvent.change(folder(), { target: { value: path } });

describe('CollectionDirectoryPicker on the web', () => {
  it('explains that file collections need the desktop app', () => {
    h.isElectron = false;
    const onOpenChange = vi.fn();
    render(<CollectionDirectoryPicker open mode="open" onOpenChange={onOpenChange} />);
    expect(screen.getByText(/need the desktop app/)).toBeTruthy();
    const close = screen
      .getAllByRole('button', { name: 'Close' })
      .find((button) => button.textContent === 'Close');
    fireEvent.click(close as HTMLElement);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});

describe('open mode', () => {
  it('Browse fills the folder and a title-cased name; cancelling the picker changes nothing', async () => {
    render(<CollectionDirectoryPicker open mode="open" onOpenChange={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Choose folder' }));
    await waitFor(() => expect(h.select).toHaveBeenCalled());
    expect((folder() as HTMLInputElement).value).toBe('');

    h.select.mockResolvedValueOnce('/home/me/my-team-api');
    fireEvent.click(screen.getByRole('button', { name: 'Choose folder' }));
    await waitFor(() => expect((folder() as HTMLInputElement).value).toBe('/home/me/my-team-api'));
    expect((screen.getByLabelText('Collection name (optional)') as HTMLInputElement).value).toBe(
      'My Team Api'
    );
  });

  it('opens the folder and closes on success', async () => {
    h.open.mockResolvedValueOnce({ success: true, collection: { id: 'opened' } });
    const onOpenChange = vi.fn();
    const onSuccess = vi.fn();
    render(
      <CollectionDirectoryPicker
        open
        mode="open"
        onOpenChange={onOpenChange}
        onSuccess={onSuccess}
      />
    );
    enterFolder('/tmp/a');
    fireEvent.click(screen.getByRole('button', { name: 'Open collection' }));
    await waitFor(() => expect(onSuccess).toHaveBeenCalledWith('opened'));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('shows the load error, with a fallback', async () => {
    h.open.mockResolvedValueOnce({ success: false, error: 'No opencollection.yml' });
    render(<CollectionDirectoryPicker open mode="open" onOpenChange={vi.fn()} />);
    enterFolder('/tmp/a');
    fireEvent.click(screen.getByRole('button', { name: 'Open collection' }));
    expect((await screen.findByRole('alert')).textContent).toBe('No opencollection.yml');

    h.open.mockResolvedValueOnce({ success: true });
    fireEvent.click(screen.getByRole('button', { name: 'Open collection' }));
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe('Failed to load collection')
    );
  });

  it('creating a collection requires a folder', async () => {
    render(<CollectionDirectoryPicker open mode="open" onOpenChange={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Collection name (optional)'), {
      target: { value: 'Fresh' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create collection' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Select a folder');
    expect(h.exportFiles).not.toHaveBeenCalled();
  });
});

describe('save mode', () => {
  it('shows which collection is saved and reports success', async () => {
    h.exportFiles.mockResolvedValueOnce({ success: true });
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
    expect(screen.getByText(/“Demo” is saved as YAML files/)).toBeTruthy();
    enterFolder('/tmp/out');
    fireEvent.click(screen.getByRole('button', { name: 'Save collection' }));
    await waitFor(() => expect(onSuccess).toHaveBeenCalledWith('c1'));
    expect(h.exportFiles).toHaveBeenCalledWith('c1', '/tmp/out');
  });

  it('shows the export error, with a fallback', async () => {
    h.exportFiles.mockResolvedValueOnce({ success: false, error: 'EACCES' });
    render(<CollectionDirectoryPicker open mode="save" collectionId="c1" onOpenChange={vi.fn()} />);
    enterFolder('/tmp/out');
    fireEvent.click(screen.getByRole('button', { name: 'Save collection' }));
    expect((await screen.findByRole('alert')).textContent).toBe('EACCES');
    h.exportFiles.mockResolvedValueOnce({ success: false });
    fireEvent.click(screen.getByRole('button', { name: 'Save collection' }));
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe('Failed to export collection')
    );
  });

  it('turns a thrown export into a toast and an inline error', async () => {
    h.exportFiles.mockRejectedValueOnce(new Error('disk full'));
    render(<CollectionDirectoryPicker open mode="save" collectionId="c1" onOpenChange={vi.fn()} />);
    enterFolder('/tmp/out');
    fireEvent.click(screen.getByRole('button', { name: 'Save collection' }));
    const expected = 'Could not save the collection: disk full';
    expect((await screen.findByRole('alert')).textContent).toBe(expected);
    expect(h.toastError).toHaveBeenCalledWith(expected);

    h.exportFiles.mockRejectedValueOnce('plain');
    fireEvent.click(screen.getByRole('button', { name: 'Save collection' }));
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe('Could not save the collection: plain')
    );
  });

  it('uses the bucket message only for an s3 channel refusal', async () => {
    h.exportFiles.mockRejectedValueOnce(new SyncChannelInUseError('s3'));
    render(<CollectionDirectoryPicker open mode="save" collectionId="c1" onOpenChange={vi.fn()} />);
    enterFolder('/tmp/out');
    fireEvent.click(screen.getByRole('button', { name: 'Save collection' }));
    expect((await screen.findByRole('alert')).textContent).toBe(BUCKET_BOUND_EXPORT_MESSAGE);

    h.exportFiles.mockRejectedValueOnce(new SyncChannelInUseError('folder'));
    fireEvent.click(screen.getByRole('button', { name: 'Save collection' }));
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toMatch(/^Could not save the collection: /)
    );
  });
});

describe('clone mode', () => {
  const fill = () => {
    enterFolder('/tmp/parent');
    fireEvent.change(screen.getByLabelText('Remote URL'), {
      target: { value: 'https://git.example/ws.git' },
    });
    fireEvent.change(screen.getByLabelText('New folder name'), { target: { value: ' ws ' } });
  };

  it('keeps Clone disabled until the remote and the name are filled', () => {
    render(<CollectionDirectoryPicker open mode="clone" onOpenChange={vi.fn()} />);
    enterFolder('/tmp/parent');
    expect(screen.getByRole('button', { name: 'Clone and open' })).toBeDisabled();
    fill();
    expect(screen.getByRole('button', { name: 'Clone and open' })).not.toBeDisabled();
  });

  it('needs git from the desktop app', async () => {
    render(<CollectionDirectoryPicker open mode="clone" onOpenChange={vi.fn()} />);
    fill();
    fireEvent.click(screen.getByRole('button', { name: 'Clone and open' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Git is only available in the desktop app'
    );
  });

  it('clones, validates by loading, and opens', async () => {
    const clone = vi.fn(async () => ({ ok: true, workspace: { directoryPath: '/tmp/parent/ws' } }));
    (window as { electron?: unknown }).electron = { git: { clone } };
    h.load.mockResolvedValueOnce({ success: true, collection: { id: 'cloned' } });
    const onSuccess = vi.fn();
    render(
      <CollectionDirectoryPicker open mode="clone" onOpenChange={vi.fn()} onSuccess={onSuccess} />
    );
    fill();
    fireEvent.click(screen.getByRole('button', { name: 'Clone and open' }));
    await waitFor(() => expect(onSuccess).toHaveBeenCalledWith('cloned'));
    expect(clone).toHaveBeenCalledWith('/tmp/parent', 'https://git.example/ws.git', 'ws');
    expect(h.load).toHaveBeenCalledWith('/tmp/parent/ws');
  });

  it('shows clone and load failures', async () => {
    const clone = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, error: 'Authentication failed' })
      .mockResolvedValue({ ok: true, workspace: { directoryPath: '/tmp/parent/ws' } });
    (window as { electron?: unknown }).electron = { git: { clone } };
    render(<CollectionDirectoryPicker open mode="clone" onOpenChange={vi.fn()} />);
    fill();
    fireEvent.click(screen.getByRole('button', { name: 'Clone and open' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Authentication failed');

    h.load.mockResolvedValueOnce({ success: false, error: 'Not an OpenCollection workspace' });
    fireEvent.click(screen.getByRole('button', { name: 'Clone and open' }));
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe('Not an OpenCollection workspace')
    );

    h.load.mockResolvedValueOnce({ success: false });
    fireEvent.click(screen.getByRole('button', { name: 'Clone and open' }));
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe(
        'The cloned collection could not be opened'
      )
    );
  });

  it('closing the dialog resets the form', async () => {
    const onOpenChange = vi.fn();
    render(<CollectionDirectoryPicker open mode="clone" onOpenChange={onOpenChange} />);
    fill();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect((folder() as HTMLInputElement).value).toBe('');
  });
});
