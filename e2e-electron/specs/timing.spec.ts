import type { Page } from '@playwright/test';
import { sendButton, setUrl, switchMode } from '../../e2e/utils/selectors';
import { expect, test } from '../fixtures/servers';

/**
 * Desktop measures connection phases on direct connections. The local server
 * is an IP literal (no DNS lookup), so the breakdown shows Connect (plain
 * HTTP, no TLS), Waiting and Download, but no DNS row.
 */
const phase = (page: Page, name: string) =>
  page.getByRole('term').filter({ hasText: new RegExp(`^${name}$`) });

test('Timeline shows the measured connection breakdown', async ({ app: page, servers }) => {
  await switchMode(page, 'http');
  await setUrl(page, `${servers.http.url}/json`);
  await sendButton(page).click();
  await expect(page.getByText('200', { exact: true }).first()).toBeVisible();

  await page.getByRole('tab', { name: 'Timeline' }).click();
  await expect(phase(page, 'Connect')).toBeVisible();
  await expect(phase(page, 'Waiting')).toBeVisible();
  await expect(phase(page, 'DNS')).toHaveCount(0);
});

test('a hostname adds a DNS phase', async ({ app: page, servers }) => {
  await switchMode(page, 'http');
  await setUrl(page, `${servers.http.url.replace('127.0.0.1', 'localhost')}/json`);
  await sendButton(page).click();
  await expect(page.getByText('200', { exact: true }).first()).toBeVisible();

  await page.getByRole('tab', { name: 'Timeline' }).click();
  await expect(phase(page, 'DNS')).toBeVisible();
  await expect(phase(page, 'Connect')).toBeVisible();
});
