import { RefreshCw } from 'lucide-react';
import { type ReactNode, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useReleaseNotes } from '@/components/shared/settings/useReleaseNotes';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import {
  parseReleaseNoteContent,
  parseReleaseNoteItems,
  RELEASES_PAGE_URL,
  type ReleaseNote,
  type ReleaseNoteItem,
  type ReleaseNotesChannel,
  stripReleaseBoilerplate,
} from '@/lib/shared/release-notes';
import { cn } from '@/lib/shared/utils';
import { GithubMark } from '../components/GithubMark';

const FOCUS_RING = 'focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent';

/** Items shown before a long section asks to be expanded. */
const COLLAPSED_ITEM_COUNT = 8;

/** Releases listed before "Show older releases". */
const FIRST_RELEASES = 5;

function formatReleaseDate(isoDate: string): string {
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(new Date(isoDate));
}

function ReleaseNoteMarkdown({ children, inline }: { children: string; inline?: boolean }) {
  const markdown = (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      components={{
        a: ({ children: linkChildren, href }) => (
          <a
            href={href}
            target="_blank"
            rel="noreferrer noopener"
            className={cn('rounded-sm text-sp-accent underline underline-offset-2', FOCUS_RING)}
          >
            {linkChildren}
          </a>
        ),
        code: ({ children: codeChildren }) => (
          <code className="rounded-sp-chip bg-sp-hover px-1 py-0.5 font-mono text-sp-11 text-sp-text">
            {codeChildren}
          </code>
        ),
        img: () => null,
        ...(inline && {
          p: ({ children: paragraphChildren }: { children?: ReactNode }) => (
            <>{paragraphChildren}</>
          ),
        }),
      }}
    >
      {children}
    </ReactMarkdown>
  );
  if (inline) return markdown;
  return (
    <div className="space-y-2 break-words [&_h1]:text-sp-14 [&_h1]:font-semibold [&_h2]:text-sp-13 [&_h2]:font-semibold [&_h3]:text-sp-12 [&_h3]:font-semibold [&_ol]:list-decimal [&_ol]:space-y-1.5 [&_ol]:pl-4 [&_pre]:overflow-x-auto [&_ul]:list-disc [&_ul]:space-y-1.5 [&_ul]:pl-4">
      {markdown}
    </div>
  );
}

function ChangeItem({ item }: { item: ReleaseNoteItem }) {
  return (
    <li className="flex items-baseline gap-3">
      <span className="min-w-0 flex-1 break-words text-sp-text">
        {item.breaking && (
          <Badge variant="warning" className="mr-1.5">
            Breaking
          </Badge>
        )}
        <ReleaseNoteMarkdown inline>{item.text}</ReleaseNoteMarkdown>
      </span>
      {item.reference && (
        <a
          href={item.reference.url}
          target="_blank"
          rel="noreferrer noopener"
          aria-label={`Open ${item.reference.label} on GitHub`}
          className={cn(
            'shrink-0 rounded-sm font-mono text-sp-11 text-sp-muted hover:text-sp-accent hover:underline',
            FOCUS_RING
          )}
        >
          {item.reference.label}
        </a>
      )}
    </li>
  );
}

function ChangeSection({ title, body }: { title: string; body: string }) {
  const [expanded, setExpanded] = useState(false);
  const items = parseReleaseNoteItems(body);
  const collapsible = items != null && items.length > COLLAPSED_ITEM_COUNT;
  const visible = collapsible && !expanded ? items.slice(0, COLLAPSED_ITEM_COUNT) : items;

  return (
    <section>
      <h4 className="text-sp-13 font-semibold text-sp-text">{title}</h4>
      <div className="mt-2">
        {visible ? (
          <ul className="space-y-2">
            {visible.map((item) => (
              <ChangeItem key={`${item.text} ${item.reference?.label}`} item={item} />
            ))}
          </ul>
        ) : (
          <ReleaseNoteMarkdown>{body}</ReleaseNoteMarkdown>
        )}
        {collapsible && (
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded((current) => !current)}
            className={cn(
              'mt-2.5 rounded-sm text-sp-12 font-medium text-sp-accent hover:underline',
              FOCUS_RING
            )}
          >
            {expanded ? 'Show fewer' : 'Show more'} <span className="sr-only">in {title}</span>
          </button>
        )}
      </div>
    </section>
  );
}

function ReleaseBody({ body }: { body: string }) {
  const content = parseReleaseNoteContent(body);
  const { footer } = content;

  return (
    <div className="mt-4 space-y-5 text-sp-12-5 leading-5 text-sp-muted">
      {content.preamble && <ReleaseNoteMarkdown>{content.preamble}</ReleaseNoteMarkdown>}
      {content.highlights && <ChangeSection title="Highlights" body={content.highlights} />}
      {content.upgradeNotes && (
        <section className="rounded-sp-btn bg-warning/8 p-3">
          <h4 className="text-sp-13 font-semibold text-sp-text">Upgrade notes</h4>
          <div className="mt-2 text-sp-text">
            <ReleaseNoteMarkdown>{content.upgradeNotes}</ReleaseNoteMarkdown>
          </div>
        </section>
      )}
      {[...content.sections, ...content.extraSections].map((section) => (
        <ChangeSection
          key={`${section.title} ${section.body}`}
          title={section.title}
          body={section.body}
        />
      ))}
      {content.fallbackBody && <ReleaseNoteMarkdown>{content.fallbackBody}</ReleaseNoteMarkdown>}
      {(content.contributors || footer) && (
        <div className="space-y-2 border-t border-sp-line pt-3 text-sp-11-5">
          {content.contributors && (
            <ReleaseNoteMarkdown>{content.contributors}</ReleaseNoteMarkdown>
          )}
          {footer && <ReleaseNoteMarkdown>{footer}</ReleaseNoteMarkdown>}
        </div>
      )}
    </div>
  );
}

const PANEL_GRID = 'mt-3 grid grid-cols-[9rem_minmax(0,1fr)] gap-6 max-sm:grid-cols-1 max-sm:gap-4';

function LoadingPlaceholder() {
  return (
    <div className={PANEL_GRID}>
      <p role="status" className="sr-only">
        Loading release notes…
      </p>
      <div className="space-y-1 max-sm:hidden" aria-hidden>
        {['a', 'b', 'c', 'd', 'e'].map((key) => (
          <Skeleton key={key} className="h-11" />
        ))}
      </div>
      <div className="min-h-60 space-y-3" aria-hidden>
        <Skeleton className="h-5 w-24" />
        <Skeleton className="h-3 w-3/4" />
        <Skeleton className="h-3 w-2/3" />
        <Skeleton className="h-3 w-1/2" />
      </div>
    </div>
  );
}

export function ReleaseNotesPanel({ channel }: { channel: ReleaseNotesChannel }) {
  const {
    releases,
    selectedId,
    setSelectedId,
    nextPage,
    loading,
    loadingMore,
    error,
    reload,
    loadMore,
  } = useReleaseNotes(channel);
  const [showOlder, setShowOlder] = useState(false);
  const articleHeaderRef = useRef<HTMLElement>(null);

  const listed = showOlder ? releases : releases.slice(0, FIRST_RELEASES);
  const selected = releases.find((release) => release.id === selectedId) ?? releases[0];
  const selectedBody = selected ? stripReleaseBoilerplate(selected.body) : '';

  const select = (release: ReleaseNote) => {
    setSelectedId(release.id);
    // The notes scroll with the page, so a long release can leave the next
    // one's title out of view.
    articleHeaderRef.current?.scrollIntoView?.({ block: 'nearest' });
  };

  return (
    <section className="mt-8" aria-labelledby="release-notes-heading">
      <div className="flex items-center gap-1">
        <h2 id="release-notes-heading" className="text-sp-13 font-semibold text-sp-text">
          Release notes
        </h2>
        <Button
          variant="ghost"
          size="icon-sm"
          className="text-sp-muted"
          onClick={() => {
            setShowOlder(false);
            void reload(true);
          }}
          disabled={loading}
          aria-label="Reload release notes"
          title="Reload release notes"
        >
          <RefreshCw aria-hidden />
        </Button>
      </div>

      {loading && <LoadingPlaceholder />}

      {!loading && error && (
        <div role="alert" className="mt-3 rounded-sp-btn bg-danger/10 p-3 text-sp-12 text-danger">
          <p>{error}</p>
          <div className="mt-2 flex items-center gap-4">
            <button
              type="button"
              onClick={() => void (releases.length > 0 ? loadMore() : reload(true))}
              className={cn('font-medium underline underline-offset-2', FOCUS_RING)}
            >
              Try again
            </button>
            <a
              href={RELEASES_PAGE_URL}
              target="_blank"
              rel="noreferrer noopener"
              className={cn('font-medium underline underline-offset-2', FOCUS_RING)}
            >
              View releases on GitHub
            </a>
          </div>
        </div>
      )}

      {!loading && !error && releases.length === 0 && (
        <p className="mt-3 text-sp-12 text-sp-muted">No release notes yet.</p>
      )}

      {!loading && selected && (
        <div className={PANEL_GRID}>
          {/* Sticky beside long notes; a sideways strip above them on phones. */}
          <div className="sticky top-0 -ml-2 flex max-h-96 flex-col gap-0.5 self-start overflow-y-auto p-0.5 max-sm:static max-sm:min-w-0 max-sm:flex-row max-sm:self-auto max-sm:overflow-x-auto">
            {listed.map((release) => {
              const active = release.id === selected.id;
              return (
                <button
                  key={release.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => select(release)}
                  className={cn(
                    'w-full shrink-0 rounded-sp-btn px-2 py-1.5 text-left transition-colors max-sm:w-auto',
                    'focus-visible:ring-inset',
                    FOCUS_RING,
                    active
                      ? 'sp-lozenge text-sp-text'
                      : 'text-sp-muted hover:bg-sp-hover hover:text-sp-text'
                  )}
                >
                  <span className="flex items-center justify-between gap-2">
                    <span className="truncate text-sp-13">{release.name}</span>
                    {release.isPrerelease && <Badge variant="secondary">Beta</Badge>}
                  </span>
                  <span className="mt-0.5 block whitespace-nowrap text-sp-11 text-sp-muted">
                    {formatReleaseDate(release.publishedAt)}
                  </span>
                </button>
              );
            })}
            {(listed.length < releases.length || nextPage != null) && (
              <button
                type="button"
                onClick={() => {
                  // The rest of the loaded page first, then the next page.
                  if (listed.length < releases.length) setShowOlder(true);
                  else void loadMore();
                }}
                disabled={loadingMore}
                className={cn(
                  'w-full shrink-0 rounded-sp-btn px-2 py-2 text-left text-sp-12 text-sp-accent hover:bg-sp-hover disabled:opacity-50 max-sm:w-auto',
                  FOCUS_RING
                )}
              >
                {loadingMore ? 'Loading…' : 'Show older releases'}
              </button>
            )}
          </div>

          <article className="min-h-60 min-w-0" aria-labelledby="release-notes-selected">
            <header
              ref={articleHeaderRef}
              className="flex scroll-mt-4 items-center justify-between gap-4"
            >
              <h3
                id="release-notes-selected"
                className="min-w-0 truncate text-sp-16 font-semibold leading-tight text-sp-text"
              >
                {selected.name}
              </h3>
              <a
                href={selected.url}
                target="_blank"
                rel="noreferrer noopener"
                aria-label={`Open ${selected.tag} on GitHub`}
                title={`Open ${selected.tag} on GitHub`}
                className={cn(
                  'inline-flex size-7 shrink-0 items-center justify-center rounded-sp-btn text-sp-muted hover:text-sp-text',
                  FOCUS_RING
                )}
              >
                <GithubMark size={16} />
              </a>
            </header>
            {selectedBody ? (
              <ReleaseBody key={selected.id} body={selectedBody} />
            ) : (
              <p className="mt-4 text-sp-13 text-sp-muted">This release has no notes.</p>
            )}
          </article>
        </div>
      )}
    </section>
  );
}
