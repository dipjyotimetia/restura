#!/usr/bin/env node
// Builds the body of the "Download stats" issue from the GitHub Releases list,
// so download counts are tracked without anyone pulling them by hand.
//
//   gh api --paginate --slurp repos/OWNER/REPO/releases > releases-raw.json
//   gh api repos/OWNER/REPO > repo.json
//   node scripts/download-stats.mjs releases-raw.json repo.json previous-body.md out.md
//
// previous-body.md is the current body of the open stats issue (an empty file
// when there is none). Its hidden snapshot gives the change since the last run
// and the weekly history. Run by .github/workflows/download-stats.yml.
//
// Download counts are a weak signal of users:
// - nearly every release gets about one download per file from bots, mirrors
//   and scanners, so the report also shows downloads above that background;
// - single files can spike (scripted downloads), so the top files are listed;
// - auto-updaters re-download installers, so the update-check files
//   (latest*.yml) of the newest release are shown as a rough count of
//   running installs, and are never added to the installer totals.

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** App release tags only; the VS Code and Chrome extension releases are separate products. */
export const APP_RELEASE_TAG = /^v\d/;

/** Marker for the machine-readable snapshot kept in the issue body. */
export const SNAPSHOT_MARKER = 'download-stats:snapshot';

/** Weekly history rows kept in the snapshot and shown in the issue. */
export const HISTORY_LIMIT = 12;

/** Newest releases shown in the per-release table. */
export const RECENT_RELEASES = 10;

/**
 * Installer and package files, by platform. Anything else (update metadata,
 * blockmaps, signatures, checksums, SBOMs) is left out of the totals.
 */
const INSTALLERS = [
  { platform: 'windows', kind: 'NSIS installer', test: /^Restura-Setup-.*\.exe$/ },
  { platform: 'windows', kind: 'portable exe', test: /\.exe$/ },
  { platform: 'macos', kind: 'DMG', test: /\.dmg$/ },
  { platform: 'macos', kind: 'mac zip (auto-update)', test: /-mac\.zip$/ },
  { platform: 'linux', kind: 'AppImage', test: /\.AppImage$/ },
  { platform: 'linux', kind: 'deb', test: /\.deb$/ },
  { platform: 'linux', kind: 'rpm', test: /\.rpm$/ },
];

const UPDATE_CHECK_FILE = /^latest(-mac|-linux)?\.yml$/;

export const PLATFORMS = ['windows', 'macos', 'linux'];
const PLATFORM_LABEL = { windows: 'Windows', macos: 'macOS', linux: 'Linux' };

/** @param {string} name */
export function classifyAsset(name) {
  return INSTALLERS.find((entry) => entry.test.test(name)) ?? null;
}

/** `gh api --paginate --slurp` emits an array of pages; accept a flat list too. */
function flatten(raw) {
  if (!Array.isArray(raw)) throw new Error('Expected a JSON array of GitHub releases.');
  return raw.flatMap((entry) => (Array.isArray(entry) ? entry : [entry]));
}

const count = (value) => (Number.isFinite(value) && value > 0 ? Math.floor(value) : 0);

/**
 * @param {unknown} raw GitHub "list releases" response(s).
 */
export function summarize(raw) {
  const releases = flatten(raw)
    .filter(
      (r) => r && r.draft !== true && r.published_at && APP_RELEASE_TAG.test(r.tag_name ?? '')
    )
    .sort((a, b) => String(b.published_at).localeCompare(String(a.published_at)));

  const byPlatform = { windows: 0, macos: 0, linux: 0 };
  const files = [];
  let total = 0;
  let aboveBackground = 0;

  const perRelease = releases.map((release) => {
    const row = {
      tag: release.tag_name,
      date: String(release.published_at).slice(0, 10),
      total: 0,
    };
    for (const platform of PLATFORMS) row[platform] = 0;
    for (const asset of release.assets ?? []) {
      const entry = classifyAsset(String(asset.name ?? ''));
      if (!entry) continue;
      const n = count(asset.download_count);
      row[entry.platform] += n;
      row.total += n;
      byPlatform[entry.platform] += n;
      total += n;
      aboveBackground += Math.max(0, n - 1);
      files.push({ tag: release.tag_name, name: asset.name, downloads: n });
    }
    return row;
  });

  const newest = releases[0];
  const updateChecks = {};
  for (const asset of newest?.assets ?? []) {
    if (UPDATE_CHECK_FILE.test(String(asset.name ?? ''))) {
      updateChecks[asset.name] = count(asset.download_count);
    }
  }

  const withInstallers = perRelease.filter((row) => row.total > 0);
  const topFiles = [...files].sort((a, b) => b.downloads - a.downloads).slice(0, 5);

  return {
    total,
    aboveBackground,
    byPlatform,
    releaseCount: withInstallers.length,
    perRelease: withInstallers,
    topFiles,
    newestTag: newest?.tag_name ?? null,
    updateChecks,
  };
}

/** Reads the hidden snapshot from the previous issue body; bad or missing data gives null. */
export function parseSnapshot(body) {
  if (typeof body !== 'string') return null;
  const match = body.match(new RegExp(`<!-- ${SNAPSHOT_MARKER} (\\{.*?\\}) -->`, 's'));
  if (!match) return null;
  try {
    const data = JSON.parse(match[1]);
    const history = Array.isArray(data.history)
      ? data.history
          .filter((h) => h && /^\d{4}-\d{2}-\d{2}$/.test(String(h.date)))
          .map((h) => ({
            date: h.date,
            total: count(h.total),
            windows: count(h.windows),
            macos: count(h.macos),
            linux: count(h.linux),
          }))
      : [];
    return { history };
  } catch {
    return null;
  }
}

const fmt = (n) => n.toLocaleString('en-US');
const signed = (n) => (n > 0 ? `+${fmt(n)}` : n < 0 ? `-${fmt(-n)}` : '0');

/**
 * @param {ReturnType<typeof summarize>} stats
 * @param {{ stargazers_count?: number, forks_count?: number }} repo
 * @param {ReturnType<typeof parseSnapshot>} previous
 * @param {{ now?: Date, repository?: string }} [options]
 */
export function renderBody(stats, repo, previous, { now = new Date(), repository = '' } = {}) {
  const date = now.toISOString().slice(0, 10);
  const point = { date, total: stats.total, ...stats.byPlatform };
  const history = [...(previous?.history ?? []).filter((h) => h.date !== date), point].slice(
    -HISTORY_LIMIT
  );
  const last = history.length > 1 ? history[history.length - 2] : null;

  const lines = [];
  lines.push(
    `_Updated ${date} by the Download stats workflow. Edits to this issue are overwritten._`,
    ''
  );
  lines.push(
    `**${fmt(stats.total)} installer downloads** across ${stats.releaseCount} release${stats.releaseCount === 1 ? '' : 's'}` +
      (last ? ` (${signed(stats.total - last.total)} since ${last.date}).` : '.')
  );
  lines.push(
    `${fmt(stats.aboveBackground)} of them are above the background of about one download per file that bots and mirrors add to every release.`,
    ''
  );

  lines.push(
    '| Platform | Downloads |' + (last ? ' Change |' : ''),
    '| --- | ---: |' + (last ? ' ---: |' : '')
  );
  for (const platform of PLATFORMS) {
    lines.push(
      `| ${PLATFORM_LABEL[platform]} | ${fmt(stats.byPlatform[platform])} |` +
        (last ? ` ${signed(stats.byPlatform[platform] - last[platform])} |` : '')
    );
  }
  lines.push('');

  const checks = Object.entries(stats.updateChecks);
  if (stats.newestTag && checks.length > 0) {
    lines.push(
      `Update checks on ${stats.newestTag} (installed apps fetch these files; one install can check many times): ` +
        checks.map(([name, n]) => `\`${name}\` ${fmt(n)}`).join(', ') +
        '.',
      ''
    );
  }

  lines.push(`### Newest ${Math.min(RECENT_RELEASES, stats.perRelease.length)} releases`, '');
  lines.push(
    '| Release | Date | Windows | macOS | Linux | Total |',
    '| --- | --- | ---: | ---: | ---: | ---: |'
  );
  for (const row of stats.perRelease.slice(0, RECENT_RELEASES)) {
    const link = repository
      ? `[${row.tag}](https://github.com/${repository}/releases/tag/${row.tag})`
      : row.tag;
    lines.push(
      `| ${link} | ${row.date} | ${row.windows} | ${row.macos} | ${row.linux} | ${row.total} |`
    );
  }
  lines.push('');

  if (stats.topFiles.length > 0) {
    lines.push(
      '### Most downloaded files',
      '',
      'A single file far above the rest of its release is usually a scripted download, not a wave of users.',
      ''
    );
    for (const file of stats.topFiles)
      lines.push(`- ${file.name} (${file.tag}): ${fmt(file.downloads)}`);
    lines.push('');
  }

  if (history.length > 1) {
    lines.push(
      '### History',
      '',
      '| Date | Total | Windows | macOS | Linux |',
      '| --- | ---: | ---: | ---: | ---: |'
    );
    for (const h of [...history].reverse()) {
      lines.push(
        `| ${h.date} | ${fmt(h.total)} | ${fmt(h.windows)} | ${fmt(h.macos)} | ${fmt(h.linux)} |`
      );
    }
    lines.push('');
  }

  if (Number.isFinite(repo?.stargazers_count)) {
    lines.push(`Stars: ${fmt(repo.stargazers_count)}. Forks: ${fmt(count(repo.forks_count))}.`, '');
  }

  lines.push(
    'Counted: Windows installer and portable exe, macOS DMG and zip, Linux AppImage, deb and rpm. Left out: update metadata, blockmaps, checksums and SBOMs, and the extension releases.',
    ''
  );
  lines.push(`<!-- ${SNAPSHOT_MARKER} ${JSON.stringify({ version: 1, history })} -->`);
  return `${lines.join('\n')}\n`;
}

function main(argv) {
  const [releasesPath, repoPath, previousPath, outPath] = argv;
  if (!releasesPath || !repoPath || !previousPath || !outPath) {
    console.error(
      'Usage: node scripts/download-stats.mjs <releases.json> <repo.json> <previous-body.md> <out.md>'
    );
    process.exit(2);
  }
  const releases = JSON.parse(readFileSync(releasesPath, 'utf8'));
  const repo = JSON.parse(readFileSync(repoPath, 'utf8'));
  const previous = parseSnapshot(readFileSync(previousPath, 'utf8'));
  const stats = summarize(releases);
  const body = renderBody(stats, repo, previous, { repository: repo.full_name ?? '' });
  writeFileSync(outPath, body);
  console.log(
    `Installer downloads: ${stats.total} (Windows ${stats.byPlatform.windows}, macOS ${stats.byPlatform.macos}, Linux ${stats.byPlatform.linux}).`
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}
