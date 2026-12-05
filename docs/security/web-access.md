# Web access (browser login)

Module: `src/server/web/`. Off unless `GORA_WEB_ENABLED=1`; then gora-server serves the built web app at `/app` (also `/web-assets/*`)
and a browser login at `/web/*`, on the same origin as the API.

| Env | Meaning |
|---|---|
| `GORA_WEB_ENABLED=1` | mount the module (otherwise nothing changes, cookies are ignored) |
| `GORA_WEB_ROOT` | built app (default `web` beside `server.cjs`) |
| `GORA_WEB_ORIGINS` | exact allowed origins, e.g. `https://host.tailnet.ts.net`; loopback origins pass only while the request's Host is loopback |
| `GORA_WEB_TRUST_PROXY=1` | client address from the last `X-Forwarded-For` entry when the peer is loopback/private (tailscale serve, Caddy, Docker bridge) |
| `GORA_WEB_HSTS=1` | always send HSTS (also sent when a trusted proxy says https) |

**Behind `tailscale serve` set `GORA_WEB_TRUST_PROXY=1`** (and `GORA_WEB_ORIGINS` to the tailnet URL): otherwise every peer shares the proxy's address and the rate limits count them together.

## Ways in
1. **Pairing request.** `POST /web/login/start` -> short code `XXXX-XXXX` shown by the browser; the owner approves it in Settings -> Devices and access -> Browsers
   (`runtime.webAccess.approve`, role projects/viewer/owner, terminal switch). `POST /web/login/poll` then sets the cookie once.
2. **One-time code.** `runtime.webAccess.createCode` (5/10/30 min, single use, link `/app/#code=...`); `POST /web/login/code`.
3. **Member invitation.** `runtime.webAccess.createInvite` (link `/app/#invite=...`); the member's first browser still waits for the owner; the device belongs to the member and takes the member's role.

## Session
Cookie `__Host-gora_web` (HttpOnly, Secure, SameSite=Strict, Path=/), value = the web device's token (never visible to page scripts, never stored by the page).
14 days idle / 30 days absolute, then the device is revoked. Accepted on `/trpc`, `/trpc-ws`, `/assets`, `/files`, `/preview`, `/uploads`, `/voice`
when no `Authorization` header is present. A request carrying the cookie must have an allowed `Origin` (WS upgrades always), and mutations an
`x-gora-csrf` header (value from `GET /web/session`; WS: `csrf` connection param). Bearer clients (desktop, phone, dev) are unchanged.
Revoking a device closes its sockets (4401). The terminal area is closed for every `web` device (`DeviceRole.denyAreas`, applied by a registry role guard)
until the owner switches it on for that device (`runtime.webAccess.setTerminal`; sockets restart under the new role).

## Hardening
CSP on the app (inline scripts by hash), `nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, HSTS-ready; HTML/SVG answered to a cookie session on
`/assets` and `/preview` carries `Content-Security-Policy: sandbox` (no allow-same-origin), so such a page can never use the cookie.
Rate limits per client address: login starts 8/10 min, wrong codes 6/10 min (per address only), polls 200/min, wrong invites per source (members.ts).
Tokens, cookies, poll secrets and codes are never logged and never put in a URL (links carry them in the fragment).

Preview proxy: the session cookie is never forwarded to a dev server and a dev server cannot set `__Host-gora_*` cookies. Creating/cloning projects and worktree setup scripts run host commands, so they stay in the terminal area (closed for web devices until enabled).
