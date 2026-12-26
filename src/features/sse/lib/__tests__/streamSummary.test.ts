import { describe, expect, it } from 'vitest';
import {
  appendSseEventToSummary,
  createSseStreamSummary,
  MAX_COMBINED_TEXT_CHARS,
} from '../streamSummary';

const event = (eventName: string, data: string, timestamp = 100) => ({
  kind: 'event' as const,
  id: `${eventName}-${timestamp}`,
  event: eventName,
  data,
  timestamp,
});

const fold = (...events: Array<ReturnType<typeof event>>) =>
  events.reduce(appendSseEventToSummary, createSseStreamSummary());

describe('SSE stream summaries', () => {
  it('caps the combined text to its most recent characters', () => {
    const summary = fold(
      event('token', 'a'.repeat(MAX_COMBINED_TEXT_CHARS)),
      event('token', 'END', 200)
    );
    expect(summary.combinedText).toHaveLength(MAX_COMBINED_TEXT_CHARS);
    expect(summary.combinedText.endsWith('aEND')).toBe(true);
  });

  it('joins token events and the text, token or delta of JSON messages', () => {
    expect(
      fold(
        event('token', 'zero '),
        event('message', JSON.stringify({ text: 'first' })),
        event('message', JSON.stringify({ token: ' second', phase: 'plan' }), 200),
        event('message', JSON.stringify({ delta: ' third' }), 300)
      ).combinedText
    ).toBe('zero first second third');
  });

  it('lists each event name once, sorted', () => {
    expect(
      fold(event('token', 'a'), event('done', ''), event('token', 'b'), event('message', '{}'))
        .eventNames
    ).toEqual(['done', 'message', 'token']);
  });

  it('leaves messages without text, or that are not JSON, out of the combined text', () => {
    expect(
      fold(
        event('message', JSON.stringify({ ignored: true })),
        event('message', 'not json', 200),
        event('message', 'null', 250),
        event('progress', '50', 260),
        event('heartbeat', 'alive', 300)
      ).combinedText
    ).toBe('');
  });
});
