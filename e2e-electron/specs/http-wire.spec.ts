import type { AddressInfo } from 'node:net';
import { createServer, type Server } from 'node:net';
import type { Page } from '@playwright/test';
import { sendButton, setUrl, switchMode } from '../../e2e/utils/selectors';
import { test as base, expect } from '../fixtures/electronApp';

/** What goes over the wire, seen by a server that writes its answers by hand. */

interface WireServer {
  url: string;
  /** Request line and Cookie header of every request. */
  requests: string[];
}

const ANSWERS: Record<string, string> = {
  '/login': [
    'HTTP/1.1 200 OK',
    'Set-Cookie: start=1; Path=/start; Max-Age=600',
    'Set-Cookie: app=1; Domain=127.0.0.1; Path=/app; Max-Age=600',
  ].join('\r\n'),
  '/start/go': 'HTTP/1.1 302 Found\r\nLocation: /app/home',
  '/service?wsdl': 'HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 200 Service Is Fine',
};

const test = base.extend<{ wire: WireServer }>({
  wire: async ({}, use) => {
    const requests: string[] = [];
    const server: Server = createServer((socket) => {
      socket.on('error', () => {});
      socket.on('data', (chunk) => {
        const text = chunk.toString('latin1');
        const path = text.split(' ')[1] ?? '/';
        const cookie = /^cookie: (.*)$/im.exec(text)?.[1]?.trim();
        requests.push(cookie ? `${path} [${cookie}]` : path);
        const head = ANSWERS[path] ?? 'HTTP/1.1 200 OK';
        socket.end(`${head}\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok`);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    await use({ url: `http://127.0.0.1:${port}`, requests });
    await new Promise((resolve) => server.close(resolve));
  },
});

async function send(page: Page, url: string): Promise<void> {
  await setUrl(page, url);
  await sendButton(page).click();
  await expect(sendButton(page)).toBeVisible();
}

test('a redirect gets the stored cookies of its own path', async ({ app: page, wire }) => {
  await switchMode(page, 'http');
  await send(page, `${wire.url}/login`);
  await expect.poll(() => wire.requests).toEqual(['/login']);
  await send(page, `${wire.url}/start/go`);
  await expect
    .poll(() => wire.requests.slice(1))
    .toEqual(['/start/go [start=1]', '/app/home [app=1]']);
});

test('a query name without "=" goes out as typed, and a stray 100 Continue is no failure', async ({
  app: page,
  wire,
}) => {
  await switchMode(page, 'http');
  await send(page, `${wire.url}/service?wsdl`);
  await expect.poll(() => wire.requests).toEqual(['/service?wsdl']);
  await expect(page.getByText('Service Is Fine').first()).toBeVisible();
});
