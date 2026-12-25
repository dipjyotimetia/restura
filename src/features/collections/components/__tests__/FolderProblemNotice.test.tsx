import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  select: vi.fn(async (): Promise<string | null> => '/new/shop'),
  relink: vi.fn(async (_id: string, _dir: string): Promise<string | null> => null),
  error: vi.fn(),
}));
vi.mock('sonner', () => ({ toast: { error: h.error, warning: vi.fn(), success: vi.fn() } }));
vi.mock('@/store/lib/fileCollectionShell', () => ({ selectCollectionDirectory: h.select }));
vi.mock('@/store/lib/relinkFolder', () => ({ relinkFolder: h.relink }));

import type { ConflictState } from '@/store/lib/conflictState';
import { useFileCollectionStore } from '@/store/useFileCollectionStore';
import { FolderProblemNotice } from '../FolderProblemNotice';

const store = () => useFileCollectionStore.getState();
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const conflict: ConflictState = {
  collectionId: 'c',
  itemName: 'health.yaml',
  filePath: '/repo/shop/health.yaml',
  localModified: 1,
  externalModified: 2,
};

describe('FolderProblemNotice', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useFileCollectionStore.setState({ fileCollections: {}, conflicts: [] });
    store().registerFileCollection('c', '/repo/shop');
  });

  it('shows nothing while there is nothing to do, or the dialog is open', () => {
    store().addConflict(conflict);
    const { container } = render(<FolderProblemNotice collectionId="c" />);
    expect(container).toBeEmptyDOMElement();
  });

  it.each([
    [{}, 'Files changed on disk'],
    [{ unsavedOnly: true }, 'Changes are not in the folder'],
  ])('offers a question that was put off again', (extra, title) => {
    store().addConflict({ ...conflict, ...extra, hidden: true });
    render(<FolderProblemNotice collectionId="c" />);
    expect(screen.getByRole('group', { name: title })).toBeInTheDocument();
    click('Resolve…');
    expect(store().conflicts[0]?.hidden).toBe(false);
    expect(screen.queryByRole('group')).toBeNull();
  });

  it('helps to find a missing folder', async () => {
    store().markFolderMissing('c');
    render(<FolderProblemNotice collectionId="c" />);
    expect(screen.getByRole('group', { name: 'The folder is missing' })).toHaveTextContent(
      '/repo/shop was moved'
    );
    click('Locate…');
    await waitFor(() => expect(h.relink).toHaveBeenCalledWith('c', '/new/shop'));
    h.select.mockResolvedValueOnce(null);
    click('Locate…');
    h.relink.mockResolvedValueOnce('No collection there');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Check again' })).toBeEnabled());
    click('Check again');
    await waitFor(() => expect(h.error).toHaveBeenCalledOnce());
    expect(h.relink.mock.calls).toEqual([
      ['c', '/new/shop'],
      ['c', '/repo/shop'],
    ]);
    const unwatchDirectory = vi.fn(async () => ({ success: true }));
    vi.stubGlobal('electron', { collections: { unwatchDirectory } });
    click('Keep in the app only');
    await waitFor(() => expect(store().isFileCollection('c')).toBe(false));
    expect(unwatchDirectory).toHaveBeenCalledWith('/repo/shop');
    vi.unstubAllGlobals();
  });
});
