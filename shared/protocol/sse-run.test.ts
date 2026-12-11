import { describe, expect, it } from 'vitest';
import {
  parseStreamPayload,
  SSE_RUN_DEFAULT_DURATION_MS,
  sseEventFilter,
  sseEventName,
  streamScriptFields,
} from './sse-run';

describe('sse-run', () => {
  it('defaults the capture window to 5 s', () => {
    expect(SSE_RUN_DEFAULT_DURATION_MS).toBe(5000);
  });

  it('names an event with no event field "message"', () => {
    expect(sseEventName(undefined)).toBe('message');
    expect(sseEventName('')).toBe('message');
    expect(sseEventName('tick')).toBe('tick');
  });

  it('keeps every event without a filter, else only the listed names', () => {
    expect(sseEventFilter(undefined)).toBeNull();
    expect(sseEventFilter([])).toBeNull();
    const keep = sseEventFilter(['tick']);
    expect(keep?.('tick')).toBe(true);
    expect(keep?.('message')).toBe(false);
  });

  it('parses JSON payloads and keeps other text as is', () => {
    expect(parseStreamPayload('{"a":1}')).toEqual({ a: 1 });
    expect(parseStreamPayload('plain')).toBe('plain');
    expect(parseStreamPayload('  ')).toBe('  ');
    expect(streamScriptFields(['1', 'x'])).toEqual({ messages: [1, 'x'], body: '1\nx' });
  });
});
