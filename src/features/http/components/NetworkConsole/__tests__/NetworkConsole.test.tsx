import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readUrlChoice, writeUrlChoice } from '@/hooks/useUrlChoice';
import { useConsoleStore } from '@/store/useConsoleStore';
import { useRequestStore } from '@/store/useRequestStore';
import { emitStreamEvent, useStreamTimelineStore } from '@/store/useStreamTimelineStore';
import NetworkConsole from '..';
import { ConsoleBusy } from '../ConsoleEmpty';
import { entry } from './entry';

const desktop = vi.hoisted(() => ({
  on: false,
  getHistory: vi.fn(),
  clear: vi.fn(),
}));
const download = vi.hoisted(() => vi.fn());
vi.mock('@/lib/shared/platform', async (original) => ({
  ...(await original<typeof import('@/lib/shared/platform')>()),
  isElectron: () => desktop.on,
  getElectronAPI: () =>
    desktop.on ? { log: { getHistory: desktop.getHistory, clear: desktop.clear } } : undefined,
}));
vi.mock('@/lib/shared/console-export', async (original) => ({
  ...(await original<typeof import('@/lib/shared/console-export')>()),
  downloadExportFile: download,
}));
vi.mock('@/components/shared/CodeEditor', () => ({
  default: ({ value }: { value: string }) => <pre>{value}</pre>,
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const grpc = entry('grpc', {
  protocol: 'grpc',
  request: { method: 'echo.v1.Echo/Ping', url: 'https://rpc.test:443', headers: {} },
});
const openMenu = (name: string) =>
  fireEvent.keyDown(screen.getByRole('button', { name }), { key: 'Enter' });
const list = () => screen.getByRole('listbox', { name: 'Request log' });

beforeEach(() => {
  vi.clearAllMocks();
  Element.prototype.scrollIntoView = vi.fn(); // jsdom has none
  desktop.on = false;
  useStreamTimelineStore.getState().clear();
  writeUrlChoice('console', null);
  useConsoleStore.setState({
    entries: [],
    frames: [],
    selectedEntryId: null,
    isExpanded: true,
    captureEnabled: true,
    searchFilter: '',
    statusFilter: 'all',
    protocolFilter: 'all',
    runFilter: 'all',
  });
});

describe('Network tab', () => {
  it('names the method and the server of a gRPC call', () => {
    useConsoleStore.setState({ entries: [grpc] });
    render(<NetworkConsole />);
    expect(within(list()).getByText('Ping')).toBeInTheDocument();
    expect(within(list()).getByText('rpc.test/echo.v1.Echo')).toBeInTheDocument();
  });

  it('names the tool of an MCP call', () => {
    const request = { method: 'tools/call:echo', url: 'http://mcp.test/mcp', headers: {} };
    useConsoleStore.setState({ entries: [entry('mcp', { protocol: 'mcp', request })] });
    render(<NetworkConsole />);
    expect(within(list()).getByText('echo')).toBeInTheDocument();
    expect(within(list()).getByText('mcp.test')).toBeInTheDocument();
  });

  it('says how many requests a filter hides, and clears it', () => {
    useConsoleStore.setState({ entries: [entry('one'), entry('two')], searchFilter: 'url:one' });
    render(<NetworkConsole />);
    expect(screen.getByText(/Showing 1 of 2/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(within(list()).getAllByRole('option')).toHaveLength(2);
  });

  it('does not delete a selected request the filter hides', () => {
    useConsoleStore.setState({
      entries: [entry('one'), entry('two')],
      selectedEntryId: 'two',
      searchFilter: 'url:one',
    });
    render(<NetworkConsole />);
    fireEvent.keyDown(list(), { key: 'Delete' });
    expect(useConsoleStore.getState().entries).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'GET /one' }));
    fireEvent.keyDown(list(), { key: 'Delete' });
    expect(useConsoleStore.getState().entries.map((e) => e.id)).toEqual(['two']);
  });

  it('shows form fields, and the response body before its headers', async () => {
    const form = entry('form', {
      request: {
        method: 'POST',
        url: 'https://api.test/form',
        headers: {},
        bodyType: 'form-data',
        formData: [
          { name: 'note', value: 'hello' },
          { name: 'doc', value: '', fileName: 'a.pdf' },
        ],
      },
    });
    useConsoleStore.setState({ entries: [form], selectedEntryId: 'form' });
    render(<NetworkConsole />);
    const body = await screen.findByText('Body');
    const headers = screen.getByText('Headers');
    expect(body.compareDocumentPosition(headers)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Request' }));
    expect(await screen.findByText('hello')).toBeInTheDocument();
    expect(screen.getByText('a.pdf')).toBeInTheDocument();
  });

  it('refuses a HAR export with nothing in it', async () => {
    useConsoleStore.setState({ entries: [grpc] });
    render(<NetworkConsole />);
    openMenu('Export requests');
    fireEvent.click(await screen.findByText(/^HAR/));
    expect(download).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalled();
  });

  it('leaves frames out of a filtered export', async () => {
    useConsoleStore.setState({ entries: [entry('one'), entry('two')], searchFilter: 'url:one' });
    useConsoleStore.getState().addFrame({
      protocol: 'sse',
      direction: 'in',
      payload: 'tick',
      timestamp: 1,
    });
    render(<NetworkConsole />);
    openMenu('Export requests');
    const [all, filtered] = await screen.findAllByText(/^NDJSON/);
    fireEvent.click(filtered!);
    expect(download.mock.lastCall?.[0].contents).not.toContain('tick');
    openMenu('Export requests');
    expect(all).toBeDefined();
    fireEvent.click((await screen.findAllByText(/^NDJSON/))[0]!);
    expect(download.mock.lastCall?.[0].contents).toContain('tick');
  });

  it('expands an entry, and compares the two that still exist', async () => {
    useConsoleStore.setState({
      entries: [entry('one'), entry('two'), entry('three')],
      selectedEntryId: 'one',
    });
    render(<NetworkConsole />);
    fireEvent.click(screen.getByRole('button', { name: 'Open full screen' }));
    fireEvent.keyDown(await screen.findByRole('dialog'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    const boxes = () => screen.getAllByRole('checkbox', { name: 'Select for compare' });
    fireEvent.click(boxes()[0]!);
    fireEvent.click(boxes()[1]!);
    act(() => useConsoleStore.getState().removeEntry('one'));
    // "one" is gone, so ticking a third entry must keep "two" in the pair.
    fireEvent.click(boxes()[1]!);
    fireEvent.click(screen.getByRole('button', { name: /^Compare/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Compare requests' });
    expect(within(dialog).getByText('https://api.test/two')).toBeInTheDocument();
    expect(within(dialog).getByText('https://api.test/three')).toBeInTheDocument();
  });

  it('is what a link to the Disk tab falls back to outside the desktop app', () => {
    writeUrlChoice('console', 'disk');
    useConsoleStore.setState({ entries: [entry('one')] });
    render(<NetworkConsole />);
    expect(list()).toBeInTheDocument();
  });
});

describe('Messages tab', () => {
  const frame = (protocol: 'sse' | 'grpc', payload: string) =>
    useConsoleStore
      .getState()
      .addFrame({ protocol, direction: 'in', payload, connectionId: protocol, timestamp: 1 });

  it('offers a chip per protocol seen, and exports what is shown', async () => {
    writeUrlChoice('console', 'messages');
    frame('sse', 'tick');
    render(<NetworkConsole />);
    await screen.findByRole('button', { name: 'Export messages' });
    expect(screen.queryByRole('button', { name: 'SSE' })).toBeNull();
    act(() => frame('grpc', 'pong'));
    fireEvent.click(screen.getByRole('button', { name: 'gRPC' }));
    fireEvent.click(screen.getByRole('button', { name: 'Export messages' }));
    expect(download.mock.lastCall?.[0].contents).toContain('pong');
    expect(download.mock.lastCall?.[0].contents).not.toContain('tick');
    expect(screen.getAllByRole('button', { name: /^clear/i })).toHaveLength(1);
  });
});

describe('Scripts tab', () => {
  const withOutput = entry('scripted', {
    scriptLogs: [{ type: 'log', message: 'from the script', timestamp: 900 }],
    tests: [{ name: 'is ok', passed: true }],
  });

  it('counts, shows and clears the output of the selected request', () => {
    const onClear = vi.fn();
    useConsoleStore.setState({
      entries: [withOutput],
      selectedEntryId: 'scripted',
    });
    writeUrlChoice('console', 'scripts');
    render(
      <NetworkConsole
        scriptLogs={withOutput.scriptLogs ?? []}
        tests={withOutput.tests ?? []}
        onClearScripts={onClear}
      />
    );
    expect(screen.getByRole('tab', { name: /Scripts/ })).toHaveTextContent('Scripts');
    expect(screen.getByText('from the script')).toBeInTheDocument();
    expect(screen.getByText('GET https://api.test/scripted')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Clear script output' }));
    expect(onClear).toHaveBeenCalled();
    expect(screen.getByText('No script output for this request')).toBeInTheDocument();
    expect(useConsoleStore.getState().entries).toHaveLength(1);
  });
});

it("clearing a selected request's script output leaves another tab's results alone", () => {
  const onClear = vi.fn();
  useConsoleStore.setState({
    entries: [entry('one', { scriptLogs: [{ type: 'log', message: 'mine', timestamp: 1 }] })],
    selectedEntryId: 'one',
  });
  writeUrlChoice('console', 'scripts');
  render(
    <NetworkConsole
      scriptLogs={[{ type: 'log', message: 'other tab', timestamp: 2 }]}
      onClearScripts={onClear}
    />
  );
  fireEvent.click(screen.getByRole('button', { name: 'Clear script output' }));
  expect(onClear).not.toHaveBeenCalled();
  expect(screen.queryByText('mine')).toBeNull();
});

describe('Disk tab', () => {
  const line = (method: string, url: string, protocol = 'http') => ({
    ts: 5,
    method,
    url,
    status: 200,
    durationMs: 3,
    protocol,
  });

  beforeEach(() => {
    desktop.on = true;
    desktop.getHistory.mockResolvedValue([
      line('GET', 'https://a.test/x'),
      line('GET', 'https://a.test/x'),
      line('PRODUCE', 'kafka://broker/orders', 'kafka'),
    ]);
    writeUrlChoice('console', 'disk');
  });

  it('selects one line of two identical ones, and drafts HTTP lines only', async () => {
    render(<NetworkConsole />);
    const same = await screen.findAllByRole('button', { name: 'GET https://a.test/x' });
    fireEvent.click(same[0]!);
    expect(same.map((row) => row.getAttribute('aria-pressed'))).toEqual(['true', 'false']);
    expect(screen.getByRole('button', { name: /Open copy in new tab/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^PRODUCE/ }));
    expect(screen.queryByRole('button', { name: /Open copy in new tab/ })).toBeNull();
  });

  it('shows a broker session as OK unless it carries an error', async () => {
    const broker = { ...line('CONNECT', 'mqtt://ok:1883', 'mqtt'), status: 0 };
    desktop.getHistory.mockResolvedValue([
      broker,
      { ...broker, url: 'mqtt://down:1883', error: 'refused' },
      { ...line('GET', 'https://down.test/'), status: 0 },
    ]);
    render(<NetworkConsole />);
    const text = async (name: string) => (await screen.findByRole('button', { name })).textContent;
    expect(await text('CONNECT mqtt://ok:1883')).toContain('OK');
    expect(await text('CONNECT mqtt://down:1883')).toContain('Failed');
    expect(await text('GET https://down.test/')).toContain('Failed');
  });

  it('filters, and reports a failed clear', async () => {
    desktop.clear.mockRejectedValue(new Error('locked'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    render(<NetworkConsole />);
    fireEvent.change(await screen.findByLabelText('Filter disk log'), {
      target: { value: 'kafka' },
    });
    expect(screen.queryByRole('button', { name: 'GET https://a.test/x' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Clear disk log file' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Could not clear disk log'));
    expect(screen.getByRole('button', { name: /^PRODUCE/ })).toBeInTheDocument();
  });

  it('shows an entry with its error, and opens or copies it', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    desktop.getHistory.mockResolvedValue([
      { ...line('GET', 'https://down.test/x'), status: 0, error: 'refused' },
    ]);
    render(<NetworkConsole />);
    fireEvent.click(await screen.findByRole('button', { name: 'GET https://down.test/x' }));
    expect(screen.getByText('refused')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Copy URL' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('URL copied'));
    writeText.mockRejectedValue(new Error('denied'));
    fireEvent.click(screen.getByRole('button', { name: 'Copy URL' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Failed to copy'));
    fireEvent.click(screen.getByRole('button', { name: /Open copy in new tab/ }));
    const { tabs, activeTabId } = useRequestStore.getState();
    expect(tabs.find((tab) => tab.id === activeTabId)?.request.url).toBe('https://down.test/x');
  });

  it('loads older lines a page at a time, and empties on clear', async () => {
    desktop.clear.mockResolvedValue(undefined);
    desktop.getHistory.mockImplementation(async (count: number) =>
      Array.from({ length: Math.min(count, 60) }, (_, i) => line('GET', `https://a.test/${i}`))
    );
    render(<NetworkConsole />);
    fireEvent.click(await screen.findByRole('button', { name: 'Show more' }));
    await screen.findByRole('button', { name: 'GET https://a.test/59' });
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
    fireEvent.change(screen.getByLabelText('Filter disk log'), { target: { value: 'nothing' } });
    expect(screen.getByText('No matching requests')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Clear disk log file' }));
    expect(await screen.findByText('Disk log is empty')).toBeInTheDocument();
  });

  it('reports a log it cannot read', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    desktop.getHistory.mockRejectedValue(new Error('locked'));
    render(<NetworkConsole />);
    expect(await screen.findByText('Disk log is empty')).toBeInTheDocument();
    expect(toast.error).toHaveBeenCalledWith('Could not load disk log');
  });

  it('reloads after a new request', async () => {
    render(<NetworkConsole />);
    await screen.findByLabelText('Filter disk log');
    expect(desktop.getHistory).toHaveBeenCalledTimes(1);
    act(() => useConsoleStore.setState({ entries: [entry('new')] }));
    await waitFor(() => expect(desktop.getHistory).toHaveBeenCalledTimes(2));
  });
});

describe('panel', () => {
  const resizer = () => screen.getByRole('separator', { name: 'Resize console panel' });
  const height = () => useConsoleStore.getState().panelHeight;

  beforeEach(() => {
    vi.stubGlobal('innerHeight', 900); // leaves the console at most 400px
    useConsoleStore.setState({ panelHeight: 300 });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('closes', () => {
    render(<NetworkConsole />);
    fireEvent.click(screen.getByRole('button', { name: 'Close console' }));
    expect(useConsoleStore.getState().isExpanded).toBe(false);
  });

  it('keeps the open tab in the URL', () => {
    render(<NetworkConsole />);
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Streams' }));
    expect(readUrlChoice('console')).toBe('streams');
    expect(screen.getByRole('tab', { name: 'Streams' })).toHaveAttribute('aria-selected', 'true');
    act(() => writeUrlChoice('console', 'messages'));
    expect(screen.getByRole('tab', { name: 'Messages' })).toHaveAttribute('aria-selected', 'true');
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Network' }));
    // The key stays while the console is open.
    expect(readUrlChoice('console')).toBe('network');
  });

  it('resizes from the keyboard within its limits', () => {
    render(<NetworkConsole />);
    fireEvent.keyDown(resizer(), { key: 'ArrowUp' });
    expect(height()).toBe(320);
    fireEvent.keyDown(resizer(), { key: 'ArrowDown' });
    fireEvent.keyDown(resizer(), { key: 'Tab' });
    expect(height()).toBe(300);
    act(() => useConsoleStore.setState({ panelHeight: 125 }));
    fireEvent.keyDown(resizer(), { key: 'ArrowDown' });
    expect(height()).toBe(120);
  });

  it('follows a drag, and lets go when the console goes away', () => {
    const { unmount } = render(<NetworkConsole />);
    fireEvent.mouseDown(resizer());
    fireEvent.mouseMove(window, { clientY: -250 }); // jsdom puts the bottom edge at 0
    expect(height()).toBe(250);
    fireEvent.mouseMove(window, { clientY: -5_000 });
    expect(height()).toBe(400);
    fireEvent.mouseUp(window);
    fireEvent.mouseMove(window, { clientY: -200 });
    expect(height()).toBe(400);
    fireEvent.mouseDown(resizer());
    expect(document.body.style.cursor).toBe('row-resize');
    unmount();
    expect(document.body.style.cursor).toBe('');
  });

  it('shrinks with the window', () => {
    render(<NetworkConsole />);
    vi.stubGlobal('innerHeight', 700);
    fireEvent(window, new Event('resize'));
    expect(height()).toBe(200);
  });

  it('fills a phone screen, with nothing to drag', () => {
    const phone = { matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() };
    vi.stubGlobal('matchMedia', () => phone);
    render(<NetworkConsole />);
    expect(screen.queryByRole('separator', { name: 'Resize console panel' })).toBeNull();
  });

  it('pauses and resumes capture', () => {
    render(<NetworkConsole />);
    fireEvent.click(screen.getByRole('button', { name: 'Pause capture' }));
    expect(screen.getByText('Paused')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Resume capture' }));
    expect(useConsoleStore.getState().captureEnabled).toBe(true);
  });

  it('offers Pause only where capture fills the tab', () => {
    render(<NetworkConsole />);
    const pause = () => screen.queryByRole('button', { name: 'Pause capture' });
    for (const [tab, offered] of [
      ['Scripts', false],
      ['Streams', true],
      ['Messages', true],
      ['Network', true],
    ] as const) {
      fireEvent.mouseDown(screen.getByRole('tab', { name: tab }));
      expect(pause() !== null, tab).toBe(offered);
    }
  });

  it('shows no words while a tab loads', () => {
    render(<ConsoleBusy />);
    expect(screen.getByRole('status')).toHaveClass('sr-only');
    expect(screen.getByRole('status').parentElement).toHaveAttribute('aria-busy', 'true');
  });

  it('clears the open tab only', async () => {
    useConsoleStore.setState({ entries: [entry('one')] });
    useConsoleStore.getState().addFrame({
      protocol: 'sse',
      direction: 'in',
      payload: 'tick',
      timestamp: 1,
    });
    emitStreamEvent({ protocol: 'sse', connectionId: 'c', ts: 1, direction: 'in', payload: 'x' });
    useStreamTimelineStore.getState().flush();
    render(<NetworkConsole />);
    fireEvent.click(screen.getByRole('button', { name: 'Clear requests' }));
    expect(useConsoleStore.getState().entries).toHaveLength(0);
    expect(useConsoleStore.getState().frames).toHaveLength(1);

    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Streams' }));
    const clearStreams = screen.getByRole('button', { name: 'Clear stream events' });
    fireEvent.click(clearStreams);
    expect(clearStreams).toBeDisabled();
    expect(useConsoleStore.getState().frames).toHaveLength(1);

    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Messages' }));
    fireEvent.click(screen.getByRole('button', { name: 'Clear messages' }));
    expect(await screen.findByText('No messages yet')).toBeInTheDocument();
  });

  it('says which entries an export left out', async () => {
    useConsoleStore.setState({ entries: [entry('one'), grpc] });
    render(<NetworkConsole />);
    openMenu('Export requests');
    fireEvent.click(await screen.findByText(/^HAR/));
    expect(toast.success).toHaveBeenCalledWith(
      expect.stringMatching(/^Exported 1 requests .*1 left out: not HTTP or GraphQL/)
    );
  });
});

describe('Scripts output', () => {
  it('shows failures and every log level, and copies them', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    writeUrlChoice('console', 'scripts');
    const logs = (['log', 'info', 'warn', 'error'] as const).map((type) => ({
      type,
      message: `a ${type} line`,
      timestamp: 1,
    }));
    const tests = [{ name: 'is ok', passed: false, error: 'expected 200' }];
    render(<NetworkConsole scriptLogs={logs} tests={tests} />);
    expect(screen.getByText('Latest send')).toBeInTheDocument();
    expect(screen.getByText('expected 200')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Scripts/ })).toHaveTextContent('1 failed');
    fireEvent.click(screen.getByRole('button', { name: 'Copy output' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Script output copied'));
    expect(writeText.mock.lastCall?.[0]).toContain('a warn line');
    writeText.mockRejectedValue(new Error('denied'));
    fireEvent.click(screen.getByRole('button', { name: 'Copy output' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Failed to copy'));
  });

  it('clears output that belongs to no captured request', () => {
    const onClear = vi.fn();
    writeUrlChoice('console', 'scripts');
    render(
      <NetworkConsole
        scriptLogs={[{ type: 'log', message: 'live', timestamp: 1 }]}
        onClearScripts={onClear}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Clear script output' }));
    expect(onClear).toHaveBeenCalledOnce();
  });

  it('says so when nothing ran', () => {
    writeUrlChoice('console', 'scripts');
    render(<NetworkConsole />);
    expect(screen.getByText('No script output yet')).toBeInTheDocument();
  });
});
