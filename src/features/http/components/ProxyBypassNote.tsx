import { Button } from '@/components/ui/button';

/**
 * Says which hosts a per-request proxy skips. The override starts as a copy of
 * the proxy in Settings, bypass list included, and that list holds localhost by
 * default: without this line a request to localhost silently goes direct.
 */
export function ProxyBypassNote({
  hosts,
  onUseProxy,
}: {
  hosts: string[] | undefined;
  onUseProxy: () => void;
}) {
  if (!hosts?.length) return null;
  return (
    <div className="flex items-start justify-between gap-3">
      <p className="text-xs text-muted-foreground" data-testid="proxy-bypass-note">
        Not used for <span className="font-mono text-sp-text">{hosts.join(', ')}</span>. This is the
        bypass list from Settings → Proxy, copied when you turned the custom proxy on.
      </p>
      <Button type="button" variant="outline" size="sm" className="shrink-0" onClick={onUseProxy}>
        Use it for every host
      </Button>
    </div>
  );
}
