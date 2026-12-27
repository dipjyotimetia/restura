#!/usr/bin/env node
/**
 * Calls the echo server over NATIVE gRPC (HTTP/2, TLS) and checks the result.
 *
 * `wrangler dev` does not run Cloudflare's gRPC conversion, so nothing local can
 * show that the deployed echo Worker answers a native client. release-web.yml
 * runs this after the deploy. No packages, because that job holds deploy tokens.
 *
 *   node scripts/check-echo-grpc.mjs                         # https://echo.restura.dev
 *   node scripts/check-echo-grpc.mjs http://localhost:50051  # npm run grpc:server
 */
import { connect } from 'node:http2';

const origin = process.argv[2] ?? 'https://echo.restura.dev';
const CALL_TIMEOUT_MS = 15_000;

/** `echo.v1.EchoRequest{message}` in a gRPC message frame. Up to 127 bytes. */
function requestFrame(message) {
  const text = Buffer.from(message);
  const payload = Buffer.concat([Buffer.from([0x0a, text.length]), text]);
  const head = Buffer.alloc(5);
  head.writeUInt32BE(payload.length, 1);
  return Buffer.concat([head, payload]);
}

/** Text of field 1 (`EchoReply.message`) of each complete frame in `body`. */
function replyMessages(body) {
  const out = [];
  for (let at = 0; at + 5 <= body.length; ) {
    const end = at + 5 + body.readUInt32BE(at + 1);
    if (end > body.length) break;
    const payload = body.subarray(at + 5, end);
    out.push(payload[0] === 0x0a ? payload.subarray(2, 2 + payload[1]).toString() : '');
    at = end;
  }
  return out;
}

/** Sends each message only after the reply to the one before it, so it needs full duplex. */
function call(session, method, messages) {
  return new Promise((resolve, reject) => {
    const stream = session.request({
      ':method': 'POST',
      ':path': `/echo.v1.EchoService/${method}`,
      'content-type': 'application/grpc',
      te: 'trailers',
    });
    const waiting = [...messages];
    const sendNext = () => {
      stream.write(requestFrame(waiting.shift()));
      if (waiting.length === 0) stream.end();
    };
    let body = Buffer.alloc(0);
    let answered = 0;
    let headers = {};
    let trailers = {};
    stream.setTimeout(CALL_TIMEOUT_MS, () => {
      stream.close();
      reject(new Error(`no answer in ${CALL_TIMEOUT_MS / 1000}s`));
    });
    stream.on('response', (h) => {
      headers = h;
    });
    stream.on('trailers', (t) => {
      trailers = t;
    });
    stream.on('data', (chunk) => {
      body = Buffer.concat([body, chunk]);
      const replies = replyMessages(body).length;
      if (replies > answered && waiting.length > 0) sendNext();
      answered = replies;
    });
    stream.on('error', reject);
    stream.on('end', () => {
      if (headers[':status'] !== 200) {
        const hint =
          headers[':status'] === 403
            ? '. Is gRPC on for the zone? Cloudflare dashboard > Network > gRPC'
            : '';
        reject(new Error(`HTTP ${headers[':status']}${hint}`));
        return;
      }
      resolve({
        // A call that fails before any reply may carry its status in the headers.
        status: String(trailers['grpc-status'] ?? headers['grpc-status']),
        replies: replyMessages(body),
      });
    });
    sendNext();
  });
}

const CHECKS = [
  { name: 'unary call', method: 'UnaryEcho', send: ['hi'], status: '0', replies: ['echo: hi'] },
  { name: 'error status', method: 'UnaryEcho', send: ['FAIL_NOT_FOUND'], status: '5', replies: [] },
  {
    name: 'two-way stream',
    method: 'BidirectionalEcho',
    send: ['a', 'b'],
    status: '0',
    replies: ['echo: a', 'echo: b'],
  },
  { name: 'unknown method', method: 'NoSuchMethod', send: ['hi'], status: '12', replies: [] },
];

async function main() {
  const session = connect(origin);
  const connectionFailed = new Promise((_, reject) => session.on('error', reject));
  let failed = false;
  for (const check of CHECKS) {
    try {
      const got = await Promise.race([call(session, check.method, check.send), connectionFailed]);
      const want = { status: check.status, replies: check.replies };
      if (JSON.stringify(got) !== JSON.stringify(want)) {
        throw new Error(`expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
      }
      console.log(`ok    ${check.name}`);
    } catch (err) {
      failed = true;
      console.log(`FAIL  ${check.name}: ${err.message}`);
    }
  }
  session.destroy();
  if (failed) {
    if (process.env.GITHUB_ACTIONS) {
      console.log(`::warning title=Echo native gRPC::${origin} failed the native gRPC check`);
    }
    process.exitCode = 1;
  }
}

await main();
