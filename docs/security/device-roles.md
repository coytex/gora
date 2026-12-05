# Device roles and sessions

Every paired device (phone, Mac, any client with a device token) has a **role**
stored on the server (`api_devices.role` / `api_devices.permissions`, migration
0057). The server checks it on every call, on every transport.

## Roles

| Preset | Key | What it opens |
|---|---|---|
| «Владелец» (Owner) | `owner` | Everything, as before roles existed. Default for every device paired before 0057 and for new pairings. |
| «Работа с проектами» (Project work) | `projects` | Chats & agents, projects & git, terminal, files — paths only inside projects, worktrees, approved roots and the shared Files tree. No hub/life data, settings/providers, devices, AI access to the Mac, private cloud. |
| «Только просмотр» (View only) | `viewer` | Read-only chats, projects, files (Files and projects) and hub. No terminal, no writes. |
| «Свой набор» (Custom) | `custom` | Per area: none / read / full; file scope: whole server / Files and projects / projects only. `projects` full is kept only together with `terminal` full (git hooks and worktree setup run repository code); otherwise it is stored as read. |

Areas: `chats`, `projects`, `terminal`, `files`, `hub`, `settings`, `devices`,
`mac`, `vault`, plus `core` (whoami, events, interface language, system info,
the device's own role) that every device may call.

## Enforcement

- `src/shared/device-roles.ts` — presets, `decideDeviceProcedure`,
  `decideDeviceHttpPath`, `deviceMayReceiveEvent`.
- `src/shared/device-role-map.ts` — area and read/write of **every** published
  procedure. `src/server/__tests__/device-role-map.test.ts` fails when a
  published procedure has no entry, and checks that every non-core procedure
  refuses a role without areas before its input is parsed. An unclassified
  procedure is refused to every role but the owner.
- `requireIdentity` (`src/main/lib/trpc/index.ts`) reads the device's role on
  every call (so a change applies to open WebSockets at their next call) and
  passes the effective permissions to the procedure body. Lock-screen tokens
  are also held to their device's role.
- Path inputs: `src/main/lib/device-file-scope.ts` (`assertDevicePath`,
  `assertDeviceDrivePath`) resolves with `realpath` (symlinks are judged by
  their target, missing paths by their nearest existing ancestor, dangling
  links are refused) and requires the role's scope. No-op for the owner, the
  local renderer and internal calls.
  - Roots never include the server user's home, the profile or anything above
    the Files tree; the Files tree opens only through `library/` and
    `workspaces/`; the Hub's Home needs `hub`, plans and pasted texts need
    `chats`.
  - Always refused to restricted devices: hidden entries of the server user's
    home (`~/.claude.json`, `~/.codex`, `~/.config`, …), `.ssh`, `.git`
    internals, `.env*`, keys, credentials, databases, the file manager's
    `.gora-*` folders.
  - Writes to agent/tool configuration (`.claude`, `.mcp.json`, `.codex`,
    `.cursor`, `.sphere`, `.vscode`) need `settings` full.
- `src/main/lib/trpc/device-input-guard.ts`: for a restricted device every
  absolute path anywhere in a procedure's input (and relative file paths
  joined to their base) is scope-checked before the procedure runs, so routers
  that take a path (git `changes.*`, agents, commands, skills, …) cannot be
  used around the scope. `.`/`..` segments are refused, a scope root itself is
  never a write target, and an input too large or deep to inspect completely
  is refused. A chat, sub-chat or run the input names (`chatId`, `subChatId`,
  `chatIds`, `runId`, or the `id` of chat procedures) that belongs to a Hub
  chat needs the `hub` area; the lock-screen assistant needs `hub` full.
- Authenticated non-tRPC paths (`/assets`, `/uploads`, `/files`, `/models`,
  `/voice`, `/executor`, `/vault-objects`) have per-prefix rules; `/files`
  checks its paths against the scope.
  `/voice`: GET (status, pronunciation poll) needs `chats` or `hub` read; any
  other method (transcribe, synthesize: they also write lesson attempts) needs
  `chats` or `hub` full, and `/voice/clones*` (register a voice) needs
  `settings` full, the same as the `voice.clones.*` procedures (fixed
  2026-12-02: a view-only device could POST there). A view-only device
  therefore has no dictation or read-aloud over HTTP.
- `runtime.events` only delivers channels the role reads
  (`DEVICE_EVENT_CHANNEL_AREAS`); unknown channels reach the owner only.
- Writes in `devices` (roles, rename, disconnect, revoke, pairing codes, agent
  tokens) are owner-only whatever a custom role says. The last active owner
  cannot be demoted or revoked. Every change is recorded in
  `device_audit_log`.
- Subscriptions run over WebSocket only (SSE is off), so every live stream is
  tracked per device. Lock-screen tokens and voice streams are bound to their
  device: same role, closed with it. The Mac executor channel needs `mac`.
- Agent tokens die when the device that minted them is revoked or stops being
  an owner. Pairings, pairing codes and new tokens are recorded in the audit
  list too.
- A role change closes the device's live WebSockets (close code 4409);
  «Отключить сейчас» closes them with 4408 and keeps the pairing; revocation
  closes with 4401. A role that no longer allows chat writes also revokes the
  device's lock-screen token.

Refusals are `FORBIDDEN` with `data.cause = "DEVICE_ROLE_FORBIDDEN"`,
`data.reason` (`area`, `read-only`, `owner-only`, `unclassified`, `path`),
`data.area`, `data.role`, and a message in the server's interface language
(«Нет прав: роль «…» не разрешает …» / "Not allowed: the «…» role …"). The
reserved HTTP paths answer 403 with the same fields in JSON.

## What a role does not do

A role limits what a client can ask the server to do. A terminal or an agent
run is a shell on the server: a role that grants `terminal` or `chats` full
grants what that shell can do, and `settings` full (MCP servers, plugins,
skills, custom agents) is equivalent to full control of the server.
Procedures that run commands without being a chat or a terminal (saving
worktree setup commands, cloning a repository whose setup runs, sending to an
orchestrator task, running a plan) are classified under `terminal` or `chats`
so `projects` full alone does not open a shell. Path
scopes confine the file and terminal procedures' own path inputs, not commands
typed into a shell or run by an agent.

## API for clients (phone, phase 2)

All under `runtime.access.*` (server only; the desktop reaches them through
forwarders in `src/main/server-connection/runtime-router.ts`):

| Procedure | Kind | Who | Input → output |
|---|---|---|---|
| `runtime.access.me` | query | any device | → `{ kind, deviceId, role, permissions, isOwner }` |
| `runtime.access.overview` | query | `devices` read | `{ auditLimit? }` → `{ devices[{ id, label, platform, createdAt, lastSeenAt, revokedAt, role, permissions, current, sessions[] }], agentTokens[], lockedAssistant[], audit[], ownerCount, sessionsAvailable }` |
| `runtime.access.audit` | query | `devices` read | `{ limit? }` → audit entries, newest first |
| `runtime.access.setRole` | mutation | owner | `{ deviceId, role: { preset, permissions? } }` → device; `PRECONDITION_FAILED` + `cause: "LAST_OWNER"` |
| `runtime.access.rename` | mutation | owner | `{ deviceId, label }` → device |
| `runtime.access.disconnect` | mutation | owner | `{ deviceId }` → `{ closed, self }` |
| `runtime.access.revokeDevice` | mutation | owner | `{ deviceId }` → `{ revoked, alreadyRevoked, self }`; last-owner guard |
| `runtime.access.revokeLockedAssistant` | mutation | owner | `{ deviceId }` → `{ revoked }` |
| `runtime.agentTokens.revoke` | mutation | owner | `{ tokenId }` |

Sessions are `{ id, kind: "device" | "agent", ownerId, connectedAt, remoteAddress, userAgent }`
(remote address is the tunnel's loopback address behind SSH).
