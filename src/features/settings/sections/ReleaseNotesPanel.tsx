import {
  ArrowUpCircle,
  ExternalLink,
  type LucideIcon,
  MinusCircle,
  PlusCircle,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  TriangleAlert,
  Wrench,
} from 'lucide-react';
import { type ReactNode, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useReleaseNotes } from '@/components/shared/settings/useReleaseNotes';
import { Badge } from '@/components/ui/badge';
import { Floater } from '@/components/ui/spatial';
import {
  type ChangelogSectionTitle,
  parseReleaseNoteContent,
  parseReleaseNoteItems,
  RELEASES_PAGE_URL,
  type ReleaseNote,
  type ReleaseNoteItem,
  type ReleaseNotesChannel,
  stripReleaseBoilerplate,
} from '@/lib/shared/release-notes';
import { cn } from '@/lib/shared/utils';

const FOCUS_RING = 'focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent';

/** Items shown before a long section asks to be expanded. */
const COLLAPSED_ITEM_COUNT = 8;

const SECTION_STYLE: Record<ChangelogSectionTitle, { icon: LucideIcon; tone: string }> = {
  Added: { icon: PlusCircle, tone: 'text-success' },
  Changed: { icon: ArrowUpCircle, tone: 'text-info' },
  Deprecated: { icon: TriangleAlert, tone: 'text-warning' },
  Removed: { icon: MinusCircle, tone: 'text-danger' },
  Fixed: { icon: Wrench, tone: 'text-warning' },
  Security: { icon: ShieldCheck, tone: 'text-info' },
};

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

function ChangeSection({
  title,
  body,
  icon: Icon,
  tone,
}: {
  title: string;
  body: string;
  icon?: LucideIcon;
  tone?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const items = parseReleaseNoteItems(body);
  const collapsible = items != null && items.length > COLLAPSED_ITEM_COUNT;
  const visible = collapsible && !expanded ? items.slice(0, COLLAPSED_ITEM_COUNT) : items;

  return (
    <section>
      <div className="flex items-center gap-2">
        {Icon && <Icon size={14} className={cn('shrink-0', tone)} aria-hidden />}
        <h5 className="text-sp-12-5 font-semibold text-sp-text">{title}</h5>
        {items && <span className="text-sp-11 tabular-nums text-sp-muted">{items.length}</span>}
      </div>
      <div className={cn('mt-2', Icon && 'pl-[22px]')}>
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
            {expanded ? 'Show fewer' : `Show all ${items.length}`}{' '}
            <span className="sr-only">in {title}</span>
          </button>
        )}
      </div>
    </section>
  );
}

function Callout({
  title,
  body,
  icon: Icon,
  tone,
  className,
}: {
  title: string;
  body: string;
  icon: LucideIcon;
  tone: string;
  className: string;
}) {
  return (
    <section className={cn('rounded-sp-btn border p-3', className)}>
      <h5 className="flex items-center gap-2 text-sp-12-5 font-semibold text-sp-text">
        <Icon size={14} className={cn('shrink-0', tone)} aria-hidden />
        {title}
      </h5>
      <div className="mt-2 text-sp-text">
        <ReleaseNoteMarkdown>{body}</ReleaseNoteMarkdown>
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
      {content.highlights && (
        <Callout
          title="Highlights"
          body={content.highlights}
          icon={Sparkles}
          tone="text-sp-accent"
          className="border-sp-accent/25 bg-sp-accent/8"
        />
      )}
      {content.upgradeNotes && (
        <Callout
          title="Upgrade notes"
          body={content.upgradeNotes}
          icon={TriangleAlert}
          tone="text-warning"
          className="border-warning/25 bg-warning/8"
        />
      )}
      {content.sections.map((section) => (
        <ChangeSection
          key={section.title}
          title={section.title}
          body={section.body}
          {...SECTION_STYLE[section.title]}
        />
      ))}
      {content.extraSections.map((section) => (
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

function LoadingPlaceholder() {
  return (
    <Floater radius="window" elevation="float" className="mt-3 p-4">
      <p role="status" className="sr-only">
        Loading release notes…
      </p>
      <div className="space-y-3 motion-safe:animate-pulse" aria-hidden>
        {['w-24', 'w-3/4', 'w-2/3', 'w-1/2'].map((width) => (
          <div key={width} className={cn('h-3 rounded-sp-chip bg-sp-hover', width)} />
        ))}
      </div>
    </Floater>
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
  const articleHeaderRef = useRef<HTMLElement>(null);

  const selected = releases.find((release) => release.id === selectedId) ?? releases[0];
  const selectedBody = selected ? stripReleaseBoilerplate(selected.body) : '';
  const currentTag = `v${import.meta.env.VITE_APP_VERSION || '0.0.0'}`;

  const select = (release: ReleaseNote) => {
    setSelectedId(release.id);
    // The notes scroll with the page, so a long release can leave the next
    // one's title out of view.
    articleHeaderRef.current?.scrollIntoView?.({ block: 'nearest' });
  };

  return (
    <section className="mt-6" aria-labelledby="release-notes-heading">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h3 id="release-notes-heading" className="text-sp-14 font-semibold text-sp-text">
            Release notes
          </h3>
          <p className="mt-0.5 text-sp-12 text-sp-muted">
            {channel === 'beta'
              ? 'What changed in each release, betas included.'
              : 'What changed in each stable release.'}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void reload(true)}
          disabled={loading}
          className={cn(
            'inline-flex items-center gap-1.5 h-8 px-3 rounded-sp-btn shrink-0',
            'bg-sp-surface border border-sp-line text-sp-text text-sp-12 font-medium',
            'hover:bg-sp-hover hover:border-sp-line-strong transition-colors',
            FOCUS_RING,
            'disabled:opacity-50 disabled:cursor-not-allowed'
          )}
        >
          <RefreshCw size={13} className={loading ? 'animate-spin' : ''} aria-hidden />
          Refresh
        </button>
      </div>

      {loading && <LoadingPlaceholder />}

      {!loading && error && (
        <div
          role="alert"
          className="mt-3 rounded-sp-btn border border-danger/30 bg-danger/10 p-3 text-sp-12 text-danger"
        >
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
        <p className="mt-3 text-sp-12 text-sp-muted">
          No published release notes are available yet.
        </p>
      )}

      {!loading && selected && (
        <Floater
          radius="window"
          elevation="float"
          className="mt-3 grid grid-cols-[9.5rem_minmax(0,1fr)] max-sm:grid-cols-1"
        >
          {/* Sticky beside long notes; a sideways strip above them on phones. */}
          <div className="sticky top-0 flex max-h-96 flex-col gap-0.5 self-start overflow-y-auto p-1.5 max-sm:static max-sm:min-w-0 max-sm:flex-row max-sm:self-auto max-sm:overflow-x-auto max-sm:border-b max-sm:border-sp-line">
            {releases.map((release) => {
              const active = release.id === selected.id;
              return (
                <button
                  key={release.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => select(release)}
                  className={cn(
                    'w-full shrink-0 rounded-sp-btn px-2.5 py-1.5 text-left transition-colors max-sm:w-auto',
                    'focus-visible:ring-inset',
                    FOCUS_RING,
                    active
                      ? 'sp-lozenge text-sp-text'
                      : 'text-sp-muted hover:bg-sp-hover hover:text-sp-text'
                  )}
                >
                  <span className="flex items-center justify-between gap-2">
                    <span className="truncate text-sp-12-5 font-semibold">{release.name}</span>
                    {release.isPrerelease && <Badge variant="secondary">Beta</Badge>}
                  </span>
                  <span className="mt-0.5 block whitespace-nowrap text-sp-11 text-sp-muted">
                    {formatReleaseDate(release.publishedAt)}
                  </span>
                </button>
              );
            })}
            {nextPage != null && (
              <button
                type="button"
                onClick={() => void loadMore()}
                disabled={loadingMore}
                className={cn(
                  'w-full shrink-0 rounded-sp-btn px-2.5 py-2 text-left text-sp-11 font-medium text-sp-accent hover:bg-sp-hover disabled:opacity-50 max-sm:w-auto',
                  FOCUS_RING
                )}
              >
                {loadingMore ? 'Loading…' : 'Load older releases'}
              </button>
            )}
          </div>

          <article
            className="min-h-60 min-w-0 border-l border-sp-line p-4 max-sm:border-l-0"
            aria-labelledby="release-notes-selected"
          >
            <header
              ref={articleHeaderRef}
              className="flex scroll-mt-4 flex-wrap items-start justify-between gap-x-4 gap-y-1"
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h4
                    id="release-notes-selected"
                    className="text-sp-16 font-semibold leading-tight text-sp-text"
                  >
                    {selected.name}
                  </h4>
                  {selected.id === releases[0]?.id && <Badge variant="info">Latest</Badge>}
                  {selected.tag === currentTag && <Badge variant="success">Your version</Badge>}
                </div>
                <p className="mt-1 text-sp-11-5 text-sp-muted">
                  Released {formatReleaseDate(selected.publishedAt)}
                </p>
              </div>
              <a
                href={selected.url}
                target="_blank"
                rel="noreferrer noopener"
                aria-label={`Open ${selected.tag} on GitHub`}
                className={cn(
                  'inline-flex items-center gap-1 rounded-sm text-sp-12 font-medium text-sp-accent hover:underline',
                  FOCUS_RING
                )}
              >
                GitHub
                <ExternalLink size={12} aria-hidden />
              </a>
            </header>
            {selectedBody ? (
              <ReleaseBody key={selected.id} body={selectedBody} />
            ) : (
              <p className="mt-4 text-sp-12-5 text-sp-muted">
                No release notes were provided for this release.
              </p>
            )}
          </article>
        </Floater>
      )}
    </section>
  );
}
