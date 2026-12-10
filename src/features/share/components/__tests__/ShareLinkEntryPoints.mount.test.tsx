import { act, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ allowed: true }));
vi.mock('@/store/lib/collectionSyncAllowed', () => ({
  useCollectionSyncAllowed: () => h.allowed,
}));
vi.mock('@/store/useShareLinksStore', () => ({ useShareLinksStore: () => undefined }));
vi.mock('@/components/ui/dropdown-menu', () => ({
  DropdownMenuItem: ({ children, onClick }: { children: ReactNode; onClick: () => void }) => (
    <button type="button" onClick={onClick}>
      {children}
    </button>
  ),
}));
vi.mock('../ShareLinkDialog', () => ({
  ShareLinkDialog: ({
    collection,
    onClose,
  }: {
    collection: { name: string } | null;
    onClose: () => void;
  }) => (
    <div data-testid="share-dialog">
      {collection ? collection.name : 'closed'}
      <button type="button" onClick={onClose}>
        close dialog
      </button>
    </div>
  ),
}));

import { useCollectionStore } from '@/store/useCollectionStore';
import type { Collection } from '@/types';
import { SHARE_COLLECTION_EVENT } from '../../lib/shareEvents';
import { ShareCollectionMenuItem, ShareLinkDialogHost } from '../ShareLinkEntryPoints';

beforeEach(() => {
  h.allowed = true;
  useCollectionStore.setState({
    collections: [{ id: 'c1', name: 'Team API', items: [] } as unknown as Collection],
  });
});

describe('ShareCollectionMenuItem', () => {
  it('renders nothing when sharing is not allowed', () => {
    h.allowed = false;
    const { container } = render(<ShareCollectionMenuItem collectionId="c1" />);
    expect(container).toBeEmptyDOMElement();
  });

  it('asks the host to share its collection', () => {
    const listener = vi.fn();
    window.addEventListener(SHARE_COLLECTION_EVENT, listener);
    render(<ShareCollectionMenuItem collectionId="c1" />);
    fireEvent.click(screen.getByRole('button', { name: /Share link/ }));
    expect((listener.mock.calls[0]?.[0] as CustomEvent).detail).toBe('c1');
    window.removeEventListener(SHARE_COLLECTION_EVENT, listener);
  });
});

describe('ShareLinkDialogHost', () => {
  const ask = (id: string) =>
    act(() => {
      window.dispatchEvent(new CustomEvent(SHARE_COLLECTION_EVENT, { detail: id }));
    });

  it('mounts nothing before the first request, then the dialog for the asked collection', async () => {
    const { container, unmount } = render(<ShareLinkDialogHost />);
    expect(container).toBeEmptyDOMElement();
    ask('c1');
    expect(await screen.findByTestId('share-dialog')).toHaveTextContent('Team API');
    fireEvent.click(screen.getByRole('button', { name: 'close dialog' }));
    // Stays mounted after closing, so the close can animate.
    expect(screen.getByTestId('share-dialog')).toHaveTextContent('closed');
    ask('missing');
    expect(screen.getByTestId('share-dialog')).toHaveTextContent('closed');
    unmount();
  });

  it('stops listening once unmounted', () => {
    const remove = vi.spyOn(window, 'removeEventListener');
    const { unmount } = render(<ShareLinkDialogHost />);
    unmount();
    expect(remove).toHaveBeenCalledWith(SHARE_COLLECTION_EVENT, expect.any(Function));
    remove.mockRestore();
  });
});
