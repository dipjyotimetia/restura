import { Button } from '@/components/ui/button';
import { useRequestCookies } from '@/features/http/hooks/useRequestCookies';
import { openCookieManager } from '@/features/http/lib/openCookieManager';

/** Opens the Cookies dialog and says how many stored cookies the open request sends. */
export function CookiesButton() {
  const plan = useRequestCookies();
  const count = plan?.ok ? plan.sent.length : 0;
  const off = plan?.ok && plan.jarOff;
  return (
    <Button
      variant="ghost"
      size="sm"
      className="h-7 text-sp-muted"
      aria-label={count > 0 ? `Manage cookies, ${count} sent with this request` : undefined}
      title={off ? 'Cookies are off for this request' : undefined}
      onClick={openCookieManager}
    >
      Manage cookies
      {count > 0 && <span className="text-sp-dim">{count} sent</span>}
    </Button>
  );
}
