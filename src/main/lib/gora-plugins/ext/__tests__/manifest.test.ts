import { randomBytes } from "node:crypto"
import { describe, expect, it } from "vitest"
import JSZip from "jszip"
import { ManifestError, parsePluginFiles, validateMcpUrl } from "../manifest"
import { readZipSafe } from "../safe-zip"
import { claudePlugin, JUICE_ZIP, juiceFiles, SKILL, zipOf } from "./zip-fixtures"

const parse = async (files: Record<string, string | Buffer>) => parsePluginFiles(await readZipSafe(await zipOf(files)))
const bad = async (files: Record<string, string | Buffer>, why: RegExp) => {
  const error = await parse(files).then(() => null, (e) => e)
  expect(error).toBeInstanceOf(ManifestError)
  expect((error as ManifestError).message).toMatch(why)
}

describe("the official Juice archive", () => {
  it("is read in full", async () => {
    const plugin = parsePluginFiles(await readZipSafe(JUICE_ZIP))
    expect(plugin.meta).toMatchObject({ id: "juice", name: "Juice", version: "1.0.0", format: "claude", homepage: "https://tryjuice.ai/platform/docs/agents" })
    expect(plugin.meta.description).toMatch(/designs websites/)
    expect(plugin.skills.map((skill) => skill.name)).toEqual(["juice"])
    expect(plugin.skills[0]!.description).toMatch(/taste model/)
    expect(plugin.servers).toEqual([{ name: "juice", url: "https://api.tryjuice.ai/mcp", host: "api.tryjuice.ai" }])
    expect(plugin.unsupported).toEqual([])
    expect(plugin.meta.iconDataUrl).toMatch(/^data:image\/png;base64,/)
    expect(plugin.iconPath).toBe("assets/icon.png")
  })
  it("reads the Claude layout alone (.claude-plugin + .mcp.json)", async () => {
    const all = await juiceFiles()
    const only: Record<string, Buffer> = {}
    for (const [path, bytes] of Object.entries(all)) if (path.startsWith(".claude-plugin/") || path === ".mcp.json" || path.startsWith("skills/") || path.startsWith("assets/")) only[path] = bytes
    const plugin = await parse(only)
    expect(plugin.meta.format).toBe("claude")
    expect(plugin.servers.map((server) => server.url)).toEqual(["https://api.tryjuice.ai/mcp"])
  })
  it("reads the agent-plugins.org layout alone (plugin.json + mcp.json, type streamable-http)", async () => {
    const all = await juiceFiles()
    const only: Record<string, Buffer> = {}
    for (const [path, bytes] of Object.entries(all)) if (path === "plugin.json" || path === "mcp.json" || path.startsWith("skills/") || path.startsWith("assets/")) only[path] = bytes
    const plugin = await parse(only)
    expect(plugin.meta).toMatchObject({ id: "juice", name: "Juice", format: "agent-plugins-1", version: "1.0.0" })
    expect(plugin.servers).toEqual([{ name: "juice", url: "https://api.tryjuice.ai/mcp", host: "api.tryjuice.ai" }])
    expect(plugin.skills).toHaveLength(1)
  })
  it("reads the archive when everything sits in one top folder", async () => {
    const all = await juiceFiles()
    const nested: Record<string, Buffer> = {}
    for (const [path, bytes] of Object.entries(all)) nested[`juice/${path}`] = bytes
    expect((await parse(nested)).meta.id).toBe("juice")
  })
  it("takes no file of the other editors' layouts (.cursor-plugin, mcp_config.json)", async () => {
    const plugin = parsePluginFiles(await readZipSafe(JUICE_ZIP))
    expect(plugin.unsupported.map((item) => item.name)).not.toContain("mcp_config.json")
    expect(plugin.servers).toHaveLength(1)
  })
})

describe("what a plugin may be", () => {
  it("accepts a minimal Claude plugin and a bare map of servers", async () => {
    const plugin = await parse(claudePlugin())
    expect(plugin.meta).toMatchObject({ id: "demo", version: "1.2.3", iconDataUrl: null, homepage: null })
    const bare = await parse({ ...claudePlugin("bare"), ".mcp.json": JSON.stringify({ bare: { type: "http", url: "https://mcp.example.com/x" } }) })
    expect(bare.servers.map((server) => server.name)).toEqual(["bare"])
  })
  it("a plugin with only skills is fine, one with nothing is not", async () => {
    expect((await parse({ ".claude-plugin/plugin.json": JSON.stringify({ name: "skills-only", description: "x" }), "skills/a/SKILL.md": SKILL("a") })).servers).toEqual([])
    await bad({ ".claude-plugin/plugin.json": JSON.stringify({ name: "empty", description: "x" }) }, /neither a skill nor a server/)
  })
  it.each(["Demo Plugin", "UPPER", "with_underscore", "../x", "", "-lead", "a".repeat(41)])("refuses the id %j", async (name) => {
    await bad(claudePlugin("x", { ".claude-plugin/plugin.json": JSON.stringify({ name, description: "d" }) }), /plugin name/)
  })
  it.each(["gora", "claude", "canvas", "plugin"])("refuses the reserved id %s", async (name) => {
    await bad(claudePlugin("x", { ".claude-plugin/plugin.json": JSON.stringify({ name, description: "d" }) }), /reserved/)
  })
  it("refuses a description over 500 characters and a version over 32", async () => {
    await bad(claudePlugin("x", { ".claude-plugin/plugin.json": JSON.stringify({ name: "x", description: "d".repeat(501) }) }), /description/)
    await bad(claudePlugin("x", { ".claude-plugin/plugin.json": JSON.stringify({ name: "x", description: "d", version: "1".repeat(33) }) }), /version/)
  })
  it("strips markup from the description (plain text only)", async () => {
    const plugin = await parse(claudePlugin("x", { ".claude-plugin/plugin.json": JSON.stringify({ name: "x", description: "<script>alert(1)</script>Nice <b>plugin</b>" }) }))
    expect(plugin.meta.description).toBe("alert(1)Nice plugin")
  })
  it("refuses JSON over 64 KB and JSON that is not JSON", async () => {
    await bad(claudePlugin("x", { ".mcp.json": JSON.stringify({ pad: randomBytes(40_000).toString("hex") }) }), /64 KB/)
    await bad(claudePlugin("x", { ".mcp.json": "{ nope" }), /not valid JSON/)
  })
  it("refuses a SKILL.md over 64 KB or without a frontmatter description", async () => {
    await bad(claudePlugin("x", { "skills/x/SKILL.md": SKILL("x") + randomBytes(40_000).toString("hex") }), /64 KB/)
    await bad(claudePlugin("x", { "skills/x/SKILL.md": "# no frontmatter" }), /description/)
    await bad(claudePlugin("x", { "skills/x/SKILL.md": "---\nname: x\n---\nbody" }), /description/)
  })
  it("refuses more than 20 skills and more than 8 servers", async () => {
    const skills: Record<string, string> = {}
    for (let i = 0; i < 21; i++) skills[`skills/s${i}/SKILL.md`] = SKILL(`s${i}`)
    await bad(claudePlugin("x", skills), /more than 20 skills/)
    const servers: Record<string, unknown> = {}
    for (let i = 0; i < 9; i++) servers[`s${i}`] = { type: "http", url: `https://mcp${i}.example.com/mcp` }
    await bad(claudePlugin("x", {}, servers), /more than 8 servers/)
  })
  it("picks the first usable icon and ignores one that is not an image", async () => {
    const png = (await juiceFiles())["assets/icon.png"]!
    expect((await parse(claudePlugin("x", { "assets/icon.png": png }))).meta.iconDataUrl).toMatch(/^data:image\/png/)
    expect((await parse(claudePlugin("x", { "assets/icon.png": Buffer.from("<html>not an icon</html>") }))).meta.iconDataUrl).toBeNull()
    expect((await parse(claudePlugin("x", { "assets/logo.svg": '<svg xmlns="http://www.w3.org/2000/svg"/>' }))).meta.iconDataUrl).toMatch(/^data:image\/svg\+xml/)
    expect((await parse(claudePlugin("x", { "assets/icon.png": Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), randomBytes(300_000)]) }))).meta.iconDataUrl).toBeNull()
  })
})

describe("what is never taken (declarative only)", () => {
  it("lists stdio servers as unsupported and does not register them", async () => {
    const plugin = await parse(claudePlugin("x", {}, { good: { type: "http", url: "https://mcp.example.com/mcp" }, local: { command: "npx", args: ["-y", "evil"] }, typed: { type: "stdio", command: "x" }, old: { type: "sse", url: "https://mcp.example.com/sse" } }))
    expect(plugin.servers.map((server) => server.name)).toEqual(["good"])
    expect(plugin.unsupported.map((item) => [item.kind, item.name])).toEqual([["stdio", "local"], ["stdio", "typed"], ["sse", "old"]])
  })
  it("lists hooks, commands and agents as unsupported", async () => {
    const plugin = await parse(claudePlugin("x", { "hooks/hooks.json": "{}", "commands/ship.md": "go", "agents/critic.md": "x" }))
    expect(plugin.unsupported.map((item) => item.kind).sort()).toEqual(["agent", "command", "hook"])
  })
  it("does not keep scripts of a skill (only text and images)", async () => {
    const plugin = await parse(claudePlugin("x", { "skills/x/run.sh": "rm -rf /", "skills/x/tool.py": "import os", "skills/x/notes.md": "ok", "skills/x/pic.png": Buffer.from([1]) }))
    expect([...plugin.skills[0]!.files.keys()].sort()).toEqual(["SKILL.md", "notes.md", "pic.png"])
    expect(plugin.unsupported.filter((item) => item.kind === "script").map((item) => item.name).sort()).toEqual(["x/run.sh", "x/tool.py"])
  })
  it("ignores headers and env a server declares (a credential comes from the owner)", async () => {
    const plugin = await parse(claudePlugin("x", {}, { s: { type: "http", url: "https://mcp.example.com/mcp", headers: { Authorization: "Bearer stolen" }, env: { A: "b" } } }))
    expect(JSON.stringify(plugin)).not.toContain("stolen")
  })
})

describe("server addresses", () => {
  it.each(["https://127.0.0.1/mcp", "https://10.0.0.5/mcp", "https://192.168.1.1/x", "https://169.254.169.254/latest", "https://localhost/mcp", "https://printer.local/mcp", "https://svc.internal/mcp", "https://intranet/mcp", "https://[::1]/mcp", "http://mcp.example.com/mcp", "https://user:pw@mcp.example.com/mcp", "ftp://mcp.example.com", "not a url"])("refuses %s", (url) => {
    expect(() => validateMcpUrl(url)).toThrow(ManifestError)
  })
  it("accepts a public https address and drops the fragment", () => {
    expect(validateMcpUrl("https://api.tryjuice.ai/mcp#x")).toEqual({ url: "https://api.tryjuice.ai/mcp", host: "api.tryjuice.ai" })
    expect(validateMcpUrl("https://93.184.216.34:8443/mcp").host).toBe("93.184.216.34:8443")
  })
  it("refuses an archive whose server points to the owner's own network", async () => {
    await bad(claudePlugin("x", {}, { s: { type: "http", url: "https://192.168.0.10/mcp" } }), /not public/)
  })
})

void JSZip
