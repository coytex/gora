#!/usr/bin/env bash
# One-time, idempotent install of the Gora phone pairing helper. Run as root on
# the Gora host:
#   sudo GORA_ENROLL_PUBKEY="ssh-ed25519 AAAA... gora-enroll" bash deploy/host/install-pair-helper.sh
#
# GORA_ENROLL_PUBKEY        (required) the PUBLIC half of the app-embedded
#                           enrollment keypair. The Gora Mobile app ships the
#                           PRIVATE half; it is forced-command-only and useless
#                           without a one-time pair code.
# GORA_PAIR_INTERNAL_SECRET (optional) shared secret for the gora-server
#                           /internal/pair/consume call. Generated if unset.
# GORA_TUNNEL_USER          (default gora-tunnel)
# GORA_ENROLL_USER          (default gora-enroll)
# GORA_SERVER_URL           (default http://127.0.0.1:4820)
set -euo pipefail

[ "$(id -u)" -eq 0 ] || { echo "run as root" >&2; exit 1; }
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

ENROLL_USER="${GORA_ENROLL_USER:-gora-enroll}"
TUNNEL_USER="${GORA_TUNNEL_USER:-gora-tunnel}"
SERVER_URL="${GORA_SERVER_URL:-http://127.0.0.1:4820}"
LIBDIR=/usr/local/lib/gora-pair-helper
CONF=/etc/gora-pair-helper
PUBKEY="${GORA_ENROLL_PUBKEY:-}"

[ -n "$PUBKEY" ] || { echo "GORA_ENROLL_PUBKEY is required (the public half of the app-embedded enrollment key)" >&2; exit 1; }
# Reject anything that is not a single key line (no newline / option injection).
case "$PUBKEY" in
  *$'\n'*|*$'\r'*) echo "GORA_ENROLL_PUBKEY must be a single line" >&2; exit 1;;
  ssh-ed25519\ *|ssh-rsa\ *|ecdsa-sha2-*\ *) : ;;
  *) echo "GORA_ENROLL_PUBKEY must be an OpenSSH public key line" >&2; exit 1;;
esac

# ── Users ────────────────────────────────────────────────────────────────────
# gora-tunnel: the fixed account every device tunnels through. Its home holds
# the authorized_keys the helper appends to.
if ! id "$TUNNEL_USER" >/dev/null 2>&1; then
  useradd -r -m -d "/home/$TUNNEL_USER" -s /usr/sbin/nologin "$TUNNEL_USER"
fi
TUNNEL_HOME="$(getent passwd "$TUNNEL_USER" | cut -d: -f6)"
install -d -o "$TUNNEL_USER" -g "$TUNNEL_USER" -m 0700 "$TUNNEL_HOME/.ssh"
if [ ! -e "$TUNNEL_HOME/.ssh/authorized_keys" ]; then
  install -o "$TUNNEL_USER" -g "$TUNNEL_USER" -m 0600 /dev/null "$TUNNEL_HOME/.ssh/authorized_keys"
fi
chmod 0600 "$TUNNEL_HOME/.ssh/authorized_keys"
chown "$TUNNEL_USER:$TUNNEL_USER" "$TUNNEL_HOME/.ssh/authorized_keys"

# gora-enroll: the enrollment account. Its only capability is the forced
# command below; the shell exists solely so sshd can exec that command.
if ! id "$ENROLL_USER" >/dev/null 2>&1; then
  useradd -r -m -d "/home/$ENROLL_USER" -s /bin/sh "$ENROLL_USER"
fi
ENROLL_HOME="$(getent passwd "$ENROLL_USER" | cut -d: -f6)"
install -d -o "$ENROLL_USER" -g "$ENROLL_USER" -m 0700 "$ENROLL_HOME/.ssh"
# Pin the app-embedded enrollment key under a forced command. restrict disables
# ports/pty/agent/X11; the explicit no-* options document the same intent.
printf 'restrict,command="/usr/local/bin/gora-enroll",no-port-forwarding,no-X11-forwarding,no-agent-forwarding,no-pty %s\n' "$PUBKEY" \
  > "$ENROLL_HOME/.ssh/authorized_keys"
chmod 0600 "$ENROLL_HOME/.ssh/authorized_keys"
chown "$ENROLL_USER:$ENROLL_USER" "$ENROLL_HOME/.ssh/authorized_keys"

# ── Programs ─────────────────────────────────────────────────────────────────
install -d -o root -g root -m 0755 "$LIBDIR"
install -o root -g root -m 0755 "$HERE/gora-pair-helper.py" "$LIBDIR/helper.py"
install -o root -g root -m 0755 "$HERE/gora-enroll" /usr/local/bin/gora-enroll

# ── Config + shared secret ───────────────────────────────────────────────────
install -d -o root -g root -m 0750 "$CONF"
SECRET="${GORA_PAIR_INTERNAL_SECRET:-}"
if [ -z "$SECRET" ]; then
  if [ -s "$CONF/secret" ]; then
    SECRET="$(cat "$CONF/secret")"
  else
    SECRET="$(head -c 32 /dev/urandom | base64 | tr -d '=+/' | cut -c1-40)"
  fi
fi
printf '%s' "$SECRET" > "$CONF/secret"
chown root:root "$CONF/secret"; chmod 0600 "$CONF/secret"

cat > "$CONF/config.json" <<JSON
{
  "allowed_user": "$ENROLL_USER",
  "tunnel_user": "$TUNNEL_USER",
  "authorized_keys": "$TUNNEL_HOME/.ssh/authorized_keys",
  "permit_open": "127.0.0.1:4820",
  "gora_server_url": "$SERVER_URL",
  "pair_secret_file": "$CONF/secret",
  "key_ttl_seconds": 7776000
}
JSON
chown root:root "$CONF/config.json"; chmod 0640 "$CONF/config.json"

install -o root -g root -m 0644 "$HERE/gora-pair-helper.service" /etc/systemd/system/gora-pair-helper.service

systemctl daemon-reload
systemctl enable gora-pair-helper
systemctl restart gora-pair-helper
sleep 1
systemctl --no-pager --lines=5 status gora-pair-helper || true

cat <<MSG

gora-pair-helper installed.

Give gora-server the SAME shared secret so /internal/pair/consume accepts the
helper. In deploy/server/compose.yml, on the gora-server service:
    environment:
      GORA_PAIR_INTERNAL_SECRET: "$SECRET"
      GORA_PAIR_HOST: "<the public SSH host the phone reaches>"
      GORA_PAIR_SSH_PORT: "22"
      GORA_PAIR_HOST_FINGERPRINT: "<SHA256:... of the host key>"
Then restart: docker compose -f deploy/server/compose.yml up -d

The app-embedded enrollment key's PUBLIC half is pinned for $ENROLL_USER.
Keep the PRIVATE half only in the Gora Mobile build.
MSG
