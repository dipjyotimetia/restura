import http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import {
  expandTemplate,
  isAllowedMockHost,
  type MockRoute,
  matchRoute,
  startMockServer,
  stopMockServer,
} from '../handlers/mock-server-handler';

const route = (over: Partial<MockRoute> & Pick<MockRoute, 'method' | 'path'>): MockRoute => ({
  status: 200,
  headers: {},
  body: '',
  ...over,
});

describe('matchRoute', () => {
  const routes: MockRoute[] = [
    route({ method: 'GET', path: '/users' }),
    route({ method: 'GET', path: '/users/:id' }),
    route({ method: 'POST', path: '/users' }),
    route({ method: '*', path: '/health' }),
  ];

  it('matches a placeholder that is only part of a segment', () => {
    const routes = [
      { method: 'GET', path: '/files/item-{id}.json', status: 200, headers: {}, body: '' },
    ];
    expect(matchRoute(routes, 'GET', '/files/item-7.json')).toBe(routes[0]);
    expect(matchRoute(routes, 'GET', '/files/other-7.json')).toBeNull();
  });

  it('reads a colon inside a segment as text, so custom verbs keep their own routes', () => {
    const verbs = ['commit', 'runQuery'].map((verb) => ({
      method: 'POST',
      path: `/v1/projects/:p/{doc}:${verb}`,
      status: 200,
      headers: {},
      body: verb,
    }));
    expect(matchRoute(verbs, 'POST', '/v1/projects/x/docs:runQuery')?.body).toBe('runQuery');
    expect(matchRoute(verbs, 'POST', '/v1/projects/x/docs')).toBeNull();
  });

  it('picks the most specific pattern, whatever the order', () => {
    const paths = ['/*', '/v1/:p/:doc', '/v1/:p/{doc}:commit', '/v1/shop/:doc'];
    const best = (pathname: string) =>
      matchRoute(
        paths.map((path) => ({ method: 'GET', path, status: 200, headers: {}, body: '' })),
        'GET',
        pathname
      )?.path;
    expect(best('/v1/x/d:commit')).toBe('/v1/:p/{doc}:commit');
    expect(best('/v1/shop/d')).toBe('/v1/shop/:doc');
    expect(best('/v1/x/d')).toBe('/v1/:p/:doc');
    expect(best('/other')).toBe('/*');
  });

  it('matches method + exact path', () => {
    expect(matchRoute(routes, 'GET', '/users')?.method).toBe('GET');
    expect(matchRoute(routes, 'POST', '/users')?.method).toBe('POST');
  });

  it('prefers an exact path over a param pattern', () => {
    // /users matches both '/users' and would not match '/users/:id'; ensure exact wins
    expect(matchRoute(routes, 'GET', '/users')?.path).toBe('/users');
  });

  it('matches :param segments', () => {
    expect(matchRoute(routes, 'GET', '/users/42')?.path).toBe('/users/:id');
  });

  it('matches wildcard method', () => {
    expect(matchRoute(routes, 'DELETE', '/health')?.path).toBe('/health');
  });

  it('returns null when nothing matches', () => {
    expect(matchRoute(routes, 'GET', '/nope')).toBeNull();
    expect(matchRoute(routes, 'PUT', '/users')).toBeNull();
  });

  it('matches a trailing wildcard', () => {
    const r = [route({ method: 'GET', path: '/static/*' })];
    expect(matchRoute(r, 'GET', '/static/js/app.js')?.path).toBe('/static/*');
  });
});

describe('expandTemplate', () => {
  it('replaces $randomUUID with a uuid', () => {
    const out = expandTemplate('{"id":"{{$randomUUID}}"}');
    expect(out).toMatch(/"id":"[0-9a-f-]{36}"/);
  });

  it('replaces $timestamp and $isoTimestamp', () => {
    expect(expandTemplate('{{$timestamp}}')).toMatch(/^\d+$/);
    expect(expandTemplate('{{$isoTimestamp}}')).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('leaves untemplated bodies unchanged', () => {
    expect(expandTemplate('{"static":true}')).toBe('{"static":true}');
  });
});

describe('isAllowedMockHost', () => {
  it.each([
    ['127.0.0.1:8080', true],
    ['localhost:8080', true],
    ['LocalHost:8080', true],
    ['[::1]:8080', true],
    ['evil.example:8080', false],
    ['127.0.0.1.evil.example:8080', false],
    ['127.0.0.1', false],
    ['127.0.0.1:9999', false],
    ['localhost', false],
    ['', false],
    [undefined, false],
  ])('%s -> %s', (host, ok) => {
    expect(isAllowedMockHost(host, 8080)).toBe(ok);
  });

  it.each([
    ['localhost', true],
    ['127.0.0.1', true],
    ['[::1]', true],
    ['localhost:80', true],
    ['evil.example', false],
  ])('port 80 accepts a port-less Host: %s -> %s', (host, ok) => {
    expect(isAllowedMockHost(host, 80)).toBe(ok);
  });
});

describe('mock server Host check', () => {
  afterEach(async () => {
    await stopMockServer();
  });

  function get(port: number, host: string): Promise<{ status: number; body: string }> {
    return new Promise((resolve, reject) => {
      const req = http.request(
        { host: '127.0.0.1', port, path: '/ping', headers: { host } },
        (res) => {
          let body = '';
          res.on('data', (c) => {
            body += c;
          });
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
        }
      );
      req.on('error', reject);
      req.end();
    });
  }

  it('serves loopback Host headers and refuses rebound hostnames with 421', async () => {
    const status = await startMockServer({
      collectionId: 'c',
      routes: [route({ method: 'GET', path: '/ping', body: 'pong' })],
    });
    const port = status.port as number;
    expect(await get(port, `127.0.0.1:${port}`)).toEqual({ status: 200, body: 'pong' });
    expect(await get(port, `localhost:${port}`)).toEqual({ status: 200, body: 'pong' });
    const bad = await get(port, `rebind.evil.example:${port}`);
    expect(bad.status).toBe(421);
    expect(bad.body).not.toContain('pong');
  });
});

describe('mock server CORS', () => {
  afterEach(async () => {
    await stopMockServer();
  });

  async function start() {
    const status = await startMockServer({
      collectionId: 'c',
      routes: [
        route({
          method: 'GET',
          path: '/ping',
          body: 'pong',
          headers: {
            'Access-Control-Allow-Origin': 'https://app.example',
            Vary: 'Accept',
            'X-Total': '3',
          },
        }),
      ],
    });
    return status.baseUrl as string;
  }
  // Node's fetch sends no Origin of its own, so the header is set by hand.
  const send = (url: string, origin: string, init: { method?: string; ask?: string } = {}) =>
    new Promise<http.IncomingMessage>((resolve, reject) => {
      const request = http.request(url, {
        method: init.method ?? 'GET',
        headers: {
          origin,
          ...(init.ask
            ? {
                'access-control-request-method': init.ask,
                'access-control-request-headers': 'content-type,x-team',
              }
            : {}),
        },
      });
      request.on('response', (res) => {
        res.resume();
        resolve(res);
      });
      request.on('error', reject);
      request.end();
    });

  it.each(['http://localhost:5173', 'http://127.0.0.1:3000', 'http://localhost'])(
    'lets a page on %s read responses, errors included',
    async (origin) => {
      const base = await start();
      const ok = await send(`${base}/ping`, origin);
      expect(ok.statusCode).toBe(200);
      expect(ok.headers['access-control-allow-origin']).toBe(origin);
      expect(ok.headers['access-control-expose-headers']).toContain('X-Total');
      expect(ok.headers.vary).toBe('Accept, Origin');
      const missing = await send(`${base}/nope`, origin);
      expect(missing.statusCode).toBe(404);
      expect(missing.headers['access-control-allow-origin']).toBe(origin);
    }
  );

  it('answers HEAD where it answers GET, and 404 elsewhere', async () => {
    const base = await start();
    const head = await send(`${base}/ping`, 'http://localhost:5173', { method: 'HEAD' });
    expect(head.statusCode).toBe(200);
    expect(head.headers['x-total']).toBe('3');
    const missing = await send(`${base}/nope`, 'http://localhost:5173', { method: 'HEAD' });
    expect(missing.statusCode).toBe(404);
  });

  it('answers the preflight of a page on this computer', async () => {
    const base = await start();
    const res = await send(`${base}/ping`, 'http://localhost:5173', {
      method: 'OPTIONS',
      ask: 'PATCH',
    });
    expect(res.statusCode).toBe(204);
    expect(res.headers).toMatchObject({
      'access-control-allow-origin': 'http://localhost:5173',
      'access-control-allow-methods': 'PATCH',
      'access-control-allow-headers': 'content-type,x-team',
    });
  });

  it.each([
    'https://evil.example',
    'http://localhost.evil.example',
    'http://evil.example:5173',
    'https://localhost:5173',
    'null',
  ])('allows nothing to %s', async (origin) => {
    const base = await start();
    const preflight = await send(`${base}/ping`, origin, { method: 'OPTIONS', ask: 'GET' });
    expect(preflight.statusCode).toBe(404);
    expect(preflight.headers['access-control-allow-origin']).toBeUndefined();
    const res = await send(`${base}/ping`, origin);
    // What was recorded is replayed as it was, not widened to this origin.
    expect(res.headers['access-control-allow-origin']).toBe('https://app.example');
  });
});

describe('mock server lifecycle serialization', () => {
  afterEach(async () => {
    await stopMockServer();
  });

  const canConnect = (port: number): Promise<boolean> =>
    new Promise((resolve) => {
      const req = http.get({ host: '127.0.0.1', port, path: '/' }, (res) => {
        res.resume();
        resolve(true);
      });
      req.on('error', () => resolve(false));
    });

  it('overlapping starts leave exactly one listener that Stop closes', async () => {
    const [a, b] = await Promise.all([
      startMockServer({ collectionId: 'a', routes: [] }),
      startMockServer({ collectionId: 'b', routes: [] }),
    ]);
    expect(await canConnect(a.port as number)).toBe(false);
    expect(await canConnect(b.port as number)).toBe(true);
    await stopMockServer();
    expect(await canConnect(b.port as number)).toBe(false);
  });
});
