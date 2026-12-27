import type { ElectronApplication, Page } from '@playwright/test';
import { bodyTab, sendButton, setUrl, switchMode } from '../../e2e/utils/selectors';
import { expect, test } from '../fixtures/servers';

/** Dialogs, menus and keys as the desktop window handles them. */

const urlField = (page: Page) => page.getByRole('textbox', { name: 'Request URL' });
const palette = (page: Page) => page.getByRole('dialog', { name: 'Command palette' });

async function newHttpTab(page: Page): Promise<void> {
  await switchMode(page, 'http');
  await expect(sendButton(page)).toBeVisible();
}

/** Clicks an item of the real application menu. */
async function clickMenu(app: ElectronApplication, menu: string, label: string): Promise<void> {
  await app.evaluate(
    ({ BrowserWindow, Menu }, [menuLabel, itemLabel]) => {
      const items = Menu.getApplicationMenu()?.items.find((m) => m.label === menuLabel)?.submenu;
      const item = items?.items.find((entry) => entry.label === itemLabel);
      if (!item) throw new Error(`no menu item ${menuLabel} > ${itemLabel}`);
      const window = BrowserWindow.getAllWindows()[0];
      item.click({ triggeredByAccelerator: false }, window, window?.webContents as never);
    },
    [menu, label] as const
  );
}

/** Whether an element lies wholly inside the window. */
const onScreen = (page: Page, name: string) =>
  page.getByRole('button', { name, exact: true }).evaluate((el) => {
    const box = el.getBoundingClientRect();
    return box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight;
  });

test.describe('Desktop window', () => {
  test('a long name keeps the buttons of the close dialog on screen', async ({
    app: page,
    _electronApp,
  }) => {
    const resize = (width: number, height: number) =>
      _electronApp.electronApp.evaluate(
        ({ BrowserWindow }, size) =>
          BrowserWindow.getAllWindows()[0]?.setContentSize(size.width, size.height),
        { width, height }
      );
    const before = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    await newHttpTab(page);
    await setUrl(
      page,
      `https://api.payments.example.com/v2/customers/${'cus_9f8a7b6c'.repeat(60)}`
    );
    await resize(900, 600);
    try {
      await clickMenu(_electronApp.electronApp, 'File', 'Close Tab');
      await expect(page.getByRole('alertdialog')).toBeVisible();
      for (const name of ['Keep open', 'Save to collection…', 'Close without saving']) {
        await expect.poll(() => onScreen(page, name), name).toBe(true);
      }
      // Behind the dialog the menu opens no tab and does not move the focus.
      const tabs = await page.locator('[role="tab"][aria-keyshortcuts]').count();
      await clickMenu(_electronApp.electronApp, 'File', 'New Request');
      await expect(page.locator('[role="tab"][aria-keyshortcuts]')).toHaveCount(tabs);
      await page.getByRole('button', { name: 'Close without saving', exact: true }).click();
    } finally {
      await resize(before.width, before.height);
    }
  });

  test('Send and its menu stay joined when the bar wraps', async ({ app: page, _electronApp }) => {
    // Zoomed in, the smallest window is this narrow to the page.
    const zoom = (factor: number) =>
      _electronApp.electronApp.evaluate(
        ({ BrowserWindow }, f) => BrowserWindow.getAllWindows()[0]?.webContents.setZoomFactor(f),
        factor
      );
    await newHttpTab(page);
    try {
      for (const factor of [1, 2.5]) {
        await zoom(factor);
        await expect
          .poll(async () => {
            const send = await sendButton(page).boundingBox();
            const menu = await page
              .getByRole('button', { name: 'More ways to send' })
              .boundingBox();
            return send && menu && Math.abs(menu.x - (send.x + send.width));
          }, `at zoom ${factor}`)
          .toBeLessThan(2);
      }
    } finally {
      await zoom(1);
      await clickMenu(_electronApp.electronApp, 'File', 'Close Tab');
    }
  });

  test('closing a dialog gives the focus back', async ({ app: page }) => {
    await newHttpTab(page);
    await urlField(page).click();
    for (const open of ['Control+k', 'Control+/']) {
      await page.keyboard.press(open);
      await expect(page.getByRole('dialog')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(urlField(page)).toBeFocused();
    }
    // Alt with a digit works from the field too.
    await page.keyboard.press('Alt+2');
    await expect(page.getByRole('tab', { name: /^Headers/, selected: true })).toBeVisible();
  });

  test('Ctrl+K and the Edit menu work inside a code editor', async ({
    app: page,
    _electronApp,
  }) => {
    await newHttpTab(page);
    await bodyTab(page).click();
    await page.getByRole('radio', { name: 'JSON', exact: true }).click();
    const editor = page.locator('main .monaco-editor').first();
    const text = () =>
      editor.locator('.view-lines').evaluate((el) => el.textContent?.replaceAll('\u00a0', ' '));
    await editor.locator('.view-lines').click();
    await page.keyboard.press('Control+A');
    await page.keyboard.insertText('11');
    await expect.poll(text).toBe('11');

    await page.keyboard.press('Control+k');
    await expect(palette(page)).toBeVisible();
    await page.keyboard.type('env');
    await expect(palette(page).getByRole('combobox')).toHaveValue('env');
    await page.keyboard.press('Escape');
    await expect(palette(page)).toHaveCount(0);
    expect(await text()).toBe('11');

    await clickMenu(_electronApp.electronApp, 'Edit', 'Select All');
    await page.keyboard.insertText('22');
    await expect.poll(text).toBe('22');
    await clickMenu(_electronApp.electronApp, 'Edit', 'Undo');
    await expect.poll(text).toBe('11');
  });

  test('a right click in a field offers cut, copy and paste', async ({
    app: page,
    _electronApp,
  }) => {
    const { electronApp } = _electronApp;
    await electronApp.evaluate(({ Menu }) => {
      const shown = globalThis as unknown as { shownMenu?: string[]; realPopup?: unknown };
      shown.realPopup = Menu.prototype.popup;
      Menu.prototype.popup = function popup() {
        shown.shownMenu = this.items.map((item) => item.role ?? item.type);
      };
    });
    try {
      await newHttpTab(page);
      await urlField(page).click({ button: 'right' });
      await expect
        .poll(() =>
          electronApp.evaluate(
            () => (globalThis as unknown as { shownMenu?: string[] }).shownMenu ?? []
          )
        )
        .toEqual(['cut', 'copy', 'paste', 'separator', 'selectall']);
    } finally {
      await electronApp.evaluate(({ Menu }) => {
        Menu.prototype.popup = (globalThis as unknown as { realPopup: never }).realPopup;
      });
    }
  });

  test('a pasted URL replaces the example and is sent as the bar shows it', async ({
    app: page,
    servers,
  }) => {
    await newHttpTab(page);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await urlField(page).click();
    await expect
      .poll(() => page.evaluate(() => getSelection()?.toString()))
      .toBe('https://echo.restura.dev/anything');
    await page.keyboard.insertText(`${servers.http.url}/echo?b=2`);
    await page.keyboard.press('Control+A');
    await page.keyboard.insertText(`${servers.http.url}/echo?a=1&b=2`);
    // New tabs open on the section used last.
    await page.getByRole('tab', { name: /^Params/ }).click();
    await page.getByRole('textbox', { name: 'Value, row 2' }).fill('2  ');
    await sendButton(page).click();
    await expect.poll(() => servers.http.requests().at(-1)?.path).toBe('/echo?a=1&b=2%20%20');
  });

  test('menu items leave the AI Lab for the request they open', async ({
    app: page,
    _electronApp,
  }) => {
    await page.getByRole('button', { name: 'AI Lab' }).first().click();
    await expect(sendButton(page)).toHaveCount(0);
    await page.keyboard.press('Control+/');
    await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await clickMenu(_electronApp.electronApp, 'File', 'New Request');
    await expect(urlField(page)).toBeFocused();
  });
});
