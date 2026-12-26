import type { Page } from '@playwright/test';
import { fillFirstMonacoEditor, sendButton, setUrl, switchMode } from '../../e2e/utils/selectors';
import { expect, test } from '../fixtures/servers';

/**
 * Scripts run in a Web Worker (ADR 0015): one that never ends keeps its own
 * thread busy, the window stays usable, and Cancel / Stop end it at once.
 */

const ENDLESS = 'while (true) {}';

async function openWithScript(page: Page, url: string, script: string): Promise<void> {
  await switchMode(page, 'http');
  await setUrl(page, url);
  await page.keyboard.press('Escape');
  await page.getByRole('tab', { name: /^Scripts/ }).click();
  await fillFirstMonacoEditor(page, script);
  await expect(page.getByLabel('has script').first()).toBeVisible();
}

const cancelButton = (page: Page) => page.getByRole('button', { name: 'Cancel' }).first();

/** The longest the window went without drawing a frame while `work` ran. */
async function longestFreeze(page: Page, work: () => Promise<void>): Promise<number> {
  await page.evaluate(() => {
    const probe = { last: performance.now(), longest: 0, on: true };
    Object.assign(window, { __freezeProbe: probe });
    const frame = () => {
      const now = performance.now();
      probe.longest = Math.max(probe.longest, now - probe.last);
      probe.last = now;
      if (probe.on) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
  await work();
  return page.evaluate(() => {
    const { __freezeProbe: probe } = window as unknown as {
      __freezeProbe: { longest: number; on: boolean };
    };
    probe.on = false;
    return probe.longest;
  });
}

test('an endless script leaves the window usable until its time limit ends it', async ({
  app: page,
  servers,
}) => {
  await openWithScript(page, `${servers.http.url}/echo?after=timeout`, ENDLESS);
  const freeze = await longestFreeze(page, async () => {
    await sendButton(page).click();
    await expect(cancelButton(page)).toBeVisible();
    await page.getByRole('tab', { name: 'Headers', exact: true }).first().click({ timeout: 2_000 });
    await expect(page.getByRole('tab', { name: 'Headers', exact: true }).first()).toHaveAttribute(
      'aria-selected',
      'true'
    );
    // Still running: nothing was sent yet.
    expect(servers.http.requests().filter((r) => r.path === '/echo?after=timeout')).toEqual([]);
    await expect(sendButton(page)).toBeVisible({ timeout: 15_000 });
  });
  expect(freeze).toBeLessThan(1_000);

  await expect
    .poll(() => servers.http.requests().some((r) => r.path === '/echo?after=timeout'))
    .toBe(true);
  await page.getByRole('tab', { name: /^Tests/ }).click();
  await expect(page.getByText('Script execution timed out after 5000ms').first()).toBeVisible();
});

test('Cancel ends a running script at once and nothing is sent', async ({ app: page, servers }) => {
  await openWithScript(page, `${servers.http.url}/echo?after=cancel`, ENDLESS);
  await sendButton(page).click();
  await cancelButton(page).click();
  // Well inside the 5 s the script would otherwise have taken.
  await expect(sendButton(page)).toBeVisible({ timeout: 2_000 });
  await expect(page.getByText(/Request cancelled after/)).toBeVisible();

  // The next script gets a new worker, and the cancelled one sent nothing.
  await fillFirstMonacoEditor(page, "pm.environment.set('next', 'ok')");
  await setUrl(page, `${servers.http.url}/echo?after={{next}}`);
  await page.keyboard.press('Escape');
  await sendButton(page).click();
  await expect
    .poll(() =>
      servers.http
        .requests()
        .map((r) => r.path)
        .filter((path) => path.startsWith('/echo?after='))
    )
    .toEqual(['/echo?after=ok']);
});

test('Stop ends the scripts of a load test', async ({ app: page, servers }) => {
  await openWithScript(page, `${servers.http.url}/echo?load=1`, ENDLESS);
  await page.getByRole('button', { name: 'Open command palette' }).first().click();
  await page.getByRole('combobox', { name: /Search requests/ }).fill('load test');
  await page.getByText('Run load test on current request').click();
  const dialog = page.getByRole('dialog', { name: 'Load test' });
  await dialog.getByLabel('Total requests').fill('200');
  await dialog.getByLabel('Concurrency', { exact: true }).fill('20');
  await dialog.getByRole('button', { name: 'Run load test' }).click();
  await dialog.getByRole('button', { name: 'Stop' }).click();
  await expect(dialog.getByRole('button', { name: 'Run load test' })).toBeVisible({
    timeout: 2_000,
  });
  await page.keyboard.press('Escape');
  expect(servers.http.requests().filter((r) => r.path === '/echo?load=1')).toEqual([]);
});

test('Stop ends the script of a collection run', async ({ app: page, servers }) => {
  const name = 'Endless script spec';
  const collection = {
    opencollection: '1.0.0',
    info: { name },
    items: [
      {
        info: { type: 'http', name: 'Loops' },
        http: { method: 'GET', url: `${servers.http.url}/echo?run=1` },
        runtime: { scripts: [{ type: 'before-request', code: ENDLESS }] },
      },
    ],
  };
  await page.getByRole('button', { name: 'Import collection' }).click();
  const importer = page.getByRole('dialog', { name: 'Import collection' });
  await importer.getByRole('button').filter({ hasText: 'OpenCollection' }).first().click();
  await importer.locator('#file-upload-opencollection').setInputFiles({
    name: 'endless.yml',
    mimeType: 'application/yaml',
    buffer: Buffer.from(JSON.stringify(collection)),
  });
  await importer.getByRole('button', { name: 'Confirm import' }).click();
  await expect(importer).toBeHidden();

  const row = page
    .getByText(name, { exact: true })
    .first()
    .locator('xpath=ancestor::*[.//button[@aria-label="Collection options"]][1]');
  await row.hover();
  await row.getByRole('button', { name: 'Collection options' }).click();
  await page.getByRole('menuitem', { name: 'Run collection' }).click();
  const dialog = page.getByRole('dialog', { name: /Run collection/ });
  await dialog.getByRole('button', { name: /^Run 1 request/ }).click();
  await expect(dialog.getByText('Running Loops…')).toBeVisible();
  await dialog.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(dialog.getByText('Stopped before it finished')).toBeVisible({ timeout: 2_000 });
  await page.keyboard.press('Escape');
  expect(servers.http.requests().filter((r) => r.path === '/echo?run=1')).toEqual([]);
});
