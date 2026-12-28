/**
 * Renderer-side implementation of the `pm.cookies` host bridge —
 * wraps `useCookieStore` (Zustand) so script-side reads/writes flow
 * through the same RFC 6265 jar a top-level send uses.
 *
 * Kept out of `pmCookieAdapter.ts` so the type-only file can be
 * type-checked by the CLI workspace without dragging `useCookieStore`
 * (and its transitive `platform.ts` / `dexie-storage.ts` imports) into
 * the CLI compile graph. The CLI either omits cookies entirely or
 * supplies its own file-backed jar.
 */

import type { PmCookieAdapter } from '@shared/scripts/cookie-adapter';
import { useCookieStore } from '@/features/http/store/useCookieStore';
import { cookieAdapterFor } from './cookieJarAdapter';

export function makeCookieAdapter(currentUrl: string | undefined): PmCookieAdapter {
  return cookieAdapterFor(
    {
      getCookiesForUrl: (url) => useCookieStore.getState().getCookiesForUrl(url),
      addCookie: (cookie) => useCookieStore.getState().addCookie(cookie),
      deleteCookie: (id) => useCookieStore.getState().deleteCookie(id),
    },
    currentUrl
  );
}
