import { PassThrough, Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { readableToWeb } from './web-stream';

describe('readableToWeb', () => {
  it('passes the bytes on', async () => {
    const source = Readable.from([Buffer.from('a'), Buffer.from('é')]);
    expect(await new Response(readableToWeb(source)).text()).toBe('aé');
  });

  it('reads nothing before it is asked to, so the source can be read directly', async () => {
    const source = Readable.from([Buffer.from('ab')]);
    readableToWeb(source);
    await new Promise((resolve) => setImmediate(resolve));
    expect(await new Response(source as unknown as BodyInit).text()).toBe('ab');
  });

  it('ends a read that is waiting, and the source, when cancelled', async () => {
    const source = new PassThrough();
    const reader = readableToWeb(source).getReader();
    const read = reader.read();
    await reader.cancel();
    expect(await read).toEqual({ done: true, value: undefined });
    expect(source.destroyed).toBe(true);
  });

  it('gives the error of the source, also one from before the first read', async () => {
    const source = new PassThrough();
    const body = readableToWeb(source);
    source.destroy(new Error('reset'));
    await new Promise((resolve) => setImmediate(resolve));
    await expect(body.getReader().read()).rejects.toThrow('reset');
  });
});
