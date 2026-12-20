import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyAsset,
  HISTORY_LIMIT,
  parseSnapshot,
  renderBody,
  SNAPSHOT_MARKER,
  summarize,
} from '../download-stats.mjs';

const asset = (name, download_count) => ({ name, download_count });

const release = (tag, published_at, assets, overrides = {}) => ({
  tag_name: tag,
  published_at,
  draft: false,
  prerelease: false,
  assets,
  ...overrides,
});

const appRelease = (version, date, counts = {}) =>
  release(`v${version}`, `${date}T00:00:00Z`, [
    asset(`Restura-Setup-${version}.exe`, counts.setup ?? 1),
    asset(`Restura-Setup-${version}.exe.blockmap`, 40),
    asset(`Restura-${version}.exe`, counts.portable ?? 1),
    asset(`Restura-${version}-arm64.dmg`, counts.dmg ?? 1),
    asset(`Restura-${version}-arm64-mac.zip`, counts.zip ?? 1),
    asset(`Restura-${version}.AppImage`, counts.appimage ?? 1),
    asset(`restura_${version}_amd64.deb`, 1),
    asset(`restura-${version}.x86_64.rpm`, 1),
    asset('latest.yml', 9),
    asset('latest-mac.yml', 3),
    asset('latest-linux.yml', 2),
    asset('restura.cdx.json', 5),
  ]);

test('classifies installers by platform and leaves metadata out', () => {
  assert.equal(classifyAsset('Restura-Setup-1.0.0.exe').platform, 'windows');
  assert.equal(classifyAsset('Restura-1.0.0.exe').kind, 'portable exe');
  assert.equal(classifyAsset('Restura-1.0.0-arm64.dmg').platform, 'macos');
  assert.equal(classifyAsset('Restura-1.0.0-arm64-mac.zip').platform, 'macos');
  assert.equal(classifyAsset('Restura-1.0.0.AppImage').platform, 'linux');
  assert.equal(classifyAsset('restura_1.0.0_amd64.deb').platform, 'linux');
  assert.equal(classifyAsset('restura-1.0.0.x86_64.rpm').platform, 'linux');
  for (const name of [
    'latest.yml',
    'latest-mac.yml',
    'Restura-Setup-1.0.0.exe.blockmap',
    'Restura-1.0.0-arm64.dmg.blockmap',
    'restura.cdx.json',
    'SHA256SUMS',
  ]) {
    assert.equal(classifyAsset(name), null, name);
  }
});

test('totals installers by platform, newest first, skipping drafts and extension releases', () => {
  const stats = summarize([
    [
      appRelease('1.0.0', '2026-11-01', { setup: 10 }),
      appRelease('1.1.0', '2026-11-08', { dmg: 4 }),
      release('vscode-v1.0.0', '2026-11-09T00:00:00Z', [asset('restura.vsix', 50)]),
      release('v1.2.0', '2026-11-10T00:00:00Z', [asset('Restura-1.2.0.AppImage', 7)], {
        draft: true,
      }),
    ],
  ]);
  assert.equal(stats.releaseCount, 2);
  assert.deepEqual(
    stats.perRelease.map((r) => r.tag),
    ['v1.1.0', 'v1.0.0']
  );
  assert.deepEqual(stats.byPlatform, { windows: 13, macos: 7, linux: 6 });
  assert.equal(stats.total, 26);
  // One download per file is background; 9 on the setup exe and 3 on the dmg are above it.
  assert.equal(stats.aboveBackground, 12);
  assert.equal(stats.topFiles[0].name, 'Restura-Setup-1.0.0.exe');
  assert.equal(stats.newestTag, 'v1.1.0');
  assert.deepEqual(stats.updateChecks, {
    'latest.yml': 9,
    'latest-mac.yml': 3,
    'latest-linux.yml': 2,
  });
});

test('ignores negative or missing counts', () => {
  const stats = summarize([
    release('v1.0.0', '2026-11-01T00:00:00Z', [
      asset('Restura-1.0.0.AppImage', -3),
      { name: 'Restura-1.0.0-arm64.dmg' },
    ]),
  ]);
  assert.equal(stats.total, 0);
  assert.equal(stats.releaseCount, 0);
});

test('round-trips the snapshot and shows the change since the last run', () => {
  const stats = summarize([appRelease('1.0.0', '2026-11-01', { setup: 10 })]);
  const first = renderBody(stats, { stargazers_count: 8, forks_count: 2 }, null, {
    now: new Date('2026-11-02T00:00:00Z'),
    repository: 'owner/repo',
  });
  assert.match(first, /\*\*16 installer downloads\*\* across 1 release\./);
  assert.match(
    first,
    /\[v1\.0\.0\]\(https:\/\/github\.com\/owner\/repo\/releases\/tag\/v1\.0\.0\)/
  );
  assert.match(first, /Stars: 8\. Forks: 2\./);
  assert.doesNotMatch(first, /### History/);

  const previous = parseSnapshot(first);
  assert.deepEqual(previous.history, [
    { date: '2026-11-02', total: 16, windows: 11, macos: 2, linux: 3 },
  ]);

  const later = summarize([
    appRelease('1.0.0', '2026-11-01', { setup: 10 }),
    appRelease('1.1.0', '2026-11-08', { setup: 3 }),
  ]);
  const second = renderBody(later, {}, previous, { now: new Date('2026-11-09T00:00:00Z') });
  assert.match(
    second,
    /\*\*25 installer downloads\*\* across 2 releases \(\+9 since 2026-11-02\)\./
  );
  assert.match(second, /\| Windows \| 15 \| \+4 \|/);
  assert.match(second, /### History/);
  assert.equal(parseSnapshot(second).history.length, 2);
});

test('a same-day rerun replaces that day instead of adding a row', () => {
  const stats = summarize([appRelease('1.0.0', '2026-11-01')]);
  const now = new Date('2026-11-02T00:00:00Z');
  const once = renderBody(stats, {}, null, { now });
  const twice = renderBody(stats, {}, parseSnapshot(once), { now });
  assert.equal(parseSnapshot(twice).history.length, 1);
});

test('keeps at most HISTORY_LIMIT history rows', () => {
  const history = Array.from({ length: HISTORY_LIMIT + 5 }, (_, i) => ({
    date: `2026-01-${String(i + 1).padStart(2, '0')}`,
    total: i,
    windows: i,
    macos: 0,
    linux: 0,
  }));
  const body = `<!-- ${SNAPSHOT_MARKER} ${JSON.stringify({ version: 1, history })} -->`;
  const out = renderBody(summarize([]), {}, parseSnapshot(body), {
    now: new Date('2026-02-01T00:00:00Z'),
  });
  const kept = parseSnapshot(out).history;
  assert.equal(kept.length, HISTORY_LIMIT);
  assert.equal(kept.at(-1).date, '2026-02-01');
});

test('a hand-edited or broken snapshot is ignored, not trusted', () => {
  assert.equal(parseSnapshot(''), null);
  assert.equal(parseSnapshot('no marker here'), null);
  assert.equal(parseSnapshot(`<!-- ${SNAPSHOT_MARKER} {not json} -->`), null);
  const odd = parseSnapshot(
    `<!-- ${SNAPSHOT_MARKER} ${JSON.stringify({
      history: [
        { date: '2026-01-01', total: 'lots', windows: -5 },
        { date: '<script>', total: 1 },
      ],
    })} -->`
  );
  assert.deepEqual(odd.history, [{ date: '2026-01-01', total: 0, windows: 0, macos: 0, linux: 0 }]);
});
