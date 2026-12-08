import type { CookieHop } from '@shared/protocol/set-cookie';
import { v4 as uuidv4 } from 'uuid';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { applySetCookies, type CookieItem, cookiesForUrl } from '@/features/http/lib/cookieJar';
import { isCapableHere } from '@/lib/shared/capabilities';
import { createPersistedStore } from '@/lib/shared/persistence/createPersistedStore';
import { isElectron } from '@/lib/shared/platform';

export type { CookieItem };

interface CookieStore {
  cookies: CookieItem[];
  addCookie: (cookie: CookieItem) => void;
  /** Store a response's Set-Cookie fields, each hop against its own URL (RFC 6265 §5.3). */
  storeResponseCookies: (hops: readonly CookieHop[]) => void;
  updateCookie: (id: string, updates: Partial<CookieItem>) => void;
  deleteCookie: (id: string) => void;
  getCookiesForUrl: (url: string) => CookieItem[];
  clearCookies: () => void;
  purgeExpired: () => void;
}

// Purge expired cookies once per hour during long sessions
const PURGE_INTERVAL_MS = 60 * 60 * 1000;

let purgeTimer: ReturnType<typeof setInterval> | undefined;

function isExpired(cookie: CookieItem, now: number): boolean {
  if (!cookie.expires) return false;
  const expiry = new Date(cookie.expires).getTime();
  return !Number.isNaN(expiry) && expiry <= now;
}

/**
 * The cookies written to storage (`http.cookieJar.persist`). Like a browser, a
 * session cookie (no `expires`) lives only until the app closes, on every
 * platform. On web and self-host nothing is written: IndexedDB there is not
 * encrypted at rest and a cookie value is a session credential. The #928
 * stores blank a credential and keep the row, but a cookie with a blank value
 * would still be sent (`sid=`) and clobber the server session, so the web jar
 * is session-only instead. Desktop storage is encrypted at rest
 * (safeStorage-wrapped key), so its persistent cookies survive a restart.
 */
export function persistableCookies(cookies: readonly CookieItem[]): CookieItem[] {
  if (!isCapableHere('http.cookieJar.persist', isElectron())) return [];
  const now = Date.now();
  return cookies.filter(
    (c) => c && typeof c === 'object' && Boolean(c.expires) && !isExpired(c, now)
  );
}

/** Migration step: apply {@link persistableCookies} to a persisted `{ cookies }` blob. */
function scrubPersistedCookies(state: unknown): unknown {
  if (!state || typeof state !== 'object') return state;
  const cookies = (state as { cookies?: unknown }).cookies;
  if (!Array.isArray(cookies)) return state;
  return { ...state, cookies: persistableCookies(cookies as CookieItem[]) };
}

export const useCookieStore = create<CookieStore>()(
  persist(
    (set, get) => ({
      cookies: [],
      addCookie: (cookie) =>
        set((state) => {
          // Check if cookie already exists (by domain, path, key)
          const existsIndex = state.cookies.findIndex(
            (c) => c.domain === cookie.domain && c.path === cookie.path && c.key === cookie.key
          );

          if (existsIndex >= 0) {
            // Update existing
            const newCookies = [...state.cookies];
            const existingCookie = state.cookies[existsIndex];
            if (existingCookie) {
              newCookies[existsIndex] = { ...cookie, id: existingCookie.id };
            }
            return { cookies: newCookies };
          }

          return { cookies: [...state.cookies, cookie] };
        }),
      storeResponseCookies: (hops) => {
        if (hops.length === 0) return;
        set((state) => ({ cookies: applySetCookies(state.cookies, hops, Date.now(), uuidv4) }));
      },
      updateCookie: (id, updates) =>
        set((state) => ({
          cookies: state.cookies.map((c) => (c.id === id ? { ...c, ...updates } : c)),
        })),
      deleteCookie: (id) =>
        set((state) => ({
          cookies: state.cookies.filter((c) => c.id !== id),
        })),
      getCookiesForUrl: (url) => cookiesForUrl(get().cookies, url, Date.now()),
      clearCookies: () => set({ cookies: [] }),
      purgeExpired: () =>
        set((state) => {
          const now = Date.now();
          const cookies = state.cookies.filter((c) => !isExpired(c, now));
          // Same state when nothing expired, so subscribers don't re-render every tick.
          return cookies.length === state.cookies.length ? state : { cookies };
        }),
    }),
    createPersistedStore<CookieStore>({
      store: 'cookies',
      persistName: 'restura-cookies',
      version: 3,
      steps: [
        // v1 → v2 had no data change; this keeps a v1 blob migrating instead of
        // quarantining on the graph gap.
        {
          name: 'passthrough',
          fromVersion: 1,
          apply: (state) => ({ state: state as CookieStore }),
        },
        {
          // Session cookies, and (web) every cookie, were persisted before.
          name: 'drop-session-and-web-cookies',
          fromVersion: 2,
          apply: (state) => ({ state: scrubPersistedCookies(state) as CookieStore }),
        },
      ],
      partialize: (state) => ({ cookies: persistableCookies(state.cookies) }),
      onRehydrate: (state) => {
        if (state) {
          state.purgeExpired();
          // Schedule periodic purge for long-running sessions — once: this
          // callback runs on every `rehydrate()`, and stacking intervals would
          // leak a timer (and a purge pass) per rehydration.
          if (purgeTimer === undefined) {
            purgeTimer = setInterval(
              () => useCookieStore.getState().purgeExpired(),
              PURGE_INTERVAL_MS
            );
          }
        }
      },
    })
  )
);
