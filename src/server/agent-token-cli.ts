/**
 * Host-side agent token management, for the operator on the server machine:
 *
 *   node server.cjs agent-token create --name acme [--scopes runs:start,runs:read] [--ttl-days 30]
 *   node server.cjs agent-token list
 *   node server.cjs agent-token revoke <id|name>
 *
 * Opens `<profile>/data/agents.db` directly (no lease, no migrations, no
 * listener), so it is safe to run next to a live server: the server checks
 * the table on every request. The token is printed once on stdout; nothing
 * else ever prints it.
 */
import Database from "better-sqlite3"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { AGENT_SCOPE_NAMES } from "../shared/agent-scopes"
import { AgentTokenRegistry } from "./agent-tokens"

const USAGE = `usage: gora-server agent-token <create|list|revoke> [options]

  create --name <name> [--scopes a,b] [--ttl-days N] [--json]
  list [--json]
  revoke <id|name>

  --profile <dir>   profile directory (default: $GORA_PROFILE or /var/lib/gora/profile)

scopes: ${AGENT_SCOPE_NAMES.join(", ")}`

export interface AgentTokenCommandIo {
  out: (line: string) => void
  err: (line: string) => void
  env?: NodeJS.ProcessEnv
  defaultProfile: string
}

function takeOption(args: string[], name: string): string | undefined {
  const index = args.findIndex((arg) => arg === name || arg.startsWith(`${name}=`))
  if (index === -1) return undefined
  const arg = args[index]!
  if (arg.includes("=")) {
    args.splice(index, 1)
    return arg.slice(name.length + 1)
  }
  const value = args[index + 1]
  args.splice(index, 2)
  return value
}

function takeFlag(args: string[], name: string): boolean {
  const index = args.indexOf(name)
  if (index === -1) return false
  args.splice(index, 1)
  return true
}

function iso(value: number | null): string {
  return value === null ? "-" : new Date(value).toISOString()
}

/** Returns the process exit code. */
export function runAgentTokenCommand(argv: readonly string[], io: AgentTokenCommandIo): number {
  const args = [...argv]
  const env = io.env ?? process.env
  const profile = takeOption(args, "--profile") ?? env.GORA_PROFILE ?? io.defaultProfile
  const json = takeFlag(args, "--json")
  const command = args.shift()
  if (!command || command === "--help" || command === "-h") {
    io.out(USAGE)
    return command ? 0 : 2
  }
  const dbPath = join(profile, "data", "agents.db")
  if (!existsSync(dbPath)) {
    io.err(`No profile database at ${dbPath}`)
    return 1
  }
  const sqlite = new Database(dbPath)
  try {
    sqlite.pragma("busy_timeout = 5000")
    // Migration 0054 creates the table; this command never migrates a live profile itself.
    if (!sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'api_agent_tokens'").get()) {
      io.err(`${dbPath} has no api_agent_tokens table yet; start the server once so its migrations run`)
      return 1
    }
    const registry = new AgentTokenRegistry({ sqlite })
    switch (command) {
      case "create": {
        const name = takeOption(args, "--name")
        const scopes = takeOption(args, "--scopes")
        const ttlDays = takeOption(args, "--ttl-days")
        if (!name) {
          io.err(`--name is required\n\n${USAGE}`)
          return 2
        }
        const { token, record } = registry.create({
          name,
          scopes: scopes ? scopes.split(",").map((scope) => scope.trim()).filter(Boolean) : undefined,
          createdBy: "server-cli",
          ttlMs: ttlDays ? Number(ttlDays) * 86_400_000 : null,
        })
        if (json) io.out(JSON.stringify({ token, ...record }))
        else {
          io.err(`Created agent token ${record.id} (${record.name}) scopes=${record.scopes.join(",")} expires=${iso(record.expiresAt)}`)
          io.out(token)
        }
        return 0
      }
      case "list": {
        const records = registry.list()
        if (json) io.out(JSON.stringify(records))
        else
          for (const record of records)
            io.out(
              [record.id, record.name, record.scopes.join(","), record.revokedAt ? "revoked" : "active",
                `last=${iso(record.lastSeenAt)}`, `expires=${iso(record.expiresAt)}`].join("\t"),
            )
        return 0
      }
      case "revoke": {
        const target = args.shift()
        if (!target) {
          io.err(`revoke needs a token id or name\n\n${USAGE}`)
          return 2
        }
        const matches = registry.findActive(target)
        if (matches.length === 0) {
          io.err(`No active agent token "${target}"`)
          return 1
        }
        if (matches.length > 1) {
          io.err(`"${target}" matches ${matches.length} tokens; revoke by id`)
          return 1
        }
        registry.revoke(matches[0]!.id)
        io.out(`Revoked ${matches[0]!.id} (${matches[0]!.name})`)
        return 0
      }
      default:
        io.err(`unknown agent-token command "${command}"\n\n${USAGE}`)
        return 2
    }
  } catch (error) {
    io.err(error instanceof Error ? error.message : String(error))
    return 1
  } finally {
    sqlite.close()
  }
}
