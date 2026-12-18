import { toast } from 'sonner';

/** How long a send runs before its "Sending request..." toast appears. */
const LOADING_TOAST_DELAY_MS = 400;

/**
 * Show "Sending request..." only for a send still running after a short
 * delay, so a fast send (or one that fails before going out) never flashes a
 * toast and can't leave one stuck: a dismiss issued before Sonner has mounted
 * the toast it targets is lost. Returns the cancel, safe to call twice.
 */
export function delayedLoadingToast(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined = setTimeout(() => {
    timer = undefined;
    toast.loading('Sending request...', { id: 'request' });
  }, LOADING_TOAST_DELAY_MS);
  return () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
}
