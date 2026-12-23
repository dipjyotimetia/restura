import { describe, expect, it } from 'vitest';
import { sessionToHar } from '../to-har';
import type { CaptureSession } from '../types';

const session: CaptureSession = {
  id: 's1',
  createdAt: 0,
  exchanges: [
    {
      id: '1',
      protocol: 'rest',
      method: 'POST',
      url: 'https://api.example.com/users',
      startedAt: 1700000000000,
      request: {
        headers: [{ name: 'content-type', value: 'application/json' }],
        body: { text: '{"name":"ada"}', mimeType: 'application/json' },
      },
      response: { status: 201, statusText: 'Created', headers: [] },
    },
  ],
};

describe('sessionToHar', () => {
  it('produces a HAR 1.2 log with one entry', () => {
    const har = sessionToHar(session);
    expect(har.log.version).toBe('1.2');
    expect(har.log.entries).toHaveLength(1);
    expect(har.log.entries[0]?.request.method).toBe('POST');
    expect(har.log.entries[0]?.request.url).toBe('https://api.example.com/users');
    expect(har.log.entries[0]?.response.status).toBe(201);
  });

  it('takes the body type from the headers when the capture has none', () => {
    const [ex] = session.exchanges;
    if (!ex) throw new Error('no exchange');
    const captured = { ...ex, request: { ...ex.request, body: { text: 'a=1' } } };
    const har = sessionToHar({ ...session, exchanges: [captured] });
    expect(har.log.entries[0]?.request.postData?.mimeType).toBe('application/json');
  });

  it('writes a binary request body as base64', () => {
    const [ex] = session.exchanges;
    if (!ex) throw new Error('no exchange');
    const request = { headers: [], body: { base64: 'AP8BAg==' } };
    const har = sessionToHar({ ...session, exchanges: [{ ...ex, request }] });
    expect(har.log.entries[0]?.request).toMatchObject({
      bodySize: 4,
      postData: { text: 'AP8BAg==', encoding: 'base64' },
    });
  });

  it('marks a binary response as base64 and counts bytes, not characters', () => {
    const [ex] = session.exchanges;
    if (!ex) throw new Error('no exchange');
    const withBody = (body: object) =>
      sessionToHar({
        ...session,
        exchanges: [{ ...ex, response: { status: 200, headers: [], body } }],
      }).log.entries[0]?.response.content;
    expect(withBody({ base64: 'AP8BAg==' })).toMatchObject({
      size: 4,
      text: 'AP8BAg==',
      encoding: 'base64',
    });
    expect(withBody({ text: 'é' })).toMatchObject({ size: 2, text: 'é' });
  });

  it('writes frames the way Chrome DevTools does', () => {
    const [ex] = session.exchanges;
    if (!ex) throw new Error('no exchange');
    const frames = [
      {
        direction: 'received' as const,
        opcode: 2,
        payload: { base64: 'AQID' },
        at: 1_700_000_000_500,
      },
    ];
    const har = sessionToHar({ ...session, exchanges: [{ ...ex, frames }] });
    expect(har.log.entries[0]?._webSocketMessages).toEqual([
      { type: 'receive', time: 1_700_000_000.5, opcode: 2, data: 'AQID' },
    ]);
  });
});
