/** Bodies for the response size limit and "Send and download": big, slow, broken and compressed. */

import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { createGzip } from 'node:zlib';

interface Context {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
}

const MB = 1024 * 1024;
const CONTENT_TYPES: Record<string, string> = {
  json: 'application/json',
  line: 'application/json',
  text: 'text/plain; charset=utf-8',
  binary: 'application/octet-stream',
};

/** 1 MB of the body `kind`; concatenated between `[` and `0]` the JSON kinds are valid. */
function block(kind: string): Buffer {
  if (kind === 'binary') return Buffer.alloc(MB, Buffer.from([0, 1, 2, 253, 254, 255]));
  const row =
    kind === 'text'
      ? `${'lorem ipsum dolor '.repeat(5)}\n`
      : `{"id":1,"text":"${'x'.repeat(80)}"},`;
  const line = kind === 'json' ? `${row}\n` : row;
  return Buffer.from(line.repeat(Math.ceil(MB / line.length)).slice(0, MB - (MB % line.length)));
}

function* body(kind: string, mb: number): Generator<Buffer> {
  const json = kind === 'json' || kind === 'line';
  const chunk = block(kind);
  if (json) yield Buffer.from('[');
  for (let i = 0; i < mb; i += 1) yield chunk;
  if (json) yield Buffer.from('0]');
}

const size = (kind: string, mb: number): number => {
  const json = kind === 'json' || kind === 'line';
  return block(kind).length * mb + (json ? 3 : 0);
};

/**
 * `/large?mb=12&kind=json|line|text|binary` with, optionally, `gzip=1`,
 * `length=0` (chunked), `name=` (Content-Disposition) and `status=`.
 */
async function large({ res, url }: Context): Promise<void> {
  const query = url.searchParams;
  const kind = query.get('kind') ?? 'json';
  const mb = Number(query.get('mb') ?? 12);
  const gzip = query.get('gzip') === '1';
  const name = query.get('name');
  res.writeHead(Number(query.get('status') ?? 200), {
    'Content-Type': CONTENT_TYPES[kind] ?? 'application/octet-stream',
    ...(gzip ? { 'Content-Encoding': 'gzip' } : {}),
    ...(gzip || query.get('length') === '0' ? {} : { 'Content-Length': size(kind, mb) }),
    ...(name ? { 'Content-Disposition': `attachment; filename="${name}"` } : {}),
  });
  const source = Readable.from(body(kind, mb));
  // A client that stops at its limit closes the connection: not an error here.
  await (gzip ? pipeline(source, createGzip({ level: 1 }), res) : pipeline(source, res)).catch(
    () => undefined
  );
}

/** 200 pieces of 64 KB, 50 ms apart: long enough to watch and cancel. */
async function slow({ res }: Context): Promise<void> {
  const piece = Buffer.alloc(64 * 1024, 'a');
  res.writeHead(200, { 'Content-Type': 'text/plain', 'Content-Length': piece.length * 200 });
  for (let i = 0; i < 200 && !res.destroyed; i += 1) {
    res.write(piece);
    await wait(50);
  }
  res.end();
}

/** Promises 2 MB, sends one and drops the connection. */
async function broken({ req, res }: Context): Promise<void> {
  res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': 2 * MB });
  res.write(Buffer.alloc(MB));
  await wait(300);
  req.socket.destroy();
}

export const largeBodyRoutes = [
  { method: 'GET', test: '/large', handle: large },
  { method: 'GET', test: '/slow-download', handle: slow },
  { method: 'GET', test: '/broken-download', handle: broken },
  {
    method: 'GET',
    test: '/moved-download',
    handle: ({ res, url }: Context) => {
      res.writeHead(302, { Location: `/large${url.search}` }).end();
    },
  },
];
