import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SseRequest } from '@/types';

const manager = vi.hoisted(() => ({ connect: vi.fn(), disconnect: vi.fn() }));
vi.mock('@/features/sse/lib/sseManager', () => ({ sseManager: manager }));

import type { ParsedSseEvent } from '@shared/protocol/sse-stream-reader';
import { protocolRegistry } from '@/features/registry/registry';
import type { ProtocolStreamHandle } from '@/features/registry/types';
import SseClient from '@/features/sse/components/SseClient';
import { runSseRequest, type SseStartStream } from '@/features/sse/lib/sseRunRequest';
import { sseProtocolMeta } from '@/features/sse/protocolMeta';
import { useSseStore } from '@/features/sse/store/useSseStore';
import { createStreamSequence } from '@/lib/shared/streaming/streamSession';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useRequestStore } from '@/store/useRequestStore';

/** A stream that delivers two events and ends: the run's real capture and script path. */
const startStream = vi.fn<SseStartStream>(async () => {
  const sequence = createStreamSequence<ParsedSseEvent>();
  sequence.push({ data: '{"n":1}' } as ParsedSseEvent);
  sequence.push({ data: '{"n":2}' } as ParsedSseEvent);
  sequence.end();
  return { events: sequence.iterate(), close: async () => {} } satisfies ProtocolStreamHandle;
});

beforeAll(() => {
  if (!protocolRegistry.get('sse')) {
    protocolRegistry.register({
      ...sseProtocolMeta,
      runRequest: (request, ctx) => runSseRequest(request, ctx, startStream),
    });
  }
});

function openSse(patch: Partial<SseRequest> = {}) {
  const req: SseRequest = {
    id: 'sse-1',
    name: 'Stream',
    type: 'sse',
    url: 'https://stream.example.com/events',
    headers: [],
    params: [],
    auth: { type: 'none' },
    ...patch,
  };
  useRequestStore.getState().openTab(req, { savedRequestId: 'item' });
}

const activeTab = () => {
  const s = useRequestStore.getState();
  return s.tabs.find((t) => t.id === s.activeTabId);
};

describe('SseClient scripts (#899)', () => {
  beforeEach(async () => {
    await useSseStore.persist.rehydrate();
    await useRequestStore.persist.rehydrate();
    manager.connect.mockReset();
    startStream.mockClear();
    useCollectionStore.setState({ collections: [] });
    useRequestStore.setState({ tabs: [], activeTabId: null, isLoading: false });
    useSseStore.setState({
      connections: {},
      summaries: {},
      activeConnectionId: null,
      connectionByTabId: {},
      searchQuery: '',
    });
  });

  it('runs a bounded capture with the test script and shows the test results', async () => {
    openSse({
      testScript:
        "rs.test('two events', () => rs.expect(rs.response.messages.count()).to.equal(2));",
    });
    render(<SseClient />);

    fireEvent.click(await screen.findByRole('button', { name: 'Run test script' }));

    await waitFor(() => {
      expect(activeTab()?.scriptResult?.test?.tests).toEqual([
        expect.objectContaining({ name: 'two events', passed: true }),
      ]);
    });
    expect(startStream).toHaveBeenCalledTimes(1);
    // The live Stream is not used by a run.
    expect(manager.connect).not.toHaveBeenCalled();
    expect(await screen.findByText(/Last run:/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /1 passed/ }));
    expect(screen.getByText('two events')).toBeInTheDocument();
  });

  it('edits both scripts on the tab request from the drawer', async () => {
    openSse();
    render(<SseClient />);
    fireEvent.click(await screen.findByRole('button', { name: 'Scripts' }));
    fireEvent.click(screen.getByRole('button', { name: /Insert template/ }));
    fireEvent.click(screen.getByRole('radio', { name: /^Test$/ }));
    fireEvent.click(screen.getByRole('button', { name: /Insert template/ }));
    const request = activeTab()?.request as SseRequest;
    expect(request.preRequestScript).toBeTruthy();
    expect(request.testScript).toBeTruthy();
  });

  it('does not run without a URL', async () => {
    openSse({ url: '' });
    render(<SseClient />);
    expect(await screen.findByRole('button', { name: 'Run test script' })).toBeDisabled();
  });
});
