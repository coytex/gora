# Auto-update (Android, 2.0.0-beta.39)

Updates go to the owner's Gora server and the phone downloads them from there through its existing tunnel. No store, no third-party host.

## What the phone does

- Checks on every successful session connect (at most every 30 min), on app resume (at most hourly), every 6 h while the process lives, and on «Проверить обновления». Checks run only while the owner session is live; a failed automatic check is silent.
- Product `android-arm64` (64-bit ARM phones; an emulator or 32-bit phone has no update). Channel `stable` or `beta`, default from the version name (`beta` for `*-beta.*`); changeable in Настройки → Обновления.
- Downloads in the session worker, resumable (`Range`), «Скачивать автоматически» (default on) and «Только по Wi-Fi» (default on, metered network = no automatic download).
- Verifies, in this order: Ed25519 signature of the exact manifest bytes with the pinned public key; manifest product/channel equal to the ones asked; the release is newer in the server's order (semver version first, then build) and its build is strictly above the installed versionCode (never a downgrade, never a reinstall); the unsigned download path points into exactly the manifest's release (`updates/<product>/<channel>/<version>-<build>/<artifact>`); the signed `minServerVersion`/`maxServerVersion` range contains the `serverVersion` the server answered with (a valid signature for another server range is refused, `UPDATE_SERVER_INCOMPATIBLE`; a reply without `serverVersion` is not range-checked); size and SHA-256 of the file; `PackageManager` archive info: package `com.gora.mobile`, versionCode equals the manifest, one signer whose certificate SHA-256 equals the installed app's. Any failure deletes the file. The same checks run again right before install. Android's installer enforces the same-signer rule once more.
- Installs through a `PackageInstaller` session (`REQUEST_INSTALL_PACKAGES`). First use asks the owner to allow «Установка неизвестных приложений» for Gora (opens the system page, continues on return). Android shows one confirmation per update; silent install is not possible without device-owner/root. From Android 12 `USER_ACTION_NOT_REQUIRED` is requested, best effort only.
- After the new version starts, the downloaded file and state are removed and «Обновлено до …» is shown once.

## Contract with the server (the update-server branch's contract is the shared one)

tRPC query `updates.latest` (device token, any role), input `{product, channel, currentVersion, currentBuild}` (strict: no other fields). Reply (gora `src/main/lib/updates/service.ts` `LatestAnswer`):

    {status: "available"|"up-to-date"|"blocked"|"none"|"unavailable", channel, serverVersion,
     release?: {manifest: {...}, manifestText: "<exact text of manifest.json>", signature: "<base64 Ed25519 over those UTF-8 bytes>",
                artifactPath: "/updates/<product>/<channel>/<version>-<build>/<artifact>", manifestPath, signaturePath}}

- The phone makes an offer only for `status: "available"` with a `release`; every other status (or no release) is "nothing newer" and is not an error. A reply without `status`, or any other shape, is `UPDATE_MANIFEST_INVALID`. The phone reads `release.manifestText`  (`manifestText` only; there is no other name for it) and never trusts the parsed `release.manifest` object.
- `manifest.json` (signed, strict on the server: unknown fields are refused): `{product, channel, version, build, minServerVersion, maxServerVersion?, artifact, sha256, size, notes: {ru, en}, publishedAt, commit?}`. `build` is the Android versionCode (a monotonic integer, the same role the desktop's unix-seconds build number plays). A release is identified by the pair (version, build): the store keeps it in `<version>-<build>/`, so two builds of one version coexist, and the phone orders releases like the server (version first, then build) while Android also requires the versionCode to rise. `size` <= 400 MB.
- Download: `GET <artifactPath>` with `Authorization: Bearer <device token>` and `X-Gora-Protocol-Version`, answering `Range` with 206 (416 = stale partial, restart), 404 = not published. The first segment must be `updates` (the desktop repo's `feat/auto-update`, which holds the reconciled contract in `src/main/lib/updates/CONTRACT.md`, has no `/releases` route); segments are `[A-Za-z0-9._+-]`.
- The phone gates on the signed server range itself (using `serverVersion` from the reply) as well as the server filtering. Without `serverVersion` the server is the only gate.

`UpdateServerContractTest` feeds the server's real answers (`android/app/src/test/resources/updates-latest-server.json`, made by `scripts/fixtures/gen-updates-fixture.ts`: archive the desktop repo's `feat/auto-update`, `node scripts/release/build-cli.mjs`, then `npx tsx gen-updates-fixture.ts` in the gora-dev container) through parseOffer, the signature check, the manifest parser, the path check and the range check. The fixture holds two builds of one version (2000040 and 2000041) so the `<version>-<build>` directory and the newer-build-of-the-installed-version case are tested against the real server. A `blocked` reply (the newest release needs another server) is, on the phone, "nothing newer"; the desktop shows it as «Нужно сначала обновить сервер». Regenerate the fixture when the server's reply changes.

## Keys

The release public key (Ed25519, raw base64, the same 44 characters as `/root/.gora-release/ed25519.pub` and the desktop's `RELEASE_PUBLIC_KEY_BASE64` in `src/shared/release-key.ts`; `publish-update.sh` refuses when any of the three differs) is baked into the build (`BuildConfig.GORA_UPDATE_PUBKEY`) from `-PgoraUpdatePubkey=<file>`, `GORA_UPDATE_PUBKEY` (text), `GORA_UPDATE_PUBKEY_FILE`, else `android/release-config/update-ed25519.pub` in the repo (world-readable: a public key; the private key stays in the root-only `/root/.gora-release`). Raw base64, PEM/SPKI and `ssh-ed25519` lines are accepted. Without it the updater stays off and the build prints `no update key`, unless keys are required (`GORA_REQUIRE_KEYS=1`, set by `build-release.sh --publish`): then a missing update key or enrollment key fails the gradle build.

`scripts/verify-apk-keys.py` proves a finished APK carries the keys by reading them out of its `classes*.dex` (the update public key and the enrollment key, compared with the key files; nothing secret is printed). `publish-update.sh` runs it, and compares the pinned key with the server's `/root/.gora-release/ed25519.pub` when readable.

## Publishing

`GORA_MIN_SERVER=0.0.114 GORA_ENROLL_KEY=... scripts/build-release.sh --publish` (or `GORA_PUBLISH=1`) builds, then runs `scripts/publish-update.sh`, which refuses unless the APK embeds the pinned update key and the enrollment key (read back from the APK), the arm64 APK is signed with the release certificate and its badging matches the version, then calls the server's release CLI (`GORA_PUBLISH_CLI`, default `/srv/files/workspaces/gora/scripts/release/gora-release.sh`: the desktop repo's script, present once its `feat/auto-update` is merged there and `node scripts/release/build-cli.mjs` has built `server-dist/gora-release.cjs`; `GORA_RELEASE_CLI` can point at another bundle; the script falls back to a node:22 container when the host has no node) as

    gora-release.sh publish --product android-arm64 --channel <c> --version <name> --build <code> --min-server <GORA_MIN_SERVER> --artifact <apk> --name gora-mobile-<name>.apk [--notes-ru ..] [--notes-en ..] [--commit <sha>]

The release is then `<store>/android-arm64/<channel>/<version>-<build>/`. `--min-server` is required (the oldest gora-server this build works with). `--dry-run` / `GORA_PUBLISH_DRY=1` runs the real CLI against a throwaway store and key (nothing is published). `scripts/test-publish-update.sh <apk> <name> <code>` is the CI contract test (positive dry-run plus negative cases); set `GORA_PUBLISH_CLI` to the real `gora-release.sh`. The versionCode (`--build`) orders releases inside one version, so it must rise with every release; there is no build-number environment variable on the phone side, the versionCode is the build. A server-side pointer move (`set-latest`) does not make phones go back: the phone never downgrades, a bad release needs a new higher build.

### Channels and what the publish hook checks

- The phone asks the server for its own channel (`beta` for a `*-beta.*` versionName, else `stable`, changeable in Настройки → Обновления), so a release published to that channel is visible to it at once. The desktop sends no channel and gets the server's own one (default `stable`): a `beta` phone release is not offered to desktops until the owner sets the server channel to `beta`. The hook prints this on every publish and warns when `--channel` differs from the channel the version name implies.
- The pinned update key must be the public half of the key the CLI will sign with: the hook derives it from `GORA_RELEASE_KEY` (default `/root/.gora-release/ed25519`) with openssl and refuses on a mismatch, and refuses a `GORA_RELEASE_KEY` override it cannot read (the override is also passed to the CLI explicitly, so the checked key is the signing key). A throwaway key in `--dry-run` is not checked.
- The APK signer must equal the full SHA-256 in `android/release-config/release-cert.sha256` (override only with `GORA_RELEASE_CERT_FILE`), not a prefix and suffix.

