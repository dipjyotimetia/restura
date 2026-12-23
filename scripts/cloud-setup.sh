#!/bin/bash
# Setup script for Claude Code cloud sessions (claude.ai/code and project threads).
#
# The cloud image puts Node 22 (/opt/node22/bin) first on PATH. Restura pins
# Node in .nvmrc and npm exactly in package.json "packageManager" (engine-strict),
# so without this `npm ci`, verify:changed and vitest fail in a cloud session.
# Needs nodejs.org reachable (the tarball and SHASUMS256.txt come from there).
#
# The environment's setup script calls it (it runs as root, from the folder that
# holds the repository checkouts, before Claude starts):
#
#   if [ -f restura/scripts/cloud-setup.sh ]; then bash restura/scripts/cloud-setup.sh; fi
#
# Idempotent: a second run only re-checks versions and re-runs `npm ci`.
# Installs run with --ignore-scripts, like CI (supply-chain hardening, #1292).
set -euo pipefail

REPO=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
NODE=$(tr -d ' v\n' < "$REPO/.nvmrc")
NPM=$(sed -n 's/.*"packageManager": *"npm@\([0-9.]*\)".*/\1/p' "$REPO/package.json")
[ -n "$NODE" ] && [ -n "$NPM" ] || { echo "cloud-setup: cannot read toolchain pins" >&2; exit 1; }

case "$(uname -m)" in
  x86_64) ARCH=x64 ;;
  aarch64 | arm64) ARCH=arm64 ;;
  *) echo "cloud-setup: unsupported arch $(uname -m)" >&2; exit 1 ;;
esac
DIR=/opt/node-v$NODE-linux-$ARCH

if [ ! -x "$DIR/bin/node" ]; then
  # Temp dir on the same filesystem as $DIR, so the final mv is an atomic rename.
  tmp=$(mktemp -d /opt/.node-setup.XXXXXX)
  trap 'rm -rf "$tmp"' EXIT
  tarball=node-v$NODE-linux-$ARCH.tar.xz
  curl -fsSL -o "$tmp/$tarball" "https://nodejs.org/dist/v$NODE/$tarball"
  curl -fsSL -o "$tmp/SHASUMS256.txt" "https://nodejs.org/dist/v$NODE/SHASUMS256.txt"
  (cd "$tmp" && grep " $tarball\$" SHASUMS256.txt | sha256sum -c -)
  # Extract, then rename into place, so an interrupted run never leaves a
  # half-extracted Node that the check above would take as installed.
  tar -xJf "$tmp/$tarball" -C "$tmp"
  rm -rf "$DIR"
  mv "$tmp/node-v$NODE-linux-$ARCH" "$DIR"
  rm -rf "$tmp"
fi

# The image puts /opt/node22/bin first on PATH, next to its global tools
# (claude, playwright, pnpm, …). Repoint only node/npm/npx/corepack there; the
# image's own binary is kept as node.image. Other tools keep working.
IMG=/opt/node22/bin
if [ -d "$IMG" ]; then
  if [ -f "$IMG/node" ] && [ ! -L "$IMG/node" ]; then mv "$IMG/node" "$IMG/node.image"; fi
  for b in node npm npx corepack; do ln -sfn "$DIR/bin/$b" "$IMG/$b"; done
fi
export PATH=$DIR/bin:$PATH

# Swap the npm bundled with Node for the pinned one, checked against the hash
# below. Update the hash with the packageManager pin:
#   npm view npm@<version> dist.integrity
NPM_INTEGRITY='12.1.0 sha512-Fyhu62pNx70YCs/5+dEmJQTFVmSKwvo5CA0qvBkGDRpob42MJ6G2RQ2tdxeKM4nYnIZDqkYAxEgqtoejn9QGtQ=='
if [ "$(npm -v)" != "$NPM" ]; then
  [ "${NPM_INTEGRITY%% *}" = "$NPM" ] || { echo "cloud-setup: NPM_INTEGRITY is not for npm $NPM" >&2; exit 1; }
  tmp=$(mktemp -d /opt/.node-setup.XXXXXX)
  trap 'rm -rf "$tmp"' EXIT
  curl -fsSL -o "$tmp/npm.tgz" "https://registry.npmjs.org/npm/-/npm-$NPM.tgz"
  got=sha512-$(openssl dgst -sha512 -binary "$tmp/npm.tgz" | base64 -w0)
  [ "$got" = "${NPM_INTEGRITY#* }" ] || { echo "cloud-setup: npm $NPM checksum mismatch" >&2; exit 1; }
  mkdir "$tmp/npm"
  tar -xzf "$tmp/npm.tgz" -C "$tmp/npm" --strip-components=1
  rm -rf "$DIR/lib/node_modules/npm"
  mv "$tmp/npm" "$DIR/lib/node_modules/npm"
  rm -rf "$tmp"
fi
(cd "$REPO" && npm ci --ignore-scripts)
echo "cloud-setup: node $(node -v), npm $(npm -v), dependencies installed"
