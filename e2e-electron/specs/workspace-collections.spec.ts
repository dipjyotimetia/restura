import type { Page } from '@playwright/test';
import { sendButton, switchMode } from '../../e2e/utils/selectors';
import { expect, test } from '../fixtures/servers';

/**
 * Collection auth, variables and the {{ picker on the desktop Send path, set up
 * the way a user does it: through the settings dialog and by typing. The proof
 * is what the mock server received.
 */
const NAME = 'Workspace spec';

const postman = (baseUrl: string) =>
  Buffer.from(
    JSON.stringify({
      info: {
        name: NAME,
        schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
      },
      variable: [{ key: 'base', value: baseUrl }],
      item: [
        {
          name: 'Users',
          item: [
            { name: 'List users', request: { method: 'GET', url: '{{base}}/echo?from=saved' } },
          ],
        },
      ],
    })
  );

async function importCollection(page: Page, baseUrl: string) {
  await page.getByRole('button', { name: 'Import collection' }).click();
  const dialog = page.getByRole('dialog', { name: 'Import collection' });
  await dialog.locator('#file-upload-postman').setInputFiles({
    name: 'workspace.postman_collection.json',
    mimeType: 'application/json',
    buffer: postman(baseUrl),
  });
  await dialog.getByRole('button', { name: 'Confirm import' }).click();
  await expect(dialog).toBeHidden();
}

test('collection auth and variables reach the wire, also from History and a duplicated tab', async ({
  app: page,
  servers,
}) => {
  await importCollection(page, servers.http.url);
  const tree = page.getByRole('tree', { name: 'Collections' });

  // Choose an auth type for the collection: only the editor of the current type
  // ("No authentication") used to be shown, with nothing to choose from.
  const row = tree.getByRole('treeitem', { name: NAME }).first();
  await row.hover();
  await page.getByRole('button', { name: 'Collection options' }).last().click();
  await page.getByRole('menuitem', { name: 'Collection settings' }).click();
  const settings = page.getByRole('dialog', { name: /Collection settings/ });
  await settings.getByRole('button', { name: 'Bearer', exact: true }).click();
  await settings.getByPlaceholder(/token/i).pressSequentially('from-collection');
  await settings.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(settings).toBeHidden();

  if (!(await tree.getByText('List users', { exact: true }).isVisible())) {
    await page.getByRole('button', { name: 'Expand all' }).click();
  }
  await tree.getByText('List users', { exact: true }).click();

  const authorized = () =>
    servers.http
      .requests()
      .filter((r) => r.path === '/echo?from=saved')
      .map((r) => r.headers.authorization);
  const tabs = page.getByRole('tablist', { name: 'Request tabs' }).getByRole('tab');

  await sendButton(page).click();
  await expect.poll(authorized).toEqual(['Bearer from-collection']);

  await tabs.filter({ hasText: 'List users' }).last().click({ button: 'right' });
  await page.getByRole('menuitem', { name: /Duplicate/ }).click();
  await expect(tabs.filter({ hasText: 'List users (copy)' })).toHaveCount(1);
  await sendButton(page).click();
  await expect.poll(() => authorized().length).toBe(2);

  await page.getByRole('tab', { name: 'History', exact: true }).click();
  await page
    .getByRole('button', { name: /^Open .*\/echo/ })
    .first()
    .click();
  await sendButton(page).click();
  await expect.poll(() => authorized().length).toBe(3);
  expect(authorized()).toEqual(Array(3).fill('Bearer from-collection'));
  await page.getByRole('tab', { name: 'Collections', exact: true }).click();
});

test('a variable is chosen from the {{ list with the keyboard', async ({ app: page, servers }) => {
  await switchMode(page, 'http');
  const url = page.getByRole('textbox', { name: 'Request URL' });
  await url.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type(`${servers.http.url}/echo?id={{randomUU`);
  await expect(page.getByRole('option', { name: /randomUUID/ })).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(url).toHaveValue(/\{\{\$?randomUUID\}\}$/);
  expect(servers.http.requests().filter((r) => r.path.startsWith('/echo?id='))).toHaveLength(0);

  await page.keyboard.press('Enter');
  await expect
    .poll(() => servers.http.requests().map((r) => r.path))
    .toContainEqual(expect.stringMatching(/^\/echo\?id=[0-9a-f-]{36}$/));

  // Arrow keys move, Tab inserts, and the rest of the edited token is replaced.
  await url.press('End');
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Tab');
  await expect(url).toHaveValue(/\/echo\?id=\{\{[^{}]+\}\}$/);
  await expect(url).toBeFocused();
});
