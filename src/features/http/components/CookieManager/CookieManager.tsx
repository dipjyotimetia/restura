import * as DialogPrimitive from '@radix-ui/react-dialog';
import { Cookie, Layers, Plus, Search, Send, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { withErrorBoundary } from '@/components/shared/ErrorBoundary';
import { Button } from '@/components/ui/button';
import { RailPin } from '@/features/environments/components/RailPin';
import { CookieForm } from '@/features/http/components/CookieManager/CookieForm';
import {
  CookieRow,
  deleteButtonId,
  editButtonId,
} from '@/features/http/components/CookieManager/CookieRow';
import { RequestCookiesView } from '@/features/http/components/CookieManager/RequestCookiesView';
import { useRequestCookies } from '@/features/http/hooks/useRequestCookies';
import { type CookieItem, cookieSite, normalizeCookieDomain } from '@/features/http/lib/cookieJar';
import { isExpired, useCookieStore } from '@/features/http/store/useCookieStore';
import { hasCapability } from '@/lib/shared/capabilityHere';
import { cn } from '@/lib/shared/utils';

interface CookieManagerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** What had the focus when the dialog was asked for; it gets it back on close. */
  opener: Element | null;
}

/** The detail pane: the open request, every cookie, or one domain. */
type View = { kind: 'request' } | { kind: 'all' } | { kind: 'domain'; domain: string };

interface Notice {
  text: string;
  /** Deleted cookies the Undo button puts back. */
  deleted?: readonly CookieItem[];
}

const byName = new Intl.Collator(undefined, { numeric: true }).compare;
const count = (n: number) => `${n} ${n === 1 ? 'cookie' : 'cookies'}`;

/** Cookies by domain, domains and names in order. */
function groupByDomain(cookies: readonly CookieItem[]): Array<[string, CookieItem[]]> {
  const groups = new Map<string, CookieItem[]>();
  for (const cookie of cookies) {
    const domain = normalizeCookieDomain(cookie.domain);
    groups.set(domain, [...(groups.get(domain) ?? []), cookie]);
  }
  for (const group of groups.values()) group.sort((a, b) => byName(a.key, b.key));
  return [...groups].sort(([a], [b]) => byName(a, b));
}

function matchesSearch(cookie: CookieItem, query: string): boolean {
  return [cookie.key, cookie.domain, cookie.path].some((text) =>
    text.toLowerCase().includes(query)
  );
}

function CookieManagerBody({ opener }: Pick<CookieManagerProps, 'opener'>) {
  const cookies = useCookieStore((s) => s.cookies);
  const { addCookie, deleteCookies, restoreCookies } = useCookieStore.getState();
  const plan = useRequestCookies();
  const persists = hasCapability('http.cookieJar.persist');

  const [view, setView] = useState<View>(plan ? { kind: 'request' } : { kind: 'all' });
  // The form replaces the detail pane: `{}` adds a cookie, `{ cookie }` edits one.
  const [form, setForm] = useState<{ cookie?: CookieItem } | null>(null);
  const [query, setQuery] = useState('');
  const [notice, setNotice] = useState<Notice | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(timer);
  }, []);

  // Where the keyboard goes once the control it was on is gone.
  const bodyRef = useRef<HTMLDivElement>(null);
  const focusNext = useRef<string | null>(null);
  useEffect(() => {
    const id = focusNext.current;
    if (!id) return;
    focusNext.current = null;
    const target = document.getElementById(id) ?? bodyRef.current;
    target?.focus();
  });

  const search = query.trim().toLowerCase();
  const found = useMemo(
    () => (search ? cookies.filter((c) => matchesSearch(c, search)) : cookies),
    [cookies, search]
  );
  const groups = useMemo(() => groupByDomain(found), [found]);
  // A domain whose last cookie went away falls back to the whole list.
  const listed = groups.filter(([domain]) => view.kind !== 'domain' || domain === view.domain);
  const shown = listed.length > 0 ? listed : groups;
  const inDomain = view.kind === 'domain' && listed.length > 0 ? view.domain : undefined;
  const expired = cookies.filter((c) => isExpired(c, now));

  const show = (next: View) => {
    setForm(null);
    setView(next);
  };
  const remove = (gone: readonly CookieItem[], text: string) => {
    deleteCookies(gone.map((c) => c.id));
    setNotice({ text, deleted: gone });
  };
  const removeOne = (cookie: CookieItem) => {
    // Keep the keyboard on the list: the next row's Delete, else the previous one's.
    const buttons = [...(bodyRef.current?.querySelectorAll('[id^="delete-cookie-"]') ?? [])];
    const at = buttons.findIndex((b) => b.id === deleteButtonId(cookie.id));
    focusNext.current = (buttons[at + 1] ?? buttons[at - 1])?.id ?? 'cookies-undo';
    remove([cookie], `Deleted ${cookie.key}.`);
  };
  const undo = () => {
    restoreCookies(notice?.deleted ?? []);
    setNotice({ text: 'Put back.' });
    focusNext.current = 'cookies-body';
  };
  const save = (cookie: CookieItem, replaced: CookieItem | undefined) => {
    addCookie(cookie);
    setNotice({
      text: replaced
        ? `Saved ${cookie.key}. It replaced the earlier cookie with the same name, domain and path.`
        : `Saved ${cookie.key}.`,
    });
    // Stay where the saved cookie can be seen.
    const elsewhere = plan?.ok && cookieSite(cookie.domain) !== cookieSite(plan.host);
    if (view.kind === 'domain' || (view.kind === 'request' && elsewhere)) {
      setView({ kind: 'domain', domain: cookie.domain });
    }
    if (!matchesSearch(cookie, search)) setQuery('');
    setForm(null);
    focusNext.current = editButtonId(cookie.id);
  };
  const openForm = (cookie?: CookieItem) => {
    setNotice(null);
    setForm(cookie ? { cookie } : {});
  };
  const cancelForm = () => {
    focusNext.current = form?.cookie ? editButtonId(form.cookie.id) : 'cookies-add';
    setForm(null);
  };

  const row = (cookie: CookieItem, reason?: string, showDomain = false) => (
    <CookieRow
      key={cookie.id}
      cookie={cookie}
      now={now}
      showDomain={showDomain}
      {...(reason !== undefined && { reason })}
      onEdit={() => openForm(cookie)}
      onDelete={() => removeOne(cookie)}
    />
  );
  const addButton = (
    <Button id="cookies-add" variant="outline" size="sm" onClick={() => openForm()}>
      <Plus aria-hidden /> Add cookie
    </Button>
  );

  return (
    // Escape leaves the form first, so a half-typed cookie does not close the dialog.
    <DialogPrimitive.Content
      aria-label="Cookies"
      onCloseAutoFocus={(event) => {
        event.preventDefault();
        if (opener instanceof HTMLElement) opener.focus();
      }}
      onEscapeKeyDown={(event) => {
        if (!form) return;
        event.preventDefault();
        cancelForm();
      }}
      className={cn(
        'fixed left-1/2 top-1/2 z-50 -translate-x-1/2 -translate-y-1/2',
        'w-[920px] max-w-[calc(100vw-32px)] h-[640px] max-h-[calc(100dvh-32px)]',
        'flex flex-col rounded-sp-window sp-overlay overflow-hidden outline-none',
        'data-[state=open]:animate-in data-[state=closed]:animate-out',
        'data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0'
      )}
    >
      <DialogPrimitive.Title className="sr-only">Cookies</DialogPrimitive.Title>
      <div className="flex shrink-0 items-start justify-between gap-4 border-b border-sp-line px-6 pt-5 pb-4">
        <div className="flex items-start gap-3">
          <div
            aria-hidden="true"
            className="flex size-8 shrink-0 items-center justify-center rounded-sp-btn border border-sp-line bg-sp-surface-lo"
          >
            <Cookie size={16} className="text-sp-accent" />
          </div>
          <div className="flex flex-col leading-tight">
            <h1 className="text-sp-16 font-semibold text-sp-text">Cookies</h1>
            <DialogPrimitive.Description className="mt-0.5 text-sp-12-5 text-sp-muted">
              {persists
                ? 'Kept from responses and sent back with HTTP and GraphQL requests.'
                : 'Kept in memory only: all of them are gone when you reload or close this page.'}
            </DialogPrimitive.Description>
          </div>
        </div>
        <DialogPrimitive.Close asChild>
          <Button variant="ghost" size="icon-sm" aria-label="Close cookies">
            <X aria-hidden />
          </Button>
        </DialogPrimitive.Close>
      </div>

      <div role="status" className="shrink-0">
        {notice && (
          <div className="flex min-h-9 items-center justify-between gap-3 border-b border-sp-line bg-sp-surface-lo px-6 py-1 text-sp-12 text-sp-text">
            <span className="min-w-0 break-words">{notice.text}</span>
            {notice.deleted && (
              <Button id="cookies-undo" variant="outline" size="sm" onClick={undo}>
                Undo
              </Button>
            )}
          </div>
        )}
      </div>

      <div
        ref={bodyRef}
        id="cookies-body"
        tabIndex={-1}
        className="flex min-h-0 flex-1 outline-none max-sm:flex-col"
      >
        {cookies.length === 0 && !form ? (
          <div className="flex flex-1 flex-col items-center justify-center px-8 py-10 text-center">
            <h2 className="text-sp-16 font-semibold text-sp-text">No cookies stored</h2>
            <p className="mt-1 mb-5 max-w-sm text-sp-12-5 text-sp-muted">
              {plan?.ok && plan.jarOff
                ? 'The cookie jar is off for the open request, so cookies its responses set are not kept.'
                : 'Cookies a response sets show up here and go out with later requests to the same site. You can also add one yourself.'}
            </p>
            {addButton}
          </div>
        ) : (
          <>
            <nav
              aria-label="Cookie domains"
              className={cn(
                'flex w-[244px] shrink-0 flex-col border-r border-sp-line max-sm:max-h-[40%] max-sm:w-full max-sm:border-r-0 max-sm:border-b',
                form && 'max-sm:hidden'
              )}
            >
              <div className="relative px-3 pt-3 pb-2">
                <Search
                  size={12}
                  aria-hidden="true"
                  className="pointer-events-none absolute left-5 top-1/2 -translate-y-1/2 text-sp-muted"
                />
                <input
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    if (e.target.value.trim()) show({ kind: 'all' });
                  }}
                  placeholder="Search names, domains, paths"
                  aria-label="Search cookies"
                  className={cn(
                    'h-7 w-full rounded-sp-btn border border-sp-line bg-sp-field pr-2 pl-7 text-sp-12 text-sp-text',
                    'placeholder:text-sp-dim focus:outline-none focus:ring-2 focus:ring-sp-accent'
                  )}
                />
              </div>
              <div className="flex-1 space-y-0.5 overflow-y-auto p-1.5 pt-0">
                {plan && (
                  <RailPin
                    icon={Send}
                    label="This request"
                    hint={plan.ok ? `${plan.sent.length} sent to ${plan.host}` : 'No valid URL yet'}
                    selected={view.kind === 'request'}
                    onSelect={() => show({ kind: 'request' })}
                  />
                )}
                <RailPin
                  icon={Layers}
                  label="All cookies"
                  hint={
                    search ? `${found.length} of ${count(cookies.length)}` : count(cookies.length)
                  }
                  selected={view.kind !== 'request' && !inDomain}
                  onSelect={() => show({ kind: 'all' })}
                />
                <div aria-hidden="true" className="mx-2 my-1 border-t border-sp-line" />
                {groups.map(([domain, group]) => (
                  <button
                    key={domain}
                    type="button"
                    aria-current={inDomain === domain ? 'true' : undefined}
                    onClick={() => show({ kind: 'domain', domain })}
                    className={cn(
                      'flex w-full items-center gap-2 rounded-sp-btn px-2.5 py-1.5 text-left text-sp-12 text-sp-text',
                      'focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent',
                      inDomain === domain ? 'bg-sp-active font-semibold' : 'hover:bg-sp-hover'
                    )}
                  >
                    <span className="min-w-0 flex-1 truncate font-mono" title={domain}>
                      {domain}
                    </span>
                    <span className="font-mono text-sp-11 text-sp-muted tabular-nums">
                      {group.length}
                    </span>
                  </button>
                ))}
              </div>
            </nav>

            <div className="flex min-h-0 min-w-0 flex-1 flex-col">
              {form ? (
                <CookieForm
                  key={form.cookie?.id ?? 'new'}
                  {...(form.cookie && { original: form.cookie })}
                  domain={inDomain ?? (plan?.ok ? plan.host : '')}
                  onSave={save}
                  onCancel={cancelForm}
                />
              ) : (
                <>
                  <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-sp-line px-5 py-2.5">
                    <h2 className="min-w-0 flex-1 truncate text-sp-14 font-semibold text-sp-text">
                      {view.kind === 'request' ? 'This request' : (inDomain ?? 'All cookies')}
                    </h2>
                    {inDomain && (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          const gone = cookies.filter(
                            (c) => normalizeCookieDomain(c.domain) === inDomain
                          );
                          focusNext.current = 'cookies-undo';
                          remove(gone, `Deleted ${count(gone.length)} of ${inDomain}.`);
                        }}
                      >
                        Clear domain
                      </Button>
                    )}
                    {addButton}
                  </div>
                  {/* Keyed: another list starts at its top. */}
                  <div
                    key={`${view.kind} ${inDomain ?? ''} ${search}`}
                    className="min-h-0 flex-1 overflow-y-auto"
                  >
                    {view.kind === 'request' && plan ? (
                      <RequestCookiesView
                        plan={plan}
                        renderRow={(cookie, reason) => row(cookie, reason, true)}
                      />
                    ) : shown.length === 0 ? (
                      <p className="px-5 py-8 text-center text-sp-12 text-sp-muted">
                        No cookie name, domain or path matches “{query.trim()}”.
                      </p>
                    ) : (
                      shown.map(([domain, group]) => (
                        <section key={domain} aria-label={domain}>
                          {!inDomain && (
                            <h3 className="break-all px-5 pt-4 pb-1 font-mono text-sp-12 font-semibold text-sp-text">
                              {domain}
                            </h3>
                          )}
                          <ul>{group.map((cookie) => row(cookie))}</ul>
                        </section>
                      ))
                    )}
                  </div>
                </>
              )}
            </div>
          </>
        )}
      </div>

      {cookies.length > 0 && !form && (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-sp-line px-6 py-3">
          <Button id="cookies-clear" variant="outline" onClick={() => setConfirmClear(true)}>
            Clear all…
          </Button>
          {expired.length > 0 && (
            <Button
              variant="outline"
              onClick={() => {
                focusNext.current = 'cookies-undo';
                remove(
                  expired,
                  `Deleted ${expired.length} expired ${expired.length === 1 ? 'cookie' : 'cookies'}.`
                );
              }}
            >
              Clear expired ({expired.length})
            </Button>
          )}
          <DialogPrimitive.Close asChild>
            <Button variant="outline" className="ml-auto">
              Close
            </Button>
          </DialogPrimitive.Close>
        </div>
      )}

      <ConfirmDialog
        open={confirmClear}
        onOpenChange={(next) => {
          setConfirmClear(next);
          if (!next) focusNext.current ??= 'cookies-clear';
        }}
        title="Clear all cookies?"
        description={`This deletes ${count(cookies.length)} from every domain. You will be signed out wherever a request relies on one.`}
        confirmText="Clear all"
        variant="destructive"
        onConfirm={() => {
          focusNext.current = 'cookies-undo';
          remove(cookies, `Deleted ${count(cookies.length)}.`);
        }}
      />
    </DialogPrimitive.Content>
  );
}

/** The stored cookies: what the jar holds, what the open request sends, and editing them. */
function CookieManager({ open, onOpenChange, opener }: CookieManagerProps) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay
          className={cn(
            'fixed inset-0 z-50 bg-scrim',
            'data-[state=open]:animate-in data-[state=closed]:animate-out',
            'data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0'
          )}
        />
        <CookieManagerBody opener={opener} />
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

export default withErrorBoundary(CookieManager);
