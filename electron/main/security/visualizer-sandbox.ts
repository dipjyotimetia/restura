/**
 * The visualizer frame (src/components/shared/VisualizerFrame.tsx) loads one
 * static page shipped with the app. That page runs inline template code, so it
 * needs its own response policy: the app's `script-src 'self'` would block the
 * template and `frame-ancestors 'none'` would block the frame itself.
 * Everything else the window loads keeps the app's policy.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Mirrors the page's own <meta> policy, plus `sandbox`, which only a header can set. */
export const VISUALIZER_SANDBOX_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; " +
  "img-src data:; font-src data:; form-action 'none'; base-uri 'none'; " +
  'sandbox allow-scripts';

/** dist/web, seen from the compiled dist/electron/electron/main/security/. */
const RENDERER_DIR = path.join(__dirname, '../../../../web');

/** True only for the shipped sandbox page itself, by full path. */
export function isVisualizerSandboxUrl(url: string, rendererDir = RENDERER_DIR): boolean {
  if (!url.startsWith('file:')) return false;
  try {
    const target = new URL(url);
    target.search = '';
    target.hash = '';
    return fileURLToPath(target) === path.join(rendererDir, 'visualizer-sandbox.html');
  } catch {
    return false;
  }
}
