import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DisconnectedBindingsCleanup } from '../DisconnectedBindingsCleanup';
import { SyncBootstrap } from '../SyncBootstrap';

const calls = vi.hoisted(() => ({ hydrate: 0, removed: [] as string[][] }));
vi.mock('../s3SyncService', () => ({
  hydrateSyncBindings: async () => {
    calls.hydrate++;
  },
  findDisconnectedBindings: async () => [
    { collectionId: 'col-gone', bucket: 'team-bucket', prefix: 'restura' },
  ],
  removeDisconnectedBindings: async (ids: string[]) => {
    calls.removed.push(ids);
    return ids;
  },
}));
const enabled = vi.hoisted(() => ({ value: true }));
vi.mock('../useCollectionSyncEnabled', () => ({
  useCollectionSyncEnabled: () => enabled.value,
}));

describe('bucket sync app-level wiring (round 6)', () => {
  beforeEach(() => {
    calls.hydrate = 0;
    calls.removed = [];
  });

  it('hydrates once at app level when sync is enabled, not per tab mount', async () => {
    const first = render(<SyncBootstrap />);
    first.unmount();
    render(<SyncBootstrap />);
    await waitFor(() => expect(calls.hydrate).toBe(1));
  });

  it('lists disconnected bindings and removes them only after confirmation', async () => {
    render(<DisconnectedBindingsCleanup />);
    fireEvent.click(screen.getByRole('button', { name: 'Remove disconnected sync bindings…' }));
    expect(await screen.findByText(/team-bucket\/restura \(col-gone\)/)).toBeInTheDocument();
    expect(calls.removed).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Remove 1 binding' }));
    await waitFor(() => expect(calls.removed).toEqual([['col-gone']]));
  });
});
