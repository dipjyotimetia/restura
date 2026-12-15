// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { toast } from 'sonner';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  getRegressionCapture,
  markRegressionCapture,
  requestNamePath,
} from '@/features/http/lib/regressionCapture';
import type { CollectionItem, Response } from '@/types';
import { HttpResponseRegressionActions, SaveHttpRegression } from '../SaveHttpRegression';

const model = vi.hoisted(() => ({
  activeTabId: 'tab',
  response: 'resp',
  loading: false,
  tabId: 'tab' as string | undefined,
  save: vi.fn(),
}));

vi.mock('@/store/useRequestStore', () => ({
  useRequestStore: Object.assign(
    (pick: (state: { isLoading: boolean }) => unknown) => pick({ isLoading: model.loading }),
    {
      getState: () => ({
        activeTabId: model.activeTabId,
        tabs: [{ id: 'tab', savedRequestId: 'req', response: { id: model.response } }],
      }),
    }
  ),
}));
vi.mock('@/store/selectors', () => ({
  useActiveTabField: (pick: (tab: { id: string } | undefined) => unknown) =>
    pick(model.tabId ? { id: model.tabId } : undefined),
}));
vi.mock('@/components/shared/CompareWithPrevious', () => ({
  ActiveCompareWithPrevious: () => null,
}));
vi.mock('@/store/useFileCollectionStore', () => {
  const state = { fileCollections: { col: { directoryPath: '/pilot/collection' } } };
  return {
    useFileCollectionStore: Object.assign((pick: (value: typeof state) => unknown) => pick(state), {
      getState: () => state,
    }),
  };
});
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

const request = (id: string, name: string) => ({ id, name, type: 'request' }) as CollectionItem;
const folder = (name: string, items: CollectionItem[]) =>
  ({ id: `f-${name}`, name, type: 'folder', items }) as CollectionItem;
const items = [folder('Orders', [request('req', 'Read order'), request('other', 'List')])];
const response = { id: 'resp', status: 500, regressionToken: 'main-observation' };

function openPreview(expected = '200') {
  render(<SaveHttpRegression tabId="tab" responseId="resp" />);
  fireEvent.click(screen.getByRole('button', { name: 'Save as Regression' }));
  fireEvent.change(screen.getByLabelText('Expected HTTP status'), { target: { value: expected } });
}

beforeEach(() => {
  model.activeTabId = 'tab';
  model.response = 'resp';
  model.loading = false;
  model.tabId = 'tab';
  model.save.mockReset().mockResolvedValue({ ok: true, outcome: 'written', file: 'case.json' });
  vi.mocked(toast.error).mockReset();
  vi.mocked(toast.success).mockReset();
  vi.stubGlobal('electron', { fs: { saveHttpRegression: model.save } });
  markRegressionCapture('tab', 'req', { id: 'col', items }, response);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test('requires explicit preview and sends only the selected status pair and request path', async () => {
  render(<SaveHttpRegression tabId="tab" responseId="resp" />);
  fireEvent.click(screen.getByRole('button', { name: 'Save as Regression' }));
  expect(screen.getByText(/Observed HTTP status: 500/)).toBeTruthy();
  expect(screen.getByText('Request: Orders / Read order')).toBeTruthy();
  expect(model.save).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('Expected HTTP status'), { target: { value: '200' } });
  fireEvent.click(screen.getByRole('button', { name: 'Write regression case' }));
  await waitFor(() =>
    expect(model.save).toHaveBeenCalledExactlyOnceWith({
      collectionDirectory: '/pilot/collection',
      requestPath: ['Orders', 'Read order'],
      token: 'main-observation',
      expectedStatus: 200,
    })
  );
  await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Saved case.json'));
});

test('a replaced response cannot be exported from a stale preview', () => {
  openPreview();
  model.response = 'new';
  fireEvent.click(screen.getByRole('button', { name: 'Write regression case' }));
  expect(model.save).not.toHaveBeenCalled();
});

test('switching to another tab before writing refuses the stale preview', () => {
  openPreview();
  model.activeTabId = 'other-tab';
  fireEvent.click(screen.getByRole('button', { name: 'Write regression case' }));
  expect(model.save).not.toHaveBeenCalled();
  expect(toast.error).toHaveBeenCalledWith('Response changed. Open a new regression preview.');
});

test('explains a refusal from main and stays quiet on cancel', async () => {
  model.save.mockResolvedValueOnce({ ok: false, reason: 'not-a-repository' });
  openPreview();
  fireEvent.click(screen.getByRole('button', { name: 'Write regression case' }));
  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith('This collection is not inside a Git repository.')
  );
  model.save.mockResolvedValueOnce({ ok: false, reason: 'cancelled' });
  fireEvent.click(screen.getByRole('button', { name: 'Write regression case' }));
  await waitFor(() => expect(model.save).toHaveBeenCalledTimes(2));
  expect(toast.error).toHaveBeenCalledTimes(1);
});

test('offers no save for a request whose folder and name another request shares', () => {
  const twins = [folder('Orders', [request('req', 'Read order'), request('b', 'Read order')])];
  markRegressionCapture('tab', 'req', { id: 'col', items: twins }, response);
  render(<SaveHttpRegression tabId="tab" responseId="resp" />);
  expect(screen.queryByRole('button', { name: 'Save as Regression' })).toBeNull();
  expect(screen.getByText(/same folder and name/)).toBeTruthy();
});

test('identifies a request by its folder and name path, not its in-memory ID', () => {
  expect(requestNamePath(items, 'req')).toEqual(['Orders', 'Read order']);
  expect(requestNamePath(items, 'missing')).toBeUndefined();
  // Same name in different folders is not ambiguous.
  const split = [folder('A', [request('x', 'Get')]), folder('B', [request('y', 'Get')])];
  expect(requestNamePath(split, 'y')).toEqual(['B', 'Get']);
  expect(requestNamePath([request('x', 'Get'), request('y', 'Get')], 'x')).toBe('ambiguous');
});

test('renders nothing without a capture for this response or a collection folder', () => {
  const { container, rerender } = render(<SaveHttpRegression tabId="tab" responseId="other" />);
  expect(container.innerHTML).toBe('');
  markRegressionCapture('tab', 'req', { id: 'no-folder', items }, response);
  rerender(<SaveHttpRegression tabId="tab" responseId="resp" />);
  expect(container.innerHTML).toBe('');
});

test('reports a duplicate as already saved and an unknown refusal as a failed write', async () => {
  model.save.mockResolvedValueOnce({ ok: true, outcome: 'duplicate', file: 'case.json' });
  openPreview();
  fireEvent.click(screen.getByRole('button', { name: 'Write regression case' }));
  await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Already saved case.json'));
  fireEvent.click(screen.getByRole('button', { name: 'Save as Regression' }));
  fireEvent.change(screen.getByLabelText('Expected HTTP status'), { target: { value: '200' } });
  model.save.mockResolvedValueOnce({ ok: false, reason: 'from-a-newer-main' });
  fireEvent.click(screen.getByRole('button', { name: 'Write regression case' }));
  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith('Could not save the regression case.')
  );
});

test('the response actions offer the save only for the active tab once loading ends', () => {
  const shown = { id: 'resp' } as Response;
  const { rerender } = render(<HttpResponseRegressionActions response={shown} />);
  expect(screen.getByRole('button', { name: 'Save as Regression' })).toBeTruthy();
  model.loading = true;
  rerender(<HttpResponseRegressionActions response={{ ...shown }} />);
  expect(screen.queryByRole('button', { name: 'Save as Regression' })).toBeNull();
  model.loading = false;
  model.tabId = undefined;
  rerender(<HttpResponseRegressionActions response={{ ...shown }} />);
  expect(screen.queryByRole('button', { name: 'Save as Regression' })).toBeNull();
});

test('a folder with no items is walked as empty, and no tab has no capture', () => {
  const empty = { id: 'f', name: 'Empty', type: 'folder' } as CollectionItem;
  expect(requestNamePath([empty, request('req', 'Get')], 'req')).toEqual(['Get']);
  expect(getRegressionCapture(undefined, 'resp')).toBeUndefined();
});

test('keeps at most 100 captures and drops the oldest tab first', () => {
  for (let i = 0; i < 100; i += 1) {
    markRegressionCapture(`cap-${i}`, 'req', { id: 'col', items }, { ...response, id: `r-${i}` });
  }
  expect(getRegressionCapture('tab', 'resp')).toBeUndefined();
  expect(getRegressionCapture('cap-0', 'r-0')).toBeDefined();
  // Replacing a tab's own capture evicts nothing.
  markRegressionCapture('cap-0', 'req', { id: 'col', items }, { ...response, id: 'r-0b' });
  expect(getRegressionCapture('cap-1', 'r-1')).toBeDefined();
  // A new tab evicts the oldest one, cap-0.
  markRegressionCapture('cap-new', 'req', { id: 'col', items }, { ...response, id: 'r-new' });
  expect(getRegressionCapture('cap-0', 'r-0b')).toBeUndefined();
  expect(getRegressionCapture('cap-1', 'r-1')).toBeDefined();
  expect(getRegressionCapture('cap-new', 'r-new')).toBeDefined();
});
