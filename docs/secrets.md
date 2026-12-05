# Secrets (phase 1)

The owner keeps API keys and tokens in a vault on the Gora server. Agents never see the values; they use names.
This file says exactly what is and is not protected.

## What exists

- **Vault** (`src/main/lib/secrets/`): tables `secrets` (ciphertext via `getRuntime().secrets`, `last4`, an HMAC fingerprint of the value, scope `project|global`), `secret_usage` (who used which secret, newest 500 per secret), `secret_meta` (the HMAC pepper). `store.ts` has no function that returns a value. Values leave only through `resolve.ts`, imported by the agent tool, the redactor, the preview env provider and the `server` tool's SSH substitution (`__tests__/import-guard.test.ts` enforces the list).
- **tRPC** `secrets.list | set | delete | usage`: owner-only (agent identities get FORBIDDEN), write-only (no value, no fingerprint), errors are bare codes (`BAD_NAME`, `RESERVED`, `TOO_SHORT`, `TOO_LONG`, `NO_PROJECT`). Roles: `list` and `usage` are `settings` read; `set` and `delete` are `settings` write and `ownerOnly`.
- **Token** `{{secret:NAME}}` (`src/shared/secrets/token.ts`); the desktop editor's `@[secret:NAME]` is canonicalized by the server.
- **Safety net** (`runs/engine.ts`, `secrets/safety-net.ts`): every owner message passes `captureInText` right after the input is parsed and before it is hashed, stored or sent. A detected key (`src/shared/secrets/detect.ts`) is stored (scope project when the chat has a project, else global; name from the key prefix, `_2`, `_3` on clashes) and replaced by its token. It is idempotent (lookup by fingerprint), so a lost-ACK retry produces the same text and request hash. A newly stored key adds a `data-secret-captured` part to the stored user message (never sent to the model). Answers to the agent's questions (`respondToolApproval`, which Claude and ACP questions share) pass the same net. If the vault fails, the value is masked as `[secret removed]`, never passed through. Not scanned: attachments and images.
- **Agent tool `secrets`** (MCP for Claude, AI-SDK tool for Kimi/Codex; project and task chats, not the hub): `list` (names and scope) and `write_env` (names, `path` default `.env`, `mode` merge or replace). `write_env` writes `NAME=value` lines (0600, atomic) inside the chat's working folder: relative path only, no `..`, basename `.env`, `.env.x` or `x.env`, nothing under `.git` or `node_modules`, no symlink anywhere in the path, refuses git-tracked files, and appends `/<path>` to the root `.gitignore` unless git already ignores it (never a broad `.env*` rule). The result has no values.
- **Env injection**: the preview runner starts the app with the project's secrets in its environment (order: base env, secrets, recipe env, so PORT and HOST stay the recipe's). Docker: Gora has no docker launcher (agents run their own rootless Docker), so containers get secrets through `write_env` plus `--env-file`; the docker guide says so. Agent shells (Claude, Kimi, Codex processes) get NO secret environment variables, and `{{secret:NAME}}` is not substituted into local shell commands.
- **`server` (SSH) tool**: `{{secret:NAME}}` in `command`, `stdin`, `env` values and `write_file` text is substituted for the owner's server; its output is redacted like everything else.
- **Agent context**: `secretsGuideForChat` appends a Secrets section (names only) to the preview/passport guide for Claude and ACP engines.

## Redaction

`createRedactor` (`src/shared/secrets/redact.ts`) replaces a value with `[secret:NAME]` in its raw, URL-encoded (`%20` and `+`), JSON-escaped and base64 forms (standard and url-safe, padded and unpadded, at the three byte alignments, so `Basic base64(user:value)` is caught). Values under 8 characters are ignored. Redactors are cached per vault version, so a secret added mid-run applies from the next chunk.

| Channel | Where | Notes |
|---|---|---|
| Run event stream and `run_events` | `runs/sink.ts` | deltas go through a per-stream hold-back, so a value split across chunks is caught; other chunks via `redactDeep` |
| Stored transcript | `sub-chat-messages.ts` (append and replace) | also covers interrupted-turn and rebuilt answers |
| Gora tool results | `toMcpContent` (all projects' secrets) | |
| MCP tools of other servers (Claude) | `PostToolUse` hook, `updatedMCPToolOutput` | the SDK applies it to `mcp__*` tools only |
| Preview logs (memory, `.gora/preview.log`, status tail) | `LogBuffer` filter | |
| Claude raw log, background task summary | `raw-logger.ts`, `background-tail.ts` | |

## Built-in tools: what can be intercepted

**Claude (Agent SDK 0.2.45).** Hooks exist, but a hook cannot rewrite the output of a built-in tool (Bash, Read, Grep …): `updatedMCPToolOutput` applies to MCP tools only, and `UserPromptSubmit` cannot rewrite the prompt. So the strongest option is a `PreToolUse` deny hook (`secrets/hooks.ts`, `secrets/guard.ts`):

- Read, NotebookEdit, Edit, MultiEdit: deny `.env`, `.env.*`, `*.env` (allowed: `.example`, `.sample`, `.template`, `.dist`, `.defaults`), `secrets.key`, `secrets.pepper`, `finder-credentials.bin`, the data dir (except `assets`, `file-thumbnails`, `models`), `claude-sessions` and `logs`; the real path is resolved first, so a symlink to `.env` is caught. Write may create `.env` (it echoes nothing), Edit may not (it echoes lines).
- Grep: denies a `path` in the protected set and a `glob` that names `.env` files. Glob is checked for the protected dirs only.
- Bash: denies `printenv`, bare `env`, `export`/`export -p`, `declare -x|-p`, bare `set`, `compgen -e`, `/proc/*/environ`, interpreters dumping the whole environment (`os.environ`, `process.env` without a key), any word that resolves to a protected file (also globs such as `.e*`, `*.env`, and `cat <link to .env>`), mentions of the data dir, `secrets.key`, `GORA_*SECRET|TOKEN|KEY`, and `echo`/`printf` of `$NAME` for a known secret. Not blocked: `docker run --env-file .env` and `ls`, `rm`, `touch`, `git check-ignore`, `git add` and similar on `.env`.
- Every denial returns `permissionDecision: "deny"` with a clear reason. A denial that mentions a known secret name also writes a `denied` usage row; other denials are logged (tool name only).
- **Does the deny work under `bypassPermissions`?** From the SDK's `cli.js` (the tool pipeline): a hook result with `behavior: "deny"` is used directly (`Hook denied tool use`) and the permission evaluation (where the permission mode applies) is not consulted. So it holds in bypass mode. This is read from the code; a live model turn has NOT been run.

**Kimi and Codex (ACP).** No hook mechanism. Built-in shell and file tools run inside the CLI; Gora sees them only afterwards as stream events. What Gora does see first is `session/request_permission`; `agent-client.ts` now runs the same guard on the announced tool input (or the title) and rejects a matching request. If an engine never asks for permission (auto-approve mode), nothing is checked for it.

## Not covered (be honest with the owner)

1. **Same uid.** Agents run as uid 999 inside the server container, the same user as the server. `/srv/gora/profile/data/secrets.key` and `agents.db` are readable by any agent shell, so an agent that gets past the regex rules can decrypt every secret. The deny rules only stop naive attempts. Real isolation (a vault process or socket under another uid, or agents under another uid) is phase 2.
2. **Inherited environment.** Agents inherit the server's whole `process.env` (it includes `GORA_PAIR_INTERNAL_SECRET`). Follow-up, not changed here.
3. **Built-in tool output already seen by the model.** A command that slips past the rules prints the value straight to the model; Gora cannot rewrite it on any engine. Redaction still protects the transcript, streams and logs afterwards.
4. **Engine session files.** The Claude CLI `.jsonl` in `claude-sessions`, and the Kimi and Codex logs, store raw tool results; a resumed Claude session replays them. A post-run scrub is phase 2.
5. **Transformed secrets**: split, reversed, hex, partial or re-encoded values are not recognised.
6. **Regex bypasses** of the Bash rules: `cd dir && cat .e*` is caught only when the glob resolves from the working directory, script files that read `.env` and run later, variable indirection, `$(printf ...)` tricks.
7. **Recursive Grep** that walks past a `.env` is not blocked (ripgrep skips what `.gitignore` hides, and `write_env` gitignores the file).
8. **A recipe command** of the preview runner is written by the agent: `printenv` there prints values into the log; only log redaction (raw, base64 and URL-encoded) protects it.
9. **Attachments and images** are not scanned for keys.
10. **Detector gaps**: all-lowercase hex keys and keys containing `/` or `.` are not caught by the generic rule.


## Security review addendum (residual risk)

Hardened in review: `bash -c`/`eval` strings are re-checked; inline programs of interpreters (python, node,
ruby, perl, awk ...) naming an `.env` file are denied; `env` with only options/assignments is a dump;
`git add .env` is not treated as harmless; `Read`/`Grep` of `/proc/*/environ` is denied; the PreToolUse hook
fails closed; detector prefixes need a non-alphanumeric char before them (no `disk-usage-...` false capture);
the `secrets` tool refuses hub chats; `.gitignore` symlinks are not written through.

Still open:
- Same uid: any agent shell can read `secrets.key` and the SQLite file and decrypt every secret. The deny
  rules stop naive reads only (variable indirection, `cd` plus globs, script files that read `.env`).
- The `server` (SSH) tool substitutes `{{secret:NAME}}`: a determined or prompt-injected agent can transform the
  value on the remote side (split, reverse, hex) so that exact-match redaction misses it, or send it elsewhere.
- Redaction is exact-match (plus base64/URL/JSON variants): transformed values, a single line of a PEM and hex
  are not caught. Built-in tool output cannot be rewritten on Claude; Kimi/Codex auto-approved tools are unguarded.
- Preview child processes hold secrets in their environment (`/proc/<pid>/environ`, same uid) and a recipe
  can print them (log redaction only).
- `write_env` into a web-served folder (`public/x.env`) would expose it; the folder is the agent's choice.
- The lead-relay path (`planLeadRelay`) reads the raw prompt before the safety net; it only handles lead agents' text.
- Agents inherit the server `process.env` (GORA_PAIR_INTERNAL_SECRET, provider keys): follow-up.
