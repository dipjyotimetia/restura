/**
 * The cookie manager on the web build: the jar is kept in memory, so the dialog
 * says so and a reload empties it. Requests go through the real Worker proxy.
 */
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures/servers';
import { sendButton, setUrl } from './utils/selectors';

const dialog = (page: Page) => page.getByRole('dialog', { name: 'Cookies' });
/** The button sits under the request's headers. */
const cookiesButton = (page: Page) => page.getByRole('button', { name: /^Manage cookies(,|$)/ });
const openCookies = async (page: Page) => {
  await page
    .getByRole('tab', { name: /^Headers/ })
    .first()
    .click();
  await cookiesButton(page).first().click();
};

test('web: a response cookie can be edited and deleted, and a reload empties the jar', async ({
  app: page,
  servers,
}) => {
  const { http } = servers;
  const sentCookies = async () => {
    const before = http.requestCount();
    await sendButton(page).click();
    await expect.poll(() => http.requestCount()).toBe(before + 1);
    await expect(sendButton(page)).toBeVisible();
    return http.requests().at(-1)?.headers.cookie;
  };

  await setUrl(page, `${http.url}/cookies/set?session=first`);
  await sentCookies();
  await setUrl(page, `${http.url}/cookies`);
  await page
    .getByRole('tab', { name: /^Headers/ })
    .first()
    .click();
  await expect(page.getByRole('button', { name: /^Manage cookies, 1 sent/ })).toBeVisible();

  await openCookies(page);
  await expect(dialog(page).getByText(/lost when you reload or close/)).toBeVisible();
  await dialog(page).getByRole('button', { name: 'Edit cookie session' }).click();
  await dialog(page).getByLabel('Value', { exact: true }).fill('edited');
  await page.keyboard.press('Enter');
  await expect(dialog(page).getByText('Saved session.')).toBeVisible();
  await page.keyboard.press('Escape');
  expect(await sentCookies()).toBe('session=edited');

  await openCookies(page);
  await dialog(page).getByRole('button', { name: 'Delete cookie session' }).click();
  await dialog(page).getByRole('button', { name: 'Undo' }).click();
  await expect(dialog(page).getByRole('button', { name: 'Edit cookie session' })).toBeVisible();
  await page.keyboard.press('Escape');

  await page.reload();
  await expect(page.getByRole('textbox', { name: 'Request URL' })).toBeVisible();
  await setUrl(page, `${http.url}/cookies`);
  await openCookies(page);
  await expect(dialog(page).getByText('No cookies stored')).toBeVisible();
  await page.keyboard.press('Escape');
  expect(await sentCookies()).toBeUndefined();
});
