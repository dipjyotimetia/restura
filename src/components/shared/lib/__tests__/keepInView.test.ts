import { afterEach, describe, expect, it, vi } from 'vitest';
import { keepChipInView } from '../keepInView';

describe('keepChipInView', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('scrolls the whole chip into view now and whenever it or the strip resizes', () => {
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
    const strip = document.createElement('div');
    const chip = strip.appendChild(document.createElement('div'));
    const tab = chip.appendChild(document.createElement('button'));
    chip.scrollIntoView = vi.fn();

    const cleanup = keepChipInView(tab);
    expect(chip.scrollIntoView).toHaveBeenCalledTimes(1);
    expect(observe.mock.calls.flat()).toEqual([chip, strip]);
    resized();
    expect(chip.scrollIntoView).toHaveBeenCalledTimes(2);
    cleanup?.();
    expect(disconnect).toHaveBeenCalledOnce();
    expect(keepChipInView(null)).toBeUndefined();
  });
});
