import { Check, Copy } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { openCookieManager } from '@/features/http/lib/openCookieManager';

export interface ParsedCookie {
  name: string;
  value: string;
  /** Attribute chips in header order, e.g. `Path=/`, `HttpOnly`. */
  attrs: string[];
  secure: boolean;
  httpOnly: boolean;
}

/** Parse raw `Set-Cookie` header values into name, value and attribute chips. */
export function parseSetCookies(raw: readonly string[]): ParsedCookie[] {
  return raw.map((entry) => {
    const [pair = '', ...rest] = entry.split(';');
    const eq = pair.indexOf('=');
    const attrs = rest.map((s) => s.trim()).filter(Boolean);
    const has = (flag: string) => attrs.some((a) => a.toLowerCase() === flag);
    return {
      name: eq > 0 ? pair.slice(0, eq).trim() : pair.trim(),
      value: eq > 0 ? pair.slice(eq + 1).trim() : '',
      attrs,
      secure: has('secure'),
      httpOnly: has('httponly'),
    };
  });
}

/** Response cookies: one row per Set-Cookie, attributes as chips, copy per row. */
export function ResponseCookiesPanel({ setCookies }: { setCookies: readonly string[] }) {
  const cookies = useMemo(() => parseSetCookies(setCookies), [setCookies]);
  const [copied, setCopied] = useState<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    []
  );

  const copy = async (i: number, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(i);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(null), 1500);
    } catch {
      // Clipboard denied: the icon simply doesn't flip.
    }
  };

  if (cookies.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center gap-3 h-full">
        <p className="text-sp-12 text-sp-dim font-mono">No cookies set by this response</p>
        <ManageCookiesButton />
      </div>
    );
  }

  return (
    <div className="h-full overflow-auto">
      {cookies.map((c, i) => (
        <div
          key={`${c.name}-${i}`}
          className="group grid grid-cols-[minmax(0,2fr)_minmax(0,5fr)_auto] gap-3 px-3 py-2 border-b border-sp-line hover:bg-sp-hover transition-colors"
        >
          <span className="font-mono text-sp-12 text-sp-text truncate" title={c.name}>
            {c.name}
          </span>
          <div className="space-y-1 min-w-0">
            <span className="font-mono text-sp-12 text-sp-muted break-all">{c.value}</span>
            <div className="flex flex-wrap gap-1">
              {c.attrs.map((a) => (
                <span
                  key={a}
                  className="rounded-sp-chip border border-sp-line bg-sp-surface-lo px-1.5 text-sp-11 font-mono text-sp-dim"
                >
                  {a}
                </span>
              ))}
              {!c.secure && <CookieWarning label="No Secure" hint="Sent over plain HTTP too" />}
              {!c.httpOnly && (
                <CookieWarning label="No HttpOnly" hint="Readable from page JavaScript" />
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={() => void copy(i, `${c.name}=${c.value}`)}
            aria-label={`Copy cookie ${c.name}`}
            className="self-start rounded-sp-btn p-1 text-sp-muted opacity-0 pointer-coarse:opacity-100 transition group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 hover:text-sp-text hover:bg-sp-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent"
          >
            {copied === i ? (
              <Check className="h-3 w-3 text-success" aria-hidden />
            ) : (
              <Copy className="h-3 w-3" aria-hidden />
            )}
          </button>
        </div>
      ))}
      <div className="px-3 py-2">
        <ManageCookiesButton />
      </div>
    </div>
  );
}

/** The panel lists what this response set; the jar holds what later requests send. */
function ManageCookiesButton() {
  return (
    <Button variant="outline" size="sm" onClick={openCookieManager}>
      Manage stored cookies
    </Button>
  );
}

function CookieWarning({ label, hint }: { label: string; hint: string }) {
  return (
    <span
      title={hint}
      className="rounded-sp-chip border border-warning/40 bg-warning/10 px-1.5 text-sp-11 font-mono text-warning"
    >
      {label}
    </span>
  );
}
