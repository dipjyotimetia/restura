import { beforeEach, describe, expect, it, vi } from 'vitest';

const toastError = vi.hoisted(() => vi.fn());
vi.mock('sonner', () => ({ toast: { error: toastError } }));

import {
  installStaleChunkReloadPrompt,
  isChunkLoadError,
  offerReloadForStaleChunk,
  resetStaleChunkPromptForTests,
} from '../staleChunk';

beforeEach(() => {
  toastError.mockClear();
  resetStaleChunkPromptForTests();
});

describe('isChunkLoadError', () => {
  it('recognises failed dynamic import messages from each browser', () => {
    expect(
      isChunkLoadError(new TypeError('Failed to fetch dynamically imported module: /a.js'))
    ).toBe(true);
    expect(isChunkLoadError(new TypeError('Importing a module script failed.'))).toBe(true);
    expect(isChunkLoadError(new Error('error loading dynamically imported module'))).toBe(true);
    expect(isChunkLoadError(new Error('invalid_client'))).toBe(false);
  });
});

describe('offerReloadForStaleChunk', () => {
  it('offers the reload once per page load', () => {
    offerReloadForStaleChunk();
    offerReloadForStaleChunk();
    expect(toastError).toHaveBeenCalledOnce();
    expect(toastError.mock.calls[0]?.[1]).toMatchObject({ action: { label: 'Reload' } });
  });

  it('is offered when Vite reports a preload error', () => {
    installStaleChunkReloadPrompt();
    window.dispatchEvent(new Event('vite:preloadError'));
    expect(toastError).toHaveBeenCalledOnce();
  });
});
