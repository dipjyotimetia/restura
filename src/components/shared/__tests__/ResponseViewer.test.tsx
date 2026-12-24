import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useRequestStore } from '@/store/useRequestStore';
import type { HttpRequest, Response } from '@/types';

vi.mock('@/components/shared/CodeEditor', () => ({
  default: () => <div data-testid="code-editor" />,
}));

vi.mock('@/lib/shared/lazyComponent', () => ({
  lazyComponent: () => (props: { value?: string }) => (
    <div data-testid="lazy-component" data-multiline={String(props.value?.includes('\n'))} />
  ),
}));

vi.mock('@/features/ai/components/AiActionsMenu', () => ({
  AiActionsMenu: () => null,
}));

import ResponseViewer from '../ResponseViewer';

const htmlRequest: HttpRequest = {
  id: 'request-html',
  name: 'HTML response',
  type: 'http',
  method: 'GET',
  url: 'https://example.test',
  headers: [],
  params: [],
  body: { type: 'none' },
  auth: { type: 'none' },
};

const htmlResponse: Response = {
  id: 'response-html',
  requestId: htmlRequest.id,
  status: 200,
  statusText: 'OK',
  headers: { 'content-type': 'text/html' },
  body: `<main>
    <meta http-equiv="refresh" content="0;url=https://preview.invalid/navigation">
    <h1 style="color: green">Safe response content</h1>
    <img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==" alt="local">
    <a href="https://preview.invalid/link">Unsafe link</a>
    <form action="https://preview.invalid/form"><button type="submit">Submit</button></form>
  </main>`,
  size: 410,
  time: 12,
  timestamp: 1,
};

describe('ResponseViewer HTML preview', () => {
  beforeEach(() => {
    useRequestStore.setState({
      tabs: [
        {
          id: 'tab-html',
          request: htmlRequest,
          response: htmlResponse,
          isDirty: false,
        },
      ],
      activeTabId: 'tab-html',
      isLoading: false,
    });
  });

  it('sandboxes the preview with a deny-by-default CSP while preserving response markup', () => {
    render(<ResponseViewer />);

    fireEvent.click(screen.getByRole('tab', { name: 'Preview' }));

    const preview = screen.getByTitle('HTML Preview');
    expect(preview).toHaveAttribute('sandbox', '');

    const srcDoc = preview.getAttribute('srcdoc') ?? '';
    const document = new DOMParser().parseFromString(srcDoc, 'text/html');
    const policy = document
      .querySelector('meta[http-equiv="Content-Security-Policy"]')
      ?.getAttribute('content');

    expect(policy).toBe(
      "default-src 'none'; base-uri 'none'; connect-src 'none'; font-src 'none'; form-action 'none'; frame-src 'none'; img-src data:; manifest-src 'none'; media-src 'none'; object-src 'none'; script-src 'none'; style-src 'unsafe-inline'; worker-src 'none'"
    );
    expect(document.querySelector('h1')?.textContent).toBe('Safe response content');
    expect(document.querySelector('h1')?.getAttribute('style')).toBe('color: green');
    expect(document.querySelector('img')?.getAttribute('src')).toMatch(/^data:image\/gif/);
    expect(document.querySelector('meta[http-equiv="refresh"]')).toBeNull();
    expect(document.querySelector('a')?.hasAttribute('href')).toBe(false);
    expect(document.querySelector('form')?.hasAttribute('action')).toBe(false);
  });

  it('renders empty, loading, and response metadata states without a stale response', () => {
    act(() => {
      useRequestStore.setState({ tabs: [], activeTabId: null, isLoading: false });
    });
    const { rerender } = render(<ResponseViewer />);
    expect(screen.getByText('Send a request to see the response')).toBeInTheDocument();

    act(() => {
      useRequestStore.setState({ isLoading: true });
    });
    rerender(<ResponseViewer />);
    expect(document.querySelectorAll('[class*="animate"]').length).toBeGreaterThan(0);

    act(() => {
      useRequestStore.setState({
        tabs: [
          {
            id: 'tab-response',
            request: htmlRequest,
            response: {
              ...htmlResponse,
              id: 'response-status',
              status: 503,
              statusText: 'Unavailable',
              negotiatedAlpn: 'h2',
            },
            isDirty: false,
          },
        ],
        activeTabId: 'tab-response',
        isLoading: false,
      });
    });
    rerender(<ResponseViewer />);
    expect(screen.getByText('Unavailable')).toBeInTheDocument();
    expect(screen.getByText('HTTP')).toBeInTheDocument();
    expect(screen.getByText('HTTP/2')).toBeInTheDocument();
  });

  it('shows the body notice when the response body could not be decoded', () => {
    const notice =
      'Response body not decoded: unsupported Content-Encoding "compress" (compress). Showing raw bytes.';
    act(() => {
      useRequestStore.setState({
        tabs: [
          {
            id: 'tab-raw',
            request: htmlRequest,
            response: {
              ...htmlResponse,
              id: 'response-raw',
              headers: { 'content-type': 'text/plain', 'content-encoding': 'compress' },
              body: 'raw-lzw-bytes',
              bodyNotice: notice,
            },
            isDirty: false,
          },
        ],
        activeTabId: 'tab-raw',
        isLoading: false,
      });
    });
    render(<ResponseViewer />);
    expect(screen.getByRole('status')).toHaveTextContent(notice);
  });

  it('renders filtered headers, parsed cookies, and server timing details', () => {
    const headers = Object.fromEntries(
      Array.from({ length: 9 }, (_, index) => [`x-header-${index}`, `value-${index}`])
    );
    useRequestStore.setState({
      tabs: [
        {
          id: 'tab-details',
          request: htmlRequest,
          response: {
            ...htmlResponse,
            id: 'response-details',
            headers: {
              ...headers,
              'set-cookie': ['session=abc; HttpOnly; Secure', 'flag'],
              'server-timing': 'db;dur=12.5;desc="primary", cache;desc="warm"',
            },
          },
          isDirty: false,
        },
      ],
      activeTabId: 'tab-details',
      isLoading: false,
    });
    render(<ResponseViewer />);

    fireEvent.click(screen.getByRole('tab', { name: /Headers/ }));
    const filter = screen.getByRole('textbox', { name: 'Filter response headers' });
    fireEvent.change(filter, { target: { value: 'x-header-2' } });
    expect(screen.getByText('x-header-2')).toBeInTheDocument();
    expect(screen.queryByText('x-header-3')).toBeNull();

    fireEvent.click(screen.getByRole('tab', { name: /Cookies/ }));
    expect(screen.getByText('session')).toBeInTheDocument();
    expect(screen.getByText('abc')).toBeInTheDocument();
    expect(screen.getByText('HttpOnly')).toBeInTheDocument();
    expect(screen.getByText('Secure')).toBeInTheDocument();
    expect(screen.getByText('flag')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: 'Timeline' }));
    expect(screen.getByText('primary')).toBeInTheDocument();
    expect(screen.getByText('12.5 ms')).toBeInTheDocument();
    expect(screen.getByText('warm')).toBeInTheDocument();
  });

  it('shows one Headers row and one Cookies row per Set-Cookie field (#855)', () => {
    const setCookies = [
      'session=abc; Path=/; HttpOnly',
      'csrf=xyz; Expires=Wed, 21 Oct 2026 07:28:00 GMT',
      'pref=dark',
    ];
    useRequestStore.setState({
      tabs: [
        {
          id: 'tab-cookies',
          request: htmlRequest,
          response: {
            ...htmlResponse,
            id: 'response-cookies',
            // The flat map only holds the last field; the list is authoritative.
            headers: { 'content-type': 'text/html', 'set-cookie': 'pref=dark' },
            setCookies,
          },
          isDirty: false,
        },
      ],
      activeTabId: 'tab-cookies',
      isLoading: false,
    });
    render(<ResponseViewer />);

    fireEvent.click(screen.getByRole('tab', { name: /Headers/ }));
    expect(screen.getAllByText('set-cookie')).toHaveLength(3);
    for (const c of setCookies) expect(screen.getByText(c)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: /Cookies/ }));
    expect(screen.getByText('session')).toBeInTheDocument();
    expect(screen.getByText('csrf')).toBeInTheDocument();
    expect(screen.getByText('pref')).toBeInTheDocument();
  });

  it('shows the empty-body message for an empty CSV response', async () => {
    useRequestStore.setState({
      tabs: [
        {
          id: 'tab-csv-empty',
          request: htmlRequest,
          response: {
            ...htmlResponse,
            id: 'response-csv-empty',
            headers: { 'content-type': 'text/csv' },
            body: '',
            size: 0,
          },
          isDirty: false,
        },
      ],
      activeTabId: 'tab-csv-empty',
      isLoading: false,
    });
    render(<ResponseViewer />);
    expect(await screen.findByText('No body content returned')).toBeInTheDocument();
    expect(screen.queryByText('Could not parse CSV content')).not.toBeInTheDocument();
  });

  it('selects CSV tables and binary download affordances from response metadata', () => {
    useRequestStore.setState({
      tabs: [
        {
          id: 'tab-csv',
          request: htmlRequest,
          response: {
            ...htmlResponse,
            id: 'response-csv',
            headers: { 'content-type': 'text/csv' },
            body: 'name,value\nfirst,1',
          },
          isDirty: false,
        },
      ],
      activeTabId: 'tab-csv',
      isLoading: false,
    });
    const { rerender } = render(<ResponseViewer />);
    expect(screen.getByRole('button', { name: 'Download response' })).toBeInTheDocument();

    act(() => {
      useRequestStore.setState({
        tabs: [
          {
            id: 'tab-binary',
            request: htmlRequest,
            response: {
              ...htmlResponse,
              id: 'response-binary',
              headers: { 'content-type': 'application/pdf' },
              body: 'cGRm',
              bodyEncoding: 'base64',
            },
            isDirty: false,
          },
        ],
        activeTabId: 'tab-binary',
      });
    });
    rerender(<ResponseViewer />);
    expect(screen.getByText(/Binary response/)).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Download file' }).length).toBeGreaterThan(0);
  });

  it('falls back to Body when the shown response has no HTML preview', () => {
    useRequestStore.setState({
      tabs: [
        { id: 'tab-html', request: htmlRequest, response: htmlResponse, isDirty: false },
        {
          id: 'tab-json',
          request: { ...htmlRequest, id: 'request-json' },
          response: {
            ...htmlResponse,
            id: 'response-json',
            headers: { 'content-type': 'application/json' },
            body: '{"a":1}',
          },
          isDirty: false,
        },
      ],
      activeTabId: 'tab-html',
      isLoading: false,
    });
    const { rerender } = render(<ResponseViewer />);
    fireEvent.click(screen.getByRole('tab', { name: 'Preview' }));
    expect(screen.getByTitle('HTML Preview')).toBeInTheDocument();

    act(() => {
      useRequestStore.setState({ activeTabId: 'tab-json' });
    });
    rerender(<ResponseViewer />);

    expect(screen.queryByRole('tab', { name: 'Preview' })).not.toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /^Body/ })).toHaveAttribute('aria-selected', 'true');
  });

  it('stays on Visualize while a resend is in flight', () => {
    const scriptResult = {
      test: {
        success: true,
        logs: [],
        errors: [],
        variables: {},
        visualization: { template: '<p>{{a}}</p>', data: { a: 1 } },
      },
    };
    const tab = { id: 'tab-vis', request: htmlRequest, response: htmlResponse, isDirty: false };
    useRequestStore.setState({
      tabs: [{ ...tab, scriptResult }],
      activeTabId: 'tab-vis',
      isLoading: false,
    } as never);
    const { rerender } = render(<ResponseViewer />);
    fireEvent.click(screen.getByRole('tab', { name: 'Visualize' }));

    // Send start: the script result is cleared, the old response stays shown.
    act(() => {
      useRequestStore.setState({ tabs: [tab], isLoading: true } as never);
    });
    rerender(<ResponseViewer />);
    // The new response arrives with its visualization.
    act(() => {
      useRequestStore.setState({ tabs: [{ ...tab, scriptResult }], isLoading: false } as never);
    });
    rerender(<ResponseViewer />);

    expect(screen.getByRole('tab', { name: 'Visualize' })).toHaveAttribute('aria-selected', 'true');
  });

  it('offers JSONPath only under the pretty-print size cap', () => {
    const big = JSON.stringify({ items: Array.from({ length: 100000 }, (_, i) => ({ i })) });
    const jsonTab = (body: string) => ({
      id: 'tab-json',
      request: htmlRequest,
      response: {
        ...htmlResponse,
        id: `response-${body.length}`,
        headers: { 'content-type': 'application/json' },
        body,
        size: body.length,
      },
      isDirty: false,
    });
    useRequestStore.setState({
      tabs: [jsonTab('{"a":1}')],
      activeTabId: 'tab-json',
      isLoading: false,
    });
    const { rerender } = render(<ResponseViewer />);
    expect(screen.getByRole('button', { name: 'Query with JSONPath' })).toBeInTheDocument();

    act(() => {
      useRequestStore.setState({ tabs: [jsonTab(big)] });
    });
    rerender(<ResponseViewer />);

    expect(screen.queryByRole('button', { name: 'Query with JSONPath' })).not.toBeInTheDocument();
  });

  it('flags an oversized JSON body as unformatted and formats it on request', () => {
    // 1,000,001+ chars of compact JSON: over the pretty-print cap.
    const big = JSON.stringify({ items: Array.from({ length: 100000 }, (_, i) => ({ i })) });
    expect(big.length).toBeGreaterThan(1_000_000);
    act(() => {
      useRequestStore.setState({
        tabs: [
          {
            id: 'tab-big',
            request: htmlRequest,
            response: {
              ...htmlResponse,
              id: 'response-big',
              headers: { 'content-type': 'application/json' },
              body: big,
              size: big.length,
            },
            isDirty: false,
          },
        ],
        activeTabId: 'tab-big',
        isLoading: false,
      });
    });
    render(<ResponseViewer />);

    expect(screen.getByRole('status')).toHaveTextContent(/shown unformatted/i);
    expect(screen.getByTestId('lazy-component')).toHaveAttribute('data-multiline', 'false');

    fireEvent.click(screen.getByRole('button', { name: 'Format anyway' }));

    expect(screen.queryByText(/shown unformatted/i)).not.toBeInTheDocument();
    expect(screen.getByTestId('lazy-component')).toHaveAttribute('data-multiline', 'true');
  });

  it('explains a transport failure and lists unresolved variables, keeping the raw message', () => {
    act(() => {
      useRequestStore.setState({
        tabs: [
          {
            id: 'tab-fail',
            request: { ...htmlRequest, url: 'https://{{missingHost}}/path' },
            response: {
              ...htmlResponse,
              id: 'response-fail',
              status: 0,
              statusText: 'Error',
              headers: {},
              body: 'Request timeout after 30000ms',
              size: 0,
            },
            isDirty: false,
          },
        ],
        activeTabId: 'tab-fail',
        isLoading: false,
      });
    });
    render(<ResponseViewer />);

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Request timed out');
    expect(alert).toHaveTextContent(/Settings tab/);
    expect(alert).toHaveTextContent('{{missingHost}}');
    expect(alert).toHaveTextContent('Request timeout after 30000ms');
    expect(screen.queryByText(/shown unformatted/i)).not.toBeInTheDocument();
  });

  it('does not show the failure card for a normal upstream error response', () => {
    act(() => {
      useRequestStore.setState({
        tabs: [
          {
            id: 'tab-500',
            request: htmlRequest,
            response: {
              ...htmlResponse,
              id: 'response-500',
              status: 500,
              statusText: 'Internal Server Error',
              headers: { 'content-type': 'text/plain' },
              body: 'upstream exploded',
              size: 17,
            },
            isDirty: false,
          },
        ],
        activeTabId: 'tab-500',
        isLoading: false,
      });
    });
    render(<ResponseViewer />);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
