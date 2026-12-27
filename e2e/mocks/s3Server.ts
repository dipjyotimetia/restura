import { createHash, createHmac } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { rfc3986 } from './oauth1Verify';

/**
 * In-memory S3-compatible store for bucket sync: path-style PUT / GET / HEAD /
 * DELETE and ListObjectsV2, ETags, conditional writes (`If-Match`,
 * `If-None-Match: *` → 412) and SigV4 checked against the known key.
 */

const ACCESS_KEY_ID = 'AKIDRESTURAMOCK';
const SECRET_ACCESS_KEY = 'mock-secret-access-key';

export interface MockS3ServerHandle {
  /** Endpoint origin; use path-style addressing. */
  url: string;
  credentials: { accessKeyId: string; secretAccessKey: string };
  /** `bucket/key` → body, as stored. */
  objects: () => Map<string, Buffer>;
  /** Stored keys of one bucket, sorted. */
  keys: (bucket: string) => string[];
  /** Method and key of every request answered since the last `clear()`. */
  requests: () => string[];
  clear: () => void;
  /** Answer every request with this status until called with null. */
  failWith: (failure: { status: number; code: string } | null) => void;
  /** Hold every request this long before it is answered. */
  setDelay: (ms: number) => void;
  /** Go offline (connections refused), keeping the objects and the port. */
  stop: () => Promise<void>;
  start: () => Promise<void>;
  close: () => Promise<void>;
}

interface StoredObject {
  body: Buffer;
  etag: string;
  modified: string;
}

const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const hmac = (key: string | Buffer, data: string) =>
  createHmac('sha256', key).update(data).digest();
const escapeXml = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/** Why the request's SigV4 signature is refused, or null when it is right. */
function signatureError(req: IncomingMessage, url: URL, body: Buffer): string | null {
  const auth =
    /^AWS4-HMAC-SHA256 Credential=([^/]+)\/([^,]+), ?SignedHeaders=([^,]+), ?Signature=(\w+)$/.exec(
      req.headers.authorization ?? ''
    );
  if (!auth) return 'AccessDenied';
  const [, keyId, scope = '', signedHeaders = '', signature] = auth;
  if (keyId !== ACCESS_KEY_ID) return 'InvalidAccessKeyId';
  const payloadHash = String(req.headers['x-amz-content-sha256'] ?? '');
  if (payloadHash !== 'UNSIGNED-PAYLOAD' && payloadHash !== sha256(body)) {
    return 'XAmzContentSHA256Mismatch';
  }
  const query = [...url.searchParams]
    .map(([k, v]) => `${rfc3986(k)}=${rfc3986(v)}`)
    .sort()
    .join('&');
  const headers = signedHeaders
    .split(';')
    .map((name) => `${name}:${String(req.headers[name] ?? '').trim()}\n`)
    .join('');
  const canonical = [req.method, url.pathname, query, headers, signedHeaders, payloadHash].join(
    '\n'
  );
  const toSign = ['AWS4-HMAC-SHA256', req.headers['x-amz-date'], scope, sha256(canonical)].join(
    '\n'
  );
  const key = scope
    .split('/')
    .reduce<string | Buffer>((parent, part) => hmac(parent, part), `AWS4${SECRET_ACCESS_KEY}`);
  return createHmac('sha256', key).update(toSign).digest('hex') === signature
    ? null
    : 'SignatureDoesNotMatch';
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

export async function startMockS3Server(opts: { port?: number } = {}): Promise<MockS3ServerHandle> {
  const store = new Map<string, StoredObject>();
  let log: string[] = [];
  let failure: { status: number; code: string } | null = null;
  let delay = 0;

  function sendError(req: IncomingMessage, res: ServerResponse, status: number, code: string) {
    res.writeHead(status, { 'content-type': 'application/xml' });
    res.end(
      req.method === 'HEAD' ? undefined : `<?xml version="1.0"?><Error><Code>${code}</Code></Error>`
    );
  }

  function list(res: ServerResponse, bucket: string, url: URL) {
    const prefix = url.searchParams.get('prefix') ?? '';
    const max = Number(url.searchParams.get('max-keys') ?? '1000');
    const after = url.searchParams.get('continuation-token') ?? '';
    const found = [...store]
      .map(([path, object]) => ({ key: path.slice(bucket.length + 1), path, object }))
      .filter(({ key, path }) => path.startsWith(`${bucket}/`) && key.startsWith(prefix))
      .filter(({ key }) => key > after)
      .sort((a, b) => (a.key < b.key ? -1 : 1));
    const page = found.slice(0, max);
    const next = found.length > max ? page.at(-1)?.key : undefined;
    res.writeHead(200, { 'content-type': 'application/xml' });
    res.end(
      `<?xml version="1.0"?><ListBucketResult><KeyCount>${page.length}</KeyCount>` +
        `<IsTruncated>${next !== undefined}</IsTruncated>` +
        (next ? `<NextContinuationToken>${escapeXml(next)}</NextContinuationToken>` : '') +
        page
          .map(
            ({ key, object }) =>
              `<Contents><Key>${escapeXml(key)}</Key><LastModified>${object.modified}</LastModified>` +
              `<ETag>${escapeXml(object.etag)}</ETag><Size>${object.body.length}</Size></Contents>`
          )
          .join('') +
        '</ListBucketResult>'
    );
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://s3.mock');
    const body = await readBody(req);
    if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
    const path = decodeURIComponent(url.pathname).slice(1);
    log.push(`${req.method} ${path}`);
    if (failure) return sendError(req, res, failure.status, failure.code);
    const refused = signatureError(req, url, body);
    if (refused) return sendError(req, res, 403, refused);

    const [bucket = ''] = path.split('/');
    if (path === bucket) {
      if (req.method === 'GET') return list(res, bucket, url);
      return sendError(req, res, 405, 'MethodNotAllowed');
    }
    const current = store.get(path);
    const ifMatch = req.headers['if-match'];
    if (req.method === 'PUT') {
      const failsNoneMatch = req.headers['if-none-match'] === '*' && current !== undefined;
      const failsMatch = ifMatch !== undefined && current?.etag !== ifMatch;
      if (failsNoneMatch || failsMatch) return sendError(req, res, 412, 'PreconditionFailed');
      const etag = `"${createHash('md5').update(body).digest('hex')}"`;
      store.set(path, { body, etag, modified: new Date().toISOString() });
      res.writeHead(200, { etag });
      res.end();
    } else if (req.method === 'DELETE') {
      store.delete(path);
      res.writeHead(204);
      res.end();
    } else if (!current) {
      sendError(req, res, 404, 'NoSuchKey');
    } else {
      res.writeHead(200, { etag: current.etag, 'content-length': current.body.length });
      res.end(req.method === 'HEAD' ? undefined : current.body);
    }
  }

  let port = opts.port ?? 0;
  let server: Server | undefined;
  const start = async () => {
    const next = createServer((req, res) => {
      handle(req, res).catch(() => sendError(req, res, 500, 'InternalError'));
    });
    await new Promise<void>((resolve, reject) => {
      next.once('error', reject);
      next.listen(port, '127.0.0.1', resolve);
    });
    port = (next.address() as AddressInfo).port;
    server = next;
  };
  const stop = async () => {
    const running = server;
    server = undefined;
    if (!running) return;
    running.closeAllConnections();
    await new Promise<void>((resolve) => running.close(() => resolve()));
  };
  await start();

  return {
    url: `http://127.0.0.1:${port}`,
    credentials: { accessKeyId: ACCESS_KEY_ID, secretAccessKey: SECRET_ACCESS_KEY },
    objects: () => new Map([...store].map(([path, object]) => [path, object.body])),
    keys: (bucket) =>
      [...store.keys()]
        .filter((path) => path.startsWith(`${bucket}/`))
        .map((path) => path.slice(bucket.length + 1))
        .sort(),
    requests: () => [...log],
    clear: () => {
      log = [];
    },
    failWith: (next) => {
      failure = next;
    },
    setDelay: (ms) => {
      delay = ms;
    },
    stop,
    start,
    close: stop,
  };
}
