// @vitest-environment node
/**
 * Every JSON POST route must bound a chunked request body (no Content-Length)
 * while reading it — not only when a Content-Length is declared. The public,
 * unauthenticated /api/telemetry/error route is the sharpest case: before the
 * fix `req.json()` buffered an arbitrarily large chunked body into memory.
 */
import { describe, expect, it } from 'vitest';
import { createApp } from '../app';
import cloudflareApp from '../index';
import { WORKER_MAX_PROXY_BODY_BYTES } from '../shared/validate-body';

const app = createApp({
  tcpProxy: {} as never,
  websocketHandler: async (c) => c.text('x'),
});

const PROD_ENV = { WORKER_PROXY_TOKEN: 'test-proxy-token-0123456789-abcdefghij' };

/**
 * A chunked JSON-whitespace body of `totalChunks` chunks (finite, so a red run
 * against unbounded code terminates). `pulled` proves where the reader stopped.
 */
function chunkedBody(chunkBytes: number, totalChunks: number) {
  const state = { pulled: 0, cancelled: false };
  const chunk = new Uint8Array(chunkBytes).fill(0x20);
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      state.pulled++;
      if (state.pulled > totalChunks) controller.close();
      else controller.enqueue(chunk);
    },
    cancel() {
      state.cancelled = true;
    },
  });
  return { stream, state };
}

async function postChunked(
  path: string,
  chunkBytes: number,
  totalChunks: number,
  target: Pick<typeof app, 'request'> = app
) {
  const { stream, state } = chunkedBody(chunkBytes, totalChunks);
  const res = await target.request(
    path,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-restura-proxy-token': 'test-proxy-token-0123456789-abcdefghij',
      },
      body: stream,
      duplex: 'half',
    } as RequestInit,
    PROD_ENV
  );
  return { res, state };
}

describe('JSON POST routes cap chunked bodies while streaming', () => {
  it('telemetry (unauthenticated) refuses a large chunked body with 413 after ~64 KiB', async () => {
    const { res, state } = await postChunked('/api/telemetry/error', 16 * 1024, 2000);
    expect(res.status).toBe(413);
    // 64 KiB cap / 16 KiB chunks = 4 pulls, plus prefetch slack.
    expect(state.pulled).toBeLessThan(10);
  });

  it.each([['/api/ws-ticket'], ['/api/import/fetch'], ['/api/mcp/terminate']])(
    '%s refuses a large chunked body with 413',
    async (path) => {
      const { res, state } = await postChunked(path, 16 * 1024, 2000);
      expect(res.status).toBe(413);
      expect(state.pulled).toBeLessThan(40);
    }
  );

  it.each([['/api/proxy'], ['/api/mcp']])(
    '%s is bounded by a default cap instead of buffering the whole body',
    async (path) => {
      // 100 MiB of whitespace; the cap must stop reading well before the end.
      const { res, state } = await postChunked(path, 1024 * 1024, 100);
      expect(res.status).toBe(413);
      expect(state.pulled).toBeLessThan(75);
    },
    30_000
  );

  it.each([['/api/grpc'], ['/api/grpc/reflection'], ['/api/grpc-web']])(
    '%s answers an oversized chunked body with 413, not a 400 parse error',
    async (path) => {
      // 16 MiB of whitespace, past every gRPC route's streaming cap.
      const { res } = await postChunked(path, 1024 * 1024, 16);
      expect(res.status).toBe(413);
      expect(await res.json()).toMatchInlineSnapshot(`
        {
          "error": "Request body too large",
        }
      `);
    },
    30_000
  );
});

describe('/api/proxy envelope cap per entry (#16)', () => {
  // 25 MiB of JSON whitespace: over the Cloudflare cap, under the self-host one.
  const MIB = 1024 * 1024;

  it('declares a Cloudflare cap well under the 128 MB isolate limit', () => {
    expect(WORKER_MAX_PROXY_BODY_BYTES).toBe(20 * MIB);
  });

  it('the Cloudflare entry stops reading past 20 MiB and answers 413 with a hint', async () => {
    const { res, state } = await postChunked('/api/proxy', MIB, 25, cloudflareApp);
    expect(res.status).toBe(413);
    expect(((await res.json()) as { error: string }).error).toMatch(/hosted proxy \(limit 20 MB\)/);
    expect(state.pulled).toBeLessThan(24);
  }, 30_000);

  it('self-host keeps the larger default cap: a 25 MiB body is read and parsed', async () => {
    const { res, state } = await postChunked('/api/proxy', MIB, 25);
    // All whitespace is not JSON: a 400 parse error proves it was not capped.
    expect(res.status).toBe(400);
    expect(state.pulled).toBeGreaterThanOrEqual(25);
  }, 30_000);
});
