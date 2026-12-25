import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiLabProviderConfig } from '../../types';

type ChunkEvent =
  | { type: 'delta'; text: string }
  | {
      type: 'usage';
      usage: {
        promptTokens: number;
        completionTokens: number;
        estimatedCostUSD: number;
        costUnknown?: boolean;
      };
    }
  | { type: 'error'; message: string };
type Handlers = {
  onChunk: (ev: ChunkEvent) => void;
  onEnd: (reason: 'done' | 'cancelled' | 'error') => void;
};
type Spec = {
  model: string;
  messages: Array<{ role: string; content: string }>;
  opts: { maxOutputTokens?: number; sendUnredactedToCloud?: boolean };
};
const starts = vi.hoisted(
  () =>
    [] as Array<{
      spec: Spec;
      handlers: Handlers;
      resolve: (handle: { streamId: string; cancel: () => void }) => void;
      reject: (cause: unknown) => void;
    }>
);
const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({ toast: toastMock }));
vi.mock('../../lib/llmClient', () => ({
  specFor: (_cfg: unknown, model: string, messages: Spec['messages'], opts: Spec['opts']) => ({
    model,
    messages,
    opts,
  }),
  streamLlm: (spec: Spec, handlers: Handlers) =>
    new Promise((resolve, reject) => {
      starts.push({ spec, handlers, resolve, reject });
    }),
}));

import { useAiLabStore } from '../../store/useAiLabStore';
import { useAiLabUiStore } from '../../store/useAiLabUiStore';
import { Playground } from '../Playground';

const PROVIDER: AiLabProviderConfig = {
  id: 'p1',
  provider: 'openai-compatible',
  label: 'Local',
  pricingKnown: false,
  isLocal: true,
  models: ['m1', 'm2'],
  createdAt: 0,
};

describe('Playground Stop', () => {
  beforeEach(() => {
    starts.length = 0;
    useAiLabStore.setState({ providers: { p1: PROVIDER } });
    useAiLabUiStore.setState((state) => ({
      playgroundDraft: { ...state.playgroundDraft, selected: ['p1:m1', 'p1:m2'] },
    }));
  });

  it('cancels a stream whose start resolves after Stop and ignores its events', async () => {
    render(<Playground />);
    fireEvent.click(screen.getByRole('button', { name: /Run/ }));
    await waitFor(() => expect(starts).toHaveLength(2));

    // The first stream starts; the second is still starting when Stop lands.
    const first = { streamId: 'a', cancel: vi.fn() };
    await act(async () => starts[0]!.resolve(first));
    fireEvent.click(screen.getByRole('button', { name: /Stop/ }));
    expect(first.cancel).toHaveBeenCalledOnce();

    const late = { streamId: 'b', cancel: vi.fn() };
    await act(async () => starts[1]!.resolve(late));
    expect(late.cancel).toHaveBeenCalledOnce();

    // Late output from the stopped run must not land in the cells.
    act(() => {
      starts[1]!.handlers.onChunk({ type: 'delta', text: 'LATE OUTPUT' });
      starts[1]!.handlers.onEnd('done');
    });
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(screen.queryByText(/LATE OUTPUT/)).toBeNull();
    expect(screen.getByRole('button', { name: /Run/ })).toBeVisible();
  });

  it('cancels a stream that finishes starting after unmount', async () => {
    const view = render(<Playground />);
    fireEvent.click(screen.getByRole('button', { name: /Run/ }));
    await waitFor(() => expect(starts).toHaveLength(2));
    view.unmount();

    const late = { streamId: 'late', cancel: vi.fn() };
    await act(async () => starts[0]!.resolve(late));
    expect(late.cancel).toHaveBeenCalledOnce();
  });
});

const handle = () => ({ streamId: 's', cancel: vi.fn() });

function setDraft(patch: Partial<ReturnType<typeof useAiLabUiStore.getState>['playgroundDraft']>) {
  useAiLabUiStore.setState({
    playgroundDraft: {
      system: 'Be brief.',
      user: 'Explain {{topic}}.',
      varsText: '{"topic": "caching"}',
      selected: ['p1:m1'],
      maxTokensText: '',
      sendUnredactedToCloud: false,
      ...patch,
    },
  });
}

async function runAndStart(count = 1) {
  fireEvent.click(screen.getByRole('button', { name: /^Run on/ }));
  await waitFor(() => expect(starts).toHaveLength(count));
  for (const start of starts) await act(async () => start.resolve(handle()));
}

describe('Playground run results', () => {
  beforeEach(() => {
    starts.length = 0;
    toastMock.success.mockReset();
    toastMock.error.mockReset();
    useAiLabStore.setState({ providers: { p1: PROVIDER }, datasets: {} });
    useAiLabUiStore.setState({ tab: 'playground', datasetId: null });
    setDraft({});
  });

  it('renders vars into the messages and streams buffered deltas, usage and the final status', async () => {
    render(<Playground />);
    await runAndStart();
    expect(starts[0]!.spec.messages).toEqual([
      { role: 'system', content: 'Be brief.' },
      { role: 'user', content: 'Explain caching.' },
    ]);
    expect(starts[0]!.spec.opts).toEqual({});
    expect(screen.getByRole('button', { name: /Stop/ })).toBeVisible();

    act(() => {
      starts[0]!.handlers.onChunk({ type: 'delta', text: 'Hello ' });
      starts[0]!.handlers.onChunk({ type: 'delta', text: 'world' });
    });
    await waitFor(() => expect(screen.getByText('Hello world')).toBeInTheDocument());
    act(() => {
      starts[0]!.handlers.onChunk({
        type: 'usage',
        usage: { promptTokens: 3, completionTokens: 5, estimatedCostUSD: 0.5 },
      });
      starts[0]!.handlers.onChunk({ type: 'delta', text: '!' });
      starts[0]!.handlers.onEnd('done');
    });
    // onEnd flushes the buffered tail before finalising.
    expect(screen.getByText('Hello world!')).toBeInTheDocument();
    expect(screen.getByText('3 tokens in')).toBeInTheDocument();
    expect(screen.getByText('5 tokens out')).toBeInTheDocument();
    // Pricing unknown for this provider: cost is not guessed.
    expect(screen.getByText('Cost unknown')).toBeInTheDocument();
    expect(screen.queryByText('Running')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Run on 1 model/ })).toBeEnabled();
  });

  it("sends a follow-up with each model's own earlier answer", async () => {
    render(<Playground />);
    await runAndStart();
    act(() => {
      starts[0]!.handlers.onChunk({ type: 'delta', text: 'Caches keep copies.' });
      starts[0]!.handlers.onEnd('done');
    });
    const box = await screen.findByLabelText(/Follow-up to 1 model/);
    fireEvent.change(box, { target: { value: 'Shorter please' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(starts).toHaveLength(2));
    expect(starts[1]!.spec.messages).toEqual([
      { role: 'system', content: 'Be brief.' },
      { role: 'user', content: 'Explain caching.' },
      { role: 'assistant', content: 'Caches keep copies.' },
      { role: 'user', content: 'Shorter please' },
    ]);
  });

  it('omits the system message when the system prompt is blank and sends options', async () => {
    setDraft({ system: '   ', user: 'Hi', maxTokensText: '100', sendUnredactedToCloud: true });
    render(<Playground />);
    // No {{placeholders}}: no variables editor.
    expect(screen.queryByLabelText(/Variables/)).toBeNull();
    await runAndStart();
    expect(starts[0]!.spec.messages).toEqual([{ role: 'user', content: 'Hi' }]);
    expect(starts[0]!.spec.opts).toEqual({ maxOutputTokens: 100, sendUnredactedToCloud: true });
  });

  it('ignores a max-token value that is not a positive number', async () => {
    setDraft({ maxTokensText: '0' });
    render(<Playground />);
    await runAndStart();
    expect(starts[0]!.spec.opts).toEqual({});
  });

  it.each([
    ['ollama', true, false, 'Free'],
    ['openai-compatible', true, false, '$0.00120'],
    ['openai-compatible', true, true, 'Cost unknown'],
  ] as const)(
    'shows %s cost (pricingKnown=%s, costUnknown=%s) as %s',
    async (provider, pricingKnown, costUnknown, shown) => {
      useAiLabStore.setState({
        providers: { p1: { ...PROVIDER, provider, pricingKnown } as AiLabProviderConfig },
      });
      render(<Playground />);
      await runAndStart();
      act(() => {
        starts[0]!.handlers.onChunk({
          type: 'usage',
          usage: { promptTokens: 1, completionTokens: 2, estimatedCostUSD: 0.0012, costUnknown },
        });
      });
      expect(screen.getByText(shown)).toBeInTheDocument();
    }
  );

  it('keeps what had arrived when the stream breaks off', async () => {
    render(<Playground />);
    await runAndStart();
    act(() => {
      starts[0]!.handlers.onChunk({ type: 'delta', text: 'Half an ans' });
      starts[0]!.handlers.onChunk({ type: 'error', message: 'connection lost' });
      starts[0]!.handlers.onEnd('error');
    });
    expect(screen.getByText('Half an ans')).toBeInTheDocument();
    expect(screen.getByText('connection lost')).toBeInTheDocument();
  });

  it('keeps a stream error as the cell result even when the stream then ends normally', async () => {
    render(<Playground />);
    await runAndStart();
    act(() => {
      starts[0]!.handlers.onChunk({ type: 'error', message: 'rate limited' });
      starts[0]!.handlers.onEnd('done');
    });
    expect(screen.getByText('rate limited')).toBeInTheDocument();
    expect(screen.getByText('Error')).toBeInTheDocument();
  });

  it('marks a cancelled stream as stopped', async () => {
    render(<Playground />);
    await runAndStart();
    act(() => starts[0]!.handlers.onEnd('cancelled'));
    expect(screen.getByText('Stopped before completion')).toBeInTheDocument();
  });

  it('shows a start failure in the cell and frees the Run button', async () => {
    setDraft({ selected: ['p1:m1', 'p1:m2'] });
    render(<Playground />);
    fireEvent.click(screen.getByRole('button', { name: /^Run on 2 models/ }));
    await waitFor(() => expect(starts).toHaveLength(2));
    await act(async () => starts[0]!.reject(new Error('too many streams')));
    await act(async () => starts[1]!.reject('plain failure'));
    expect(screen.getByText('too many streams')).toBeInTheDocument();
    expect(screen.getByText('plain failure')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Run on 2 models/ })).toBeEnabled();
  });

  it('Stop finalises a streaming cell, keeping its partial output out of saved cases', async () => {
    render(<Playground />);
    await runAndStart();
    act(() => starts[0]!.handlers.onChunk({ type: 'delta', text: 'partial' }));
    fireEvent.click(screen.getByRole('button', { name: /Stop/ }));
    expect(screen.getByText('Stopped before completion')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Save outputs as dataset/ }));
    expect(toastMock.error).toHaveBeenCalledWith('No finished outputs to save.');
  });

  it('copies and expands a cell', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(<Playground />);
    await runAndStart();
    act(() => {
      starts[0]!.handlers.onChunk({ type: 'delta', text: 'answer' });
      starts[0]!.handlers.onEnd('done');
    });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Copy output' })));
    expect(writeText).toHaveBeenCalledWith('answer');

    fireEvent.click(screen.getByRole('button', { name: 'Expand output' }));
    fireEvent.click(screen.getByRole('button', { name: 'Collapse output' }));
    expect(screen.getByRole('button', { name: 'Expand output' })).toBeInTheDocument();
  });

  it('drops the pending copy feedback when it unmounts', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const { unmount } = render(<Playground />);
    await runAndStart();
    act(() => {
      starts[0]!.handlers.onChunk({ type: 'delta', text: 'answer' });
      starts[0]!.handlers.onEnd('done');
    });
    vi.useFakeTimers();
    try {
      await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Copy output' })));
      expect(vi.getTimerCount()).toBeGreaterThan(0);
      unmount();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('saves finished outputs as a dataset and opens it from the toast', async () => {
    render(<Playground />);
    await runAndStart();
    act(() => {
      starts[0]!.handlers.onChunk({ type: 'delta', text: 'reference text' });
      starts[0]!.handlers.onEnd('done');
    });
    fireEvent.click(screen.getByRole('button', { name: /Save outputs as dataset/ }));
    const name = screen.getByLabelText('Dataset name');
    expect((name as HTMLInputElement).value).toMatch(/^Playground /);
    fireEvent.change(name, { target: { value: 'My set' } });
    fireEvent.keyDown(name, { key: 'Enter' });

    const datasets = Object.values(useAiLabStore.getState().datasets);
    expect(datasets).toHaveLength(1);
    expect(datasets[0]!.name).toBe('My set');
    expect(datasets[0]!.cases).toEqual([
      expect.objectContaining({ vars: { topic: 'caching' }, reference: 'reference text' }),
    ]);
    const [message, options] = toastMock.success.mock.calls[0]!;
    expect(message).toBe('Saved 1 case to “My set”');
    options.action.onClick();
    expect(useAiLabUiStore.getState()).toMatchObject({
      tab: 'datasets',
      datasetId: datasets[0]!.id,
    });
  });

  it('falls back to a default dataset name and lets the dialog be cancelled', async () => {
    render(<Playground />);
    await runAndStart();
    act(() => {
      starts[0]!.handlers.onChunk({ type: 'delta', text: 'out' });
      starts[0]!.handlers.onEnd('done');
    });
    fireEvent.click(screen.getByRole('button', { name: /Save outputs as dataset/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByLabelText('Dataset name')).toBeNull());
    expect(Object.keys(useAiLabStore.getState().datasets)).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: /Save outputs as dataset/ }));
    fireEvent.change(screen.getByLabelText('Dataset name'), { target: { value: '  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save dataset' }));
    expect(Object.values(useAiLabStore.getState().datasets)[0]!.name).toBe('From Playground');
  });
});

describe('Playground composition', () => {
  beforeEach(() => {
    starts.length = 0;
    useAiLabStore.setState({ providers: { p1: PROVIDER } });
    useAiLabUiStore.setState({ tab: 'playground' });
    setDraft({});
  });

  it('writes edits to the session draft', () => {
    render(<Playground />);
    fireEvent.change(screen.getByLabelText('System prompt'), { target: { value: 'sys' } });
    fireEvent.change(screen.getByLabelText('User prompt'), { target: { value: 'Use {{a}}' } });
    fireEvent.change(screen.getByLabelText(/Variables \(a\)/), { target: { value: '{"a":"1"}' } });
    fireEvent.change(screen.getByLabelText(/Max output tokens/), { target: { value: '42' } });
    fireEvent.click(screen.getByTestId('playground-send-unredacted'));
    expect(useAiLabUiStore.getState().playgroundDraft).toMatchObject({
      system: 'sys',
      user: 'Use {{a}}',
      varsText: '{"a":"1"}',
      maxTokensText: '42',
      sendUnredactedToCloud: true,
    });
  });

  it.each([
    ['{"topic": ', /Invalid JSON/],
    ['{"topic": 1}', /Variables must be a JSON object of string values/],
  ])('flags bad variables %s', (varsText, error) => {
    setDraft({ varsText });
    render(<Playground />);
    expect(screen.getByText(error)).toBeInTheDocument();
    expect(screen.getByLabelText(/Variables/)).toHaveAttribute('aria-invalid', 'true');
  });

  it('accepts empty variables', () => {
    setDraft({ varsText: '  ' });
    render(<Playground />);
    expect(screen.queryByText(/Invalid JSON/)).toBeNull();
  });

  it('runs on Cmd/Ctrl+Enter only', async () => {
    render(<Playground />);
    fireEvent.keyDown(window, { key: 'Enter' });
    expect(starts).toHaveLength(0);
    fireEvent.keyDown(window, { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(starts).toHaveLength(1));
    // A second shortcut while streaming does not start another run.
    fireEvent.keyDown(window, { key: 'Enter', metaKey: true });
    expect(starts).toHaveLength(1);
  });

  it('disables Run with no model selected and links to Models when none exist', () => {
    useAiLabStore.setState({ providers: {} });
    setDraft({ selected: [] });
    render(<Playground />);
    expect(screen.getByRole('button', { name: /^Run on 0 models/ })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Open Models' }));
    expect(useAiLabUiStore.getState().tab).toBe('providers');
  });
});

function started(index: number) {
  const start = starts[index];
  if (!start) throw new Error(`stream ${index} never started`);
  return start;
}

describe('Playground tools, temperature and tool results', () => {
  beforeEach(() => {
    starts.length = 0;
    useAiLabStore.setState({ providers: { p1: PROVIDER }, datasets: {} });
    setDraft({});
  });

  it('blocks a run on invalid tools JSON', () => {
    setDraft({ toolsText: '{not json' });
    render(<Playground />);
    expect(screen.getByRole('button', { name: /^Run on/ })).toBeDisabled();
    // The error sits in the collapsed options, which open to show it.
    expect(screen.getByRole('textbox', { name: /^Tools/ })).toBeVisible();
  });

  it('keeps the model options closed until one is set', () => {
    render(<Playground />);
    expect(screen.getByLabelText(/Max output tokens/)).not.toBeVisible();
  });

  it('sends tools, temperature and effort, then answers a tool call with a tool result', async () => {
    setDraft({
      effort: 'low',
      temperatureText: '0.3',
      toolsText:
        '[{"name":"get_weather","description":"Weather","inputSchema":{"type":"object","properties":{}}}]',
    });
    render(<Playground />);
    await runAndStart();
    expect(started(0).spec.opts).toMatchObject({
      effort: 'low',
      temperature: 0.3,
      tools: [expect.objectContaining({ name: 'get_weather' })],
    });
    act(() => {
      const chunk = started(0).handlers.onChunk as (ev: unknown) => void;
      chunk({ type: 'reasoning', block: { type: 'thinking', thinking: 'hm', signature: 's' } });
      chunk({ type: 'tool_call', id: 'call-1', name: 'get_weather', input: '{}' });
      started(0).handlers.onEnd('done');
    });
    const box = await screen.findByLabelText(/Tool result to 1 model/);
    fireEvent.change(box, { target: { value: '{"t":21}' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(starts).toHaveLength(2));
    const messages = started(1).spec.messages as Array<Record<string, unknown>>;
    expect(messages.at(-2)).toMatchObject({
      role: 'assistant',
      toolCalls: [{ id: 'call-1', name: 'get_weather', input: '{}' }],
      reasoning: [{ type: 'thinking' }],
    });
    expect(messages.at(-1)).toMatchObject({
      role: 'tool',
      toolCallId: 'call-1',
      content: '{"t":21}',
    });
  });
});
