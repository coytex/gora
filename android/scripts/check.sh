#!/usr/bin/env bash
# Full local gate. Usage: scripts/check.sh [--release]. Prints a summary table; exit 1 if any step failed.
set -uo pipefail
. "$(dirname "$0")/env.sh"
cd "$ROOT"
"$ROOT/scripts/setup-toolchain.sh" >/dev/null || { echo "toolchain check failed"; exit 1; }
names=(); results=()
run() {
  local name="$1"; shift
  echo; echo "=== $name: $*"
  if "$@"; then results+=(OK); else results+=(FAIL); fi
  names+=("$name")
}
run typecheck npm run --silent typecheck
run jest npm test --silent
run jvm-tests bash -c 'cd android && ./gradlew :app:testDebugUnitTest'
run assembleDebug bash -c 'cd android && ./gradlew :app:assembleDebug'
run preview:build npm run --silent preview:build
if [ "${1:-}" = "--release" ]; then run assembleRelease scripts/build-release.sh; else names+=(assembleRelease); results+=(SKIPPED); fi
echo; echo "================ check summary ================"
rc=0
for i in "${!names[@]}"; do printf '%-16s %s\n' "${names[$i]}" "${results[$i]}"; [ "${results[$i]}" = FAIL ] && rc=1; done
exit $rc
