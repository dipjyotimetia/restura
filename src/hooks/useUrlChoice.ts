import { useCallback, useSyncExternalStore } from 'react';

/**
 * View choices (open section, tab, filter) kept in the query of the hash route,
 * `#/?settings=proxy&panel=history`, so a view survives a refresh and can be
 * shared as a link. The hash route is the same on web and desktop (ADR 0013).
 *
 * Only fixed choices go in here, never typed text: the URL ends up in browser
 * history and bug reports, and a search can hold a host name or a token.
 *
 * It writes with `replaceState`, so picking a tab adds no Back step and does not
 * re-render the router.
 */
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener('popstate', listener);
  window.addEventListener('hashchange', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('popstate', listener);
    window.removeEventListener('hashchange', listener);
  };
}

function splitHash(): { path: string; params: URLSearchParams } {
  const hash = window.location.hash.replace(/^#/, '') || '/';
  const at = hash.indexOf('?');
  return at === -1
    ? { path: hash, params: new URLSearchParams() }
    : { path: hash.slice(0, at), params: new URLSearchParams(hash.slice(at + 1)) };
}

/** The raw value of a view choice, or null. */
export function readUrlChoice(key: string): string | null {
  return splitHash().params.get(key);
}

/** Sets a view choice; null removes it. */
export function writeUrlChoice(key: string, value: string | null): void {
  const { path, params } = splitHash();
  if (params.get(key) === value) return;
  if (value === null) params.delete(key);
  else params.set(key, value);
  const query = params.toString();
  window.history.replaceState(window.history.state, '', `#${path}${query ? `?${query}` : ''}`);
  for (const listener of listeners) listener();
}

/** The raw value of a view choice, or null, kept up to date. */
export function useRawUrlChoice(key: string): string | null {
  return useSyncExternalStore(subscribe, () => readUrlChoice(key));
}

/** A tab or filter in the URL. The fallback is left out of the URL; an unknown value reads as the fallback. */
export function useUrlChoice<T extends string>(
  key: string,
  choices: readonly T[],
  fallback: T
): [T, (next: T) => void] {
  const raw = useRawUrlChoice(key);
  const value = choices.find((choice) => choice === raw) ?? fallback;
  const setValue = useCallback(
    (next: T) => writeUrlChoice(key, next === fallback ? null : next),
    [key, fallback]
  );
  return [value, setValue];
}
