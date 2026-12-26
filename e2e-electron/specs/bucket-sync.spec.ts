import { rmSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { type MockS3ServerHandle, startMockS3Server } from '../../e2e/mocks/s3Server';
import { setUrl, switchMode } from '../../e2e/utils/selectors';
import { test as base, expect, launchApp } from '../fixtures/electronApp';

/** Bucket sync (ADR 0047) between two desktop profiles over one S3-compatible bucket. */

const BUCKET = 'team';
const PASSPHRASE = 'correct horse battery';

const test = base.extend<{ s3: MockS3ServerHandle; alice: Page; bob: Page }>({
  s3: async ({}, use) => {
    const server = await startMockS3Server();
    await use(server);
    await server.close();
  },
  alice: async ({}, use) => withProfile(use),
  bob: async ({}, use) => withProfile(use),
});

async function withProfile(use: (page: Page) => Promise<void>): Promise<void> {
  const { electronApp, page, userDataDir } = await launchApp();
  await page.getByRole('button', { name: 'Open settings' }).click();
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await settings.getByRole('navigation').getByRole('button', { name: 'General' }).click();
  await settings.getByRole('switch', { name: 'Collection sync & sharing' }).click();
  await settings.getByRole('button', { name: 'Close settings' }).click();
  await use(page);
  await electronApp.close();
  rmSync(userDataDir, { recursive: true, force: true });
}

const url = (page: Page) => page.getByRole('textbox', { name: 'Request URL' });
const item = (page: Page, name: string) => page.getByRole('treeitem', { name });

/** Save the active tab as `name` in the collection `API` (created on first use). */
async function saveAs(page: Page, name: string, first: boolean): Promise<void> {
  await page
    .getByRole('tablist', { name: 'Request tabs' })
    .getByRole('tab', { selected: true })
    .click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Save to collection…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Save to collection' });
  await dialog.getByPlaceholder('Request name').fill(name);
  if (first) await dialog.getByPlaceholder('New collection name').fill('API');
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(item(page, name)).toBeVisible();
}

/** Type a new URL into the open tab of `name` and save it. */
async function editUrl(page: Page, name: string, next: string): Promise<void> {
  await item(page, name).click();
  await url(page).click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type(next);
  await page.keyboard.press('ControlOrMeta+s');
  await expect(
    page.getByRole('tablist', { name: 'Request tabs' }).getByRole('tab', { selected: true })
  ).toHaveAccessibleName(name);
}

async function openBucketDialog(page: Page): Promise<void> {
  const collection = page.getByRole('treeitem', { name: /^API/ });
  await collection.hover();
  await collection.locator('xpath=following::button[@aria-label="Collection options"][1]').click();
  await page.getByRole('menuitem', { name: /bucket/i }).click();
}

async function fillBucket(page: Page, s3: MockS3ServerHandle, passphrase: string): Promise<void> {
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('radio', { name: 'MinIO' }).click();
  await dialog.getByLabel('Endpoint').fill(s3.url);
  await dialog.getByLabel('Bucket', { exact: true }).fill(BUCKET);
  await dialog.getByLabel('Access key ID').fill(s3.credentials.accessKeyId);
  await dialog.getByLabel('Secret access key').fill(s3.credentials.secretAccessKey);
  await dialog.getByLabel(/^Passphrase/).fill(passphrase);
  await dialog.getByLabel('Confirm passphrase').fill(passphrase);
}

/** Open the dialog and press Sync now; `outcome` is what the dialog or toast then says. */
async function sync(page: Page, outcome: string | RegExp): Promise<void> {
  await openBucketDialog(page);
  await page.getByRole('button', { name: 'Sync now' }).click();
  await expect(page.getByText(outcome).first()).toBeVisible({ timeout: 15_000 });
}

const closeDialog = async (page: Page) => {
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
};

test('two profiles share a collection through an encrypted bucket', async ({ alice, bob, s3 }) => {
  test.setTimeout(180_000);

  // Alice binds and uploads. A header holding a secret stays on her machine.
  await switchMode(alice, 'http');
  await setUrl(alice, 'http://127.0.0.1:9/v1');
  await alice.getByRole('tab', { name: 'Headers', exact: true }).click();
  await alice.getByLabel('New entry key').click();
  await alice.keyboard.type('Authorization');
  await alice.getByLabel('New entry value').click();
  await alice.keyboard.type('Bearer only-on-alice');
  await saveAs(alice, 'Get user', true);
  await openBucketDialog(alice);
  await fillBucket(alice, s3, PASSPHRASE);
  await alice.getByLabel('Confirm passphrase').fill('something else');
  await expect(alice.getByText('The passphrases do not match.')).toBeVisible();
  await expect(alice.getByRole('button', { name: 'Connect bucket' })).toBeDisabled();
  await alice.getByLabel('Confirm passphrase').fill(PASSPHRASE);
  await alice.getByRole('button', { name: 'Connect bucket' }).click();
  await alice.getByRole('button', { name: 'Sync now' }).click();
  await expect(alice.getByText('Synced revision 1. 1 inline secret stayed local.')).toBeVisible();
  const collectionId = (await alice.getByRole('dialog').locator('code').innerText()).trim();
  await closeDialog(alice);

  const stored = [...s3.objects().values()].map((body) => body.toString('utf8')).join('\n');
  expect(s3.keys(BUCKET)).toContain(`restura/collections/${collectionId}/manifest.json`);
  expect(stored).not.toContain('only-on-alice');
  expect(stored).not.toContain('127.0.0.1:9/v1');

  // Bob pulls: refused with the wrong passphrase, leaving nothing behind.
  const pull = async (passphrase: string) => {
    await bob.getByRole('button', { name: 'Pull a collection from a bucket' }).click();
    await bob.getByLabel(/^Collection id/).fill(collectionId);
    await fillBucket(bob, s3, passphrase);
    await bob.getByRole('button', { name: 'Pull collection', exact: true }).click();
  };
  await bob.getByRole('tab', { name: 'Collections', exact: true }).click();
  await pull('not the passphrase');
  await expect(bob.getByText(/wrong passphrase/).first()).toBeVisible({ timeout: 15_000 });
  await closeDialog(bob);
  await expect(bob.getByRole('treeitem')).toHaveCount(0);
  await pull(PASSPHRASE);
  await expect(item(bob, 'Get user')).toBeVisible({ timeout: 15_000 });
  await item(bob, 'Get user').click();
  await expect(url(bob)).toHaveValue('http://127.0.0.1:9/v1');
  await bob.getByRole('tab', { name: /^Headers/ }).click();
  await expect(bob.getByLabel('Header key, row 1')).toHaveValue('Authorization');
  await expect(bob.getByLabel('Header value, row 1')).toHaveValue('');

  // An offline bucket changes nothing, and the next sync catches up.
  await switchMode(alice, 'http');
  await setUrl(alice, 'http://127.0.0.1:9/orders');
  await saveAs(alice, 'Orders', false);
  await s3.stop();
  await sync(alice, 'Could not reach the bucket endpoint.');
  await s3.start();
  await alice.getByRole('button', { name: 'Sync now' }).click();
  await expect(alice.getByText(/Synced revision 2\./)).toBeVisible();
  await closeDialog(alice);
  await sync(bob, 'Synced revision 2.');
  await closeDialog(bob);
  await item(bob, 'Orders').click();
  await expect(url(bob)).toHaveValue('http://127.0.0.1:9/orders');

  // Both change the same field: Bob is asked, and his open tab shows the result.
  await editUrl(alice, 'Orders', 'http://127.0.0.1:9/alice');
  await sync(alice, /Synced revision 3\./);
  await closeDialog(alice);
  await editUrl(bob, 'Orders', 'http://127.0.0.1:9/bob');
  await sync(bob, 'Changed on both sides');
  await bob.getByRole('button', { name: 'Resolve orders.yaml' }).click();
  await bob.getByRole('button', { name: 'Use incoming for /http/url' }).click();
  await bob.getByRole('button', { name: 'Resolve file' }).click();
  await expect(bob.getByText('Changed on both sides')).toHaveCount(0);
  await closeDialog(bob);
  await expect(url(bob)).toHaveValue('http://127.0.0.1:9/alice');

  // Bob deletes a request Alice has open: her tab stays, linked to nothing.
  await item(bob, 'Orders').hover();
  await item(bob, 'Orders')
    .locator('xpath=following::button[@aria-label="Request options"][1]')
    .click();
  await bob.getByRole('menuitem', { name: /^Delete/ }).click();
  await bob
    .getByRole('alertdialog')
    .getByRole('button', { name: /Delete/ })
    .click();
  await expect(item(bob, 'Orders')).toHaveCount(0);
  await sync(bob, /Synced revision 4\./);
  await closeDialog(bob);
  await sync(alice, /Synced revision 4\./);
  await closeDialog(alice);
  await expect(item(alice, 'Orders')).toHaveCount(0);
  await expect(
    alice.getByRole('tablist', { name: 'Request tabs' }).getByRole('tab', { selected: true })
  ).toHaveAccessibleName('Orders, unsaved changes');

  // A change to the request that holds Alice's secret: taking it keeps the secret
  // while it goes to the same server, and leaves it blank for another one.
  const takeRemote = async (address: string, revision: RegExp) => {
    await editUrl(bob, 'Get user', address);
    await sync(bob, revision);
    await closeDialog(bob);
    await sync(alice, /These items hold secrets on this device/);
    await alice.getByRole('button', { name: 'Take all remote' }).click();
    await expect(alice.getByText('Sync finished.')).toBeVisible();
    await closeDialog(alice);
    await item(alice, 'Get user').click();
    await expect(url(alice)).toHaveValue(address);
  };
  const header = alice.getByLabel('Header value, row 1');
  await takeRemote('http://127.0.0.1:9/v2', /Synced revision 5\./);
  await expect(header).toHaveValue('Bearer only-on-alice');
  await expect(alice.getByText('Re-enter secrets in API')).toHaveCount(0);
  await takeRemote('http://elsewhere.example/v2', /Synced revision 6\./);
  await expect(header).toHaveValue('');
  await expect(alice.getByText('Re-enter secrets in API')).toBeVisible();
});
