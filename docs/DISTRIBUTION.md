# Restura - Distribution Guide

This guide explains how to build, sign, and distribute the Restura Electron app.
For the end-to-end maintainer release path (versioning, retry, rollback,
checklists), see the [operations runbook](./RUNBOOK.md).

## Overview

The app supports distribution on:

- **macOS**: DMG installer and ZIP updater archive (arm64)
- **Windows**: NSIS installer and portable executable (x64)
- **Linux**: AppImage, DEB, and RPM packages (x64)

## Prerequisites

### Required Software

- Node.js 24.18.0 (`.nvmrc`; `npm ci` refuses any other version)
- npm 12.1.0
- Git

### Platform-Specific Requirements

**macOS:**

- Xcode Command Line Tools
- Apple Developer Account (for signing/notarization)

**Windows:**

- Windows SDK
- Code Signing Certificate (optional but recommended)

**Linux:**

- dpkg-deb (for DEB builds)
- rpm-build (for RPM builds)

## Local Development

### Quick Start

```bash
# Install dependencies
npm ci

# Run in development mode
npm run electron:dev

# Build for current platform
npm run electron:dist
```

### Build Commands

| Command                       | Description                              |
| ----------------------------- | ---------------------------------------- |
| `npm run electron:dev`        | Vite plus one Electron launch. The renderer hot-reloads; the main process is compiled once |
| `npm run electron:dist`       | Installer for the OS you are on (`electron-builder` with no platform flag) |
| `npm run electron:dist:mac`   | Build for macOS only                     |
| `npm run electron:dist:win`   | Build for Windows only                   |
| `npm run electron:dist:linux` | Build for Linux only                     |
| `npm run electron:pack`       | Build unpacked app (for testing)         |

## Code Signing Setup

### macOS Code Signing

1. **Get an Apple Developer Certificate**
   - Sign up for [Apple Developer Program](https://developer.apple.com/programs/)
   - Create a "Developer ID Application" certificate in Xcode

2. **Export Certificate**

   ```bash
   # Export from Keychain as .p12 file
   # Base64 encode for GitHub secrets
   base64 -i certificate.p12 | pbcopy
   ```

3. **Configure GitHub Secrets**
   - `CSC_LINK`: Base64-encoded `.p12` certificate
   - `CSC_KEY_PASSWORD`: Password used when exporting the `.p12`

Before exporting, expand the certificate in Keychain Access and confirm its
private key is nested beneath it. A certificate without the matching private
key is not a usable signing identity.

### macOS Notarization

Apple requires notarization for apps distributed outside the App Store.

1. **Create App-Specific Password**
   - Go to [Apple ID](https://appleid.apple.com/)
   - Generate an app-specific password

2. **Get Team ID**
   - Find in [Apple Developer Portal](https://developer.apple.com/account/#/membership/)

3. **Configure GitHub Secrets**
   - `APPLE_ID`: Your Apple ID email
   - `APPLE_APP_SPECIFIC_PASSWORD`: Generated app-specific password
   - `APPLE_TEAM_ID`: Your team ID

### Windows Code Signing

1. **Purchase a Code Signing Certificate**
   - Options: DigiCert, Sectigo, GlobalSign
   - EV certificates provide SmartScreen reputation

2. **Export Certificate**

   ```bash
   # Export as .pfx/.p12 file
   # Base64 encode for GitHub secrets
   base64 -i certificate.pfx | pbcopy
   ```

3. **Configure GitHub Secrets** (names electron-builder and `release-desktop.yml` read)
   - `WIN_CSC_LINK`: Base64-encoded .pfx / .p12 certificate
   - `WIN_CSC_KEY_PASSWORD`: Certificate password

## CI/CD Pipeline

### Automated Releases

The GitHub Actions workflow (`.github/workflows/release.yml`) prepares a
version-only release PR, merges it through the release App's constrained
bypass, creates a draft, and builds the macOS, Windows, and Linux packages from
that exact merged candidate. A stable release becomes public only after every
required downstream job succeeds.

### Triggering a Release

Run **Actions → Release → Run workflow** on `main`, or:

```bash
gh workflow run release.yml --ref main -f release_bump=patch
```

Do not create or push the stable tag manually; the workflow owns versioning,
tag creation, draft creation, package publication, and final promotion.

### Release Workflow Steps

1. **Build Matrix**
   - Runs on macOS, Windows, and Ubuntu runners
   - Builds for all architectures in parallel

2. **Code Signing**
   - Imports certificates from secrets
   - Requires the stable macOS app to match the configured Developer ID team,
     bundle identifier, and hardened-runtime policy

3. **Artifact Upload**
   - Uploads installers, manifests, and blockmaps
   - Preserves for release creation

4. **Packaged Artifact Verification**
   - Re-extracts the exact macOS updater ZIP
   - Re-verifies its signature and notarization ticket
5. **Release Creation**
   - Keeps the release in draft until package, metadata, and downstream gates pass
   - Attaches all artifacts and generated release notes
6. **Release-notes feed**
   - After the release is public, `release-feed.yml` rebuilds
     `https://restura-releases.pages.dev/releases.json` (its own Cloudflare Pages
     project, `restura-releases`) from the published Releases list, stable and beta
   - The app's release-notes panel reads that file first and only falls back to the
     anonymous GitHub API (60 requests/hour/IP) if it is unreachable
   - A failed feed job never blocks a release: re-run it, or dispatch
     "Release feed" from the Actions tab to rebuild/backfill

## GitHub Secrets Configuration

Add these secrets in Repository Settings → Secrets → Actions:

### Required Secrets

```
GITHUB_TOKEN          # Automatically provided
```

### macOS Signing (Required for Stable Releases)

```
CSC_LINK                      # Base64 .p12 certificate
CSC_KEY_PASSWORD              # .p12 export password
```

### macOS Notarization (Required for Stable Releases)

```
APPLE_ID                      # Apple ID email
APPLE_APP_SPECIFIC_PASSWORD   # App-specific password
APPLE_TEAM_ID                 # Team ID
```

### Windows Signing (Optional)

```
WIN_CSC_LINK                  # Base64 .pfx certificate
WIN_CSC_KEY_PASSWORD          # .pfx password
```

## Auto-Updates

The app includes automatic update functionality via `electron-updater`.

### How It Works

1. **Startup Check**: App checks GitHub Releases 3 seconds after launch, then every 6 hours while it remains open
2. **Download**: New version downloads in the background
3. **Validation**: macOS native Squirrel verifies the downloaded app signature
4. **Ready**: `Restart and install` appears only after native validation succeeds
5. **Installation**: The app restarts, installs the update, and relaunches

Download, validation, and installation failures remain visible with **Check again**
and **Download from GitHub** actions. Automatic background check failures stay quiet.

### Update Server

Updates are served from GitHub Releases. The `publish` configuration in `electron-builder.json`:

```json
{
  "publish": {
    "provider": "github",
    "owner": "dipjyotimetia",
    "repo": "restura",
    "releaseType": "release"
  }
}
```

### Manual Update Check

Users can trigger manual update checks via the app menu or by using the IPC channel `app:checkForUpdates`.

### Release notes in the app

Settings → **Updates** includes the published GitHub release history. It is
loaded only when that section opens, cached for the current app session, and
can be refreshed manually. Web and self-hosted users see stable releases;
Electron users on the beta update channel also see prereleases.

Stable releases publish `latest*.yml` updater manifests; beta releases publish
the matching `beta*.yml` manifests. The release workflow validates all Windows,
macOS, and Linux manifests against the tag before the GitHub release is made public.

## Publishing a Release

### Step-by-Step

1. Confirm `main` and required CI gates are green.
2. Dispatch `.github/workflows/release.yml` with the intended version bump.
3. Monitor the run. It bumps the version on `main`, builds, then publishes.
4. Confirm the macOS log shows Developer ID signing and packaged ZIP
   verification rather than a signing skip.
5. Verify public `latest*.yml` filenames, versions, sizes, and SHA-512 values
   against the downloaded public assets.
6. Install the previous desktop version and verify download → validation →
   restart → install → relaunch into the new version.

Published updater assets are immutable. If a public build is broken, do not
replace assets or manifests under that version; ship and verify a new patch.

## Troubleshooting

### macOS Issues

**"App is damaged and can't be opened"**

- Do not bypass Gatekeeper or strip quarantine attributes from a release
  artifact. Verify the artifact first:

  ```bash
  codesign --verify --deep --strict --verbose=2 /Applications/Restura.app
  spctl -a -vvv -t install /Applications/Restura.app
  ```

- `security find-identity -v -p codesigning` must list a valid `Developer ID
Application` identity before a local signed build. If it lists zero, recreate
  the certificate in Xcode or import a `.p12` that includes its matching private
  key.
- Stable builds fail closed unless the app is signed by the expected Developer
  ID team with the expected bundle identifier and hardened runtime. The release
  job repeats that check against the exact updater ZIP and validates the app's
  notarization ticket before the draft can become public.

**Notarization Fails**

- Check Apple ID credentials
- Verify team ID is correct
- Ensure hardened runtime is enabled

### Windows Issues

**SmartScreen Warning**

- Certificate not recognized
- EV certificate builds reputation over time
- Users can click "More info" → "Run anyway"

**Installation Blocked**

- Group policy restrictions
- Antivirus interference
- Try running as administrator

### Linux Issues

**AppImage Won't Run**

- Missing execute permission: `chmod +x *.AppImage`
- Missing FUSE: `sudo apt install fuse`

**DEB Dependencies**

- Missing libraries: `sudo apt --fix-broken install`

## Security Best Practices

1. **Never commit certificates** to the repository
2. **Use GitHub Secrets** for all sensitive data
3. **Enable hardened runtime** on macOS
4. **Sign all releases** for production distribution
5. **Use HTTPS** for update server
6. **Verify signatures** in auto-updater

## Monitoring and Analytics

Restura's telemetry is deliberately minimal and privacy-preserving (see [ADR-0027](adr/0027-telemetry-and-privacy-preserving-usage-analytics.md)):

- **Sentry** (desktop): opt-out crash & error reporting plus Release Health sessions (active installs, crash-free rate, version adoption) — the one usage signal, with no IP and a random install ID that errors never carry ([ADR-0040](adr/0040-random-install-id-for-release-health.md)). No performance tracing — a span could leak a proxied request URL.
- **Web**: no application-level analytics. Request volume for the hosted proxy is already visible in Cloudflare's built-in Worker dashboard (`observability.enabled`); we record nothing ourselves, and the self-hosted server collects nothing.

Do **not** add behavioural-analytics SDKs (Countly, Matomo, Google Analytics, and the like) or per-request app instrumentation — per-user tracking and behavioural profiling are explicitly out of scope for Restura's privacy posture.

## Support

For distribution issues:

- Check [Electron Builder Docs](https://www.electron.build/)
- Review [GitHub Actions Logs](https://github.com/dipjyotimetia/restura/actions)
- Open an issue with build logs

## License

This project is licensed under the MIT License.
