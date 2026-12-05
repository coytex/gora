# gora CLI

The supported way for agents and scripts to drive a Gora server: start runs on
chats, message project tasks, read run status and final answers, and list
tasks and active runs.

It replaces the ad-hoc `.unlazy/cloud-handoff/remote-client.mjs` pattern
(reading the desktop's **device token** and finding the SSH tunnel port with `ps`).
That pattern should no longer be used:

| Before | Now |
|---|---|
| Find the tunnel port with `ps` (it changes on every app launch) | The desktop writes `server-endpoint.json` each time the tunnel comes up or drops |
| Read the desktop's device token (full access) | A server-issued **agent token** (`gat_…`), scoped and revocable |
| Each session writes its own `runs.start` script | `gora send` / `gora status` / `gora tasks` / `gora runs` |

## Install

Nothing to build. The CLI uses the repo's `node_modules` (`@trpc/client`,
`superjson`), so run it from this checkout with Node ≥ 22:

```bash
node /path/to/gora/packages/gora-cli/bin/gora.mjs --help
```

To call it `gora` from anywhere:

```bash
ln -s /path/to/gora/packages/gora-cli/bin/gora.mjs /usr/local/bin/gora
```

## One-time setup (owner)

Issue one token per agent/session, with the smallest scopes it needs. The
owner's desktop device token authorises this (only `gora token` reads it):

```bash
gora token create --name acme --scopes runs:start,runs:read,tasks:read,chats:read --save
```

`--save` writes the token to `~/.config/gora/agent-token` (mode 600) and never
prints it. Without `--save` the token is printed once on stdout. To give an
agent its own file: `gora token create --name android --save ~/.config/gora/android.token`
and run the agent with `GORA_TOKEN_FILE=~/.config/gora/android.token`.

```bash
gora token list               # id, name, scopes, active/revoked, last used
gora token revoke acme  # by name or id; takes effect on the next request, open streams are closed
```

`--ttl-days N` makes a token expire.

On the server host itself (no desktop involved), the operator can do the same
against the profile database. This works next to a running server:

```bash
node /opt/gora/server-dist/server.cjs agent-token create --name acme --scopes runs:start,runs:read --profile /srv/gora/profile
node /opt/gora/server-dist/server.cjs agent-token list --profile /srv/gora/profile
node /opt/gora/server-dist/server.cjs agent-token revoke acme --profile /srv/gora/profile
```

### Scopes

Scopes are enforced **on the server** for every call, over both HTTP and the
WebSocket. A call outside the token's scopes gets `FORBIDDEN`. The map lives in
`src/shared/agent-scopes.ts`.

| Scope | Procedures |
|---|---|
| `runs:start` | `runs.start`, `projectOrchestrator.sendToTask` |
| `runs:cancel` | `runs.cancel`, `projectOrchestrator.cancelTask` |
| `runs:read` | `runs.get`, `runs.attach` (stream), `runs.listActive`, `runs.latestForSubChat` |
| `tasks:read` | `projectOrchestrator.overview`, `.tasks`, `.taskForChat`, `.headlessRuns` |
| `chats:read` | `chats.get`, `chats.getSubChat` (needed by `send --chat`) |
| `models:read` | `codex.models` (validates `--model` before starting) |

`runtime.whoami` is always allowed. Nothing else is reachable with an agent
token: no projects, files, settings or device management, no `runtime.agentTokens.*`,
and no `/assets`, `/uploads`, `/transfer`, `/executor` or `/finder`.
If you name no scopes, the token gets `runs:start runs:read tasks:read chats:read models:read`
(this excludes `runs:cancel`).

## Usage (agents)

```bash
# Start a turn on a chat (newest sub-chat unless --sub-chat). The provider is
# inferred from the model (gpt*/o*/codex → codex, claude*/opus/sonnet/haiku → claude-code).
gora send --chat mvbsfd4i15qocjjy --model 'gpt-6.1-sol[high]' --file prompt.md
#   → run 5e0c… accepted

# Send and block until the run finishes; prints the final assistant text.
gora send --chat mvbsfd4i15qocjjy --model 'gpt-6.1-sol[high]' --file prompt.md --wait
# Same, but stream the text live.
gora send --chat … --file prompt.md --follow

# Message a project task. Its engine and model are fixed by the task.
gora send --task <taskId> --file followup.md [--wait]

gora status <runId>             # status line (or --json for the run record)
gora status <runId> --text      # waits for the end, prints only the final answer
gora status <runId> --follow    # streams text from the beginning until the run ends
gora status --task <taskId>     # the task's current run (or its state if idle)

gora tasks [--project <id>] [--status running]
gora runs --active [--sub-chat <id>]
gora cancel <runId> | gora cancel --task <taskId>     # needs runs:cancel
gora whoami
```

Every command accepts `--json`. Exit codes: `0` ok, `1` error, `2` usage,
`3` the awaited run ended in a state other than `completed` (failed, cancelled,
interrupted, uncertain).

### Safe retries

`send --chat` refuses to start when the sub-chat already has an active run
(`--force` overrides). Each send uses a fresh client message id, printed in
`--json` output. If a send times out and you don't know whether it was accepted,
repeat it with the same `--client-message-id <id>`. The server deduplicates: you
get the original run back (`deduplicated: true`), not a second execution.
With an agent token the server stores the id with an `agent:` prefix (it marks
the turn as automation, never the owner's typed message); the printed id is the
one you sent, and retrying with it still maps to the same run.

## How it connects

1. **Base URL**: `--url` / `$GORA_URL` (loopback `http://` only). Otherwise the
   desktop's discovery file: `~/Library/Application Support/gora-desktop/data/server-endpoint.json`
   (override with `--endpoint-file` / `$GORA_ENDPOINT_FILE`):

   ```json
   { "version": 1, "status": "up", "baseUrl": "http://127.0.0.1:58566", "port": 58566,
     "serverId": "…", "profileId": "…", "protocolVersion": 1,
     "sshHost": "203.0.113.10", "desktopPid": 4242, "updatedAt": "2026-10-20T21:00:00.000Z" }
   ```

   The desktop rewrites it whenever the connection state changes. On quit it
   sets `"status": "down"`. The CLI refuses a `down` file, and it checks that
   `/health` reports the same `serverId`/`profileId`, so it never talks to a
   stale or reused port.
2. **Token**: `$GORA_TOKEN`, then `--token-file` / `$GORA_TOKEN_FILE`, then
   `~/.config/gora/agent-token`. It must be a `gat_` agent token. Agent
   commands refuse a device token.
3. HTTP for queries and mutations. A WebSocket only for `--wait`, `--follow`
   and `--text`, which use `runs.attach`. The token travels in the `Authorization`
   header or WS `connectionParams`, never in a URL.

## Tests

```bash
ELECTRON_RUN_AS_NODE=1 node_modules/.bin/electron node_modules/vitest/vitest.mjs run \
  src/server/__tests__/agent-tokens.test.ts src/main/server-connection/__tests__/endpoint-file.test.ts
```

The suite starts a real local server (transport, device and agent registries,
scope middleware, `runtime.agentTokens.*`) with stub run/task procedures, then
drives the CLI in-process and as a `node bin/gora.mjs` subprocess.

## Deploy drain

`gora drain start [--reason text] [--ttl sec] [--wait --timeout sec]` puts the server in drain mode (scope `runtime:drain`):
running tasks are told to save a WIP commit and stop, no new turn or auto-start begins, a message to a task is stored,
questions stay open. `gora drain wait` polls until no run is active (exit 3 on timeout), `gora drain status` prints the
state, `gora drain end` leaves the mode and continues the parked tasks. After a restart the parked tasks continue by
themselves, once. `deploy/server/deploy.sh` does this on its own before it recreates the container.
