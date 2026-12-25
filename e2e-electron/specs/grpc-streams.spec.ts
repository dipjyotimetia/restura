import type { Page } from '@playwright/test';
import { switchMode } from '../../e2e/utils/selectors';
import { expect, test } from '../fixtures/servers';

/** What a gRPC tab keeps while another tab is on screen, and what its message box sends. */

const tabBar = (page: Page) => page.getByRole('tablist', { name: 'Request tabs' });

async function openGrpcTab(page: Page, url: string, name: string): Promise<void> {
  await switchMode(page, 'grpc');
  await page.getByRole('textbox', { name: 'gRPC server URL' }).fill(url);
  await tabBar(page).getByRole('tab', { selected: true }).dblclick();
  await page.keyboard.press('Control+a');
  await page.keyboard.type(name);
  await page.keyboard.press('Enter');
}

test('a bidirectional stream sends variables filled in, and outlives a look at another tab', async ({
  app: page,
  servers,
}) => {
  await openGrpcTab(page, servers.grpc.url, 'Live chat');
  await page.getByRole('button', { name: 'Load services', exact: true }).click();
  await expect(page.getByText('echo.v1.EchoService').first()).toBeVisible();
  await page.getByRole('combobox').filter({ hasText: 'UnaryEcho' }).click();
  await page.getByRole('option', { name: 'BidirectionalEcho' }).click();
  await page.getByRole('button', { name: 'Invoke gRPC method' }).click();

  const box = page.getByRole('textbox', { name: 'Stream message JSON' });
  // It starts with the editor's message, which a collection run would send.
  await expect(box).toHaveValue(/"message"/);
  await box.fill('{"message":"id {{$randomInt}}","txt":1}');
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect(page.getByText('Sent without txt: not in the schema')).toBeVisible();
  const streamTab = page.getByRole('tab', { name: /^Stream\s*1/ });
  await streamTab.click();
  await expect(page.getByText(/id \d+/).first()).toBeVisible();

  await switchMode(page, 'http');
  await expect(box).toHaveCount(0);
  await tabBar(page)
    .getByRole('tab', { name: /Live chat/ })
    .click();
  await expect(box).toHaveValue(/randomInt/);
  await box.press('Control+Enter');
  await expect(page.getByRole('tab', { name: /^Stream\s*2/ })).toBeVisible();
  await page.getByRole('button', { name: 'Finish sending', exact: true }).click();
  await expect(page.getByRole('main').getByText('OK', { exact: true })).toBeVisible();
});

test('the failed discovery of one tab is not shown on another', async ({ app: page, servers }) => {
  await openGrpcTab(page, servers.grpc.url, 'Good server');
  await page.getByRole('button', { name: 'Load services', exact: true }).click();
  await expect(page.getByText('echo.v1.EchoService').first()).toBeVisible();

  await openGrpcTab(page, 'http://127.0.0.1:1', 'Dead server');
  await page.getByRole('button', { name: 'Load services', exact: true }).click();
  const failure = page.getByText(/ECONNREFUSED/).filter({ visible: true });
  await expect(failure.first()).toBeVisible();

  await tabBar(page)
    .getByRole('tab', { name: /Good server/ })
    .click();
  await expect(page.getByText('echo.v1.EchoService').first()).toBeVisible();
  await expect(page.getByRole('alert').filter({ hasText: 'ECONNREFUSED' })).toHaveCount(0);
});
