#!/usr/bin/env bash
# Contract test for the publish hook, to run in CI after a release build: scripts/test-publish-update.sh <apk> <version-name> <version-code>
# Needs the real release CLI (GORA_PUBLISH_CLI, the update-server branch's gora-release.sh) and the build's keys (GORA_ENROLL_KEY, optional GORA_UPDATE_PUBKEY_FILE).
# Positive: --dry-run through the real CLI into a throwaway store. Negative: missing --min-server, a wrong update key, a wrong enrollment key, a version mismatch.
set -uo pipefail
. "$(dirname "$0")/env.sh"
APK="${1:?apk}"; NAME="${2:?version name}"; CODE="${3:?version code}"
: "${GORA_PUBLISH_CLI:?set GORA_PUBLISH_CLI to the real gora-release.sh}"; : "${GORA_ENROLL_KEY:?set GORA_ENROLL_KEY}"
PUB="${GORA_UPDATE_PUBKEY_FILE:-$ROOT/android/release-config/update-ed25519.pub}"
HOOK="$ROOT/scripts/publish-update.sh"; fails=0
T="$(mktemp -d "${TMPDIR:-/tmp}/test-publish.XXXXXX")"; trap 'rm -rf "$T"' EXIT
expect() { local want="$1" label="$2"; shift 2; local out rc; out="$("$@" 2>&1)"; rc=$?
  if { [ "$want" = ok ] && [ $rc -eq 0 ]; } || { [ "$want" = fail ] && [ $rc -ne 0 ]; }; then echo "ok   $label"; else echo "FAIL $label (rc=$rc)"; printf '%s\n' "$out" | tail -5; fails=$((fails+1)); fi; }
python3 -I -c "import os,base64,sys; open(sys.argv[1],'w').write(base64.b64encode(os.urandom(32)).decode())" "$T/wrong.pub"
printf 'not the enrollment key\n' > "$T/wrong-enroll"
openssl genpkey -algorithm ed25519 -out "$T/other-key.pem" 2>/dev/null
printf '%064d\n' 0 > "$T/wrong-cert"
expect ok   "dry-run through the real CLI"            env GORA_MIN_SERVER=0.0.114 "$HOOK" --apk "$APK" --version-name "$NAME" --version-code "$CODE" --pubkey-file "$PUB" --dry-run
expect fail "no --min-server"                          env -u GORA_MIN_SERVER "$HOOK" --apk "$APK" --version-name "$NAME" --version-code "$CODE" --pubkey-file "$PUB" --dry-run
expect fail "bad --min-server"                         "$HOOK" --apk "$APK" --version-name "$NAME" --version-code "$CODE" --min-server latest --pubkey-file "$PUB" --dry-run
expect fail "wrong update public key"                  env GORA_MIN_SERVER=0.0.114 "$HOOK" --apk "$APK" --version-name "$NAME" --version-code "$CODE" --pubkey-file "$T/wrong.pub" --dry-run
expect fail "wrong enrollment key"                     env GORA_MIN_SERVER=0.0.114 "$HOOK" --apk "$APK" --version-name "$NAME" --version-code "$CODE" --pubkey-file "$PUB" --enroll-key "$T/wrong-enroll" --dry-run
expect fail "version code differs from the APK"        env GORA_MIN_SERVER=0.0.114 "$HOOK" --apk "$APK" --version-name "$NAME" --version-code "$((CODE+1))" --pubkey-file "$PUB" --dry-run
expect fail "a stale --log cannot stand in for keys"   env GORA_MIN_SERVER=0.0.114 "$HOOK" --apk "$APK" --version-name "$NAME" --version-code "$CODE" --pubkey-file "$T/wrong.pub" --log /dev/null --dry-run
expect fail "GORA_RELEASE_KEY override that is not the pinned key" env GORA_RELEASE_KEY="$T/other-key.pem" GORA_MIN_SERVER=0.0.114 "$HOOK" --apk "$APK" --version-name "$NAME" --version-code "$CODE" --pubkey-file "$PUB" --dry-run
expect fail "unreadable GORA_RELEASE_KEY override (real publish)" env GORA_RELEASE_KEY="$T/no-such-key" GORA_MIN_SERVER=0.0.114 "$HOOK" --apk "$APK" --version-name "$NAME" --version-code "$CODE" --pubkey-file "$PUB"
expect fail "a certificate other than the pinned one"  env GORA_RELEASE_CERT_FILE="$T/wrong-cert" GORA_MIN_SERVER=0.0.114 "$HOOK" --apk "$APK" --version-name "$NAME" --version-code "$CODE" --pubkey-file "$PUB" --dry-run
[ $fails -eq 0 ] && echo "publish hook contract: all ok" || { echo "publish hook contract: $fails failed"; exit 1; }
