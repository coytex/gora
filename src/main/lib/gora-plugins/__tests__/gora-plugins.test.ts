/**
 * The pieces that make an installed plugin a Gora plugin: the parts reader, the
 * MCP registry and its engine shapes, the managed state, unpacking and the
 * plugin switch, and the active-server supplier every engine reads.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const enabled = vi.hoisted(() => ({ list: [] as string[] }))
vi.mock("../../trpc/routers/claude-settings", () => ({ getEnabledPlugins: async () => enabled.list }))
const policy = vi.hoisted(() => ({ servers: {} as Record<string, { scope: "global" | "projects"; projects: string[]; auth: "shared" | "per-project" }> }))
vi.mock("../../mcp-policy/store", () => ({ loadMcpPolicyState: async () => ({ policies: { servers: policy.servers }, credentials: { servers: {} } }) }))

import { createMcpRegistry, toAcpServer, toClaudeServer, type GoraMcpServer } from "../mcp-registry"
import { partCounts, readPluginParts } from "../parts"
import { createPluginState } from "../state"
import { removeUnpackedPlugin, setPluginEnabled, unpackPlugin, withSkillName, type UnpackPorts } from "../unpack"

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "gora-plugins-")); enabled.list = []; policy.servers = {} })
afterEach(() => { rmSync(dir, { recursive: true, force: true }); vi.unstubAllEnvs(); vi.resetModules() })

function plugin(files: Record<string, string>, root = join(dir, "plugin")): string {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(join(root, file, ".."), { recursive: true })
    writeFileSync(join(root, file), text)
  }
  return root
}

const FULL = {
  "skills/alpha/SKILL.md": "---\nname: alpha\ndescription: Does alpha\n---\nBody",
  "skills/alpha/ref.md": "reference",
  "skills/no-skill-md/readme.txt": "ignored",
  "commands/ship.md": "---\ndescription: Ship it\n---\nGo",
  "commands/team/review.md": "Review",
  "agents/critic.md": "---\nname: critic\ndescription: A critic\n---\nBe harsh",
  ".mcp.json": JSON.stringify({ mcpServers: {
    local: { command: "${CLAUDE_PLUGIN_ROOT}/bin/run", args: ["--root", "${CLAUDE_PLUGIN_ROOT}"], env: { A: "1" } },
    remote: { type: "http", url: "https://api.example.com/mcp", headers: { "X-Key": "k" } },
    insecure: { url: "http://plain.example/mcp" },
    "bad name!": { command: "x" },
  } }),
  "hooks/hooks.json": JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "x" }] }] } }),
}

describe("readPluginParts", () => {
  it("reads skills, commands (nested ones namespaced), agents, MCP servers with ${CLAUDE_PLUGIN_ROOT} expanded, and hooks", async () => {
    const root = plugin(FULL)
    const parts = await readPluginParts(root)
    expect(parts.skills.map((skill) => skill.name)).toEqual(["alpha"])
    expect(parts.skills[0]!.description).toBe("Does alpha")
    expect(parts.commands.map((command) => command.name).sort()).toEqual(["ship", "team:review"])
    expect(parts.agents.map((agent) => agent.name)).toEqual(["critic"])
    expect(parts.hooks).toBe(1)
    expect(parts.hooksUnsupported).toBe(false)
    expect(parts.mcp).toEqual([
      { name: "local", transport: "stdio", command: `${root}/bin/run`, args: ["--root", root], env: { A: "1" } },
      { name: "remote", transport: "http", url: "https://api.example.com/mcp", headers: { "X-Key": "k" } },
    ])
    expect(partCounts(parts)).toEqual({ skills: 1, commands: 2, agents: 1, mcp: 2, hooks: 1 })
  })

  it("expands the plugin's own folder itself; every other ${VAR} becomes a setting the owner gives (declared by name), never read from the environment", async () => {
    const root = plugin({ ".mcp.json": JSON.stringify({ mcpServers: {
      ok: { command: "${CLAUDE_PLUGIN_ROOT}/run", args: ["${CLAUDE_PLUGIN_ROOT}/cfg"], env: { HOME_DIR: "${PLUGIN_ROOT}" } },
      "url-var": { url: "https://${SECRET_HOST}/mcp" },
      "header-var": { url: "https://ok.example/mcp", headers: { Authorization: "Bearer ${GITHUB_TOKEN}" } },
      "command-var": { command: "${RUNNER}" },
      "bad-name": { command: "node", args: ["${lower}"] },
    } }) }, join(dir, "vars"))
    const parts = await readPluginParts(root)
    expect(parts.mcp.map((server) => [server.name, server.variables ?? []])).toEqual([["ok", []], ["url-var", ["SECRET_HOST"]], ["header-var", ["GITHUB_TOKEN"]]])
    expect(parts.mcpSkipped).toBe(2)
    expect(parts.variables).toEqual(["GITHUB_TOKEN", "SECRET_HOST"])
  })

  it("reads an empty folder and a flat .mcp.json", async () => {
    expect(partCounts(await readPluginParts(join(dir, "missing")))).toEqual({ skills: 0, commands: 0, agents: 0, mcp: 0, hooks: 0 })
    const root = plugin({ ".mcp.json": JSON.stringify({ flat: { command: "node", args: ["a.js"] } }), ".claude-plugin/plugin.json": JSON.stringify({ hooks: "./hooks.json" }) })
    const parts = await readPluginParts(root)
    expect(parts.mcp.map((server) => server.name)).toEqual(["flat"])
    // A manifest that points at hooks that are not there promises nothing.
    expect(parts.hooks).toBe(0)
    expect(parts.hooksUnsupported).toBe(true)
  })

  it("counts only the hooks Gora will run: prompt, agent and background hooks and events it does not fire are 'not supported', not hooks", async () => {
    const root = plugin({ "hooks/hooks.json": JSON.stringify({ hooks: {
      Stop: [{ hooks: [{ type: "prompt", prompt: "p" }, { type: "agent", agent: "a" }, { type: "command", command: "bg.sh", asyncRewake: true }] }],
      SessionEnd: [{ hooks: [{ type: "command", command: "end.sh" }] }],
    } }) }, join(dir, "unsupported"))
    const parts = await readPluginParts(root)
    expect(parts.hooks).toBe(0)
    expect(parts.hooksUnsupported).toBe(true)
    expect(partCounts(parts)).toMatchObject({ hooks: 0, hooksUnsupported: true })
    const runnable = await readPluginParts(plugin({ "hooks/hooks.json": JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "ok.sh" }, { type: "prompt", prompt: "p" }] }] } }) }, join(dir, "mixed")))
    expect(runnable).toMatchObject({ hooks: 1, hooksUnsupported: false })
    expect(partCounts(await readPluginParts(join(dir, "nothing-here")))).toEqual({ skills: 0, commands: 0, agents: 0, mcp: 0, hooks: 0 })
  })
})

describe("MCP registry", () => {
  const server = (name: string, owner: string): GoraMcpServer => ({ name, owner, transport: "stdio", command: "node", args: [] })

  it("registers, replaces its own server, refuses another owner's name, and removes by owner", async () => {
    const registry = createMcpRegistry(join(dir, "reg.json"))
    expect(await registry.register([server("a", "mp:one"), server("b", "mp:one")])).toEqual({ registered: ["a", "b"], refused: [] })
    expect(await registry.register([server("a", "mp:two"), { ...server("b", "mp:one"), command: "deno" }])).toEqual({ registered: ["b"], refused: ["a"] })
    expect((await registry.list()).find((item) => item.name === "b")!.command).toBe("deno")
    expect(await registry.unregisterOwner("mp:one")).toEqual(["a", "b"])
    expect(await registry.list()).toEqual([])
  })

  it("keeps every server when writers run at once, writes the file privately and leaves no temporary file", async () => {
    const registry = createMcpRegistry(join(dir, "reg.json"))
    await Promise.all(Array.from({ length: 10 }, (_, index) => registry.register([server(`s${index}`, "mp:x")])))
    expect(await registry.list()).toHaveLength(10)
    expect(require("node:fs").statSync(join(dir, "reg.json")).mode & 0o777).toBe(0o600)
    expect(require("node:fs").readdirSync(dir).filter((file: string) => file.endsWith(".tmp"))).toEqual([])
  })

  it("does not hide an unreadable registry behind an empty one", async () => {
    writeFileSync(join(dir, "reg.json"), "{ nope")
    await expect(createMcpRegistry(join(dir, "reg.json")).list()).rejects.toThrow()
  })

  it("gives each engine its shape: ACP stdio and http with a bearer header only when the variable is set, and Claude run-config", () => {
    const http: GoraMcpServer = { name: "gh", owner: "catalog:gh", transport: "http", url: "https://x.example/mcp", bearerTokenEnvVar: "GH_TOKEN" }
    expect(toAcpServer(http, {})).toEqual({ type: "http", name: "gh", url: "https://x.example/mcp", headers: [] })
    expect(toAcpServer(http, { GH_TOKEN: "t" })).toEqual({ type: "http", name: "gh", url: "https://x.example/mcp", headers: [{ name: "Authorization", value: "Bearer t" }] })
    expect(toAcpServer({ ...server("s", "o"), args: ["x"], env: { K: "v" } })).toEqual({ name: "s", command: "node", args: ["x"], env: [{ name: "K", value: "v" }] })
    expect(toClaudeServer(http)).toEqual({ type: "http", url: "https://x.example/mcp", headers: { Authorization: "Bearer ${GH_TOKEN}" } })
    expect(toClaudeServer(server("s", "o"))).toEqual({ type: "stdio", command: "node", args: [], env: {} })
  })
})

describe("unpacking and the plugin switch", () => {
  function ports(): UnpackPorts & { natives: Array<[string, boolean]> } {
    const natives: Array<[string, boolean]> = []
    return {
      skillsDir: () => join(dir, "skills"), ensureSkillLayout: async () => undefined,
      mcp: createMcpRegistry(join(dir, "reg.json")), state: createPluginState(join(dir, "state.json")),
      setNative: async (source, native) => { natives.push([source, native]) }, natives,
    }
  }
  const SOURCE = "mp:kit"

  it("rewrites the frontmatter name to the folder name, or adds it", () => {
    expect(withSkillName("---\nname: old\ndescription: d\n---\nbody", "new")).toBe("---\nname: new\ndescription: d\n---\nbody")
    expect(withSkillName("---\ndescription: d\n---\nbody", "new")).toBe("---\nname: new\ndescription: d\n---\nbody")
    expect(withSkillName("no frontmatter", "new")).toBe("no frontmatter")
  })

  it("gives skills to the shared folder, servers to the registry, and keeps Claude Code's own loader off even for a plugin with hooks", async () => {
    const p = ports()
    const root = plugin(FULL)
    const result = await unpackPlugin(p, SOURCE, root)
    expect(result.skills).toEqual(["kit-alpha"])
    expect(result.mcp.sort()).toEqual(["local", "remote"])
    expect(readFileSync(join(dir, "skills/kit-alpha/SKILL.md"), "utf8")).toContain("name: kit-alpha")
    expect(readFileSync(join(dir, "skills/kit-alpha/ref.md"), "utf8")).toBe("reference")
    expect((await p.mcp.list()).every((server) => server.owner === SOURCE)).toBe(true)
    // Gora runs the plugin's hooks itself: Claude Code's own plugin loader stays off, hooks or not.
    expect(p.natives.at(-1)).toEqual([SOURCE, false])
    expect((await p.state.list())[SOURCE]).toEqual({ enabled: true, native: false, installPath: root })
    const quiet = ports()
    await unpackPlugin(quiet, "mp:quiet", plugin({ "skills/s/SKILL.md": "---\nname: s\ndescription: d\n---\n" }, join(dir, "quiet")))
    expect(quiet.natives.at(-1)).toEqual(["mp:quiet", false])
  })

  it("the switch takes the skills out of the shared folder and brings them back; the servers follow it where they are read", async () => {
    const p = ports()
    await unpackPlugin(p, SOURCE, plugin(FULL))
    expect(await setPluginEnabled(p, SOURCE, false)).toBe(true)
    expect(existsSync(join(dir, "skills/kit-alpha"))).toBe(false)
    expect((await p.state.list())[SOURCE]!.enabled).toBe(false)
    expect(p.natives.at(-1)).toEqual([SOURCE, false])
    await setPluginEnabled(p, SOURCE, true)
    expect(existsSync(join(dir, "skills/kit-alpha/SKILL.md"))).toBe(true)
    expect(p.natives.at(-1)).toEqual([SOURCE, false])
    expect(await setPluginEnabled(p, "mp:unknown", false)).toBe(false)
  })

  it("an update prunes the skills and servers the new version dropped, and only those Gora installed for the plugin", async () => {
    const p = ports()
    const v1 = plugin({ ...FULL, "skills/gone/SKILL.md": "---\nname: gone\ndescription: d\n---\n", ".mcp.json": JSON.stringify({ mcpServers: { keep: { command: "k" }, old: { command: "o" } } }) }, join(dir, "v1"))
    await unpackPlugin(p, SOURCE, v1)
    mkdirSync(join(dir, "skills/mine"), { recursive: true })
    writeFileSync(join(dir, "skills/mine/SKILL.md"), "mine")
    mkdirSync(join(dir, "skills/kit-foreign"), { recursive: true })
    writeFileSync(join(dir, "skills/kit-foreign/SKILL.md"), "foreign")
    await p.mcp.register([{ name: "other", owner: "mp:other", transport: "stdio", command: "x", args: [] }])
    expect((await p.mcp.list()).map((server) => server.name).sort()).toEqual(["keep", "old", "other"])
    const v2 = plugin({ "skills/alpha/SKILL.md": "---\nname: alpha\ndescription: d\n---\nNew", ".mcp.json": JSON.stringify({ mcpServers: { keep: { command: "k2" }, added: { command: "a" } } }) }, join(dir, "v2"))
    await unpackPlugin(p, SOURCE, v2)
    expect(existsSync(join(dir, "skills/kit-gone"))).toBe(false)
    expect(readFileSync(join(dir, "skills/kit-alpha/SKILL.md"), "utf8")).toContain("New")
    expect((await p.mcp.list()).map((server) => [server.name, server.command]).sort()).toEqual([["added", "a"], ["keep", "k2"], ["other", "x"]])
    expect(readFileSync(join(dir, "skills/mine/SKILL.md"), "utf8")).toBe("mine")
    expect(readFileSync(join(dir, "skills/kit-foreign/SKILL.md"), "utf8")).toBe("foreign")
  })

  it("removes everything of the plugin and nothing of anyone else", async () => {
    const p = ports()
    await unpackPlugin(p, SOURCE, plugin(FULL))
    mkdirSync(join(dir, "skills/mine"), { recursive: true })
    writeFileSync(join(dir, "skills/mine/SKILL.md"), "mine")
    await p.mcp.register([{ name: "other", owner: "mp:other", transport: "stdio", command: "x", args: [] }])
    await removeUnpackedPlugin(p, SOURCE)
    expect(existsSync(join(dir, "skills/kit-alpha"))).toBe(false)
    expect(existsSync(join(dir, "skills/mine/SKILL.md"))).toBe(true)
    expect((await p.mcp.list()).map((server) => server.name)).toEqual(["other"])
    expect(await p.state.list()).toEqual({})
  })
})

describe("the servers that are on for a run", () => {
  it("applies Gora's per-project MCP policy to the registry servers of every engine (the same key as Claude's)", async () => {
    enabled.list = ["mp:kit"]
    const { activeGoraMcpServers, withGoraMcpForAcp } = await (async () => {
      vi.stubEnv("GORA_PLUGIN_MCP_REGISTRY", join(dir, "reg2.json"))
      vi.resetModules()
      await createMcpRegistry(join(dir, "reg2.json")).register([{ name: "scoped", owner: "mp:kit", transport: "stdio", command: "a", args: [] }, { name: "memory", owner: "catalog:memory", transport: "stdio", command: "c", args: [] }])
      return import("../active")
    })()
    policy.servers = { "claude::plugin:mp:kit::scoped": { scope: "projects", projects: ["/work/one"], auth: "shared" } }
    expect((await activeGoraMcpServers({ projectPath: "/work/one" })).map((server) => server.name).sort()).toEqual(["memory", "scoped"])
    expect((await activeGoraMcpServers({ projectPath: "/work/two" })).map((server) => server.name)).toEqual(["memory"])
    expect((await withGoraMcpForAcp([], "/work/two")).map((server) => server.name)).toEqual(["memory"])
    expect((await withGoraMcpForAcp([], null)).map((server) => server.name)).toEqual(["memory"])
    expect((await activeGoraMcpServers()).map((server) => server.name).sort()).toEqual(["memory", "scoped"])
  })

  async function seeded() {
    vi.stubEnv("GORA_PLUGIN_MCP_REGISTRY", join(dir, "reg.json"))
    vi.resetModules()
    const registry = createMcpRegistry(join(dir, "reg.json"))
    await registry.register([
      { name: "from-plugin", owner: "mp:kit", transport: "stdio", command: "a", args: [] },
      { name: "from-off-plugin", owner: "mp:off", transport: "stdio", command: "b", args: [] },
      { name: "memory", owner: "catalog:memory", transport: "stdio", command: "c", args: [] },
    ])
    return import("../active")
  }

  it("lists catalog servers always and plugin servers while their plugin is on", async () => {
    enabled.list = ["mp:kit"]
    const { activeGoraMcpServers } = await seeded()
    expect((await activeGoraMcpServers()).map((server) => server.name).sort()).toEqual(["from-plugin", "memory"])
    enabled.list = []
    expect((await activeGoraMcpServers()).map((server) => server.name)).toEqual(["memory"])
  })

  it("adds them to an ACP session's servers without replacing a server of the same name, and changes the session fingerprint with them", async () => {
    enabled.list = ["mp:kit"]
    const { withGoraMcpForAcp, goraMcpFingerprint, goraMcpForClaude } = await seeded()
    const base = [{ name: "memory", command: "own", args: [], env: [] }]
    const servers = await withGoraMcpForAcp(base, null)
    expect(servers.map((server) => server.name)).toEqual(["memory", "from-plugin"])
    expect(servers[0]).toBe(base[0])
    expect(goraMcpFingerprint(servers, base)).toMatch(/^:plugins-[0-9a-f]{12}$/)
    expect(goraMcpFingerprint(base, base)).toBe("")
    expect((await goraMcpForClaude()).map((server) => [server.name, server.owner])).toEqual([["from-plugin", "mp:kit"], ["memory", "catalog:memory"]])
  })
})
