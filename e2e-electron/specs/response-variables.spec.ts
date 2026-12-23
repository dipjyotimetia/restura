import { sendButton, setUrl, switchMode } from '../../e2e/utils/selectors';
import { expect, test } from '../fixtures/servers';

/**
 * Response variables on the desktop Send path: a value taken from one response
 * with an expression (no script) reaches the wire in the next request. The proof
 * is the request the server recorded.
 */
test('a response variable is sent in the next request', async ({ app: page, servers }) => {
  await switchMode(page, 'http');
  await setUrl(page, `${servers.http.url}/echo?first=u-42`);

  await page.getByRole('tab', { name: 'Scripts', exact: true }).click();
  await page.getByRole('radio', { name: /Response variables/ }).click();
  await page.getByRole('button', { name: 'Add variable' }).click();
  await page.getByLabel('Name of variable 1').fill('userId');
  await page.getByLabel('Expression for userId').fill("res.body.path.split('=')[1]");
  await sendButton(page).click();
  await expect(page.getByText(/Set this session/)).toContainText('userId');

  await setUrl(page, `${servers.http.url}/echo?second={{userId}}`);
  await page.keyboard.press('Escape'); // dismiss the {{var}} suggestion popover
  await sendButton(page).click();
  await expect
    .poll(() => servers.http.requests().map((r) => r.path), { timeout: 10_000 })
    .toContain('/echo?second=u-42');

  // The window is shared with the specs that follow: leave the editor as found.
  await page.getByRole('button', { name: 'Remove userId' }).click();
  await page.getByRole('radio', { name: /Pre-request/ }).click();
});
