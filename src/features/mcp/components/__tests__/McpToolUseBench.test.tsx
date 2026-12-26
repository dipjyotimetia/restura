import type { CompletionResult } from '@shared/protocol/ai/types';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useAiLabStore } from '@/features/ai-lab/store/useAiLabStore';
import type { McpToolDescriptor } from '@/types';

const caps = vi.hoisted(() => ({ desktop: true }));
vi.mock('@/lib/shared/capabilityHere', () => ({ hasCapability: () => caps.desktop }));
vi.mock('@/components/ui/select', () => ({
  Select: ({
    onValueChange,
    children,
  }: {
    onValueChange: (v: string) => void;
    children: React.ReactNode;
  }) => (
    <div>
      {children}
      <button type="button" onClick={() => onValueChange('cfg:m1')}>
        pick model
      </button>
    </div>
  ),
  SelectTrigger: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: React.ReactNode }) => <ul>{children}</ul>,
  SelectItem: ({ children }: { children: React.ReactNode }) => <li>{children}</li>,
}));

import { McpToolUseBench } from '../McpToolUseBench';

const tool = (name: string): McpToolDescriptor => ({
  name,
  description: `${name} tool`,
  inputSchema: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] },
});

function seed(withProvider = true) {
  useAiLabStore.setState({
    providers: withProvider
      ? {
          cfg: {
            id: 'cfg',
            provider: 'openai',
            label: 'OpenAI',
            pricingKnown: true,
            isLocal: false,
            models: ['m1'],
            createdAt: 0,
          },
        }
      : {},
  });
}

const reply = (extra: Partial<CompletionResult>): CompletionResult => ({
  ok: true,
  text: '',
  toolCalls: [],
  ...extra,
});

describe('McpToolUseBench', () => {
  beforeEach(() => {
    caps.desktop = true;
    seed();
  });

  it('renders nothing where AI Lab is unavailable', () => {
    caps.desktop = false;
    const { container } = render(<McpToolUseBench tools={[tool('a')]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('asks for tools, then for a provider', () => {
    const { rerender } = render(<McpToolUseBench tools={[]} />);
    expect(screen.getByText(/Connect to the server first/)).toBeInTheDocument();
    seed(false);
    rerender(<McpToolUseBench tools={[tool('a')]} />);
    expect(screen.getByText(/Add a provider in AI Lab/)).toBeInTheDocument();
  });

  it('writes probes, lets one be removed, scores the rest and shows the report', async () => {
    const complete = vi.fn(async (req: { tools?: unknown[]; prompt: string }) => {
      if (!req.tools) {
        return reply({
          text: JSON.stringify({
            probes: [
              { tool: 'search', request: 'Find invoices' },
              { tool: 'lookup', request: 'Who is user 7?' },
              { tool: 'extra', request: 'Drop me' },
            ],
          }),
        });
      }
      return req.prompt === 'Find invoices'
        ? reply({ toolCalls: [{ id: '1', name: 'search', input: '{"q":"invoices"}' }] })
        : reply({ toolCalls: [{ id: '2', name: 'search', input: '{}' }] });
    });
    const makeModel = vi.fn(() => ({ complete }));
    render(
      <McpToolUseBench
        tools={[tool('search'), tool('lookup'), tool('extra')]}
        makeModel={makeModel}
      />
    );
    fireEvent.click(screen.getByText('pick model'));
    fireEvent.click(screen.getByRole('button', { name: /write requests/i }));
    await screen.findByText('Find invoices');
    expect(makeModel).toHaveBeenCalledWith(expect.objectContaining({ id: 'cfg' }), 'm1');
    fireEvent.click(screen.getByRole('button', { name: 'Remove request 3' }));
    expect(screen.queryByText('Drop me')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /score 2 requests/i }));
    const report = await screen.findByTestId('tool-use-report');
    expect(report).toHaveTextContent('50% picked the right tool (1 of 2 scored)');
    expect(report).toHaveTextContent('(1 of 2)');
    expect(report).toHaveTextContent('lookup → search ×1');
    expect(report).toHaveTextContent(/arguments: \$/);
    expect(complete).toHaveBeenCalledTimes(3);
  });

  it('shows errors and notes when tools exceed one call', async () => {
    const complete = vi.fn(async () => reply({ text: 'nothing useful' }));
    const many = Array.from({ length: 34 }, (_, i) => tool(`t${i}`));
    render(<McpToolUseBench tools={many} makeModel={() => ({ complete })} />);
    expect(screen.getByText(/first 32 of 34\s+tools/)).toBeInTheDocument();
    fireEvent.click(screen.getByText('pick model'));
    fireEvent.click(screen.getByRole('button', { name: /write requests/i }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/did not return JSON/));
  });

  it('cancels a run without showing an error', async () => {
    let release: () => void = () => undefined;
    const complete = vi.fn(
      (_req: unknown, signal?: AbortSignal) =>
        new Promise<CompletionResult>((_resolve, reject) => {
          release = () => reject(new Error('aborted'));
          signal?.addEventListener('abort', () => release());
        })
    );
    render(<McpToolUseBench tools={[tool('a')]} makeModel={() => ({ complete })} />);
    fireEvent.click(screen.getByText('pick model'));
    fireEvent.click(screen.getByRole('button', { name: /write requests/i }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('stops the run when the dialog closes, and drops probes for a different tool list', async () => {
    let seen: AbortSignal | undefined;
    const complete = vi.fn(async (req: { tools?: unknown[] }, signal?: AbortSignal) => {
      if (!req.tools) {
        return reply({ text: '{"probes":[{"tool":"a","request":"Do a"}]}' });
      }
      seen = signal;
      return new Promise<CompletionResult>(() => undefined);
    });
    const { rerender, unmount } = render(
      <McpToolUseBench tools={[tool('a')]} makeModel={() => ({ complete })} />
    );
    fireEvent.click(screen.getByText('pick model'));
    fireEvent.click(screen.getByRole('button', { name: /write requests/i }));
    await screen.findByText('Do a');
    rerender(<McpToolUseBench tools={[tool('b')]} makeModel={() => ({ complete })} />);
    expect(screen.queryByText('Do a')).toBeNull();
    rerender(<McpToolUseBench tools={[tool('a')]} makeModel={() => ({ complete })} />);
    fireEvent.click(screen.getByRole('button', { name: /write requests/i }));
    fireEvent.click(await screen.findByRole('button', { name: /score 1 request/i }));
    await waitFor(() => expect(seen).toBeDefined());
    unmount();
    expect(seen?.aborted).toBe(true);
  });

  it('reports calls without a tool, non-JSON arguments, failed calls and a known cost', async () => {
    const usage = { promptTokens: 10, completionTokens: 5, estimatedCostUSD: 0.001 };
    let release: () => void = () => undefined;
    const complete = vi.fn(async (req: { tools?: unknown[]; prompt: string }) => {
      if (!req.tools) {
        return reply({
          text: JSON.stringify({
            probes: [
              { tool: 'a', request: 'Say hi' },
              { tool: 'b', request: 'Run b' },
              { tool: 'c', request: 'Run c' },
            ],
          }),
        });
      }
      if (req.prompt === 'Say hi') return reply({ text: 'hi', usage });
      if (req.prompt === 'Run b') {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return reply({ toolCalls: [{ id: '1', name: 'b', input: 'not json' }], usage });
      }
      throw 'provider offline';
    });
    render(
      <McpToolUseBench tools={[tool('a'), tool('b'), tool('c')]} makeModel={() => ({ complete })} />
    );
    fireEvent.click(screen.getByText('pick model'));
    fireEvent.click(screen.getByRole('button', { name: /write requests/i }));
    await screen.findByText('Say hi');
    fireEvent.click(screen.getByRole('button', { name: /score 3 requests/i }));
    await screen.findByText('2 of 3');
    release();
    const report = await screen.findByTestId('tool-use-report');
    expect(report).toHaveTextContent('(1 of 2 scored, 1 not scored)');
    expect(report).toHaveTextContent('1 answered without calling a tool.');
    expect(report).toHaveTextContent('about $0.0020');
    expect(report).toHaveTextContent('arguments are not JSON');
    expect(report).toHaveTextContent('provider offline');
  });

  it('shows a non-Error failure while writing probes', async () => {
    const complete = vi.fn(async () => Promise.reject('quota exceeded'));
    render(<McpToolUseBench tools={[tool('a')]} makeModel={() => ({ complete })} />);
    expect(screen.getByRole('button', { name: /write requests/i })).toBeDisabled();
    fireEvent.click(screen.getByText('pick model'));
    fireEvent.click(screen.getByRole('button', { name: /write requests/i }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('quota exceeded'));
  });

  it('shows a dash for rates with nothing scored', async () => {
    const complete = vi.fn(async (req: { tools?: unknown[] }) => {
      if (!req.tools) return reply({ text: '{"probes":[{"tool":"a","request":"Do a"}]}' });
      throw new Error('down');
    });
    render(<McpToolUseBench tools={[tool('a')]} makeModel={() => ({ complete })} />);
    fireEvent.click(screen.getByText('pick model'));
    fireEvent.click(screen.getByRole('button', { name: /write requests/i }));
    fireEvent.click(await screen.findByRole('button', { name: /score 1 request/i }));
    const report = await screen.findByTestId('tool-use-report');
    expect(report).toHaveTextContent('– picked the right tool (0 of 0 scored, 1 not scored)');
  });
});
