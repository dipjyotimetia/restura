import type { Page } from '@playwright/test';
import { sendButton } from '../../e2e/utils/selectors';
import { expect, test } from '../fixtures/servers';

/** A newer version of an OpenAPI spec goes into the collection that the first one made. */

const importDialog = (page: Page) => page.getByRole('dialog', { name: 'Import collection' });

async function stageSpec(page: Page, spec: object) {
  await page.getByRole('button', { name: 'Import collection' }).click();
  const dialog = importDialog(page);
  await dialog.getByRole('button', { name: /^OpenAPI/ }).click();
  await dialog.locator('#file-upload-openapi').setInputFiles({
    name: 'shop.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(spec)),
  });
  await expect(dialog.getByRole('region', { name: 'Import preview' })).toBeVisible();
  return dialog;
}

test('Update keeps the edits, sends the new parameter, marks a dropped request and can be undone', async ({
  app: page,
  servers,
}) => {
  const stamp = Date.now();
  const list = `List ${stamp}`;
  const old = `Old ${stamp}`;
  const added = `Added ${stamp}`;
  const page1 = { name: 'page', in: 'query', schema: { type: 'string', example: '1' } };
  const sort = { name: 'sort', in: 'query', schema: { type: 'string', example: 'asc' } };
  const spec = (paths: object) => ({
    openapi: '3.0.0',
    info: { title: `Shop ${stamp}` },
    servers: [{ url: servers.http.url }],
    paths,
  });
  const row = (name: string) => page.getByRole('treeitem', { name });

  const first = await stageSpec(
    page,
    spec({
      '/echo': { get: { summary: list, parameters: [page1] } },
      '/old': { get: { summary: old } },
    })
  );
  await first.getByRole('button', { name: 'Confirm import' }).click();
  await expect(importDialog(page)).toBeHidden();

  // The user's edit: another value for the parameter.
  await row(list).click();
  await page.getByRole('textbox', { name: /value/i }).first().fill('7');
  await page.keyboard.press('ControlOrMeta+s');
  await expect(page.getByRole('tab', { name: /unsaved changes/ })).toHaveCount(0);

  const next = spec({
    '/echo': { get: { summary: list, parameters: [page1, sort] } },
    '/new': { get: { summary: added } },
  });
  const dialog = await stageSpec(page, next);
  await dialog.getByRole('radio', { name: /^Update/ }).check();
  await expect(dialog.getByRole('status')).toContainText(
    'This adds 1 request and changes 1 request'
  );
  await expect(dialog.getByRole('status')).toContainText(`Kept, but not in this spec: "${old}"`);
  await dialog.getByRole('button', { name: 'Update collection' }).click();
  await expect(importDialog(page)).toBeHidden();

  await expect(row(added)).toBeVisible();
  await expect(row(old)).toContainText('Not in spec');
  // The open tab followed the update.
  await sendButton(page).click();
  await expect
    .poll(() => servers.http.requests().map((request) => request.path))
    .toContain('/echo?page=7&sort=asc');

  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(row(added)).toHaveCount(0);
  await expect(row(old)).not.toContainText('Not in spec');
});
