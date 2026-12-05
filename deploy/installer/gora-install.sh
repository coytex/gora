#!/usr/bin/env bash
# Gora server installer: the script the desktop app ships and runs on the host (as root, over ssh).
#   gora-install.sh probe                 read-only facts about the machine (key=value lines)
#   gora-install.sh step <id>             run one idempotent step (apt base docker user image pair tunnel compose
#                                          firewall keepawake tailscale harden)
#   gora-install.sh tailscale-status      state / ip / login url of tailscale
#   gora-install.sh read-code             print the one-time bootstrap code (the server writes it on first start)
#   gora-install.sh status                print state of every step
#   gora-install.sh rollback              remove only what this installer created
#
# Every step checks whether it is already done, writes its mark under /var/lib/gora-installer/state and logs to
# /var/lib/gora-installer/install.log. Settings arrive as GORA_* environment variables (never on the command line).
# The script never prints secrets; the bootstrap code is printed only by `read-code`.
# No pipefail on purpose: `cmd | grep -q` would turn grep's early exit (SIGPIPE) into a false failure.
set -u

ROOT_DIR=/var/lib/gora-installer
STATE_DIR="$ROOT_DIR/state"
LOG_FILE="$ROOT_DIR/install.log"
GORA_HOME="${GORA_HOME_DIR:-/srv/gora}"
HOST_DIR="$ROOT_DIR/host"
COMPOSE_SRC="$ROOT_DIR/compose.yml"
COMPOSE_DST="$GORA_HOME/runtime/compose.yml"
ENV_FILE="$GORA_HOME/secrets/gora-server.env"
PAIR_SECRET_FILE="$GORA_HOME/secrets/pair-secret"
TUNNEL_USER="${GORA_TUNNEL_USER:-gora-tunnel}"
SERVICE_USER="${GORA_SERVICE_USER:-gora}"
CONTAINER=gora-server

init_state() {
  mkdir -p "$STATE_DIR"
  chmod 0700 "$ROOT_DIR" 2>/dev/null || true
  touch "$LOG_FILE"; chmod 0600 "$LOG_FILE" 2>/dev/null || true
}
# Non-secret settings written by the desktop (image, options, public keys).
[ -r "$ROOT_DIR/env" ] && . "$ROOT_DIR/env"

log() { printf '%s %s\n' "$(date -u +%H:%M:%S)" "$*" >> "$LOG_FILE"; }
say() { printf '%s\n' "$*"; }
have() { command -v "$1" >/dev/null 2>&1; }
mark() { printf '%s\n' "${2:-1}" > "$STATE_DIR/$1"; }
marked() { [ -e "$STATE_DIR/$1" ]; }
export DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a NEEDRESTART_SUSPEND=1

mem_kb() { awk '/^MemTotal:/ {print $2}' /proc/meminfo; }
mem_mb() { echo $(( $(mem_kb) / 1024 )); }
ssh_port() {
  # The port the desktop connected through wins: it is the one that is known to be reachable.
  [ -n "${GORA_SSH_PORT:-}" ] && { echo "$GORA_SSH_PORT"; return; }
  local p
  p="$( (sshd -T 2>/dev/null || true) | awk '/^port / {print $2; exit}')"
  [ -n "$p" ] || p="$( (ss -ltnH 2>/dev/null || true) | awk '{n=split($4,a,":"); if ($0 ~ /sshd/) print a[n]}' | head -n1)"
  echo "${p:-22}"
}

# ── probe ────────────────────────────────────────────────────────────────────
cmd_probe() {
  local id="" ver="" name="" f
  if [ -r /etc/os-release ]; then id="$(. /etc/os-release; echo "${ID:-}")"; ver="$(. /etc/os-release; echo "${VERSION_ID:-}")"; name="$(. /etc/os-release; echo "${PRETTY_NAME:-}")"; fi
  say "os_id=$id"; say "os_version=$ver"; say "os_name=$name"
  say "arch=$(uname -m)"
  say "cpus=$(nproc 2>/dev/null || echo 1)"
  say "mem_mb=$(mem_mb)"
  local target=/srv; [ -d /srv ] || target=/
  say "disk_free_gb=$(df -Pk "$target" 2>/dev/null | awk 'NR==2 {print int($4/1048576)}')"
  say "virt=$( (systemd-detect-virt 2>/dev/null || echo none) | head -n1)"
  say "container=$( (systemd-detect-virt -c 2>/dev/null || echo none) | head -n1)"
  if [ -d /run/systemd/system ]; then say "systemd=1"; else say "systemd=0"; fi
  if [ "$(stat -fc %T /sys/fs/cgroup 2>/dev/null)" = cgroup2fs ]; then say "cgroup2=1"; else say "cgroup2=0"; fi
  if getent hosts download.docker.com >/dev/null 2>&1 || getent hosts deb.debian.org >/dev/null 2>&1; then say "internet=1"; else say "internet=0"; fi
  if have docker; then say "docker=1"; else say "docker=0"; fi
  local busy=""
  for p in 80 443 4820; do
    if (ss -ltnH 2>/dev/null || true) | awk '{print $4}' | grep -Eq "[:.]$p\$"; then busy="$busy $p"; fi
  done
  say "busy_ports=${busy# }"
  local installed=0
  marked complete && installed=1
  if have docker && docker ps -a --format '{{.Names}}' 2>/dev/null | grep -qx "$CONTAINER"; then installed=1; fi
  say "gora_installed=$installed"
  if [ -e /var/run/reboot-required ]; then say "reboot_required=1"; else say "reboot_required=0"; fi
  local sleepy=0
  if [ -d /run/systemd/system ] && [ -e /sys/power/state ]; then
    [ "$(systemctl is-enabled sleep.target 2>/dev/null)" = masked ] || sleepy=1
  fi
  say "sleep_possible=$sleepy"
  if ls /sys/class/power_supply/BAT* >/dev/null 2>&1; then say "laptop=1"; else say "laptop=0"; fi
  local dev; dev="$(ip route show default 2>/dev/null | awk '{for(i=1;i<NF;i++) if ($i=="dev") {print $(i+1); exit}}')"
  [ -n "$dev" ] && say "mac=$(cat "/sys/class/net/$dev/address" 2>/dev/null)"
  say "lan_ips=$(hostname -I 2>/dev/null | tr -s ' ' ',' | sed 's/,$//')"
  say "hostname=$(hostname 2>/dev/null)"
  say "ssh_port=$(ssh_port)"
  if have tailscale; then
    if [ "$(tailscale status --json 2>/dev/null | python3 -c 'import sys,json;print(json.load(sys.stdin).get("BackendState",""))' 2>/dev/null)" = Running ]; then say "tailscale=running"; else say "tailscale=installed"; fi
  else say "tailscale=absent"; fi
  if have cloudflared; then say "cloudflared=1"; else say "cloudflared=0"; fi
  if have wg; then say "wireguard=1"; else say "wireguard=0"; fi
  say "swap_mb=$(awk '/^SwapTotal:/ {print int($2/1024)}' /proc/meminfo)"
}

# ── steps ────────────────────────────────────────────────────────────────────
step_apt() {
  have apt-get || { say "apt-get is not available on this system"; return 20; }
  # Wait for another package manager (unattended-upgrades, first boot) for up to 5 minutes.
  local opts=(-o DPkg::Lock::Timeout=300 -o Acquire::Retries=3)
  apt-get "${opts[@]}" update >> "$LOG_FILE" 2>&1 || return 21
  if [ "${GORA_UPGRADE:-1}" = 1 ]; then
    apt-get "${opts[@]}" -y -o Dpkg::Options::=--force-confold -o Dpkg::Options::=--force-confdef upgrade >> "$LOG_FILE" 2>&1 || return 22
  fi
}
step_base() {
  local pk=(ca-certificates curl gnupg)
  [ "${GORA_FIREWALL:-0}" = 1 ] && pk+=(ufw)
  if [ -d /run/systemd/system ]; then pk+=(unattended-upgrades); fi
  apt-get -o DPkg::Lock::Timeout=300 -y install --no-install-recommends "${pk[@]}" >> "$LOG_FILE" 2>&1 || return 23
}
step_docker() {
  if have docker && docker version >/dev/null 2>&1; then log "docker already installed"; return 0; fi
  local id codename
  id="$(. /etc/os-release; echo "$ID")"; codename="$(. /etc/os-release; echo "${VERSION_CODENAME:-}")"
  case "$id" in ubuntu|debian) : ;; *) say "unsupported distribution $id"; return 24;; esac
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL "https://download.docker.com/linux/$id/gpg" -o /etc/apt/keyrings/docker.asc >> "$LOG_FILE" 2>&1 || return 25
  chmod a+r /etc/apt/keyrings/docker.asc
  printf 'deb [arch=%s signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/%s %s stable\n' "$(dpkg --print-architecture)" "$id" "$codename" > /etc/apt/sources.list.d/docker.list
  mark created.docker-repo
  apt-get -o DPkg::Lock::Timeout=300 update >> "$LOG_FILE" 2>&1 || return 25
  apt-get -o DPkg::Lock::Timeout=300 -y install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin >> "$LOG_FILE" 2>&1 || return 26
  mark created.docker
  if [ -d /run/systemd/system ]; then systemctl enable --now docker >> "$LOG_FILE" 2>&1 || return 27; fi
  docker version >/dev/null 2>&1 || return 27
}
# The container runs as the image own user (gora, 999:995 in the Gora image), never as whatever uid the host gave
# its service user: inside the container that uid has no passwd entry (os.userInfo, ssh and git all need one).
IMAGE_DEFAULT_UID=999
IMAGE_DEFAULT_GID=995
SVC_UID=$IMAGE_DEFAULT_UID; SVC_GID=$IMAGE_DEFAULT_GID
resolve_ids() {
  # Ask the image itself when it is already on the host; fall back to the known ids.
  SVC_UID=$IMAGE_DEFAULT_UID; SVC_GID=$IMAGE_DEFAULT_GID
  have docker && [ -n "${GORA_IMAGE_REF:-}" ] && docker image inspect "$GORA_IMAGE_REF" >/dev/null 2>&1 || return 0
  local u g
  u="$(timeout 60 docker run --rm --pull never --network none --entrypoint id "$GORA_IMAGE_REF" -u 2>/dev/null | head -n1)"
  g="$(timeout 60 docker run --rm --pull never --network none --entrypoint id "$GORA_IMAGE_REF" -g 2>/dev/null | head -n1)"
  case "$u" in ""|*[!0-9]*) return 0;; esac
  case "$g" in ""|*[!0-9]*) return 0;; esac
  # An image whose default user is root says nothing about the service account: keep the known ids.
  if [ "$u" -gt 0 ] && [ "$g" -gt 0 ]; then SVC_UID=$u; SVC_GID=$g; fi
}
fix_ownership() {
  # Idempotent: hosts installed with the wrong uid get their data handed to the container user. Numeric ids on purpose.
  local d
  for d in "$GORA_HOME" "$GORA_HOME"/{profile,vault-staging,files}; do
    [ -e "$d" ] || continue
    if [ "$d" = "$GORA_HOME" ]; then chown "$SVC_UID:$SVC_GID" "$d"; continue; fi
    if [ -n "$(find "$d" \( ! -uid "$SVC_UID" -o ! -gid "$SVC_GID" \) -print -quit 2>/dev/null)" ]; then
      chown -R -h "$SVC_UID:$SVC_GID" "$d" >> "$LOG_FILE" 2>&1 || return 31
    fi
  done
}
step_user() {
  resolve_ids
  if ! id "$SERVICE_USER" >/dev/null 2>&1; then
    if ! getent passwd "$SVC_UID" >/dev/null 2>&1 && ! getent group "$SVC_GID" >/dev/null 2>&1 && ! getent group "$SERVICE_USER" >/dev/null 2>&1; then
      groupadd -g "$SVC_GID" "$SERVICE_USER" >> "$LOG_FILE" 2>&1 || return 30
      mark created.group
      useradd -r -m -d "$GORA_HOME" -s /usr/sbin/nologin -u "$SVC_UID" -g "$SVC_GID" "$SERVICE_USER" >> "$LOG_FILE" 2>&1 || return 30
    else
      # The image ids are taken on this host: the user gets any free id, the container and the data still use the image ids.
      log "ids $SVC_UID:$SVC_GID are taken on this host; the host $SERVICE_USER gets other ids"
      useradd -r -m -d "$GORA_HOME" -s /usr/sbin/nologin "$SERVICE_USER" >> "$LOG_FILE" 2>&1 || return 30
    fi
    mark created.user
  fi
  [ -e "$GORA_HOME" ] || mark created.dirs
  mkdir -p "$GORA_HOME"/{profile,vault-staging,files,runtime} "$GORA_HOME/secrets"
  fix_ownership || return 31
  chown root:root "$GORA_HOME/secrets" "$GORA_HOME/runtime"; chmod 0700 "$GORA_HOME/secrets"
  # Secrets are made here and never leave the host.
  if [ ! -s "$PAIR_SECRET_FILE" ]; then
    head -c 32 /dev/urandom | base64 | tr -d '=+/' | cut -c1-40 > "$PAIR_SECRET_FILE"
    chmod 0600 "$PAIR_SECRET_FILE"
  fi
  # Small machines get a swap file so a memory spike does not kill the server.
  if [ "$(mem_mb)" -lt 4096 ] && [ "$(awk '/^SwapTotal:/ {print $2}' /proc/meminfo)" = 0 ] && [ ! -e /swapfile ] && [ "${GORA_CONTAINER:-none}" = none ]; then
    if fallocate -l 2G /swapfile 2>/dev/null && chmod 0600 /swapfile && mkswap /swapfile >/dev/null 2>&1 && swapon /swapfile 2>/dev/null; then
      grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
      mark created.swap
    else
      rm -f /swapfile; log "swap file could not be created"
    fi
  fi
}
step_image() {
  # An image that was already on the host is not ours to remove again.
  if ! marked created.image && ! docker image inspect "$GORA_IMAGE_REF" >/dev/null 2>&1; then image_new=1; else image_new=0; fi
  case "${GORA_IMAGE_MODE:-pull}" in
    pull)
      docker pull "$GORA_IMAGE_REF" >> "$LOG_FILE" 2>&1 || return 40
      if [ -n "${GORA_IMAGE_DIGEST:-}" ]; then
        docker image inspect --format '{{json .RepoDigests}}' "$GORA_IMAGE_REF" 2>/dev/null | grep -q "$GORA_IMAGE_DIGEST" || return 41
      fi;;
    load)
      [ -s "$ROOT_DIR/image.tar" ] || return 40
      if [ -n "${GORA_IMAGE_SHA256:-}" ]; then
        [ "$(sha256sum "$ROOT_DIR/image.tar" | awk '{print $1}')" = "$GORA_IMAGE_SHA256" ] || return 41
      fi
      local loaded_out loaded_ref
      loaded_out="$(docker load -i "$ROOT_DIR/image.tar" 2>&1)" || { printf '%s\n' "$loaded_out" >> "$LOG_FILE"; return 40; }
      printf '%s\n' "$loaded_out" >> "$LOG_FILE"
      # An image file picked by the owner may carry any tag: give it the one the compose file expects.
      loaded_ref="$(printf '%s\n' "$loaded_out" | sed -n 's/^Loaded image: //p' | tail -1)"
      if [ -n "$loaded_ref" ] && [ "$loaded_ref" != "$GORA_IMAGE_REF" ]; then docker tag "$loaded_ref" "$GORA_IMAGE_REF" >> "$LOG_FILE" 2>&1 || return 40; fi
      docker image inspect "$GORA_IMAGE_REF" >/dev/null 2>&1 || return 40
      rm -f "$ROOT_DIR/image.tar";;
    present) docker image inspect "$GORA_IMAGE_REF" >/dev/null 2>&1 || return 40;;
    *) return 40;;
  esac
  [ "$image_new" = 1 ] && mark created.image
  return 0
}
step_pair() {
  [ -n "${GORA_ENROLL_PUBKEY:-}" ] || { say "skipped: this build has no phone-pairing key"; return 0; }
  [ -d /run/systemd/system ] || have systemctl || { say "skipped: no systemd"; return 0; }
  [ -s "$PAIR_SECRET_FILE" ] || return 50
  have python3 || apt-get -o DPkg::Lock::Timeout=300 -y install --no-install-recommends python3 >> "$LOG_FILE" 2>&1 || return 50
  id "$TUNNEL_USER" >/dev/null 2>&1 || mark created.tunnel-user
  id "${GORA_ENROLL_USER:-gora-enroll}" >/dev/null 2>&1 || mark created.enroll-user
  GORA_ENROLL_PUBKEY="$GORA_ENROLL_PUBKEY" GORA_PAIR_INTERNAL_SECRET="$(cat "$PAIR_SECRET_FILE")" \
    bash "$HOST_DIR/install-pair-helper.sh" >> "$LOG_FILE" 2>&1 || return 51
  mark created.pair-helper
}
step_tunnel() {
  [ -n "${GORA_DEVICE_PUBKEY:-}" ] || return 60
  case "$GORA_DEVICE_PUBKEY" in *$'\n'*|*\"*) return 60;; ssh-ed25519\ *|ssh-rsa\ *|ecdsa-sha2-*\ *) : ;; *) return 60;; esac
  if ! id "$TUNNEL_USER" >/dev/null 2>&1; then
    useradd -r -m -d "/home/$TUNNEL_USER" -s /usr/sbin/nologin "$TUNNEL_USER" >> "$LOG_FILE" 2>&1 || return 61
    mark created.tunnel-user
  fi
  local home ak
  home="$(getent passwd "$TUNNEL_USER" | cut -d: -f6)"; ak="$home/.ssh/authorized_keys"
  install -d -o "$TUNNEL_USER" -g "$TUNNEL_USER" -m 0700 "$home/.ssh"
  [ -e "$ak" ] || install -o "$TUNNEL_USER" -g "$TUNNEL_USER" -m 0600 /dev/null "$ak"
  local blob; blob="$(printf '%s' "$GORA_DEVICE_PUBKEY" | awk '{print $2}')"
  if ! grep -qF "$blob" "$ak"; then
    # restrict switches everything off; port-forwarding + permitopen allow exactly the Gora port on loopback.
    # permitlisten on a privileged port (the account is not root) stops the key from opening -R listeners on the server.
    printf 'restrict,port-forwarding,permitopen="127.0.0.1:4820",permitlisten="127.0.0.1:1" %s\n' "$GORA_DEVICE_PUBKEY" >> "$ak"
  fi
  chmod 0600 "$ak"; chown "$TUNNEL_USER:$TUNNEL_USER" "$ak"
}
# Memory limits of the container from the host's RAM in MB. Hosts under 4 GB keep more for the system, get a smaller
# Node heap (agents, git and the tunnel need room outside it) and may use 1 GB of swap on top of the memory limit.
compute_limits() {
  local mb="$1" pct=75 heap_pct=70 limit heap swap
  if [ "$mb" -lt 4096 ]; then pct=70; heap_pct=60; fi
  limit=$(( mb * pct / 100 )); heap=$(( limit * heap_pct / 100 )); [ "$heap" -gt 16384 ] && heap=16384
  swap=$limit; [ "$mb" -lt 4096 ] && swap=$(( limit + 1024 ))
  echo "limit=$limit heap=$heap swap=$swap"
}
cmd_limits() {
  local mb="${1:-$(mem_mb)}"
  case "$mb" in ''|*[!0-9]*) echo "usage: gora-install.sh limits <ram-mb>" >&2; return 2;; esac
  compute_limits "$mb"
}
step_compose() {
  [ -s "$COMPOSE_SRC" ] || return 70
  have docker || return 70
  local mb limit heap swap limits
  # A retry of this step alone must repair a host installed with the wrong uid: ids from the image, data re-chowned.
  resolve_ids
  mkdir -p "$GORA_HOME"/{profile,vault-staging,files}
  fix_ownership || return 31
  mb="$(mem_mb)"; limits="$(compute_limits "$mb")"
  limit="${limits#limit=}"; limit="${limit%% *}"; heap="${limits#*heap=}"; heap="${heap%% *}"; swap="${limits#*swap=}"
  install -m 0644 "$COMPOSE_SRC" "$COMPOSE_DST"
  local fp=""
  if [ -r /etc/ssh/ssh_host_ed25519_key.pub ]; then fp="$(ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub 2>/dev/null | awk '{print $2}')"; fi
  umask 077
  {
    echo "GORA_IMAGE=$GORA_IMAGE_REF"
    echo "GORA_UID=$SVC_UID"; echo "GORA_GID=$SVC_GID"
    echo "GORA_MEM_LIMIT=${limit}m"; echo "GORA_MEMSWAP_LIMIT=${swap}m"; echo "GORA_NODE_HEAP_MB=$heap"
    echo "GORA_DATA_DIR=$GORA_HOME"
    echo "GORA_PAIR_INTERNAL_SECRET=$(cat "$PAIR_SECRET_FILE")"
    [ -n "${GORA_PAIR_HOST:-}" ] && echo "GORA_PAIR_HOST=$GORA_PAIR_HOST"
    echo "GORA_PAIR_SSH_PORT=${GORA_PAIR_SSH_PORT:-$(ssh_port)}"
    [ -n "$fp" ] && echo "GORA_PAIR_HOST_FINGERPRINT=$fp"
  } > "$ENV_FILE"
  chmod 0600 "$ENV_FILE"
  mark created.container
  docker compose -p gora -f "$COMPOSE_DST" --env-file "$ENV_FILE" up -d >> "$LOG_FILE" 2>&1 || return 71
  local i
  for i in $(seq 1 60); do
    if curl -fsS -m 3 http://127.0.0.1:4820/health >/dev/null 2>&1; then return 0; fi
    sleep 2
  done
  say "gora did not become ready within 2 minutes"
  return 72
}
# Every port sshd really listens on, plus the port the desktop connected through (it may be a router forward, so it
# can differ from sshd's own). Locking out the one the owner is using would cut the installation off mid-run.
ssh_ports() {
  {
    (sshd -T 2>/dev/null || true) | awk '/^port / {print $2}'
    (ss -ltnpH 2>/dev/null || true) | awk '/sshd/ {n=split($4,a,":"); print a[n]}'
    ssh_port
  } | grep -E '^[0-9]+$' | sort -un | tr '\n' ' ' | sed 's/ $//'
}
step_firewall() {
  have ufw || return 80
  local p
  # First run only: remember whether the owner already had an active firewall, so rollback does not switch it off.
  # A forced re-run must not record "was active" because of the firewall this installer switched on itself.
  if ! marked created.ufw; then
    ufw status 2>/dev/null | grep -q '^Status: active' && mark created.ufw-was-active
    : > "$STATE_DIR/created.ufw"
  fi
  # `ufw allow`, not `ufw limit`: the installer polls over a new ssh connection every few seconds and the phone and
  # desktop tunnels reconnect from one shared address; the 6-connections-in-30-seconds rule of `limit` locks them out.
  for p in $(ssh_ports); do
    # A rule the owner already had is theirs: not added again, so not removed by rollback either.
    if ! ufw status 2>/dev/null | grep -Eq "^$p/tcp[[:space:]]+ALLOW" || grep -qx "$p" "$STATE_DIR/created.ufw"; then
      ufw allow "$p/tcp" >> "$LOG_FILE" 2>&1 || return 81
      grep -qx "$p" "$STATE_DIR/created.ufw" || echo "$p" >> "$STATE_DIR/created.ufw"
    fi
  done
  # An already active firewall keeps its own default policies; only a fresh one gets deny-incoming.
  if ! marked created.ufw-was-active; then
    ufw default deny incoming >> "$LOG_FILE" 2>&1
    ufw default allow outgoing >> "$LOG_FILE" 2>&1
    ufw --force enable >> "$LOG_FILE" 2>&1 || return 82
  fi
  return 0
}
step_keepawake() {
  [ -d /run/systemd/system ] || { say "skipped: no systemd"; return 0; }
  systemctl mask sleep.target suspend.target hibernate.target hybrid-sleep.target >> "$LOG_FILE" 2>&1 || return 90
  install -d /etc/systemd/logind.conf.d
  printf '[Login]\nHandleLidSwitch=ignore\nHandleLidSwitchExternalPower=ignore\nHandleLidSwitchDocked=ignore\nIdleAction=ignore\n' > /etc/systemd/logind.conf.d/gora-nosleep.conf
  mark created.keepawake
}
step_tailscale() {
  local id codename
  id="$(. /etc/os-release; echo "$ID")"; codename="$(. /etc/os-release; echo "${VERSION_CODENAME:-}")"
  if ! have tailscale; then
    install -m 0755 -d /usr/share/keyrings
    curl -fsSL "https://pkgs.tailscale.com/stable/$id/$codename.noarmor.gpg" -o /usr/share/keyrings/tailscale-archive-keyring.gpg >> "$LOG_FILE" 2>&1 || return 100
    curl -fsSL "https://pkgs.tailscale.com/stable/$id/$codename.tailscale-keyring.list" -o /etc/apt/sources.list.d/tailscale.list >> "$LOG_FILE" 2>&1 || return 100
    apt-get -o DPkg::Lock::Timeout=300 update >> "$LOG_FILE" 2>&1 || return 101
    apt-get -o DPkg::Lock::Timeout=300 -y install tailscale >> "$LOG_FILE" 2>&1 || return 101
    mark created.tailscale
  fi
  [ -d /run/systemd/system ] && systemctl enable --now tailscaled >> "$LOG_FILE" 2>&1
  # Sign-in needs the owner in a browser: `tailscale up` stays in the background and prints a login link.
  if [ "$(tailscale status --json 2>/dev/null | python3 -c 'import sys,json;print(json.load(sys.stdin).get("BackendState",""))' 2>/dev/null)" != Running ]; then
    : > "$ROOT_DIR/tailscale-up.log"
    nohup timeout 900 tailscale up --accept-dns=false --hostname="${GORA_TAILSCALE_HOSTNAME:-gora}" > "$ROOT_DIR/tailscale-up.log" 2>&1 < /dev/null &
    sleep 3
  fi
}
cmd_tailscale_status() {
  have tailscale || { say "state=absent"; return 0; }
  local st; st="$(tailscale status --json 2>/dev/null | python3 -c 'import sys,json;d=json.load(sys.stdin);print(d.get("BackendState",""));print((d.get("TailscaleIPs") or [""])[0]);print((d.get("Self") or {}).get("DNSName",""))' 2>/dev/null)"
  say "state=$(echo "$st" | sed -n 1p)"; say "ip=$(echo "$st" | sed -n 2p)"; say "dns=$(echo "$st" | sed -n 3p | sed 's/\.$//')"
  say "url=$(grep -Eo 'https://login\.tailscale\.com/[A-Za-z0-9/_-]+' "$ROOT_DIR/tailscale-up.log" 2>/dev/null | head -n1)"
}
step_harden() {
  # Only the engine calls this, after a fresh key login of the same user has worked.
  local dropin=/etc/ssh/sshd_config.d/00-gora-nopassword.conf
  [ -d /etc/ssh/sshd_config.d ] && grep -Eq '^\s*Include\s+/etc/ssh/sshd_config.d' /etc/ssh/sshd_config || return 110
  printf 'PasswordAuthentication no\nKbdInteractiveAuthentication no\n' > "$dropin"
  if have sshd && ! sshd -t >> "$LOG_FILE" 2>&1; then rm -f "$dropin"; return 111; fi
  # The first value wins in sshd: if the main file sets PasswordAuthentication before the Include line, the drop-in
  # is not effective. Check the effective configuration instead of trusting the file we wrote.
  if have sshd && ! sshd -T 2>/dev/null | grep -qi '^passwordauthentication no'; then
    rm -f "$dropin"; log "harden: the main sshd_config overrides the drop-in"; return 112
  fi
  mark created.harden
  if [ -d /run/systemd/system ]; then systemctl reload ssh >> "$LOG_FILE" 2>&1 || systemctl reload sshd >> "$LOG_FILE" 2>&1 || true; fi
}
cmd_read_code() {
  local f="$GORA_HOME/profile/bootstrap-code"
  [ -s "$f" ] || { say "no-code"; return 1; }
  cat "$f"
}

# ── runner ───────────────────────────────────────────────────────────────────
run_step() {
  local id="$1" fn rc
  fn="step_${id}"
  declare -F "$fn" >/dev/null || { say "unknown step $id"; return 2; }
  if marked "done.$id" && [ "${GORA_FORCE:-0}" != 1 ]; then say "already-done"; return 0; fi
  rm -f "$STATE_DIR/failed.$id"
  mark "running.$id" "$(date +%s)"
  log "step $id: start"
  "$fn"; rc=$?
  rm -f "$STATE_DIR/running.$id"
  if [ "$rc" -eq 0 ]; then mark "done.$id" "$(date +%s)"; log "step $id: done"
  else mark "failed.$id" "$rc"; log "step $id: failed ($rc)"; fi
  return "$rc"
}

cmd_clear() { rm -f "$STATE_DIR/failed.$1" "$STATE_DIR/running.$1"; }
cmd_unharden() { rm -f /etc/ssh/sshd_config.d/00-gora-nopassword.conf; rm -f "$STATE_DIR/done.harden" "$STATE_DIR/created.harden"; [ -d /run/systemd/system ] && { systemctl reload ssh || systemctl reload sshd; } >> "$LOG_FILE" 2>&1; return 0; }
cmd_cleanup() { rm -f "$ROOT_DIR/gora-install.sh" "$ROOT_DIR/env" "$COMPOSE_SRC" "$ROOT_DIR/image.tar"; rm -rf "$HOST_DIR"; }

cmd_status() {
  local f
  for f in "$STATE_DIR"/*; do [ -e "$f" ] && say "$(basename "$f")=$(head -c 40 "$f")"; done
  return 0
}

cmd_rollback() {
  log "rollback: start"
  # Only what this installer created: a Gora that was already running here is never touched.
  if marked created.container; then
    have docker && docker compose -p gora -f "$COMPOSE_DST" --env-file "$ENV_FILE" down >> "$LOG_FILE" 2>&1
    have docker && docker rm -f "$CONTAINER" >> "$LOG_FILE" 2>&1
    have docker && docker network rm gora_default >> "$LOG_FILE" 2>&1
  fi
  if marked created.image && have docker; then docker image rm "$GORA_IMAGE_REF" >> "$LOG_FILE" 2>&1; fi
  marked created.harden && { rm -f /etc/ssh/sshd_config.d/00-gora-nopassword.conf; [ -d /run/systemd/system ] && systemctl reload ssh >> "$LOG_FILE" 2>&1; }
  if marked created.ufw; then
    local up
    # A firewall the owner already had stays on; only one this installer switched on is switched off again.
    marked created.ufw-was-active || ufw --force disable >> "$LOG_FILE" 2>&1
    for up in $(cat "$STATE_DIR/created.ufw"); do ufw delete allow "$up/tcp" >> "$LOG_FILE" 2>&1; done
  fi
  if marked created.keepawake; then rm -f /etc/systemd/logind.conf.d/gora-nosleep.conf; rmdir /etc/systemd/logind.conf.d 2>/dev/null; systemctl unmask sleep.target suspend.target hibernate.target hybrid-sleep.target >> "$LOG_FILE" 2>&1; fi
  if marked created.pair-helper; then
    systemctl disable --now gora-pair-helper >> "$LOG_FILE" 2>&1
    rm -f /etc/systemd/system/gora-pair-helper.service /usr/local/bin/gora-enroll; rm -rf /usr/local/lib/gora-pair-helper /etc/gora-pair-helper
  fi
  if marked created.swap; then swapoff /swapfile >> "$LOG_FILE" 2>&1; rm -f /swapfile; sed -i '\#^/swapfile #d' /etc/fstab; fi
  if marked created.dirs; then
    case "$GORA_HOME" in /srv/*|/opt/*|/var/lib/*) rm -rf "$GORA_HOME";; *) log "rollback: refusing to remove $GORA_HOME";; esac
  fi
  # userdel refuses an account that still has a process, and the owner's tunnel is exactly such a session.
  drop_user() { pkill -KILL -u "$1" >/dev/null 2>&1; sleep 1; userdel -r "$1" >> "$LOG_FILE" 2>&1; }
  marked created.user && drop_user "$SERVICE_USER"
  marked created.group && have groupdel && getent group "$SERVICE_USER" >/dev/null 2>&1 && groupdel "$SERVICE_USER" >> "$LOG_FILE" 2>&1
  marked created.enroll-user && drop_user "${GORA_ENROLL_USER:-gora-enroll}"
  marked created.tunnel-user && drop_user "$TUNNEL_USER"
  [ -n "${TUNNEL_USER}" ] && marked created.tunnel-user || {
    # The user pre-existed (pair helper made it): only drop the key lines this installer added.
    local home; home="$(getent passwd "$TUNNEL_USER" 2>/dev/null | cut -d: -f6)"
    [ -n "$home" ] && [ -f "$home/.ssh/authorized_keys" ] && sed -i '/^restrict,port-forwarding,permitopen="127.0.0.1:4820"[^ ]* /d' "$home/.ssh/authorized_keys"
  }
  rm -f "$STATE_DIR"/done.* "$STATE_DIR"/failed.* "$STATE_DIR"/running.* "$STATE_DIR"/complete "$STATE_DIR"/created.*
  rm -f "$COMPOSE_SRC" "$ROOT_DIR/image.tar"
  rm -rf "$HOST_DIR" "$ROOT_DIR/env"
  rmdir "$STATE_DIR" 2>/dev/null
  log "rollback: done"
}

main() {
  local sub="${1:-}"
  # probe only reads; cleanup must not recreate the state directory it is about to leave behind.
  case "$sub" in probe|limits|cleanup) : ;; *) init_state;; esac
  case "$sub" in
    probe) cmd_probe;;
    limits) shift; cmd_limits "${1:-}";;
    clear) shift; cmd_clear "${1:-}";;
    unharden) cmd_unharden;;
    cleanup) cmd_cleanup;;
    step) shift; run_step "${1:-}";;
    tailscale-status) cmd_tailscale_status;;
    read-code) cmd_read_code;;
    status) cmd_status;;
    rollback) cmd_rollback;;
    complete) mark complete "$(date +%s)";;
    *) echo "usage: gora-install.sh probe|step <id>|status|rollback" >&2; return 2;;
  esac
}
main "$@"
