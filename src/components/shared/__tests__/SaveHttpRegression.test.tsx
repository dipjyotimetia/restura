// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { toast } from 'sonner';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { markRegressionCapture, requestNamePath } from '@/features/http/lib/regressionCapture';
import type { CollectionItem } from '@/types';
import { SaveHttpRegression } from '../SaveHttpRegression';

const model = vi.hoisted(() => ({
  activeTabId: 'tab',
  response: 'resp',
  save: vi.fn(),
}));

vi.mock('@/store/useRequestStore', () => ({
  useRequestStore: {
    getState: () => ({
      activeTabId: model.activeTabId,
      tabs: [{ id: 'tab', savedRequestId: 'req', response: { id: model.response } }],
    }),
  },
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
