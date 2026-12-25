import type { Locator, Page } from '@playwright/test';
import {
  bodyTab,
  selectHttpMethod,
  sendButton,
  settingsTab,
  setUrl,
} from '../../e2e/utils/selectors';
import { expect, test } from '../fixtures/servers';

/**
 * Building an HTTP request with the keyboard, as a person does: each test types
 * key by key and checks what reached the wire. `fill` replaces a field in one
 * event, which hid every one of these bugs.
 */
async function newHttpTab(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'New HTTP request', exact: true }).click();
  await expect(sendButton(page)).toBeVisible();
}

/** Type into a Monaco editor without its auto-closed brackets. */
async function typeInEditor(page: Page, editor: Locator, text: string): Promise<void> {
  await editor.locator('.view-lines').click();
  await page.keyboard.press('Control+A');
  await page.keyboard.insertText(text);
}

const visibleEditor = (page: Page) =>
  page.locator('.monaco-editor').filter({ visible: true }).first();

test.describe('Desktop HTTP editing', () => {
  test('headers typed in a run land in their own rows', async ({ app: page, servers }) => {
    await newHttpTab(page);
    await setUrl(page, `${servers.http.url}/echo?t=headers`);
    await page.getByRole('tab', { name: 'Headers', exact: true }).click();
    await page.getByRole('combobox', { name: 'New entry key' }).click();
    for (const [name, value] of [
      ['X-First', 'one'],
      ['Accept', 'application/json'],
      ['Host', 'elsewhere.test'],
      ['X-Last', 'two'],
    ] as const) {
      await page.keyboard.type(name);
      await page.keyboard.press('Tab');
      await page.keyboard.type(value);
      await page.keyboard.press('Enter');
    }
    // Host is always taken from the URL, so its row says so.
    await expect(page.getByRole('note', { name: /^Not sent: Host/ })).toBeVisible();
    await expect(page.getByText('3 of 4 active')).toBeVisible();

    await sendButton(page).click();
    await expect.poll(() => servers.http.requests().at(-1)?.path).toBe('/echo?t=headers');
    expect(servers.http.requests().at(-1)?.headers).toMatchObject({
      'x-first': 'one',
      accept: 'application/json',
      'x-last': 'two',
      host: new URL(servers.http.url).host,
    });
  });

  test('renaming a param in the URL keeps its row and description', async ({
    app: page,
    servers,
  }) => {
    await newHttpTab(page);
    const start = `${servers.http.url}/echo?`;
    await setUrl(page, `${start}name=ada&page=2`);
    await page.getByRole('tab', { name: /^Params/ }).click();
    await page.getByRole('textbox', { name: 'Description, row 1' }).fill('who');

    const url = page.getByRole('textbox', { name: 'Request URL' });
    await url.click();
    await url.evaluate(
      (input: HTMLInputElement, at) => input.setSelectionRange(at, at),
      start.length
    );
    for (const _ of 'name') await page.keyboard.press('Delete');
    await page.keyboard.type('title');
    await url.blur();

    await expect(url).toHaveValue(`${start}title=ada&page=2`);
    const keys = page.getByRole('textbox', { name: /^Parameter key/ });
    await expect(keys).toHaveCount(2);
    await expect(keys.first()).toHaveValue('title');
    await expect(page.getByRole('textbox', { name: 'Description, row 1' })).toHaveValue('who');
  });

  test('Beautify sends the numbers as they were typed', async ({ app: page, servers }) => {
    await newHttpTab(page);
    await selectHttpMethod(page, 'POST');
    await setUrl(page, `${servers.http.url}/echo?t=beautify`);
    await bodyTab(page).click();
    await page.getByRole('radio', { name: 'JSON', exact: true }).click();
    await typeInEditor(page, visibleEditor(page), '{"id":12345678901234567890,"price":1.10}');
    await page.getByRole('button', { name: 'Beautify' }).click();
    await sendButton(page).click();
    await expect
      .poll(() => servers.http.requests().find((r) => r.path === '/echo?t=beautify')?.body)
      .toBe('{\n  "id": 12345678901234567890,\n  "price": 1.10\n}');
  });

  test('a timeout can be cleared and typed again', async ({ app: page, servers }) => {
    await newHttpTab(page);
    await setUrl(page, `${servers.http.url}/slow?ms=3000`);
    await settingsTab(page).last().click();
    await page.getByRole('switch', { name: 'Toggle settings override' }).click();
    const timeout = page.getByRole('spinbutton', { name: 'Request timeout' });
    await timeout.click();
    await page.keyboard.press('Control+A');
    await page.keyboard.press('Backspace');
    await expect(timeout).toHaveValue('');
    await page.keyboard.type('400');
    await expect(timeout).toHaveValue('400');
    await sendButton(page).click();
    await expect(page.getByText('Request timed out').first()).toBeVisible();
  });

  test('a failing pre-request script shows on the Tests tab', async ({ app: page, servers }) => {
    await newHttpTab(page);
    await setUrl(page, `${servers.http.url}/json`);
    await page.getByRole('tab', { name: 'Scripts', exact: true }).click();
    await typeInEditor(page, visibleEditor(page), "console.log('signing');\ntokn.value;");
    await sendButton(page).click();
    const tests = page.getByRole('tab', { name: /^Tests/ });
    await expect(tests).toContainText('Error');
    await tests.click();
    await expect(page.getByText('Pre-request script error')).toBeVisible();
    await expect(page.getByText(/ReferenceError: .*tokn.* \(line 2\)/)).toBeVisible();
    await expect(page.getByRole('region', { name: 'Pre-request script logs' })).toContainText(
      'signing'
    );
  });

  test('Ctrl+Enter sends while a dropdown has focus', async ({ app: page, servers }) => {
    await newHttpTab(page);
    await setUrl(page, `${servers.http.url}/echo?t=shortcut`);
    await settingsTab(page).last().click();
    await page.getByRole('switch', { name: 'Toggle settings override' }).click();
    const version = page.getByRole('combobox', { name: 'HTTP version' });
    await version.focus();
    await page.keyboard.press('Control+Enter');
    await expect.poll(() => servers.http.requests().at(-1)?.path).toBe('/echo?t=shortcut');
    await expect(page.getByRole('listbox')).toHaveCount(0);
  });

  test('a file that cannot be read replaces the import under review', async ({ app: page }) => {
    await page.getByRole('button', { name: 'Import collection' }).click();
    const dialog = page.getByRole('dialog', { name: 'Import collection' });
    const file = (name: string, text: string) => ({
      name,
      mimeType: 'application/json',
      buffer: Buffer.from(text),
    });
    await dialog.getByRole('button', { name: /^Postman/ }).click();
    const input = dialog.locator('#file-upload-postman');
    const schema = 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json';
    const request = { name: 'List', request: { method: 'GET', url: 'https://api.test/list' } };
    await input.setInputFiles(
      file('good.json', JSON.stringify({ info: { name: 'Good one', schema }, item: [request] }))
    );
    await expect(dialog.getByRole('button', { name: 'Confirm import' })).toBeVisible();
    await input.setInputFiles(file('broken.json', 'not json {'));
    await expect(dialog.getByText('Import failed')).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Confirm import' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  });
});
