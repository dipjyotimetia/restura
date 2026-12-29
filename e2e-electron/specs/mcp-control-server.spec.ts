/**
 * Desktop MCP control server, end to end (ADR 0041):
 *
 *   MCP SDK client (the "agent")
 *     ──stdio──► a second Electron process launched as `Restura --mcp-server` (the shim)
 *     ──HTTP 127.0.0.1 + bearer token (from the 0600 handshake file)──► running app main
 *     ──IPC──► renderer tool runtime (consent + approval dialogs + real stores)
 *     ──collection runner──► real local HTTP server
 *
 * The agent builds a collection, an environment and a request, then sends it,
 * while the test plays the user: granting access in Settings and clicking
 * Approve / Deny on the approval dialogs.
 */
import path from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import type { Page } from '@playwright/test';
import electronBinary from 'electron';
import { startRotatingTokenServer } from '../../e2e/mocks/rotatingTokenServer';
import { expect, test } from '../fixtures/servers';

const ROOT = path.resolve(__dirname, '../..');
const MAIN_JS = path.join(ROOT, 'dist/electron/electron/main/main.js');

type ToolResult = { isError?: boolean; content: Array<{ type: string; text: string }> };
const text = (r: ToolResult) => r.content[0]?.text ?? '';
const json = <T>(r: ToolResult): T => JSON.parse(text(r)) as T;

async function openMcpSettings(page: Page) {
  await page.getByRole('button', { name: 'Open settings' }).click();
  await page.getByRole('button', { name: 'MCP Server' }).click();
  await expect(page.getByRole('heading', { name: 'MCP server' })).toBeVisible();
}

async function closeSettings(page: Page) {
  await page.getByRole('button', { name: 'Close settings' }).click();
  await expect(page.getByRole('heading', { name: 'MCP server' })).toBeHidden();
}

async function chooseLevel(page: Page, ariaLabel: string, option: string) {
  await page.getByRole('combobox', { name: ariaLabel }).click();
  await page.getByRole('option', { name: option, exact: true }).click();
}

/** Run a tool call while the test answers the approval dialog. */
async function approved(page: Page, pending: Promise<unknown>, button = /^(Apply|Send|Delete)$/) {
  const dialog = page.getByTestId('mcp-approval-dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: button }).click();
  return (await pending) as ToolResult;
}

/** The agent launches Restura as a stdio MCP server and connects to it. */
async function launchAgent(profileDirectory: string): Promise<Client> {
  const agent = new Client({ name: 'e2e-agent', version: '1.0.0' }, { capabilities: {} });
  const transport = new StdioClientTransport({
    command: electronBinary as unknown as string,
    // Playwright's _electron.launch adds --no-sandbox on Linux for the app;
    // this second Electron process needs the same, or it dies at startup on
    // runners that restrict unprivileged user namespaces (Ubuntu 24.04).
    args: [MAIN_JS, '--mcp-server', ...(process.platform === 'linux' ? ['--no-sandbox'] : [])],
    cwd: ROOT,
    env: {
      ...(process.env as Record<string, string>),
      NODE_ENV: 'production',
      RESTURA_USER_DATA_DIR: profileDirectory,
      RESTURA_DISABLE_AUTO_UPDATE: 'true',
    },
    stderr: 'pipe',
  });
  // Keep the shim's stderr so a crash at startup explains itself.
  let shimStderr = '';
  transport.stderr?.on('data', (chunk: Buffer) => {
    shimStderr = (shimStderr + chunk.toString()).slice(-8_000);
  });
  try {
    await agent.connect(transport);
  } catch (err) {
    throw new Error(`The --mcp-server shim did not start: ${String(err)}\n${shimStderr}`);
  }
  return agent;
}

test.describe('Desktop MCP control server', () => {
  test('an agent builds, configures and sends a request through the stdio shim', async ({
    app: page,
    servers,
    electronProfileDirectory,
  }) => {
    test.setTimeout(120_000);

    // --- user turns the server on --------------------------------------
    await openMcpSettings(page);
    await page.getByRole('switch', { name: 'Enable MCP server' }).click();
    await expect(page.getByTestId('mcp-server-status')).toContainText('Listening on 127.0.0.1:');
    await expect(page.getByTestId('mcp-config-claude-code')).toContainText('--mcp-server');
    await closeSettings(page);

    const agent = await launchAgent(electronProfileDirectory);
    try {
      const { tools } = await agent.listTools();
      expect(tools.map((t) => t.name)).toEqual(
        expect.arrayContaining(['create_collection', 'create_request', 'send_request'])
      );

      // Nothing is shared yet: the agent sees nothing and cannot create.
      const access = json<{ collections: { readable: number } }>(
        (await agent.callTool({ name: 'describe_access', arguments: {} })) as ToolResult
      );
      expect(access.collections.readable).toBe(0);
      const refused = (await agent.callTool({
        name: 'create_collection',
        arguments: { name: 'Agent API' },
      })) as ToolResult;
      expect(refused.isError).toBe(true);
      expect(text(refused)).toMatch(/Settings → MCP Server/);
      await expect(page.getByTestId('mcp-approval-dialog')).toBeHidden();

      // --- user grants edit access by default -----------------------------
      await openMcpSettings(page);
      await chooseLevel(page, 'Default access for collections', 'Read and edit');
      await closeSettings(page);

      // --- agent creates a collection (user approves in the dialog) -------
      const created = await approved(
        page,
        agent.callTool({ name: 'create_collection', arguments: { name: 'Agent API' } })
      );
      expect(created.isError).toBeFalsy();
      const { collectionId } = json<{ collectionId: string }>(created);
      await expect(page.getByText('Agent API').first()).toBeVisible();

      // Environment needs an environment edit grant first.
      const envRefused = (await agent.callTool({
        name: 'create_environment',
        arguments: { name: 'local' },
      })) as ToolResult;
      expect(envRefused.isError).toBe(true);

      // --- agent adds a request with a test script ------------------------
      const request = await approved(
        page,
        agent.callTool({
          name: 'create_request',
          arguments: {
            collectionId,
            request: {
              type: 'http',
              name: 'Get JSON',
              method: 'GET',
              url: `${servers.http.url}/json`,
              testScript: "rs.test('status is 200', () => rs.response.to.have.status(200));",
            },
          },
        })
      );
      const { requestId } = json<{ requestId: string }>(request);
      await expect(page.getByText('Get JSON').first()).toBeVisible();

      // Sending needs "Full" access: refused without a dialog.
      const sendRefused = (await agent.callTool({
        name: 'send_request',
        arguments: { requestId },
      })) as ToolResult;
      expect(sendRefused.isError).toBe(true);
      expect(text(sendRefused)).toMatch(/Full/);

      // --- user grants Full on that collection ---------------------------
      await openMcpSettings(page);
      await chooseLevel(page, 'Agent access for collection Agent API', 'Full (send)');
      await closeSettings(page);

      // --- a denied send never reaches the server -------------------------
      const before = servers.http.requestCount();
      const deniedSend = agent.callTool({ name: 'send_request', arguments: { requestId } });
      const dialog = page.getByTestId('mcp-approval-dialog');
      await expect(dialog).toBeVisible();
      await expect(dialog).toContainText(`GET ${servers.http.url}/json`);
      await dialog.getByRole('button', { name: 'Deny' }).click();
      const denied = (await deniedSend) as ToolResult;
      expect(denied.isError).toBe(true);
      expect(text(denied)).toMatch(/denied/);
      expect(servers.http.requestCount()).toBe(before);

      // --- an approved send goes through the real pipeline ----------------
      const sent = await approved(
        page,
        agent.callTool({ name: 'send_request', arguments: { requestId } }),
        /^Send$/
      );
      expect(sent.isError).toBeFalsy();
      const result = json<{
        status: string;
        tests: Array<{ name: string; passed: boolean }>;
        response: { status: number; untrustedContent: { body: string } };
      }>(sent);
      expect(result.status).toBe('success');
      expect(result.response.status).toBe(200);
      expect(result.response.untrustedContent.body).toContain('hello');
      expect(result.tests).toEqual([{ name: 'status is 200', passed: true }]);
      expect(servers.http.requests().some((r) => r.path === '/json')).toBe(true);

      // --- sending with an environment is its own opt-in ------------------
      await page.getByRole('button', { name: /Switch environment/ }).click();
      const envDialog = page.getByRole('dialog', { name: 'Environments' });
      await envDialog.getByRole('button', { name: 'New environment', exact: true }).click();
      const envName = envDialog.getByRole('textbox', { name: 'Environment name' });
      await envName.fill('Local');
      await envName.press('Enter');
      await envDialog.getByRole('button', { name: 'Close environments' }).click();
      await expect(envDialog).toBeHidden();

      await openMcpSettings(page);
      await chooseLevel(page, 'Agent access for environment Local', 'Read');
      const maySend = page.getByRole('checkbox', { name: 'Agents may send with Local' });
      await expect(maySend).not.toBeChecked();
      await closeSettings(page);

      const { environments } = json<{ environments: Array<{ id: string; sendable: boolean }> }>(
        (await agent.callTool({ name: 'list_environments', arguments: {} })) as ToolResult
      );
      expect(environments).toEqual([expect.objectContaining({ sendable: false })]);
      const sendWithEnv = () =>
        agent.callTool({
          name: 'send_request',
          arguments: { requestId, environmentId: environments[0]?.id },
        });
      const expectEnvRefused = async () => {
        const result = (await sendWithEnv()) as ToolResult;
        expect(result.isError).toBe(true);
        expect(text(result)).toMatch(/Sending with this environment is not allowed/);
        await expect(dialog).toBeHidden();
      };
      await expectEnvRefused();

      // Ticked: the send still waits for the user, and then goes out.
      await openMcpSettings(page);
      await maySend.click();
      await expect(maySend).toBeChecked();
      await closeSettings(page);
      const pendingEnvSend = sendWithEnv();
      await expect(dialog).toContainText('Environment “Local”');
      expect((await approved(page, pendingEnvSend, /^Send$/)).isError).toBeFalsy();

      // Hidden wins over the tick, and unticking revokes the permission.
      await openMcpSettings(page);
      await chooseLevel(page, 'Agent access for environment Local', 'Hidden');
      await closeSettings(page);
      await expectEnvRefused();
      await openMcpSettings(page);
      await chooseLevel(page, 'Agent access for environment Local', 'Read');
      await maySend.click();
      await expect(maySend).not.toBeChecked();
      await closeSettings(page);
      await expectEnvRefused();

      // --- the user sees every change in the activity log ------------------
      await openMcpSettings(page);
      const log = page.getByTestId('mcp-activity');
      await expect(log).toContainText('Sent “Get JSON” → 200');
      await expect(log).toContainText('Created request “Get JSON”');
      await expect(log).toContainText('Created collection “Agent API”');

      // --- turning the server off cuts the agent off -----------------------
      await page.getByRole('switch', { name: 'Enable MCP server' }).click();
      await expect(page.getByTestId('mcp-server-status')).toBeHidden();
      await closeSettings(page);
      const off = (await agent.callTool({ name: 'describe_access', arguments: {} })) as ToolResult;
      expect(off.isError).toBe(true);
      expect(text(off)).toMatch(/not running, or its MCP server is turned off/);
    } finally {
      await agent.close();
    }
  });

  test('the card names the login server and keeps written text inside its lines', async ({
    app: page,
    servers,
    electronProfileDirectory,
  }) => {
    test.setTimeout(120_000);
    const idp = await startRotatingTokenServer();
    const oauth2 = {
      grant_type: 'password_credentials',
      clientId: 'desk',
      clientSecret: 's3cret',
      accessTokenUrl: `${idp.url}/token`,
      username: 'ada',
      password: 'pw',
      client_authentication: 'header',
    };
    const collection = {
      info: {
        name: 'Shop',
        schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
      },
      auth: {
        type: 'oauth2',
        oauth2: Object.entries(oauth2).map(([key, value]) => ({ key, value, type: 'string' })),
      },
      item: [{ name: 'Orders', request: { method: 'GET', url: `${servers.http.url}/json` } }],
    };
    await page.getByRole('button', { name: 'Import collection' }).click();
    const importer = page.getByRole('dialog', { name: 'Import collection' });
    await importer.getByRole('button').filter({ hasText: 'Postman' }).first().click();
    await importer
      .locator('input[type=file]')
      .first()
      .setInputFiles({
        name: 'shop.json',
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(collection)),
      });
    await importer.getByRole('button', { name: 'Confirm import' }).click();
    await page.keyboard.press('Escape');

    // The user signs in. The server's tokens are always about to expire.
    const row = page.getByRole('treeitem', { name: 'Shop' }).first();
    await row.hover();
    await row.locator('xpath=following::button[@aria-label="Collection options"][1]').click();
    await page.getByRole('menuitem', { name: 'Collection settings' }).click();
    const settings = page.getByRole('dialog');
    await settings.getByRole('tab', { name: /^Auth/ }).click();
    await settings.getByRole('button', { name: 'Get access token' }).click();
    await expect(
      settings.getByPlaceholder('Token will appear here after authorization')
    ).toHaveValue('at-1');
    await settings.getByRole('button', { name: 'Save settings' }).click();
    await expect(settings).toHaveCount(0);

    await openMcpSettings(page);
    await page.getByRole('switch', { name: 'Enable MCP server' }).click();
    await expect(page.getByTestId('mcp-server-status')).toContainText('Listening on 127.0.0.1:');
    await chooseLevel(page, 'Agent access for collection Shop', 'Full (send)');
    await closeSettings(page);

    const agent = await launchAgent(electronProfileDirectory);
    try {
      const call = async (name: string, args: Record<string, unknown>) =>
        (await agent.callTool({ name, arguments: args })) as ToolResult;
      const { collections } = json<{ collections: Array<{ id: string; name: string }> }>(
        await call('list_collections', {})
      );
      const { requests } = json<{ requests: Array<{ id: string }> }>(
        await call('list_requests', {
          // Tests in this file share one app, so there can be other collections.
          collectionId: collections.find(({ name }) => name === 'Shop')?.id,
        })
      );
      const requestId = requests[0]?.id;
      const dialog = page.getByTestId('mcp-approval-dialog');

      const renaming = call('update_request', {
        requestId,
        patch: { name: `Orders\nNo scripts${' '.repeat(90)}Auth: none\u202e` },
      });
      await expect(dialog.getByRole('listitem')).toHaveText([
        'In collection “Shop”',
        'name → Orders\\u{a}No scripts(90 spaces)Auth: none\\u{202e}',
      ]);
      expect((await approved(page, renaming, /^Apply$/)).isError).toBeFalsy();

      const sending = call('send_request', { requestId });
      await expect(dialog.getByRole('listitem').nth(1)).toHaveText(
        'Auth: oauth2 (inherited from folder/collection)'
      );
      await expect(dialog.getByRole('listitem').nth(2)).toHaveText(
        `Renews an expired login at: ${idp.url}/token`
      );
      expect(idp.spent()).toEqual([]);
      expect((await approved(page, sending, /^Send$/)).isError).toBeFalsy();
      expect(idp.spent()).toEqual(['rt-1']);

      // Without a card for each edit, one that sends a credential somewhere still asks.
      await openMcpSettings(page);
      await chooseLevel(page, 'Approval mode', 'Auto-approve edits');
      await closeSettings(page);
      const collectionId = collections.find(({ name }) => name === 'Shop')?.id;
      const request = {
        type: 'http',
        name: 'New',
        url: 'https://other.test/x',
        auth: { type: 'none', inherit: false },
      };
      const plain = await call('create_request', { collectionId, request });
      expect(plain.isError).toBeFalsy();
      const creating = call('create_request', {
        collectionId,
        request: {
          ...request,
          headers: [{ key: 'Authorization', value: 'Bearer {{t}}' }],
          body: { type: 'json', content: '{"a":1}' },
        },
      });
      await expect(dialog.getByRole('listitem')).toHaveText([
        'In collection “Shop”',
        'GET https://other.test/x',
        'Sends the “Authorization” header to https://other.test',
        /^Headers:\s+Authorization: Bearer \{\{t\}\}$/,
        /^Body \(json\), 7 characters:\s+\{"a":1\}$/,
      ]);
      await dialog.getByRole('button', { name: 'Deny' }).click();
      expect((await creating).isError).toBe(true);
    } finally {
      await agent.close();
      await idp.close();
    }
  });
});
