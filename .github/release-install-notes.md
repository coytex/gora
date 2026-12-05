## Installing

Verify a download against `SHA256SUMS` (`shasum -a 256 -c SHA256SUMS --ignore-missing`).

These builds are **not code-signed by a paid certificate** (the project has no Apple Developer ID or Windows
certificate yet), so your system shows a warning the first time. The source is public and the installers are built by the
[Release workflow](https://github.com/coytex/gora/actions/workflows/release.yml) from the tagged commit, so you can check or rebuild them yourself.

**macOS** (`Gora-<version>-mac-arm64.dmg` for Apple Silicon, `-mac-x64.dmg` for Intel). Open the dmg, drag Gora to
Applications. The first launch says Gora "cannot be opened because it is from an unidentified developer" or "is damaged".
It is not damaged; macOS quarantines unsigned downloads. Either:
1. Control-click (right-click) Gora in Applications, choose **Open**, then **Open** again; or on macOS 15 and newer, try
   to open it once, then System Settings, Privacy & Security, scroll to the message about Gora and click **Open Anyway**; or
2. in Terminal: `xattr -dr com.apple.quarantine /Applications/Gora.app`

You only do this once per download.

**Windows** (`Gora-Setup-<version>-win-x64.exe`, or the portable `.exe`). Windows SmartScreen shows "Windows protected
your PC". Click **More info**, then **Run anyway**. SmartScreen warns about every new or unsigned program; the warning
is about the missing publisher signature, not about a detected problem.

**Linux** (`.AppImage`, `.deb`). `chmod +x Gora-*.AppImage && ./Gora-*.AppImage`, or `sudo apt install ./Gora-*.deb`.

**Server.** The headless server is the Docker image `ghcr.io/coytex/gora-server` (this tag and `latest`); see the README.
The Android app is not part of this release yet.
