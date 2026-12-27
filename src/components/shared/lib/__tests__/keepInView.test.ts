import { afterEach, describe, expect, it, vi } from 'vitest';
import { cutsLeft, endRoom, keepChipInView, scrollTo } from '../keepInView';

/** Seven 100px tabs, 4px apart, in a strip that shows 350px. */
const chips = Array.from({ length: 7 }, (_, i) => ({ start: i * 104, end: i * 104 + 100 }));
const box = { chips, view: 350 };
const END = 6 * 104 + 100;

describe('the scroll position of the strip', () => {
  it('starts on a whole tab wherever the active tab is, and shows all of that tab', () => {
    let from = 0;
    for (const index of [0, 2, 3, 6, 5, 1, 4, 0]) {
      from = scrollTo(box, index, from);
      expect(chips.map((chip) => chip.start)).toContain(from);
      expect(chips[index]?.start).toBeGreaterThanOrEqual(from);
      // 28px clear of the right edge, where the strip fades out while more tabs follow.
      const fade = index === chips.length - 1 ? 0 : 28;
      expect(chips[index]?.end).toBeLessThanOrEqual(from + box.view - fade);
    }
  });

  it('stays put while the tab shows', () => {
    expect(scrollTo(box, 1, 37)).toBe(37);
    // A browser may round scrollLeft away from the tab's own position.
    expect(scrollTo(box, 1, 104.5)).toBe(104.5);
  });

  it('shows the start of a tab that is wider than the strip', () => {
    expect(scrollTo({ chips, view: 80 }, 3, 0)).toBe(312);
  });

  it('leaves just enough room after the last tab to end on a whole tab', () => {
    const maxScroll = END + endRoom(box) - box.view;
    expect(maxScroll).toBe(scrollTo(box, 6, 0));
    expect(endRoom({ chips, view: END })).toBe(0);
    expect(endRoom({ chips: [], view: 350 })).toBe(0);
  });

  it('leaves no room when every tab shows and only the rounded width is short', () => {
    expect(endRoom({ chips, view: END - 0.3 })).toBe(0);
    expect(endRoom({ chips, view: END - 2 })).toBeGreaterThan(0);
  });
});

/** A strip whose tabs are laid out as above, since jsdom lays nothing out. */
function layOut() {
  const strip = document.createElement('div');
  const place = (el: Element, left: () => number, width: number) => {
    el.getBoundingClientRect = () => new DOMRect(left(), 0, width, 30);
  };
  place(strip, () => 0, box.view + 2);
  Object.defineProperty(strip, 'clientWidth', { value: box.view + 2 });
  const tabs = chips.map(({ start }) => {
    const chip = strip.appendChild(document.createElement('div'));
    place(chip, () => 1 + start - strip.scrollLeft, 100);
    return chip.appendChild(document.createElement('button'));
  });
  return { strip, tabs };
}

describe('keepChipInView', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('brings the whole chip into view now and whenever it or the strip resizes', () => {
    let resized: () => void = () => {};
    const observe = vi.fn();
    const disconnect = vi.fn();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          resized = callback;
        }
        observe = observe;
        disconnect = disconnect;
      }
    );
    const { strip, tabs } = layOut();
    const last = tabs[6] as HTMLElement;

    const cleanup = keepChipInView(last);
    expect(strip.scrollLeft).toBe(416);
    expect(cutsLeft(strip)).toBe(false);
    expect(strip.style.getPropertyValue('--strip-end')).toBe('42px');
    expect(observe.mock.calls.flat()).toEqual([last.parentElement, strip]);
    strip.scrollLeft = 30;
    expect(cutsLeft(strip)).toBe(true);
    resized();
    expect(strip.scrollLeft).toBe(416);
    cleanup?.();
    expect(disconnect).toHaveBeenCalledOnce();
    expect(keepChipInView(null)).toBeUndefined();
  });

  it('leaves the strip where the user scrolled it when another tab closes', async () => {
    const { strip, tabs } = layOut();
    const cleanup = keepChipInView(tabs[6] as HTMLElement);
    strip.scrollLeft = 104;
    tabs[4]?.parentElement?.remove();
    await vi.waitFor(() => expect(strip.style.getPropertyValue('--strip-end')).not.toBe('42px'));
    expect(strip.scrollLeft).toBe(104);
    cleanup?.();
  });
});
