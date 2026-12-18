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

[ "$(npm -v)" = "$NPM" ] || npm install -g "npm@$NPM"
(cd "$REPO" && npm ci --ignore-scripts)
echo "cloud-setup: node $(node -v), npm $(npm -v), dependencies installed"
