import { useEffect, useState } from 'react';
import { OPEN_COOKIES_EVENT } from '@/features/http/lib/openCookieManager';
import { LazyDialogFallback, lazyComponent } from '@/lib/shared/lazyComponent';

const CookieManager = lazyComponent(
  () => import('@/features/http/components/CookieManager/CookieManager'),
  <LazyDialogFallback label="Loading cookies…" />
);

/** Mounts the Cookies dialog the first time it is asked for. */
export function CookieManagerHost() {
  const [loaded, setLoaded] = useState(false);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const show = () => {
      setLoaded(true);
      setOpen(true);
    };
    window.addEventListener(OPEN_COOKIES_EVENT, show);
    return () => window.removeEventListener(OPEN_COOKIES_EVENT, show);
  }, []);
  return loaded ? <CookieManager open={open} onOpenChange={setOpen} /> : null;
}
