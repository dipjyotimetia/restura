import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { VISUALIZER_CSP, VisualizerFrame } from '@/components/shared/VisualizerFrame';
import {
  isVisualizerSandboxUrl,
  VISUALIZER_SANDBOX_CSP,
} from '../../electron/main/security/visualizer-sandbox';

/**
 * Visualizer security boundary — the iframe MUST be sandboxed without
 * `allow-same-origin` so a malicious template can't reach the renderer
 * window's origin. The page it loads MUST carry a strict CSP that blocks
 * outbound network egress so an `<img onerror=fetch(...)>` style payload
 * can't beacon out either.
 *
 * If either guard regresses, this test fails — these are load-bearing
 * for the Postman-parity claim. e2e-electron/specs/visualizer.spec.ts runs
 * real escape attempts against the packaged policy.
 */
const read = (file: string) => readFileSync(path.join(process.cwd(), file), 'utf8');
const sandboxPage = read('public/visualizer-sandbox.html');

const directives = (policy: string) =>
  policy
    .split(';')
    .map((d) => d.trim())
    .filter(Boolean);

/** Load the frame and return what the app hands the sandbox page. */
function deliver(ui: React.ReactElement) {
  const view = render(ui);
  const iframe = view.container.querySelector('iframe')!;
  const post = vi.spyOn(iframe.contentWindow!, 'postMessage').mockImplementation(() => {});
  fireEvent.load(iframe);
  return { ...view, iframe, post };
}

describe('VisualizerFrame — sandboxing & CSP', () => {
  it('renders an iframe with sandbox="allow-scripts" and NO allow-same-origin', () => {
    const { container } = render(<VisualizerFrame template="<h1>hi</h1>" data={{}} />);
    const iframe = container.querySelector('iframe');
    expect(iframe).toBeTruthy();
    const sandbox = iframe?.getAttribute('sandbox') ?? '';
    expect(sandbox).toBe('allow-scripts');
    // Defensive: even if a future contributor adds tokens, allow-same-origin
    // must not be one of them. (Combining the two is what defeats the boundary.)
    expect(sandbox.split(/\s+/)).not.toContain('allow-same-origin');
  });

  it('loads the sandbox page rather than a srcdoc, which would inherit the app CSP', () => {
    const { container } = render(<VisualizerFrame template="<h1>hi</h1>" data={{}} />);
    const iframe = container.querySelector('iframe')!;
    expect(iframe.hasAttribute('srcdoc')).toBe(false);
    expect(iframe.getAttribute('src')).toMatch(/visualizer-sandbox\.html$/);
  });

  it('every copy of the policy blocks remote sources and allows only inline code', () => {
    const meta = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(sandboxPage)?.[1];
    expect(directives(meta ?? '')).toEqual([
      "default-src 'none'",
      "script-src 'unsafe-inline'",
      "style-src 'unsafe-inline'",
      'img-src data:',
      'font-src data:',
      "form-action 'none'",
      "base-uri 'none'",
    ]);
    expect(directives(VISUALIZER_CSP)).toEqual(directives(meta!));
    // Headers can also set `sandbox` (and, on web, who may frame the page).
    expect(directives(VISUALIZER_SANDBOX_CSP)).toEqual([
      ...directives(meta!),
      'sandbox allow-scripts',
    ]);
    const webBlock = read('public/_headers').split('/visualizer-sandbox*')[1]!;
    const web = /^ {2}Content-Security-Policy: (.*)$/m.exec(webBlock)![1]!;
    expect(directives(web)).toEqual([
      ...directives(meta!),
      "frame-ancestors 'self'",
      'sandbox allow-scripts',
    ]);
  });

  it('the sandbox page takes a template only from its parent and only while sandboxed', () => {
    const start = sandboxPage.indexOf('<script>') + '<script>'.length;
    const script = sandboxPage.slice(start, sandboxPage.lastIndexOf('</script>'));
    const run = (win: { parent?: object; origin: string; source?: object }) => {
      let listener: (e: unknown) => void = () => {};
      const parent = {};
      const window: Record<string, unknown> = {};
      window.parent = win.parent === undefined ? parent : window;
      const write = vi.fn();
      new Function('window', 'self', 'document', 'addEventListener', script)(
        window,
        { origin: win.origin },
        { open: vi.fn(), write, close: vi.fn() },
        (_: string, fn: typeof listener) => {
          listener = fn;
        }
      );
      listener({
        source: win.source ?? window.parent,
        data: { type: 'restura:visualize', html: '<p>x</p>' },
      });
      return write;
    };
    expect(run({ origin: 'null' })).toHaveBeenCalledWith('<p>x</p>');
    expect(run({ origin: 'https://restura.dev' })).not.toHaveBeenCalled();
    expect(run({ origin: 'null', source: {} })).not.toHaveBeenCalled();
    expect(run({ origin: 'null', parent: {} })).not.toHaveBeenCalled();
  });

  it('hands the template over once, with the captured data', () => {
    const { iframe, post } = deliver(
      <VisualizerFrame template="<p>x</p>" data={{ title: 'Hello' }} />
    );
    expect(post).toHaveBeenCalledTimes(1);
    const { type, html } = post.mock.calls[0]![0] as { type: string; html: string };
    expect(type).toBe('restura:visualize');
    expect(html).toContain('window.pm = window.pm || {}');
    expect(html).toContain('"title":"Hello"');
    // Writing the template fires `load` again; a template can also reload itself.
    fireEvent.load(iframe);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('a new visualization gets a fresh frame', () => {
    const { iframe, rerender, container } = deliver(<VisualizerFrame template="a" data={1} />);
    rerender(<VisualizerFrame template="a" data={2} />);
    expect(container.querySelector('iframe')).not.toBe(iframe);
  });

  it('refuses to render templates exceeding the 1MB cap', () => {
    const huge = 'x'.repeat(2 * 1024 * 1024);
    const { container } = render(<VisualizerFrame template={huge} data={{}} />);
    expect(container.querySelector('iframe')).toBeFalsy();
    expect(container.textContent).toMatch(/exceeds the 1 MB safety cap/);
  });

  it('on desktop only the shipped sandbox page escapes the app policy', () => {
    const dir = path.resolve('/opt/Restura app/dist/web');
    const page = new URL(`file://${dir.replace(/ /g, '%20')}/visualizer-sandbox.html`).href;
    expect(isVisualizerSandboxUrl(page, dir)).toBe(true);
    for (const url of [
      page.replace('visualizer-sandbox.html', 'index.html'),
      page.replace('/dist/web/', '/dist/other/'),
      'https://example.com/visualizer-sandbox.html',
      'not a url',
    ]) {
      expect(isVisualizerSandboxUrl(url, dir), url).toBe(false);
    }
  });
});
