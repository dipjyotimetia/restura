import type { Locator } from '@playwright/test';
import { expect, test } from './fixtures/servers';
import { headersTab, switchMode } from './utils/selectors';

/**
 * On a phone the workspace shows one pane at a time and the target bar wraps,
 * so the address stays readable and Send stays on screen.
 */
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

test.describe('Phone layout', () => {
  for (const [protocol, action] of [
    ['HTTP', 'Send'],
    ['GraphQL', 'Run query'],
    ['gRPC', 'Invoke'],
    ['WebSocket', 'Connect'],
    ['Socket.IO', 'Connect'],
    ['SSE', 'Connect'],
    ['MCP', 'Connect'],
  ] as const) {
    test(`${protocol}: the address and ${action} fit the screen`, async ({ app: page }) => {
      await page.getByRole('button', { name: 'New request', exact: true }).tap();
      await page.getByRole('menuitem', { name: protocol, exact: true }).tap();

      const bar = page.locator('.sp-target-bar:visible');
      const button = bar.locator('button', { hasText: action }).last();
      await expect(button).toBeInViewport({ ratio: 1 });
      const address = await bar.locator('.sp-target-url').boundingBox();
      expect(address?.width).toBeGreaterThan(300);
    });
  }

  test('SSE: a dropped stream says so without pushing the log down', async ({
    app: page,
    servers,
  }) => {
    await switchMode(page, 'sse');
    // The stream ends by itself, and asks for five seconds before the next try.
    await page
      .getByRole('textbox', { name: 'SSE endpoint URL' })
      .fill(`${servers.http.url}/stream/sse-comments`);
    const bar = page.locator('.sp-target-bar:visible');
    const before = await bar.boundingBox();
    await bar.getByRole('button', { name: 'Connect', exact: true }).tap();

    const badge = page.getByTestId('sse-status');
    await expect(badge).toBeInViewport({ ratio: 1 });
    expect((await bar.boundingBox())?.height).toBe(before?.height);
    await bar.getByRole('button', { name: 'Cancel', exact: true }).tap();
  });

  test('the focus outline of a header field is whole', async ({ app: page }) => {
    // Its reach beyond the field: the scrolling pane would cut that part off.
    const reach = (field: Locator) =>
      field.evaluate((el) => {
        const { outlineOffset, outlineStyle, outlineWidth } = getComputedStyle(el);
        return outlineStyle === 'none'
          ? 'no outline'
          : Number.parseFloat(outlineOffset) + Number.parseFloat(outlineWidth);
      });
    await headersTab(page).tap();
    const blank = page.getByLabel('New entry key');
    await blank.focus();
    expect(await reach(blank)).toBeLessThanOrEqual(0);
    await blank.fill('X-Trace');
    await page.getByLabel('New entry value').fill('1');
    await page.getByLabel('New entry value').press('Enter');
    for (const name of ['Header key, row 1', 'Header value, row 1']) {
      const field = page.getByLabel(name);
      await field.focus();
      expect(await reach(field), name).toBeLessThanOrEqual(0);
    }
  });

  test('the sidebar closes on a tap outside it', async ({ app: page }) => {
    await page.getByRole('button', { name: 'Show sidebar' }).tap();
    const scrim = page.getByTestId('sidebar-overlay-scrim');
    await expect(scrim).toBeVisible();
    await page.touchscreen.tap(380, 420);
    await expect(scrim).toBeHidden();
  });

  test('request and response take turns', async ({ app: page }) => {
    const params = page.getByRole('tab', { name: /^Params/ });
    await expect(params).toBeVisible();
    await page.getByRole('radio', { name: 'Response', exact: true }).tap();
    await expect(params).toBeHidden();
    await page.getByRole('radio', { name: 'Request', exact: true }).tap();
    await expect(params).toBeVisible();
  });
});
