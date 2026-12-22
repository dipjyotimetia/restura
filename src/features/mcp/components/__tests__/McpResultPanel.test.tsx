import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PaneSwitch } from '@/components/shared/PaneSwitch';
import { useMcpStore } from '@/features/mcp/store/useMcpStore';
import McpResultPanel from '../McpResultPanel';

vi.mock('@/components/shared/CodeEditor', () => ({
  default: ({ value }: { value: string }) => <pre data-testid="editor">{value}</pre>,
}));

describe('McpResultPanel', () => {
  beforeEach(() => {
    useMcpStore.setState({ connections: {}, activeConnectionId: null });
  });

  it('shows an empty state until a tool has been invoked', () => {
    render(<McpResultPanel />);
    expect(screen.getByText('Call a tool to see the result')).toBeInTheDocument();
  });

  it('renders the latest result through the JSON body view', async () => {
    const id = useMcpStore.getState().createConnection('https://mcp.example.test');
    act(() => {
      useMcpStore.getState().appendLog(id, {
        method: 'tools/call',
        result: { content: [{ type: 'text', text: 'hello' }] },
        durationMs: 7,
      });
    });
    render(<McpResultPanel />);
    expect(await screen.findByTestId('editor')).toHaveTextContent('"text": "hello"');
    expect(screen.getByText('isError: false')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Download result' })).toBeInTheDocument();
  });

  it('comes forward on a phone when a result arrives, not when the connection changes', () => {
    const log = (id: string) => {
      act(() => {
        useMcpStore.getState().appendLog(id, { method: 'tools/call', result: {}, durationMs: 1 });
      });
    };
    const show = (id: string) => {
      act(() => {
        useMcpStore.setState({ activeConnectionId: id });
      });
    };
    const first = useMcpStore.getState().createConnection('https://one.example.test');
    const second = useMcpStore.getState().createConnection('https://two.example.test');
    log(second);
    show(first);
    render(
      <PaneSwitch>
        <div>builder</div>
        <McpResultPanel />
      </PaneSwitch>
    );
    const response = screen.getByRole('radio', { name: 'Response' });

    show(second);
    expect(response).not.toBeChecked();
    log(second);
    expect(response).toBeChecked();
  });

  it('labels a JSON-RPC/transport failure as a PROTOCOL ERROR', async () => {
    const id = useMcpStore.getState().createConnection('https://mcp.example.test');
    act(() => {
      useMcpStore.getState().appendLog(id, { method: 'tools/call', error: 'boom', durationMs: 3 });
    });
    render(<McpResultPanel />);
    expect(await screen.findByTestId('editor')).toHaveTextContent('"error": "boom"');
    expect(screen.getByText('Protocol error')).toBeInTheDocument();
    expect(screen.queryByText(/Tool error/)).not.toBeInTheDocument();
  });

  it('shows a red TOOL ERROR badge for a successful response with result.isError: true (#868)', async () => {
    const id = useMcpStore.getState().createConnection('https://mcp.example.test');
    act(() => {
      useMcpStore.getState().appendLog(id, {
        method: 'tools/call:fail',
        result: { isError: true, content: [{ type: 'text', text: 'disk full' }] },
        durationMs: 3,
      });
    });
    render(<McpResultPanel />);
    const badge = screen.getByText('Tool error · isError: true');
    expect(badge.style.color).toBe('var(--color-danger)');
    expect(screen.queryByText('isError: false')).not.toBeInTheDocument();
    expect(screen.queryByText('Protocol error')).not.toBeInTheDocument();
    expect(await screen.findByTestId('editor')).toHaveTextContent('disk full');
  });

  it('includes the jsonRpcError, formats KB sizes, and toggles back to the full result', async () => {
    const id = useMcpStore.getState().createConnection('https://mcp.example.test');
    act(() => {
      useMcpStore.getState().appendLog(id, {
        method: 'tools/call:big',
        result: { content: [], structuredContent: { blob: 'x'.repeat(2000) } },
        durationMs: 1,
      });
    });
    const { unmount } = render(<McpResultPanel />);
    expect(screen.getByText(/KB$/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show structuredContent' }));
    fireEvent.click(screen.getByRole('button', { name: 'Show full result' }));
    expect(await screen.findByTestId('editor')).toHaveTextContent('"content"');
    unmount();
    act(() => {
      useMcpStore.getState().appendLog(id, {
        method: 'tools/call:x',
        error: 'rpc',
        jsonRpcError: { code: -32602, message: 'bad params' },
        durationMs: 1,
      });
    });
    render(<McpResultPanel />);
    expect(await screen.findByTestId('editor')).toHaveTextContent('-32602');
  });

  describe('structuredContent vs outputSchema (#880)', () => {
    function setup(structuredContent: unknown) {
      const id = useMcpStore.getState().createConnection('https://mcp.example.test');
      act(() => {
        useMcpStore.getState().appendLog(id, {
          method: 'tools/call:count',
          outputSchema: {
            type: 'object',
            required: ['n'],
            properties: { n: { type: 'integer' } },
          },
          result: { content: [], structuredContent },
          durationMs: 1,
        });
      });
      render(<McpResultPanel />);
    }

    it('confirms a conforming structuredContent and can show it on its own', async () => {
      setup({ n: 3 });
      expect(screen.getByTestId('mcp-output-schema-ok')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Show structuredContent' }));
      expect(await screen.findByTestId('editor')).toHaveTextContent(/^\{\s*"n": 3\s*\}$/);
    });

    it('does not flag a schema violation on a protocol error', () => {
      const id = useMcpStore.getState().createConnection('https://mcp.example.test');
      act(() => {
        useMcpStore.getState().appendLog(id, {
          method: 'tools/call:count',
          outputSchema: { type: 'object', required: ['n'] },
          error: 'boom',
          durationMs: 1,
        });
      });
      render(<McpResultPanel />);
      expect(screen.getByText('Protocol error')).toBeInTheDocument();
      expect(screen.queryByTestId('mcp-output-schema-issues')).not.toBeInTheDocument();
    });

    it('notes when the outputSchema is too complex to validate', () => {
      const id = useMcpStore.getState().createConnection('https://mcp.example.test');
      act(() => {
        useMcpStore.getState().appendLog(id, {
          method: 'tools/call:count',
          outputSchema: { allOf: Array.from({ length: 40 }, () => ({ type: 'object' })) },
          result: { content: [], structuredContent: {} },
          durationMs: 1,
        });
      });
      render(<McpResultPanel />);
      expect(screen.getByTestId('mcp-output-schema-skipped')).toBeInTheDocument();
    });

    it('skips validation when the log entry has no schema snapshot', () => {
      const id = useMcpStore.getState().createConnection('https://mcp.example.test');
      act(() => {
        useMcpStore.getState().appendLog(id, {
          method: 'tools/call:count',
          result: { content: [], structuredContent: { n: 'x' } },
          durationMs: 1,
        });
      });
      render(<McpResultPanel />);
      expect(screen.queryByTestId('mcp-output-schema-issues')).not.toBeInTheDocument();
    });

    it('flags a structuredContent that violates the outputSchema', () => {
      setup({ n: 'three' });
      const alert = screen.getByTestId('mcp-output-schema-issues');
      expect(alert).toHaveTextContent('does not match');
      expect(alert).toHaveTextContent('$.n: expected integer, got string');
    });
  });

  it('shows a cancelled call as "cancelled", distinct from an error', async () => {
    const id = useMcpStore.getState().createConnection('https://mcp.example.test');
    act(() => {
      useMcpStore.getState().appendLog(id, {
        method: 'tools/call',
        error: 'Request cancelled',
        cancelled: true,
        durationMs: 2,
      });
    });
    render(<McpResultPanel />);
    expect(await screen.findByTestId('editor')).toHaveTextContent('"cancelled": true');
    expect(screen.getByText('cancelled')).toBeInTheDocument();
    expect(screen.queryByText('isError: true')).toBeNull();
  });
});
