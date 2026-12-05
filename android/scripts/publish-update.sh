#!/usr/bin/env bash
# Publishes a signed, keyed release APK to the Gora server's update store (product android-arm64) through the server's release CLI
# (gora scripts/release/gora-release.sh publish, update-server contract: --artifact, required --min-server, SHA256 + manifest.json + manifest.sig).
# Called by build-release.sh with --publish (GORA_PUBLISH=1); can also be run by hand on a finished build:
#   GORA_MIN_SERVER=0.0.114 scripts/publish-update.sh --apk <app-arm64-v8a-release.apk> --version-name 2.0.0-beta.39 --version-code 2000040 [--channel beta]
#       [--min-server 0.0.114] [--pubkey-file android/release-config/update-ed25519.pub] [--enroll-key $GORA_ENROLL_KEY] [--log <build.log>] [--dry-run]
# Refuses unless: the APK is signed with the release certificate, its badging matches the version, and the APK itself (read back, not the log) embeds the
# pinned update public key and the enrollment key (scripts/verify-apk-keys.py). When the signing key is readable here (GORA_RELEASE_KEY, else /root/.gora-release/ed25519) its derived public key must equal the pin;
# an unreadable GORA_RELEASE_KEY override is refused. The APK signer must equal the full SHA-256 in android/release-config/release-cert.sha256. The CLI signs the manifest with the server's key (never read here).
# --dry-run runs the REAL CLI against a throwaway store and key (keygen, publish, list): the flags are validated by the CLI itself, nothing is published.
# Env: GORA_PUBLISH_CLI (default <gora checkout>/scripts/release/gora-release.sh), GORA_MIN_SERVER, GORA_NOTES_RU / GORA_NOTES_EN, GORA_PUBLISH_DRY=1.
set -euo pipefail
. "$(dirname "$0")/env.sh"
APK=""; NAME=""; CODE=""; CHANNEL=""; LOG=""; DRY="${GORA_PUBLISH_DRY:-0}"; MIN_SERVER="${GORA_MIN_SERVER:-}"
PUBFILE="${GORA_UPDATE_PUBKEY_FILE:-$ROOT/android/release-config/update-ed25519.pub}"; ENROLL="${GORA_ENROLL_KEY:-}"
while [ $# -gt 0 ]; do
  case "$1" in
    --apk) APK="$2"; shift 2;; --version-name) NAME="$2"; shift 2;; --version-code) CODE="$2"; shift 2;;
    --channel) CHANNEL="$2"; shift 2;; --log) LOG="$2"; shift 2;; --min-server) MIN_SERVER="$2"; shift 2;;
    --pubkey-file) PUBFILE="$2"; shift 2;; --enroll-key) ENROLL="$2"; shift 2;; --dry-run) DRY=1; shift;;
    *) echo "publish-update: unknown argument $1" >&2; exit 2;;
  esac
done
die() { echo "publish-update: REFUSED: $*" >&2; exit 1; }
[ -n "$APK" ] && [ -f "$APK" ] || die "no APK ($APK)"
[ -n "$NAME" ] && [ -n "$CODE" ] || die "--version-name and --version-code are required"
[[ "$CODE" =~ ^[0-9]+$ ]] || die "version code must be digits"
[ -n "$MIN_SERVER" ] || die "--min-server (or GORA_MIN_SERVER) is required: the oldest gora-server this build works with"
SEMVER='^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z.-]+)?$'
[[ "$MIN_SERVER" =~ $SEMVER ]] || die "--min-server must be a semver like 0.0.114 (got $MIN_SERVER)"
[[ "$NAME" =~ $SEMVER ]] || die "the version name must be a semver like 2.0.0-beta.39 (got $NAME)"
if [ -z "$CHANNEL" ]; then case "$NAME" in *beta*|*alpha*) CHANNEL=beta;; *) CHANNEL=stable;; esac; fi
[[ "$CHANNEL" =~ ^(stable|beta)$ ]] || die "channel must be stable or beta"

# 1. The keys come out of the APK, not out of the build log: it must carry the pinned update public key and the enrollment key.
[ -f "$PUBFILE" ] && [ -r "$PUBFILE" ] || die "the update public key file is missing or unreadable ($PUBFILE); pass --pubkey-file or set GORA_UPDATE_PUBKEY_FILE"
[ -n "$ENROLL" ] && [ -r "$ENROLL" ] || die "the enrollment key file is required (--enroll-key or GORA_ENROLL_KEY): new phones could not pair without it"
python3 -I "$(dirname "$0")/verify-apk-keys.py" --apk "$APK" --pubkey-file "$PUBFILE" --enroll-key "$ENROLL" || die "the APK does not embed the expected keys; rebuild with GORA_ENROLL_KEY and the update public key (GORA_REQUIRE_KEYS=1)"
# The pinned key must be the key the CLI will actually sign with: GORA_RELEASE_KEY if it is set (the CLI honours that override), else the server's key.
# The public half is derived from that private key itself (openssl, PKCS#8 PEM, nothing is printed), not read from a .pub that could be a different file.
SIGNKEY="${GORA_RELEASE_KEY:-/root/.gora-release/ed25519}"
SERVERPUB="${GORA_RELEASE_PUBKEY_FILE:-${SIGNKEY}.pub}"
PINNED="$(tr -d ' \n\r' < "$PUBFILE")"
if [ -r "$SIGNKEY" ] && command -v openssl >/dev/null; then
  SIGNPUB="$(openssl pkey -in "$SIGNKEY" -pubout -outform DER 2>/dev/null | tail -c 32 | base64 | tr -d ' \n\r')"
  [ -n "$SIGNPUB" ] && [ "${#SIGNPUB}" -eq 44 ] || die "cannot derive the public key from the signing key ($SIGNKEY)"
  [ "$SIGNPUB" = "$PINNED" ] || die "the pinned update public key ($PUBFILE) is not the public half of the key the CLI signs with ($SIGNKEY)"
elif [ -n "${GORA_RELEASE_KEY:-}" ] && [ "$DRY" != 1 ]; then
  die "GORA_RELEASE_KEY is set ($SIGNKEY) but cannot be read here, so the key the CLI signs with cannot be checked against the pin"
elif [ -r "$SERVERPUB" ]; then
  [ "$(tr -d ' \n\r' < "$SERVERPUB")" = "$PINNED" ] || die "the pinned update public key ($PUBFILE) differs from the server's release key ($SERVERPUB)"
else
  echo "publish-update: note: the signing key ($SIGNKEY) and its .pub are not readable here, so the pinned key was not compared with them"
fi
# ... and the key the desktop repo pins (src/shared/release-key.ts next to the CLI), the one every installed client trusts.
CLI="${GORA_PUBLISH_CLI:-$(cd "$(dirname "$0")/../.." && pwd)/gora/scripts/release/gora-release.sh}"
DESKTOP_KEYFILE="${GORA_DESKTOP_RELEASE_KEY_TS:-$(cd "$(dirname "$CLI")/../.." 2>/dev/null && pwd)/src/shared/release-key.ts}"
if [ -r "$DESKTOP_KEYFILE" ]; then
  DESKTOP_PIN="$(sed -n 's/.*RELEASE_PUBLIC_KEY_BASE64 *= *"\([A-Za-z0-9+\/=]*\)".*/\1/p' "$DESKTOP_KEYFILE" | sed -n 1p)"
  [ -n "$DESKTOP_PIN" ] || die "no RELEASE_PUBLIC_KEY_BASE64 in $DESKTOP_KEYFILE"
  [ "$DESKTOP_PIN" = "$(tr -d ' \n\r' < "$PUBFILE")" ] || die "the pinned update public key ($PUBFILE) differs from the key the desktop repo pins ($DESKTOP_KEYFILE)"
else
  echo "publish-update: note: the desktop key pin ($DESKTOP_KEYFILE) is not readable here, so the pinned key was not compared with it"
fi
if [ -n "$LOG" ] && [ -f "$LOG" ] && grep -qiE "no enrollment key|no update key" "$LOG"; then die "the build log says the build was not keyed"; fi

# 2. The APK must carry the release certificate (a debug or foreign build would be rejected by every installed phone anyway).
command -v apksigner >/dev/null || die "apksigner not found in the toolchain"
SIGNED="$(apksigner verify --print-certs "$APK" 2>&1 || true)"      # captured whole: no early-closing pipe under pipefail
CERT="$(printf '%s\n' "$SIGNED" | sed -n 's/.*certificate SHA-256 digest: *//p' | sed -n 1p | tr 'A-F' 'a-f')"
[ -n "$CERT" ] || die "apksigner could not verify $APK"
CERTFILE="${GORA_RELEASE_CERT_FILE:-$ROOT/android/release-config/release-cert.sha256}"
[ -r "$CERTFILE" ] || die "the release certificate pin is missing ($CERTFILE)"
CERTPIN="$(tr -d ' \n\r:' < "$CERTFILE" | tr 'A-F' 'a-f')"
[[ "$CERTPIN" =~ ^[0-9a-f]{64}$ ]] || die "$CERTFILE must hold one SHA-256 digest (64 hex characters)"
[ "$CERT" = "$CERTPIN" ] || die "APK signer ${CERT:0:8}…${CERT: -4} is not the pinned release certificate (${CERTPIN:0:8}…${CERTPIN: -4})"

# 3. The APK must be the version being published.
AAPT2="$(ls "$ANDROID_HOME"/build-tools/*/aapt2 2>/dev/null | tail -1)"
[ -n "$AAPT2" ] || die "aapt2 not found in the toolchain: cannot check the APK's version"
BADGING="$("$AAPT2" dump badging "$APK" 2>/dev/null || true)"
BADGE="$(printf '%s\n' "$BADGING" | sed -n 1p)"
[[ "$BADGE" == *"versionCode='$CODE'"* && "$BADGE" == *"versionName='$NAME'"* && "$BADGE" == *"name='com.gora.mobile'"* ]] || die "APK badging does not match com.gora.mobile $NAME ($CODE): $BADGE"

ART="gora-mobile-$NAME.apk"
COMMIT="$(git -C "$ROOT" rev-parse --short=12 HEAD 2>/dev/null || true)"
publish_args() {
  PUBARGS=(publish --product android-arm64 --channel "$CHANNEL" --version "$NAME" --build "$CODE" --min-server "$MIN_SERVER" --artifact "$APK" --name "$ART")
  [ -z "${GORA_NOTES_RU:-}" ] || PUBARGS+=(--notes-ru "$GORA_NOTES_RU")
  [ -z "${GORA_NOTES_EN:-}" ] || PUBARGS+=(--notes-en "$GORA_NOTES_EN")
  [ -z "$COMMIT" ] || PUBARGS+=(--commit "$COMMIT")
}
publish_args
case "$NAME" in *beta*|*alpha*) VN_CHANNEL=beta;; *) VN_CHANNEL=stable;; esac
[ "$CHANNEL" = "$VN_CHANNEL" ] || echo "publish-update: WARNING: channel $CHANNEL was passed for version name $NAME; phones derive their default channel from the version name ($VN_CHANNEL), so only phones set to $CHANNEL in Настройки → Обновления will see this release" >&2
echo "publish-update: channel $CHANNEL is the one phones of this version name ask for. Desktops ask for the server's own channel (default stable): a $CHANNEL release is not offered to them until the owner sets the server channel to $CHANNEL (Settings → Updates)."
echo "publish-update: android-arm64 $NAME ($CODE) channel=$CHANNEL min-server=$MIN_SERVER signer=${CERT:0:8}…${CERT: -4} size=$(stat -c %s "$APK")"
if [ "$DRY" = 1 ]; then
  echo "publish-update: DRY RUN, the command is: $CLI ${PUBARGS[*]}"
  if [ ! -f "$CLI" ]; then
    [ -z "${GORA_PUBLISH_CLI:-}" ] || die "GORA_PUBLISH_CLI is set but missing ($CLI)"
    echo "publish-update: WARNING: the release CLI is not on this checkout ($CLI), so the flags were not validated"; exit 0
  fi
  T="$(mktemp -d "${TMPDIR:-/tmp}/publish-dry.XXXXXX")"; trap 'rm -rf "$T"' EXIT
  export GORA_RELEASES_DIR="$T/releases" GORA_RELEASE_KEY="$T/key/ed25519"
  "$CLI" keygen --dir "$T/key" >/dev/null || die "the CLI could not make a throwaway key"
  "$CLI" "${PUBARGS[@]}" >/dev/null || die "the real CLI refused the dry-run publish"
  "$CLI" list --product android-arm64 --channel "$CHANNEL" --json | grep -q "\"build\":$CODE" || die "the dry-run release is not in the throwaway store"
  # What the store wrote is the contract: <version>-<build>/ holding the artifact, manifest.json (field `artifact`, the APK's own sha256 and size), manifest.sig, SHA256.
  python3 -I - "$T/releases/android-arm64/$CHANNEL/$NAME-$CODE" "$APK" "$ART" "$CODE" "$NAME" <<'PY' || die "the dry-run release does not match the contract"
import hashlib, json, os, sys
d, apk, art, code, name = sys.argv[1:6]
m = json.load(open(os.path.join(d, "manifest.json")))
data = open(apk, "rb").read()
assert m["artifact"] == art and m["build"] == int(code) and m["version"] == name and m["product"] == "android-arm64", m
assert m["sha256"] == hashlib.sha256(data).hexdigest() and m["size"] == len(data), "sha256/size differ from the APK"
assert os.path.isfile(os.path.join(d, art)) and os.path.isfile(os.path.join(d, "manifest.sig")) and os.path.isfile(os.path.join(d, "SHA256"))
PY
  echo "publish-update: DRY RUN ok: the real CLI accepted the publish into a throwaway store (nothing was published)"; exit 0
fi
[ -f "$CLI" ] || die "the server's release CLI is missing ($CLI); set GORA_PUBLISH_CLI (needs the update-server branch merged and built: node scripts/release/build-cli.mjs)"
GORA_RELEASE_KEY="$SIGNKEY" "$CLI" "${PUBARGS[@]}"
echo "publish-update: published"
