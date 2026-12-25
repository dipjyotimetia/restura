import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import GrpcStreamingControls, { GrpcStreamingMessages } from '../GrpcStreamingControls';

describe('GrpcStreamingMessages', () => {
  it('shows no dropped notice when nothing was evicted', () => {
    render(<GrpcStreamingMessages messages={['{"a":1}']} />);
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByText('Message 1')).toBeTruthy();
  });

  it('says how many messages were dropped and keeps absolute numbering', () => {
    render(<GrpcStreamingMessages messages={['{"n":4}', '{"n":5}']} dropped={3} />);
    expect(screen.getByRole('status').textContent).toMatch(/3 messages dropped/);
    expect(screen.getByText('Streaming messages received: 5')).toBeTruthy();
    expect(screen.getByText('Message 4')).toBeTruthy();
    expect(screen.getByText('Message 5')).toBeTruthy();
  });

  it('still shows the dropped notice when no messages are retained', () => {
    render(<GrpcStreamingMessages messages={[]} dropped={1} />);
    expect(screen.getByRole('status').textContent).toMatch(/1 message dropped/);
  });

  it('labels messages by original position when an oversized one left a gap', () => {
    render(
      <GrpcStreamingMessages
        messages={['{"n":1}', '{"n":2}', '{"n":4}']}
        dropped={1}
        positions={[1, 2, 4]}
      />
    );
    expect(screen.getByText('Message 1')).toBeTruthy();
    expect(screen.getByText('Message 2')).toBeTruthy();
    expect(screen.getByText('Message 4')).toBeTruthy();
    expect(screen.queryByText('Message 3')).toBeNull();
    expect(screen.getByText('Streaming messages received: 4')).toBeTruthy();
  });

  it('has the shared log tools: search, clear, freeze', () => {
    const onClear = vi.fn();
    const { rerender } = render(
      <GrpcStreamingMessages messages={['{"n":"alpha"}', '{"n":"beta"}']} onClear={onClear} />
    );
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search messages' }), {
      target: { value: 'beta' },
    });
    expect(screen.queryByText('Message 1')).toBeNull();
    expect(screen.getByText('Message 2')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Clear messages' }));
    expect(onClear).toHaveBeenCalled();

    fireEvent.change(screen.getByRole('searchbox', { name: 'Search messages' }), {
      target: { value: '' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Freeze message view' }));
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 10_000);
    rerender(
      <GrpcStreamingMessages
        messages={['{"n":"alpha"}', '{"n":"beta"}', '{"n":"gamma"}']}
        onClear={onClear}
      />
    );
    expect(screen.queryByText('Message 3')).toBeNull();
    expect(screen.getByText('1 new')).toBeTruthy();
    vi.restoreAllMocks();
  });
});

describe('GrpcStreamingControls', () => {
  const control = (sendText: (text: string) => string[] = () => []) => ({
    id: 'grpc-1',
    draft: '{ "n": 1 }',
    sendText: vi.fn(sendText),
    endStream: vi.fn(),
    cancelStream: vi.fn(),
  });
  const show = (c: ReturnType<typeof control>) =>
    render(
      <GrpcStreamingControls
        streamControl={c}
        methodType="bidirectional-streaming"
        onCancel={vi.fn()}
      />
    );
  const box = () => screen.getByRole('textbox', { name: 'Stream message JSON' });

  it('says why a message was not sent, wired to the input', () => {
    show(
      control(() => {
        throw new Error('Invalid JSON');
      })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Message not sent: Invalid JSON');
    expect(box()).toHaveAttribute('aria-invalid', 'true');
    expect(box()).toHaveAttribute('aria-describedby', alert.id);
    fireEvent.change(box(), { target: { value: '{}' } });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('names the keys that a sent message went without', () => {
    show(control(() => ['txt']));
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(screen.getByRole('status')).toHaveTextContent('Sent without txt: not in the schema');
    expect(box()).not.toHaveAttribute('aria-invalid');
  });

  it("starts with the request's message, and keeps what is typed across a remount", () => {
    const c = control();
    const { unmount } = show(c);
    expect(box()).toHaveValue('{ "n": 1 }');
    fireEvent.change(box(), { target: { value: '{"n":2}' } });
    unmount();
    show(c);
    fireEvent.keyDown(box(), { key: 'Enter', ctrlKey: true });
    expect(c.sendText).toHaveBeenCalledWith('{"n":2}');
    fireEvent.click(screen.getByRole('button', { name: 'End' }));
    expect(c.endStream).toHaveBeenCalledOnce();
  });
});
