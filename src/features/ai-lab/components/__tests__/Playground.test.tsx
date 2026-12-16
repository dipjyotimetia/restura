import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiLabProviderConfig } from '../../types';

type Handlers = {
  onChunk: (ev: { type: 'delta'; text: string }) => void;
  onEnd: (reason: 'done' | 'cancelled' | 'error') => void;
};
const starts = vi.hoisted(
  () =>
    [] as Array<{
      handlers: Handlers;
      resolve: (handle: { streamId: string; cancel: () => void }) => void;
    }>
);
vi.mock('../../lib/llmClient', () => ({
  specFor: (_cfg: unknown, model: string) => ({ model }),
  streamLlm: (_spec: unknown, handlers: Handlers) =>
    new Promise((resolve) => {
      starts.push({ handlers, resolve });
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
