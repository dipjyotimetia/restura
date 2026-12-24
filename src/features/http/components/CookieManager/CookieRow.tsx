import { Check, Copy, Eye, EyeOff, PencilLine, Trash2 } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Button } from '@/components/ui/button';
import { type CookieItem, expiryMs, normalizeCookieDomain } from '@/features/http/lib/cookieJar';
import { isExpired } from '@/features/http/store/useCookieStore';
import { hasCapability } from '@/lib/shared/capabilityHere';

const EXPIRY_FORMAT = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium',
  timeStyle: 'short',
});

export function expiryText(cookie: CookieItem, now: number): string {
  const at = expiryMs(cookie);
  if (at === undefined) {
    return hasCapability('http.cookieJar.persist') ? 'Session (gone after a restart)' : 'Session';
  }
  return `${isExpired(cookie, now) ? 'Expired' : 'Expires'} ${EXPIRY_FORMAT.format(at)}`;
}

/** Ids of a row's buttons, for moving focus along the list. */
export const deleteButtonId = (id: string) => `delete-cookie-${id}`;
export const editButtonId = (id: string) => `edit-cookie-${id}`;

function Chip({ children, title }: { children: ReactNode; title: string }) {
  return (
    <span
      title={title}
      className="rounded-sp-chip border border-sp-line bg-sp-surface-lo px-1.5 text-sp-11 text-sp-muted"
    >
      {children}
    </span>
  );
}

interface CookieRowProps {
  cookie: CookieItem;
  now: number;
  /** Name the cookie's domain too: the list it is in mixes several. */
  showDomain?: boolean;
  /** Why the open request leaves this cookie out. */
  reason?: string;
  onEdit: () => void;
  onDelete: () => void;
}

/** One stored cookie. Its value stays masked until asked for, and is never a tooltip or label. */
export function CookieRow({ cookie, now, showDomain, reason, onEdit, onDelete }: CookieRowProps) {
  const [shown, setShown] = useState(false);
  const [copied, setCopied] = useState(false);
  const { key, value } = cookie;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(`${key}=${value}`);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard denied: the icon simply doesn't flip.
    }
  };

  return (
    <li className="flex items-start gap-2 border-b border-sp-line px-5 py-2.5 [contain-intrinsic-size:auto_72px] [content-visibility:auto] last:border-b-0 hover:bg-sp-hover">
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="min-w-0 break-all font-mono text-sp-12 font-semibold text-sp-text">
            {key}
          </span>
          {cookie.secure && <Chip title="Only sent over https">Secure</Chip>}
          {cookie.httpOnly && (
            <Chip title="Hidden from page JavaScript in a browser">HttpOnly</Chip>
          )}
          {cookie.hostOnly ? (
            <Chip title={`Not sent to subdomains of ${cookie.domain}`}>This host only</Chip>
          ) : (
            <Chip title={`Also sent to subdomains of ${cookie.domain}`}>And subdomains</Chip>
          )}
        </div>
        <div className="max-h-32 overflow-y-auto break-all font-mono text-sp-12 text-sp-muted">
          {value === '' ? (
            <em className="text-sp-dim">empty</em>
          ) : shown ? (
            value
          ) : (
            <span role="img" aria-label="Value hidden">
              ••••••••
            </span>
          )}
        </div>
        <div className="flex flex-wrap gap-x-3 text-sp-11 text-sp-muted">
          {showDomain && (
            <span className="break-all font-mono">{normalizeCookieDomain(cookie.domain)}</span>
          )}
          <span className="break-all">
            Path <span className="font-mono">{cookie.path || '/'}</span>
          </span>
          <span>{expiryText(cookie, now)}</span>
        </div>
        {reason && <div className="break-words text-sp-11 text-warning">Not sent: {reason}</div>}
      </div>
      <div className="flex shrink-0 text-sp-muted">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={shown ? `Hide value of ${key}` : `Show value of ${key}`}
          onClick={() => setShown(!shown)}
        >
          {shown ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={copied ? `Copied ${key}` : `Copy cookie ${key}`}
          onClick={() => void copy()}
        >
          {copied ? <Check className="text-success" aria-hidden /> : <Copy aria-hidden />}
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          id={editButtonId(cookie.id)}
          aria-label={`Edit cookie ${key}`}
          onClick={onEdit}
        >
          <PencilLine aria-hidden />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          id={deleteButtonId(cookie.id)}
          aria-label={`Delete cookie ${key}`}
          className="hover:text-danger"
          onClick={onDelete}
        >
          <Trash2 aria-hidden />
        </Button>
      </div>
    </li>
  );
}
