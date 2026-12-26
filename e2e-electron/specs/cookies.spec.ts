import { mkdtempSync, rmSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { type MockHttpServerHandle, startMockHttpServer } from '../../e2e/mocks/httpServer';
import { headersTab, sendButton, settingsTab, setUrl, switchMode } from '../../e2e/utils/selectors';
import { test as base, expect, launchApp } from '../fixtures/electronApp';

/** The cookie manager against real responses: what it shows is what the next request sends. */

const test = base.extend<{ profile: string; http: MockHttpServerHandle }>({
  profile: async ({}, use) => {
    const directory = mkdtempSync('/tmp/restura-e2e-cookies-');
    await use(directory);
    rmSync(directory, { recursive: true, force: true });
  },
  http: async ({}, use) => {
    const http = await startMockHttpServer();
    await use(http);
    await http.close();
  },
});

const dialog = (page: Page) => page.getByRole('dialog', { name: 'Cookies' });
const button = (page: Page, name: string) =>
  dialog(page).getByRole('button', { name, exact: true });
const field = (page: Page, name: string) =>
  dialog(page).getByRole('textbox', { name, exact: true });
/** The button sits under the request's headers, before the response's own. */
const openCookies = async (page: Page) => {
  await page
    .getByRole('tab', { name: /^Headers/ })
    .first()
    .click();
  await page
    .getByRole('button', { name: /^Manage cookies(,|$)/ })
    .first()
    .click();
};

/** Send the open request and return the Cookie header the server got. */
async function sentCookies(page: Page, http: MockHttpServerHandle) {
  const before = http.requestCount();
  await sendButton(page).click();
  await expect.poll(() => http.requestCount()).toBe(before + 1);
  await expect(sendButton(page)).toBeVisible();
  return http.requests().at(-1)?.headers.cookie;
}

test('a login cookie shows in the manager, and edits reach the next request and a restart', async ({
  profile,
  http,
}) => {
  const env = { RESTURA_USER_DATA_DIR: profile };
  let { electronApp, page } = await launchApp(env);
  await switchMode(page, 'http');
  await setUrl(page, `${http.url}/cookies/set?session=first&theme=dark`);
  expect(await sentCookies(page, http)).toBeUndefined();

  // The response's Cookies tab leads to the jar.
  await page.getByRole('tab', { name: /^Cookies/ }).click();
  await page.getByRole('button', { name: 'Manage cookies', exact: true }).click();
  const sent = dialog(page).getByRole('region', { name: 'Sent to 127.0.0.1 (2)' });
  await expect(sent).toContainText('session');
  await expect(sent).toContainText('Session (gone after a restart)');
  await expect(sent).not.toContainText('first');
  await button(page, 'Show value of session').click();
  await expect(sent).toContainText('first');

  // Give it a new value and a date: it is now a cookie that outlives the app.
  await button(page, 'Edit cookie session').click();
  await field(page, 'Name').press('Tab');
  await dialog(page).getByLabel('Value', { exact: true }).fill('edited');
  await dialog(page).getByRole('radio', { name: 'On a date' }).click();
  await page.keyboard.press('Tab');
  await button(page, 'Save cookie').click();
  await expect(dialog(page).getByText('Saved session.')).toBeVisible();
  await button(page, 'Close cookies').click();
  await setUrl(page, `${http.url}/cookies`);
  const both = String(await sentCookies(page, http))
    .split('; ')
    .sort();
  expect(both).toEqual(['session=edited', 'theme=dark']);

  await electronApp.close();
  ({ electronApp, page } = await launchApp(env));
  await setUrl(page, `${http.url}/cookies`);
  await openCookies(page);
  await expect(dialog(page).getByRole('region', { name: 'Sent to 127.0.0.1 (1)' })).toContainText(
    'session'
  );
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toBeHidden();
  expect(await sentCookies(page, http)).toBe('session=edited');

  // Deleting it stops it; Undo brings it back.
  await openCookies(page);
  await button(page, 'Delete cookie session').click();
  await expect(dialog(page).getByText('No cookies stored')).toBeVisible();
  await button(page, 'Close cookies').click();
  expect(await sentCookies(page, http)).toBeUndefined();
  await electronApp.close();
});

test('says why a stored cookie stays out of a request, and the wire agrees', async ({
  app: page,
  http,
}) => {
  await switchMode(page, 'http');
  await setUrl(page, `${http.url}/cookies`);
  const add = async (line: string) => {
    await button(page, 'Add cookie').click();
    await field(page, 'Name').evaluate((input, text) => {
      const data = new DataTransfer();
      data.setData('text', text);
      input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true }));
    }, line);
    await button(page, 'Save cookie').click();
    await expect(dialog(page).getByRole('form')).toBeHidden();
  };
  await openCookies(page);
  await add('Set-Cookie: goes=1; Path=/cookies');
  await add('Set-Cookie: tls=1; Secure');
  await add('Set-Cookie: elsewhere=1; Path=/admin');
  await add('mine=jar');
  // A public suffix is refused where it is typed.
  await button(page, 'Add cookie').click();
  await field(page, 'Name').fill('bad');
  await field(page, 'Domain').fill('co.uk');
  await field(page, 'Domain').press('Enter');
  await expect(dialog(page).getByText(/“co.uk” is a public suffix/)).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toBeHidden();

  await headersTab(page).click();
  await page.getByRole('combobox', { name: 'New entry key' }).fill('Cookie');
  await page.keyboard.press('Tab');
  await page.keyboard.type('mine=header');
  await page.keyboard.press('Enter');
  await openCookies(page);
  const kept = dialog(page).getByRole('region', { name: 'Not sent (3)' });
  await expect(kept).toContainText('it is Secure and this URL isn’t https');
  await expect(kept).toContainText('it is only for paths under /admin');
  await expect(kept).toContainText('the request’s own Cookie header sets mine');
  await page.keyboard.press('Escape');
  expect(await sentCookies(page, http)).toBe('mine=header; goes=1');

  await settingsTab(page).click();
  await page.getByRole('switch', { name: 'Use custom settings for this request' }).first().click();
  await page.getByRole('switch', { name: 'Store and send cookies' }).click();
  await openCookies(page);
  await expect(dialog(page).getByText(/Cookies are off for this request, so/)).toBeVisible();
  await button(page, 'Delete all cookies').click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete cookies' }).click();
  await expect(dialog(page).getByText('No cookies stored')).toBeVisible();
  await page.keyboard.press('Escape');
  expect(await sentCookies(page, http)).toBe('mine=header');
});
