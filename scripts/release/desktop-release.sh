#!/usr/bin/env bash
# Desktop release flow: build on the owner's Mac, sign there, copy to the server, publish from the server.
#
#   1. on the Mac (the signing identity never leaves it):
#        scripts/release/desktop-release.sh build  [--out DIR] [--arch arm64|x64]
#   2. from the Mac, to the server (scp):
#        scripts/release/desktop-release.sh upload --out DIR --host root@HOST [--dest /srv/gora/releases-incoming]
#   3. on the server (the release key lives there, root only):
#        scripts/release/desktop-release.sh publish --zip FILE --version V --build N \
#            [--channel beta|stable] [--product desktop-mac-arm64] [--min-server V] [--notes-ru T] [--notes-en T] [--commit SHA]
#
# One value names the build everywhere: GORA_BUILD_NUMBER, unix seconds at build time (build-number.mjs). `build` bakes
# it into the main bundle (electron.vite.config.ts) with a marker the verify step reads back out of the artifact, and
# writes it to DIR/release.env so `publish` gets the very same number. `package.json` stays 0.0.114, so ordering
# inside a version is the build number.
#
# `build` runs: GORA_RELEASE_BUILD=1 npm run build (refuses without a build number) -> electron-builder --mac --dir ->
# scripts/sign-mac-local.sh (the owner's local signing identity) -> ditto zip (keeps the signature) ->
# verify-desktop-artifact.mjs. `publish` runs: check-pinned-key.mjs (the signing key must be the key the apps pin) ->
# verify-desktop-artifact.mjs (the artifact really is build N) -> gora-release.sh publish. Nothing here restarts or
# deploys the server: the store is read per request.
#
# Every step prints what it runs; --dry-run prints and does nothing. Each update triggers one «Gora Safe Storage»
# keychain prompt on the owner's Mac while the app is self-signed (docs/auto-update.md).
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
cd "$repo"

die() { echo "desktop-release: $*" >&2; exit 2; }
DRY=0
run() { echo "+ $*"; if [ "$DRY" = 1 ]; then return 0; fi; "$@"; }

cmd="${1:-}"; [ -n "$cmd" ] || die "usage: desktop-release.sh build|upload|publish [options] (see the header of this file)"; shift || true
OUT="" ARCH="arm64" HOST="" DEST="/srv/gora/releases-incoming" ZIP="" VERSION="" BUILD="" CHANNEL="beta" CHANNEL_EXPLICIT=0 PRODUCT="" MIN_SERVER=""
NOTES_RU="" NOTES_EN="" COMMIT="" VERIFY_FILE="" ALLOW_UNPINNED=0 MOBILE_PUB="${GORA_MOBILE_PUBKEY_FILE:-}"
while [ $# -gt 0 ]; do
  case "$1" in
    --out) OUT="${2:?}"; shift 2;; --arch) ARCH="${2:?}"; shift 2;; --host) HOST="${2:?}"; shift 2;; --dest) DEST="${2:?}"; shift 2;;
    --zip) ZIP="${2:?}"; shift 2;; --version) VERSION="${2:?}"; shift 2;; --build) BUILD="${2:?}"; shift 2;;
    --channel) CHANNEL="${2:?}"; CHANNEL_EXPLICIT=1; shift 2;; --product) PRODUCT="${2:?}"; shift 2;; --min-server) MIN_SERVER="${2:?}"; shift 2;;
    --notes-ru) NOTES_RU="${2:?}"; shift 2;; --notes-en) NOTES_EN="${2:?}"; shift 2;; --commit) COMMIT="${2:?}"; shift 2;;
    --verify-file) VERIFY_FILE="${2:?}"; shift 2;; --mobile-pub) MOBILE_PUB="${2:?}"; shift 2;;
    --allow-unpinned-key) ALLOW_UNPINNED=1; shift;;  # tests with a throwaway key only
    --dry-run) DRY=1; shift;;
    *) die "unknown option: $1";;
  esac
done

# node from the host, else a throwaway node:22 container (the server host has docker, not node), like gora-release.sh.
nodex() {
  if command -v node >/dev/null 2>&1; then node "$@"; return; fi
  local mounts=(-v "$repo:$repo:ro") arg
  for arg in "$@"; do case "$arg" in /*) [ -e "$arg" ] && mounts+=(-v "$(dirname "$arg"):$(dirname "$arg"):ro");; esac; done
  docker run --rm "${mounts[@]}" -w "$repo" node:22-bookworm-slim node "$@"
}
package_version() { nodex -e 'process.stdout.write(JSON.parse(require("fs").readFileSync("package.json","utf8")).version)'; }

case "$cmd" in
  build)
    [ "$(uname -s)" = "Darwin" ] || die "build runs on the owner's Mac (signing stays there)"
    [ "$ARCH" = "arm64" ] || [ "$ARCH" = "x64" ] || die "--arch must be arm64 or x64"
    VERSION="$(package_version)"
    BUILD="${GORA_BUILD_NUMBER:-$(nodex scripts/release/build-number.mjs)}"
    export GORA_BUILD_NUMBER="$BUILD"
    OUT="${OUT:-$repo/release-out/$VERSION-$BUILD}"
    NAME="Gora-$VERSION-mac-$ARCH.zip"
    echo "building Gora $VERSION build $BUILD ($ARCH) into $OUT"
    run mkdir -p "$OUT"
    GORA_RELEASE_BUILD=1 run npm run build
    # APFS output directory (this repo can sit on a non-APFS volume), see scripts/sign-mac-local.sh.
    run node_modules/.bin/electron-builder --mac "--$ARCH" --dir --config.npmRebuild=true "--config.directories.output=$OUT/builder"
    APP="$OUT/builder/mac-$ARCH/Gora.app"; [ "$ARCH" = "x64" ] && APP="$OUT/builder/mac/Gora.app"
    if [ "$DRY" = 0 ] && [ ! -d "$APP" ]; then APP="$(find "$OUT/builder" -maxdepth 2 -name Gora.app -type d | head -n 1)"; [ -d "$APP" ] || die "electron-builder produced no Gora.app in $OUT/builder"; fi
    run "$here/../sign-mac-local.sh" "$APP"
    run rm -f "$OUT/$NAME"
    run ditto -c -k --keepParent "$APP" "$OUT/$NAME"
    run nodex scripts/release/verify-desktop-artifact.mjs --version "$VERSION" --build "$BUILD" --zip "$OUT/$NAME"
    if [ "$DRY" = 0 ]; then printf 'VERSION=%s\nBUILD=%s\nZIP=%s\nPRODUCT=desktop-mac-%s\n' "$VERSION" "$BUILD" "$NAME" "$ARCH" > "$OUT/release.env"; fi
    echo "built $OUT/$NAME (build $BUILD). Next: scripts/release/desktop-release.sh upload --out $OUT --host root@<server>"
    ;;
  upload)
    [ -n "$OUT" ] && [ -n "$HOST" ] || die "upload needs --out DIR and --host user@host"
    [ "$DRY" = 1 ] || [ -f "$OUT/release.env" ] || die "$OUT/release.env missing; run build first"
    if [ "$DRY" = 0 ]; then . "$OUT/release.env"; else ZIP="${ZIP:-Gora.zip}"; BUILD="${BUILD:-N}"; VERSION="${VERSION:-V}"; fi
    run ssh -o BatchMode=yes "$HOST" "mkdir -p '$DEST'"
    run scp -o BatchMode=yes "$OUT/${ZIP:-}" "$OUT/release.env" "$HOST:$DEST/"
    echo "uploaded. On the server: scripts/release/desktop-release.sh publish --zip $DEST/${ZIP:-} --version ${VERSION:-V} --build ${BUILD:-N} --channel beta"
    ;;
  publish)
    [ -n "$ZIP" ] && [ -n "$BUILD" ] || die "publish needs --zip FILE and --build N (and --version V, default: package.json)"
    [ -f "$ZIP" ] || [ "$DRY" = 1 ] || die "no such file: $ZIP"
    case "$ZIP" in /*) ;; *) ZIP="$PWD/$ZIP";; esac
    case "$VERIFY_FILE" in ""|/*) ;; *) VERIFY_FILE="$PWD/$VERIFY_FILE";; esac
    [[ "$BUILD" =~ ^[1-9][0-9]{0,14}$ ]] || die "--build must be a positive integer (the build number baked into the app)"
    VERSION="${VERSION:-$(package_version)}"
    [ "$CHANNEL" = "stable" ] || [ "$CHANNEL" = "beta" ] || die "--channel must be stable or beta"
    if [ -z "$PRODUCT" ]; then case "$(basename "$ZIP")" in *mac-x64*) PRODUCT=desktop-mac-x64;; *mac*) PRODUCT=desktop-mac-arm64;; *.AppImage) PRODUCT=desktop-linux-x64;; *.exe) PRODUCT=desktop-win-x64;; *) die "cannot tell the product from $ZIP; pass --product";; esac; fi
    MIN_SERVER="${MIN_SERVER:-$VERSION}"
    # Which desktops will see this? Those that follow the server's default channel (the owner setting `updates.channel`,
    # stable until it is changed) only see the channel the server is set to; this script cannot read that setting.
    SERVER_CHANNEL="${GORA_SERVER_CHANNEL:-stable}"
    if [ "$CHANNEL_EXPLICIT" = 1 ]; then echo "channel: $CHANNEL (from --channel)"; else echo "channel: $CHANNEL (the default of this script; pass --channel stable|beta to choose)"; fi
    if [ "$CHANNEL" != "$SERVER_CHANNEL" ]; then
      echo "warning: desktops that follow the server's default channel ($SERVER_CHANNEL${GORA_SERVER_CHANNEL:+, from GORA_SERVER_CHANNEL}) will NOT be offered this release: they answer «no-releases» until the owner sets the server channel to $CHANNEL (Settings, or updates.channel) or pins $CHANNEL in their own Settings, About. To publish for everyone use --channel $SERVER_CHANNEL. Set GORA_SERVER_CHANNEL=$CHANNEL when the server really follows $CHANNEL, to silence this." >&2
    fi
    GR="${GORA_RELEASE_SH:-$here/gora-release.sh}"
    # 1. the signing key must be the key the apps pin (and the phone pins the same one)
    if [ "$DRY" = 1 ]; then echo "+ $GR pubkey | nodex scripts/release/check-pinned-key.mjs --actual <key>"
    else
      actual="$("$GR" pubkey)"
      if [ "$ALLOW_UNPINNED" = 1 ]; then echo "warning: --allow-unpinned-key, the apps will refuse this release unless they pin $actual"
      else nodex scripts/release/check-pinned-key.mjs --actual "$actual" ${MOBILE_PUB:+--mobile "$MOBILE_PUB"}; fi
    fi
    # 2. the artifact really is this build (zips are read directly; other payloads are compressed: name the asar or out/main/index.js)
    case "$ZIP" in
      *.zip) run nodex scripts/release/verify-desktop-artifact.mjs --version "$VERSION" --build "$BUILD" --zip "$ZIP";;
      *) if [ -n "$VERIFY_FILE" ]; then run nodex scripts/release/verify-desktop-artifact.mjs --version "$VERSION" --build "$BUILD" --asar "$VERIFY_FILE"
         else die "$ZIP cannot be read for its build marker: pass --verify-file <app.asar or out/main/index.js of the same build>"; fi;;
    esac
    # 3. publish (signs with the release key on this host)
    args=(publish --product "$PRODUCT" --channel "$CHANNEL" --version "$VERSION" --build "$BUILD" --min-server "$MIN_SERVER" --artifact "$ZIP" --name "$(basename "$ZIP")")
    [ -z "$NOTES_RU" ] || args+=(--notes-ru "$NOTES_RU"); [ -z "$NOTES_EN" ] || args+=(--notes-en "$NOTES_EN"); [ -z "$COMMIT" ] || args+=(--commit "$COMMIT")
    run "$GR" "${args[@]}"
    echo "published $PRODUCT $VERSION build $BUILD on the $CHANNEL channel (server default channel assumed: $SERVER_CHANNEL). Clients take it within 6 h, or on «Проверить». This does not restart the server."
    echo "Withdraw it with: $GR set-latest ... (only stops offering it; devices that took it keep it, fix those with a higher build)."
    ;;
  *) die "unknown command: $cmd (build|upload|publish)";;
esac
