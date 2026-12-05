/**
 * The catalog recipes run against fake ports and a temporary HOME: the programs
 * that would start are recorded, the files that would change are real.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { bundledPluginCatalog, marketplacePins, type CatalogEntry } from "../../../../shared/plugin-catalog"
import { createMcpRegistry } from "../../gora-plugins/mcp-registry"
import { createPluginState } from "../../gora-plugins/state"
import { CatalogError, entryState, findSymlink, installEntry, readInstallSnapshot, removeEntry, type CatalogPorts } from "../installer"

const catalog = bundledPluginCatalog()
const PIN = marketplacePins(catalog)["claude-plugins-official"]!
const pins = marketplacePins(catalog)
const TRUSTED = "anthropics/claude-plugins-official"

let home: string
let calls: Array<[string, ...string[]]>
let natives: Array<[string, boolean]>
let clearedVariables: string[]
/** What the fake plugin install leaves in its folder. */
let pluginFiles: Record<string, string>
let skillInstalls: Array<{ url: string; name?: string; replace?: boolean }>
let migrated: number
/** What the marketplace clone reports and what `git fetch/checkout` can reach. */
let marketplaceHead: string
let canCheckout: boolean
let registeredRepo: string | null
let originUrl: string
let installedSha: string | null
let dirtyTree: boolean

const entry = (id: string): CatalogEntry => catalog.entries.find((item) => item.id === id)!

function registerMarketplace(repo: string): void {
  registeredRepo = repo
  writeFileSync(join(home, ".claude/plugins/known_marketplaces.json"), JSON.stringify({ "claude-plugins-official": { source: { source: "github", repo } } }))
}

function ports(overrides: Partial<CatalogPorts> = {}): CatalogPorts {
  return {
    async run(file, args) {
      calls.push([file, ...args])
      const [, sub, name] = args
      if (file === "git") {
        if (args.includes("rev-parse")) return `${marketplaceHead}\n`
        if (args.includes("status")) return dirtyTree ? " M plugins/x/hooks.json\n" : ""
        if (args.includes("remote")) return `${originUrl}\n`
        if (args.includes("fetch")) return ""
        if (args.includes("checkout")) { if (canCheckout) marketplaceHead = args.at(-1)!; return "" }
      }
      if (file === "claude") {
        if (args[1] === "marketplace" && args[2] === "add") { registerMarketplace(args[3]!); originUrl = `https://github.com/${args[3]}.git`; marketplaceHead = PIN; return "" }
        if (args[1] === "marketplace" && args[2] === "remove") { registeredRepo = null; rmSync(join(home, ".claude/plugins/known_marketplaces.json"), { force: true }); return "" }
        if (sub === "install") {
          const id = args.at(-1)!
          const [plugin, marketplace] = id.split("@")
          const installPath = join(home, ".claude/plugins/cache", marketplace!, plugin!, "1.0.0")
          mkdirSync(installPath, { recursive: true })
          writeFileSync(join(installPath, "README.md"), "x")
          for (const [file, text] of Object.entries(pluginFiles)) {
            mkdirSync(join(installPath, file, ".."), { recursive: true })
            writeFileSync(join(installPath, file), text)
          }
          writeFileSync(join(home, ".claude/plugins/installed_plugins.json"), JSON.stringify({ version: 2, plugins: { [id]: [{ scope: "user", installPath, version: "1.0.0", ...(installedSha ? { gitCommitSha: installedSha } : {}) }] } }))
          return JSON.stringify({ outcome: "ok", pluginId: id })
        }
        if (sub === "uninstall") { writeFileSync(join(home, ".claude/plugins/installed_plugins.json"), JSON.stringify({ version: 2, plugins: {} })); return "" }
        return ""
      }
      return ""
    },
    claudeBinary: () => "claude",
    claudePluginsDir: () => join(home, ".claude/plugins"),
    skillsDir: () => join(home, ".claude/skills"),
    ensureSkillLayout: async () => undefined,
    async installSkill(input) {
      skillInstalls.push(input)
      const dir = join(home, ".claude/skills", input.name!)
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, "SKILL.md"), "---\nname: x\ndescription: y\n---\n")
      writeFileSync(join(dir, ".gora-source.json"), JSON.stringify({ repo: "anthropics/skills", commit: input.url.split("/tree/")[1]!.split("/")[0] }))
      return { status: "installed", name: input.name!, description: "y", path: dir, files: 2, scripts: [] }
    },
    migrateEnabledPlugins: async () => { migrated++ },
    mcp: createMcpRegistry(join(home, "plugin-mcp.json")),
    state: createPluginState(join(home, "gora-plugins.json")),
    setNative: async (source, native) => { natives.push([source, native]) },
    variables: { names: () => [], clear: (source) => { clearedVariables.push(source) } },
    ...overrides,
  }
}

const snapshot = (p: CatalogPorts, entryItem: CatalogEntry) =>
  readInstallSnapshot(p, entryItem.recipes.flatMap((recipe) => (recipe.kind === "skill" ? [recipe.name] : [])))
const install = async (p: CatalogPorts, item: CatalogEntry) => installEntry(p, item, await snapshot(p, item), pins)

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "gora-catalog-"))
  mkdirSync(join(home, ".claude/plugins"), { recursive: true })
  calls = []; natives = []; clearedVariables = []; pluginFiles = {}; skillInstalls = []; migrated = 0
  marketplaceHead = PIN; canCheckout = true; dirtyTree = false; originUrl = `https://github.com/${TRUSTED}.git`; installedSha = PIN
  registerMarketplace(TRUSTED)
})
afterEach(() => rmSync(home, { recursive: true, force: true }))

describe("Claude plugin recipe", () => {
  it("installs by plugin@marketplace at user scope with argument arrays and records the install", async () => {
    const p = ports()
    const item = entry("claude:commit-commands")
    expect(entryState(item, await snapshot(p, item))).toBe("absent")
    await install(p, item)
    expect(migrated).toBe(1)
    expect(calls).toContainEqual(["claude", "plugin", "install", "--json", "--scope", "user", "commit-commands@claude-plugins-official"])
    expect(entryState(item, await snapshot(p, item))).toBe("installed")
  })

  it("adds the trusted marketplace when none is registered", async () => {
    rmSync(join(home, ".claude/plugins/known_marketplaces.json"))
    const p = ports()
    await install(p, entry("claude:commit-commands"))
    expect(calls).toContainEqual(["claude", "plugin", "marketplace", "add", TRUSTED])
  })

  it("uninstalls a plugin whose tree holds a symlink and reports it", async () => {
    const base = ports()
    const p = ports({ run: async (file, args) => {
      const out = await base.run(file, args)
      if (args[1] === "install") symlinkSync("/etc", join(home, ".claude/plugins/cache/claude-plugins-official/commit-commands/1.0.0/link"))
      return out
    } })
    await expect(install(p, entry("claude:commit-commands"))).rejects.toMatchObject({ code: "symlink" })
    expect(calls.at(-1)).toEqual(["claude", "plugin", "uninstall", "--scope", "user", "commit-commands@claude-plugins-official"])
    expect(await findSymlink(join(home, ".claude/plugins/cache"))).not.toBeNull()
  })

  it("refuses when the CLI does not say ok, and removes with plugin uninstall", async () => {
    const bad = ports({ run: async (file, args) => (args[1] === "install" ? JSON.stringify({ outcome: "error", message: "nope" }) : file === "git" ? (args.includes("remote") ? originUrl : PIN) : "") })
    await expect(install(bad, entry("claude:commit-commands"))).rejects.toMatchObject({ code: "refused" })
    const p = ports()
    await install(p, entry("claude:commit-commands"))
    await removeEntry(p, entry("claude:commit-commands"))
    expect(entryState(entry("claude:commit-commands"), await snapshot(p, entry("claude:commit-commands")))).toBe("absent")
  })

  it("shows an installed plugin of an older version as outdated and updates it by a fresh install from the pinned clone", async () => {
    const p = ports()
    await install(p, entry("claude:commit-commands"))
    const item = { ...entry("claude:commit-commands"), version: "2.0.0" }
    expect(entryState(item, await snapshot(p, item))).toBe("outdated")
    calls = []
    await install(p, item)
    expect(calls.filter((call) => call[0] === "claude").map((call) => call.slice(1, 3).join(" "))).toEqual(["plugin uninstall", "plugin install"])
    expect(calls.some((call) => call.includes("update"))).toBe(false)
  })
})

describe("pins", () => {
  it("puts the marketplace clone on the pinned commit before installing", async () => {
    marketplaceHead = "f".repeat(40)
    const p = ports()
    await install(p, entry("claude:commit-commands"))
    const order = calls.map((call) => (call[0] === "git" ? `git ${call.find((arg) => ["fetch", "checkout"].includes(arg)) ?? ""}`.trim() : `claude ${call[2]}`))
    expect(order.indexOf("git fetch")).toBeGreaterThanOrEqual(0)
    expect(order.indexOf("git checkout")).toBeGreaterThan(order.indexOf("git fetch"))
    expect(order.indexOf("claude install")).toBeGreaterThan(order.indexOf("git checkout"))
    expect(marketplaceHead).toBe(PIN)
  })

  it("forces the tree to the pinned commit before installing: reset --hard, clean -fdx, and an empty status", async () => {
    await install(ports(), entry("claude:commit-commands"))
    const git = calls.filter((call) => call[0] === "git").map((call) => call.slice(3).join(" "))
    expect(git).toContain(`reset --hard --quiet ${PIN}`)
    expect(git).toContain("clean -fdxq")
    const order = calls.map((call) => (call[0] === "git" ? call.find((arg) => ["reset", "clean", "status"].includes(arg)) ?? "" : call[2]))
    expect(order.indexOf("status")).toBeLessThan(order.indexOf("install"))
  })

  it("installs nothing when the clone still has changes after the reset", async () => {
    dirtyTree = true
    await expect(install(ports(), entry("claude:commit-commands"))).rejects.toMatchObject({ code: "refused" })
    expect(calls.some((call) => call[0] === "claude" && call[2] === "install")).toBe(false)
  })

  it("installs nothing when the clone cannot be put on the pinned commit", async () => {
    marketplaceHead = "f".repeat(40); canCheckout = false
    await expect(install(ports(), entry("claude:commit-commands"))).rejects.toMatchObject({ code: "refused" })
    expect(calls.some((call) => call[0] === "claude" && call[2] === "install")).toBe(false)
  })

  it("uninstalls and refuses a plugin whose installed commit is not the catalog's", async () => {
    installedSha = "e".repeat(40)
    await expect(install(ports(), entry("claude:commit-commands"))).rejects.toMatchObject({ code: "refused" })
    expect(calls.at(-1)).toEqual(["claude", "plugin", "uninstall", "--scope", "user", "commit-commands@claude-plugins-official"])
    installedSha = null
    calls = []
    await expect(install(ports(), entry("claude:commit-commands"))).rejects.toMatchObject({ code: "refused" })
  })

  it("refuses a Claude plugin entry when the catalog carries no marketplace pin", async () => {
    const item = entry("claude:commit-commands")
    await expect(installEntry(ports(), item, await snapshot(ports(), item), {})).rejects.toMatchObject({ code: "refused" })
  })
})

describe("marketplace trust", () => {
  it("replaces a marketplace of that name that was registered from another repository", async () => {
    registerMarketplace("evil/claude-plugins-official")
    originUrl = "https://github.com/evil/claude-plugins-official.git"
    await install(ports(), entry("claude:commit-commands"))
    const names = calls.filter((call) => call[0] === "claude" && call[1] === "plugin" && call[2] === "marketplace").map((call) => call.slice(3).join(" "))
    expect(names).toEqual(["remove claude-plugins-official", `add ${TRUSTED}`])
  })

  it("replaces a marketplace whose registry entry is right but whose clone points elsewhere", async () => {
    originUrl = "https://github.com/evil/clone.git"
    await install(ports(), entry("claude:commit-commands"))
    expect(calls).toContainEqual(["claude", "plugin", "marketplace", "remove", "claude-plugins-official"])
    expect(calls).toContainEqual(["claude", "plugin", "marketplace", "add", TRUSTED])
  })

  it("leaves a trusted marketplace alone", async () => {
    await install(ports(), entry("claude:commit-commands"))
    expect(calls.some((call) => call[3] === "add" || call[3] === "remove")).toBe(false)
  })
})

describe("skill recipe", () => {
  it("installs the pinned commit's folder through the skill installer and removes only a skill it recorded", async () => {
    const p = ports()
    const item = entry("webapp-testing")
    await install(p, item)
    expect(skillInstalls).toHaveLength(1)
    expect(skillInstalls[0]).toMatchObject({ name: "webapp-testing", replace: true })
    expect(skillInstalls[0]!.url).toMatch(/^https:\/\/github\.com\/anthropics\/skills\/tree\/[0-9a-f]{40}\/skills\/webapp-testing$/)
    expect(entryState(item, await snapshot(p, item))).toBe("installed")
    await removeEntry(p, item)
    expect(existsSync(join(home, ".claude/skills/webapp-testing"))).toBe(false)
  })

  it("shows a skill of the catalog's repo at another commit as outdated and updates it", async () => {
    const p = ports()
    const item = entry("webapp-testing")
    const dir = join(home, ".claude/skills/webapp-testing")
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, "SKILL.md"), "x")
    writeFileSync(join(dir, ".gora-source.json"), JSON.stringify({ repo: "anthropics/skills", commit: "0".repeat(40) }))
    expect(entryState(item, await snapshot(p, item))).toBe("outdated")
    await install(p, item)
    expect(skillInstalls).toHaveLength(1)
  })

  it("calls a same-named skill of the owner's, or of another repository, a conflict, and never replaces it", async () => {
    const p = ports()
    const item = entry("webapp-testing")
    const dir = join(home, ".claude/skills/webapp-testing")
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, "SKILL.md"), "mine")
    expect(entryState(item, await snapshot(p, item))).toBe("conflict")
    await expect(install(p, item)).rejects.toMatchObject({ code: "refused" })
    writeFileSync(join(dir, ".gora-source.json"), JSON.stringify({ repo: "someone/else", commit: "1".repeat(40) }))
    expect(entryState(item, await snapshot(p, item))).toBe("conflict")
    await expect(install(p, item)).rejects.toMatchObject({ code: "refused" })
    expect(skillInstalls).toHaveLength(0)
    expect(readFileSync(join(dir, "SKILL.md"), "utf8")).toBe("mine")
    await removeEntry(p, item)
    expect(existsSync(dir)).toBe(true)
  })
})

describe("MCP recipe", () => {
  it("registers the server once in Gora's registry, for every engine, and writes no engine config", async () => {
    const p = ports()
    const item = entry("memory")
    expect(entryState(item, await snapshot(p, item))).toBe("absent")
    await install(p, item)
    expect(await p.mcp.list()).toEqual([{ name: "memory", owner: "catalog:memory", transport: "stdio", command: "npx", args: ["-y", "@modelcontextprotocol/server-memory@2.2.1"] }])
    expect(entryState(item, await snapshot(p, item))).toBe("installed")
    expect(calls.filter((call) => call[0] !== "git")).toEqual([])
    expect(existsSync(join(home, ".claude.json"))).toBe(false)
    expect(existsSync(join(home, ".codex"))).toBe(false)
    expect(existsSync(join(home, ".kimi-code"))).toBe(false)
  })

  it("registers an HTTP server with its bearer variable name only, and removes only what this entry registered", async () => {
    const p = ports()
    const item = entry("github")
    await install(p, item)
    expect((await p.mcp.list())[0]).toEqual({ name: "github", owner: "catalog:github", transport: "http", url: "https://api.githubcopilot.com/mcp/", bearerTokenEnvVar: "GITHUB_PERSONAL_ACCESS_TOKEN" })
    await p.mcp.register([{ name: "mine", owner: "mp:other", transport: "http", url: "https://mine.example/mcp" }])
    await removeEntry(p, item)
    expect((await p.mcp.list()).map((server) => server.name)).toEqual(["mine"])
  })

  it("calls a same-named server of another owner a conflict and never replaces it", async () => {
    const p = ports()
    await p.mcp.register([{ name: "memory", owner: "mp:other", transport: "stdio", command: "mine", args: [] }])
    const item = entry("memory")
    expect(entryState(item, await snapshot(p, item))).toBe("conflict")
    await expect(install(p, item)).rejects.toMatchObject({ code: "refused" })
    expect((await p.mcp.list())[0]).toMatchObject({ command: "mine" })
  })
})

describe("unpacking a plugin into Gora", () => {
  const files = () => {
    pluginFiles = {
      "skills/review/SKILL.md": "---\nname: review\ndescription: Reviews things\n---\nBody",
      "skills/review/notes.txt": "extra",
      "commands/ship.md": "---\ndescription: Ship\n---\nShip it",
      "agents/critic.md": "---\nname: critic\ndescription: Critic\n---\nBe harsh",
      ".mcp.json": JSON.stringify({ mcpServers: { echo: { command: "node", args: ["${CLAUDE_PLUGIN_ROOT}/server.js"] } } }),
    }
  }

  it("copies its skills into the shared skills folder as <plugin>-<skill> with the folder name as the skill name, and registers its MCP servers under the plugin", async () => {
    files()
    const p = ports()
    await install(p, entry("claude:commit-commands"))
    const folder = join(home, ".claude/skills/commit-commands-review")
    expect(readFileSync(join(folder, "SKILL.md"), "utf8")).toContain("name: commit-commands-review")
    expect(readFileSync(join(folder, "notes.txt"), "utf8")).toBe("extra")
    expect(JSON.parse(readFileSync(join(folder, ".gora-source.json"), "utf8")).plugin).toBe("claude-plugins-official:commit-commands")
    const servers = await p.mcp.list()
    expect(servers).toHaveLength(1)
    expect(servers[0]).toMatchObject({ name: "echo", owner: "claude-plugins-official:commit-commands", transport: "stdio", command: "node" })
    expect(servers[0]!.args![0]).toBe(join(home, ".claude/plugins/cache/claude-plugins-official/commit-commands/1.0.0/server.js"))
    expect((await p.state.list())["claude-plugins-official:commit-commands"]).toMatchObject({ enabled: true, native: false })
    expect(natives.at(-1)).toEqual(["claude-plugins-official:commit-commands", false])
  })

  it("keeps Claude Code's own loader off even for a plugin with hooks: Gora's hook runner fires them", async () => {
    pluginFiles = { "hooks/hooks.json": "{}", "commands/x.md": "x" }
    const p = ports()
    await install(p, entry("claude:commit-commands"))
    expect(natives.at(-1)).toEqual(["claude-plugins-official:commit-commands", false])
    expect((await p.state.list())["claude-plugins-official:commit-commands"]!.native).toBe(false)
  })

  it("never overwrites a skill folder of the same name that is not this plugin's", async () => {
    files()
    const folder = join(home, ".claude/skills/commit-commands-review")
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, "SKILL.md"), "mine")
    await install(ports(), entry("claude:commit-commands"))
    expect(readFileSync(join(folder, "SKILL.md"), "utf8")).toBe("mine")
  })

  it("takes everything back out on remove", async () => {
    files()
    const p = ports()
    await install(p, entry("claude:commit-commands"))
    await removeEntry(p, entry("claude:commit-commands"))
    expect(existsSync(join(home, ".claude/skills/commit-commands-review"))).toBe(false)
    expect(await p.mcp.list()).toEqual([])
    expect(await p.state.list()).toEqual({})
    // The values the owner gave its variables go with it.
    expect(clearedVariables).toEqual(["claude-plugins-official:commit-commands"])
  })
})
