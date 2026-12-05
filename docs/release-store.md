# Release store and update server

Updates for the desktop apps and the Android app are published to the Gora
server and downloaded from it through the same authenticated connection the
apps already use. Nothing here installs anything; clients do (separate work).

## Layout (on the server host)

    /srv/gora/profile/releases/            GORA_RELEASES_DIR, the container's <profile>/releases
      release.pub                          public key the server verifies with
      <product>/<channel>/latest.json      what clients are offered (rollback moves it)
      <product>/<channel>/<version>-<build>/  artifact, SHA256, manifest.json, manifest.sig

Products: desktop-mac-arm64, desktop-mac-x64, desktop-win-x64, desktop-linux-x64,
android-arm64. Channels: stable (default), beta. The server reads the store on
every call: publishing needs no restart or deploy. The profile directory is
already mounted into gora-server.

## Keys

`scripts/release/gora-release.sh keygen` creates `/root/.gora-release/ed25519`
(PKCS8 PEM, 0600, never printed) and `ed25519.pub` (raw base64). The public
key is pinned in `src/shared/release-key.ts` (desktop and server; `release-pubkey.ts` exposes it to the updater)
and in the Android build (`android/release-config/update-ed25519.pub`); `scripts/release/check-pinned-key.mjs`
compares them before a desktop publish. Keep it
apart from the Mac code-signing identity and the mobile enrollment key.
Publishing installs the public key as `release.pub`; a different key is refused
without `--rotate-key`.

## Publish

    node scripts/release/build-cli.mjs            # once per checkout (bundles server-dist/gora-release.cjs)
    scripts/release/gora-release.sh publish --product android-arm64 --channel beta \
      --version 2.0.0-beta.39 --build 2000040 --min-server 0.0.114 \
      --artifact /srv/gora/releases/gora-mobile/2.0.0-beta.39/gora-mobile.apk \
      --notes-ru "..." --notes-en "..." --commit abc1234

`build` orders releases inside one version (Android: versionCode; desktop: a
build sequence, since package.json stays 0.0.114). A release must be newer than
the channel's newest unless `--force-rollback`; versions are immutable. Other
commands: `list`, `set-latest`, `prune`. The newest 5 per product/channel are
kept, plus the pointer target (`--keep N`).

## Protocol for clients

- `updates.latest({product, channel?, currentVersion?, currentBuild?})` (tRPC, any
  paired device) returns `status` (available, up-to-date, blocked, none,
  unavailable) and, with a release, `manifestText` (exact signed bytes),
  `signature` (base64 Ed25519, 64 bytes) and the paths to download.
- Verify the signature over the UTF-8 bytes of `manifestText` with a pinned
  key, then GET `artifactPath` (`/updates/<product>/<channel>/<version>-<build>/<file>`,
  device bearer token, Range for resume) and check `sha256` and `size`. Never
  downgrade.
- `minServerVersion`/`maxServerVersion` are checked by the server against its
  own version; incompatible releases are not offered (`blocked`).
- `updates.channel` / `updates.setChannel` (owner only) set the default channel.
