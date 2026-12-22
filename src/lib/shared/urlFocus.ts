/**
 * "Put the cursor in the new tab's URL field." The tab strip, shortcuts and the
 * empty workspace open tabs, but the URL field belongs to a protocol builder
 * that may still be loading, so the request waits here until the field shows.
 */
const EXPIRES_MS = 3000;

let requestedAt: number | null = null;
let focused: HTMLInputElement | null = null;

function focusAll(input: HTMLInputElement): void {
  input.focus();
  // Selected, so typing or pasting replaces the example URL.
  input.select();
}

export function requestUrlFocus(): void {
  requestedAt = Date.now();
  focused = null;
}

/** Focus `input` if a new tab asked for it; a stale request (slow load) is dropped. */
export function focusUrlIfRequested(input: HTMLInputElement | null): void {
  const fresh = requestedAt !== null && Date.now() - requestedAt < EXPIRES_MS;
  requestedAt = null;
  if (!fresh || !input) return;
  focused = input;
  focusAll(input);
}

/** A closing menu traps focus until it unmounts: hand it to the new URL field. */
export function restoreUrlFocus(): void {
  if (focused?.isConnected) focusAll(focused);
  focused = null;
}
