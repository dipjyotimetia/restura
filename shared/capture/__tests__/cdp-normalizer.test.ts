import { describe, expect, it } from 'vitest';
import { bodyFromBase64, CdpNormalizer, MAX_FRAMES } from '../cdp-normalizer';
import { captureSessionSchema } from '../schema';
import restEvents from './fixtures/rest.json';
import sseEvents from './fixtures/sse.json';
import wsEvents from './fixtures/websocket.json';

type CdpEvent = { method: string; params: unknown };

function run(events: CdpEvent[]): CdpNormalizer {
  const n = new CdpNormalizer();
  for (const e of events) n.ingest(e.method, e.params);
  return n;
}

describe('CdpNormalizer', () => {
  it('assembles a REST exchange with request + response', () => {
    const ex = run(restEvents as CdpEvent[]).getExchanges();
    expect(ex).toHaveLength(1);
    expect(ex[0]?.method).toBe('POST');
    expect(ex[0]?.url).toBe('https://api.example.com/users?page=1');
    expect(ex[0]?.protocol).toBe('rest');
    expect(ex[0]?.response?.status).toBe(201);
    expect(ex[0]?.request.body?.text).toBe('{"name":"ada"}');
  });

  it('assembles a websocket exchange with frames', () => {
    const ex = run(wsEvents as CdpEvent[]).getExchanges();
    expect(ex).toHaveLength(1);
    expect(ex[0]?.protocol).toBe('websocket');
    expect(ex[0]?.url).toBe('wss://api.example.com/socket');
    expect(ex[0]?.frames).toHaveLength(2);
    expect(ex[0]?.frames?.[0]?.direction).toBe('sent');
    expect(ex[0]?.frames?.[1]?.direction).toBe('received');
  });

  it('assembles an sse exchange with message frames', () => {
    const ex = run(sseEvents as CdpEvent[]).getExchanges();
    expect(ex).toHaveLength(1);
    expect(ex[0]?.protocol).toBe('sse');
    expect(ex[0]?.frames).toHaveLength(2);
    expect(ex[0]?.frames?.[0]?.payload.text).toBe('{"tick":1}');
  });

  it('attaches a lazily-fetched response body', () => {
    const n = run(restEvents as CdpEvent[]);
    n.attachResponseBody('100.1', { text: '{"id":1}', mimeType: 'application/json' });
    expect(n.getExchanges()[0]?.response?.body?.text).toBe('{"id":1}');
  });

  it('converts monotonic frame timestamps to epoch ms (anchored to wallTime)', () => {
    // WS frames carry only a monotonic timestamp; the handshake event anchors it.
    const wsAt = run(wsEvents as CdpEvent[]).getExchanges()[0]?.frames?.[0]?.at ?? 0;
    expect(wsAt).toBeGreaterThan(1_600_000_000_000); // epoch ms (≈ 2020+), not raw monotonic
    const sseAt = run(sseEvents as CdpEvent[]).getExchanges()[0]?.frames?.[0]?.at ?? 0;
    expect(sseAt).toBeGreaterThan(1_600_000_000_000);
  });

  it('seed() re-hydrates exchanges without overwriting existing ids', () => {
    const n = new CdpNormalizer();
    n.seed([
      {
        id: 'seed-1',
        protocol: 'rest',
        method: 'GET',
        url: 'https://api.example.com/seeded',
        startedAt: 0,
        request: { headers: [] },
      },
    ]);
    for (const e of restEvents as CdpEvent[]) n.ingest(e.method, e.params);
    const ids = n.getExchanges().map((e) => e.id);
    expect(ids).toContain('seed-1');
    expect(ids).toContain('100.1');
  });

  const request = (method: string, url: string, extra: object = {}) => ({
    method: 'Network.requestWillBeSent',
    params: { requestId: '7', timestamp: 5, wallTime: 1005, request: { method, url }, ...extra },
  });

  it('keeps each hop of a redirect, without passing the POST body on', () => {
    const post = request('POST', 'https://a.test/login');
    Object.assign(post.params.request, { postData: 'user=ada' });
    const redirectResponse = { status: 302, headers: { Location: '/home' } };
    const [login, home] = run([
      post,
      request('GET', 'https://a.test/home', { redirectResponse }),
    ]).getExchanges();
    expect(login).toMatchObject({ method: 'POST', url: 'https://a.test/login' });
    expect(login?.request.body?.text).toBe('user=ada');
    expect(login?.response?.status).toBe(302);
    expect(home).toMatchObject({ id: '7', method: 'GET', url: 'https://a.test/home' });
    expect(home?.request.body).toBeUndefined();
    expect(home?.response).toBeUndefined();
  });

  it('clear() forgets exchanges but keeps the clock', () => {
    const n = run([request('GET', 'https://a.test/old')]);
    n.clear();
    expect(n.getExchanges()).toEqual([]);
    n.ingest('Network.webSocketCreated', { requestId: 'w', url: 'wss://a.test' });
    n.ingest('Network.webSocketFrameReceived', {
      requestId: 'w',
      timestamp: 6,
      response: { payloadData: 'hi' },
    });
    expect(n.getExchanges()[0]?.frames?.[0]?.at).toBe(1_006_000);
  });

  const response = (status: number, headers: object = {}) => ({
    method: 'Network.responseReceived',
    params: { requestId: '7', response: { status, statusText: 'x', headers } },
  });

  it('skips URLs that never reach a server', () => {
    const n = run([
      request('GET', `data:image/png;base64,${'A'.repeat(70_000)}`),
      request('GET', 'blob:https://a.test/1'),
      request('GET', 'chrome-extension://abc/x.js'),
    ]);
    expect(n.getExchanges()).toEqual([]);
  });

  it('always yields a session the schema accepts', () => {
    const long = 'x'.repeat(200_000);
    const { params } = request('LONGER-THAN-SIXTEEN-CHARS', `https://a.test/?q=${long}`);
    Object.assign(params.request, { headers: { [long]: long } });
    const n = run([{ method: 'Network.requestWillBeSent', params }, response(999, { a: long })]);
    const session = { id: 's', createdAt: 0, exchanges: n.getExchanges() };
    expect(captureSessionSchema.safeParse(session).success).toBe(true);
    expect(n.getExchanges()[0]?.response?.status).toBe(999);
  });

  const requestExtra = (Cookie: string) => ({
    method: 'Network.requestWillBeSentExtraInfo',
    params: { requestId: '7', headers: { Cookie, Host: 'a.test' } },
  });

  it('adds the cookies Chrome reports separately, in either order', () => {
    const responseExtra = {
      method: 'Network.responseReceivedExtraInfo',
      params: { requestId: '7', headers: { 'set-cookie': 'b=2', date: 'now' } },
    };
    const get = request('GET', 'https://a.test/');
    const orders = [
      [get, requestExtra('a=1'), responseExtra, response(200)],
      [requestExtra('a=1'), get, response(200), responseExtra],
    ];
    for (const events of orders) {
      const [ex] = run(events).getExchanges();
      expect(ex?.request.headers).toEqual([{ name: 'Cookie', value: 'a=1' }]);
      expect(ex?.response?.headers).toEqual([{ name: 'set-cookie', value: 'b=2' }]);
    }
  });

  it('gives each redirect hop its own cookies', () => {
    const [first, second] = run([
      request('GET', 'https://a.test/1'),
      requestExtra('hop=1'),
      requestExtra('hop=2'),
      request('GET', 'https://a.test/2', { redirectResponse: { status: 302, headers: {} } }),
    ]).getExchanges();
    expect(first?.request.headers).toEqual([{ name: 'Cookie', value: 'hop=1' }]);
    expect(second?.request.headers).toEqual([{ name: 'Cookie', value: 'hop=2' }]);
  });

  it('keeps a body that is not text as base64, and takes a late one', () => {
    const post = request('POST', 'https://a.test/');
    Object.assign(post.params.request, {
      postData: 'garbled',
      postDataEntries: [{ bytes: btoa('\x00\xff') }, { bytes: btoa('\x01') }],
    });
    expect(run([post]).getExchanges()[0]?.request.body).toEqual({ base64: btoa('\x00\xff\x01') });

    const n = run([request('POST', 'https://a.test/')]);
    const before = n.revisionOf('7');
    n.attachRequestBody('7', { text: '{"query":"{ me { id } }"}' });
    expect(n.getExchanges()[0]?.request.body?.text).toContain('me');
    expect(n.revisionOf('7')).toBeGreaterThan(before);
  });

  it('bodyFromBase64 keeps text readable and binary as it is', () => {
    expect(bodyFromBase64(btoa('ok\n'))).toEqual({ text: 'ok\n' });
    expect(bodyFromBase64('AP8B')).toEqual({ base64: 'AP8B' });
    expect(bodyFromBase64(btoa('\x01\x02'))).toEqual({ base64: btoa('\x01\x02') });
  });

  it('records the WebSocket handshake and marks binary frames as base64', () => {
    const [ex] = run([
      { method: 'Network.webSocketCreated', params: { requestId: 'w', url: 'wss://a.test' } },
      {
        method: 'Network.webSocketWillSendHandshakeRequest',
        params: { requestId: 'w', request: { headers: { 'Sec-WebSocket-Protocol': 'chat' } } },
      },
      {
        method: 'Network.webSocketHandshakeResponseReceived',
        params: { requestId: 'w', response: { status: 101, headers: {} } },
      },
      {
        method: 'Network.webSocketFrameReceived',
        params: { requestId: 'w', response: { opcode: 2, payloadData: 'AQID' } },
      },
    ]).getExchanges();
    expect(ex?.request.headers).toEqual([{ name: 'Sec-WebSocket-Protocol', value: 'chat' }]);
    expect(ex?.response?.status).toBe(101);
    expect(ex?.frames?.[0]?.payload).toEqual({ base64: 'AQID' });
  });

  it('keeps the newest frames of an endless socket', () => {
    const n = new CdpNormalizer();
    n.ingest('Network.webSocketCreated', { requestId: 'w', url: 'wss://a.test' });
    for (let i = 0; i <= MAX_FRAMES; i++) {
      n.ingest('Network.webSocketFrameReceived', {
        requestId: 'w',
        response: { opcode: 1, payloadData: String(i) },
      });
    }
    const [ex] = n.getExchanges();
    expect(ex?.frames).toHaveLength(MAX_FRAMES);
    expect(ex?.frames?.[0]?.payload.text).toBe('1');
    expect(ex?.framesTruncated).toBe(true);
  });

  it('records why a request got no response', () => {
    const failed = {
      method: 'Network.loadingFailed',
      params: { requestId: '7', errorText: 'net::ERR_FAILED' },
    };
    const get = request('GET', 'https://a.test/');
    expect(run([get, failed]).getExchanges()[0]?.error).toBe('net::ERR_FAILED');
    expect(run([get, response(200), failed]).getExchanges()[0]?.error).toBeUndefined();
  });
});
