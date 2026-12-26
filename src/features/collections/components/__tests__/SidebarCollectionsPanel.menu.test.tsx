import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { Tabs } from '@/components/ui/tabs';
import { TooltipProvider } from '@/components/ui/tooltip';
import { SidebarCollectionsPanel } from '../SidebarCollectionsPanel';

type Props = ComponentProps<typeof SidebarCollectionsPanel>;

function show(over: Partial<Props> = {}) {
  const props = {
    collections: [
      { id: 'c1', name: 'Payments', items: [] },
      { id: 'c2', name: 'Users', items: [] },
    ],
    collapsedCollections: new Set(),
    collapsedFolders: new Set(),
    dropTargetId: null,
    hasDraggedItem: () => false,
    isFileCollection: () => false,
    mockStatus: { running: false },
    renamingCollectionId: null,
    collectionRenameValue: '',
    collectionRenameRef: { current: null },
    searchQuery: '',
    treeActions: {},
    treeState: { selectedKeys: new Set(), collapsedFolders: new Set() },
    onStartCollectionRename: vi.fn(),
    ...over,
  } as unknown as Props;
  render(
    <TooltipProvider>
      <Tabs value="collections">
        <SidebarCollectionsPanel {...props} />
      </Tabs>
    </TooltipProvider>
  );
  return props;
}

it('offers Expand all and Collapse all, except while a search opens every match', () => {
  show();
  expect(screen.getByRole('button', { name: 'Collapse all' })).toBeInTheDocument();
  cleanup();
  show({ searchQuery: 'pay' });
  expect(screen.queryByRole('button', { name: /^(Collapse|Expand) all$/ })).toBeNull();
});

describe('collection menu', () => {
  it('opens with a right click on the collection, for that collection', async () => {
    const props = show();
    fireEvent.contextMenu(screen.getByText('Users'));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Rename' }));
    expect(props.onStartCollectionRename).toHaveBeenCalledWith('c2', 'Users');
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('leaves a right click in the rename box to the text', () => {
    show({ renamingCollectionId: 'c1', collectionRenameValue: 'Payments' });
    fireEvent.contextMenu(screen.getByRole('textbox', { name: 'Rename collection' }));
    expect(screen.queryByRole('menu')).toBeNull();
  });
});
