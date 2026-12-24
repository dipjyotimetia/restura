import { Transform, type TransformCallback } from 'node:stream';
import { createInflate, createInflateRaw, type Inflate, type InflateRaw } from 'node:zlib';

/** RFC 1950 §2.2: CM is 8, the window is at most 32 KB and CMF/FLG is a multiple of 31. */
function hasZlibHeader(head: Uint8Array): boolean {
  const [cmf = 0, flg = 0] = head;
  return (cmf & 0x0f) === 8 && cmf >> 4 <= 7 && ((cmf << 8) | flg) % 31 === 0;
}

/**
 * Streaming decoder for `Content-Encoding: deflate`. RFC 9110 §8.4.1.2 says the
 * bytes are zlib-wrapped, but some servers send the raw deflate stream, and
 * browsers accept both. The first two bytes tell them apart. Node only (Electron
 * main and the CLI); the relays buffer and retry instead (`worker/shared/http-framing.ts`).
 */
class DeflateDecoder extends Transform {
  #head: Buffer = Buffer.alloc(0);
  #inner: Inflate | InflateRaw | undefined;

  #start(): Inflate | InflateRaw {
    const inner = hasZlibHeader(this.#head) ? createInflate() : createInflateRaw();
    inner.on('data', (chunk: Buffer) => {
      if (!this.push(chunk)) inner.pause();
    });
    inner.on('error', (err) => this.destroy(err));
    this.#inner = inner;
    return inner;
  }

  override _transform(chunk: Buffer, _encoding: BufferEncoding, callback: TransformCallback): void {
    if (this.#inner) {
      this.#inner.write(chunk, callback);
      return;
    }
    this.#head = Buffer.concat([this.#head, chunk]);
    if (this.#head.length < 2) callback();
    else this.#start().write(this.#head, callback);
  }

  override _read(size: number): void {
    this.#inner?.resume();
    super._read(size);
  }

  override _flush(callback: TransformCallback): void {
    if (!this.#inner && this.#head.length === 0) {
      callback();
      return;
    }
    const inner = this.#inner ?? this.#start();
    inner.once('end', () => callback());
    // Only a one-byte body reaches here undecided; it was never written.
    if (this.#head.length < 2) inner.write(this.#head);
    inner.end();
  }

  override _destroy(error: Error | null, callback: (error?: Error | null) => void): void {
    this.#inner?.destroy();
    callback(error);
  }
}

export function createDeflateDecoder(): Transform {
  return new DeflateDecoder();
}
