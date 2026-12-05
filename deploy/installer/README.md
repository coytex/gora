# Gora server installer (design stage 2)

What the desktop app runs on a machine to install Gora. Nothing here is downloaded at install time: the files below
ship inside the app build (`src/main/lib/server-installer/assets.ts`) and are pushed over SSH.

| File | Role |
|---|---|
| `gora-install.sh` | Idempotent host script: `probe`, `step <id>`, `status`, `rollback`, `read-code`, `tailscale-status`. Marks every step in `/var/lib/gora-installer/state`, logs to `install.log`. |
| `compose.universal.yml` | Host-independent compose file (loopback port, limits from the env file, no `docker.sock`). |
| `../host/install-pair-helper.sh` | Reused as is by the `pair` step (phone pairing / invitations). |
| `test/` | Disposable Debian container with sshd for the real-host test (`test/run-real.sh <worktree>`). |

## Steps

`apt` (update, optional upgrade), `base`, `docker` (official apt repo, skipped if present), `user` (service user, dirs,
secrets, swap on small machines), `image`, `pair` (needs the phone enrollment public key, else skipped), `tunnel`
(this computer's key, forwarding only `127.0.0.1:4820`), `compose` (waits for `/health`), then the optional `firewall`,
`keepawake` (own machine), `tailscale`, `harden` (password login off, only if the effective sshd config really says so)
and `finish` (reads the one-time bootstrap code). Long steps run detached (systemd-run, else setsid) and survive a lost
connection or an app restart.

## Image source

Configured through the environment of the desktop process, never a constant in the engine:

- `GORA_SERVER_IMAGE=<ref>[@sha256:...]`: pull from a registry (digest pinned when given);
- `GORA_SERVER_IMAGE` plus `GORA_SERVER_IMAGE_TAR=<docker save file>` (and optional `GORA_SERVER_IMAGE_SHA256`): stream a local image to the host and `docker load` it;
- `GORA_ENROLL_PUBKEY=<ssh-ed25519 ...>`: public half of the phone enrollment key (without it the `pair` step is skipped).

When the environment gives no image, the check screen picks the first source that exists, in this order, and names it in the check list:

1. `GORA_SERVER_IMAGE` / `_TAR` of this build (above);
2. the Gora server this computer is already connected to: it streams its own image (`GET /installer/image`, a gzipped `docker save` of the tag in its `GORA_IMAGE`, owner devices only, through the existing authenticated tunnel); the desktop downloads it to a temporary file, uploads it to the new host and deletes it. A server whose container has no docker CLI answers `available: false` (`GET /installer/image-info`) and is skipped;
3. the public registry image `ghcr.io/coytex/gora-server:latest` (releases publish it there), or the reference in `GORA_REGISTRY_REF`.

«Дополнительно» lets the owner override all three with a local image file (`.tar`, `.tar.gz`, `.tgz`; loaded on the host and tagged `gora-server:imported` when its own tag is unknown) or a registry reference. With no source at all the check row says what to do and the install button stays disabled.

## Memory

`gora-install.sh limits <ram-mb>` prints what `step_compose` writes into the env file. From 4 GB: container limit 75% of RAM, Node heap 70% of that (max 16 GB). Under 4 GB (about 2 GB hosts): limit 70%, heap 60% of the limit, and 1 GB of swap on top of the limit (`GORA_MEMSWAP_LIMIT`, with the 2 GB swap file `step_user` creates), e.g. 2048 MB gives limit 1433m, heap 859, memory+swap 2457m.

## Own server in the local network

mDNS (`_gora._tcp`, `_ssh._tcp`) discovery plus a manual address. "Off or asleep" is told apart from "SSH closed",
Wake-on-LAN works by MAC, and the installer can mask sleep targets. Linux over SSH is installed. A Mac or Windows host
is detected and explained: run Gora there in Docker Desktop with `compose.universal.yml`, then use "I already have a Gora server".

Remote access from other networks without opening ports: Tailscale is automated (installed from the official apt
repo, the sign-in link is shown in the app, the tailnet name becomes a connection address with its own pinned host key).
Cloudflare Tunnel and WireGuard are guided instructions only.

## Security

The password (or key passphrase) reaches OpenSSH through `SSH_ASKPASS` only, is used once to put Gora's installer key
into the admin account, and is never stored or logged. The host key must be confirmed by fingerprint and is kept in
Gora's own known_hosts (`UserKnownHostsFile`, also used by the managed tunnel). When the owner is connected, the
installer key is removed from the host and the scripts are deleted: the app keeps no admin access.
