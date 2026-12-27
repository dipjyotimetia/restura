import { expect, test } from '../fixtures/electronApp';

/**
 * File-menu tab commands reach the renderer as menu events: Close Tab
 * (CmdOrCtrl+W), Reopen Closed Tab (CmdOrCtrl+Shift+T) and New Request.
 * Clicks go through the real application menu, as an accelerator would.
 */
async function clickFileMenuItem(
  electronApp: import('@playwright/test').ElectronApplication,
  label: string
) {
  await electronApp.evaluate(({ BrowserWindow, Menu }, itemLabel) => {
    const file = Menu.getApplicationMenu()?.items.find((item) => item.label === 'File');
    const item = file?.submenu?.items.find((entry) => entry.label === itemLabel);
    if (!item) throw new Error(`File menu has no "${itemLabel}" item`);
    item.click(undefined, BrowserWindow.getAllWindows()[0], undefined as never);
  }, label);
}

test('File menu closes, reopens and creates request tabs', async ({ app: page, _electronApp }) => {
  const { electronApp } = _electronApp;
  // The app is shared across specs: dismiss any dialog a previous spec left
  // open (a modal hides the tab strip from role queries).
  for (let i = 0; i < 3 && (await page.getByRole('dialog').count()) > 0; i++) {
    await page.keyboard.press('Escape');
  }
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const tabs = page.getByRole('tablist', { name: 'Request tabs' }).getByRole('tab');
  const before = await tabs.count();

  await clickFileMenuItem(electronApp, 'New Request');
  await expect(tabs).toHaveCount(before + 1);

  await clickFileMenuItem(electronApp, 'Close Tab');
  await expect(tabs).toHaveCount(before);

  await clickFileMenuItem(electronApp, 'Reopen Closed Tab');
  await expect(tabs).toHaveCount(before + 1);

  // The window-close role moved off Cmd/Ctrl+W.
  const closeAccelerator = await electronApp.evaluate(({ Menu }) => {
    const all = Menu.getApplicationMenu()?.items.flatMap((m) => m.submenu?.items ?? []) ?? [];
    return all.find((item) => item.role === 'close')?.accelerator ?? null;
  });
  expect(closeAccelerator).toBe('CmdOrCtrl+Shift+W');
});

test('the new-request button stays put after the last tab', async ({ app: page, _electronApp }) => {
  const { electronApp } = _electronApp;
  const tabs = page.getByRole('tablist', { name: 'Request tabs' }).getByRole('tab');
  const before = await tabs.count();
  // Its distance from the last tab over ten frames, and whether every tab shows. A
  // strip that is scrolled leaves room after the last tab.
  const gaps = () =>
    page.evaluate(async () => {
      const strip = document.querySelector('[role="tablist"][aria-label="Request tabs"]');
      const button = document.querySelector('button[aria-label="New request"]');
      const seen = new Set<number>();
      let fits = true;
      for (let i = 0; i < 10; i++) {
        await new Promise(requestAnimationFrame);
        const end = strip?.lastElementChild?.getBoundingClientRect().right ?? 0;
        seen.add(Math.round((button?.getBoundingClientRect().left ?? 0) - end));
        fits &&= strip?.scrollLeft === 0 && end <= strip.getBoundingClientRect().right;
      }
      return { seen: [...seen], fits };
    });
  for (let opened = 1; opened <= 6; opened++) {
    await clickFileMenuItem(electronApp, 'New Request');
    await expect(tabs).toHaveCount(before + opened);
    await expect
      .poll(
        async () => {
          const { seen, fits } = await gaps();
          return seen.length === 1 && (!fits || (seen[0] ?? 0) < 10);
        },
        { message: `${before + opened} tabs`, timeout: 3000 }
      )
      .toBe(true);
  }
  for (let left = 5; left >= 0; left--) {
    await clickFileMenuItem(electronApp, 'Close Tab');
    await expect(tabs).toHaveCount(before + left);
  }
});
