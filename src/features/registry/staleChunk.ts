import { toast } from 'sonner';

const CHUNK_LOAD_ERROR =
  /dynamically imported module|Importing a module script failed|Unable to preload CSS/i;

/**
 * True for the error a browser raises when a lazily imported chunk can't be
 * fetched. After a web deploy, a tab opened before it asks for the old chunk
 * names, which no longer exist, so every retry fails the same way.
 */
export function isChunkLoadError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return CHUNK_LOAD_ERROR.test(message);
}

let offered = false;

/**
 * Tells the user once per page load that the app was updated and offers a
 * reload. A reload is never forced: unsaved edits may still be pending a
 * debounced write.
 */
export function offerReloadForStaleChunk(): void {
  if (offered) return;
  offered = true;
  toast.error('Restura was updated', {
    description: 'Part of the app could not be loaded. Reload to use the new version.',
    duration: Number.POSITIVE_INFINITY,
    action: { label: 'Reload', onClick: () => window.location.reload() },
  });
}

/**
 * Vite dispatches `vite:preloadError` on window when a dynamic import or its
 * preloaded dependencies fail to load. Offer the reload there too, for chunks
 * loaded outside the protocol registry.
 */
export function installStaleChunkReloadPrompt(): void {
  window.addEventListener('vite:preloadError', () => offerReloadForStaleChunk());
}

/** Test hook: lets the prompt be offered again. */
export function resetStaleChunkPromptForTests(): void {
  offered = false;
}
