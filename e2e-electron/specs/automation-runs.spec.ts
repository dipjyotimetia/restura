import type { Locator, Page } from '@playwright/test';
import { fillMonacoEditor, sendButton, setUrl, switchMode } from '../../e2e/utils/selectors';
import { expect, test } from '../fixtures/servers';

/** Runs that report what really happened: load tests, collection runs and workflows. */

interface SavedRequest {
  name: string;
  url: string;
  before?: string;
  tests?: string;
}

async function importCollection(page: Page, name: string, requests: SavedRequest[]) {
  const collection = {
    opencollection: '1.0.0',
    info: { name },
    items: requests.map((request) => ({
      info: { type: 'http', name: request.name },
      http: { method: 'GET', url: request.url },
      runtime: {
        scripts: [
          ...(request.before ? [{ type: 'before-request', code: request.before }] : []),
          ...(request.tests ? [{ type: 'tests', code: request.tests }] : []),
        ],
      },
    })),
  };
  await page.getByRole('tab', { name: 'Collections', exact: true }).click();
  await page.getByRole('button', { name: 'Import collection' }).click();
  const importer = page.getByRole('dialog', { name: 'Import collection' });
  await importer.getByRole('button').filter({ hasText: 'OpenCollection' }).first().click();
  await importer.locator('#file-upload-opencollection').setInputFiles({
    name: `${name}.yml`,
    mimeType: 'application/yaml',
    buffer: Buffer.from(JSON.stringify(collection)),
  });
  await importer.getByRole('button', { name: 'Confirm import' }).click();
  await expect(importer).toBeHidden();
}

/** The Workflows section of a collection. */
async function workflowsOf(page: Page, collection: string): Promise<Locator> {
  await page.getByRole('tab', { name: 'Workflows', exact: true }).click();
  return page
    .getByRole('tabpanel', { name: 'Workflows' })
    .getByText(collection, { exact: true })
    .locator('xpath=ancestor::*[.//button[normalize-space()="New workflow"]][1]');
}

// The window is shared: leave it on the tab the other specs expect.
test.afterEach(async ({ app: page }) => {
  await page.getByRole('tab', { name: 'Collections', exact: true }).click();
});

test('a load test above the request limit reports no errors, and the next Send works', async ({
  app: page,
  servers,
}) => {
  await switchMode(page, 'http');
  await setUrl(page, `${servers.http.url}/json?load=fast`);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Open command palette' }).first().click();
  await page.getByRole('combobox', { name: /Search requests/ }).fill('load test');
  await page.getByText('Run load test on current request').click();
  const dialog = page.getByRole('dialog', { name: 'Load test' });
  await dialog.getByLabel('Total requests').fill('6500');
  await dialog.getByLabel('Concurrency', { exact: true }).fill('100');
  await dialog.getByRole('button', { name: 'Run load test' }).click();
  await expect(dialog.getByText('6500 of 6500 requests')).toBeVisible({ timeout: 45_000 });
  await expect(dialog.getByText('Done', { exact: true })).toBeVisible();
  await expect(dialog.getByText(/^Failed/)).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  await sendButton(page).click();
  await expect(page.getByText(/completed successfully with status 200/)).toBeAttached();
});

test('a collection run fills in dynamic variables and keeps the types of a JSON data file', async ({
  app: page,
  servers,
}) => {
  const name = 'Data rows spec';
  await importCollection(page, name, [
    {
      name: 'Row',
      url: `${servers.http.url}/echo?row={{id}}&it={{$guid}}`,
      tests: `pm.test('types', () => {
        pm.expect(pm.iterationData.get('id')).to.eql(pm.info.iteration + 1);
        pm.expect(pm.iterationData.get('nested').ok).to.eql(true);
      });`,
    },
  ]);
  const row = page
    .getByText(name, { exact: true })
    .first()
    .locator('xpath=ancestor::*[.//button[@aria-label="Collection options"]][1]');
  await row.hover();
  await row.getByRole('button', { name: 'Collection options' }).click();
  await page.getByRole('menuitem', { name: 'Run collection' }).click();
  const dialog = page.getByRole('dialog', { name: /Run collection/ });
  await dialog.locator('input[type=file]').setInputFiles({
    name: 'rows.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify([1, 2].map((id) => ({ id, nested: { ok: true } })))),
  });
  await dialog.getByRole('button', { name: /^Run \d+ request/ }).click();
  await expect(dialog.getByText('2 passed')).toBeVisible();
  await page.keyboard.press('Escape');
  const sent = servers.http.requests().filter((request) => request.path.startsWith('/echo?row='));
  expect(sent.map(({ path }) => path.replace(/[0-9a-f-]{36}$/, 'guid'))).toEqual([
    '/echo?row=1&it=guid',
    '/echo?row=2&it=guid',
  ]);
});

test('a failed test and a step time limit fail a workflow step, and catch handles both', async ({
  app: page,
  servers,
}) => {
  const name = 'Honest workflow spec';
  await importCollection(page, name, [
    { name: 'Slow', url: `${servers.http.url}/slow?ms=3000` },
    {
      name: 'Tested',
      url: `${servers.http.url}/json?tested=1`,
      tests: `pm.test('must be teapot', () => pm.response.to.have.status(418));`,
    },
  ]);
  const section = await workflowsOf(page, name);
  await section.getByRole('button', { name: 'New workflow' }).click();
  const create = page.getByRole('form', { name: 'Create workflow' });
  await create.getByPlaceholder('Workflow name').fill('Honest');
  await create.getByRole('button', { name: 'Create workflow' }).click();
  const editor = page.getByRole('dialog', { name: 'Workflow: honest' });
  const call = {
    call: 'http',
    with: { method: 'GET', endpoint: { uri: 'restura://saved-request' } },
  };
  const target = (resourceId: string) => ({ kind: 'saved-request', call: 'http', resourceId });
  await editor.getByRole('tab', { name: 'Requests' }).click();
  await fillMonacoEditor(
    page,
    editor.locator('.monaco-editor:visible'),
    JSON.stringify({
      version: 1,
      tasks: {
        '/do/0/guarded/try/0/slow': target('Slow'),
        '/do/1/tested': target('Tested'),
      },
    })
  );
  await editor.getByRole('tab', { name: 'JSON' }).click();
  await fillMonacoEditor(
    page,
    editor.locator('.monaco-editor:visible'),
    JSON.stringify({
      document: { dsl: '1.0.3', namespace: 'restura', name: 'honest', version: '1.0.0' },
      do: [
        {
          guarded: {
            try: [{ slow: { ...call, timeout: { after: { milliseconds: 200 } } } }],
            catch: { as: 'error', do: [{ recovered: { set: { recovered: true } } }] },
          },
        },
        { tested: call },
      ],
    })
  );
  await editor.getByRole('button', { name: 'Save workflow' }).click();
  await editor.getByRole('button', { name: 'Run workflow' }).click();
  const run = page.getByRole('dialog', { name: /honest/ });
  await run.getByRole('button', { name: 'Run workflow' }).click();
  await expect(run.getByRole('alert')).toHaveText(/must be teapot/);
  const step = (path: string) =>
    run.getByRole('listitem').filter({ has: page.getByTitle(path, { exact: true }) });
  await expect(step('/do/0/guarded/catch/do/0/recovered')).toContainText('success');
  await expect(step('/do/1/tested')).toContainText('failed');
  await run.getByRole('button', { name: 'Close' }).first().click();
});

test('an Arazzo run cannot be left running unseen: closing asks, and stopping sends no more', async ({
  app: page,
  servers,
}) => {
  const name = 'Arazzo close spec';
  await importCollection(page, name, [{ name: 'Any', url: `${servers.http.url}/json` }]);
  const section = await workflowsOf(page, name);
  const operation = (operationId: string) => ({
    get: { operationId, responses: { 200: { description: 'OK' } } },
  });
  const file = (fileName: string, document: unknown) => ({
    name: fileName,
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(document)),
  });
  await section.locator('input[type=file]').setInputFiles([
    file('flow.arazzo.json', {
      arazzo: '1.0.1',
      info: { title: 'Slow first', version: '1.0.0' },
      sourceDescriptions: [{ name: 'api', url: './api.json', type: 'openapi' }],
      workflows: [
        {
          workflowId: 'slowone',
          steps: [
            { stepId: 'slow', operationId: 'slow' },
            { stepId: 'later', operationId: 'later' },
          ],
        },
      ],
    }),
    file('api.json', {
      openapi: '3.0.0',
      info: { title: 'API', version: '1.0.0' },
      servers: [{ url: servers.http.url }],
      paths: { '/slow': operation('slow'), '/headers': operation('later') },
    }),
  ]);
  await section.getByRole('button', { name: 'Run Arazzo workflows in Slow first' }).click();
  const dialog = page.getByRole('dialog', { name: 'Run Arazzo workflow' });
  await dialog.getByRole('button', { name: 'Run workflow' }).click();
  await expect
    .poll(() => servers.http.requests().some((request) => request.path === '/slow'))
    .toBe(true);
  await page.keyboard.press('Escape');
  await expect(dialog.getByText('Stop the run to close this dialog.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Stop & close' }).click();
  await expect(dialog).toBeHidden();
  // Longer than the slow answer takes: a run that went on would have sent the next step.
  await page.waitForTimeout(900);
  expect(servers.http.requests().filter((request) => request.path === '/headers')).toEqual([]);
});
