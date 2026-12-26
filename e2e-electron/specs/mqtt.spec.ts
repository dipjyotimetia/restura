import type { Page } from '@playwright/test';
import { startMockSocksProxyServer } from '../../e2e/mocks/socksProxyServer';
import { switchMode } from '../../e2e/utils/selectors';
import { dockerAvailable, expect, test } from '../fixtures/brokers';

// Requires the Dockerised EMQX broker; skip (don't fail) when Docker is absent.
const describeOrSkip = dockerAvailable() ? test.describe : test.describe.skip;

async function configureSocksProxy(page: Page, port: number, enabled: boolean): Promise<void> {
  await page.getByRole('button', { name: 'Open settings' }).click();
  const drawer = page.getByRole('dialog', { name: 'Settings' });
  await drawer.getByRole('button', { name: 'Proxy', exact: true }).click();
  const toggle = drawer.getByRole('switch', { name: 'Enable proxy' });
  const isOn = (await toggle.getAttribute('aria-checked')) === 'true';
  if (isOn !== enabled) await toggle.click();
  if (enabled) {
    await drawer.getByRole('combobox', { name: 'Proxy type' }).click();
    await page.getByRole('option', { name: 'SOCKS5', exact: true }).click();
    await drawer.getByPlaceholder('proxy.example.com').fill('127.0.0.1');
    await drawer.getByRole('spinbutton').fill(String(port));
  }
  await page.getByRole('button', { name: 'Close settings' }).click();
}

/**
 * Desktop MQTT round-trip against a REAL broker (EMQX via Docker) — renderer →
 * IPC → mqtt-handler (mqtt.js over raw TCP) → broker → back. The web suite only
 * exercises a mocked loopback bridge; this drives the live wire end-to-end:
 * connect, subscribe, publish, and receive the broker's redelivery. The default
 * broker URL (mqtt://localhost:1883) matches the Dockerised EMQX listener.
 */
describeOrSkip('Desktop MQTT (live EMQX broker)', () => {
  test('connect → subscribe → publish round-trips via the broker', async ({
    app: page,
    brokers,
  }) => {
    expect(brokers.mqtt).toBe('mqtt://localhost:1883');
    await switchMode(page, 'mqtt');

    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Disconnect', exact: true })).toBeVisible({
      timeout: 15_000,
    });

    // Subscribe BEFORE publishing — MQTT only delivers live messages to existing
    // subscriptions (no replay).
    await page.getByRole('tab', { name: /Subscribe/ }).click();
    const subPanel = page.getByRole('tabpanel');
    await subPanel.getByPlaceholder(/sensors\/#/).fill('restura/#');
    await subPanel.getByRole('button', { name: 'Subscribe', exact: true }).click();
    await expect(subPanel.getByText('Subscribed', { exact: true })).toBeVisible({
      timeout: 10_000,
    });

    await page.getByRole('tab', { name: /Publish/ }).click();
    const pubPanel = page.getByRole('tabpanel');
    await pubPanel.getByPlaceholder('restura/test').fill('restura/test');
    await pubPanel.locator('textarea').fill('hello-mqtt-live');
    await pubPanel.getByRole('button', { name: 'Publish', exact: true }).click();

    // The log above: the publish logs a 'sent' row, and the broker redelivers it
    // to our matching subscription as a 'received' row — two rows carry the
    // payload, proving the real publish + subscribe round-trip (fail-when-broken:
    // a transport regression yields fewer than two).
    const log = page.getByRole('log', { name: 'MQTT messages' });
    await expect(log.getByText('hello-mqtt-live')).toHaveCount(2, { timeout: 15_000 });

    await page
      .getByRole('button', { name: /Disconnect/ })
      .first()
      .click();

    // The console keeps the session: a good connect is OK on disk, and the
    // disconnect ends the messages.
    await page.getByRole('button', { name: /^Console/ }).click();
    const drawer = page.getByRole('region', { name: 'Console' });
    await drawer.getByRole('tab', { name: 'Messages' }).click();
    await expect(drawer.getByText('Disconnected', { exact: true }).last()).toBeVisible();
    await drawer.getByRole('tab', { name: 'Disk' }).click();
    await expect(
      drawer.getByRole('button', { name: 'CONNECT mqtt://localhost:1883' }).first()
    ).toContainText('OK');
    await drawer.getByRole('button', { name: 'Close console' }).click();
  });

  test('shows why a publish failed, and keeps user properties to their own tab', async ({
    app: page,
  }) => {
    await switchMode(page, 'mqtt');
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    await expect(page.getByRole('button', { name: /Disconnect/ })).toBeVisible({ timeout: 15_000 });
    await page.getByRole('tab', { name: 'Publish', exact: true }).click();
    const publish = page.getByRole('tabpanel', { name: 'Publish' });
    await publish.getByPlaceholder('restura/test').fill('a/+');
    await publish.getByRole('button', { name: 'Publish', exact: true }).click();
    await expect(publish.getByRole('alert')).toContainText(/wildcard/i);

    const properties = page.getByLabel('User properties (key=value per line)').first();
    const options = page.getByRole('region', { name: 'Connection options' });
    const openAdvanced = () => options.getByText('Advanced', { exact: true }).click();
    await page
      .getByRole('button', { name: /Disconnect/ })
      .first()
      .click();
    await page.getByRole('button', { name: 'Options', exact: true }).click();
    await openAdvanced();
    await properties.click();
    await page.keyboard.type('tab=one');
    await expect(properties).toHaveValue('tab=one');
    await switchMode(page, 'mqtt');
    // The options stay open, folded up again for the new connection.
    await expect(properties).toBeHidden();
    await openAdvanced();
    await expect(properties).toBeVisible();
    await expect(properties).toHaveValue('');
  });

  test('uses the global SOCKS5 proxy for the raw MQTT broker connection', async ({
    app: page,
    brokers,
  }) => {
    const socks = await startMockSocksProxyServer();
    try {
      expect(brokers.mqtt).toBe('mqtt://localhost:1883');
      await configureSocksProxy(page, socks.port, true);
      // Settings delivery is an asynchronous IPC round trip. Wait for that
      // renderer→main update to settle before constructing the outbound client.
      await page.waitForTimeout(250);
      await switchMode(page, 'mqtt');
      // The default bypass list covers localhost but not broker.localhost;
      // the proxy maps this deterministic loopback name back to 127.0.0.1.
      await page.getByPlaceholder('mqtt://localhost:1883').fill('mqtt://broker.localhost:1883');
      await page.getByRole('button', { name: 'Connect', exact: true }).click();

      await expect(page.getByRole('button', { name: 'Disconnect', exact: true })).toBeVisible({
        timeout: 15_000,
      });
      expect(socks.connectCount(), 'MQTT CONNECT tunnelled through SOCKS5').toBeGreaterThanOrEqual(
        1
      );
    } finally {
      await page
        .getByRole('button', { name: /Disconnect/ })
        .first()
        .click()
        .catch(() => {});
      await configureSocksProxy(page, socks.port, false).catch(() => {});
      await socks.close();
    }
  });
});
