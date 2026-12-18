import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { toast } from 'sonner';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import { useGlobalsStore } from '@/store/useGlobalsStore';
import { useHistoryStore } from '@/store/useHistoryStore';
import { useAiLabStore } from '../../store/useAiLabStore';
import { ImportFromHistoryDialog } from '../ImportFromHistoryDialog';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), info: vi.fn(), error: vi.fn() } }));

const http = (id: string, url: string, headers: unknown[] = []) => ({
  id,
  type: 'http',
  name: id,
  method: 'POST',
  url,
  headers,
  params: [],
  body: { type: 'none' },
  auth: { type: 'none' },
});

const TOKEN = 'tok-0123456789abcdef';

beforeEach(() => {
  vi.mocked(toast.success).mockClear();
  vi.mocked(toast.info).mockClear();
  useAiLabStore.setState({ datasets: {} });
  vi.spyOn(useHistoryStore.getState(), 'getHttpHistory').mockReturnValue([
    { id: 'h1', request: http('h1', 'https://api.example.com/a'), timestamp: 1 } as never,
    { id: 'h2', request: { type: 'grpc' }, timestamp: 2 } as never,
  ]);
  useGlobalsStore.setState({ vars: { token: TOKEN } } as never);
  useEnvironmentStore.setState({
    environments: [{ id: 'e', name: 'dev', variables: [{ key: 'k', value: 'env-secret-value' }] }],
  } as never);
  useCollectionStore.setState({
    collections: [
      {
        id: 'c',
        name: 'Shop',
        variables: [{ key: 'v', value: 'collection-secret' }],
        items: [
          {
            id: 'f',
            type: 'folder',
            name: 'Orders',
            variables: [{ key: 'fv', value: 'folder-secret' }],
            items: [
              {
                id: 'r1',
                type: 'request',
                name: '',
                request: http('r1', 'https://api.example.com/orders', [
                  { key: 'X-Token', value: TOKEN, enabled: true },
                ]),
              },
              { id: 'r2', type: 'request', name: 'Socket', request: { type: 'websocket' } },
            ],
          },
        ],
      },
    ],
  } as never);
});

function openDialog(onCreated = vi.fn()) {
  render(<ImportFromHistoryDialog onCreated={onCreated} />);
  fireEvent.click(screen.getByRole('button', { name: /from history/i }));
  return onCreated;
}

describe('ImportFromHistoryDialog', () => {
  it('lists HTTP requests from history and nested collection folders only', () => {
    openDialog();
    const boxes = screen.getAllByRole('checkbox');
    expect(boxes).toHaveLength(2);
    expect(screen.getByText('POST https://api.example.com/a')).toBeTruthy();
    expect(screen.getByText('POST https://api.example.com/orders')).toBeTruthy();
    expect(screen.getByText('history')).toBeTruthy();
    expect(screen.getByText('collection')).toBeTruthy();
  });

  it('shows what will be redacted, goes back, and saves a named dataset', () => {
    const onCreated = openDialog();
    const review = screen.getByRole('button', { name: /review redactions/i });
    expect(review.hasAttribute('disabled')).toBe(true);
    const [first, second] = screen.getAllByRole('checkbox');
    if (!first || !second) throw new Error('missing checkboxes');
    fireEvent.click(first);
    fireEvent.click(first);
    fireEvent.click(second);
    fireEvent.click(review);
    const preview = screen.getByLabelText('Redaction preview');
    expect(within(preview).getByText('POST https://api.example.com/orders')).toBeTruthy();
    expect(preview.textContent).not.toContain('Nothing needed redacting');

    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    fireEvent.change(screen.getByLabelText('Dataset name'), { target: { value: '  ' } });
    fireEvent.click(screen.getByRole('button', { name: /review redactions/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Save 1 case' }));

    const [dataset] = Object.values(useAiLabStore.getState().datasets);
    expect(dataset?.name).toBe('Imported dataset');
    expect(dataset?.cases).toHaveLength(1);
    expect(JSON.stringify(dataset?.cases)).not.toContain(TOKEN);
    expect(onCreated).toHaveBeenCalledWith(dataset?.id);
    expect(toast.success).toHaveBeenCalledWith('Imported 1 case');
  });

  it('says when nothing needed redacting, and cancels', () => {
    openDialog();
    fireEvent.click(screen.getAllByRole('checkbox')[0] as HTMLElement);
    fireEvent.click(screen.getByRole('button', { name: /review redactions/i }));
    expect(screen.getByText('Nothing needed redacting in the selected requests.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByText('Dataset name')).toBeNull();
  });

  it('says so when every request is already a regression case', () => {
    openDialog();
    fireEvent.click(screen.getAllByRole('checkbox')[0] as HTMLElement);
    fireEvent.click(screen.getByRole('button', { name: /review redactions/i }));
    fireEvent.click(screen.getByRole('button', { name: /add to regression cases/i }));
    expect(toast.success).toHaveBeenCalled();

    cleanup();
    openDialog();
    fireEvent.click(screen.getAllByRole('checkbox')[0] as HTMLElement);
    fireEvent.click(screen.getByRole('button', { name: /review redactions/i }));
    fireEvent.click(screen.getByRole('button', { name: /add to regression cases/i }));
    expect(toast.info).toHaveBeenCalledWith('These requests are already in Regression cases.');
  });

  it('shows an empty state with nothing saved', () => {
    vi.spyOn(useHistoryStore.getState(), 'getHttpHistory').mockReturnValue([]);
    useCollectionStore.setState({ collections: [] } as never);
    openDialog();
    expect(
      screen.getByText('No saved HTTP requests found in history or collections.')
    ).toBeTruthy();
  });

  it('clips long redacted values in the preview and closes on Escape', () => {
    const long = `Bearer ${'x'.repeat(200)}`;
    vi.spyOn(useHistoryStore.getState(), 'getHttpHistory').mockReturnValue([
      {
        id: 'h9',
        request: http('h9', 'https://api.example.com/long', [
          { key: 'Authorization', value: long, enabled: true },
        ]),
        timestamp: 1,
      } as never,
    ]);
    useCollectionStore.setState({ collections: [] } as never);
    openDialog();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: /review redactions/i }));
    const preview = screen.getByLabelText('Redaction preview');
    expect(preview.textContent).toContain('…');
    expect(preview.textContent).not.toContain(long);
    fireEvent.keyDown(preview, { key: 'Escape' });
    expect(screen.queryByLabelText('Redaction preview')).toBeNull();
  });
});
