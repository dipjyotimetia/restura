#!/usr/bin/env node
/**
 * Writes the Homebrew cask, Scoop manifest and winget manifests in `packaging/`
 * for one published release, with SHA-256 hashes of the release's own assets.
 *
 *   node scripts/packaging/update-manifests.mjs 1.27.0
 *
 * It downloads the macOS DMG, the Windows NSIS installer and the Windows
 * portable build from the GitHub release `v<version>`, hashes them as they
 * stream, and writes the manifests. Nothing is published: submitting the
 * manifests to homebrew-cask, a Scoop bucket or winget-pkgs is a separate,
 * manual step (see packaging/README.md).
 */
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = 'dipjyotimetia/restura';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = path.join(ROOT, 'packaging');

/** @param {string} version */
export function releaseAssets(version) {
  const base = `https://github.com/${REPO}/releases/download/v${version}`;
  return {
    dmgArm64: `${base}/Restura-${version}-arm64.dmg`,
    nsisX64: `${base}/Restura-Setup-${version}.exe`,
    portableX64: `${base}/Restura-${version}.exe`,
  };
}

/** @param {string} url */
async function sha256Of(url) {
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok || !res.body) throw new Error(`download failed (${res.status}): ${url}`);
  const hash = createHash('sha256');
  for await (const chunk of res.body) hash.update(chunk);
  return hash.digest('hex');
}

/**
 * @param {string} version
 * @param {{ dmgArm64: string, nsisX64: string, portableX64: string }} sha
 * @returns {Record<string, string>} file path (relative to packaging/) → contents
 */
export function renderManifests(version, sha) {
  const urls = releaseAssets(version);
  const cask = `cask "restura" do
  version "${version}"
  sha256 "${sha.dmgArm64}"

  url "https://github.com/${REPO}/releases/download/v#{version}/Restura-#{version}-arm64.dmg",
      verified: "github.com/${REPO}/"
  name "Restura"
  desc "Local-first API client for HTTP, GraphQL, gRPC, WebSocket, Kafka, MQTT and MCP"
  homepage "https://restura.dev/"

  livecheck do
    url :url
    strategy :github_latest
  end

  auto_updates true
  depends_on arch: :arm64
  depends_on macos: ">= :monterey"

  app "Restura.app"

  zap trash: [
    "~/Library/Application Support/Restura",
    "~/Library/Logs/Restura",
    "~/Library/Preferences/com.dipjyotimetia.restura.plist",
    "~/Library/Saved Application State/com.dipjyotimetia.restura.savedState",
  ]
end
`;

  // Written by hand rather than JSON.stringify, so the file is already in the
  // shape Biome's JSON formatter keeps (short arrays on one line).
  const scoop = `{
  "version": "${version}",
  "description": "Local-first API client for HTTP, GraphQL, gRPC, WebSocket, Kafka, MQTT and MCP",
  "homepage": "https://restura.dev/",
  "license": "MIT",
  "architecture": {
    "64bit": {
      "url": "${urls.portableX64}#/Restura.exe",
      "hash": "${sha.portableX64}"
    }
  },
  "shortcuts": [["Restura.exe", "Restura"]],
  "checkver": {
    "github": "https://github.com/${REPO}"
  },
  "autoupdate": {
    "architecture": {
      "64bit": {
        "url": "https://github.com/${REPO}/releases/download/v$version/Restura-$version.exe#/Restura.exe"
      }
    }
  }
}
`;

  const id = 'dipjyotimetia.Restura';
  /** @param {string} type */
  const header = (type) =>
    `# yaml-language-server: $schema=https://aka.ms/winget-manifest.${type}.1.9.0.schema.json\n`;
  const wingetVersion = `${header('version')}PackageIdentifier: ${id}
PackageVersion: ${version}
DefaultLocale: en-US
ManifestType: version
ManifestVersion: 1.9.0
`;
  const wingetInstaller = `${header('installer')}PackageIdentifier: ${id}
PackageVersion: ${version}
InstallerType: nullsoft
InstallModes:
  - interactive
  - silent
  - silentWithProgress
UpgradeBehavior: install
Installers:
  - Architecture: x64
    InstallerUrl: ${urls.nsisX64}
    InstallerSha256: ${sha.nsisX64.toUpperCase()}
ManifestType: installer
ManifestVersion: 1.9.0
`;
  const wingetLocale = `${header('defaultLocale')}PackageIdentifier: ${id}
PackageVersion: ${version}
PackageLocale: en-US
Publisher: dipjyotimetia
PublisherUrl: https://github.com/dipjyotimetia
PublisherSupportUrl: https://github.com/${REPO}/issues
PackageName: Restura
PackageUrl: https://restura.dev/
License: MIT
LicenseUrl: https://github.com/${REPO}/blob/main/LICENSE
ShortDescription: Local-first API client for HTTP, GraphQL, gRPC, WebSocket, Kafka, MQTT and MCP.
Description: |-
  Restura is an open-source, local-first API client. One window covers HTTP, GraphQL, gRPC,
  WebSocket, Socket.IO, SSE, Kafka, MQTT and MCP, with no account and no hosted sync. The
  desktop app can also act as an MCP server, so coding agents can run your collections with
  your approval.
Tags:
  - api
  - api-client
  - graphql
  - grpc
  - http
  - kafka
  - mcp
  - mqtt
  - rest
  - websocket
ReleaseNotesUrl: https://github.com/${REPO}/releases/tag/v${version}
ManifestType: defaultLocale
ManifestVersion: 1.9.0
`;

  const wingetDir = `winget/manifests/d/dipjyotimetia/Restura/${version}`;
  return {
    'homebrew/restura.rb': cask,
    'scoop/restura.json': scoop,
    [`${wingetDir}/${id}.yaml`]: wingetVersion,
    [`${wingetDir}/${id}.installer.yaml`]: wingetInstaller,
    [`${wingetDir}/${id}.locale.en-US.yaml`]: wingetLocale,
  };
}

async function main() {
  const version = process.argv[2]?.replace(/^v/, '');
  if (!version || !/^\d+\.\d+\.\d+$/.test(version)) {
    process.stderr.write('usage: node scripts/packaging/update-manifests.mjs <version>\n');
    process.exitCode = 2;
    return;
  }
  const urls = releaseAssets(version);
  process.stdout.write(`Hashing release assets for v${version}...\n`);
  const [dmgArm64, nsisX64, portableX64] = await Promise.all([
    sha256Of(urls.dmgArm64),
    sha256Of(urls.nsisX64),
    sha256Of(urls.portableX64),
  ]);
  const files = renderManifests(version, { dmgArm64, nsisX64, portableX64 });
  for (const [rel, contents] of Object.entries(files)) {
    const file = path.join(OUT, rel);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, contents);
    process.stdout.write(`  wrote packaging/${rel}\n`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
