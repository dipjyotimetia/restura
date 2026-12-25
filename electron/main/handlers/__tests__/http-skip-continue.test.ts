import * as net from 'node:net';
import { Agent, buildConnector, request } from 'undici';
import { afterEach, describe, expect, it } from 'vitest';
import { wrapConnectorSkipContinue } from '../http-skip-continue';

let server: net.Server | undefined;
afterEach(() => server?.close());

/** Answers every connection with `parts`, a few milliseconds apart. */
async function serve(parts: string[]): Promise<string> {
  server = net.createServer((socket) => {
    socket.on('error', () => {});
    socket.once('data', async () => {
      for (const part of parts) {
        socket.write(part);
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      socket.end();
    });
  });
  await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as net.AddressInfo).port}/`;
}

const OK = 'HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nhi';
const CONTINUE = 'HTTP/1.1 100 Continue\r\n\r\n';

describe('an unsolicited 100 Continue', () => {
  it.each([
    ['none at all', [OK]],
    ['in one packet with the answer', [CONTINUE + OK]],
    ['on its own', [CONTINUE, OK]],
    [
      'twice, with a header, in small pieces',
      [CONTINUE, 'HTTP/1', '.0 100 C\r\nA: b\r', '\n\r\n', OK],
    ],
  ])('is skipped: %s', async (_name, parts) => {
    const url = await serve(parts);
    const dispatcher = new Agent({ connect: wrapConnectorSkipContinue(buildConnector({})) });
    const answer = await request(url, { dispatcher });
    expect(answer.statusCode).toBe(200);
    expect(await answer.body.text()).toBe('hi');
    await dispatcher.close();
  });

  it('leaves an endless one to undici', async () => {
    const url = await serve([`HTTP/1.1 100 Continue\r\nA: ${'a'.repeat(20_000)}`]);
    const dispatcher = new Agent({ connect: wrapConnectorSkipContinue(buildConnector({})) });
    await expect(request(url, { dispatcher })).rejects.toThrow();
    await dispatcher.destroy();
  });

  it('hands a failed connect on', async () => {
    const dispatcher = new Agent({ connect: wrapConnectorSkipContinue(buildConnector({})) });
    await expect(request('http://127.0.0.1:1/', { dispatcher })).rejects.toThrow(/ECONNREFUSED/);
    await dispatcher.close();
  });
});
