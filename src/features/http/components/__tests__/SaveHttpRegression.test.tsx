// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { markRegressionCapture } from '@/features/http/lib/regressionCapture';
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

beforeEach(() => {
  model.activeTabId = 'tab';
  model.response = 'resp';
  model.save.mockReset().mockResolvedValue({ fileName: 'case.json' });
  vi.stubGlobal('electron', { fs: { saveHttpRegression: model.save } });
  markRegressionCapture('tab', 'req', 'col', {
    id: 'resp',
    status: 500,
    regressionToken: 'main-observation',
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test('requires explicit preview and sends only the selected status pair', async () => {
  render(<SaveHttpRegression tabId="tab" responseId="resp" />);
  fireEvent.click(screen.getByRole('button', { name: 'Save as Regression' }));
  expect(screen.getByText(/Observed HTTP status: 500/)).toBeTruthy();
  expect(model.save).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('Expected HTTP status'), { target: { value: '200' } });
  fireEvent.click(screen.getByRole('button', { name: 'Write regression case' }));
  await waitFor(() =>
    expect(model.save).toHaveBeenCalledExactlyOnceWith({
      collectionDirectory: '/pilot/collection',
      collectionId: 'col',
      requestId: 'req',
      token: 'main-observation',
      expectedStatus: 200,
    })
  );
});

test('a replaced response cannot be exported from a stale preview', () => {
  render(<SaveHttpRegression tabId="tab" responseId="resp" />);
  fireEvent.click(screen.getByRole('button', { name: 'Save as Regression' }));
  fireEvent.change(screen.getByLabelText('Expected HTTP status'), { target: { value: '200' } });
  model.response = 'new';
  fireEvent.click(screen.getByRole('button', { name: 'Write regression case' }));
  expect(model.save).not.toHaveBeenCalled();
});
