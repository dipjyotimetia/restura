import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  _electron,
  test as base,
  type ElectronApplication,
  expect,
  type Page,
} from '@playwright/test';

const ROOT = path.resolve(__dirname, '../..');
const MAIN_JS = path.join(ROOT, 'dist/electron/electron/main/main.js');

interface ElectronFixtures {
  app: Page;
  electronProfileDirectory: string;
}

interface ElectronWorkerFixtures {
  _electronApp: { electronApp: ElectronApplication; page: Page; userDataDir: string };
}

/** A profile that a test hands over a second time has had its first run. */
const isNewProfile = (directory: string | undefined) =>
  !directory || !existsSync(directory) || readdirSync(directory).length === 0;

/** Launch the app with a fresh profile and get past its first-run screens. */
export async function launchApp(
  env: Record<string, string> = {},
  firstStart = isNewProfile(env.RESTURA_USER_DATA_DIR)
) {
  // macOS's os.tmpdir() is /var/folders/...; the desktop file boundary
  // correctly rejects system-root paths, including that location. Keep
  // the isolated profile under /tmp on POSIX so file-workspace IPC can be
  // exercised through the same allowlist as a real user-picked project.
  const e2eTempRoot = process.platform === 'win32' ? tmpdir() : '/tmp';
  const userDataDir = mkdtempSync(path.join(e2eTempRoot, 'restura-e2e-'));
  const xdgConfigHome = path.join(userDataDir, 'xdg-config');
  mkdirSync(xdgConfigHome, { recursive: true });
  const electronApp = await _electron.launch({
    // `--ignore-certificate-errors` is a test-only Chromium switch (not a
    // source change). It affects ONLY renderer-initiated TLS; requests,
    // including OAuth2 token requests, go through the main-process undici
    // transports (customCa/mTLS/verifySsl), which it does not touch, so
    // their cert-verification assertions still hold.
    args: [MAIN_JS, '--ignore-certificate-errors'],
    cwd: ROOT,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      RESTURA_DISABLE_AUTO_UPDATE: 'true',
      RESTURA_USER_DATA_DIR: userDataDir,
      XDG_CONFIG_HOME: xdgConfigHome,
      ...env,
    },
  });

  const page = await electronApp.firstWindow();
  page.on('pageerror', (error) => {
    console.error(`[electron-e2e renderer error] ${error.stack ?? error.message}`);
  });
  await page.waitForLoadState('domcontentloaded');

  // Fresh userData ⇒ the first-run welcome shows. Dismiss it via its own
  // UI (addInitScript can't reach the already-loading first window).
  // "Skip to workspace" dismisses the welcome screen; the tour no longer
  // auto-opens, but if it is open "Skip Tour" jumps to the final (privacy)
  // step, so finish with "Get Started". Each step is optional.
  const steps = firstStart ? ['Skip to workspace', 'Skip Tour', 'Get Started'] : [];
  for (const name of steps) {
    try {
      await page
        .getByRole('button', { name })
        .click({ timeout: name === 'Skip to workspace' ? 5_000 : 1_000 });
    } catch {
      // Not shown (already dismissed or feature changed) — fine.
    }
  }
  await expect(page.getByRole('main', { name: 'Request workspace' })).toBeVisible({
    timeout: 15_000,
  });
  return { electronApp, page, userDataDir };
}

/**
 * Worker-scoped Electron launch. One app instance per Playwright worker:
 * launching Electron is expensive (~2-4s) and the renderer is a multi-tab
 * workspace, so tests share the window and open fresh request tabs.
 *
 * - `RESTURA_USER_DATA_DIR` points at a fresh temp dir: isolated storage and
 *   an isolated single-instance lock (a developer's running Restura won't
 *   kill the test launch).
 * - `NODE_ENV=production` so window-manager loads dist/web/index.html rather
 *   than the Vite dev server.
 */
export const test = base.extend<ElectronFixtures, ElectronWorkerFixtures>({
  _electronApp: [
    async ({}, use) => {
      const { electronApp, page, userDataDir } = await launchApp();
      await use({ electronApp, page, userDataDir });

      // A failed spec can leave unsaved work, and the native "save changes?"
      // box has nobody to answer it: without this, the worker hangs here.
      await electronApp.evaluate(({ dialog }) => {
        dialog.showMessageBox = (async (...args: unknown[]) => {
          const { buttons = [] } = args.at(-1) as { buttons?: string[] };
          return { response: Math.max(0, buttons.indexOf("Don't Save")), checkboxChecked: false };
        }) as typeof dialog.showMessageBox;
      });
      await electronApp.close();
      rmSync(userDataDir, { recursive: true, force: true });
    },
    { scope: 'worker' },
  ],

  app: async ({ _electronApp }, use) => {
    const { page } = _electronApp;
    await use(page);
    // The window is shared by every spec in the worker. A spec that leaves a
    // modal open makes the whole app inert (aria-hidden) for the next one, so
    // fail loudly-but-locally by dismissing any leftover dialog here.
    const dialogs = page.getByRole('dialog');
    for (let i = 0; i < 3 && (await dialogs.count()) > 0; i++) {
      await page.keyboard.press('Escape');
      await expect(dialogs)
        .toHaveCount(0, { timeout: 2_000 })
        .catch(() => {});
    }
    // Don't swallow a dialog that survived every attempt: fail the test that
    // left it open instead of poisoning the next one.
    await expect(dialogs).toHaveCount(0, { timeout: 2_000 });
  },
  electronProfileDirectory: async ({ _electronApp }, use) => {
    await use(_electronApp.userDataDir);
  },
});

export { expect };
