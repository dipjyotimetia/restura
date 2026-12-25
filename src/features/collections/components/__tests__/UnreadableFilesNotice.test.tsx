import { CONFLICT_REASON, type UnreadableFile } from '@shared/opencollection/unreadable-files';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CollectionItem } from '@/types';

const h = vi.hoisted(() => ({
  error: vi.fn(),
  reveal: vi.fn(),
  reopen: vi.fn(),
}));
vi.mock('sonner', () => ({ toast: { error: h.error, warning: vi.fn(), success: vi.fn() } }));
vi.mock('@/store/useFileCollectionStore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/store/useFileCollectionStore')>()),
  openCollectionFromDirectory: h.reopen,
}));

vi.mock('@/store/lib/fileCollectionShell', () => ({ revealCollectionFile: h.reveal }));

import { useCollectionStore } from '@/store/useCollectionStore';
import { useFileCollectionStore } from '@/store/useFileCollectionStore';
import { UnreadableFilesNotice } from '../UnreadableFilesNotice';

const yaml = (path: string): UnreadableFile => ({ path, kind: 'yaml', line: 4, reason: 'bad' });

function show(unreadableFiles: UnreadableFile[], itemFiles = {}, onGit?: () => void) {
  useFileCollectionStore.getState().registerFileCollection('c', '/repo/shop');
  useFileCollectionStore.getState().setFolderStatus('c', { unreadableFiles, itemFiles });
  return render(<UnreadableFilesNotice collectionId="c" {...(onGit ? { onGit } : {})} />);
}

describe('UnreadableFilesNotice', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const items = [
      {
        id: 'f',
        name: 'Users',
        type: 'folder',
        items: [{ id: 'r', name: 'Get', type: 'request' }],
      },
    ] as CollectionItem[];
    useCollectionStore.setState({ collections: [{ id: 'c', name: 'Shop', items }] });
    useFileCollectionStore.setState({ fileCollections: {} });
  });

  it('shows nothing while every file can be read, or without a folder', () => {
    render(<UnreadableFilesNotice collectionId="c" />);
    show([]);
    expect(screen.queryByRole('group')).toBeNull();
  });

  it('names each file, the line and the reason, and what the app still shows', () => {
    show(
      [
        yaml('users/get.yaml'),
        { path: 'users/_folder.yaml', kind: 'schema', reason: 'info: missing' },
        { path: 'closed.yaml', kind: 'io', reason: 'permission denied' },
      ],
      { r: 'users/get.yaml', f: 'users/_folder.yaml' }
    );
    const notice = screen.getByRole('group', { name: '3 files could not be read' });
    expect(notice).toHaveTextContent('users/get.yamlLine 4: bad. "Get" is shown as it was before.');
    expect(notice).toHaveTextContent('info: missing. Changes in "Users" stay in the app');
    expect(notice).toHaveTextContent('closed.yamlPermission denied.');
  });

  it('shows a file in its folder, and says when it cannot', async () => {
    show([yaml('get.yaml')]);
    h.reveal.mockResolvedValueOnce({ success: true });
    const button = screen.getByRole('button', { name: 'Show get.yaml in its folder' });
    fireEvent.click(button);
    expect(h.reveal).toHaveBeenCalledWith('c', 'get.yaml');
    h.reveal.mockResolvedValueOnce({ success: false, error: 'gone' });
    fireEvent.click(button);
    await waitFor(() =>
      expect(h.error).toHaveBeenCalledExactlyOnceWith('Could not show get.yaml', {
        description: 'gone',
      })
    );
  });

  it('checks the folder again on request', async () => {
    show([yaml('get.yaml')]);
    const button = screen.getByRole('button', { name: 'Check the files again' });
    h.reopen.mockResolvedValueOnce({ success: true });
    fireEvent.click(button);
    expect(h.reopen).toHaveBeenCalledWith('/repo/shop');
    await waitFor(() => expect(button).toBeEnabled());
    h.reopen.mockResolvedValueOnce({ success: false, error: 'no root' });
    fireEvent.click(button);
    await waitFor(() => expect(h.error).toHaveBeenCalledOnce());
  });

  it('leads to the Git dialog when a merge left the markers, and only then', () => {
    const onGit = vi.fn();
    show([yaml('get.yaml')], {}, onGit).unmount();
    expect(screen.queryByRole('button', { name: 'Resolve in Git…' })).toBeNull();
    show([{ ...yaml('get.yaml'), reason: CONFLICT_REASON }], {}, onGit);
    fireEvent.click(screen.getByRole('button', { name: 'Resolve in Git…' }));
    expect(onGit).toHaveBeenCalledOnce();
  });

  it('keeps a long list short', () => {
    show(['a', 'b', 'c', 'd', 'e'].map((name) => yaml(`${name}.yaml`)));
    expect(screen.queryByText('e.yaml')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show 2 more' }));
    expect(screen.getByText('e.yaml')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Show fewer' }));
    expect(screen.queryByText('e.yaml')).toBeNull();
  });
});
