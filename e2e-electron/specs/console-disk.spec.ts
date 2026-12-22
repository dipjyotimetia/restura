import { sendButton, setUrl, switchMode } from '../../e2e/utils/selectors';
import { expect, test } from '../fixtures/servers';

/** The Disk tab reads the request log the main process writes, over real IPC. */
test('the console Disk tab lists sends, reopens one as a draft and clears', async ({
  app: page,
  servers,
}) => {
  await switchMode(page, 'http');
  await setUrl(page, `${servers.http.url}/json?disk=1`);
  await sendButton(page).click();
  await expect(page.getByText('200', { exact: true }).first()).toBeVisible();

  await page.getByRole('button', { name: /^Console/ }).click();
  const drawer = page.getByRole('region', { name: 'Console' });
  await drawer.getByRole('tab', { name: 'Disk' }).click();
  // The log drops query strings before anything reaches the file.
  const rows = drawer.getByRole('button', { name: `GET ${servers.http.url}/json`, exact: true });
  await expect(rows.first()).toBeVisible();
  const before = await rows.count();

  // A new send shows up without a manual reload.
  await sendButton(page).click();
  await expect(rows).toHaveCount(before + 1);

  await rows.first().click();
  await expect(rows.first()).toHaveAttribute('aria-pressed', 'true');
  await expect(drawer.locator('button[aria-pressed="true"]')).toHaveCount(1);
  await drawer.getByRole('button', { name: 'Open safe draft' }).click();
  await expect(page.getByText('Opened safe HTTP draft')).toBeVisible();

  await drawer.getByRole('button', { name: 'Clear disk log file' }).click();
  await expect(drawer.getByText('Disk log is empty')).toBeVisible();
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
  await drawer.getByRole('button', { name: 'Collapse console' }).click();
});
