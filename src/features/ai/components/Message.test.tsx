import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '@/features/ai/store';
import { Message } from './Message';
import { MessageList } from './MessageList';

const reply = (usage: ChatMessage['usage']): ChatMessage =>
  ({
    id: 'm1',
    role: 'assistant',
    text: 'Done.',
    status: 'done',
    createdAt: 0,
    ...(usage ? { usage } : {}),
  }) as ChatMessage;

describe('Message usage footer', () => {
  it('shows the estimated cost of a priced model', () => {
    render(
      <Message
        message={reply({ promptTokens: 3, completionTokens: 2, estimatedCostUSD: 0.0012 })}
      />
    );
    expect(screen.getByText('$0.0012')).toHaveAttribute('title', '3 tokens sent, 2 received');
  });

  it('shows an unpriced model as cost unknown, never $0', () => {
    render(
      <Message
        message={reply({
          promptTokens: 3,
          completionTokens: 2,
          estimatedCostUSD: 0,
          costUnknown: true,
        })}
      />
    );
    expect(screen.getByText('Cost unknown')).toBeTruthy();
    expect(screen.queryByText(/\$0\.0000/)).toBeNull();
  });
});

describe('Message states', () => {
  const message = (fields: Partial<ChatMessage>): ChatMessage => ({
    id: 'm2',
    role: 'assistant',
    text: '',
    status: 'done',
    createdAt: 0,
    ...fields,
  });

  it('renders a user message without the AI footer', () => {
    render(<Message message={message({ role: 'user', text: 'Hello there' })} />);
    expect(screen.getByText('Hello there')).toBeTruthy();
    expect(screen.queryByText(/AI can be wrong/)).toBeNull();
  });

  it('shows an ellipsis while an empty reply is streaming, and no footer yet', () => {
    render(<Message message={message({ status: 'streaming' })} showCaveat />);
    expect(screen.getByText('…')).toBeTruthy();
    expect(screen.queryByText(/AI can be wrong/)).toBeNull();
  });

  it('shows the error message of a failed reply', () => {
    render(
      <Message
        message={message({ status: 'error', text: 'Partial', errorMessage: 'Rate limited' })}
      />
    );
    expect(screen.getByText('Partial')).toBeTruthy();
    expect(screen.getByText('Rate limited')).toBeTruthy();
    expect(screen.queryByText(/AI can be wrong/)).toBeNull();
  });

  it('a failed reply with no error message or text renders nothing extra', () => {
    const { container } = render(<Message message={message({ status: 'error' })} />);
    expect(container.textContent).toBe('');
  });

  it('a finished reply without usage shows only the verification caveat', () => {
    render(<Message message={message({ text: 'Answer' })} showCaveat />);
    expect(screen.getByText(/AI can be wrong/)).toBeTruthy();
    expect(screen.queryByTitle(/tokens sent/)).toBeNull();
  });
});

describe('Message actions and markdown (M6)', () => {
  const assistant = (fields: Partial<ChatMessage>): ChatMessage => ({
    id: 'm3',
    role: 'assistant',
    text: 'Use **bold** and `code`.',
    status: 'done',
    createdAt: 0,
    ...fields,
  });

  it('renders a finished assistant reply as markdown, with raw HTML escaped', () => {
    const { container } = render(
      <Message message={assistant({ text: '**bold** <img src=x onerror=alert(1)>' })} />
    );
    expect(container.querySelector('strong')?.textContent).toBe('bold');
    expect(container.querySelector('img')).toBeNull();
  });

  it('copies the reply text', () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(<Message message={assistant({})} />);
    fireEvent.click(screen.getByRole('button', { name: 'Copy reply' }));
    expect(writeText).toHaveBeenCalledWith('Use **bold** and `code`.');
  });

  it('offers Retry when given onRetry, for a failed reply', () => {
    const onRetry = vi.fn();
    render(
      <Message
        message={assistant({ status: 'error', text: '', errorMessage: 'Boom' })}
        onRetry={onRetry}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it('no Retry without onRetry', () => {
    render(<Message message={assistant({})} />);
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });
});

describe('MessageList (M7)', () => {
  it('is a polite live log', () => {
    render(<MessageList messages={[]} />);
    expect(screen.getByRole('log')).toHaveAttribute('aria-live', 'polite');
  });

  it('says once, on the latest reply, that AI can be wrong', () => {
    render(
      <MessageList
        messages={[
          { ...reply(undefined), id: 'a', text: 'First' },
          { ...reply(undefined), id: 'b', text: 'Second' },
        ]}
      />
    );
    expect(screen.getAllByText(/AI can be wrong/)).toHaveLength(1);
  });
});

describe('Message stop reasons and streaming', () => {
  it('tells the user a reply was cut off at the output limit', () => {
    render(<Message message={{ ...reply(undefined), stopReason: 'max_tokens' }} />);
    expect(screen.getByRole('note').textContent).toMatch(
      /Cut off at the output token limit\. The reply is incomplete/
    );
  });

  it('shows no notice for a normal end of turn', () => {
    render(<Message message={{ ...reply(undefined), stopReason: 'end' }} />);
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('shows cached prompt tokens in the usage footer', () => {
    render(
      <Message
        message={reply({
          promptTokens: 3,
          completionTokens: 2,
          estimatedCostUSD: 0.001,
          cacheReadTokens: 1200,
        })}
      />
    );
    expect(screen.getByTitle('3 tokens sent, 2 received, 1,200 cached')).toBeTruthy();
  });

  it('renders markdown while the reply is still streaming', () => {
    const { container } = render(
      <Message message={{ ...reply(undefined), text: '**bold** text', status: 'streaming' }} />
    );
    expect(container.querySelector('strong')?.textContent).toBe('bold');
  });

  it('drops the pending copy feedback when it unmounts', async () => {
    vi.useFakeTimers();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    try {
      const { unmount } = render(<Message message={reply(undefined)} />);
      await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Copy reply' })));
      expect(vi.getTimerCount()).toBeGreaterThan(0);
      unmount();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
