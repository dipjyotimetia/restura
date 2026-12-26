import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { StrictMode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { formatClockTime } from '@/lib/shared/console-format';
import { useConsoleStore } from '@/store/useConsoleStore';
import type { GrpcRequest } from '@/types';
import * as streamingModule from '../../lib/grpcStreamingClient';
import { GrpcStreamingPanel } from '../GrpcStreamingPanel';

vi.mock('../../lib/grpcStreamingClient');
const scopedResolver = vi.hoisted(() => (s: string) => s);
vi.mock('@/lib/shared/activeRequestScopes', () => ({
  createActiveRequestTextResolver: vi.fn(() => scopedResolver),
}));

const mockRequest: GrpcRequest = {
  id: 'r1',
  name: 'Watch',
  type: 'grpc',
  methodType: 'server-streaming',
  url: 'https://example.com',
  service: 'svc.v1.Foo',
  method: 'Watch',
  metadata: [],
  message: '{}',
  auth: { type: 'none' },
};

const clientStreamRequest: GrpcRequest = {
  ...mockRequest,
  id: 'r2',
  name: 'Upload',
  methodType: 'client-streaming',
  method: 'Upload',
};

const bidiRequest: GrpcRequest = {
  ...mockRequest,
  id: 'r3',
  name: 'Chat',
  methodType: 'bidirectional-streaming',
  method: 'Chat',
};

/** A test handle that exposes manual control over inbound messages. */
function makeControlledHandle() {
  let pushMsg!: (m: unknown) => void;
  let endMessages!: () => void;
  const sent: unknown[] = [];

  const messages = (async function* () {
    const buffer: unknown[] = [];
    let resolver: (() => void) | null = null;
    let finished = false;
    pushMsg = (m) => {
      buffer.push(m);
      resolver?.();
      resolver = null;
    };
    endMessages = () => {
      finished = true;
      resolver?.();
      resolver = null;
    };
    while (true) {
      while (buffer.length > 0) {
        yield buffer.shift();
      }
      if (finished) return;
      await new Promise<void>((res) => {
        resolver = res;
      });
    }
  })();

  const handle = {
    messages,
    send: vi.fn(async (m: unknown) => {
      sent.push(m);
    }),
    closeSend: vi.fn(() => {
      // Caller may follow with pushMsg() to simulate the unary response.
    }),
    cancel: vi.fn(() => {
      endMessages();
    }),
    done: new Promise<{
      headers: Record<string, string>;
      trailers: Record<string, string>;
      status: number;
    }>(() => {
      /* never resolves — controlled via cancel / endMessages */
    }),
  };

  return { handle, pushMsg: (m: unknown) => pushMsg(m), endMessages: () => endMessages(), sent };
}

describe('GrpcStreamingPanel', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    useConsoleStore.setState({ frames: [] });
  });

  it('resolves with the active request scope (env chain, collection, folders, secret rule)', async () => {
    const { createActiveRequestTextResolver } = await import('@/lib/shared/activeRequestScopes');
    const { handle } = makeControlledHandle();
    vi.mocked(streamingModule.startGrpcStream).mockResolvedValue(handle as never);
    render(<GrpcStreamingPanel request={mockRequest} />);
    fireEvent.click(screen.getByRole('button', { name: /start stream/i }));
    await waitFor(() =>
      expect(streamingModule.startGrpcStream).toHaveBeenCalledWith(
        expect.objectContaining({ resolveVariables: scopedResolver })
      )
    );
    expect(createActiveRequestTextResolver).toHaveBeenCalled();
  });

  // GRPC-3 (#879): the request's deadline is forwarded — "No deadline" (0)
  // included — instead of the transport's 30s default.
  it.each([
    [undefined, 30000],
    [5000, 5000],
    [0, 0],
  ])('starts the stream with the request deadline (timeout %s → %s)', async (timeout, expected) => {
    const { handle } = makeControlledHandle();
    vi.mocked(streamingModule.startGrpcStream).mockResolvedValue(handle as never);
    render(<GrpcStreamingPanel request={{ ...mockRequest, timeout }} />);
    fireEvent.click(screen.getByRole('button', { name: /start stream/i }));
    await waitFor(() =>
      expect(streamingModule.startGrpcStream).toHaveBeenCalledWith(
        expect.objectContaining({ timeoutMs: expected })
      )
    );
  });

  it('starts streaming and renders messages as they arrive', async () => {
    async function* messageGen() {
      yield { i: 1 };
      yield { i: 2 };
    }
    const handle = {
      messages: messageGen(),
      send: vi.fn().mockRejectedValue(new Error('not supported')),
      closeSend: vi.fn(),
      cancel: vi.fn(),
      done: Promise.resolve({ headers: {}, trailers: {}, status: 0 }),
    };
    vi.mocked(streamingModule.startGrpcStream).mockResolvedValue(handle as never);

    render(<GrpcStreamingPanel request={mockRequest} />);
    fireEvent.click(screen.getByRole('button', { name: /start stream/i }));

    await waitFor(() => {
      expect(screen.getByText(/"i": 1/)).toBeInTheDocument();
      expect(screen.getByText(/"i": 2/)).toBeInTheDocument();
    });
  });

  it('cancels a stream that is still opening', async () => {
    const { handle } = makeControlledHandle();
    let open: (h: unknown) => void = () => {};
    vi.mocked(streamingModule.startGrpcStream).mockReturnValue(
      new Promise((resolve) => {
        open = resolve as typeof open;
      }) as never
    );
    render(<GrpcStreamingPanel request={mockRequest} />);
    fireEvent.click(screen.getByRole('button', { name: /start stream/i }));
    fireEvent.click(screen.getByRole('button', { name: /cancel stream/i }));
    open(handle);
    await waitFor(() => expect(handle.cancel).toHaveBeenCalled());
    expect(screen.getByRole('button', { name: 'Start stream' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('the end of a cancelled stream does not close the one started after it', async () => {
    let endFirst: (final: unknown) => void = () => {};
    async function* none() {}
    const first = {
      messages: none(),
      send: vi.fn(),
      closeSend: vi.fn(),
      cancel: vi.fn(),
      done: new Promise((resolve) => {
        endFirst = resolve;
      }),
    };
    const second = makeControlledHandle();
    vi.mocked(streamingModule.startGrpcStream)
      .mockResolvedValueOnce(first as never)
      .mockResolvedValueOnce(second.handle as never);
    render(<GrpcStreamingPanel request={mockRequest} />);
    fireEvent.click(screen.getByRole('button', { name: /start stream/i }));
    await waitFor(() => expect(useConsoleStore.getState().frames).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: /cancel stream/i }));
    fireEvent.click(screen.getByRole('button', { name: /start stream/i }));
    await waitFor(() => expect(useConsoleStore.getState().frames).toHaveLength(2));
    endFirst({ headers: {}, trailers: {}, status: 1 });
    await waitFor(() =>
      expect(useConsoleStore.getState().frames.map((f) => f.payload)).toContain('stream cancelled')
    );
    expect(screen.getByRole('button', { name: 'Cancel stream' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a non-OK final status is an error, with code name and server message', async () => {
    async function* none() {}
    vi.mocked(streamingModule.startGrpcStream).mockResolvedValue({
      messages: none(),
      send: vi.fn(),
      closeSend: vi.fn(),
      cancel: vi.fn(),
      done: Promise.resolve({
        headers: {},
        trailers: {},
        status: 5,
        statusMessage: 'user 42 missing',
      }),
    } as never);
    render(<GrpcStreamingPanel request={mockRequest} />);
    fireEvent.click(screen.getByRole('button', { name: /start stream/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent('NOT_FOUND (5): user 42 missing');
    expect(screen.getByRole('button', { name: 'Start stream' })).toBeInTheDocument();
  });

  it('shows how many frames the 500-message cap dropped', async () => {
    async function* many() {
      for (let i = 0; i < 503; i++) yield { i };
    }
    vi.mocked(streamingModule.startGrpcStream).mockResolvedValue({
      messages: many(),
      send: vi.fn(),
      closeSend: vi.fn(),
      cancel: vi.fn(),
      done: Promise.resolve({ headers: {}, trailers: {}, status: 0 }),
    } as never);
    render(<GrpcStreamingPanel request={mockRequest} />);
    fireEvent.click(screen.getByRole('button', { name: /start stream/i }));
    expect(await screen.findByText(/3 messages dropped/)).toBeInTheDocument();
  });

  it('counts dropped frames exactly once under StrictMode (pure state updater)', async () => {
    async function* many() {
      for (let i = 0; i < 503; i++) yield { i };
    }
    vi.mocked(streamingModule.startGrpcStream).mockResolvedValue({
      messages: many(),
      send: vi.fn(),
      closeSend: vi.fn(),
      cancel: vi.fn(),
      done: Promise.resolve({ headers: {}, trailers: {}, status: 0 }),
    } as never);
    render(
      <StrictMode>
        <GrpcStreamingPanel request={mockRequest} />
      </StrictMode>
    );
    fireEvent.click(screen.getByRole('button', { name: /start stream/i }));
    expect(await screen.findByText(/3 messages dropped/)).toBeInTheDocument();
  });

  it('bidi: invalid JSON names the parser error; Cmd/Ctrl+Enter sends', async () => {
    const { handle } = makeControlledHandle();
    vi.mocked(streamingModule.startGrpcStream).mockResolvedValue(handle as never);
    render(<GrpcStreamingPanel request={bidiRequest} />);
    fireEvent.click(screen.getByRole('button', { name: /start stream/i }));
    const box = await screen.findByRole('textbox', { name: 'Streaming message JSON' });
    fireEvent.change(box, { target: { value: '{ nope' } });
    fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true });
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/Message not sent: Invalid JSON in request message: .+/);
    expect(box).toHaveAttribute('aria-invalid', 'true');
    expect(box).toHaveAttribute('aria-describedby', alert.id);
    fireEvent.change(box, { target: { value: '{"a":1}' } });
    fireEvent.keyDown(box, { key: 'Enter', metaKey: true });
    await waitFor(() => expect(handle.send).toHaveBeenCalled());
  });

  it('renders error when stream fails to start', async () => {
    vi.mocked(streamingModule.startGrpcStream).mockRejectedValue(new Error('connect refused'));
    render(<GrpcStreamingPanel request={mockRequest} />);
    fireEvent.click(screen.getByRole('button', { name: /start stream/i }));
    await waitFor(() => {
      expect(screen.getByText(/connect refused/i)).toBeInTheDocument();
    });
  });

  it('cancel button calls handle.cancel()', async () => {
    async function* hangingGen() {
      yield { i: 1 };
      // Hang forever — represents an open server stream.
      await new Promise(() => {
        /* never resolves */
      });
    }
    const cancel = vi.fn();
    const handle = {
      messages: hangingGen(),
      send: vi.fn(),
      closeSend: vi.fn(),
      cancel,
      done: new Promise<never>(() => {
        /* never resolves */
      }),
    };
    vi.mocked(streamingModule.startGrpcStream).mockResolvedValue(handle as never);

    render(<GrpcStreamingPanel request={mockRequest} />);
    fireEvent.click(screen.getByRole('button', { name: /start stream/i }));
    // Wait for the streaming state to be visible (cancel button appears)
    const cancelButton = await screen.findByRole('button', { name: /cancel stream/i });
    fireEvent.click(cancelButton);
    expect(cancel).toHaveBeenCalled();
  });

  it('G-7: CANCELLED reached after user cancel (messages end) stays closed', async () => {
    const { handle, endMessages } = makeControlledHandle();
    let resolveDone!: (v: { headers: object; trailers: object; status: number }) => void;
    handle.done = new Promise((r) => {
      resolveDone = r as never;
    });
    handle.cancel = vi.fn(() => {
      endMessages();
      resolveDone({ headers: {}, trailers: {}, status: 1 });
    });
    vi.mocked(streamingModule.startGrpcStream).mockResolvedValue(handle as never);
    render(<GrpcStreamingPanel request={mockRequest} />);
    fireEvent.click(screen.getByRole('button', { name: /start stream/i }));
    fireEvent.click(await screen.findByRole('button', { name: /cancel stream/i }));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getByRole('button', { name: 'Start stream' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('bidi: sends record into outbound history and renders received frames with direction', async () => {
    const { handle, pushMsg, sent } = makeControlledHandle();
    vi.mocked(streamingModule.startGrpcStream).mockResolvedValue(handle as never);

    render(<GrpcStreamingPanel request={bidiRequest} />);
    fireEvent.click(screen.getByRole('button', { name: /start stream/i }));

    // Wait for streaming UI to mount.
    const sendBtn = await screen.findByRole('button', { name: /send message/i });

    // Send an outbound frame.
    const textarea = screen.getByLabelText(/streaming message json/i);
    fireEvent.change(textarea, { target: { value: '{"hi":"world"}' } });
    fireEvent.click(sendBtn);

    // Outbound frame rendered with direction marker.
    await waitFor(() => {
      const outFrames = screen.getAllByTestId('grpc-frame-out');
      expect(outFrames).toHaveLength(1);
      expect(outFrames[0]?.textContent).toContain('"hi": "world"');
    });
    expect(sent).toEqual([{ hi: 'world' }]);

    // Simulate server reply, verify it renders as inbound.
    pushMsg({ echo: 'hi' });
    await waitFor(() => {
      const inFrames = screen.getAllByTestId('grpc-frame-in');
      expect(inFrames).toHaveLength(1);
      expect(inFrames[0]?.textContent).toContain('"echo": "hi"');
    });
  });

  it('mirrors stream lifecycle, outbound, and inbound frames into the unified console', async () => {
    const { handle, pushMsg } = makeControlledHandle();
    vi.mocked(streamingModule.startGrpcStream).mockResolvedValue(handle as never);

    render(<GrpcStreamingPanel request={bidiRequest} />);
    fireEvent.click(screen.getByRole('button', { name: /start stream/i }));

    // 'stream opened' system frame lands as soon as the handle is created.
    await waitFor(() => {
      const frames = useConsoleStore.getState().frames;
      expect(
        frames.some((f) => f.direction === 'system' && f.payload.includes('stream opened'))
      ).toBe(true);
    });

    const sendBtn = await screen.findByRole('button', { name: /send message/i });
    const textarea = screen.getByLabelText(/streaming message json/i);
    fireEvent.change(textarea, { target: { value: '{"hi":"world"}' } });
    fireEvent.click(sendBtn);
    pushMsg({ echo: 'hi' });

    await waitFor(() => {
      const frames = useConsoleStore.getState().frames.filter((f) => f.protocol === 'grpc');
      expect(frames.some((f) => f.direction === 'out' && f.payload.includes('"hi": "world"'))).toBe(
        true
      );
      expect(frames.some((f) => f.direction === 'in' && f.payload.includes('"echo": "hi"'))).toBe(
        true
      );
      // All frames from one invocation share a connection id and the method label.
      const connIds = new Set(frames.map((f) => f.connectionId));
      expect(connIds.size).toBe(1);
      expect(frames.every((f) => f.label === 'svc.v1.Foo/Chat')).toBe(true);
    });
  });

  it('client-streaming: Finish sending calls closeSend and says the response is awaited', async () => {
    const { handle, pushMsg } = makeControlledHandle();
    vi.mocked(streamingModule.startGrpcStream).mockResolvedValue(handle as never);

    render(<GrpcStreamingPanel request={clientStreamRequest} />);
    fireEvent.click(screen.getByRole('button', { name: /start stream/i }));

    // Send a couple of outbound frames.
    const textarea = await screen.findByLabelText(/streaming message json/i);
    fireEvent.change(textarea, { target: { value: '{"n":1}' } });
    fireEvent.click(screen.getByRole('button', { name: /send message/i }));
    fireEvent.change(textarea, { target: { value: '{"n":2}' } });
    fireEvent.click(screen.getByRole('button', { name: /send message/i }));

    await waitFor(() => {
      expect(screen.getAllByTestId('grpc-frame-out')).toHaveLength(2);
    });

    // Click "Done sending" (the End button's label changes for client-streaming).
    fireEvent.click(screen.getByRole('button', { name: /finish sending/i }));
    expect(handle.closeSend).toHaveBeenCalled();

    // Status switches to "Awaiting response" until the server replies.
    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent("Waiting for the server's response");
    });

    // Server sends single summary reply — status should close.
    pushMsg({ summary: { count: 2 } });
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start stream' })).toBeInTheDocument();
      const inFrames = screen.getAllByTestId('grpc-frame-in');
      expect(inFrames).toHaveLength(1);
    });
  });

  it('stamps each frame with the shared clock time and collapses long bodies', async () => {
    const at = Date.UTC(2026, 0, 1, 10, 0, 0, 42);
    const now = vi.spyOn(Date, 'now').mockReturnValue(at);
    const long = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`k${i}`, i]));
    async function* messageGen() {
      yield long;
    }
    const handle = {
      messages: messageGen(),
      send: vi.fn(),
      closeSend: vi.fn(),
      cancel: vi.fn(),
      done: Promise.resolve({ headers: {}, trailers: {}, status: 0 }),
    };
    vi.mocked(streamingModule.startGrpcStream).mockResolvedValue(handle as never);
    render(<GrpcStreamingPanel request={mockRequest} />);
    fireEvent.click(screen.getByRole('button', { name: /start stream/i }));
    const frame = await screen.findByTestId('grpc-frame-in');
    now.mockRestore();
    expect(frame).toHaveTextContent(formatClockTime(at));
    const expand = within(frame).getByRole('button', { name: /show all 42 lines/i });
    expect(expand).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(expand);
    expect(within(frame).getByRole('button', { name: /show less/i })).toHaveAttribute(
      'aria-expanded',
      'true'
    );
  });
});
