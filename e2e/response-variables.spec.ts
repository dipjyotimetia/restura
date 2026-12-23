/**
 * Response variables on web: a value from one response, taken with an
 * expression and no script, is sent in the next request.
 */
import { expect, test } from './fixtures/app';
import { mockProxy } from './utils/mockProxy';
import { sendButton, setUrl } from './utils/selectors';

test('a response variable reaches the next request', async ({ app: page }) => {
  const urls: string[] = [];
  await mockProxy(page, ({ url }) => {
    urls.push(url);
    return {
      status: 200,
      statusText: 'OK',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ user: { id: 'u-42' } }),
    };
  });

  await setUrl(page, 'https://api.example.com/login');
  await page.getByRole('tab', { name: /^Scripts/ }).click();
  await page.getByRole('radio', { name: /Response variables/ }).click();
  await page.getByRole('button', { name: 'Add variable' }).click();
  await page.getByLabel('Name of variable 1').fill('userId');
  await page.getByLabel('Expression for userId').fill('res.body.user.id');
  await sendButton(page).click();
  await expect(page.getByText(/Set this session/)).toContainText('userId');

  // The Tests tab names what was set, never the value.
  await page.getByRole('tab', { name: /^Tests/ }).click();
  await expect(page.getByRole('region', { name: 'Response variables' })).toContainText('userId');

  await setUrl(page, 'https://api.example.com/users/{{userId}}');
  await sendButton(page).click();
  await expect.poll(() => urls.at(-1)).toBe('https://api.example.com/users/u-42');
});
