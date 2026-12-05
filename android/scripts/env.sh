# Source me: `. scripts/env.sh`. Sets up JDK/Android SDK/Gradle paths from .toolchain/.
_gora_self="${BASH_SOURCE[0]:-$0}"
export ROOT="$(cd "$(dirname "$_gora_self")/.." && pwd)"
# A worktree has no .toolchain of its own: use the main tree's copy (shared with its keys).
if [ -z "${GORA_TOOLCHAIN:-}" ]; then
  if [ -d "$ROOT/.toolchain" ]; then GORA_TOOLCHAIN="$ROOT/.toolchain"
  else GORA_TOOLCHAIN="$(cd "$(git -C "$ROOT" rev-parse --git-common-dir 2>/dev/null)/.." 2>/dev/null && pwd)/.toolchain"; fi
  [ -d "$GORA_TOOLCHAIN" ] || GORA_TOOLCHAIN="$ROOT/.toolchain"
fi
export GORA_TOOLCHAIN
# JAVA_HOME / ANDROID_HOME set in the environment win; otherwise the copies under .toolchain/ are used.
export JAVA_HOME="${JAVA_HOME:-$GORA_TOOLCHAIN/jdk}"
export ANDROID_HOME="${ANDROID_HOME:-$GORA_TOOLCHAIN/android-sdk}"; export ANDROID_SDK_ROOT="$ANDROID_HOME"
export ANDROID_USER_HOME="$GORA_TOOLCHAIN/android-user"
export GRADLE_USER_HOME="$GORA_TOOLCHAIN/gradle-home"
export TMPDIR="$GORA_TOOLCHAIN/tmp"
mkdir -p "$TMPDIR" "$ANDROID_USER_HOME" 2>/dev/null || true
BT="$(ls -d "$ANDROID_HOME"/build-tools/37.* 2>/dev/null | head -1)"
export PATH="$JAVA_HOME/bin:$ANDROID_HOME/platform-tools:$ANDROID_HOME/cmdline-tools/16.0/bin:${BT:+$BT:}$PATH"
export GRADLE_OPTS="-Dorg.gradle.daemon=false -Dorg.gradle.workers.max=8"
# The server shell exports NODE_ENV=production, which drops devDependencies and breaks jest/act.
unset NODE_ENV
unset _gora_self BT
