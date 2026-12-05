#!/bin/zsh
# Sign a locally built Gora.app with the stable self-signed "Gora Local Code Signing"
# identity for local bundle integrity. Without an Apple Team ID, this does not
# preserve safeStorage ACL access across cdhash changes; server device tokens
# use their dedicated 0600 file instead.
#
# The identity lives in a dedicated keychain (default ~/.gora-signing), unlocked with
# its own password file; the login keychain is not touched.
#
#   scripts/sign-mac-local.sh <path/to/Gora.app>
#
# Build first with an APFS output directory (this repo sits on a non-APFS volume):
#   node_modules/.bin/electron-builder --mac --dir --config.directories.output=<apfs dir>
set -euo pipefail

APP="${1:?usage: sign-mac-local.sh <Gora.app>}"
SIGNING_DIR="${GORA_SIGNING_DIR:-$HOME/.gora-signing}"
KEYCHAIN="$SIGNING_DIR/gora-signing.keychain-db"
# An Apple Development certificate (free Xcode personal team) carries a Team ID:
# macOS then keys the «Gora Safe Storage» Keychain partition by teamid instead of
# cdhash, so access survives rebuilds after one «Always Allow». Prefer it when the
# login keychain has one; otherwise fall back to the local self-signed identity.
APPLE_DEV="$(security find-identity -v -p codesigning 2>/dev/null | sed -n 's/^ *[0-9]*) [0-9A-F]* "\(Apple Development: [^"]*\)"$/\1/p' | head -1)"
IDENTITY="${GORA_SIGNING_IDENTITY:-${APPLE_DEV:-Gora Local Code Signing}}"
ENTITLEMENTS="${GORA_ENTITLEMENTS:-$(cd "$(dirname "$0")/.." && pwd)/build/entitlements.mac.plist}"

[ -d "$APP" ] || { echo "no app bundle at $APP" >&2; exit 1; }
# An Apple-issued identity lives in the login keychain; only the local one needs
# its dedicated keychain unlocked and added to the search list.
if [ "$IDENTITY" = "Gora Local Code Signing" ]; then
[ -f "$KEYCHAIN" ] || { echo "signing keychain missing: $KEYCHAIN" >&2; exit 1; }
# Keep the task-owned build credential out of process argv/environment and
# command output. This unlocks only the dedicated signing keychain.
python3 - "$SIGNING_DIR/keychain-password" "$KEYCHAIN" <<'PY'
import os, pty, select, subprocess, sys, time
from pathlib import Path
password = bytearray(Path(sys.argv[1]).read_bytes().strip())
master, slave = pty.openpty()
child = subprocess.Popen(['/usr/bin/security', 'unlock-keychain', sys.argv[2]], stdin=slave, stdout=slave, stderr=slave, close_fds=True)
os.close(slave)
sent = False
try:
    deadline = time.monotonic() + 20
    while child.poll() is None and time.monotonic() < deadline:
        if select.select([master], [], [], 0.2)[0]:
            try:
                prompt = os.read(master, 8192)
            except OSError:
                break
            if b'password' in prompt.lower() and not sent:
                os.write(master, password + b'\n')
                sent = True
    if child.poll() is None:
        child.terminate()
        child.wait(timeout=3)
    if child.returncode:
        raise SystemExit('Dedicated signing keychain could not be unlocked')
finally:
    for index in range(len(password)):
        password[index] = 0
    os.close(master)
PY

# codesign only resolves identities from the user's keychain search list, so the
# dedicated keychain is added for the duration of signing and always removed again.
ORIGINAL_KEYCHAINS=("${(@f)$(security list-keychains -d user | tr -d '" ' )}")
restore_keychains() { security list-keychains -d user -s "${ORIGINAL_KEYCHAINS[@]}"; }
trap restore_keychains EXIT
security list-keychains -d user -s "${ORIGINAL_KEYCHAINS[@]}" "$KEYCHAIN"
fi

sign() {
  codesign --force --timestamp=none --options runtime --entitlements "$ENTITLEMENTS" \
    --sign "$IDENTITY" "$1"
}

# Inside-out: loose Mach-O files, then frameworks/helpers, then the app itself.
find "$APP/Contents" -type f \( -name "*.dylib" -o -name "*.node" -o -perm -u+x \) -print0 |
  while IFS= read -r -d '' file; do
    if file -b "$file" | grep -q "Mach-O"; then sign "$file"; fi
  done
find "$APP/Contents/Frameworks" -maxdepth 1 \( -name "*.framework" -o -name "*.app" \) -print0 |
  while IFS= read -r -d '' bundle; do sign "$bundle"; done
sign "$APP"

codesign --verify --deep --strict "$APP"
codesign -dr - "$APP" 2>&1 | sed -n 's/^designated => /designated requirement: /p'
codesign -dvv "$APP" 2>&1 | sed -n 's/^TeamIdentifier=/team: /p'
