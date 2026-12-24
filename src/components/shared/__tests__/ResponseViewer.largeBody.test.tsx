import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useRequestStore } from '@/store/useRequestStore';
import type { Response } from '@/types';

const shown = vi.hoisted(() => ({ value: '', language: '', partial: undefined as unknown }));
const toastError = vi.hoisted(() => vi.fn());
const revealDownload = vi.hoisted(() => vi.fn());

vi.mock('@/lib/shared/lazyComponent', () => ({
  lazyComponent: () => (props: { value?: string; language?: string; partial?: boolean }) => {
    shown.value = props.value ?? '';
    shown.language = props.language ?? '';
    shown.partial = props.partial;
    return <div data-testid="body-view" />;
  },
}));
vi.mock('@/features/ai/components/AiActionsMenu', () => ({ AiActionsMenu: () => null }));
vi.mock('sonner', () => ({ toast: { error: toastError, info: vi.fn(), success: vi.fn() } }));
vi.mock('@/lib/shared/platform', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isElectron: () => true,
  getElectronAPI: () => ({ http: { revealDownload } }),
}));

import ResponseViewer from '../ResponseViewer';

const MB = 1024 * 1024;

function show(extra: Partial<Response>) {
  const body = extra.body ?? '';
  const response: Response = {
    id: 'response-1',
    requestId: 'r',
    status: 200,
    statusText: 'OK',
    headers: { 'content-type': 'application/json' },
    size: body.length,
    time: 5,
    timestamp: 1,
    ...extra,
    body,
  };
  useRequestStore.setState({
    tabs: [
      {
        id: 'tab',
        isDirty: false,
        response,
        request: {
          id: 'r',
          name: 'Report',
          type: 'http',
          method: 'GET',
          url: 'https://example.test/report',
          headers: [],
          params: [],
          body: { type: 'none' },
          auth: { type: 'none' },
        },
      },
    ],
    activeTabId: 'tab',
    isLoading: false,
  });
  return render(<ResponseViewer />);
}

const rows = (mb: number) => `[${'{"id":1},\n'.repeat((mb * MB) / 10)}0]`;

describe('ResponseViewer and large bodies', () => {
  beforeEach(() => {
    shown.value = '';
    toastError.mockReset();
    revealDownload.mockReset();
  });

  it('shows the start of a very large body, and all of it on request', () => {
    const body = rows(11);
    show({ body });
    expect(shown.value.length).toBeLessThan(3 * MB);
    expect(body.startsWith(shown.value)).toBe(true);
    expect(shown.value.endsWith('},')).toBe(true); // cut after a line
    expect(screen.getByText(/showing only the first 2 MB/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show all' }));
    expect(shown.value).toBe(body);
    // Formatting would parse all of it at once, so it is not offered here.
    expect(screen.getByText(/shown unformatted/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Format anyway' })).toBeNull();
  });

  it('copies the whole body, not the part on screen', async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    const body = rows(11);
    show({ body });
    fireEvent.click(screen.getByRole('button', { name: 'Copy response body' }));
    expect(writeText).toHaveBeenCalledWith(body);
    vi.unstubAllGlobals();
  });

  it('offers a file, not the editor, for one endless line', () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    URL.createObjectURL = vi.fn(() => 'blob:x');
    URL.revokeObjectURL = vi.fn();
    show({ body: `[${'{"id":1},'.repeat((11 * MB) / 9)}0]` });
    expect(shown.value).toHaveLength(256 * 1024);
    expect(screen.queryByRole('button', { name: 'Show all' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save all to a file' }));
    expect(click).toHaveBeenCalledOnce();
    click.mockRestore();
  });

  it('formats a body of moderate size on request', () => {
    show({ body: `[${'{"id":1},'.repeat((2 * MB) / 9)}0]` });
    expect(shown.value.startsWith('[{')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Format anyway' }));
    expect(shown.value.startsWith('[\n')).toBe(true);
  });

  it('turns colours off for large text, and marks a CSV table as partial', () => {
    const first = show({
      headers: { 'content-type': 'text/plain' },
      body: 'word\n'.repeat(MB / 2),
    });
    expect(screen.getByText(/syntax highlighting is off/)).toBeInTheDocument();
    expect(shown.language).toBe('plaintext');
    first.unmount();
    show({ headers: { 'content-type': 'text/csv' }, body: 'a,b\n'.repeat(3 * MB) });
    expect(shown.partial).toBe(true);
  });
});

describe('ResponseViewer after Send and download', () => {
  const download = {
    state: 'saved',
    requestId: 'q',
    path: '/home/me/report.zip',
    fileName: 'report.zip',
    pausedMs: 0,
  } as const;

  it('says where the file is and shows it in its folder', async () => {
    revealDownload.mockResolvedValueOnce({ ok: true });
    show({ size: 3 * MB, download: { ...download, scriptsSkipped: true } });
    expect(screen.getByText('Saved to a file: report.zip (3 MB).')).toBeInTheDocument();
    expect(screen.getByText('/home/me/report.zip')).toBeInTheDocument();
    expect(screen.getByText(/did not run: they need the body/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Copy response body' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show in folder' }));
    expect(revealDownload).toHaveBeenCalledWith({ requestId: 'q' });

    revealDownload.mockResolvedValueOnce({ ok: false, error: 'The file was moved or deleted.' });
    fireEvent.click(screen.getByRole('button', { name: 'Show in folder' }));
    await vi.waitFor(() =>
      expect(toastError).toHaveBeenCalledWith('The file was moved or deleted.')
    );
  });

  it('says that nothing was saved when the dialog was closed', () => {
    show({ size: 0, download: { state: 'dismissed', requestId: 'q', pausedMs: 0 } });
    expect(screen.getByText('Not saved: the save dialog was closed.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Show in folder' })).toBeNull();
  });
});
