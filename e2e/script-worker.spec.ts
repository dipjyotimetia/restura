import { expect, test } from './fixtures/servers';
import { fillFirstMonacoEditor, sendButton, setUrl } from './utils/selectors';

/** Scripts run in a Web Worker (ADR 0015), so an endless one can be cancelled. */
test('Cancel ends an endless script, and the next script runs', async ({ app: page, servers }) => {
  await setUrl(page, `${servers.http.url}/echo?after={{next}}`);
  await page.keyboard.press('Escape');
  await page.getByRole('tab', { name: /^Scripts/ }).click();
  await fillFirstMonacoEditor(page, 'while (true) {}');
  await expect(page.getByLabel('has script').first()).toBeVisible();
  await sendButton(page).click();
  await page.getByRole('button', { name: 'Cancel' }).first().click();
  await expect(sendButton(page)).toBeVisible({ timeout: 2_000 });

  await fillFirstMonacoEditor(page, "pm.environment.set('next', 'ok')");
  await sendButton(page).click();
  await expect
    .poll(() =>
      servers.http
        .requests()
        .map((r) => r.path)
        .filter((path) => path.startsWith('/echo?after='))
    )
    .toEqual(['/echo?after=ok']);
});
