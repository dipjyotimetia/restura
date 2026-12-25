import type { Page } from '@playwright/test';
import { strToU8, zipSync } from 'fflate';
import { sendButton } from '../../e2e/utils/selectors';
import { expect, test } from '../fixtures/servers';

/**
 * What another tool exported goes out as that tool would send it: each test
 * imports a file through the dialog, presses Send and reads the recorded bytes.
 */

const importDialog = (page: Page) => page.getByRole('dialog', { name: 'Import collection' });

async function pickFile(
  page: Page,
  format: string,
  id: string,
  name: string,
  data: string | Uint8Array
) {
  await page.getByRole('button', { name: 'Import collection' }).click();
  const dialog = importDialog(page);
  await dialog.getByRole('button', { name: new RegExp(`^${format}`) }).click();
  await dialog.locator(`#file-upload-${id}`).setInputFiles({
    name,
    mimeType: 'application/octet-stream',
    buffer: Buffer.from(data),
  });
  return dialog;
}

async function closeDialog(page: Page) {
  await page.keyboard.press('Escape');
  await expect(importDialog(page)).toBeHidden();
}

async function confirmImport(page: Page) {
  await importDialog(page).getByRole('button', { name: 'Confirm import' }).click();
  await expect(importDialog(page).getByRole('button', { name: 'Confirm import' })).toBeHidden();
  await closeDialog(page);
}

async function openAndSend(page: Page, requestName: string) {
  await page.getByText(requestName, { exact: true }).first().click();
  await expect(sendButton(page)).toBeEnabled();
  await sendButton(page).click();
}

test.describe('Imported files are sent as the other tool sends them', () => {
  test('Bruno: a zipped collection folder, its query sent once', async ({ app: page, servers }) => {
    const zip = zipSync({
      'shop/bruno.json': strToU8('{"version":"1","name":"Bruno wire","type":"collection"}'),
      'shop/list orders.bru': strToU8(
        [
          'meta {\n  name: Bruno orders\n  type: http\n  seq: 1\n}',
          `get {\n  url: ${servers.http.url}/echo?page=2&tag=a\n  body: none\n  auth: none\n}`,
          'params:query {\n  page: 2\n  tag: a\n  ~debug: 1\n}\n',
        ].join('\n\n')
      ),
    });
    await pickFile(page, 'Bruno', 'bruno', 'shop.zip', zip);
    await confirmImport(page);
    await openAndSend(page, 'Bruno orders');

    await expect
      .poll(() => servers.http.requests().map((r) => r.path))
      .toContain('/echo?page=2&tag=a');
  });

  test('Postman: a GraphQL request keeps its operation name', async ({ app: page, servers }) => {
    const query = 'query One { hello } query Two { hello }';
    await pickFile(
      page,
      'Postman',
      'postman',
      'graph.json',
      JSON.stringify({
        info: {
          name: 'Graph wire',
          schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
        },
        item: [
          {
            name: 'Second operation',
            request: {
              method: 'POST',
              url: `${servers.http.url}/echo`,
              body: { mode: 'graphql', graphql: { query, variables: '', operationName: 'Two' } },
            },
          },
        ],
      })
    );
    await confirmImport(page);
    await openAndSend(page, 'Second operation');

    await expect.poll(() => servers.http.requests().length).toBeGreaterThan(0);
    expect(JSON.parse(servers.http.requests()[0]!.body)).toMatchObject({
      query,
      operationName: 'Two',
    });
  });

  test('Postman: JSON that is no collection is refused', async ({ app: page }) => {
    const dialog = await pickFile(page, 'Postman', 'postman', 'other.json', '{"foo":1}');
    await expect(dialog.getByText(/not a Postman collection/i).first()).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Confirm import' })).toHaveCount(0);
    await closeDialog(page);
  });

  test('HAR: a captured multipart form goes out with its fields', async ({
    app: page,
    servers,
  }) => {
    const text = [
      '------X\r\nContent-Disposition: form-data; name="title"\r\n\r\nHello\r\n',
      '------X\r\nContent-Disposition: form-data; name="note"\r\n\r\na=1&b\r\n',
      '------X--\r\n',
    ].join('');
    const mimeType = 'multipart/form-data; boundary=----X';
    const dialog = await pickFile(
      page,
      'HAR',
      'har',
      'form.har',
      JSON.stringify({
        log: {
          version: '1.2',
          creator: { name: 'WebInspector', version: '537.36' },
          entries: [
            {
              startedDateTime: '2026-01-01T00:00:00.000Z',
              time: 1,
              _resourceType: 'fetch',
              request: {
                method: 'POST',
                url: `${servers.http.url}/echo?from=har-form`,
                headers: [{ name: 'Content-Type', value: mimeType }],
                queryString: [{ name: 'from', value: 'har-form' }],
                postData: { mimeType, text },
              },
              response: { status: 200, headers: [], content: { mimeType: 'application/json' } },
            },
          ],
        },
      })
    );
    await dialog.getByRole('button', { name: 'Import selected requests' }).click();
    await closeDialog(page);
    await openAndSend(page, 'POST /echo');

    await expect.poll(() => servers.http.requests().length).toBeGreaterThan(0);
    const sent = servers.http.requests()[0]!;
    const boundary = /boundary=(.+)$/.exec(String(sent.headers['content-type']))?.[1];
    expect(boundary).toBeTruthy();
    expect(sent.body.split(`--${boundary}`)).toHaveLength(4);
    expect(sent.body).toMatch(/name="title"\r\n(?:[^\r]+\r\n)*\r\nHello\r\n/);
    expect(sent.body).toMatch(/name="note"\r\n(?:[^\r]+\r\n)*\r\na=1&b\r\n/);
  });

  test('OpenAPI: schemas that all refer to each other do not hang the window', async ({
    app: page,
  }) => {
    const names = Array.from({ length: 24 }, (_, i) => `S${i}`);
    const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
    await pickFile(
      page,
      'OpenAPI',
      'openapi',
      'linked.json',
      JSON.stringify({
        openapi: '3.0.3',
        info: { title: 'Linked wire', version: '1' },
        servers: [{ url: 'https://api.example.com' }],
        paths: {
          '/s': {
            post: {
              operationId: 'createLinked',
              requestBody: { content: { 'application/json': { schema: ref('S0') } } },
              responses: { 200: { description: 'ok' } },
            },
          },
        },
        components: {
          schemas: Object.fromEntries(
            names.map((name) => [
              name,
              {
                type: 'object',
                properties: Object.fromEntries(
                  names.filter((other) => other !== name).map((other) => [other, ref(other)])
                ),
              },
            ])
          ),
        },
      })
    );
    await confirmImport(page);
    await expect(page.getByText('Linked wire', { exact: true }).first()).toBeVisible();
  });

  test('cURL: --aws-sigv4 signs the request', async ({ app: page, servers }) => {
    await pickFile(
      page,
      'cURL',
      'curl',
      'signed.sh',
      `curl '${servers.http.url}/echo?from=sigv4' --aws-sigv4 'aws:amz:eu-west-1:execute-api' -u 'AKIDEXAMPLE:example'\n`
    );
    await confirmImport(page);
    await openAndSend(page, `GET ${new URL(servers.http.url).hostname}`);

    await expect.poll(() => servers.http.requests().length).toBeGreaterThan(0);
    expect(servers.http.requests()[0]!.headers.authorization).toMatch(
      /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/\d{8}\/eu-west-1\/execute-api\/aws4_request/
    );
  });
});
