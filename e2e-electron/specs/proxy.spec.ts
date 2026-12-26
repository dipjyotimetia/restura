import { rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { Page } from '@playwright/test';
import { startNodeGrpcServer } from '../../e2e/mocks/nodeGrpcServer';
import { startMockWsServer } from '../../e2e/mocks/wsServer';
import { sendButton, setUrl, switchMode } from '../../e2e/utils/selectors';
import { bindLocalhost, closeServer } from '../../e2e/utils/serverHelpers';
import { launchApp } from '../fixtures/electronApp';
import { expect, test } from '../fixtures/proxy';

/**
 * Desktop HTTP proxy: renderer → IPC → http-handler → undici ProxyAgent → mock
 * proxy → upstream. Desktop-only with NO web backstop (browser fetch can't honour
 * an outbound proxy). The mock proxy records every forward/CONNECT that tunnels
 * through it, so a non-zero count proves the desktop transport actually routed
 * via the proxy — if the proxy config were dropped the request would go direct
 * and the count would stay 0 (fail-when-broken). The upstream is addressed via a
 * `*.localhost` host so it isn't on the proxy's loopback bypass list.
 */
async function configureProxy(
  page: Page,
  opts: {
    enabled: boolean;
    host?: string;
    port?: number;
    type?: string;
    pacUrl?: string;
    auth?: { username: string; password: string };
  }
): Promise<void> {
  await page.getByRole('button', { name: 'Open settings' }).click();
  const drawer = page.getByRole('dialog', { name: 'Settings' });
  await drawer.getByRole('button', { name: 'Proxy', exact: true }).click();
  const toggle = drawer.getByRole('switch', { name: 'Enable proxy' });
  const isOn = (await toggle.getAttribute('aria-checked')) === 'true';
  if (isOn !== opts.enabled) await toggle.click();
  if (opts.enabled) {
    if (opts.type) {
      await drawer.getByRole('combobox', { name: 'Proxy type' }).click();
      await page.getByRole('option', { name: opts.type, exact: true }).click();
    }
    if (opts.pacUrl) await drawer.getByLabel('PAC file address', { exact: true }).fill(opts.pacUrl);
    if (opts.host !== undefined) await drawer.getByPlaceholder('proxy.example.com').fill(opts.host);
    if (opts.port !== undefined) await drawer.getByRole('spinbutton').fill(String(opts.port));
    if (opts.auth) {
      await drawer.getByPlaceholder('proxy-user').fill(opts.auth.username);
      await drawer.getByLabel('Password', { exact: true }).fill(opts.auth.password);
    }
  }
  await page.getByRole('button', { name: 'Close settings' }).click();
}

/** Send a GET to a name that only a proxy can resolve. */
async function sendThroughProxy(page: Page, port: number): Promise<void> {
  await switchMode(page, 'http');
  await setUrl(page, `http://auto.corp.test:${port}/json`);
  await sendButton(page).click();
  await expect(page.getByText('200', { exact: true }).first()).toBeVisible({ timeout: 15_000 });
}

test.describe('Desktop HTTP proxy', () => {
  test('a proxy that is not running is named, not the server', async ({
    app: page,
    proxyStack,
  }) => {
    await configureProxy(page, { enabled: true, host: '127.0.0.1', port: 1 });
    try {
      await switchMode(page, 'http');
      await setUrl(page, `http://dead-proxy.localhost:${proxyStack.upstream.port}/json`);
      await sendButton(page).click();
      await expect(page.getByTestId('status-pill')).toContainText('Couldn’t reach the proxy');
      await expect(page.getByText(/Nothing answered at the proxy 127\.0\.0\.1:1\./)).toBeVisible();
    } finally {
      await configureProxy(page, { enabled: false });
    }
  });

  test('an HTTP request routes through the outbound proxy', async ({ app: page, proxyStack }) => {
    await configureProxy(page, { enabled: true, host: '127.0.0.1', port: proxyStack.proxy.port });
    try {
      await switchMode(page, 'http');
      await setUrl(page, `${proxyStack.upstreamUrl}/json`);
      await sendButton(page).click();

      // End-to-end success AND proof the hop went through the proxy.
      await expect(page.getByText('200', { exact: true }).first()).toBeVisible({ timeout: 15_000 });
      expect(
        proxyStack.proxy.connectCount() + proxyStack.proxy.forwardCount(),
        'the request tunnelled/forwarded through the mock proxy'
      ).toBeGreaterThanOrEqual(1);
    } finally {
      // Persisted setting — clear it so later specs in the shared window go direct.
      await configureProxy(page, { enabled: false });
    }
  });

  test('an HTTP request routes through a SOCKS5 proxy', async ({ app: page, proxyStack }) => {
    await configureProxy(page, {
      enabled: true,
      type: 'SOCKS5',
      host: '127.0.0.1',
      port: proxyStack.socks.port,
    });
    try {
      await switchMode(page, 'http');
      await setUrl(page, `${proxyStack.upstreamUrl}/json`);
      await sendButton(page).click();

      await expect(page.getByText('200', { exact: true }).first()).toBeVisible({ timeout: 15_000 });
      expect(
        proxyStack.socks.connectCount(),
        'the request tunnelled through the SOCKS5 proxy'
      ).toBeGreaterThanOrEqual(1);
    } finally {
      await configureProxy(page, { enabled: false, type: 'HTTP' });
    }
  });

  test('WebSocket signs in to the proxy, and a wrong password is named', async ({
    app: page,
    proxyStack,
  }) => {
    const upstream = await startMockWsServer();
    const { proxy } = proxyStack;
    const credentials = { username: 'corp', password: 's3cret' };
    proxy.reset();
    proxy.setBasicAuth(credentials.username, 'something-else');
    const endpoint = {
      enabled: true,
      type: 'HTTP',
      host: '127.0.0.1',
      port: proxy.port,
      auth: credentials,
    };
    await configureProxy(page, endpoint);
    try {
      await switchMode(page, 'ws');
      await page
        .getByRole('textbox', { name: 'WebSocket URL' })
        .fill(`ws://upstream.localhost:${upstream.port}/echo`);
      await page.getByRole('button', { name: 'Connect', exact: true }).click();
      await expect(page.getByText(/Proxy authentication required \(407\)/).first()).toBeVisible();

      // Auto-reconnect picks up the accepted password.
      proxy.setBasicAuth(credentials.username, credentials.password);
      await page.getByRole('radio', { name: 'text' }).click();
      await expect(page.getByPlaceholder(/Enter message to send/i)).toBeEnabled({
        timeout: 20_000,
      });
      expect(proxy.connectHosts()).toContain(`upstream.localhost:${upstream.port}`);
    } finally {
      await page
        .getByRole('button', { name: /Disconnect/i })
        .first()
        .click()
        .catch(() => {});
      proxy.clearBasicAuth();
      await configureProxy(page, { ...endpoint, auth: { username: '', password: '' } });
      await configureProxy(page, { enabled: false });
      await upstream.close();
    }
  });
});

test.describe('Desktop gRPC through a proxy', () => {
  test('every call gets its answer, not only the ones that come slowly', async ({
    app: page,
    proxyStack: { proxy },
  }) => {
    const server = await startNodeGrpcServer();
    const target = new URL(server.url);
    proxy.reset();
    await configureProxy(page, {
      enabled: true,
      type: 'HTTP',
      host: '127.0.0.1',
      port: proxy.port,
    });
    try {
      await switchMode(page, 'grpc');
      const url = `http://upstream.localhost:${target.port}`;
      await page.getByRole('textbox', { name: 'gRPC server URL' }).fill(url);
      await page.getByRole('button', { name: 'Load services', exact: true }).click();
      await expect(page.getByText('acme.orders.v1.Orders').first()).toBeVisible();
      // The answer, trailers and end of a call arrive in one packet: only the
      // Electron runtime lost them, so no unit test can stand in for this.
      for (let call = 1; call <= 5; call++) {
        const before = proxy.connectCount();
        await page.getByRole('button', { name: 'Invoke gRPC method' }).click();
        await expect.poll(() => proxy.connectCount()).toBeGreaterThan(before);
        await expect(page.getByRole('button', { name: 'Invoke gRPC method' })).toBeEnabled();
        await expect(page.getByRole('main').getByText('OK', { exact: true })).toBeVisible();
        await expect(page.getByText('Premature close')).toHaveCount(0);
      }
    } finally {
      await configureProxy(page, { enabled: false });
      await server.close();
    }
  });
});

test.describe('Desktop automatic proxy', () => {
  test('a PAC file chooses the proxy, and a missing one is named', async ({
    app: page,
    proxyStack: { proxy, upstream },
  }) => {
    let script: string | undefined;
    const pacServer = createServer((_req, res) => {
      res.writeHead(script ? 200 : 404, { 'content-type': 'application/x-ns-proxy-autoconfig' });
      res.end(script);
    });
    const pacPort = await bindLocalhost(pacServer);
    proxy.reset();
    await configureProxy(page, {
      enabled: true,
      type: 'PAC',
      pacUrl: `http://127.0.0.1:${pacPort}/proxy.pac`,
    });
    try {
      await switchMode(page, 'http');
      await setUrl(page, `http://auto.corp.test:${upstream.port}/json`);
      await sendButton(page).click();
      await expect(page.getByText(/Could not load the proxy PAC file/).first()).toBeVisible();

      script = `function FindProxyForURL(url, host) {
        return shExpMatch(host, "*.corp.test") ? "PROXY 127.0.0.1:${proxy.port}" : "DIRECT";
      }`;
      await sendThroughProxy(page, upstream.port);
      expect(proxy.connectCount() + proxy.forwardCount()).toBe(1);
    } finally {
      await configureProxy(page, { enabled: true, type: 'HTTP' });
      await configureProxy(page, { enabled: false });
      await closeServer(pacServer);
    }
  });

  test("the computer's own proxy setting is used", async ({ proxyStack: { proxy, upstream } }) => {
    test.skip(process.platform !== 'linux', 'only Linux takes this setting from the environment');
    test.setTimeout(90_000);
    proxy.reset();
    // Read by Chromium when no desktop environment is running. The app itself
    // looks at HTTP(S)_PROXY only, so nothing else can lead to this proxy.
    const { electronApp, page, userDataDir } = await launchApp({
      all_proxy: proxy.url,
      no_proxy: 'localhost',
      http_proxy: '',
      HTTP_PROXY: '',
      https_proxy: '',
      HTTPS_PROXY: '',
      XDG_CURRENT_DESKTOP: '',
      DESKTOP_SESSION: '',
    });
    try {
      await configureProxy(page, { enabled: true, type: 'System' });
      await sendThroughProxy(page, upstream.port);
      // Chromium's own background traffic uses the setting too.
      expect(proxy.connectCount() + proxy.forwardCount()).toBeGreaterThan(0);
    } finally {
      await electronApp.close();
      rmSync(userDataDir, { recursive: true, force: true });
    }
  });
});
