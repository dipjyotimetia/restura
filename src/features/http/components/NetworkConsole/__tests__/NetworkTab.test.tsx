import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { toast } from 'sonner';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useMcpStore } from '@/features/mcp/store/useMcpStore';
import { type ConsoleEntry, useConsoleStore } from '@/store/useConsoleStore';
import { useRequestStore } from '@/store/useRequestStore';
import NetworkTab from '../NetworkTab';
import RequestEntryItem from '../RequestEntryItem';
import { entry, response } from './entry';

vi.mock('@/components/shared/CodeEditor', () => ({
  default: ({ value }: { value: string }) => <pre>{value}</pre>,
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const writeText = vi.fn();
const store = () => useConsoleStore.getState();
const list = () => screen.getByRole('listbox', { name: 'Request log' });
const rows = () => within(list()).getAllByRole('option');
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const activeRequest = () => {
  const { tabs, activeTabId } = useRequestStore.getState();
  return tabs.find((tab) => tab.id === activeTabId)?.request;
};

function show(entries: ConsoleEntry[], selectedEntryId: string | null = entries[0]?.id ?? null) {
  useConsoleStore.setState({ entries, selectedEntryId });
  return render(<NetworkTab />);
}

async function openMenuItem(menu: string, item: string | RegExp, role = 'menuitem') {
  fireEvent.keyDown(button(menu), { key: 'Enter' });
  fireEvent.click(await screen.findByRole(role, { name: item }));
}

async function rowMenuItem(row: HTMLElement, item: string | RegExp) {
  fireEvent.contextMenu(within(row).getByRole('button', { pressed: true }));
  fireEvent.click(await screen.findByRole('menuitem', { name: item }));
}

beforeEach(() => {
  vi.clearAllMocks();
  Element.prototype.scrollIntoView = vi.fn(); // jsdom has none
  writeText.mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  useConsoleStore.setState({
    entries: [],
    selectedEntryId: null,
    searchFilter: '',
    statusFilter: 'all',
    protocolFilter: 'all',
    runFilter: 'all',
  });
});

const httpDraft = (id: string) =>
  entry(id, {
    nativeDraft: {
      kind: 'http',
      method: 'POST',
      url: `https://api.test/${id}?page=2`,
      headers: { authorization: '[REDACTED]' },
      body: '{"a":1}',
    },
    request: { method: 'POST', url: `https://api.test/${id}?page=2`, headers: {}, body: '{"a":1}' },
  });

describe('request list', () => {
  it('says so when nothing was captured or nothing is selected', () => {
    const { unmount } = show([]);
    expect(screen.getByText('No requests yet')).toBeInTheDocument();
    unmount();
    show([entry('one')], null);
    expect(screen.getByText('Select a request to view details')).toBeInTheDocument();
  });

  it('walks the list from the keyboard and stops at both ends', () => {
    show([entry('one'), entry('two')], null);
    const press = (key: string) => {
      fireEvent.keyDown(list(), { key });
      return store().selectedEntryId;
    };
    expect(press('p')).toBeNull();
    expect(press('ArrowUp')).toBe('two');
    act(() => store().selectEntry(null));
    expect(press('ArrowDown')).toBe('one');
    expect(press('j')).toBe('two');
    expect(press('j')).toBe('two');
    expect(press('k')).toBe('one');
    expect(press('k')).toBe('one');
    expect(press('x')).toBe('one');
  });

  it('pins from the keyboard, but leaves the browser shortcut alone', () => {
    show([entry('one')]);
    fireEvent.keyDown(list(), { key: 'p', ctrlKey: true });
    expect(store().entries[0]!.pinned).toBeFalsy();
    fireEvent.keyDown(list(), { key: 'p' });
    expect(store().entries[0]!.pinned).toBe(true);
  });

  it('selects a neighbour after deleting the selected request', () => {
    show([entry('one'), entry('two'), entry('three')], 'two');
    fireEvent.keyDown(list(), { key: 'Backspace' });
    expect(store().selectedEntryId).toBe('three');
    fireEvent.keyDown(list(), { key: 'Delete' });
    expect(store().selectedEntryId).toBe('one');
    fireEvent.keyDown(list(), { key: 'Delete' });
    expect(store().entries).toHaveLength(0);
  });

  it('filters by status, and offers a way out of an empty result', () => {
    show([entry('ok'), entry('bad', { response: response('bad', { status: 503 }) })]);
    fireEvent.click(button(/^5xx/));
    expect(rows()).toHaveLength(1);
    expect(button(/^5xx/)).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(button(/^4xx/));
    expect(screen.getByText('No matching requests')).toBeInTheDocument();
    fireEvent.keyDown(list(), { key: 'ArrowDown' });
    expect(store().selectedEntryId).toBe('ok');
    fireEvent.click(button('Clear filters'));
    expect(rows()).toHaveLength(2);
  });

  it('filters by text and clears it', () => {
    show([entry('one'), entry('two')]);
    fireEvent.change(screen.getByPlaceholderText(/^Filter/), { target: { value: 'url:two' } });
    expect(rows()).toHaveLength(1);
    fireEvent.click(button('Clear search'));
    expect(rows()).toHaveLength(2);
  });

  it('filters by collection run', () => {
    show([
      entry('one', { runId: 'r1', runLabel: 'Smoke' }),
      entry('two', { runId: 'r2' }),
      entry('three'),
    ]);
    fireEvent.click(button('Smoke'));
    expect(rows()).toHaveLength(1);
    fireEvent.click(button('Run'));
    expect(within(list()).getByRole('button', { name: 'GET /two' })).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'All' }).at(-1)!);
    expect(rows()).toHaveLength(3);
  });

  it('sorts by time and filters by protocol', async () => {
    show([
      entry('quick'),
      entry('slow', { response: response('slow', { time: 2_500 }) }),
      entry('feed', { protocol: 'sse' }),
    ]);
    await openMenuItem('Sort and protocol filters', 'Time', 'menuitemradio');
    expect(rows()[0]).toHaveTextContent('/slow');
    expect(rows()[0]).toHaveTextContent('2.50s');
    expect(within(rows()[0]!).getByTitle('Slow (≥1000ms)')).toBeInTheDocument();
    await openMenuItem('Sort and protocol filters', 'SSE', 'menuitemradio');
    expect(rows()).toHaveLength(1);
    expect(screen.getByText(/Showing 1 of 3 · SSE only/)).toBeInTheDocument();
  });

  it('shows what tells rows apart', () => {
    show([
      entry('sized', {
        requestSize: 2_048,
        runLabel: 'Smoke',
        tests: [
          { name: 'a', passed: true },
          { name: 'b', passed: false },
        ],
      }),
      entry('passed', { tests: [{ name: 'a', passed: true }] }),
      entry('down', { response: response('down', { status: 0, statusText: 'refused' }) }),
      entry('raw', { request: { method: 'GET', url: '{{base}}/raw', headers: {} } }),
      entry('bare', {
        protocol: 'grpc',
        request: { method: 'Ping', url: 'localhost:50051', headers: {} },
      }),
      entry('ping', {
        protocol: 'mcp',
        request: { method: 'ping', url: 'http://mcp.test/', headers: {} },
      }),
    ]);
    const [sized, passed, down, raw, bare, ping] = rows();
    expect(sized).toHaveTextContent(/1\/2 ✓/);
    expect(sized).toHaveTextContent('⚡ Smoke');
    expect(within(sized!).getByTitle('Request size')).toHaveTextContent('2');
    expect(passed).toHaveTextContent('1/1 ✓');
    expect(down).toHaveTextContent('ERR');
    expect(raw).toHaveTextContent('{{base}}/raw');
    expect(bare).toHaveTextContent('Ping');
    expect(ping).toHaveTextContent('mcp.test');
  });
});

it('treats an entry saved before protocols were recorded as HTTP', () => {
  show([entry('old', { protocol: undefined }), entry('feed', { protocol: 'sse' })]);
  act(() => store().setProtocolFilter('http'));
  expect(rows()).toHaveLength(1);
  expect(rows()[0]).toHaveTextContent('/old');
});

it('shows a row on its own, without anything to compare it with', () => {
  const alone = entry('alone', { response: response('alone', { time: 0 }) });
  render(<RequestEntryItem entry={alone} isSelected={false} onClick={() => {}} maxTime={0} />);
  expect(button('GET /alone')).toBeInTheDocument();
  expect(screen.queryByRole('checkbox')).toBeNull();
  fireEvent.contextMenu(button('GET /alone'));
  expect(screen.getByRole('menuitem', { name: 'Copy URL' })).toBeInTheDocument();
  expect(screen.queryByRole('menuitem', { name: /for compare/ })).toBeNull();
});

describe('row actions', () => {
  it('pins and removes from the row buttons', () => {
    show([entry('one')]);
    fireEvent.click(button('Pin entry'));
    fireEvent.click(button('Unpin entry'));
    expect(store().entries[0]!.pinned).toBe(false);
    fireEvent.click(button('Remove entry'));
    expect(store().entries).toHaveLength(0);
  });

  it('copies the URL and the cURL command from the menu', async () => {
    show([entry('one')]);
    await rowMenuItem(rows()[0]!, 'Copy URL');
    expect(writeText).toHaveBeenLastCalledWith('https://api.test/one');
    await rowMenuItem(rows()[0]!, 'Copy as cURL');
    expect(writeText.mock.lastCall?.[0]).toContain('curl -X GET');
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(2));

    writeText.mockRejectedValue(new Error('denied'));
    await rowMenuItem(rows()[0]!, 'Copy URL');
    await rowMenuItem(rows()[0]!, 'Copy as cURL');
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(2));
  });

  it('opens a draft in a new tab or over the current HTTP tab', async () => {
    show([httpDraft('one')]);
    const before = useRequestStore.getState().tabs.length;
    await rowMenuItem(rows()[0]!, 'Open safe draft in new tab');
    expect(useRequestStore.getState().tabs).toHaveLength(before + 1);
    expect(activeRequest()).toMatchObject({ method: 'POST', url: 'https://api.test/one' });
    await rowMenuItem(rows()[0]!, 'Load safe draft into current tab');
    expect(useRequestStore.getState().tabs).toHaveLength(before + 1);
  });

  it('pins, unpins, compares and removes from the menu', async () => {
    show([entry('one')]);
    await rowMenuItem(rows()[0]!, 'Pin entry');
    expect(store().entries[0]!.pinned).toBe(true);
    await rowMenuItem(rows()[0]!, 'Unpin entry');
    expect(store().entries[0]!.pinned).toBe(false);
    await rowMenuItem(rows()[0]!, 'Select for compare');
    expect(screen.getByRole('checkbox', { name: 'Select for compare' })).toBeChecked();
    await rowMenuItem(rows()[0]!, 'Unselect for compare');
    expect(screen.getByRole('checkbox', { name: 'Select for compare' })).not.toBeChecked();
    await rowMenuItem(rows()[0]!, 'Remove entry');
    expect(store().entries).toHaveLength(0);
  });
});

describe('copy as code', () => {
  const copyAs = (name: string) => openMenuItem('Copy as', name);

  it('copies the request, and says when the clipboard refuses', async () => {
    show([httpDraft('one')]);
    await copyAs('cURL');
    await waitFor(() => expect(writeText.mock.lastCall?.[0]).toContain('curl -X POST'));
    await copyAs('Python (requests)');
    await waitFor(() => expect(writeText.mock.lastCall?.[0]).toContain('import requests'));
    writeText.mockRejectedValue(new Error('denied'));
    await copyAs('Python (requests)');
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Failed to copy: denied'));
    writeText.mockRejectedValue('no reason');
    await copyAs('Python (requests)');
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Failed to copy: unknown error'));
    await copyAs('cURL');
    await waitFor(() => expect(toast.error).toHaveBeenLastCalledWith('Failed to copy'));
  });

  it('refuses a multipart body in a language that cannot hold one', async () => {
    const form = httpDraft('form');
    form.request = {
      ...form.request,
      bodyType: 'form-data',
      formData: [{ name: 'note', value: 'hello' }],
    };
    show([form]);
    await copyAs('Go');
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        expect.stringContaining("can't hold a multipart body"),
        expect.anything()
      )
    );
    expect(writeText).not.toHaveBeenCalled();
    await copyAs('Python (requests)');
    await waitFor(() => expect(writeText.mock.lastCall?.[0]).toContain('hello'));
  });
});

describe('open safe draft', () => {
  const open = (native: Record<string, unknown>, protocol: string) => {
    show([entry('one', { protocol, nativeDraft: native })]);
    fireEvent.click(button('Open safe draft'));
  };

  it('opens HTTP with its masked header switched off', () => {
    show([httpDraft('one')]);
    fireEvent.click(button('Open safe draft'));
    expect(activeRequest()).toMatchObject({
      type: 'http',
      params: [expect.objectContaining({ key: 'page', value: '2' })],
      headers: [expect.objectContaining({ key: 'authorization', enabled: false })],
    });
  });

  it('opens GraphQL with the document and variables apart', () => {
    open(
      {
        kind: 'graphql',
        url: 'https://gql.test/',
        headers: {},
        query: 'query Q { me }',
        variables: '{"id":1}',
        operationName: 'Q',
      },
      'graphql'
    );
    expect(activeRequest()).toMatchObject({
      body: { type: 'graphql', raw: 'query Q { me }', graphqlVariables: '{"id":1}' },
    });
  });

  it('opens gRPC with its method and metadata', () => {
    open(
      {
        kind: 'grpc',
        url: 'https://rpc.test',
        service: 'echo.v1.Echo',
        method: 'Ping',
        metadata: { 'x-team': 'a' },
        message: '{}',
      },
      'grpc'
    );
    expect(activeRequest()).toMatchObject({
      type: 'grpc',
      methodType: 'unary',
      service: 'echo.v1.Echo',
      method: 'Ping',
      metadata: [expect.objectContaining({ key: 'x-team', enabled: true })],
    });
  });

  it('opens MCP disconnected, with the captured call in its log only', () => {
    const native = {
      kind: 'mcp',
      url: 'http://mcp.test/mcp',
      transport: 'streamable-http',
      headers: { 'x-team': 'a' },
      method: 'tools/call',
      params: { name: 'echo' },
    };
    open(native, 'mcp');
    expect(activeRequest()).toMatchObject({ type: 'mcp', url: 'http://mcp.test/mcp' });
    const connection = Object.values(useMcpStore.getState().connections).at(-1)!;
    expect(connection.status).toBe('disconnected');
    expect(connection.log.at(-1)).toMatchObject({
      method: 'tools/call',
      error: 'Captured console evidence — not invoked.',
    });
  });
});

describe('request detail', () => {
  const full = entry('full', {
    resolvedUrl: 'https://api.test/full?resolved=1',
    requestSize: 10,
    bodyTruncated: true,
    request: {
      method: 'POST',
      url: '{{base}}/full',
      headers: { cookie: 'sid=abc; theme=dark' },
      body: '{"sent":true}',
    },
    response: response('full', {
      status: 0,
      statusText: 'Reset',
      headers: {
        'set-cookie': [
          'sid=new; Domain=api.test; Path=/; Expires=Wed, 21 Oct 2026 07:28:00 GMT; Max-Age=60; SameSite=Lax; HttpOnly; Secure',
          'plain=1',
        ],
      },
      body: 'x'.repeat(100_001),
    }),
  });

  it('shows headers, cookies and a shortened body', async () => {
    show([full]);
    expect(await screen.findByText(/^Showing first 10KB/)).toBeInTheDocument();
    expect(screen.getByText('body truncated')).toBeInTheDocument();
    expect(screen.getByText('ERR Reset')).toBeInTheDocument();
    for (const shown of ['api.test', 'Lax', 'HttpOnly', 'Secure', '60', 'plain']) {
      expect(screen.getByText(shown)).toBeInTheDocument();
    }
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Request' }));
    expect(await screen.findByText('{"sent":true}')).toBeInTheDocument();
    expect(screen.getByText('theme')).toBeInTheDocument();
    expect(screen.getByText('https://api.test/full?resolved=1')).toBeInTheDocument();
  });

  it('copies the URL and headers', async () => {
    show([full]);
    fireEvent.click(button('Copy Headers'));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Headers copied to clipboard'));
    expect(writeText.mock.lastCall?.[0]).toContain('set-cookie: sid=new');
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Request' }));
    writeText.mockRejectedValue(new Error('denied'));
    fireEvent.click(await screen.findByRole('button', { name: 'Copy URL' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Failed to copy'));
  });

  it('says when there are no headers and no body', async () => {
    show([entry('bare', { response: response('bare', { headers: {}, body: '' }) })]);
    expect(screen.getByText('No headers')).toBeInTheDocument();
    expect(screen.queryByText('Response Body')).toBeNull();
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Request' }));
    expect(await screen.findByText('General')).toBeInTheDocument();
    expect(screen.queryByText('Request Body')).toBeNull();
    expect(screen.getByText('No headers')).toBeInTheDocument();
  });

  it('says a file was sent without showing it', async () => {
    const request = { method: 'PUT', url: 'https://api.test/f', headers: {}, bodyType: 'binary' };
    show([entry('file', { request })]);
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Request' }));
    expect(await screen.findByText(/A file was sent/)).toBeInTheDocument();
  });

  it('expands to both sides of the exchange', async () => {
    show([full]);
    fireEvent.click(button('Expand entry'));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText('{"sent":true}')).toBeInTheDocument();
    for (const shown of ['theme', 'api.test', 'Lax', 'HttpOnly', 'Secure', '60']) {
      expect(within(dialog).getByText(shown)).toBeInTheDocument();
    }
    expect(within(dialog).getByText(/^Showing first 100 KB/)).toBeInTheDocument();
    expect(within(dialog).getByText(/ERR/)).toBeInTheDocument();
  });

  it('compares headers and bodies line by line', async () => {
    const other = entry('other', {
      request: {
        method: 'POST',
        url: 'https://api.test/other',
        headers: { 'x-only': 'here' },
        body: '{"sent":false}',
      },
      response: response('other', { headers: {}, body: 'same\nnew' }),
    });
    const base = {
      ...full,
      response: { ...full.response, body: 'same\nold' },
    } as ConsoleEntry;
    show([base, other]);
    for (const box of screen.getAllByRole('checkbox', { name: 'Select for compare' })) {
      fireEvent.click(box);
    }
    fireEvent.click(button(/^Compare/));
    const dialog = await screen.findByRole('dialog', { name: 'Compare entries' });
    expect(within(dialog).getByText('here')).toBeInTheDocument();
    expect(within(dialog).getAllByText('(absent)').length).toBeGreaterThan(1);
    expect(within(dialog).getByText('old')).toBeInTheDocument();
    expect(within(dialog).getByText('new')).toBeInTheDocument();
  });

  it('compares two requests that have nothing to compare', async () => {
    const empty = (id: string) =>
      entry(id, { response: response(id, { headers: {}, body: '', status: 0 }) });
    show([empty('a'), empty('b')]);
    for (const box of screen.getAllByRole('checkbox', { name: 'Select for compare' })) {
      fireEvent.click(box);
    }
    fireEvent.click(button(/^Compare/));
    const dialog = await screen.findByRole('dialog', { name: 'Compare entries' });
    expect(within(dialog).getAllByText('No headers')).toHaveLength(4);
  });
});

describe('entries that go away while they are open', () => {
  const tick = (index: number) =>
    fireEvent.click(screen.getAllByRole('checkbox', { name: 'Select for compare' })[index]!);

  it('closes the full-screen view', async () => {
    show([entry('one'), entry('two')]);
    fireEvent.click(button('Expand entry'));
    await screen.findByRole('dialog');
    act(() => store().removeEntry('one'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('closes the comparison', async () => {
    show([entry('one'), entry('two')]);
    tick(0);
    tick(1);
    fireEvent.click(button(/^Compare/));
    await screen.findByRole('dialog', { name: 'Compare entries' });
    act(() => store().removeEntry('two'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('keeps the newest two when a third is ticked', async () => {
    show([entry('one'), entry('two'), entry('three')]);
    tick(0);
    tick(1);
    tick(2);
    const ticked = screen.getAllByRole('checkbox', { name: 'Select for compare' });
    expect(ticked.map((box) => box.getAttribute('aria-checked'))).toEqual([
      'false',
      'true',
      'true',
    ]);
  });
});
