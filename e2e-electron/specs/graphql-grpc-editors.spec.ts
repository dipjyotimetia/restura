import type { Locator, Page } from '@playwright/test';
import { type NodeGrpcServerHandle, startNodeGrpcServer } from '../../e2e/mocks/nodeGrpcServer';
import { switchMode } from '../../e2e/utils/selectors';
import { expect, test } from '../fixtures/servers';

/**
 * What the GraphQL and gRPC editors show is what is sent. Everything is typed
 * with the keyboard: these bugs came from Monaco models, so a test that sets the
 * React value directly would not see them.
 */

const editor = (page: Page, name: string): Locator =>
  page
    .locator('.monaco-editor')
    .filter({ visible: true })
    .filter({ has: page.getByRole('textbox', { name }) });

/** Text shown by Monaco, spaces normalised. */
const shown = async (target: Locator): Promise<string> =>
  (await target.locator('.view-lines').innerText()).replace(/\u00a0/g, ' ');

/** Select everything, delete it, then type `text` key by key. */
async function retype(page: Page, target: Locator, text: string): Promise<void> {
  await target.locator('.view-lines').click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.press('Delete');
  await page.keyboard.type(text);
}

const subTab = (page: Page, name: RegExp): Locator => page.getByRole('tab', { name });

test.describe('Desktop GraphQL editors', () => {
  test('the Variables tab and the strip under the query always agree', async ({
    app: page,
    servers,
  }) => {
    await switchMode(page, 'graphql');
    await page
      .getByRole('textbox', { name: 'GraphQL endpoint URL' })
      .fill(`${servers.http.url}/graphql`);
    // Monaco closes each bracket as it is typed; typing the closer steps over it.
    await retype(
      page,
      editor(page, 'GraphQL query'),
      'query Hi($name: String!) { hello(name: $name) }'
    );
    // The template follows the finished type, not the half-typed one.
    await expect.poll(() => shown(editor(page, 'GraphQL variables'))).toContain('"name": ""');

    await subTab(page, /^Variables/).click();
    await retype(page, editor(page, 'GraphQL variables'), '{"name": "Grace"}');
    await expect.poll(() => shown(editor(page, 'GraphQL variables'))).toBe('{"name": "Grace"}');

    await subTab(page, /^Query/).click();
    await expect.poll(() => shown(editor(page, 'GraphQL variables'))).toBe('{"name": "Grace"}');
    await page.getByRole('button', { name: /Send GraphQL query/i }).click();
    await expect(page.getByText(/Hello,\s*Grace!?/).first()).toBeVisible();

    // And back: an edit in the strip shows in the tab.
    await retype(page, editor(page, 'GraphQL variables'), '{"name": "Ada"}');
    await subTab(page, /^Variables/).click();
    await expect.poll(() => shown(editor(page, 'GraphQL variables'))).toBe('{"name": "Ada"}');
  });

  test('a rejected subscription shows the reason at once', async ({ app: page, servers }) => {
    await switchMode(page, 'graphql');
    await page
      .getByRole('textbox', { name: 'GraphQL endpoint URL' })
      .fill(`${servers.ws.url}/graphql-forbidden`);
    await subTab(page, /^Query/).click();
    await retype(page, editor(page, 'GraphQL query'), 'subscription { tick(count: 1) { n } }');
    await page.getByRole('button', { name: /subscribe/i }).click();
    await expect(page.getByText('Connection closed (4403: Forbidden)').first()).toBeVisible({
      timeout: 5_000,
    });
  });
});

test.describe('Desktop gRPC against a Node server with @grpc/reflection', () => {
  let server: NodeGrpcServerHandle;
  test.beforeAll(async () => {
    server = await startNodeGrpcServer();
  });
  test.afterAll(async () => {
    await server.close();
  });

  const message = (page: Page) => editor(page, 'gRPC request message');

  async function pickMethod(page: Page, name: string): Promise<void> {
    await page.getByRole('combobox', { name: /method/i }).click();
    await page.getByRole('option', { name, exact: true }).click();
  }

  test('invokes, shows failures in full and resets the message per method', async ({
    app: page,
  }) => {
    await switchMode(page, 'grpc');
    await page.getByRole('textbox', { name: 'gRPC server URL' }).fill(server.url);
    await page.getByRole('button', { name: 'Load services', exact: true }).click();
    await expect(page.getByText('acme.orders.v1.Orders').first()).toBeVisible({ timeout: 15_000 });
    // Types from the imported file are in the template.
    await expect.poll(() => shown(message(page))).toContain('"currency"');

    await retype(page, message(page), '{"id": "o1", "delay_ms": 7, "note": "hi"}');
    await expect.poll(() => shown(message(page))).toBe('{"id": "o1", "delay_ms": 7, "note": "hi"}');
    await page.getByRole('button', { name: /Invoke gRPC method/i }).click();
    await expect.poll(() => server.lastRequest()).toMatchObject({ id: 'o1', delay_ms: 7 });
    await expect(page.getByText('Schema validation warnings')).toHaveCount(0);

    await pickMethod(page, 'Fail');
    await page.getByRole('button', { name: /Invoke gRPC method/i }).click();
    await expect(page.getByText('order o9 not found').first()).toBeVisible();
    await page.getByRole('tab', { name: /^Trailers/ }).click();
    await expect(page.getByText('trailer 9', { exact: true })).toBeVisible();
    await expect(page.getByText('leading value')).toHaveCount(0);
    await page.getByRole('tab', { name: /^Headers/ }).click();
    await expect(page.getByText('leading value')).toBeVisible();

    await pickMethod(page, 'Ping');
    await expect.poll(() => shown(message(page))).toBe('{}');
  });
});
