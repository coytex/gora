import { createHash } from "node:crypto"
import { checkMcpStdioAvailability, getMcpCommandResolutionEnvironment } from "./mcp-stdio-availability"

export type AcpMcpServer = { name: string } & (
  | { type?: "stdio"; command: string; args: string[]; env: Array<{ name: string; value: string }> }
  | { type: "http"; url: string; headers: Array<{ name: string; value: string }> }
)
export type NativeMcpEntry = {
  name: string; enabled: boolean
  transport: { type: string }
}

/** Native0.160.1 `mcp list/get --json` omits required/environment_id. Its
 * transport alone cannot prove host availability or authorize disabling an
 * inherited entry. Keep native config untouched until authoritative metadata
 * is available; preflight only Gora-added commands in the requested list.
 */
export function prepareCodexMcpLaunch<T extends AcpMcpServer>(
  candidates: readonly T[], nativeEntries: readonly NativeMcpEntry[], context: { cwd: string; env: Record<string, string> },
) {
  const nativeByName = new Map(nativeEntries.map(entry => [entry.name, entry]))
  const mcpServers: T[] = [], runtimeCheckRequiredNames: string[] = []
  for (const server of candidates) {
    const native = nativeByName.get(server.name)
    if (native) {
      mcpServers.push(server)
      if (native.enabled && native.transport.type === "stdio") runtimeCheckRequiredNames.push(server.name)
      continue
    }
    const availability = server.type === "http" ? { available: true } as const :
      checkMcpStdioAvailability({ command: server.command, args: server.args, env: Object.fromEntries(server.env.map(item => [item.name, item.value])) }, context)
    if (availability.available) mcpServers.push(server)
  }
  // A still-available bare command can resolve differently under a new PATH.
  // This hash remains internal; raw env/config are never logged or returned by settings.
  const fingerprint = createHash("sha256").update(JSON.stringify({
    mcpServers, config: context.env.CODEX_CONFIG ?? null,
    resolution: { ...getMcpCommandResolutionEnvironment(context.env), cwd: context.cwd },
  })).digest("hex")
  return { mcpServers, env: context.env, runtimeCheckRequiredNames, fingerprint }
}
