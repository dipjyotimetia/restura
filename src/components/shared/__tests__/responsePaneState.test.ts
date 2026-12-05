import { describe, expect, it } from 'vitest';
import { resolveResponsePaneState } from '../responsePaneState';

describe('resolveResponsePaneState', () => {
  it('returns loading while in-flight without a partial body', () => {
    expect(resolveResponsePaneState(true, null)).toEqual({ status: 'loading' });
    expect(resolveResponsePaneState(true, undefined)).toEqual({ status: 'loading' });
  });

  it('returns ready for a partial streaming response even while loading', () => {
    const response = { partial: true, body: 'chunk' };
    expect(resolveResponsePaneState(true, response)).toEqual({
      status: 'ready',
      response,
    });
  });

  it('returns empty when idle with no response', () => {
    expect(resolveResponsePaneState(false, null)).toEqual({ status: 'empty' });
  });

  it('returns ready with the response payload', () => {
    const response = { body: '{"ok":true}' };
    expect(resolveResponsePaneState(false, response)).toEqual({
      status: 'ready',
      response,
    });
  });

  it('reports a cancelled send with no previous response as its own state', () => {
    expect(resolveResponsePaneState(false, null, { elapsedMs: 1200 })).toMatchInlineSnapshot(`
      {
        "elapsedMs": 1200,
        "status": "cancelled",
      }
    `);
  });

  it('keeps showing the previous response after a cancel, marked as cancelled', () => {
    const response = { id: 'r1' };
    expect(resolveResponsePaneState(false, response, { elapsedMs: 1200 })).toMatchInlineSnapshot(`
      {
        "cancelled": {
          "elapsedMs": 1200,
        },
        "response": {
          "id": "r1",
        },
        "status": "ready",
      }
    `);
  });

  it('ignores a cancel marker while a new send is loading', () => {
    expect(resolveResponsePaneState(true, null, { elapsedMs: 5 })).toEqual({ status: 'loading' });
  });
});
