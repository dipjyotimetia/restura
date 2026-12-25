import { sendButton, setUrl, switchMode } from '../../e2e/utils/selectors';
import { expect, test } from '../fixtures/servers';

test('a bug report shows no request path, and leaves the screenshot out until asked', async ({
  app: page,
  servers,
}) => {
  await switchMode(page, 'http');
  await setUrl(page, `${servers.http.url}/hooks/T0SECRETPATH?key=q-secret`);
  await sendButton(page).click();
  await expect.poll(() => servers.http.requests().length).toBeGreaterThan(0);

  await page.getByRole('button', { name: 'Report a bug' }).click();
  const dialog = page.getByRole('dialog', { name: 'Report a bug' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('checkbox', { name: /screenshot/i })).not.toBeChecked();
  const text = await dialog.evaluate((node) =>
    [node.textContent, ...[...node.querySelectorAll('textarea')].map((t) => t.value)].join('\n')
  );
  expect(text).toContain('127.0.0.1');
  expect(text).not.toMatch(/T0SECRETPATH|q-secret/);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
});
