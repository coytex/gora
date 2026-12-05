#!/usr/bin/env bash
# Debug APK (JS bundle embedded, no Metro needed) -> android/app/build/outputs/apk/debug/app-universal-debug.apk
# (plus one APK per ABI: app-arm64-v8a-debug.apk, app-x86_64-debug.apk).
# `--metro` builds the stock debug variant that loads JS from Metro. Other args go to gradle.
set -euo pipefail
. "$(dirname "$0")/env.sh"
"$ROOT/scripts/setup-toolchain.sh" >/dev/null
cd "$ROOT/android"
METRO=false; ARGS=()
for a in "$@"; do if [ "$a" = --metro ]; then METRO=true; else ARGS+=("$a"); fi; done
./gradlew :app:assembleDebug -PgoraVersionCode="${GORA_VERSION_CODE:-2000003}" -PgoraVersionName="${GORA_VERSION_NAME:-2.0.0-beta.3}" -PgoraMetro="$METRO" ${ARGS[@]+"${ARGS[@]}"}
APK=app/build/outputs/apk/debug/app-universal-debug.apk
[ "$METRO" = true ] && [ ! -f "$APK" ] && APK=app/build/outputs/apk/debug/app-debug.apk
echo "APK: $PWD/$APK ($(wc -c < "$APK" | tr -d " ") bytes)"
