#!/usr/bin/env bash
# Idempotent: checks the JDK and Android SDK (JAVA_HOME / ANDROID_HOME, or .toolchain/jdk and .toolchain/android-sdk) and writes android/local.properties.
set -euo pipefail
. "$(dirname "$0")/env.sh"
OLD="${GORA_TOOLCHAIN_SOURCE:-}"
need_src() { [ -n "$OLD" ] || { echo "missing toolchain part; set GORA_TOOLCHAIN_SOURCE to a toolchain directory (jdk/ and android-sdk/) to copy from" >&2; exit 1; }; }
if [ ! -x "$JAVA_HOME/bin/java" ]; then need_src; echo "copying jdk from $OLD"; mkdir -p "$GORA_TOOLCHAIN"; cp -a "$OLD/jdk" "$JAVA_HOME"; fi
if [ ! -d "$ANDROID_HOME/platforms" ]; then need_src; echo "copying android-sdk from $OLD"; mkdir -p "$GORA_TOOLCHAIN"; cp -a "$OLD/android-sdk" "$ANDROID_HOME"; fi
mkdir -p "$GRADLE_USER_HOME" "$TMPDIR" "$ANDROID_USER_HOME" "$GORA_TOOLCHAIN/keys"
java -version 2>&1 | head -1
installed="$(sdkmanager --sdk_root="$ANDROID_HOME" --list_installed 2>/dev/null || true)"
missing=0
for pkg in 'platforms;android-37.0' 'build-tools;37.0.0' 'build-tools;36.0.0' 'ndk;27.1.12297006' 'cmake;3.22.1' 'platform-tools' 'cmdline-tools;16.0'; do
  if printf '%s\n' "$installed" | grep -q "^ *$pkg "; then echo "ok       $pkg"; else echo "MISSING  $pkg"; missing=1; fi
done
if [ "$missing" = 1 ]; then
  echo "SDK packages are missing. Not downloading automatically (see the README, section Build from source)." >&2; exit 1
fi
printf 'sdk.dir=%s\n' "$ANDROID_HOME" > "$ROOT/android/local.properties"
echo "android/local.properties written (sdk.dir=$ANDROID_HOME)"
