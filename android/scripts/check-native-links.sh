#!/usr/bin/env bash
# check-native-links.sh <repo root> — every native Android dependency the React Native CLI detects must be in the
# generated PackageList.java; otherwise the APK crashes the first time JS touches that module (beta.49–53: WebView).
set -euo pipefail
ROOT="${1:-.}"
PKGLIST="$(find "$ROOT/android/app/build/generated/autolinking" -name PackageList.java 2>/dev/null | head -1)"
[ -n "$PKGLIST" ] || { echo "check-native-links: PackageList.java not found (build first)" >&2; exit 1; }
CFG="$(cd "$ROOT" && npx --no-install @react-native-community/cli config 2>/dev/null)"
MISSING=""
while IFS='|' read -r NAME CLASS; do
  [ -n "$NAME" ] || continue
  grep -q "$CLASS" "$PKGLIST" || MISSING="$MISSING $NAME"
done < <(printf '%s' "$CFG" | node -e '
let t = ""; process.stdin.on("data", d => t += d).on("end", () => {
  const c = JSON.parse(t.slice(t.indexOf("{")));
  for (const [n, d] of Object.entries(c.dependencies)) {
    const a = d.platforms && d.platforms.android;
    if (a && a.packageInstance) console.log(n + "|" + a.packageInstance.replace(/^new /, "").replace(/\(.*$/, ""));
  }
});')
if [ -n "$MISSING" ]; then echo "check-native-links: native modules missing from the APK:$MISSING" >&2; exit 1; fi
echo "check-native-links: ok ($(grep -o "new [A-Za-z.]*Package(" "$PKGLIST" | sed 's/new //;s/(//;s/.*\.//' | tr '\n' ' '))"
