import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  featurePosition,
  features,
  fitScale,
  minReadableScale,
  startScale,
} from '../src/data/product-tree';

const windowListeners = vi.spyOn(window, 'addEventListener');
const documentListeners = vi.spyOn(document, 'addEventListener');

const rect = (top: number, bottom: number) => ({
  top,
  bottom,
  left: 0,
  right: 1000,
  width: 1000,
  height: bottom - top,
  x: 0,
  y: top,
  toJSON: () => ({}),
});

beforeEach(async () => {
  windowListeners.mockClear();
  documentListeners.mockClear();
  vi.resetModules();
  vi.useFakeTimers();
  history.replaceState(null, '', '/roadmap/');
  vi.stubGlobal('matchMedia', () => ({
    matches: true,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    }
  );
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) =>
    setTimeout(() => callback(performance.now()), 0)
  );
  vi.stubGlobal('cancelAnimationFrame', clearTimeout);
  document.body.innerHTML = `
    <button id="tree-view">Tree</button><button id="list-view">List</button>
    <button id="zoom-in"></button><button id="zoom-out"></button><button id="reset-map"></button><output id="zoom-level"></output>
    <button id="clear-search"></button><button id="clear-filters"></button><button id="theme-toggle"></button>
    <input id="feature-search"><ul id="search-results"></ul><p id="result-count"></p><div id="empty-state"></div><div id="tree-controls"></div>
    <div id="tree-viewport"><div id="tree-canvas"><svg class="connections"><g id="dependency-lines"></g></svg>
    ${features.map((feature) => `<article data-card="${feature.id}"><button data-feature="${feature.id}"></button></article>`).join('')}</div></div>
    <div id="feature-list">${features.map((feature) => `<details data-list-feature="${feature.id}"><summary>${feature.title}</summary><div class="list-detail"></div></details>`).join('')}</div>
    <section id="feature-detail" hidden><button id="close-detail"></button><h3 id="detail-title" tabindex="-1"></h3><p id="detail-description"></p><p id="detail-status"></p>
    <h3 id="detail-platform-heading"></h3><p id="detail-platforms"></p><p id="detail-planned-note"></p>
    <div id="detail-prerequisites"><ul></ul></div><div id="detail-unlocks"><ul></ul></div><div id="detail-tracking" hidden><ul></ul></div><a id="detail-docs"></a><button id="copy-link"></button><span id="copy-status"></span></section>`;
  const viewport = document.getElementById('tree-viewport')!;
  Object.defineProperties(viewport, { clientWidth: { value: 1000 }, clientHeight: { value: 600 } });
  viewport.getBoundingClientRect = () => rect(0, 600);
  Object.defineProperty(document.getElementById('feature-detail'), 'offsetHeight', { value: 200 });
  await import('../src/scripts/product-tree');
  vi.runAllTimers();
  document.getElementById('tree-view')!.click();
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  for (const [type, listener, options] of windowListeners.mock.calls)
    window.removeEventListener(type, listener, options);
  for (const [type, listener, options] of documentListeners.mock.calls)
    document.removeEventListener(type, listener, options);
  document.body.replaceChildren();
});

it('keeps the incoming fragment when navigating between open features', () => {
  const navigate = (id: string) => {
    history.replaceState(null, '', `/roadmap/#${id}`);
    window.dispatchEvent(new Event('hashchange'));
  };
  navigate('http');
  navigate('graphql');
  expect(location.hash).toBe('#graphql');
  expect(document.getElementById('detail-title')!.textContent).toBe('GraphQL');
});

it('retains keyboard focus after following a feature relationship', () => {
  document.querySelector<HTMLButtonElement>('[data-feature="har-import"]')!.click();
  const prerequisite = document.querySelector<HTMLButtonElement>('#detail-prerequisites button')!;
  prerequisite.focus();
  prerequisite.click();
  expect(document.getElementById('detail-title')!.textContent).toBe('Import & export');
  expect(document.activeElement?.id).toBe('detail-title');
});

it('opens details beside a clicked node without moving the camera', () => {
  const canvas = document.getElementById('tree-canvas')!;
  const before = canvas.style.transform;
  document.querySelector<HTMLButtonElement>('[data-feature="http"]')!.click();
  expect(document.getElementById('feature-detail')!.hidden).toBe(false);
  expect(canvas.style.transform).toBe(before);
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  expect(document.getElementById('feature-detail')!.hidden).toBe(true);
  expect(document.activeElement?.getAttribute('data-feature')).toBe('http');
});

it('pans to a node that receives focus off screen', () => {
  const node = document.querySelector<HTMLButtonElement>('[data-feature="graphql"]')!;
  node.getBoundingClientRect = () => rect(1000, 1062);
  node.focus();
  const graphQL = features.find((feature) => feature.id === 'graphql')!;
  const expectedY = 300 - featurePosition(graphQL).y * startScale(1000, 600);
  // jsdom 31 serialises transform lengths to 3 d.p., so compare numerically.
  const match = /translate\(\s*-?[\d.]+px,\s*(-?[\d.]+)px\)/.exec(
    document.getElementById('tree-canvas')!.style.transform
  );
  expect(Number(match?.[1])).toBeCloseTo(expectedY, 2);
});

afterAll(() => {
  windowListeners.mockRestore();
  documentListeners.mockRestore();
});

const pointer = (type: string, target: Element, x: number, y: number, id = 1) => {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y });
  Object.defineProperty(event, 'pointerId', { value: id });
  target.dispatchEvent(event);
};

it('pans when a drag starts on a card, without opening that card', () => {
  const viewport = document.getElementById('tree-viewport')!;
  viewport.setPointerCapture = vi.fn();
  const card = document.querySelector<HTMLButtonElement>('[data-feature="http"]')!;
  const before = document.getElementById('tree-canvas')!.style.transform;
  pointer('pointerdown', card, 100, 100);
  pointer('pointermove', card, 100, 160);
  pointer('pointerup', card, 100, 160);
  card.click();
  expect(document.getElementById('tree-canvas')!.style.transform).not.toBe(before);
  expect(document.getElementById('feature-detail')!.hidden).toBe(true);
});

it('still opens a card on a tap that does not move', () => {
  const card = document.querySelector<HTMLButtonElement>('[data-feature="http"]')!;
  pointer('pointerdown', card, 100, 100);
  pointer('pointerup', card, 102, 101);
  card.click();
  expect(document.getElementById('detail-title')!.textContent).toBe('HTTP / REST');
});

it('zooms on the wheel and lets the page scroll once zoom hits its limit', () => {
  const viewport = document.getElementById('tree-viewport')!;
  const canvas = document.getElementById('tree-canvas')!;
  const wheel = (init: WheelEventInit) => {
    const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, ...init });
    viewport.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const before = canvas.style.transform;
  expect(wheel({ deltaY: -100 })).toBe(true);
  expect(canvas.style.transform).not.toBe(before);
  expect(canvas.style.transform).toMatch(/scale\(/);
  for (let i = 0; i < 40; i++) wheel({ deltaY: -100 });
  expect(wheel({ deltaY: -100 })).toBe(false);
});

it('pans sideways on Shift + wheel instead of zooming', () => {
  const viewport = document.getElementById('tree-viewport')!;
  const level = document.getElementById('zoom-level') as HTMLOutputElement;
  const zoomBefore = level.value;
  const event = new WheelEvent('wheel', {
    deltaY: 100,
    shiftKey: true,
    bubbles: true,
    cancelable: true,
  });
  viewport.dispatchEvent(event);
  expect(level.value).toBe(zoomBefore);
});

it('frames one readable column on phones but fits the whole map on desktop', () => {
  expect(fitScale(390, 600)).toBe(1);
  expect(fitScale(800, 600)).toBeLessThan(0.5);
});

it('opens the tree at a readable scale when the whole map would be too small', () => {
  expect(fitScale(1440, 800)).toBeLessThan(minReadableScale);
  expect(startScale(1440, 800)).toBeGreaterThanOrEqual(minReadableScale);
  expect(startScale(390, 600)).toBe(fitScale(390, 600));
});

it('links a feature to its GitHub epic, issues, and known gaps', () => {
  document.querySelector<HTMLButtonElement>('[data-feature="kafka"]')!.click();
  const section = document.getElementById('detail-tracking')!;
  expect(section.hidden).toBe(false);
  const links = [...section.querySelectorAll('a')].map((link) => link.textContent);
  expect(links).toEqual(['Epic #849', 'Open known gaps']);
  document.querySelector<HTMLButtonElement>('[data-feature="nats"]')!.click();
  expect(section.hidden).toBe(true);
});
