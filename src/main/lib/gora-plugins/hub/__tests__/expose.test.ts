import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"

const h = vi.hoisted(() => ({ servers: [] as any[], info: null as any }))
vi.mock("../../active", () => ({ activeGoraMcpServers: async () => h.servers }))
vi.mock("../../ext/store", () => ({ getInstalledExt: async (id: string) => (h.info && id === "juice" ? { id, state: { enabled: true }, info: h.info } : null) }))

import { setPolicyDirForTests, usageToday, writeProvider } from "../../../design/provider/settings"
import { resetExposeBackoff, callExposedTool, hubAiSdkTools, hubClaudeMcpServers, hubToolsFingerprint, listExposedTools, wireName, type ExposedTool } from "../expose"
import { PluginHub } from "../hub"
import { memoryVault } from "../vault"
import { MOCK_KEY, startMock, type Mock } from "./mock-servers"

let mock: Mock
let vault: ReturnType<typeof memoryVault>
let hub: PluginHub
let root = ""

const INFO = () => ({ meta: { id: "juice", name: "Juice" }, servers: [{ name: "juice", host: "x", url: "x" }], unsupported: [], capabilities: { design: { create: "create_generation", get: "get_generation", wait: "wait_for_generation", html: "get_generation_html", download: "get_generation_download_url", account: "get_account" } }, paidTools: ["create_generation"], skills: ["juice"], sha256: "a".repeat(64) })

beforeEach(async () => {
  mock = await startMock()
  vault = memoryVault()
  hub = new PluginHub({ vault, net: { allowPrivate: true }, connectTimeoutMs: 4000, findServer: async (pluginId, server) => (pluginId === "juice" && server === "juice" ? { pluginId, server, url: mock.url } : null) })
  h.servers = [{ name: "ext-juice-juice", hubName: "juice", owner: "ext:juice", transport: "http", url: mock.url, access: "hub" }]
  h.info = INFO()
  root = mkdtempSync(join(tmpdir(), "gora-expose-"))
  setPolicyDirForTests(mkdtempSync(join(tmpdir(), "gora-expose-policy-")))
  resetExposeBackoff()
})
afterEach(async () => { await hub.closeAll(); await mock.close(); rmSync(root, { recursive: true, force: true }) })

const signIn = () => hub.setKey("juice", "juice", MOCK_KEY)
const ctx = () => ({ projectPath: root, hub })
const textOf = (value: any) => value.content[0].text as string

describe("wire names", () => {
  it("are plugin_<id>__<tool>, at most 64 characters, unique", () => {
    expect(wireName("juice", "create_generation", new Set())).toBe("plugin_juice__create_generation")
    const long = wireName("juice", "x".repeat(80), new Set())
    expect(long.length).toBeLessThanOrEqual(64)
    expect(wireName("juice", `${"x".repeat(79)}y`, new Set())).not.toBe(long)
    expect(wireName("juice", "a.b c", new Set())).toBe("plugin_juice__a_b_c")
    expect(wireName("juice", "t", new Set(), "second")).toBe("plugin_juice__second__t")
  })
})

describe("listing", () => {
  it("lists the tools of a signed-in server with paid and waiting marked from the overlay", async () => {
    await signIn()
    const tools = await listExposedTools(ctx())
    expect(tools.map((tool) => tool.wire)).toContain("plugin_juice__create_generation")
    const create = tools.find((tool) => tool.name === "create_generation")!
    expect(create).toMatchObject({ paid: true, waits: false, pluginId: "juice", server: "juice" })
    expect(create.description).toMatch(/credits/)
    expect(tools.find((tool) => tool.name === "wait_for_generation")).toMatchObject({ waits: true, paid: false })
    expect(tools.find((tool) => tool.name === "get_account")!.paid).toBe(false)
  })
  it("leaves out a server that is not signed in, and does not ask again for 30 seconds", async () => {
    expect(await listExposedTools(ctx())).toEqual([])
    const asked = mock.log.mcp.length
    expect(await listExposedTools(ctx())).toEqual([])
    expect(mock.log.mcp.length).toBe(asked)
    let t = Date.now()
    await signIn()
    expect(await listExposedTools({ ...ctx(), now: () => (t += 31_000) })).not.toEqual([])
  })
  it("leaves out a plugin that is not installed", async () => {
    await signIn(); h.info = null
    expect(await listExposedTools(ctx())).toEqual([])
  })
})

describe("tools for Codex, Kimi, custom ACP agents and API agents", () => {
  it("are AI SDK tools named plugin_<id>__<tool> that run through the hub", async () => {
    await signIn()
    const tools = await hubAiSdkTools(ctx())
    expect(Object.keys(tools)).toContain("plugin_juice__get_account")
    const out = await tools.plugin_juice__get_account.execute({}, {})
    expect(JSON.parse(textOf(out))).toEqual({ account: { credits_remaining: 42 } })
    expect(out.isError).toBe(false)
    const failed = await tools.plugin_juice__fails.execute({}, {})
    expect(failed).toMatchObject({ isError: true })
    expect(textOf(failed)).toBe("it broke")
  })
  it("carries the remote JSON Schema as the input schema", async () => {
    await signIn()
    const tools = await hubAiSdkTools(ctx())
    const schema = (tools.plugin_juice__create_generation.inputSchema as any).jsonSchema
    expect(schema.properties.prompt).toMatchObject({ type: "string" })
    expect(schema.required).toContain("prompt")
  })
  it("a plugin that is not signed in brings no tools", async () => {
    expect(await hubAiSdkTools(ctx())).toEqual({})
  })
  it("says so when the sign-in is lost between listing and calling", async () => {
    await signIn()
    const tools = await hubAiSdkTools(ctx())
    await hub.disconnect("juice", "juice")
    expect(textOf(await tools.plugin_juice__get_account.execute({}, {}))).toMatch(/not signed in/)
  })
})

describe("tools for Claude (one in-process server per plugin)", () => {
  async function connect() {
    const servers = await hubClaudeMcpServers(ctx())
    const [serverSide, clientSide] = InMemoryTransport.createLinkedPair()
    const entry = servers["gora-plugin-juice"]!
    await entry.instance.connect(serverSide)
    const client = new Client({ name: "claude", version: "1" })
    await client.connect(clientSide)
    return { servers, client }
  }
  it("lists and calls the plugin's tools under their own names", async () => {
    await signIn()
    const { servers, client } = await connect()
    expect(Object.keys(servers)).toEqual(["gora-plugin-juice"])
    expect(servers["gora-plugin-juice"]).toMatchObject({ type: "sdk", name: "gora-plugin-juice" })
    const listed = await client.listTools()
    expect(listed.tools.map((tool) => tool.name)).toEqual(expect.arrayContaining(["create_generation", "get_account", "wait_for_generation"]))
    expect(listed.tools.find((tool) => tool.name === "create_generation")!.inputSchema).toMatchObject({ type: "object", properties: { prompt: { type: "string" } } })
    const called = await client.callTool({ name: "get_account", arguments: {} })
    expect(JSON.parse((called.content as any)[0].text)).toEqual({ account: { credits_remaining: 42 } })
    expect((await client.callTool({ name: "nope", arguments: {} })).isError).toBe(true)
    await client.close()
  })
  it("returns a picture as an image block for the model and a path in the text", async () => {
    await signIn()
    const { client } = await connect()
    const called = await client.callTool({ name: "a_picture", arguments: {} })
    const blocks = called.content as any[]
    expect(blocks.some((block) => block.type === "image" && block.mimeType === "image/png")).toBe(true)
    expect(blocks[0].text).toMatch(/\[image saved: .*\.png\]/)
    await client.close()
  })
  it("has no server for a plugin that is not signed in", async () => {
    expect(await hubClaudeMcpServers(ctx())).toEqual({})
  })
})

describe("results", () => {
  it("writes a big page into the project and answers with its path, size and a summary", async () => {
    await signIn()
    const tools = await hubAiSdkTools(ctx())
    const answer = JSON.parse(textOf(await tools.plugin_juice__big_page.execute({}, {})))
    expect(answer.path).toMatch(/\.gora\/plugins\/juice\/out\/[0-9a-f]{8}\.html$/)
    expect(answer.bytes).toBeGreaterThan(60_000)
    expect(answer.summary).toContain("<!doctype html>")
    expect(readFileSync(answer.path, "utf8").length).toBe(answer.bytes)
  })
  it("cuts a big answer at 30 000 characters when there is no project to keep it in", async () => {
    await signIn()
    const tools = await hubAiSdkTools({ projectPath: null, hub })
    const text = textOf(await tools.plugin_juice__big_page.execute({}, {}))
    expect(text.length).toBeLessThan(30_100)
    expect(text.endsWith("[cut]")).toBe(true)
  })
  it("keeps outputs inside the project's .gora/plugins/<id>/out folder only", async () => {
    await signIn()
    const tools = await hubAiSdkTools(ctx())
    await tools.plugin_juice__a_picture.execute({}, {})
    expect(readdirSync(join(root, ".gora", "plugins", "juice", "out")).every((name) => /^[0-9a-f]{8}-1\.png$/.test(name))).toBe(true)
  })
  it("a wait that runs out its 45 seconds answers «still running, call again», not an error", async () => {
    const calls: any[] = []
    const fake = { call: async (_p: string, _s: string, _t: string, _a: unknown, options: any) => { calls.push(options); throw new Error("Request timed out") } } as unknown as PluginHub
    const item: ExposedTool = { wire: "plugin_juice__wait_for_generation", pluginId: "juice", server: "juice", name: "wait_for_generation", description: "", inputSchema: {}, paid: false, waits: true }
    const result = await callExposedTool(item, { id: "g1" }, { projectPath: root, hub: fake })
    expect(calls[0].timeoutMs).toBe(45_000)
    expect(result.isError).toBe(false)
    expect(JSON.parse(result.text)).toMatchObject({ pending: true })
    const other = await callExposedTool({ ...item, waits: false }, {}, { projectPath: root, hub: fake })
    expect(other.isError).toBe(true)
  })
  it("a cancelled turn answers «Cancelled»", async () => {
    const stop = new AbortController(); stop.abort()
    const fake = { call: async () => { throw new Error("aborted") } } as unknown as PluginHub
    const item: ExposedTool = { wire: "w", pluginId: "juice", server: "juice", name: "t", description: "", inputSchema: {}, paid: false, waits: false }
    expect((await callExposedTool(item, {}, { projectPath: root, hub: fake, signal: stop.signal })).text).toBe("Cancelled.")
  })
})

describe("paid tools: generating costs the owner's credits", () => {
  const create = async (args: Record<string, unknown>) => {
    const tools = await hubAiSdkTools(ctx())
    return tools.plugin_juice__create_generation.execute(args, {})
  }
  it("is refused for an agent unless the project's owner allowed it (default off)", async () => {
    await signIn()
    expect(textOf(await create({ prompt: "a page" }))).toMatch(/not allowed agents|has not allowed/)
    await writeProvider(root, { plugin: "juice", agentsMayGenerate: false, dailyCap: 20 })
    expect((await create({ prompt: "a page" })).isError).toBe(true)
    expect(mock.log.creates).toHaveLength(0)
  })
  it("is refused with no project at all, and for another plugin's attachment", async () => {
    await signIn()
    const tools = await hubAiSdkTools({ projectPath: null, hub })
    expect((await tools.plugin_juice__create_generation.execute({ prompt: "x" }, {})).isError).toBe(true)
    await writeProvider(root, { plugin: "other", agentsMayGenerate: true, dailyCap: 20 })
    expect((await create({ prompt: "x" })).isError).toBe(true)
    expect(mock.log.creates).toHaveLength(0)
  })
  it("runs when allowed, at most 2 directions at a time, and counts against the daily cap", async () => {
    await signIn()
    await writeProvider(root, { plugin: "juice", agentsMayGenerate: true, dailyCap: 3 })
    const one = await create({ prompt: "a landing page" })
    expect(one.isError).toBe(false)
    expect(JSON.parse(textOf(one)).id).toBe("gen_1")
    expect(textOf(await create({ prompt: "x", count: 3 }))).toMatch(/at most 2/)
    expect((await create({ prompt: "two", count: 2 })).isError).toBe(false)
    const capped = await create({ prompt: "three" })
    expect(capped.isError).toBe(true)
    expect(textOf(capped)).toMatch(/daily limit of 3/)
    expect(mock.log.creates.map((entry) => entry.prompt)).toEqual(["a landing page", "two"])
    expect(await usageToday(root, "juice")).toBe(3)
    expect(existsSync(join(root, ".gora", "plugins", "juice", "usage.json"))).toBe(false)
  })
  it("does not count a call the plugin refused", async () => {
    await signIn()
    await writeProvider(root, { plugin: "juice", agentsMayGenerate: true, dailyCap: 5 })
    const tools = await hubAiSdkTools(ctx())
    await tools.plugin_juice__create_generation.execute({}, {})
    expect(existsSync(join(root, ".gora", "plugins", "juice", "usage.json"))).toBe(false)
  })
  it("does not gate the tools that cost nothing", async () => {
    await signIn()
    const tools = await hubAiSdkTools(ctx())
    expect((await tools.plugin_juice__get_account.execute({}, {})).isError).toBe(false)
  })
})

describe("credentials never reach an engine", () => {
  it("not a key, token or address with a secret in the tools, schemas, descriptions or Claude's server definitions", async () => {
    await signIn()
    const begun = await hub.beginAuth({ pluginId: "juice", server: "juice", redirect: "loopback" }).catch(() => null)
    void begun
    const tools = await hubAiSdkTools(ctx())
    const servers = await hubClaudeMcpServers(ctx())
    const everything = JSON.stringify([Object.entries(tools).map(([name, tool]) => [name, (tool as any).description, (tool as any).inputSchema]), Object.keys(servers), Object.values(servers).map((entry) => [entry.type, entry.name])])
    for (const secret of [MOCK_KEY, ...Object.values(vault.dump())]) expect(everything).not.toContain(secret)
    expect(everything).not.toContain(mock.base)
    expect(everything).not.toMatch(/Authorization|Bearer|ms_live/)
  })
})

describe("the ACP session fingerprint", () => {
  it("is empty without plugin tools and changes with them", async () => {
    expect(await hubToolsFingerprint(ctx())).toBe("")
    await signIn()
    const first = await hubToolsFingerprint(ctx())
    expect(first).toMatch(/^:hubtools-[0-9a-f]{12}$/)
    expect(await hubToolsFingerprint(ctx())).toBe(first)
    h.info = { ...INFO(), paidTools: ["create_generation", "get_account"] }
    expect(await hubToolsFingerprint(ctx())).not.toBe(first)
  })
})

describe("tools that delete or publish the owner's work", () => {
  it("are not agent tools at all: not listed, not callable, whatever the project allows", async () => {
    await signIn()
    await writeProvider(root, { plugin: "juice", agentsMayGenerate: true, dailyCap: 20 })
    expect((await listExposedTools(ctx())).map((tool) => tool.name)).toContain("get_account")
    h.info = { ...INFO(), ownerOnlyTools: ["get_account"] }
    resetExposeBackoff()
    expect((await listExposedTools(ctx())).map((tool) => tool.name)).not.toContain("get_account")
    expect(Object.keys(await hubAiSdkTools(ctx()))).not.toContain("plugin_juice__get_account")
  })
})
