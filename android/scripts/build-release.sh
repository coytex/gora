#!/usr/bin/env bash
# Release APK (signed with .toolchain/keys/release.jks) -> android/app/build/outputs/apk/release/app-release.apk
# Optional: `--publish` (or GORA_PUBLISH=1) hands the finished arm64 APK to the server's update store via scripts/publish-update.sh.
# It publishes only a KEYED build: GORA_ENROLL_KEY must point at the enrollment key and the update public key must be available
# (GORA_UPDATE_PUBKEY / GORA_UPDATE_PUBKEY_FILE / android/release-config/update-ed25519.pub); with --publish a missing key FAILS the gradle build
# (GORA_REQUIRE_KEYS=1), and publish-update.sh reads both keys back out of the finished APK.
# Other env: GORA_MIN_SERVER (required with --publish: the oldest gora-server this build works with), GORA_PUBLISH_CHANNEL (stable|beta, default from
# the version name), GORA_NOTES_RU / GORA_NOTES_EN, GORA_PUBLISH_DRY=1, GORA_PUBLISH_CLI.
set -euo pipefail
. "$(dirname "$0")/env.sh"
PUBLISH="${GORA_PUBLISH:-0}"; ARGS=()
for a in "$@"; do if [ "$a" = --publish ]; then PUBLISH=1; else ARGS+=("$a"); fi; done
VERSION_CODE="${GORA_VERSION_CODE:-2000047}"; VERSION_NAME="${GORA_VERSION_NAME:-2.0.0-beta.47}"
if [ "$PUBLISH" = 1 ]; then
  # Fail before a long build, not after it.
  [ -n "${GORA_ENROLL_KEY:-}" ] && [ -r "$GORA_ENROLL_KEY" ] || { echo "build-release: --publish needs GORA_ENROLL_KEY pointing at a readable enrollment key" >&2; exit 1; }
  [ -n "${GORA_MIN_SERVER:-}" ] || { echo "build-release: --publish needs GORA_MIN_SERVER (oldest compatible gora-server version, e.g. 0.0.114)" >&2; exit 1; }
  PUBF="${GORA_UPDATE_PUBKEY_FILE:-$ROOT/android/release-config/update-ed25519.pub}"
  [ -r "$PUBF" ] || { echo "build-release: --publish needs the update public key (GORA_UPDATE_PUBKEY_FILE or $PUBF)" >&2; exit 1; }
  export GORA_REQUIRE_KEYS=1
fi
"$ROOT/scripts/setup-toolchain.sh" >/dev/null
[ -f "$GORA_TOOLCHAIN/keys/signing.properties" ] || { echo "Run scripts/create-keys.py first." >&2; exit 1; }
cd "$ROOT/android"
LOG="$(mktemp "${TMPDIR:-/tmp}/gora-release-build.XXXXXX.log")"
trap 'rm -f "$LOG"' EXIT
# The autolinking cache is keyed by package.json/lock hashes only: a build that ran before node_modules had a new native
# package (beta.49: react-native-webview) froze a list without it, and every later build shipped without the native module.
rm -rf build/generated/autolinking
./gradlew :app:testDebugUnitTest :app:assembleRelease -PgoraVersionCode="$VERSION_CODE" -PgoraVersionName="$VERSION_NAME" ${ARGS[@]+"${ARGS[@]}"} 2>&1 | tee "$LOG"
# Every native dependency the RN CLI sees must be in the generated PackageList, or the APK crashes when JS first touches it.
"$ROOT/scripts/check-native-links.sh" "$ROOT" || exit 1
for APK in app/build/outputs/apk/release/app-*-release.apk; do echo "APK: $PWD/$APK ($(stat -c %s "$APK") bytes)"; done
if [ "$PUBLISH" = 1 ]; then
  "$ROOT/scripts/publish-update.sh" --apk "$PWD/app/build/outputs/apk/release/app-arm64-v8a-release.apk" --version-name "$VERSION_NAME" --version-code "$VERSION_CODE" \
    --channel "${GORA_PUBLISH_CHANNEL:-}" --min-server "$GORA_MIN_SERVER" --log "$LOG"
fi
