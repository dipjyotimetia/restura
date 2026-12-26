import type { Page } from '@playwright/test';
import { TEST_AUTH_FIXTURES } from '../../e2e/mocks/authRoutes';
import { sendButton, setUrl, switchMode } from '../../e2e/utils/selectors';
import { expect, test } from '../fixtures/echoLocal';

/**
 * Desktop wire-level auth signing. The renderer configures auth; the actual
 * signing happens in the Electron main process (auth-applier.ts / the shared
 * auth signers) against the exact upstream bytes — a path the web e2e suite
 * (which signs through the Worker) never exercises. echo-local's HTTP server
 * carries the full auth surface and *verifies* the credential, returning 401 on
 * failure and `{ authenticated: true, … }` on success. So asserting a 200 here
 * proves the desktop client signed the request correctly.
 */

// Source the credentials from the same fixtures the mock servers validate
// against, so a rename can never silently desync the spec from the server.
const USER = TEST_AUTH_FIXTURES.user;
const AWS = TEST_AUTH_FIXTURES.aws;
const BEARER_TOKEN = TEST_AUTH_FIXTURES.bearer.token;
const OAUTH1 = TEST_AUTH_FIXTURES.oauth1;

/** Open the Auth tab and pick an auth type from the left-rail picker. */
async function chooseAuth(page: Page, label: string): Promise<void> {
  await page.getByRole('tab', { name: 'Auth', exact: true }).click();
  await page.getByRole('button', { name: label, exact: true }).click();
}

async function expectAuthenticated(page: Page): Promise<void> {
  await expect(page.getByText('200', { exact: true }).first()).toBeVisible();
  await expect(page.getByText(/"authenticated"/).first()).toBeVisible();
}

test.describe('Desktop HTTP auth signing (echo-local)', () => {
  test('Bearer token authenticates', async ({ app: page, echo }) => {
    await switchMode(page, 'http');
    await setUrl(page, `${echo.httpUrl}/bearer`);
    await chooseAuth(page, 'Bearer');
    await page.getByLabel('Token', { exact: true }).fill(BEARER_TOKEN);
    await sendButton(page).click();
    await expectAuthenticated(page);
  });

  // Negative case: the mock is fail-closed (verifies the exact token), so a
  // wrong token must be rejected. Without this, the positive test above is
  // decorative — it would pass even if the client sent a garbage token.
  test('a wrong Bearer token is rejected (fail-closed)', async ({ app: page, echo }) => {
    await switchMode(page, 'http');
    await setUrl(page, `${echo.httpUrl}/bearer`);
    await chooseAuth(page, 'Bearer');
    await page.getByLabel('Token', { exact: true }).fill('not-the-real-token');
    await sendButton(page).click();
    await expect(page.getByText('401', { exact: true }).first()).toBeVisible();
  });

  test('Basic auth signs base64 credentials', async ({ app: page, echo }) => {
    await switchMode(page, 'http');
    await setUrl(page, `${echo.httpUrl}/basic-auth/${USER.username}/${USER.password}`);
    await chooseAuth(page, 'Basic');
    await page.getByLabel('Username', { exact: true }).fill(USER.username);
    await page.getByLabel('Password', { exact: true }).fill(USER.password);
    await sendButton(page).click();
    await expectAuthenticated(page);
  });

  test('API key in a custom header authenticates', async ({ app: page, echo }) => {
    await switchMode(page, 'http');
    await setUrl(page, `${echo.httpUrl}/api-key/header/X-API-Key/secret123`);
    await chooseAuth(page, 'API Key');
    await page.getByLabel('Key', { exact: true }).fill('X-API-Key');
    await page.getByLabel('Value', { exact: true }).fill('secret123');
    await sendButton(page).click();
    await expectAuthenticated(page);
    await expect(page.getByText(/"via"/).first()).toBeVisible();
  });

  // Sign-at-wire auth: the renderer forwards the descriptor and the Electron
  // main process signs at the wire (shared applyAuth → signSigV4). echo-local
  // recomputes and verifies the signature, returning 200 only when it matches —
  // so this exercises the real desktop SigV4 path end-to-end.
  test('AWS SigV4 signature is accepted', async ({ app: page, echo }) => {
    await switchMode(page, 'http');
    await setUrl(page, `${echo.httpUrl}/aws/protected`);
    await chooseAuth(page, 'AWS Signature v4');
    await page.getByLabel('Access key', { exact: true }).fill(AWS.accessKey);
    await page.getByLabel('Secret key', { exact: true }).fill(AWS.secretKey);
    await page.getByLabel('Region', { exact: true }).fill(AWS.region);
    await page.getByLabel('Service', { exact: true }).fill(AWS.service);
    await sendButton(page).click();
    await expectAuthenticated(page);
    // The access key is echoed back only when the signature verifies.
    await expect(page.getByText(/AKIDEXAMPLE/).first()).toBeVisible();
  });

  test('AWS SigV4 sends the session token of temporary credentials', async ({
    app: page,
    echo,
  }) => {
    await switchMode(page, 'http');
    await setUrl(page, `${echo.httpUrl}/echo`);
    await chooseAuth(page, 'AWS Signature v4');
    await page.getByLabel('Access key', { exact: true }).fill(AWS.accessKey);
    await page.getByLabel('Secret key', { exact: true }).fill(AWS.secretKey);
    await page.getByLabel('Session token (temporary credentials)').fill('SESSION-TOKEN');
    await page.getByLabel('Region', { exact: true }).fill(AWS.region);
    await page.getByLabel('Service', { exact: true }).fill(AWS.service);
    await sendButton(page).click();
    await expect(page.getByText(/SESSION-TOKEN/).first()).toBeVisible();
    await expect(page.getByText(/SignedHeaders=[^,]*x-amz-security-token/).first()).toBeVisible();
  });

  // A second sign-at-wire type (signed in the main process by buildWsseHeader,
  // not in the renderer) — confirms the desktop forwards the auth descriptor for
  // the whole sign-at-wire family, not just AWS SigV4. echo verifies the digest.
  test('WSSE digest is accepted', async ({ app: page, echo }) => {
    await switchMode(page, 'http');
    await setUrl(page, `${echo.httpUrl}/wsse/protected`);
    await chooseAuth(page, 'WSSE');
    await page.getByLabel('Username', { exact: true }).fill(USER.username);
    await page.getByLabel('Password', { exact: true }).fill(USER.password);
    await sendButton(page).click();
    await expectAuthenticated(page);
  });

  // Typed with the keyboard, one field after the other: `fill` on both fields
  // hid that the first key of a fresh Digest auth was refused by the store.
  test('Digest credentials can be typed and answer the challenge', async ({ app: page, echo }) => {
    await switchMode(page, 'http');
    await setUrl(page, `${echo.httpUrl}/digest-auth/${USER.username}/${USER.password}`);
    await chooseAuth(page, 'Digest');
    await page.getByLabel('Username', { exact: true }).click();
    await page.keyboard.type(USER.username);
    await expect(page.getByLabel('Username', { exact: true })).toHaveValue(USER.username);
    await page.getByLabel('Password', { exact: true }).click();
    await page.keyboard.type(USER.password);
    await sendButton(page).click();
    await expectAuthenticated(page);
  });

  // OAuth 1.0a — the third sign-at-wire family member, and previously the
  // highest-risk gap: the client has real HMAC-SHA1 wire-signing
  // (buildOAuth1Header) but nothing verified it. /oauth1/protected recomputes
  // the signature with an INDEPENDENT RFC 5849 verifier (validated against the
  // RFC worked example, not the signer's code), so a 200 proves the desktop
  // OAuth1 signing is genuinely RFC-correct end-to-end.
  test('OAuth 1.0 (HMAC-SHA1) signature is accepted', async ({ app: page, echo }) => {
    await switchMode(page, 'http');
    await setUrl(page, `${echo.httpUrl}/oauth1/protected`);
    await chooseAuth(page, 'OAuth 1.0');
    await page.getByLabel('Consumer key', { exact: true }).fill(OAUTH1.consumerKey);
    await page.getByLabel('Consumer secret', { exact: true }).fill(OAUTH1.consumerSecret);
    // 'Enter access token' is a substring of 'Enter access token secret' — exact.
    await page.getByLabel('Access token (optional)', { exact: true }).fill(OAUTH1.accessToken);
    await page
      .getByLabel('Access token secret (optional)', { exact: true })
      .fill(OAUTH1.accessTokenSecret);
    await sendButton(page).click();
    await expectAuthenticated(page);
    // The consumer key is echoed back only when the signature verifies.
    await expect(page.getByText(new RegExp(OAUTH1.consumerKey)).first()).toBeVisible();
  });

  // NTLM (#1069) — desktop-only. The type 1 → 2 → 3 handshake runs in Electron
  // main on one pinned connection; /ntlm/protected verifies the NTLMv2 proof
  // with an independent verifier and rejects a type 3 sent on any socket other
  // than the challenged one, so a 200 proves both the proof and the affinity.
  test('NTLM handshake authenticates on one connection', async ({ app: page, echo }) => {
    await switchMode(page, 'http');
    await setUrl(page, `${echo.httpUrl}/ntlm/protected`);
    await chooseAuth(page, 'NTLM');
    await expect(page.getByTestId('ntlm-unimplemented-warning')).toHaveCount(0);
    await page.getByLabel('Username', { exact: true }).fill(USER.username);
    await page.getByLabel('Password', { exact: true }).fill(USER.password);
    await page.getByPlaceholder('CORP').fill('RESTURA');
    await sendButton(page).click();
    await expectAuthenticated(page);
  });
});
