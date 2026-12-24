/** The add / edit cookie form's rules, without React: reading a pasted line and checking a draft. */

import { cookieHost, isIpHost, parseSetCookie } from '@shared/protocol/set-cookie';
import { type CookieItem, isPublicSuffix } from '@/features/http/lib/cookieJar';

export interface CookieDraft {
  key: string;
  value: string;
  domain: string;
  path: string;
  /** False: a session cookie, whatever `expires` holds. */
  persistent: boolean;
  /** A `datetime-local` field's text, in local time. */
  expires: string;
  secure: boolean;
  httpOnly: boolean;
  hostOnly: boolean;
}

export type CookieField = 'key' | 'value' | 'domain' | 'path' | 'expires';
export type CookieNotes = Partial<Record<CookieField, string>>;

const DAY_MS = 86_400_000;
const pad = (n: number, width = 2) => String(n).padStart(width, '0');

/** Epoch ms as a `datetime-local` field shows it: local time, to the second. */
export function toLocalInput(at: number): string {
  const d = new Date(at);
  const date = `${pad(d.getFullYear(), 4)}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  return `${date}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function blankDraft(domain: string, now: number): CookieDraft {
  return {
    key: '',
    value: '',
    domain,
    path: '/',
    persistent: false,
    expires: toLocalInput(now + 30 * DAY_MS),
    secure: false,
    httpOnly: false,
    hostOnly: true,
  };
}

export function draftOf(cookie: CookieItem, now: number): CookieDraft {
  const at = cookie.expires ? Date.parse(cookie.expires) : Number.NaN;
  const { key, value, domain, path, secure, httpOnly } = cookie;
  return {
    ...blankDraft(domain, now),
    ...{ key, value, path: path || '/', secure, httpOnly },
    hostOnly: cookie.hostOnly === true,
    ...(Number.isNaN(at) ? {} : { persistent: true, expires: toLocalInput(at) }),
  };
}

const ATTRIBUTES = new Set(['domain', 'path', 'expires', 'max-age', 'samesite', 'priority']);

/**
 * Fill a draft from a pasted `Set-Cookie: name=value; Path=/…` or `name=value` line.
 * Undefined when the text holds no pair. `ignored` names further pairs in the line
 * (a request's `Cookie: a=1; b=2`), since only the first one is read.
 */
export function draftFromLine(
  text: string,
  draft: CookieDraft,
  now: number
): { draft: CookieDraft; ignored: string[] } | undefined {
  const line = text.trim().replace(/^(?:set-)?cookie\s*:\s*/i, '');
  const parsed = parseSetCookie(line);
  if (!parsed) return undefined;
  const at =
    parsed.maxAge !== undefined ? now + parsed.maxAge * 1000 : Date.parse(parsed.expires ?? '');
  const ignored = line
    .split(';')
    .slice(1)
    .filter((part) => part.includes('='))
    .map((part) => part.split('=', 1).join('').trim())
    .filter((name) => !ATTRIBUTES.has(name.toLowerCase()));
  return {
    ignored,
    draft: {
      key: parsed.name,
      value: parsed.value,
      domain: parsed.domain || draft.domain,
      hostOnly: !parsed.domain,
      path: parsed.path?.startsWith('/') ? parsed.path : '/',
      persistent: !Number.isNaN(at),
      expires: Number.isNaN(at) ? draft.expires : toLocalInput(at),
      secure: parsed.secure === true,
      httpOnly: parsed.httpOnly === true,
    },
  };
}

// The original top-level domains. Any other single name (`api`, `db`) may be a
// machine on the user's network, so it is kept, for that exact host only.
const TOP_LEVEL = new Set(['com', 'org', 'net', 'edu', 'gov', 'mil', 'int']);

/** The host a domain field names: a pasted URL, port or leading dot is taken off. */
export function readCookieDomain(text: string): { host: string } | { error: string } {
  const typed = text.trim().replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
  if (!typed) return { error: 'Enter a domain, such as api.example.com.' };
  if (typed.includes('{{')) {
    return { error: 'Variables don’t work in stored cookies. Enter the domain itself.' };
  }
  const bareIpv6 = /^[0-9a-f:.]*:[0-9a-f.]*:[0-9a-f:.]*$/i.test(typed);
  try {
    const host = cookieHost(
      new URL(`http://${bareIpv6 ? `[${typed}]` : typed.replace(/^\./, '')}`)
    );
    if (host.includes(':') || /^[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/.test(host)) return { host };
  } catch {
    // Not a host: reported below.
  }
  return { error: `“${text.trim()}” isn’t a valid domain.` };
}

function domainError(host: string, hostOnly: boolean): string | undefined {
  if (isIpHost(host) || !isPublicSuffix(host)) return undefined;
  if (host.includes('.') || TOP_LEVEL.has(host)) {
    return `“${host}” is a public suffix that many sites share. Enter a full host, such as example.${host}.`;
  }
  return hostOnly
    ? undefined
    : `“${host}” is a single name, so it can only be sent to that host. Choose “This host only”.`;
}

const NOT_ASCII = /[^\x20-\x7e]/;

function keyError(key: string): string | undefined {
  if (!key) return 'Enter a name.';
  return NOT_ASCII.test(key) || /[\s;=]/.test(key)
    ? 'A name can’t contain spaces, “=”, “;” or characters outside ASCII.'
    : undefined;
}

function valueError(value: string): string | undefined {
  return NOT_ASCII.test(value) || value.includes(';')
    ? 'A value can’t contain “;”, line breaks or characters outside ASCII. Percent-encode them, for example “;” as %3B.'
    : undefined;
}

function pathError(path: string): string | undefined {
  return NOT_ASCII.test(path) || !/^\/[^\s;?#]*$/.test(path)
    ? 'Enter a path that starts with “/”, without spaces, “;”, “?” or “#”.'
    : undefined;
}

function expiresError(draft: CookieDraft, now: number): string | undefined {
  if (!draft.persistent) return undefined;
  const at = Date.parse(draft.expires);
  if (Number.isNaN(at)) return 'Enter a date and time, or choose Session.';
  return at <= now ? 'This time has passed, so the cookie would never be sent.' : undefined;
}

function valueHint(value: string): string | undefined {
  if (value.includes('{{')) {
    return 'Variables aren’t filled in here: the text is sent exactly as written.';
  }
  if (value.length > 4096) return 'Browsers and many servers refuse cookies over 4 KB.';
  if (/[\s",\\]/.test(value.replace(/^"(.*)"$/, '$1'))) {
    return 'RFC 6265 leaves out spaces, quotes, commas and backslashes, so some servers may misread this value.';
  }
  return undefined;
}

export interface CheckedDraft {
  /** The cookie to store; absent when there are errors. */
  cookie?: Omit<CookieItem, 'id'>;
  errors: CookieNotes;
  hints: CookieNotes;
}

/**
 * Check a draft. What breaks the Cookie header is an error; what RFC 6265 only
 * advises against is a hint, because real servers set such cookies. A name or value
 * a server set is never refused while it stays as it was.
 */
export function checkDraft(
  draft: CookieDraft,
  original: CookieItem | undefined,
  now: number
): CheckedDraft {
  const key = draft.key.trim();
  const value = draft.value.trim();
  const path = draft.path.trim() || '/';
  const read = readCookieDomain(draft.domain);
  const host = 'host' in read ? read.host : '';
  const keptExpiry =
    original?.expires !== undefined && toLocalInput(Date.parse(original.expires)) === draft.expires;

  const found: Array<[CookieField, string | undefined]> = [
    ['key', key === original?.key ? undefined : keyError(key)],
    ['value', draft.value === original?.value ? undefined : valueError(value)],
    ['domain', 'error' in read ? read.error : domainError(host, draft.hostOnly)],
    ['path', pathError(path)],
    ['expires', expiresError(draft, now)],
  ];
  const typedHost = draft.domain
    .trim()
    .toLowerCase()
    .replace(/^\./, '')
    .replace(/^\[|\]$/g, '');
  const advice: Array<[CookieField, string | undefined]> = [
    [
      'key',
      /[()<>@,:\\"/[\]?{}]/.test(key)
        ? 'RFC 6265 leaves out this kind of character in names, so some servers may ignore the cookie.'
        : undefined,
    ],
    ['value', valueHint(value)],
    [
      'domain',
      host && host !== typedHost
        ? `Saved as ${host}: a cookie’s domain has no scheme, port or path.`
        : undefined,
    ],
  ];
  const notes = (list: typeof found): CookieNotes =>
    Object.fromEntries(list.filter(([, text]) => text !== undefined));
  const errors = notes(found);
  const result: CheckedDraft = { errors, hints: notes(advice) };
  if (Object.keys(errors).length > 0) return result;

  return {
    ...result,
    cookie: {
      key,
      value: draft.value === original?.value ? original.value : value,
      domain: host,
      path,
      ...(draft.persistent
        ? {
            expires:
              keptExpiry && original?.expires
                ? original.expires
                : new Date(draft.expires).toISOString(),
          }
        : {}),
      secure: draft.secure,
      httpOnly: draft.httpOnly,
      hostOnly: draft.hostOnly || isIpHost(host),
    },
  };
}
