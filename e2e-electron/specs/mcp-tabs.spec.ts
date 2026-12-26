import path from 'node:path';
import {
  LONG_TOOL_NAME,
  type MockMcpRawServerHandle,
  startMockMcpRawServer,
} from '../../e2e/mocks/mcpRawServer';
import { switchMode } from '../../e2e/utils/selectors';
import { expect, test } from '../fixtures/electronApp';

const STDIO_FIXTURE = path.resolve(__dirname, '../fixtures/mcp-stdio-server.mjs');

type Page = Parameters<typeof switchMode>[0];

const connectButton = (page: Page) => page.getByRole('button', { name: 'Connect', exact: true });
const disconnectButton = (page: Page) =>
  page.getByRole('button', { name: 'Disconnect', exact: true });

async function openMcpTab(page: Page, url?: string): Promise<void> {
  await switchMode(page, 'mcp');
  if (url === undefined) return;
  const field = page.getByPlaceholder('https://mcp.example.com/v1/server');
  await field.click();
  await page.keyboard.type(url);
}

async function connect(page: Page): Promise<void> {
  await connectButton(page).click();
  await expect(disconnectButton(page)).toBeVisible({ timeout: 20_000 });
  const catalog = page.getByRole('button', { name: 'Tools', exact: true });
  if ((await catalog.getAttribute('aria-pressed')) !== 'true') await catalog.click();
}

/**
 * Each MCP tab is its own connection, and the client copes with servers that
 * restart, write Pydantic-style schemas and break their own output schema.
 */
test.describe('Desktop MCP tabs and sessions', () => {
  let server: MockMcpRawServerHandle;
  test.beforeEach(async () => {
    server = await startMockMcpRawServer();
  });
  test.afterEach(async ({ app: page }) => {
    if (await disconnectButton(page).isVisible()) await disconnectButton(page).click();
    await server.close();
  });

  test('typed arguments, results and session upkeep on the wire', async ({ app: page }) => {
    await openMcpTab(page, server.url);
    await connect(page);
    expect(server.clientVersion()).toMatch(/^\d+\.\d+\.\d+/);
    expect(server.clientVersion()).not.toBe('1.0.0');

    // One long name does not widen the rows past the list.
    const right = async (name: string | RegExp) => {
      const box = await page.getByRole('button', { name }).boundingBox();
      return box ? box.x + box.width : Number.NaN;
    };
    expect(await right(new RegExp(LONG_TOOL_NAME))).toBeLessThanOrEqual(
      await right('Hide catalog')
    );

    await page.getByRole('button', { name: /^book/ }).click();
    await page.getByLabel('guest').fill('');
    await page.getByLabel('guest').click();
    await page.keyboard.type('{"name":"Ada","nights":2}');
    await page.getByRole('combobox', { name: 'room' }).selectOption('double');
    await page.getByLabel('note').click();
    await page.keyboard.type('late arrival');

    // The server restarts: it answers 404 to the old session id.
    server.forgetSessions();
    await page.getByRole('button', { name: 'Call tool' }).click();
    await expect(page.getByText('called book').first()).toBeVisible();
    expect(server.toolArguments()).toEqual([
      { guest: { name: 'Ada', nights: 2 }, room: 'double', note: 'late arrival' },
    ]);
    expect(server.initializeCount()).toBe(2);

    await page.getByRole('button', { name: /^wrong-output/ }).click();
    await page.getByRole('button', { name: 'Call tool' }).click();
    await expect(page.getByTestId('mcp-output-schema-issues')).toBeVisible();
    await expect(page.getByText('Tool error', { exact: true })).toHaveCount(0);

    await page.getByRole('button', { name: /^wait/ }).click();
    await page.getByRole('button', { name: 'Call tool' }).click();
    await page.getByRole('tab', { name: /^Log/ }).click();
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(page.getByText('Cancelled', { exact: true }).first()).toBeVisible();
    await expect.poll(() => server.cancelledCount()).toBe(1);

    await disconnectButton(page).click();
    await expect.poll(() => server.deletedSessions()).toHaveLength(1);
  });

  test('a second tab shows none of the first and gets none of its roots', async ({
    app: page,
    _electronApp,
  }) => {
    await openMcpTab(page, server.url);
    await page.getByRole('button', { name: /^Options/ }).click();
    await page.getByRole('tab', { name: /^Roots/ }).click();
    await page.getByRole('button', { name: 'Add root' }).click();
    await page.getByLabel('Root 1 URI').click();
    await page.keyboard.type('file:///home/me/private');
    await page.getByRole('button', { name: 'Save roots' }).click();
    await connect(page);
    await page.getByRole('button', { name: /^book/ }).click();
    await page.getByLabel('guest').fill('{"name":"Ada","nights":2}');
    await page.getByRole('combobox', { name: 'room' }).selectOption('single');
    await page.getByRole('button', { name: 'Call tool' }).click();
    await expect(page.getByText('called book').first()).toBeVisible();

    const { electronApp } = _electronApp;
    await electronApp.evaluate(({ dialog }) => {
      const g = globalThis as unknown as { __tabsDialog?: typeof dialog.showMessageBox };
      g.__tabsDialog = dialog.showMessageBox;
      dialog.showMessageBox = (async (...args: unknown[]) => {
        const { buttons = [] } = args.at(-1) as { buttons?: string[] };
        return { response: buttons.length - 1, checkboxChecked: false };
      }) as typeof dialog.showMessageBox;
    });
    try {
      await openMcpTab(page);
      await expect(page.getByText('Call a tool to see the result')).toBeVisible();
      await page.getByRole('radio', { name: 'stdio' }).click();
      await page
        .getByPlaceholder('Command, e.g. npx or /usr/local/bin/my-mcp-server')
        .fill(process.execPath);
      // Still open from the first tab, whose roots were edited there.
      await expect(page.getByRole('button', { name: /^Options/ })).toHaveAttribute(
        'aria-expanded',
        'true'
      );
      await page.getByRole('tab', { name: 'Launch', exact: true }).click();
      await page.getByLabel('stdio arguments').fill(STDIO_FIXTURE);
      await connect(page);
      await expect(page.getByRole('tab', { name: /^Log/ })).not.toContainText('1');
      await page.getByRole('button', { name: /^roots/ }).click();
      await page.getByRole('button', { name: 'Call tool' }).click();
      await expect(page.getByRole('button', { name: 'Download result' })).toBeVisible();
      await expect(page.getByText('Tool error', { exact: true })).toHaveCount(0);
      await expect(page.getByText('file:///home/me/private')).toHaveCount(0);
    } finally {
      await electronApp.evaluate(({ dialog }) => {
        const g = globalThis as unknown as { __tabsDialog?: typeof dialog.showMessageBox };
        if (g.__tabsDialog) dialog.showMessageBox = g.__tabsDialog;
      });
    }
  });
});
