import { z } from 'zod';

const RELEASES_URL = 'https://api.github.com/repos/dipjyotimetia/restura/releases';
/**
 * Static feed built by .github/workflows/release-feed.yml on every published
 * release. Read first: it is a CDN file, so it has none of the anonymous
 * GitHub API's 60/hour/IP limit. The API stays as the fallback.
 */
export const RELEASE_FEED_URL = 'https://restura-releases.pages.dev/releases.json';
/** Links in the feed must point at this repo's releases (the feed host is a trust boundary). */
const RELEASE_URL_PREFIX = 'https://github.com/dipjyotimetia/restura/releases/';
/** The human-readable releases page, offered when the API can't be reached. */
export const RELEASES_PAGE_URL = 'https://github.com/dipjyotimetia/restura/releases';
const UNAVAILABLE = 'Release notes are unavailable right now. Please try again.';
const PAGE_SIZE = 30;

const GitHubReleaseSchema = z.object({
  id: z.number().int(),
  tag_name: z.string().min(1),
  name: z.string().nullable(),
  body: z.string().nullable(),
  html_url: z.url(),
  published_at: z.iso.datetime().nullable(),
  draft: z.boolean(),
  prerelease: z.boolean(),
});

const GitHubReleasesSchema = z.array(GitHubReleaseSchema);

/**
 * Shape written by scripts/release-feed.mjs (FEED_VERSION 1). Drafts are
 * already excluded and releases are sorted newest first.
 */
const ReleaseFeedSchema = z.object({
  version: z.literal(1),
  releases: z.array(
    z.object({
      id: z.number().int(),
      tag_name: z.string().min(1),
      name: z.string(),
      body: z.string(),
      html_url: z.url().refine((url) => url.startsWith(RELEASE_URL_PREFIX)),
      published_at: z.iso.datetime(),
      prerelease: z.boolean(),
    })
  ),
});

export type ReleaseNotesChannel = 'stable' | 'beta';

export interface ReleaseNote {
  id: number;
  tag: string;
  name: string;
  body: string;
  url: string;
  publishedAt: string;
  isPrerelease: boolean;
}

export interface ReleaseNotesPage {
  releases: ReleaseNote[];
  nextPage: number | null;
}

const CHANGELOG_SECTION_TITLES = [
  'Added',
  'Changed',
  'Deprecated',
  'Removed',
  'Fixed',
  'Security',
] as const;

export type ChangelogSectionTitle = (typeof CHANGELOG_SECTION_TITLES)[number];

/** Group names used by releases before v1.11, which had their own cliff.toml. */
const LEGACY_SECTION_TITLES: Record<string, ChangelogSectionTitle> = {
  features: 'Added',
  'bug fixes': 'Fixed',
  performance: 'Changed',
  refactoring: 'Changed',
  documentation: 'Changed',
};

export interface ReleaseNoteSection {
  title: ChangelogSectionTitle;
  body: string;
  itemCount: number;
}

export interface ReleaseNoteExtraSection {
  title: string;
  body: string;
}

export interface ReleaseNoteContent {
  highlights: string | null;
  upgradeNotes: string | null;
  sections: ReleaseNoteSection[];
  contributors: string | null;
  extraSections: ReleaseNoteExtraSection[];
  preamble: string | null;
  /** Prose after a trailing thematic break (e.g. the SBOM note release.yml appends). */
  footer: string | null;
  fallbackBody: string | null;
}

/** One bullet of a release section, with its trailing references split off. */
export interface ReleaseNoteItem {
  /** Markdown without the commit/PR references. */
  text: string;
  breaking: boolean;
  /** The pull request, or the commit when the change has no pull request. */
  reference: { label: string; url: string } | null;
}

interface FetchReleaseNotesOptions {
  channel: ReleaseNotesChannel;
  page?: number;
}

const pageCache = new Map<string, Promise<ReleaseNotesPage>>();
/** The whole feed is one file; fetch it once per session and slice pages locally. */
let feedCache: Promise<ReleaseNote[]> | null = null;

function topLevelListItemCount(markdown: string): number {
  return markdown.split('\n').filter((line) => /^(?:[-*+] |\d+\. )/.test(line)).length;
}

interface MarkdownSection {
  title: string;
  body: string;
}

interface ParsedMarkdownSections {
  preamble: string | null;
  sections: MarkdownSection[];
  footer: string | null;
}

/**
 * git-cliff (cliff.toml) opens every release body with `## 1.14.0 — 2026-10-31`
 * (or `## Unreleased`). The panel already shows the release name and date, so a
 * leading version heading is metadata, not a section.
 */
const VERSION_HEADING = /^(?:v?\d+\.\d+\.\d+\S*(?:\s+[—–-]\s+\d{4}-\d{2}-\d{2})?|unreleased)$/i;
const THEMATIC_BREAK = /^ {0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/;

function markdownSections(markdown: string): ParsedMarkdownSections {
  const preambleLines: string[] = [];
  const sections: MarkdownSection[] = [];
  let activeFence: '`' | '~' | null = null;
  let title: string | null = null;
  let bodyLines: string[] = [];
  // Lines after a top-level thematic break. They become the footer unless
  // another `##` heading follows, in which case they belong to the body.
  let footerLines: string[] | null = null;
  let previousLine = '';

  const target = () => (title == null ? preambleLines : bodyLines);
  const restoreFooter = () => {
    if (footerLines != null) target().push(...footerLines);
    footerLines = null;
  };

  for (const line of markdown.split('\n')) {
    if (activeFence == null) {
      const legacyHeading = line.match(/^###\s+(.+?)\s*$/)?.[1]?.toLowerCase();
      const legacyTitle = legacyHeading ? LEGACY_SECTION_TITLES[legacyHeading] : undefined;
      const heading = legacyTitle ? [line, legacyTitle] : line.match(/^##\s+(.+?)\s*$/);
      if (heading) {
        restoreFooter();
        const headingTitle = heading[1]!.trim();
        const isLeadingVersionHeading: boolean =
          title == null && sections.length === 0 && VERSION_HEADING.test(headingTitle);
        if (title != null) sections.push({ title, body: bodyLines.join('\n').trim() });
        title = isLeadingVersionHeading ? null : headingTitle;
        bodyLines = [];
        previousLine = line;
        continue;
      }

      // A blank line before the break keeps `text\n---` (a setext heading) out.
      if (THEMATIC_BREAK.test(line) && previousLine.trim() === '') {
        restoreFooter();
        footerLines = [line];
        previousLine = line;
        continue;
      }
    }

    (footerLines ?? target()).push(line);
    previousLine = line;

    const fence = line.match(/^ {0,3}(`{3,}|~{3,})/)?.[1];
    if (!fence) continue;

    const marker = fence[0] as '`' | '~';
    if (activeFence == null) activeFence = marker;
    else if (activeFence === marker) activeFence = null;
  }

  if (title != null) sections.push({ title, body: bodyLines.join('\n').trim() });

  const footer = (footerLines as string[] | null)?.slice(1).join('\n').trim() || null;
  return { preamble: preambleLines.join('\n').trim() || null, sections, footer };
}

/**
 * The note release.yml adds to every release: at the end, after a `---`, or
 * above the changes in v0.2.x. It says nothing about what changed.
 */
const SBOM_NOTE =
  /(?:^-{3}\n)?^A CycloneDX SBOM of the production[^\n]*\n\(`restura\.cdx\.json`[^\n]*$/m;
/** A body that is only the version heading has no notes to show. */
const LONE_VERSION_HEADING = /^##\s+v?\d+\.\d+\.\d+[^\n]*$/;

/** Release body without the generated boilerplate; empty when nothing else is left. */
export function stripReleaseBoilerplate(body: string): string {
  const stripped = body.replace(/\r\n/g, '\n').replace(SBOM_NOTE, '').trim();
  return LONE_VERSION_HEADING.test(stripped) ? '' : stripped;
}

/**
 * Converts the documented release-body template into display sections while
 * retaining unstructured historical releases as Markdown fallback content.
 */
export function parseReleaseNoteContent(rawBody: string): ReleaseNoteContent {
  const body = rawBody.replace(/\r\n/g, '\n');
  const parsed = markdownSections(body);
  const { preamble, sections: parsedSections, footer } = parsed;
  const sectionByTitle = new Map<string, MarkdownSection>();
  for (const section of parsedSections) {
    const key = section.title.toLowerCase();
    const earlier = sectionByTitle.get(key);
    // Several legacy groups map to one title, so join them rather than keep the last.
    sectionByTitle.set(
      key,
      earlier ? { ...earlier, body: `${earlier.body}\n\n${section.body}`.trim() } : section
    );
  }
  const highlights = sectionByTitle.get('highlights')?.body || null;
  const upgradeNotes = sectionByTitle.get('upgrade notes')?.body || null;
  const sections = CHANGELOG_SECTION_TITLES.flatMap((title) => {
    const section = sectionByTitle.get(title.toLowerCase());
    return section?.body
      ? [{ title, body: section.body, itemCount: topLevelListItemCount(section.body) }]
      : [];
  });
  const contributors = sectionByTitle.get('contributors')?.body || null;
  const recognizedTitles = new Set([
    'highlights',
    'upgrade notes',
    'contributors',
    ...CHANGELOG_SECTION_TITLES.map((title) => title.toLowerCase()),
  ]);
  const extraSections = parsedSections.filter(
    (section) => section.body && !recognizedTitles.has(section.title.toLowerCase())
  );
  const isStructured = parsedSections.length > 0;

  return {
    highlights,
    upgradeNotes,
    sections,
    contributors,
    extraSections,
    preamble: isStructured ? preamble : null,
    footer: isStructured ? footer : null,
    fallbackBody: isStructured ? null : body.trim() || null,
  };
}

const REPO_URL = 'https://github.com/dipjyotimetia/restura';
const COMMIT_SUFFIX =
  /\s*\(\[`([0-9a-f]{7,40})`\]\(https:\/\/github\.com\/dipjyotimetia\/restura\/commit\/([0-9a-f]{7,40})\)\)$/;
const PULL_SUFFIX = /\s*\(#(\d+)\)$/;
/** GitHub's auto-generated "What's Changed" bullets. */
const GENERATED_PULL_SUFFIX =
  /\s+by @\S+ in https:\/\/github\.com\/dipjyotimetia\/restura\/pull\/(\d+)$/;
/** GitHub's closing compare link; the panel already links to the release. */
const FULL_CHANGELOG = /^\*\*Full Changelog\*\*:/;
/** A pull request titled `## Description` must not render as a heading. */
const HEADING_PREFIX = /^#{1,6}\s+/;
const BREAKING_PREFIX = /^\*\*BREAKING\*\*\s*/;

function parseReleaseNoteItem(markdown: string): ReleaseNoteItem {
  let text = markdown.trim();
  const breaking = BREAKING_PREFIX.test(text);
  text = text.replace(BREAKING_PREFIX, '').replace(HEADING_PREFIX, '');

  const commit = text.match(COMMIT_SUFFIX);
  const commitSha = commit?.[2];
  if (commit) text = text.slice(0, commit.index);
  const pull = text.match(PULL_SUFFIX) ?? text.match(GENERATED_PULL_SUFFIX);
  if (pull) text = text.slice(0, pull.index);

  let reference: ReleaseNoteItem['reference'] = null;
  if (pull) reference = { label: `#${pull[1]}`, url: `${REPO_URL}/pull/${pull[1]}` };
  else if (commitSha)
    reference = { label: commitSha.slice(0, 7), url: `${REPO_URL}/commit/${commitSha}` };
  return { text, breaking, reference };
}

/**
 * Splits a section that is one flat bullet list into items. Returns null for
 * anything else (prose, code blocks, ordered lists), which must render as Markdown.
 */
export function parseReleaseNoteItems(body: string): ReleaseNoteItem[] | null {
  const items: string[] = [];
  for (const line of body.split('\n')) {
    const bullet = line.match(/^[-*+] (.*)$/);
    if (bullet) items.push(bullet[1] ?? '');
    else if (line.trim() === '' || FULL_CHANGELOG.test(line)) continue;
    else if (/^ {2,}[^\s\-*+`~\d]/.test(line) && items.length > 0)
      items[items.length - 1] += ` ${line.trim()}`;
    else return null;
  }
  return items.length > 0 ? items.map(parseReleaseNoteItem) : null;
}

/**
 * The API call is anonymous, so GitHub allows 60 an hour per IP address, shared
 * by everything on the network. Name that instead of a generic failure.
 */
function rateLimitMessage(response: Response): string | null {
  const exhausted =
    response.status === 429 ||
    (response.status === 403 && response.headers.get('X-RateLimit-Remaining') === '0');
  if (!exhausted) return null;
  const resetSeconds = Number(response.headers.get('X-RateLimit-Reset'));
  const when =
    Number.isFinite(resetSeconds) && resetSeconds > 0
      ? `after ${new Date(resetSeconds * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
      : 'later';
  return `GitHub's hourly limit for requests from your network has been reached. Try again ${when}, or read the release notes on GitHub.`;
}

function cacheKey({ channel, page = 1 }: FetchReleaseNotesOptions): string {
  return `${channel}:${page}`;
}

function getNextPage(linkHeader: string | null): number | null {
  const nextLink = linkHeader?.split(',').find((link) => /rel="next"/.test(link));
  const url = nextLink?.match(/<([^>]+)>/)?.[1];
  if (!url) return null;

  try {
    const page = Number(new URL(url).searchParams.get('page'));
    return Number.isSafeInteger(page) && page > 0 ? page : null;
  } catch {
    return null;
  }
}

async function requestReleaseFeed(): Promise<ReleaseNote[]> {
  const response = await fetch(RELEASE_FEED_URL, {
    headers: { Accept: 'application/json' },
    credentials: 'omit',
  });
  if (!response.ok) throw new Error(`Release feed returned ${response.status}.`);
  const parsed = ReleaseFeedSchema.parse(await response.json());
  return parsed.releases.map((release) => ({
    id: release.id,
    tag: release.tag_name,
    name: release.name.trim() || release.tag_name,
    body: release.body,
    url: release.html_url,
    publishedAt: release.published_at,
    isPrerelease: release.prerelease,
  }));
}

function loadReleaseFeed(): Promise<ReleaseNote[]> {
  if (!feedCache) {
    const request = requestReleaseFeed();
    // A failed load is not cached, so a retry refetches the feed.
    request.catch(() => {
      if (feedCache === request) feedCache = null;
    });
    feedCache = request;
  }
  return feedCache;
}

async function requestReleaseNotesFromFeed({
  channel,
  page = 1,
}: FetchReleaseNotesOptions): Promise<ReleaseNotesPage> {
  const visible = (await loadReleaseFeed()).filter(
    (release) => channel === 'beta' || !release.isPrerelease
  );
  const start = (page - 1) * PAGE_SIZE;
  const end = start + PAGE_SIZE;
  return { releases: visible.slice(start, end), nextPage: end < visible.length ? page + 1 : null };
}

async function requestReleaseNotes({
  channel,
  page = 1,
}: FetchReleaseNotesOptions): Promise<ReleaseNotesPage> {
  let currentPage = page;

  while (true) {
    const url = new URL(RELEASES_URL);
    url.searchParams.set('per_page', String(PAGE_SIZE));
    url.searchParams.set('page', String(currentPage));

    let response: Response;
    try {
      response = await fetch(url.toString(), {
        headers: { Accept: 'application/vnd.github+json' },
      });
    } catch {
      throw new Error(UNAVAILABLE);
    }

    if (!response.ok) {
      throw new Error(rateLimitMessage(response) ?? UNAVAILABLE);
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new Error(UNAVAILABLE);
    }

    const parsed = GitHubReleasesSchema.safeParse(payload);
    if (!parsed.success) {
      throw new Error(UNAVAILABLE);
    }

    const releases = parsed.data
      .filter((release) => !release.draft && release.published_at != null)
      .filter((release) => channel === 'beta' || !release.prerelease)
      .map((release) => ({
        id: release.id,
        tag: release.tag_name,
        name: release.name?.trim() || release.tag_name,
        body: release.body ?? '',
        url: release.html_url,
        publishedAt: release.published_at!,
        isPrerelease: release.prerelease,
      }));
    const nextPage = getNextPage(response.headers.get('Link'));

    if (nextPage == null || nextPage <= currentPage) {
      return { releases, nextPage: null };
    }

    if (releases.length > 0) {
      return { releases, nextPage };
    }

    currentPage = nextPage;
  }
}

/**
 * Fetch one public GitHub Releases page and keep it only for this app session.
 * Failed requests are deliberately not cached so the UI's Retry button always
 * performs a fresh request.
 */
export function fetchReleaseNotesPage(
  options: FetchReleaseNotesOptions
): Promise<ReleaseNotesPage> {
  const key = cacheKey(options);
  const cached = pageCache.get(key);
  if (cached) return cached;

  // Feed first; any feed failure (offline host, bad payload, feed not yet
  // published) falls through to the GitHub API, whose errors are the ones shown.
  const request = requestReleaseNotesFromFeed(options)
    .catch(() => requestReleaseNotes(options))
    .catch((error: unknown) => {
      pageCache.delete(key);
      throw error;
    });
  pageCache.set(key, request);
  return request;
}

export function clearReleaseNotesCache(): void {
  pageCache.clear();
  feedCache = null;
}
