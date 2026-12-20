# Package-manager manifests

Manifests for installing the Restura desktop app with the package managers people already use. Nothing here is published automatically: each one goes live only when it is submitted to that package manager and accepted.

| Package manager | File | Installs | How to publish |
| --- | --- | --- | --- |
| Homebrew (macOS) | [`homebrew/restura.rb`](homebrew/restura.rb) | The Apple Silicon DMG | Open a PR to [Homebrew/homebrew-cask](https://github.com/Homebrew/homebrew-cask) adding `Casks/r/restura.rb`, or serve it from your own tap (`dipjyotimetia/homebrew-tap`) |
| Scoop (Windows) | [`scoop/restura.json`](scoop/restura.json) | The portable x64 build | Open a PR to [ScoopInstaller/Extras](https://github.com/ScoopInstaller/Extras) adding `bucket/restura.json`, or host your own bucket |
| winget (Windows) | [`winget/manifests/…`](winget/manifests) | The NSIS x64 installer | Open a PR to [microsoft/winget-pkgs](https://github.com/microsoft/winget-pkgs) with the version folder, or run `wingetcreate submit` on it |

Once accepted, the install commands are:

```bash
brew install --cask restura
scoop bucket add extras && scoop install restura
winget install dipjyotimetia.Restura
```

Add these to the README and the docs' Install page only after the submissions are merged.

## Updating for a new release

After a release's assets are on GitHub, regenerate every manifest with the new version and the SHA-256 of each asset:

```bash
npm run packaging:manifests -- 1.28.0
```

The script downloads the DMG, the NSIS installer and the portable build for that tag, hashes them, and rewrites the files here. Homebrew's `livecheck` and Scoop's `autoupdate` blocks let those projects' bots pick up later versions on their own once the first submission is merged; winget needs a new version folder per release (`wingetcreate update` can do it).

## Notes

- **macOS is Apple Silicon only.** `electron-builder.json` builds the DMG for `arm64` only, so the cask declares `depends_on arch: :arm64`. `scripts/__tests__/packaging-manifests.test.mjs` fails if an Intel build is added without updating the cask.
- **Linux** already ships an AppImage, a `.deb` and an `.rpm` on every release. A Flathub listing needs its own manifest repository and isn't included here.
- **Windows signing.** winget and Scoop accept unsigned installers, but SmartScreen warns on them. See `docs/DISTRIBUTION.md` for code-signing setup.
