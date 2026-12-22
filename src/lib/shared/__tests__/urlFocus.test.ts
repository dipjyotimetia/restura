import { afterEach, describe, expect, it, vi } from 'vitest';
import { focusUrlIfRequested, requestUrlFocus } from '../urlFocus';

describe('urlFocus', () => {
  afterEach(() => vi.useRealTimers());

  it('drops a request the URL field was too slow to meet', () => {
    vi.useFakeTimers();
    const input = document.body.appendChild(document.createElement('input'));
    requestUrlFocus();
    vi.advanceTimersByTime(3000);
    focusUrlIfRequested(input);
    expect(input).not.toHaveFocus();
    input.remove();
  });
});
