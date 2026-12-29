import type { Readable } from 'node:stream';

/**
 * A Node readable as a web stream, for a fetcher's `body`. Not `Readable.toWeb`: when that
 * one is cancelled as data arrives, it still passes the data on, and the error it throws
 * from there ends the process (`ERR_INVALID_STATE: Controller is already closed`).
 *
 * Nothing is read before the first `read()`. `cancel()` destroys the source, which closes
 * its connection.
 */
export function readableToWeb(source: Readable): ReadableStream<Uint8Array> {
  // An error before the first read has no other listener. Reading reports it.
  source.on('error', () => {});
  const chunks = source[Symbol.asyncIterator]();
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const next = await chunks.next();
        if (next.done) controller.close();
        else controller.enqueue(toBytes(next.value));
      },
      cancel() {
        source.destroy();
      },
    },
    { highWaterMark: 0 }
  );
}

const encoder = new TextEncoder();
const toBytes = (chunk: Uint8Array | string): Uint8Array =>
  typeof chunk === 'string'
    ? encoder.encode(chunk)
    : new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
