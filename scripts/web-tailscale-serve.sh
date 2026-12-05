#!/usr/bin/env bash
# Expose the Gora web app (gora-server /app) over the owner's Tailscale network with HTTPS. Instructions: docs/web-pwa.md, раздел 3
#
#   scripts/web-tailscale-serve.sh check     # is tailscale installed and logged in, what is this machine's tailnet name
#   scripts/web-tailscale-serve.sh up        # tailscale serve --bg https://<name>.ts.net -> http://127.0.0.1:4820
#   scripts/web-tailscale-serve.sh status    # what is served now
#   scripts/web-tailscale-serve.sh down      # stop serving
#   scripts/web-tailscale-serve.sh origin    # the Origin allowlist line gora-server needs for this name
#
# It never installs Tailscale and never logs in: both need the owner's Tailscale account. It does not restart gora-server.
# Env: GORA_TS_UPSTREAM (default http://127.0.0.1:4820), GORA_TS_HTTPS_PORT (default 443; Tailscale allows 443, 8443, 10000),
#      If GORA_TS_HTTPS_PORT is unset and 443 is already listened on (Caddy), 8443 is used instead.
#      GORA_TS_FORCE=1 (serve even when the upstream does not answer /app/ yet).
set -euo pipefail

UPSTREAM="${GORA_TS_UPSTREAM:-http://127.0.0.1:4820}"
port_taken() { ss -ltn 2>/dev/null | awk 'NR>1{print $4}' | grep -Eq "^(0\.0\.0\.0|\*|\[::\]):$1$"; }
if [ -n "${GORA_TS_HTTPS_PORT:-}" ]; then
  PORT="$GORA_TS_HTTPS_PORT"
elif port_taken 443; then
  PORT=8443
  PORT_NOTE="Порт 443 занят (Caddy), используется 8443."
else
  PORT=443
fi
CMD="${1:-check}"

say() { printf '%s\n' "$*"; }
die() { printf 'ОШИБКА: %s\n' "$*" >&2; exit "${2:-1}"; }

need_tailscale() {
  command -v tailscale >/dev/null 2>&1 || die "Tailscale не установлен на этом сервере. Установите его (шаг 1 в docs/web-pwa.md, раздел 3): curl -fsSL https://tailscale.com/install.sh | sh" 2
}

# Prints the machine's tailnet DNS name without the trailing dot, or fails with a hint.
tailnet_name() {
  local json name
  json="$(tailscale status --json 2>/dev/null)" || die "tailscaled не отвечает. Запустите: systemctl enable --now tailscaled" 3
  name="$(printf '%s' "$json" | python3 -c 'import json,sys; d=json.load(sys.stdin); print(d.get("Self",{}).get("DNSName","").rstrip("."))')"
  state="$(printf '%s' "$json" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("BackendState",""))')"
  [ "$state" = "Running" ] || die "Tailscale не вошёл в аккаунт (состояние: $state). Выполните 'tailscale up' и откройте выданную ссылку в браузере (шаг 2)." 3
  [ -n "$name" ] || die "У машины нет имени в tailnet: включите MagicDNS в админке Tailscale (шаг 3)." 3
  printf '%s' "$name"
}

public_url() {
  local name="$1"
  if [ "$PORT" = "443" ]; then printf 'https://%s' "$name"; else printf 'https://%s:%s' "$name" "$PORT"; fi
}

case "$CMD" in
  check)
    need_tailscale
    NAME="$(tailnet_name)"
    say "Tailscale: установлен, вход выполнен."
    say "Имя машины: $NAME"
    [ -z "${PORT_NOTE:-}" ] || say "$PORT_NOTE"
    say "Адрес Gora Web: $(public_url "$NAME")/app/"
    code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 4 "$UPSTREAM/app/" || true)"
    say "gora-server $UPSTREAM/app/: HTTP ${code:-нет ответа} (нужно 200: сервер отдаёт веб после деплоя веб-версии)"
    ;;
  up)
    need_tailscale
    NAME="$(tailnet_name)"
    code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 4 "$UPSTREAM/app/" || true)"
    if [ "$code" != "200" ] && [ "${GORA_TS_FORCE:-0}" != "1" ]; then
      die "gora-server ($UPSTREAM/app/) отвечает ${code:-ничего}, а не 200: веб-версия ещё не задеплоена. Открывать Tailscale-доступ к серверу без неё не нужно. Принудительно: GORA_TS_FORCE=1." 4
    fi
    if [ -n "${GORA_TS_HTTPS_PORT:-}" ] && port_taken "$PORT"; then
      die "Порт $PORT на этом сервере уже занят. Выберите 8443 или 10000: GORA_TS_HTTPS_PORT=8443 $0 up" 5
    fi
    [ -z "${PORT_NOTE:-}" ] || say "$PORT_NOTE"
    tailscale serve --bg --https="$PORT" "$UPSTREAM"
    say "Готово. Откройте на телефоне или компьютере в Tailscale: $(public_url "$NAME")/app/"
    say "Дальше: сервер должен знать это имя как разрешённый Origin: scripts/web-tailscale-serve.sh origin"
    ;;
  status)
    need_tailscale
    tailscale serve status
    ;;
  down)
    need_tailscale
    tailscale serve --https="$PORT" off
    say "Доступ по Tailscale на порту $PORT выключен."
    ;;
  origin)
    need_tailscale
    NAME="$(tailnet_name)"
    say "Добавьте в окружение gora-server (через запятую, если там уже есть другие):"
    say "GORA_WEB_ALLOWED_ORIGINS=$(public_url "$NAME")"
    say "Применяется при следующем плановом деплое/перезапуске gora-server; сейчас ничего не перезапускалось."
    ;;
  *)
    die "неизвестная команда '$CMD' (check, up, status, down, origin)" 64
    ;;
esac
