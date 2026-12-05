# Desktop auto-update

Releases live on the Gora server; the app asks its server, downloads from it and installs. No third-party update host. The server half (release store, signed manifests, `updates.latest`, `/updates` download, the `gora-release` CLI) is documented in `release-store.md`; this is the desktop client and its release flow. There is exactly one contract, the server's.

## Contract (what the desktop relies on)

| Thing | Value |
| --- | --- |
| Store | `<profile>/releases/<product>/<channel>/<release dir>/` with the artifact, `manifest.json`, `manifest.sig`, `SHA256` |
| Manifest | `src/main/lib/updates/manifest.ts`: field `artifact`, strict (unknown fields are refused, on the desktop too), ordering is (version, build) |
| Ask | `updates.latest({ product, channel?, currentVersion, currentBuild })`. The desktop omits `channel` so the server's default channel applies (owner setting); Settings, About can pin `stable` or `beta` instead |
| Answer | `{ status, channel, serverVersion, release?: { manifestText, signature, artifactPath, ... } }`; the desktop reads only those fields, verifies `signature` over the UTF-8 bytes of `manifestText` with the pinned key, then trusts nothing the server said that the signed manifest does not repeat |
| Download | `GET artifactPath` (`/updates/<product>/<channel>/<version>-<build>/<artifact>`, device token, Range for resume). The desktop does not build the URL: it takes `artifactPath` and requires it to be exactly the signed product, channel, `<version>-<build>` and artifact name |
| Pinned key | `RELEASE_PUBLIC_KEY_BASE64` in `src/shared/release-key.ts`, the one place the key is written (the server trusts it too; `release-pubkey.ts` only exposes it as the list the updater uses). It is the public half of `/root/.gora-release/ed25519`; Gora Mobile pins the same bytes (`android/release-config/update-ed25519.pub`). No key pinned means every release is refused |
| Server range | the desktop checks the signed `minServerVersion`/`maxServerVersion` against the server's `serverVersion` itself; the server's `blocked` status is not the only gate |

Products: `desktop-mac-arm64`, `desktop-mac-x64`, `desktop-win-x64`, `desktop-linux-x64` (and `android-arm64`, same store and contract).

## Release flow (one value names the build)

`package.json` stays 0.0.114, so ordering inside a version is the **build number**: unix seconds at build time, one value used everywhere. The store keys a release by `<version>-<build>`, so any number of builds of 0.0.114 coexist. `scripts/release/desktop-release.sh` runs the whole flow; each step prints what it runs and `--dry-run` only prints.

```sh
# 1. on the owner's Mac (signing stays there: scripts/sign-mac-local.sh, the local identity)
scripts/release/desktop-release.sh build [--arch arm64]
#    = GORA_BUILD_NUMBER=$(node scripts/release/build-number.mjs); GORA_RELEASE_BUILD=1 npm run build   (refuses without a number; bakes it and
#      gora-build-marker=<version>+<build> into the main bundle) -> electron-builder --mac --dir -> sign-mac-local.sh -> ditto zip
#      (keeps the signature) -> verify-desktop-artifact.mjs; writes release-out/<version>-<build>/{Gora-<ver>-mac-arm64.zip,release.env}
# 2. copy to the server
scripts/release/desktop-release.sh upload --out release-out/<version>-<build> --host root@<server>
# 3. on the server (the release key is root-only there)
scripts/release/desktop-release.sh publish --zip /srv/gora/releases-incoming/Gora-0.0.114-mac-arm64.zip --version 0.0.114 --build <N> \
  --channel beta --notes-ru "..." --notes-en "..."
#    = check-pinned-key.mjs (the signing key must be the key the apps pin; add --mobile-pub <file> to compare the phone's pin too)
#      -> verify-desktop-artifact.mjs (the artifact really contains build N) -> gora-release.sh publish (min-server defaults to the version)
```

`verify-desktop-artifact.mjs` reads the marker back out of the artifact (a zip's `Contents/Resources/app.asar`, read directly, or a file given with `--asar`) and refuses a mismatch or a missing marker, so a wrong `--build` cannot produce a release that blocks itself. A build made without a number is build 0 and takes any release. `publish` works on a host without node (it falls back to a node container, like `gora-release.sh`) and needs no restart or deploy: the server reads the store per request.

**Channel: check it before you publish.** `desktop-release.sh publish` defaults to `--channel beta` and says which channel it uses and why. Desktops that follow the server's default channel see only the channel the server is set to (`updates.channel`, **stable** until the owner changes it), so a release published to `beta` is invisible to them («no-releases») until the owner sets the server channel to beta or pins beta in Settings, About. The script cannot read that setting; it warns whenever the target channel differs from `GORA_SERVER_CHANNEL` (default `stable`). Say `--channel stable` to publish for everyone, or export `GORA_SERVER_CHANNEL=beta` when the server really follows beta. The phone hook picks the channel from its versionName (a beta versionName goes to beta), so the same applies to it.

Promote a beta by publishing the same build to `stable`; the default channel the app follows is the server setting `updates.channel` (Settings can pin one).

**The publish CLI is not trusted with the store.** The release store is in the server's profile, writable by the server's unprivileged user, while the CLI is run as root. So `gora-release` reads the key and opens the artifact first and then permanently becomes the owner of the store directory (groups cleared, gid, uid; it checks root cannot be regained). Everything inside the store is checked with `lstat` (a symlink or non-directory anywhere under the root is refused, files are created with `O_EXCL`, nothing is `chown`ed), the store root itself may not be a symlink, and a store owned by root is used as root only while every directory in it is root's. The key directory is mounted read-only into the docker fallback. A missing store is created for the owner of its parent, not for root.

**Rolling back (honest version).** `gora-release.sh set-latest` only moves the pointer, so devices that have not updated yet are no longer offered the bad release. Clients never downgrade, so a device that already installed it keeps it: publish a **higher** build with the fix. The CLI says so when you run it. A build that fails on the device is caught by the layers below and is rolled back by that device itself.

## Artifacts

- macOS: zip of the signed `Gora.app` made with `ditto -c -k --keepParent Gora.app Gora-<ver>-mac-arm64.zip` (keeps the signature). The app extracts it, runs `codesign --verify --deep --strict` and requires the same identifier, Team ID and designated requirement as the running app before it stages it. The helper repeats the signature and designated-requirement check right before the swap.
- Linux: the AppImage itself (only AppImage installs update themselves; a `.deb` does not).
- Windows: the NSIS installer, run with `/S`.

A Mac app signed with a local identity (for example «Gora Local Code Signing») has the designated requirement `identifier "<bundle id>" and certificate root = H"<certificate hash>"`: a certificate requirement, stable across builds, so the comparison works. An ad-hoc signed app has a cdhash requirement that changes every build; the app refuses to update from such an install with an explicit reason.

## What the app does

1. 30 s after start, every 6 h, and when the server connection comes up: `updates.latest`, verify signature, compare, refuse downgrades, other products/channels, and builds outside the server's supported range.
2. Download in the background to `<userData>/updates/staging` with Range resume, verify size and sha256, then the platform checks. One staged build at a time; disk space is checked first.
3. A quiet titlebar button «Обновление готово — Перезапустить» appears. Install happens on «Перезапустить», or on quit (setting, on by default; no relaunch after a quit).
4. A detached helper waits for the app to exit, renames the new app in beside the installed one, moves the installed one to a hidden rollback copy in the same directory (atomic renames; restores on any failure), and relaunches.

## Safety net for a new build

**Before the swap: a self-test of the staged app.** The helper starts the staged build once with `GORA_UPDATE_SELFTEST=<userData>/updates/selftest.handshake` (macOS: the executable named in `Info.plist`, Linux: the AppImage). A build that gets through loading its main bundle (asar readable, native modules load, the runtime starts) writes `gora-selftest ok <version>+<build>` at app ready and exits at once, without a window, the single-instance lock, the database, the server connection, the keychain, and without counting as a start for the boot guard. The helper waits up to 40 s for exactly that text; on a timeout, a crash, a wrong answer, or a missing executable it **does not swap**: the installed app stays in place and is relaunched, the reason goes to the reason file, and the next start blocks that build (`self-test failed: ...` in Settings, About). This is what protects «install on quit», where nobody watches the next launch, and a build that cannot start at all. It does not prove the UI works, that is what the layers below are for. Windows has no self-test (the installer overwrites in place).

Health of a just-installed build is: the main window loaded, then the build ran 20 s without its renderer dying. Whether the server is reachable is **not** part of it (offline laptop, server restarting during a deploy and VPN down are not the build's fault), and a build is never blocked for connectivity.

Three layers, because a build can die at different points:

1. **The helper** (macOS and Linux, install with relaunch, i.e. «Перезапустить»). After relaunching it keeps watching the new process. It swaps back, kills a hung build, writes the reason and relaunches the old app when: the new process exits before the install settles (`install-pending.json` still there), the app never recorded a start within 45 s (broken asar, native module that does not load, crash at import), or the install is still unconfirmed after 5 min. A normal quit before confirmation (marker file) is left to layer 2. This covers a build that dies before any updater code runs.
2. **The boot guard** (`src/main/updater/boot.ts`, the first import of the main entry). It counts each start of an unconfirmed build in `install-pending.json` and swaps back at the third start without confirmation. A clean quit gives the start back, so opening and closing the app quickly does not use up the attempts. This also covers «install on quit», where nobody watches the next launch.
3. **The updater** (in the running build): rolls back when the window does not load within 90 s or the renderer dies before the build is confirmed.

Rolled-back builds are never offered again (`blockedBuilds`), with the reason in Settings, About. «Откатить на прошлую версию» does the same swap on demand. Not covered: a build that starts, answers the self-test and then misbehaves only in a way that neither kills the renderer nor stops the window loading (a logic bug). That is for the owner's «Откатить на прошлую версию».

Events go to main.log with the `[updater]` prefix; the helper logs to `<userData>/updates/helper.log`.

## Known limits

- macOS re-signing changes the cdhash with every update, so the owner gets the «Gora Safe Storage» Keychain prompt once per update until the app is signed with a Team ID identity. The designated requirement is stable, so TCC grants survive.
- Windows: the installer overwrites in place, so there is no rollback or watch; builds are unsigned (SmartScreen). Not tested on a real Windows machine.
- Linux: no packaged build exists yet to test against; the helper is tested with real file moves and real processes.
- The first release must be installed by hand (the manual repack flow); after that updates flow through the server.
- Server-side `set-latest` only moves the pointer. Clients never downgrade, so it cannot pull a bad release back from a device that already took it; that needs a new, higher build.
- A desktop release whose signed `minServerVersion` is newer than the server shows «Нужно сначала обновить сервер» in Settings, About (and is not downloaded); it is never hidden.
- The release private key exists only on the server (`/root/.gora-release/ed25519`, root, 0600). There is no offline copy: losing the server disk means shipping a new build with a new pinned key by hand. An offline backup is the owner's call.
- The server hashes every file it serves once per (path, size, mtime, inode) and answers 404 for an artifact whose bytes no longer match the signed manifest, so a process of the server's own user cannot make every client download and refuse a corrupted file. It can still delete or replace a release (it owns the store): that is a denial of service, never a compromise, because clients verify the signature and the hash themselves.
- When the app quits the install is waiting for (the before-quit handler cancelled it, a document could not be saved, or nothing quit within 130 s) the updater drops the install, stops the helper, puts the staged build and the previous rollback record back and keeps working; that build is not blocked. Only a failed self-test, a bundle the helper refused after inspection (signature, identifier, Team ID, designated requirement) or a failed health check block a build. A swap that did not happen for no stated reason is retried and blocks the build at the third time.
- The server needs one deploy for `updates.latest` and `/updates`; the releases directory needs none (`/srv/gora/profile` is mounted in `gora-server`).
