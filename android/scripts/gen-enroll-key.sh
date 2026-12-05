#!/usr/bin/env bash
# Generates a throwaway enrolment key pair for a LOCAL test build into ./.pairing (git-ignored) and prints the
# export line to use. Pairing needs the matching public key on your server's pairing helper.
# Never commit the private key and never reuse one key across installations you do not control.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/.." && pwd)"
KEY="$ROOT/.pairing/enroll_ed25519"
mkdir -p "$ROOT/.pairing"
chmod 700 "$ROOT/.pairing"
if [ ! -f "$KEY" ]; then
  ssh-keygen -q -t ed25519 -N "" -C "gora-mobile-local-build" -f "$KEY"
  echo "created $KEY (and $KEY.pub)" >&2
else
  echo "reusing $KEY" >&2
fi
echo "export GORA_ENROLL_KEY=\"$KEY\""
