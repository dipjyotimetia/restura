import { switchMode } from '../../e2e/utils/selectors';
import { expect, test } from '../fixtures/servers';

/**
 * Desktop SSE: renderer → IPC → sse-handler (pinned fetch + shared SseParser).
 * The mock emits three `tick` events then closes, and the stream reconnects
 * until it is stopped.
 */
test.describe('Desktop SSE', () => {
  test('streams three events from the local mock', async ({ app: page, servers }) => {
    await switchMode(page, 'sse');

    await page
      .getByPlaceholder('https://echo.restura.dev/sse')
      .fill(`${servers.http.url}/stream/sse`);
    await page.getByRole('button', { name: 'Connect', exact: true }).click();

    const events = page
      .getByRole('log', { name: 'SSE events' })
      .getByRole('listitem')
      .filter({ has: page.getByText('message', { exact: true }) });
    await expect
      .poll(async () => await events.count(), { timeout: 10_000 })
      .toBeGreaterThanOrEqual(3);

    expect(
      servers.http.requests().filter((r) => r.path === '/stream/sse').length
    ).toBeGreaterThanOrEqual(1);

    await page.getByRole('button', { name: /^(Cancel|Disconnect)$/ }).click();
    await expect(page.getByRole('button', { name: 'Connect', exact: true })).toBeVisible();
  });
});
