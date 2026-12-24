import type { Page } from '@playwright/test';
import { sendButton, setUrl, switchMode } from '../../e2e/utils/selectors';
import { expect, test } from '../fixtures/servers';

/**
 * `pm.visualizer.set` on the real desktop window. The app's own CSP
 * (`script-src 'self'`) used to reach the visualizer frame and block its inline
 * script, so every chart page stayed empty. The frame now has its own document
 * and policy: inline code runs, nothing else does.
 */
async function typePreRequestScript(page: Page, script: string): Promise<void> {
  await page.getByRole('tab', { name: /^Scripts/ }).click();
  const editor = page.locator('.monaco-editor').filter({ visible: true }).first();
  await editor.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.insertText(script);
  await expect(page.getByLabel('has script').first()).toBeVisible();
}

test('a visualizer template runs its script, but cannot reach the app or the network', async ({
  app: page,
  servers,
}) => {
  const base = servers.http.url;
  await switchMode(page, 'http');
  await setUrl(page, `${base}/json`);

  const template = `
    <h1 id="title">empty</h1><pre id="log"></pre>
    <img src="${base}/visualizer-leak?via=img">
    <script>
      document.getElementById('title').textContent = pm.getData().greeting;
      const out = {};
      const attempt = (name, fn) => { try { out[name] = String(fn()); } catch (e) { out[name] = 'blocked'; } };
      attempt('parentDom', () => parent.document.title);
      attempt('ipc', () => typeof window.electron);
      attempt('storage', () => localStorage.length);
      attempt('rtc', () => new RTCPeerConnection().signalingState);
      const nested = document.createElement('iframe');
      nested.src = '${base}/visualizer-leak?via=iframe';
      document.body.append(nested);
      fetch('${base}/visualizer-leak?via=fetch').then(() => 'reached', () => 'blocked').then((r) => {
        out.fetch = r;
        document.getElementById('log').textContent = JSON.stringify(out);
      });
    </script>`;
  await typePreRequestScript(
    page,
    `pm.visualizer.set(${JSON.stringify(template)}, { greeting: 'Hello </script> chart' });`
  );
  await sendButton(page).click();
  await page.getByRole('tab', { name: 'Visualize' }).click();

  const frame = page.frameLocator('iframe[title="Visualization"]');
  await expect(frame.locator('#title')).toHaveText('Hello </script> chart');
  await expect(frame.locator('#log')).not.toBeEmpty();
  expect(JSON.parse((await frame.locator('#log').textContent()) ?? '{}')).toEqual({
    parentDom: 'blocked',
    ipc: 'undefined',
    storage: 'blocked',
    rtc: 'blocked',
    fetch: 'blocked',
  });

  // A second send replaces the page, and navigating the frame away is refused.
  await typePreRequestScript(
    page,
    `pm.visualizer.set('<h1 id="title"></h1><script>document.getElementById("title").textContent = "run " + pm.getData();location.href = "${base}/visualizer-leak?via=navigate";</script>', 2);`
  );
  await sendButton(page).click();
  await expect
    .poll(() => page.frames().some((f) => f !== page.mainFrame() && f.url().startsWith('http')))
    .toBe(false);
  await page.waitForTimeout(500);
  expect(servers.http.requests().filter((r) => r.path.includes('visualizer-leak'))).toEqual([]);
  await expect(page.getByRole('main', { name: 'Request workspace' })).toBeVisible();
});
