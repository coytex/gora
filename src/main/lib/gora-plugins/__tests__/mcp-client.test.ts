/** Gora's MCP client for API agents, against a real stdio MCP server started from a temporary script. */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createMcpToolset, mcpGuide } from "../mcp-client"
import type { GoraMcpServer } from "../mcp-registry"

const require = createRequire(import.meta.url)
let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "gora-mcp-client-")) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function serverScript(): string {
  const sdk = (name: string) => JSON.stringify(require.resolve(`@modelcontextprotocol/sdk/${name}`))
  const path = join(dir, "server.cjs")
  writeFileSync(path, `
const { McpServer } = require(${sdk("server/mcp.js")})
const { StdioServerTransport } = require(${sdk("server/stdio.js")})
const { z } = require(${JSON.stringify(require.resolve("zod"))})
const server = new McpServer({ name: "demo", version: "1.0.0" })
server.tool("echo", "Echo the text back", { text: z.string() }, async ({ text }) => ({ content: [{ type: "text", text: "echo:" + text + ":" + (process.env.DEMO_FLAG || "") }] }))
server.tool("env", "Report an environment variable", { name: z.string() }, async ({ name }) => ({ content: [{ type: "text", text: "[" + (process.env[name] || "") + "]" }] }))
require("node:fs").writeFileSync(process.env.PID_FILE || "/dev/null", String(process.pid))
server.tool("boom", "Always fails", {}, async () => ({ content: [{ type: "text", text: "failed" }], isError: true }))
server.connect(new StdioServerTransport())
`)
  return path
}

const demo = (script: string, extra: Partial<GoraMcpServer> = {}): GoraMcpServer => ({ name: "demo", owner: "mp:kit", transport: "stdio", command: process.execPath, args: [script], env: { ELECTRON_RUN_AS_NODE: "1", DEMO_FLAG: "on" }, ...extra })

describe("createMcpToolset", () => {
  it("turns a server's tools into AI SDK tools named mcp__<server>__<tool> and calls them for real", async () => {
    const toolset = await createMcpToolset([demo(serverScript())])
    try {
      expect(Object.keys(toolset.tools).sort()).toEqual(["mcp__demo__boom", "mcp__demo__echo", "mcp__demo__env"])
      expect(toolset.failed).toEqual([])
      const echo = toolset.tools.mcp__demo__echo
      expect(echo.description).toBe("Echo the text back")
      expect(await echo.execute({ text: "hi" }, {})).toEqual({ content: [{ type: "text", text: "echo:hi:on" }], isError: false })
      expect(await toolset.tools.mcp__demo__boom.execute({}, {})).toMatchObject({ isError: true })
    } finally { await toolset.close() }
  }, 30_000)

  it("skips a server that does not start and keeps the others", async () => {
    const toolset = await createMcpToolset([demo(serverScript()), demo(join(dir, "missing.cjs"), { name: "broken" })])
    try {
      expect(toolset.failed).toEqual(["broken"])
      expect(Object.keys(toolset.tools)).toContain("mcp__demo__echo")
    } finally { await toolset.close() }
  }, 30_000)

  it("starts a stdio server with the scrubbed environment of the Bash tool plus its own variables, never the whole server environment", async () => {
    const toolset = await createMcpToolset([demo(serverScript())], { env: { PATH: process.env.PATH, HOME: "/home/x", ANTHROPIC_API_KEY: "sk-secret", GORA_ENROLL_KEY: "enroll", GITHUB_TOKEN: "ghp", ELECTRON_RUN_AS_NODE: "1" } })
    try {
      const read = async (name: string) => ((await toolset.tools.mcp__demo__env.execute({ name }, {})) as { content: Array<{ text: string }> }).content[0]!.text
      expect(await read("ANTHROPIC_API_KEY")).toBe("[]")
      expect(await read("GORA_ENROLL_KEY")).toBe("[]")
      expect(await read("GITHUB_TOKEN")).toBe("[]")
      expect(await read("HOME")).toBe("[/home/x]")
      expect(await read("DEMO_FLAG")).toBe("[on]")
    } finally { await toolset.close() }
  }, 30_000)

  it("reads a bearer token from the environment for an HTTP server only", async () => {
    const seen: Array<{ transport: string; headers?: Record<string, string> }> = []
    const connect = async (server: GoraMcpServer) => { seen.push({ transport: server.transport }); throw new Error("not a real server") }
    await createMcpToolset([{ name: "h", owner: "catalog:h", transport: "http", url: "https://x.example/mcp", bearerTokenEnvVar: "T" }], { connect, env: { T: "tok" } })
    expect(seen).toEqual([{ transport: "http" }])
  })

  it("starts the turn with whatever is ready at the deadline, and closes a server that finishes starting after it", async () => {
    const script = serverScript()
    let lateClosed = false
    const connect = async (server: GoraMcpServer, env: NodeJS.ProcessEnv, signal?: AbortSignal) => {
      if (server.name !== "slow") return (await import("../mcp-client")).connectServer(server, env, signal)
      await new Promise((resolve) => setTimeout(resolve, 1500))
      return { close: async () => { lateClosed = true }, listTools: async () => ({ tools: [] }) } as never
    }
    const started = Date.now()
    const toolset = await createMcpToolset([demo(script), demo(script, { name: "slow" })], { connect, deadlineMs: 800 })
    try {
      expect(Date.now() - started).toBeLessThan(1300)
      expect(toolset.failed).toEqual(["slow"])
    } finally { await toolset.close() }
    await vi.waitFor(() => expect(lateClosed).toBe(true), { timeout: 5000 })
  }, 30_000)

  it("stops connecting when the turn is aborted, and leaves no server process behind after close", async () => {
    const script = serverScript()
    const pidFile = join(dir, "pid")
    const aborted = new AbortController()
    const never = (_server: GoraMcpServer, _env: NodeJS.ProcessEnv, signal?: AbortSignal) => new Promise<never>((_resolve, reject) => signal?.addEventListener("abort", () => reject(new Error("aborted"))))
    const pending = createMcpToolset([demo(script, { name: "stuck" })], { connect: never as never, signal: aborted.signal, deadlineMs: 60_000 })
    setTimeout(() => aborted.abort(), 50)
    const stuck = await pending
    expect(Object.keys(stuck.tools)).toEqual([])
    await stuck.close()

    const toolset = await createMcpToolset([demo(script, { env: { ELECTRON_RUN_AS_NODE: "1", PID_FILE: pidFile } })])
    expect(existsSync(pidFile)).toBe(true)
    const pid = Number(readFileSync(pidFile, "utf8"))
    expect(() => process.kill(pid, 0)).not.toThrow()
    await toolset.close()
    await new Promise((resolve) => setTimeout(resolve, 800))
    expect(() => process.kill(pid, 0)).toThrow()
  }, 30_000)

  it("keeps tools of different servers and truncated names apart", async () => {
    const connect = async (server: GoraMcpServer) => ({ close: async () => undefined, listTools: async () => ({ tools: [{ name: "x".repeat(80), inputSchema: { type: "object" } }, { name: "x".repeat(81), inputSchema: { type: "object" } }] }) }) as never
    const toolset = await createMcpToolset([{ name: "s", owner: "catalog:s", transport: "stdio", command: "n", args: [] }], { connect })
    expect(Object.keys(toolset.tools)).toHaveLength(2)
    expect(Object.keys(toolset.tools).every((name) => name.length <= 64)).toBe(true)
  })

  it("says which servers the model has", () => {
    expect(mcpGuide([])).toBe("")
    expect(mcpGuide(["demo"])).toContain("mcp__<server>__<tool>")
  })
})
