import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCollectionStore } from '@/store/useCollectionStore';
import ImportDialog from '../ImportDialog';

const spec = (paths: object) =>
  JSON.stringify({
    openapi: '3.0.0',
    info: { title: 'Shop' },
    servers: [{ url: 'https://api.shop.test' }],
    paths,
  });
const LIST = { summary: 'List orders' };
const V1 = spec({ '/orders': { get: LIST } });
const V2 = spec({ '/orders': { get: LIST, post: { summary: 'Create order' } } });

const collections = () => useCollectionStore.getState().collections;

async function stage(text: string) {
  const user = userEvent.setup();
  const onOpenChange = vi.fn();
  const view = render(<ImportDialog open onOpenChange={onOpenChange} />);
  await user.click(screen.getByRole('button', { name: /^OpenAPI/ }));
  await user.click(screen.getByRole('button', { name: /paste the file contents/i }));
  fireEvent.change(screen.getByLabelText('Paste import content'), { target: { value: text } });
  await user.click(screen.getByRole('button', { name: /preview pasted openapi/i }));
  await screen.findByRole('region', { name: 'Import preview' });
  return { user, onOpenChange, view };
}

async function importFirst() {
  const { user, view } = await stage(V1);
  expect(screen.queryByRole('radio')).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Confirm import' }));
  await waitFor(() => expect(collections()).toHaveLength(1));
  view.unmount();
}

describe('importing a spec again', () => {
  beforeEach(() => {
    vi.spyOn(toast, 'success').mockReturnValue('');
    useCollectionStore.setState({ collections: [], activeCollectionId: null });
  });
  afterEach(() => vi.restoreAllMocks());

  it('shows what Update does, changes nothing before it is confirmed, then closes', async () => {
    await importFirst();
    const before = collections()[0];
    const { user, onOpenChange } = await stage(V2);
    expect(screen.getByRole('radio', { name: /Keep both/ })).toBeChecked();

    await user.click(screen.getByRole('radio', { name: 'Update "Shop", keep your edits' }));
    expect(screen.getByRole('status')).toHaveTextContent('This adds 1 request');
    expect(collections()[0]).toBe(before);

    await user.click(screen.getByRole('button', { name: 'Update collection' }));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(collections()).toHaveLength(1);
    expect(collections()[0]).toMatchObject({
      id: before?.id,
      items: [{}, { name: 'Create order' }],
    });
    expect(toast.success).toHaveBeenCalledWith('Updated "Shop"', expect.anything());
  });

  it('offers Update for a renamed collection, and no Replace', async () => {
    await importFirst();
    useCollectionStore.getState().updateCollection(collections()[0]?.id ?? '', { name: 'Mine' });
    const { user } = await stage(V1);
    expect(screen.getByText('You imported this spec before')).toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: /Replace/ })).toBeNull();
    expect(screen.getByRole('radio', { name: 'Import as a new collection' })).toBeChecked();
    await user.click(screen.getByRole('radio', { name: 'Update "Mine", keep your edits' }));
    expect(screen.getByRole('status')).toHaveTextContent('Nothing to change');
  });

  it('lists what stays, and says when there is no copy of the earlier spec', async () => {
    await importFirst();
    const [first] = collections();
    if (!first) throw new Error('not imported');
    const { openapiImport: _copy, ...older } = first;
    useCollectionStore.setState({ collections: [first, { ...older, id: 'older', name: 'Shop' }] });
    const { user } = await stage(spec({ '/ping': { get: { summary: 'Ping' } } }));
    const [updateFirst, updateOlder] = screen.getAllByRole('radio', { name: /^Update/ });
    await user.click(updateFirst as HTMLElement);
    expect(screen.getByRole('status')).toHaveTextContent(
      'This adds 1 requestKept, but not in this spec: "List orders"'
    );
    await user.click(updateOlder as HTMLElement);
    expect(screen.getByRole('status')).toHaveTextContent('Restura has no copy of the spec');
  });
});
