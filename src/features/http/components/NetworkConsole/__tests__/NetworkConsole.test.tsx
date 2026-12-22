import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { toast } from 'sonner';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type ConsoleEntry, useConsoleStore } from '@/store/useConsoleStore';
import { useStreamTimelineStore } from '@/store/useStreamTimelineStore';
import NetworkConsole from '..';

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

const entry = (id: string, patch: Record<string, unknown> = {}): ConsoleEntry =>
  ({
    id,
    timestamp: 1_000,
    protocol: 'http',
    request: { method: 'GET', url: `https://api.test/${id}`, headers: {} },
    response: {
      id,
      requestId: id,
      status: 200,
      statusText: 'OK',
      headers: { 'x-a': '1' },
      body: `body of ${id}`,
      size: 3,
      time: 4,
      timestamp: 1,
    },
    ...patch,
  }) as unknown as ConsoleEntry;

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
  useConsoleStore.setState({
    entries: [],
    frames: [],
    selectedEntryId: null,
    isExpanded: true,
    activeTab: 'network',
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
    expect(within(list()).getByText('rpc.test · echo.v1.Echo')).toBeInTheDocument();
  });

  it('names the tool of an MCP call', () => {
    const request = { method: 'tools/call:echo', url: 'http://mcp.test/mcp', headers: {} };
    useConsoleStore.setState({ entries: [entry('mcp', { protocol: 'mcp', request })] });
    render(<NetworkConsole />);
    expect(within(list()).getByText('echo')).toBeInTheDocument();
    expect(within(list()).getByText('mcp.test · tools/call')).toBeInTheDocument();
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
    const body = await screen.findByText('Response Body');
    const headers = screen.getByText('Response Headers');
    expect(body.compareDocumentPosition(headers)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Request' }));
    expect(await screen.findByText('hello')).toBeInTheDocument();
    expect(screen.getByText('a.pdf')).toBeInTheDocument();
  });

  it('refuses a HAR export with nothing in it', async () => {
    useConsoleStore.setState({ entries: [grpc] });
    render(<NetworkConsole />);
    openMenu('Export entries');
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
    openMenu('Export entries');
    const [all, filtered] = await screen.findAllByText(/^NDJSON/);
    fireEvent.click(filtered!);
    expect(download.mock.lastCall?.[0].contents).not.toContain('tick');
    openMenu('Export entries');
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
    fireEvent.click(screen.getByRole('button', { name: 'Expand entry' }));
    fireEvent.keyDown(await screen.findByRole('dialog'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    const boxes = () => screen.getAllByRole('checkbox', { name: 'Select for compare' });
    fireEvent.click(boxes()[0]!);
    fireEvent.click(boxes()[1]!);
    act(() => useConsoleStore.getState().removeEntry('one'));
    // "one" is gone, so ticking a third entry must keep "two" in the pair.
    fireEvent.click(boxes()[1]!);
    fireEvent.click(screen.getByRole('button', { name: /^Compare/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Compare entries' });
    expect(within(dialog).getByText('https://api.test/two')).toBeInTheDocument();
    expect(within(dialog).getByText('https://api.test/three')).toBeInTheDocument();
  });

  it('is what a stored Disk tab falls back to outside the desktop app', () => {
    useConsoleStore.setState({ entries: [entry('one')], activeTab: 'disk' });
    render(<NetworkConsole />);
    expect(list()).toBeInTheDocument();
  });
});

describe('Frames tab', () => {
  const frame = (protocol: 'sse' | 'grpc', payload: string) =>
    useConsoleStore
      .getState()
      .addFrame({ protocol, direction: 'in', payload, connectionId: protocol, timestamp: 1 });

  it('offers a chip per protocol seen, and exports what is shown', async () => {
    useConsoleStore.setState({ activeTab: 'frames' });
    frame('sse', 'tick');
    render(<NetworkConsole />);
    await screen.findByRole('button', { name: 'Export frames' });
    expect(screen.queryByRole('button', { name: 'SSE' })).toBeNull();
    act(() => frame('grpc', 'pong'));
    fireEvent.click(screen.getByRole('button', { name: 'gRPC' }));
    fireEvent.click(screen.getByRole('button', { name: 'Export frames' }));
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
      activeTab: 'scripts',
    });
    render(
      <NetworkConsole
        scriptLogs={withOutput.scriptLogs ?? []}
        tests={withOutput.tests ?? []}
        onClearScripts={onClear}
      />
    );
    expect(screen.getByRole('tab', { name: /Scripts/ })).toHaveTextContent('1/1');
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
    activeTab: 'scripts',
  });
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
    useConsoleStore.setState({ activeTab: 'disk' });
  });

  it('selects one line of two identical ones, and drafts HTTP lines only', async () => {
    render(<NetworkConsole />);
    const same = await screen.findAllByRole('button', { name: 'GET https://a.test/x' });
    fireEvent.click(same[0]!);
    expect(same.map((row) => row.getAttribute('aria-pressed'))).toEqual(['true', 'false']);
    expect(screen.getByRole('button', { name: /Open safe draft/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^PRODUCE/ }));
    expect(screen.queryByRole('button', { name: /Open safe draft/ })).toBeNull();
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
    expect(await text('CONNECT mqtt://down:1883')).toContain('ERR');
    expect(await text('GET https://down.test/')).toContain('ERR');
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

  it('reloads after a new request', async () => {
    render(<NetworkConsole />);
    await screen.findByLabelText('Filter disk log');
    expect(desktop.getHistory).toHaveBeenCalledTimes(1);
    act(() => useConsoleStore.setState({ entries: [entry('new')] }));
    await waitFor(() => expect(desktop.getHistory).toHaveBeenCalledTimes(2));
  });
});
