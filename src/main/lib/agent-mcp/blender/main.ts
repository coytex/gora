/**
 * Stdio entry of the Blender MCP server: `node blender-mcp.cjs`, started by
 * Gora's agent engines with GORA_BLENDER_BIN (and friends) in its environment.
 * Nothing but MCP protocol goes to stdout; diagnostics go to stderr.
 */
import { resolve } from "node:path"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import { BlenderConfigError, loadBlenderRuntime } from "./config"
import { runJob } from "./jobs"
import { createBlenderMcpServer } from "./tools"

async function main(): Promise<void> {
  const runtime = loadBlenderRuntime()
  // `--run-job <id>`: the detached runner of one render_final job (jobs.ts). It outlives the MCP session that queued it.
  const jobFlag = process.argv.indexOf("--run-job")
  if (jobFlag >= 0) {
    await runJob(runtime, process.argv[jobFlag + 1] ?? "")
    process.exit(0)
  }
  const handle = createBlenderMcpServer(runtime, { runner: { command: process.execPath, args: [resolve(process.argv[1] ?? "")] } })
  let closing = false
  const shutdown = async (code: number) => {
    if (closing) return
    closing = true
    const force = setTimeout(() => process.exit(code), 5000)
    force.unref?.()
    await handle.close().catch(() => undefined)
    process.exit(code)
  }
  process.on("SIGTERM", () => void shutdown(0))
  process.on("SIGINT", () => void shutdown(0))
  process.stdin.on("end", () => void shutdown(0))
  process.on("exit", () => { handle.jobs.killAll(); handle.pool.killAll() })
  await handle.server.connect(new StdioServerTransport())
}

main().catch((error) => {
  process.stderr.write(`[blender-mcp] ${error instanceof BlenderConfigError ? error.message : (error as Error).stack ?? String(error)}\n`)
  process.exit(1)
})
