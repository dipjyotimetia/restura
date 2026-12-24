import { Cookie } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useRequestCookies } from '@/features/http/hooks/useRequestCookies';
import { openCookieManager } from '@/features/http/lib/openCookieManager';

/** Opens the Cookies dialog and says how many stored cookies the open request sends. */
export function CookiesButton() {
  const plan = useRequestCookies();
  const count = plan?.ok ? plan.sent.length : 0;
  const title =
    plan?.ok && plan.jarOff
      ? 'The cookie jar is off for this request'
      : `${count} stored ${count === 1 ? 'cookie' : 'cookies'} sent with this request`;
  return (
    <Button
      variant="ghost"
      size="sm"
      className="gap-1.5 text-sp-muted"
      aria-label={count > 0 ? `Cookies, ${count} sent with this request` : 'Cookies'}
      title={title}
      onClick={openCookieManager}
    >
      <Cookie aria-hidden />
      <span className="@max-[620px]:hidden">Cookies</span>
      {count > 0 && <span className="font-mono text-sp-11 tabular-nums">{count}</span>}
    </Button>
  );
}
