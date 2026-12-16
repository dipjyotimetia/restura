import { describe, expect, it } from 'vitest';
import {
  parseStreamPayload,
  readSseErrorBody,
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

describe('readSseErrorBody', () => {
  const enc = new TextEncoder();
  const streamOf = (chunks: string[], keepOpen = false) => {
    const cancelled = { value: false };
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const c of chunks) controller.enqueue(enc.encode(c));
        if (!keepOpen) controller.close();
      },
      cancel() {
        cancelled.value = true;
      },
    });
    return { body, cancelled };
  };

  it('reads a whole body', async () => {
    const { body } = streamOf(['{"error":', '"denied"}']);
    await expect(readSseErrorBody(body)).resolves.toEqual({
      text: '{"error":"denied"}',
      bytes: 18,
      truncated: false,
    });
  });

  it('gives an empty body for none', async () => {
    await expect(readSseErrorBody(null)).resolves.toEqual({ text: '', bytes: 0, truncated: false });
  });

  it('stops at the byte cap and cancels the upstream', async () => {
    const { body, cancelled } = streamOf(['abcd', 'efgh'], true);
    await expect(readSseErrorBody(body, { maxBytes: 6 })).resolves.toEqual({
      text: 'abcdef',
      bytes: 6,
      truncated: true,
    });
    expect(cancelled.value).toBe(true);
  });

  it('keeps what arrived when a body that never ends hits the time limit', async () => {
    const { body, cancelled } = streamOf(['data: busy\n\n'], true);
    await expect(readSseErrorBody(body, { timeoutMs: 20 })).resolves.toEqual({
      text: 'data: busy\n\n',
      bytes: 12,
      truncated: true,
    });
    expect(cancelled.value).toBe(true);
  });
});
