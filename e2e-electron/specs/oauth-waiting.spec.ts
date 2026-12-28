import type { ElectronApplication, Page } from '@playwright/test';
import { TEST_AUTH_FIXTURES } from '../../e2e/mocks/authRoutes';
import { startMockOAuthServer } from '../../e2e/mocks/mcpOAuthServer';
import { startMockMcpServer } from '../../e2e/mocks/mcpServer';
import { sendButton, setUrl, switchMode } from '../../e2e/utils/selectors';
import { expect, test } from '../fixtures/servers';

/** Sign-ins that finish in a browser: what to do there, how to stop, and what it ended in. */

/** Record the addresses the app hands to the system browser instead of opening them. */
async function recordOpenedUrls(app: ElectronApplication): Promise<() => Promise<string[]>> {
  await app.evaluate(({ shell }) => {
    const opened: string[] = [];
    (globalThis as { __opened?: string[] }).__opened = opened;
    shell.openExternal = async (url: string) => void opened.push(url);
  });
  return () => app.evaluate(() => (globalThis as { __opened?: string[] }).__opened ?? []);
}

async function typeInto(page: Page, label: string, text: string): Promise<void> {
  await page.getByLabel(label, { exact: true }).filter({ visible: true }).click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type(text);
}

test('OAuth 2.0 device code with a confidential client', async ({
  app: page,
  _electronApp,
  servers,
}) => {
  const base = servers.http.url;
  const opened = await recordOpenedUrls(_electronApp.electronApp);
  await switchMode(page, 'http');
  await setUrl(page, `${base}/oauth/protected`);
  await page.getByRole('tab', { name: 'Auth', exact: true }).click();
  await page.getByRole('button', { name: 'OAuth 2.0', exact: true }).click();
  await page.getByRole('combobox', { name: 'Grant type' }).click();
  await page.getByRole('option', { name: 'Device code' }).click();
  await typeInto(page, 'Client ID', TEST_AUTH_FIXTURES.client.id);
  await typeInto(page, 'Client secret', TEST_AUTH_FIXTURES.client.secret);
  await typeInto(page, 'Device authorization URL', `${base}/oauth/device_authorization`);
  await typeInto(page, 'Token URL', `${base}/oauth/token`);

  // Give up on the first try.
  const getToken = page.getByRole('button', { name: 'Get access token' });
  await getToken.click();
  await page.getByRole('link', { name: `${base}/oauth/device_verification` }).click();
  await expect.poll(opened).toEqual([`${base}/oauth/device_verification`]);
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByText('Waiting for you to sign in…')).toHaveCount(0);

  // Approve the second one.
  await getToken.click();
  const code = await page.getByText(/^[0-9A-F]{6}$/).textContent();
  await fetch(`${base}/oauth/_test/complete-device`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ user_code: code ?? '' }),
  });
  await expect(page.getByLabel('Access token', { exact: true })).not.toHaveValue('', {
    timeout: 15_000,
  });
});

test('OAuth 2.0 authorization code, signed in with the system browser', async ({
  app: page,
  _electronApp,
  servers,
}) => {
  const base = servers.http.url;
  const opened = await recordOpenedUrls(_electronApp.electronApp);
  await switchMode(page, 'http');
  await setUrl(page, `${base}/oauth/protected`);
  await page.getByRole('tab', { name: 'Auth', exact: true }).click();
  await page.getByRole('button', { name: 'OAuth 2.0', exact: true }).click();
  await typeInto(page, 'Client ID', TEST_AUTH_FIXTURES.client.id);
  await typeInto(page, 'Client secret (optional)', TEST_AUTH_FIXTURES.client.secret);
  await typeInto(page, 'Authorization URL', `${base}/oauth/authorize`);
  await typeInto(page, 'Token URL', `${base}/oauth/token`);

  // The browser window is closed without signing in.
  const getToken = page.getByRole('button', { name: 'Get access token' });
  await getToken.click();
  await expect(page.getByText('Sign in on the page that opened in your browser.')).toBeVisible();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByText('Sign in on the page that opened in your browser.')).toHaveCount(0);

  await getToken.click();
  await expect.poll(async () => (await opened()).length).toBe(2);
  // The mock approves and redirects to the app.
  const receipt = await fetch((await opened())[1] ?? '');
  expect(await receipt.text()).toContain('Sign-in received');
  await expect(page.getByLabel('Access token', { exact: true })).not.toHaveValue('');
  await sendButton(page).click();
  await expect(page.getByText('200').first()).toBeVisible();
});

test('MCP sign-in can be abandoned, and shows as signed in once done', async ({
  app: page,
  _electronApp,
}) => {
  const auth = await startMockOAuthServer();
  const mcp = await startMockMcpServer({
    oauth: {
      authorizationServers: [auth.url],
      isAuthorized: (header) => auth.isValidAccessToken(header.replace(/^Bearer /, '')),
    },
  });
  try {
    const opened = await recordOpenedUrls(_electronApp.electronApp);
    await switchMode(page, 'mcp');
    const field = page.getByRole('textbox', { name: 'MCP server URL' });
    // A new tab opens with the echo server's address.
    await field.fill('');
    await field.click();
    await page.keyboard.type(mcp.url);
    await page.getByRole('button', { name: /^Options/ }).click();
    await page.getByRole('tab', { name: 'Auth', exact: true }).click();
    await page.getByRole('radio', { name: 'OAuth 2.1' }).click();
    await expect(page.getByTestId('mcp-oauth-status')).toContainText('Not signed in');

    // The browser window is closed without signing in.
    const connect = page.getByRole('button', { name: 'Connect', exact: true });
    await connect.click();
    await expect.poll(async () => (await opened()).length).toBe(1);
    await expect(page.getByText(/finish signing in there/)).toBeVisible();
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(connect).toBeEnabled();

    await connect.click();
    await expect.poll(async () => (await opened()).length).toBe(2);
    await fetch((await opened())[1] ?? ''); // the mock approves and redirects to the app
    const disconnect = page.getByRole('button', { name: 'Disconnect', exact: true });
    await expect(disconnect).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('mcp-oauth-status')).toContainText(/^Signed in/);
    await disconnect.click();
  } finally {
    await mcp.close();
    await auth.close();
  }
});
