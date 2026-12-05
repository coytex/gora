import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({ info: null as any }))
vi.mock("../../../gora-plugins/ext/store", () => ({
  getInstalledExt: async (id: string) => (h.info && id === "juice" ? { id, state: { enabled: true, installPath: "/nowhere" }, info: h.info } : null),
  listInstalledExt: async () => [],
  iconOf: async () => null,
}))
vi.mock("../../../gora-plugins/ext/service", () => ({ onExtRemoved: () => undefined }))

import { readCanvas } from "../../canvas-store"
import { canvasAcpTools, canvasMcpTools } from "../../canvas-tool-registration"
import { designServiceJobTools } from "../../service-job-tools"
import { PluginHub } from "../../../gora-plugins/hub/hub"
import { memoryVault } from "../../../gora-plugins/hub/vault"
import { MOCK_KEY, startMock, type Mock } from "../../../gora-plugins/hub/__tests__/mock-servers"
import { createDesignJobs } from "../jobs"
import { createDesignService } from "../service"
import { DESIGN_PLUGIN_TOOL_NAME, designPluginAcpTools, designPluginShape, designPluginMcpTools, providerAttachedFor, runDesignPluginTool } from "../design-plugin-tool"
import { writeProvider } from "../settings"
import { fakePng, fakeProvider } from "./helpers"

let root = ""
let mock: Mock
let hub: PluginHub
const clock = 1_800_000_000_000
const INFO = () => ({ meta: { id: "juice", name: "Juice" }, servers: [{ name: "juice", host: "x", url: "x" }], unsupported: [], capabilities: { design: { create: "create_generation", get: "get_generation" } }, paidTools: [], skills: [], sha256: "a".repeat(64) })
const deps = () => ({ resolveRoot: () => ({ projectId: "p1", root, projectPath: root }), enabled: true })
const context = { chatId: "chat-1" }

function setup(providerOptions: Parameters<typeof fakeProvider>[0] = {}) {
  const provider = fakeProvider(providerOptions)
  const jobs = createDesignJobs({ provider: async () => provider, capture: async () => ({ shot: fakePng(390, 900), thumb: fakePng(390, 844) }), intervalMs: 5, now: () => clock })
  const service = createDesignService({ hub, jobs, now: () => clock, provider: async () => provider })
  return { provider, jobs, service }
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "gora-design-tool-"))
  mock = await startMock()
  hub = new PluginHub({ vault: memoryVault(), net: { allowPrivate: true }, connectTimeoutMs: 4000, findServer: async (pluginId, server) => ({ pluginId, server, url: mock.url }) })
  await hub.setKey("juice", "juice", MOCK_KEY)
  h.info = INFO()
})
afterEach(async () => { await hub.closeAll(); await mock.close(); rmSync(root, { recursive: true, force: true }); h.info = null })

describe("the design_plugin tool is there only where a plugin is attached", () => {
  it("is absent without provider.json (and with a broken one), present with it, for orchestrator and task roles", async () => {
    expect(designPluginAcpTools(context, "orchestrator", deps())).toEqual({})
    expect(designPluginMcpTools((...args: unknown[]) => args, context, "orchestrator", deps())).toEqual([])
    mkdirSync(join(root, ".gora", "design"), { recursive: true })
    writeFileSync(join(root, ".gora", "design", "provider.json"), "{ nope")
    expect(providerAttachedFor("chat-1", deps())).toBe(false)
    await writeProvider(root, { plugin: "juice", agentsMayGenerate: false, dailyCap: 20 })
    expect(providerAttachedFor("chat-1", deps())).toBe(true)
    for (const role of ["orchestrator", "task"] as const) {
      expect(Object.keys(designPluginAcpTools(context, role, deps()))).toEqual([DESIGN_PLUGIN_TOOL_NAME])
      expect(designPluginMcpTools((name: string) => name, context, role, deps())).toEqual([DESIGN_PLUGIN_TOOL_NAME])
    }
    expect(designPluginAcpTools(context, null, deps())).toEqual({})
    expect(providerAttachedFor("chat-1", { ...deps(), enabled: false })).toBe(false)
    expect(providerAttachedFor("chat-1", { resolveRoot: () => null })).toBe(false)
  })
  it("rides with the canvas tool and with the service-job tools, and only then", async () => {
    const canvasDeps = { ...deps() }
    expect(Object.keys(canvasAcpTools(context, "orchestrator", canvasDeps))).toEqual(["canvas"])
    await writeProvider(root, { plugin: "juice", agentsMayGenerate: false, dailyCap: 20 })
    expect(Object.keys(canvasAcpTools(context, "orchestrator", canvasDeps)).sort()).toEqual(["canvas", DESIGN_PLUGIN_TOOL_NAME])
    expect((canvasMcpTools((name: string) => name, context, "task", canvasDeps) as string[]).sort()).toEqual(["canvas", DESIGN_PLUGIN_TOOL_NAME])
    expect(typeof designServiceJobTools.acp).toBe("function")
  })
})

describe("what the agent can do with it", () => {
  it("generate does not block: it answers with a generation id, the server keeps polling, status and list read it", async () => {
    const { service, jobs } = setup({ after: 1 })
    await service.attach(root, "juice"); await service.setSettings(root, { agentsMayGenerate: true, dailyCap: 10 })
    const started = await runDesignPluginTool({ action: "generate", brief: "A page for a bakery", count: 2, device: "web1200" }, context, "orchestrator", { ...deps(), service })
    expect(started).toMatchObject({ ok: true, state: "pending" })
    const genId = started.genId as string
    expect(jobs.isRunning(root, genId)).toBe(true)
    await jobs.idle(root, genId)
    const status = await runDesignPluginTool({ action: "status", genId }, context, "orchestrator", { ...deps(), service })
    expect(status).toMatchObject({ ok: true, state: "ready", directions: [{ index: 0, state: "ready" }, { index: 1, state: "ready" }] })
    expect(JSON.stringify(status)).not.toContain("data:image")
    const list = await runDesignPluginTool({ action: "list" }, context, "task", { ...deps(), service })
    expect((list.generations as any[])[0]).toMatchObject({ genId, brief: "A page for a bakery", device: "web1200", count: 2 })
  })
  it("pick puts the direction on the canvas and names the page to build from", async () => {
    const { service, jobs } = setup()
    await service.attach(root, "juice"); await service.setSettings(root, { agentsMayGenerate: true, dailyCap: 10 })
    const { genId } = (await runDesignPluginTool({ action: "generate", brief: "Home" }, context, "orchestrator", { ...deps(), service })) as { genId: string }
    await jobs.idle(root, genId)
    const picked = await runDesignPluginTool({ action: "pick", genId, index: 0, name: "Home", screen: "screen:app/home" }, context, "orchestrator", { ...deps(), service })
    expect(picked).toEqual({ ok: true, boardId: `p:${genId}:0`, html: `.gora/design/refs/${genId}/0/index.html` })
    expect((await readCanvas(root)).doc.boards.map((board) => board.header.id)).toEqual([`p:${genId}:0`])
  })
  it("says why it cannot: not allowed, no brief, no id, bad screen, too many directions, nothing attached", async () => {
    const { service } = setup({ after: 1_000_000 })
    const call = (args: object) => runDesignPluginTool(args, context, "orchestrator", { ...deps(), service })
    expect(await call({ action: "generate", brief: "x" })).toMatchObject({ ok: false, error: expect.stringMatching(/./) })
    await service.attach(root, "juice")
    expect(await call({ action: "generate", brief: "x" })).toMatchObject({ ok: false, error: expect.stringMatching(/not allowed agents/) })
    await service.setSettings(root, { agentsMayGenerate: true, dailyCap: 1 })
    expect(await call({ action: "generate" })).toMatchObject({ ok: false, error: "generate needs a brief." })
    expect(await call({ action: "status" })).toMatchObject({ ok: false })
    expect(await call({ action: "pick", genId: "gabcdefgh12" })).toMatchObject({ ok: false })
    expect(await call({ action: "status", genId: "gabcdefgh12" })).toMatchObject({ ok: false })
    expect(await call({ action: "generate", brief: "x", count: 2 })).toMatchObject({ ok: false, error: expect.stringMatching(/daily limit of 1/) })
    expect(await call({ action: "generate", brief: "x" })).toMatchObject({ ok: true })
    expect(await call({ action: "generate", brief: "again" })).toMatchObject({ ok: false, error: expect.stringMatching(/daily limit of 1/) })
    expect(await runDesignPluginTool({ action: "list" }, context, "orchestrator", { resolveRoot: () => null, service })).toMatchObject({ ok: false, error: "This chat has no project." })
  })
  it("the tool's schema allows 1 or 2 directions only, and a known device", () => {
    expect(designPluginShape.count.safeParse(2).success).toBe(true)
    expect(designPluginShape.count.safeParse(3).success).toBe(false)
    expect(designPluginShape.device.safeParse("m390").success).toBe(true)
    expect(designPluginShape.device.safeParse("tv").success).toBe(false)
    expect(designPluginShape.action.safeParse("delete").success).toBe(false)
  })
})
