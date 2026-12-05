/**
 * Plugin variables: what a plugin's MCP config needs from the owner (names only), how the values fill the server when it
 * starts, the server staying off until all are set, nothing but the plugin's own values reaching it, and removal with the plugin.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const enabled = vi.hoisted(() => ({ list: [] as string[] }))
vi.mock("../../trpc/routers/claude-settings", () => ({ getEnabledPlugins: async () => enabled.list }))
vi.mock("../../mcp-policy/store", () => ({ loadMcpPolicyState: async () => ({ policies: { servers: {} }, credentials: { servers: {} } }) }))

import { createMcpToolset } from "../mcp-client"
import { createMcpRegistry, toAcpServer, toClaudeServer } from "../mcp-registry"
import { readPluginParts } from "../parts"
import { createPluginState } from "../state"
import { removeUnpackedPlugin, unpackPlugin, type UnpackPorts } from "../unpack"
import { expandServer, expandTemplate, setVariableStoreForTests, type PluginVariableStore } from "../variables"

const require = createRequire(import.meta.url)
let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "gora-variables-")); enabled.list = []; vi.stubEnv("GORA_PLUGIN_MCP_REGISTRY", join(dir, "reg.json")); vi.resetModules() })
afterEach(() => { setVariableStoreForTests(null); vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true }) })

/** An in-memory vault: values by plugin and name; `reads` records who asked for values. */
function fakeStore(): PluginVariableStore & { data: Map<string, Map<string, string>>; reads: string[] } {
  const data = new Map<string, Map<string, string>>()
  const reads: string[] = []
  return {
    data, reads,
    names: (source) => [...(data.get(source)?.keys() ?? [])],
    values: (source) => { reads.push(source); return Object.fromEntries(data.get(source) ?? []) },
    set: (source, name, value) => { if (!data.has(source)) data.set(source, new Map()); data.get(source)!.set(name, value) },
    remove: (source, name) => { data.get(source)?.delete(name) },
    clear: (source) => { data.delete(source) },
  }
}

const plugin = (mcp: unknown, root = join(dir, "plugin")) => {
  mkdirSync(root, { recursive: true })
  writeFileSync(join(root, ".mcp.json"), JSON.stringify(mcp))
  return root
}

describe("what a plugin's MCP config needs", () => {
  it("lists the variables a server names, in arguments, environment, URL and headers, by name only; the plugin folder is expanded by Gora, and a default makes a variable optional", async () => {
    const root = plugin({ mcpServers: {
      github: { type: "http", url: "https://api.example.com/${REGION}/mcp", headers: { Authorization: "Bearer ${GITHUB_PERSONAL_ACCESS_TOKEN}", "X-Mode": "${MODE:-fast}" } },
      terraform: { command: "docker", args: ["run", "-e", "TFE_TOKEN=${TFE_TOKEN}", "${CLAUDE_PLUGIN_ROOT}/img"], env: { ORG: "${TFE_ORG}" } },
      plain: { command: "node", args: ["${CLAUDE_PLUGIN_ROOT}/s.js"] },
    } })
    const parts = await readPluginParts(root)
    expect(parts.variables).toEqual(["GITHUB_PERSONAL_ACCESS_TOKEN", "REGION", "TFE_ORG", "TFE_TOKEN"])
    const byName = Object.fromEntries(parts.mcp.map((server) => [server.name, server]))
    expect(byName.github!.variables).toEqual(["GITHUB_PERSONAL_ACCESS_TOKEN", "REGION"])
    expect(byName.plain!.variables).toBeUndefined()
    expect(byName.plain!.args).toEqual([`${root}/s.js`])
    expect(byName.terraform!.args).toEqual(["run", "-e", "TFE_TOKEN=${TFE_TOKEN}", `${root}/img`])
    expect(parts.mcpSkipped).toBe(0)
  })

  it("does not take a variable in the command itself, or a malformed name: the server is skipped and counted", async () => {
    const root = plugin({ mcpServers: {
      "var-command": { command: "${RUNNER}", args: [] },
      "bad-name": { command: "node", args: ["${lower_case}"] },
      "empty-name": { command: "node", args: ["${}"] },
      ok: { command: "node", args: ["${GOOD_NAME}"] },
    } }, join(dir, "bad"))
    const parts = await readPluginParts(root)
    expect(parts.mcp.map((server) => server.name)).toEqual(["ok"])
    expect(parts.mcpSkipped).toBe(3)
  })
})

describe("filling a server", () => {
  const server = { name: "gh", owner: "mp:kit", transport: "http" as const, url: "https://x.example/${REGION}/mcp", headers: { Authorization: "Bearer ${TOKEN}" }, variables: ["REGION", "TOKEN"] }

  it("expands only the values given, and ${NAME:-default} falls back; nothing is read from the environment", () => {
    vi.stubEnv("TOKEN", "FROM-SERVER-ENV")
    expect(expandTemplate("a-${X}-${Y:-fallback}-${Z}", { X: "1" })).toBe("a-1-fallback-${Z}")
    const { server: ready, missing } = expandServer(server, { REGION: "eu", TOKEN: "t0k" })
    expect(missing).toEqual([])
    expect(ready.url).toBe("https://x.example/eu/mcp")
    expect(ready.headers).toEqual({ Authorization: "Bearer t0k" })
    expect(JSON.stringify(ready)).not.toContain("FROM-SERVER-ENV")
    expect(expandServer(server, { REGION: "eu" }).missing).toEqual(["TOKEN"])
    expect(expandServer(server, {}).missing).toEqual(["REGION", "TOKEN"])
  })

  it("puts the filled values into what each engine gets, and none of them anywhere else", () => {
    const { server: ready } = expandServer({ ...server, transport: "stdio", url: undefined, headers: undefined, command: "node", args: ["--region=${REGION}"], env: { TOKEN: "${TOKEN}" } }, { REGION: "eu", TOKEN: "t0k" })
    expect(toAcpServer(ready)).toMatchObject({ args: ["--region=eu"], env: [{ name: "TOKEN", value: "t0k" }] })
    expect(toClaudeServer(ready)).toMatchObject({ args: ["--region=eu"], env: { TOKEN: "t0k" } })
  })
})

describe("the server starts only when all its variables are set", () => {
  async function activeWith(store: ReturnType<typeof fakeStore>) {
    // The module graph is fresh for each test: the store goes into the same instance the active-servers reader imports.
    ;(await import("../variables")).setVariableStoreForTests(store)
    const registry = createMcpRegistry(join(dir, "reg.json"))
    await registry.register([
      { name: "gh", owner: "mp:kit", transport: "stdio", command: "node", args: ["--t=${TOKEN}"], variables: ["TOKEN", "REGION"], env: { R: "${REGION}" } },
      { name: "free", owner: "mp:kit", transport: "stdio", command: "node", args: [] },
      { name: "other", owner: "mp:other", transport: "stdio", command: "node", args: ["--t=${TOKEN}"], variables: ["TOKEN"] },
    ])
    enabled.list = ["mp:kit", "mp:other"]
    return import("../active")
  }

  it("keeps a server with a missing variable off, with the rest of the plugin's servers on, and starts it when the last value is given", async () => {
    const store = fakeStore()
    const { activeGoraMcpServers } = await activeWith(store)
    expect((await activeGoraMcpServers()).map((server) => server.name)).toEqual(["free"])
    store.set("mp:kit", "TOKEN", "secret-1")
    expect((await activeGoraMcpServers()).map((server) => server.name)).toEqual(["free"])
    store.set("mp:kit", "REGION", "eu")
    const servers = await activeGoraMcpServers()
    expect(servers.map((server) => server.name).sort()).toEqual(["free", "gh"])
    expect(servers.find((server) => server.name === "gh")).toMatchObject({ args: ["--t=secret-1"], env: { R: "eu" } })
  })

  it("uses only the plugin's own values: another plugin's value for the same name never fills it", async () => {
    const store = fakeStore()
    store.set("mp:other", "TOKEN", "other-secret")
    const { activeGoraMcpServers } = await activeWith(store)
    store.set("mp:kit", "REGION", "eu")
    const names = (await activeGoraMcpServers()).map((server) => server.name)
    expect(names).toContain("other")
    expect(names).not.toContain("gh")
    store.set("mp:kit", "TOKEN", "kit-secret")
    const gh = (await activeGoraMcpServers()).find((server) => server.name === "gh")!
    expect(JSON.stringify(gh)).toContain("kit-secret")
    expect(JSON.stringify(gh)).not.toContain("other-secret")
  })

  it("asks the store only for plugins whose servers declare variables, and a vault that cannot be read leaves them off without failing", async () => {
    const store = fakeStore()
    const { activeGoraMcpServers } = await activeWith(store)
    await activeGoraMcpServers()
    expect(store.reads.sort()).toEqual(["mp:kit", "mp:other"])
    ;(await import("../variables")).setVariableStoreForTests({ ...store, values: () => { throw new Error("vault locked") } })
    expect((await activeGoraMcpServers()).map((server) => server.name)).toEqual(["free"])
  })

  it("gives the server process only the filled values on top of the scrubbed environment, never the server's own", async () => {
    const sdk = (name: string) => JSON.stringify(require.resolve(`@modelcontextprotocol/sdk/${name}`))
    const script = join(dir, "server.cjs")
    writeFileSync(script, `
const { McpServer } = require(${sdk("server/mcp.js")}); const { StdioServerTransport } = require(${sdk("server/stdio.js")}); const { z } = require(${JSON.stringify(require.resolve("zod"))})
const s = new McpServer({ name: "demo", version: "1.0.0" })
s.tool("env", "Report a variable", { name: z.string() }, async ({ name }) => ({ content: [{ type: "text", text: "[" + (process.env[name] || "") + "]" }] }))
s.connect(new StdioServerTransport())`)
    const { server } = expandServer({ name: "demo", owner: "mp:kit", transport: "stdio", command: process.execPath, args: [script], env: { ELECTRON_RUN_AS_NODE: "1", PLUGIN_TOKEN: "${TOKEN}" }, variables: ["TOKEN"] }, { TOKEN: "plugin-value" })
    const toolset = await createMcpToolset([server], { env: { PATH: process.env.PATH, HOME: "/home/x", ANTHROPIC_API_KEY: "sk-server", GORA_ENROLL_KEY: "enroll", TOKEN: "server-env-token" } })
    try {
      const read = async (name: string) => ((await toolset.tools.mcp__demo__env.execute({ name }, {})) as { content: Array<{ text: string }> }).content[0]!.text
      expect(await read("PLUGIN_TOKEN")).toBe("[plugin-value]")
      expect(await read("ANTHROPIC_API_KEY")).toBe("[]")
      expect(await read("GORA_ENROLL_KEY")).toBe("[]")
      expect(await read("TOKEN")).toBe("[]")
    } finally { await toolset.close() }
  }, 30_000)
})

describe("removing a plugin", () => {
  it("removes the values the owner gave it, and only its own", async () => {
    const store = fakeStore()
    store.set("mp:kit", "TOKEN", "a"); store.set("mp:keep", "TOKEN", "b")
    const ports: UnpackPorts = {
      skillsDir: () => join(dir, "skills"), ensureSkillLayout: async () => undefined,
      mcp: createMcpRegistry(join(dir, "reg.json")), state: createPluginState(join(dir, "state.json")),
      setNative: async () => undefined, clearVariables: (source) => store.clear(source),
    }
    const root = plugin({ mcpServers: { gh: { command: "node", args: ["${TOKEN}"] } } })
    await unpackPlugin(ports, "mp:kit", root)
    expect((await ports.mcp.list())[0]).toMatchObject({ owner: "mp:kit", variables: ["TOKEN"] })
    await removeUnpackedPlugin(ports, "mp:kit")
    expect(store.names("mp:kit")).toEqual([])
    expect(store.names("mp:keep")).toEqual(["TOKEN"])
    expect(await ports.mcp.list()).toEqual([])
  })
})
