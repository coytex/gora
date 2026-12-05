import { accessSync, constants, existsSync, statSync } from "node:fs"
import path from "node:path"
import { tm } from "./i18n"

export type McpStdioAvailability =
  | { available: true }
  | { available: false; reason: "command-invalid" | "command-not-found" | "command-not-executable" | "working-directory-unavailable" | "mac-path-missing" }

/** `args` is only read for the Mac-path check below; nothing else inspects it. */
export type McpStdioCommand = { command: string; args?: readonly unknown[]; env?: Record<string, string> }
export type McpExecutionContext = { cwd: string; env: Record<string, string | undefined> }

/** Shared by executable lookup and the internal provider fingerprint. Node's
 * Windows child env selects the lexicographically first case-insensitive key.
 */
export function getMcpCommandResolutionEnvironment(
  env: McpExecutionContext["env"], platform: NodeJS.Platform = process.platform,
) {
  const value = (name: string) => platform === "win32"
    ? env[Object.keys(env).sort().find(key => key.toUpperCase() === name) ?? name]
    : env[name]
  return {
    platform,
    path: value("PATH") ?? (platform === "win32" ? process.env.PATH ?? "" : "/usr/bin:/bin"),
    pathExt: platform === "win32" ? value("PATHEXT") || ".EXE;.CMD;.BAT;.COM" : null,
  }
}

/**
 * A project config copied from the Mac often starts its server with a Mac home
 * path (`node /Users/<name>/…/server.mjs`). On a server such a file does not
 * exist, and the server would only fail with a generic connection error. True
 * when the command or one of its args is an absolute `/Users/…` path that is
 * missing here. Never on macOS itself, where such a path is a real location.
 */
export function hasMissingMacPath(
  config: Pick<McpStdioCommand, "command" | "args">,
  platform: NodeJS.Platform = process.platform,
  exists: (path: string) => boolean = existsSync,
): boolean {
  if (platform === "darwin") return false
  const candidates = [config.command, ...(Array.isArray(config.args) ? config.args : [])]
  return candidates.some((value) => typeof value === "string" && value.startsWith("/Users/") && !exists(value))
}

/** Eligibility only: does not execute the command or prove MCP health; args are
 * read only to recognise a missing Mac path (`hasMissingMacPath`).
 * Callers supply the actual consumer environment and cwd; no shell or extra PATH is consulted.
 */
export function checkMcpStdioAvailability(
  config: McpStdioCommand,
  context: McpExecutionContext,
): McpStdioAvailability {
  const command = config.command
  if (typeof command !== "string" || !command.length || command.includes("\0")) {
    return { available: false, reason: "command-invalid" }
  }
  if (hasMissingMacPath(config)) return { available: false, reason: "mac-path-missing" }
  try {
    if (!statSync(context.cwd).isDirectory()) throw new Error("not a directory")
    accessSync(context.cwd, constants.X_OK)
  } catch {
    return { available: false, reason: "working-directory-unavailable" }
  }

  const env = { ...context.env, ...config.env }
  const resolution = getMcpCommandResolutionEnvironment(env)
  const windows = process.platform === "win32"
  const hasSeparator = command.includes("/") || (windows && command.includes("\\"))
  const searchPath = resolution.path
  const directories = hasSeparator ? [""] : [
    ...(windows ? [context.cwd] : []),
    ...searchPath.split(path.delimiter),
  ]
  const extensions = windows ? resolution.pathExt!.split(";") : [""]
  if (windows && command.includes(".")) extensions.unshift("")
  let nonExecutable = false
  for (const directory of directories) {
    const base = path.resolve(context.cwd, directory, command)
    for (const extension of extensions) {
      const candidate = base + extension
      try {
        if (!statSync(candidate).isFile()) { nonExecutable = true; continue }
        if (windows && !extensions.some(ext => ext && candidate.toLowerCase().endsWith(ext.toLowerCase()))) {
          nonExecutable = true; continue
        }
        accessSync(candidate, constants.X_OK)
        return { available: true }
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code !== "ENOENT" && code !== "ENOTDIR") nonExecutable = true
      }
    }
  }
  return { available: false, reason: nonExecutable ? "command-not-executable" : "command-not-found" }
}

/** Recompute on every use of cached baseline candidates; never mutate or cache eligibility. */
export function partitionMcpServers<T>(
  candidates: readonly T[],
  stdio: (candidate: T) => McpStdioCommand | undefined,
  context: McpExecutionContext,
): { servers: T[]; unavailable: Map<T, Extract<McpStdioAvailability, { available: false }>> } {
  const servers: T[] = []
  const unavailable = new Map<T, Extract<McpStdioAvailability, { available: false }>>()
  for (const candidate of candidates) {
    const command = stdio(candidate)
    const availability = command ? checkMcpStdioAvailability(command, context) : { available: true } as const
    if (availability.available) servers.push(candidate)
    else unavailable.set(candidate, availability)
  }
  return { servers, unavailable }
}

/** The caller supplies its already merged/approved record. Strict config keeps
 * settings autoload from adding an excluded entry back, even for an empty map.
 */
export function prepareClaudeMcpOptions<T extends {
  type?: string; url?: string; command?: string; args?: readonly unknown[]; env?: Record<string, string>
}>(candidates: Record<string, T> | undefined, context: McpExecutionContext) {
  const selected = partitionMcpServers(Object.entries(candidates ?? {}), ([, config]) =>
    config.type === "sdk" || config.url ? undefined : { command: config.command ?? "", args: config.args, env: config.env }, context)
  return { mcpServers: Object.fromEntries(selected.servers), strictMcpConfig: true as const }
}

/** Settings status of an unavailable stdio server: a missing Mac path has its own status. */
export function getMcpUnavailableStatus(availability: McpStdioAvailability): "unavailable" | "mac-path-missing" {
  return !availability.available && availability.reason === "mac-path-missing" ? "mac-path-missing" : "unavailable"
}

/** Finite UI text: never reflects executable paths, args, environment or OS error messages. */
export function getMcpUnavailableMessage(availability: McpStdioAvailability, context?: "discovery"): string | undefined {
  if (availability.available) return undefined
  const where = context === "discovery" ? tm("srvMisc.mcpStdio.whereDiscovery") : tm("srvMisc.mcpStdio.whereRuntime")
  switch (availability.reason) {
    case "command-invalid": return tm("srvMisc.mcpStdio.commandInvalid", { where })
    case "command-not-found": return tm("srvMisc.mcpStdio.commandNotFound", { where })
    case "command-not-executable": return tm("srvMisc.mcpStdio.commandNotExecutable", { where })
    case "working-directory-unavailable": return tm("srvMisc.mcpStdio.cwdUnavailable", { where })
    case "mac-path-missing": return tm("srvMisc.mcpStdio.macPathMissing")
  }
}
