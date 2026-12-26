import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useConsoleStore } from '@/store/useConsoleStore';
import { emitStreamEvent, useStreamTimelineStore } from '@/store/useStreamTimelineStore';
import StreamsTab from '../StreamsTab';

const download = vi.hoisted(() => vi.fn());
vi.mock('@/lib/shared/console-export', () => ({ downloadExportFile: download }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

/**
 * In-process stand-in for the `?worker` chunk: answers asynchronously with the
 * real worker message handler, or starts matching and never finishes (`hang`)
 * to exercise the time budget.
 */
const workerControl = vi.hoisted(() => ({ hang: false }));
vi.mock('@/lib/shared/timeline-regex-worker-factory', async () => {
  const { handleRegexMessage } = await import('@/lib/shared/timeline-regex');
  return {
    createTimelineRegexWorker: () => {
      const w = {
        onmessage: null as ((e: { data: unknown }) => void) | null,
        onerror: null,
        terminate: () => {},
        postMessage: (req: Parameters<typeof handleRegexMessage>[0]) => {
          setTimeout(() => {
            if (workerControl.hang) w.onmessage?.({ data: { id: req.id, started: true } });
            else handleRegexMessage(req, (data) => w.onmessage?.({ data }));
          }, 0);
        },
      };
      return w;
    },
  };
});

function seed() {
  act(() => {
    emitStreamEvent({
      ts: 1_000,
      protocol: 'websocket',
      connectionId: 'ws-conn-1',
      direction: 'out',
      label: 'text',
      payload: '{"cmd":"start","id":7}',
    });
    emitStreamEvent({
      ts: 1_250,
      protocol: 'mqtt',
      connectionId: 'mqtt-conn-1',
      direction: 'in',
      label: 'devices/7',
      payload: 'started',
      meta: { qos: 1 },
    });
    emitStreamEvent({
      ts: 2_000,
      protocol: 'kafka',
      connectionId: 'kafka-conn-1',
      direction: 'system',
      kind: 'error',
      payload: 'broker down',
    });
    useStreamTimelineStore.getState().flush();
  });
}

const rows = () => screen.queryAllByTestId('timeline-row');

describe('StreamsTab', () => {
  beforeEach(() => {
    download.mockReset();
    useStreamTimelineStore.getState().clear();
    useConsoleStore.getState().setCaptureEnabled(true);
  });

  it('shows the empty state before any stream traffic', () => {
    render(<StreamsTab />);
    expect(screen.getByText('No stream events yet')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Export JSONL' })).toBeNull();
  });

  it('interleaves events from every protocol with relative timing', () => {
    seed();
    render(<StreamsTab />);
    expect(rows()).toHaveLength(3);
    expect(within(rows()[1]!).getByText('+250ms')).toBeInTheDocument();
    expect(within(rows()[2]!).getByText('+750ms')).toBeInTheDocument();
  });

  it('filters by protocol chips and connection', () => {
    seed();
    render(<StreamsTab />);
    fireEvent.click(screen.getByRole('button', { name: 'MQTT', pressed: false }));
    expect(rows()).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'WS', pressed: false }));
    expect(rows()).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    expect(rows()).toHaveLength(3);
    fireEvent.change(screen.getByLabelText('Filter by connection'), {
      target: { value: 'kafka-conn-1' },
    });
    expect(rows()).toHaveLength(1);
  });

  it('searches by text, worker-backed regex and JSONPath', async () => {
    seed();
    render(<StreamsTab />);
    const input = screen.getByLabelText('Search stream events');
    fireEvent.change(input, { target: { value: 'start' } });
    expect(rows()).toHaveLength(2);

    fireEvent.click(screen.getByRole('radio', { name: 'Regex' }));
    // Built at runtime: hostile input data, not a regex this test runs.
    fireEvent.change(input, { target: { value: ['(a+', ')+'].join('') } });
    expect(screen.getByRole('alert')).toHaveTextContent(/nested/i);
    expect(rows()).toHaveLength(0);
    fireEvent.change(input, { target: { value: '^broker' } });
    await waitFor(() => expect(rows()).toHaveLength(1));
    // Events arriving later are searched incrementally.
    act(() => {
      emitStreamEvent({
        protocol: 'sse',
        connectionId: 's',
        direction: 'in',
        payload: 'broker up',
      });
      useStreamTimelineStore.getState().flush();
    });
    await waitFor(() => expect(rows()).toHaveLength(2));

    fireEvent.click(screen.getByRole('radio', { name: 'JSONPath' }));
    fireEvent.change(input, { target: { value: '$.cmd' } });
    expect(rows()).toHaveLength(1);
    fireEvent.change(input, { target: { value: '$.nope' } });
    expect(screen.getByText('No matching events')).toBeInTheDocument();
  });

  it('inspects an event and anchors relative timing to it', () => {
    seed();
    render(<StreamsTab />);
    fireEvent.click(rows()[1]!);
    expect(screen.getByText('devices/7', { selector: 'dd' })).toBeInTheDocument();
    expect(screen.getByText('qos')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /set anchor/i }));
    expect(within(rows()[0]!).getByText('-250ms')).toBeInTheDocument();
    expect(within(rows()[1]!).getByText('anchor')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /clear anchor/i }));
    expect(within(rows()[1]!).getByText('+250ms')).toBeInTheDocument();
    fireEvent.click(rows()[2]!);
    expect(screen.getByText('broker down', { selector: 'pre' })).toBeInTheDocument();
  });

  it('exports the filtered events as JSONL', () => {
    seed();
    render(<StreamsTab />);
    fireEvent.click(screen.getByRole('button', { name: 'Kafka', pressed: false }));
    fireEvent.click(screen.getByRole('button', { name: /jsonl/i }));
    expect(download).toHaveBeenCalledTimes(1);
    const file = download.mock.calls[0]![0] as { filename: string; contents: string };
    expect(file.filename).toMatch(/\.jsonl$/);
    const lines = file.contents.trimEnd().split('\n');
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!)).toMatchObject({ protocol: 'kafka', kind: 'error' });
  });

  it('protocol chips collapse back to All when none or every protocol is selected', () => {
    seed();
    render(<StreamsTab />);
    const mqtt = () => screen.getByRole('button', { name: 'MQTT' });
    fireEvent.click(mqtt());
    expect(rows()).toHaveLength(1);
    fireEvent.click(mqtt());
    expect(rows()).toHaveLength(3);
    for (const name of ['WS', 'Kafka', 'MQTT']) {
      fireEvent.click(screen.getByRole('button', { name }));
    }
    // Protocols without events have no chip.
    expect(screen.queryByRole('button', { name: 'SSE' })).toBeNull();
    // Selecting every protocol is the same as All — no chip stays pressed.
    expect(screen.getByRole('button', { name: 'MQTT' })).toHaveAttribute('aria-pressed', 'false');
    expect(rows()).toHaveLength(3);
  });

  it('caps rendered rows, previews long payloads and shows eviction and truncation', () => {
    act(() => {
      for (let i = 0; i < 505; i++) {
        emitStreamEvent({
          ts: i,
          protocol: 'sse',
          connectionId: 's',
          direction: 'in',
          payload: i === 504 ? 'L'.repeat(70 * 1024) : i === 503 ? '' : `e${i}`,
        });
      }
      useStreamTimelineStore.getState().flush();
      useStreamTimelineStore.setState({ evicted: 12 });
    });
    render(<StreamsTab />);
    expect(rows()).toHaveLength(500);
    expect(screen.getByText(/Showing the latest 500 of 505/)).toBeInTheDocument();
    expect(screen.getByText('12 oldest events dropped')).toBeInTheDocument();
    expect(within(rows()[498]!).getByText('(empty)')).toBeInTheDocument();
    expect(within(rows()[499]!).getByText(/L+…$/)).toBeInTheDocument();

    expect(screen.getByText('Select an event to see its payload')).toBeInTheDocument();
    fireEvent.click(rows()[498]!);
    expect(screen.getByText('(empty payload)')).toBeInTheDocument();
    fireEvent.click(rows()[499]!);
    expect(screen.getByText('Only the first 64 KB are kept.')).toBeInTheDocument();
  });

  it('a regex search that overruns its budget is reported, not hung on', async () => {
    seed();
    workerControl.hang = true;
    try {
      render(<StreamsTab />);
      fireEvent.click(screen.getByRole('radio', { name: 'Regex' }));
      fireEvent.change(screen.getByLabelText('Search stream events'), { target: { value: 'x+y' } });
      expect(await screen.findByText('Searching…')).toBeInTheDocument();
      expect(await screen.findByRole('alert', {}, { timeout: 2000 })).toHaveTextContent(
        /took too long/
      );
      expect(rows()).toHaveLength(0);
    } finally {
      workerControl.hang = false;
    }
  });

  it('drops a connection filter whose events are gone', () => {
    seed();
    render(<StreamsTab />);
    fireEvent.change(screen.getByLabelText('Filter by connection'), {
      target: { value: 'kafka-conn-1' },
    });
    const total = useStreamTimelineStore.getState().events.length;
    expect(rows().length).toBeLessThan(total);
    act(() => {
      useStreamTimelineStore.getState().clear();
      emitStreamEvent({ protocol: 'grpc', connectionId: 'g1', direction: 'in', payload: 'hi' });
      useStreamTimelineStore.getState().flush();
    });
    expect(rows()).toHaveLength(1);
    // One connection is nothing to choose from.
    expect(screen.queryByLabelText('Filter by connection')).toBeNull();
  });

  it('clears every filter from the no-match state', () => {
    seed();
    render(<StreamsTab />);
    fireEvent.change(screen.getByLabelText('Search stream events'), {
      target: { value: 'no-such' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(rows()).toHaveLength(3);
  });

  it('copies the selected payload', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    seed();
    render(<StreamsTab />);
    fireEvent.click(rows().at(-1)!);
    fireEvent.click(screen.getByRole('button', { name: 'Copy payload' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('broker down'));
    vi.unstubAllGlobals();
  });
});
