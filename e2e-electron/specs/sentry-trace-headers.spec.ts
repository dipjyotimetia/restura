import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { sendButton, setUrl, switchMode } from '../../e2e/utils/selectors';
import { expect, launchApp, test } from '../fixtures/electronApp';

/**
 * Crash reports are on by default, and the real SDK adds its trace headers to
 * every outgoing request unless told not to. Unit tests mock the SDK, and other
 * specs run without a DSN, so only this one can see it.
 */

let server: Server;
const received: IncomingHttpHeaders[] = [];
let origin: string;

test.beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url?.startsWith('/user')) received.push(req.headers);
    if (req.url === '/user/sse') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: hello\n\n');
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"ok":true}');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `127.0.0.1:${(server.address() as AddressInfo).port}`;
});
test.afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

test('no tracing header leaves on a request, with crash reports on or switched off', async () => {
  const { electronApp, page } = await launchApp({ SENTRY_DSN: `http://key@${origin}/1` });
  await switchMode(page, 'http');
  const send = async (path: string) => {
    const before = received.length;
    await setUrl(page, `http://${origin}/user/${path}`);
    await sendButton(page).click();
    await expect.poll(() => received.length).toBe(before + 1);
  };
  await send('on');
  await page.evaluate(() => window.electron?.telemetry?.setConsent(false));
  await send('off');
  await switchMode(page, 'sse');
  await page.getByPlaceholder('https://echo.restura.dev/sse').fill(`http://${origin}/user/sse`);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect.poll(() => received.length).toBe(3);
  await electronApp.close();

  for (const headers of received) {
    expect(Object.keys(headers)).not.toEqual(
      expect.arrayContaining([expect.stringMatching(/sentry|baggage|traceparent/)])
    );
  }
});
