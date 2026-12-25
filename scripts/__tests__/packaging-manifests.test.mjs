import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { releaseAssets, renderManifests } from '../packaging/update-manifests.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SHA = {
  dmgArm64: 'a'.repeat(64),
  nsisX64: 'b'.repeat(64),
  portableX64: 'c'.repeat(64),
};

test('every manifest points at the release assets electron-builder publishes', () => {
  const urls = releaseAssets('9.8.7');
  assert.match(urls.dmgArm64, /\/v9\.8\.7\/Restura-9\.8\.7-arm64\.dmg$/);
  assert.match(urls.nsisX64, /\/v9\.8\.7\/Restura-Setup-9\.8\.7\.exe$/);
  assert.match(urls.portableX64, /\/v9\.8\.7\/Restura-9\.8\.7\.exe$/);

  const files = renderManifests('9.8.7', SHA);
  assert.match(files['homebrew/restura.rb'], /sha256 "a{64}"/);
  assert.match(files['homebrew/restura.rb'], /depends_on arch: :arm64/);
  const scoop = JSON.parse(files['scoop/restura.json']);
  assert.equal(scoop.version, '9.8.7');
  assert.equal(scoop.architecture['64bit'].hash, SHA.portableX64);
  const installer =
    files['winget/manifests/d/dipjyotimetia/Restura/9.8.7/dipjyotimetia.Restura.installer.yaml'];
  assert.match(installer, new RegExp(`InstallerSha256: ${'B'.repeat(64)}`));
  assert.match(installer, /InstallerUrl: .*\/Restura-Setup-9\.8\.7\.exe/);
});

test('the mac cask matches the architectures electron-builder builds', () => {
  const builder = JSON.parse(readFileSync(path.join(ROOT, 'electron-builder.json'), 'utf8'));
  const dmg = builder.mac.target.find((t) => t.target === 'dmg');
  // The cask only installs the arm64 DMG. If an Intel build is added, give the
  // cask an `on_intel` block before this assertion is relaxed.
  assert.deepEqual(dmg.arch, ['arm64']);
});

// Without this the packages do not claim the scheme: no MimeType in the Linux
// .desktop file, no CFBundleURLTypes on macOS, and browsers cannot open links.
test('the installed app registers restura:// links', () => {
  const builder = JSON.parse(readFileSync(path.join(ROOT, 'electron-builder.json'), 'utf8'));
  assert.ok(builder.protocols.some((protocol) => protocol.schemes.includes('restura')));
});
