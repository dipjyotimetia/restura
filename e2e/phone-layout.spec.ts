import { expect, test } from './fixtures/app';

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
