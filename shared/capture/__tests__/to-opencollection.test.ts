// NB: schema-conformance against the renderer's `openCollectionSchema` is
// verified in `src/lib/opencollection/__tests__/capture-export.test.ts` — this
// module stays self-contained so `shared/` never imports from `src/`.
import { describe, expect, it } from 'vitest';
import { redactExchange } from '../secret-extractor';
import { countCapturedRequests, sessionToOpenCollection } from '../to-opencollection';
import type { CaptureSession } from '../types';

const rawSession: CaptureSession = {
  id: 's1',
  createdAt: 0,
  origin: 'https://app.example.com',
  exchanges: [
    {
      id: '1',
      protocol: 'rest',
      method: 'POST',
      url: 'https://api.example.com/users',
      startedAt: 0,
      request: {
        headers: [
          { name: 'content-type', value: 'application/json' },
          { name: 'Authorization', value: 'Bearer supersecrettoken123' },
        ],
        body: { text: '{"name":"ada"}', mimeType: 'application/json' },
      },
      response: { status: 201, headers: [] },
    },
    {
      id: '2',
      protocol: 'graphql',
      method: 'POST',
      url: 'https://api.example.com/graphql',
      startedAt: 0,
      graphql: { operationName: 'GetUser', operationType: 'query' },
      request: {
        headers: [{ name: 'content-type', value: 'application/json' }],
        body: { text: '{"query":"query GetUser { user { id } }"}' },
      },
    },
  ],
};

function redactSession(): CaptureSession {
  return { ...rawSession, exchanges: rawSession.exchanges.map((e) => redactExchange(e).exchange) };
}

describe('sessionToOpenCollection', () => {
  it('emits a v1.0.0 document with one item per exchange', () => {
    const doc = sessionToOpenCollection(redactSession(), { name: 'Captured' });
    expect(doc.opencollection).toBe('1.0.0');
    expect(doc.info.name).toBe('Captured');
    expect(doc.items).toHaveLength(2);
  });

  it('maps a REST exchange to an http item and references secrets, never plaintext', () => {
    const doc = sessionToOpenCollection(redactSession());
    const json = JSON.stringify(doc);
    expect(json).not.toContain('supersecrettoken123');
    const http = doc.items[0];
    expect(http?.info.type).toBe('http');
    if (!http || !('http' in http)) throw new Error('expected http item');
    expect(http.http.method).toBe('POST');
    const auth = http.http.headers?.find((h) => h.name === 'Authorization');
    expect(auth?.value).toBe('{{authorization}}');
  });

  it('maps a GraphQL exchange to a graphql item with the query', () => {
    const doc = sessionToOpenCollection(redactSession());
    const gql = doc.items[1];
    expect(gql?.info.type).toBe('graphql');
    if (!gql || !('graphql' in gql)) throw new Error('expected graphql item');
    expect(gql.graphql.query).toContain('GetUser');
  });

  it('declares captured secrets as secret environment variables', () => {
    const doc = sessionToOpenCollection(redactSession());
    const env = doc.config?.environments?.[0];
    expect(
      env?.variables?.some((v) => 'secret' in v && v.secret && v.name === 'authorization')
    ).toBe(true);
  });

  const single = (over: Partial<CaptureSession['exchanges'][number]>) =>
    sessionToOpenCollection({
      id: 's',
      createdAt: 0,
      exchanges: [
        {
          id: '1',
          protocol: 'graphql',
          method: 'POST',
          url: 'https://a.test/graphql',
          startedAt: 0,
          request: { headers: [] },
          ...over,
        },
      ],
    });

  it('keeps a GraphQL batch or persisted query as an http item with its body', () => {
    for (const text of ['[{"query":"{ a }"}]', '{"extensions":{"persistedQuery":{}}}']) {
      const [item] = single({ request: { headers: [], body: { text } } }).items;
      expect(item).toMatchObject({
        info: { type: 'http' },
        http: { body: { raw: { value: text } } },
      });
    }
  });

  it('leaves out headers the sender sets, and declares only request secrets', () => {
    const doc = single({
      protocol: 'websocket',
      request: {
        headers: [
          { name: 'Sec-WebSocket-Key', value: 'k' },
          { name: 'Host', value: 'a.test' },
          { name: 'Sec-WebSocket-Protocol', value: 'chat' },
          { name: 'Cookie', value: 'a=1' },
        ],
      },
      response: { status: 101, headers: [{ name: 'Set-Cookie', value: 'b=2' }] },
    });
    expect(doc.items[0]).toMatchObject({
      websocket: {
        headers: [
          { name: 'Sec-WebSocket-Protocol', value: 'chat' },
          { name: 'Cookie', value: '{{cookie}}' },
        ],
      },
    });
    expect(doc.config?.environments?.[0]?.variables).toEqual([{ secret: true, name: 'cookie' }]);
  });

  it('keeps the bytes of a binary body, and says when a credential was masked in it', () => {
    const itemFor = (bytes: string) =>
      single({ protocol: 'rest', request: { headers: [], body: { base64: btoa(bytes) } } })
        .items[0];
    expect(itemFor('\x00\xff')).toMatchObject({
      http: { body: { raw: { format: 'binary', value: 'AP8=' } } },
    });
    expect(itemFor('\x00\xff')?.info).not.toHaveProperty('description');
    const masked = itemFor('\x00\xff{"password":"p@ss!"}');
    expect(masked?.info).toHaveProperty('description', expect.stringContaining('masked'));
    expect(atob(JSON.parse(JSON.stringify(masked)).http.body.raw.value)).not.toContain('p@ss!');
  });

  it('exports a GET stream as an SSE request, and one that answers a POST as http', () => {
    const headers = [{ name: 'Authorization', value: 'Bearer abcdefghijkl' }];
    const stream = single({ protocol: 'sse', method: 'GET', request: { headers } });
    expect(stream.items).toEqual([]);
    expect(stream.extensions?.['x-restura-sse']).toMatchObject([
      { sse: { headers: [{ name: 'Authorization', value: '{{authorization}}' }] } },
    ]);
    expect(stream.config?.environments?.[0]?.variables).toHaveLength(1);
    expect(countCapturedRequests(stream)).toBe(1);
    const post = single({
      protocol: 'sse',
      method: 'POST',
      request: { headers: [], body: { text: '{}' } },
    });
    expect(post.items).toHaveLength(1);
    expect(post.extensions).toBeUndefined();
  });
});
