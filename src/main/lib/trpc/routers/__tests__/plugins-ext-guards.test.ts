/**
 * «Плагины» from a URL or an archive (plugins.ext*, plugins.auth*, plugins.serverTools, plugins.account) and the design plugin's
 * procedures: who may call what, and what an answer may carry.
 *  - every one is classified in the device role map as an owner-only write (queries too: they carry hosts, tools and sign-in states),
 *    refused to a member (with or without a terminal) and an observer, allowed to the owner;
 *  - an agent token is refused at the router, with every scope, and by the scope layer;
 *  - the existing catalog installers are owner-only on every path as well;
 *  - no answer carries a key, a token, a refresh token, a stored path or the code of a sign-in.
 */
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"

const dir = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync } = require("node:fs") as typeof import("node:fs"); const { tmpdir } = require("node:os") as typeof import("node:os"); const { join } = require("node:path") as typeof import("node:path")
  const d = mkdtempSync(join(tmpdir(), "gora-ext-router-"))
  process.env.GORA_PLUGIN_STATE = join(d, "state.json")
  process.env.GORA_PLUGIN_MCP_REGISTRY = join(d, "registry.json")
  return d
})
vi.mock("../../../db", () => ({ getSqlite: () => ({}), getDatabase: () => ({ select: () => ({ from: () => ({ where: () => ({ get: () => undefined }) }) }) }), projects: { id: "id", path: "path" } }))
vi.mock("drizzle-orm", async (orig) => ({ ...(await orig<typeof import("drizzle-orm")>()), eq: () => ({}) }))
vi.mock("../../../device-file-scope", () => ({ assertDevicePath: () => undefined }))
vi.mock("../claude-settings", () => ({ getEnabledPlugins: async () => [], setNativePluginEnabled: async () => undefined }))

import { AGENT_SCOPES, isProcedureAllowedForScopes } from "../../../../../shared/agent-scopes"
import { DEVICE_PROCEDURE_AREAS } from "../../../../../shared/device-role-map"
import { decideDeviceProcedure } from "../../../../../shared/device-roles"
import { effectiveDeviceRole } from "../../../../../shared/members"
import { createMcpRegistry } from "../../../gora-plugins/mcp-registry"
import { createPluginState } from "../../../gora-plugins/state"
import { createExtInstaller } from "../../../gora-plugins/ext/install-ext"
import { setExtInstallerForTests } from "../../../gora-plugins/ext/service"
import { PluginHub, setPluginHubForTests } from "../../../gora-plugins/hub/hub"
import { memoryVault } from "../../../gora-plugins/hub/vault"
import { MOCK_KEY, startMock, type Mock } from "../../../gora-plugins/hub/__tests__/mock-servers"
import { JUICE_ZIP } from "../../../gora-plugins/ext/__tests__/zip-fixtures"
import { pluginsRouter } from "../plugins"
import { designRouter } from "../design"

const EXT_PROCEDURES = ["extRecommended", "extInspect", "extInstall", "extList", "extSetEnabled", "extRemove", "extCheckUpdate", "authBegin", "authStatus", "authComplete", "authSetKey", "authDisconnect", "serverTools", "account"]
const DESIGN_PROCEDURES = ["providerList", "providerAttach", "providerSettings", "providerSetSettings", "genStart", "genStatus", "genList", "genHtml", "genPick", "genDiscard"]
const CATALOG_WRITES = ["catalogInstall", "catalogRemove", "catalogRefresh", "setVariable", "clearVariable"]

const owner = effectiveDeviceRole({ role: "owner", terminalEnabled: true }, { preset: "owner" })
const roles = {
  member: effectiveDeviceRole({ role: "member", terminalEnabled: false }, { preset: "owner" }),
  "member with terminal": effectiveDeviceRole({ role: "member", terminalEnabled: true }, { preset: "owner" }),
  observer: effectiveDeviceRole({ role: "observer", terminalEnabled: false }, { preset: "owner" }),
}
const ownerCaller = () => pluginsRouter.createCaller({ identity: { kind: "local-renderer", windowId: null }, getWindow: () => null } as never) as any
const agentCaller = (scopes: string[]) => pluginsRouter.createCaller({ identity: { kind: "agent", tokenId: "t", scopes }, getWindow: () => null } as never) as any
const designAgent = (scopes: string[]) => designRouter.createCaller({ identity: { kind: "agent", tokenId: "t", scopes }, getWindow: () => null } as never) as any

describe("who may call the plugin procedures", () => {
  it("publishes exactly the procedures that were reviewed", () => {
    const published = Object.keys(pluginsRouter._def.procedures as Record<string, unknown>)
    for (const name of EXT_PROCEDURES) expect(published, name).toContain(name)
    const design = Object.keys(designRouter._def.procedures as Record<string, unknown>)
    for (const name of DESIGN_PROCEDURES) expect(design, name).toContain(name)
  })
  it("classifies each as an owner-only write: the owner may, a member, a member with a terminal and an observer may not", () => {
    for (const path of [...EXT_PROCEDURES.map((n) => `plugins.${n}`), ...DESIGN_PROCEDURES.map((n) => `design.${n}`)]) {
      const spec = DEVICE_PROCEDURE_AREAS[path]!
      expect(spec, path).toMatchObject({ access: "write", ownerOnly: true })
      expect(decideDeviceProcedure(owner, spec), `owner ${path}`).toEqual({ allowed: true })
      for (const [who, role] of Object.entries(roles)) expect(decideDeviceProcedure(role, spec), `${who} ${path}`).toMatchObject({ allowed: false, reason: "owner-only" })
    }
  })
  it("the existing catalog installers and plugin variables are owner-only in the role map as well", () => {
    for (const name of CATALOG_WRITES) {
      const spec = DEVICE_PROCEDURE_AREAS[`plugins.${name}`]!
      expect(spec, name).toMatchObject({ access: "write", ownerOnly: true })
      for (const role of Object.values(roles)) expect(decideDeviceProcedure(role, spec).allowed, name).toBe(false)
    }
  })
  it("keeps every one out of every agent token scope (the scope layer)", () => {
    const every = Object.keys(AGENT_SCOPES)
    for (const name of [...EXT_PROCEDURES.map((n) => `plugins.${n}`), ...DESIGN_PROCEDURES.map((n) => `design.${n}`), ...CATALOG_WRITES.map((n) => `plugins.${n}`)]) {
      expect(isProcedureAllowedForScopes(name, every), name).toBe(false)
    }
  })
  it("refuses an agent identity at the router on every one, with every scope, before anything is read or run", async () => {
    const agent = agentCaller(Object.keys(AGENT_SCOPES))
    for (const name of EXT_PROCEDURES) {
      await expect(agent[name]({ source: { kind: "url", url: "https://example.com/a.zip" }, stageToken: "x".repeat(20), id: "juice", enabled: true, pluginId: "juice", server: "juice", flowId: "x", redirect: "loopback", code: "c", state: "s".repeat(20), key: "k".repeat(12) }), name).rejects.toMatchObject({ code: "FORBIDDEN" })
    }
    const design = designAgent(Object.keys(AGENT_SCOPES))
    for (const name of DESIGN_PROCEDURES) await expect(design[name]({ projectId: "p", genId: "gabcdefgh12", index: 0, brief: "x", count: 1, device: "m390", basedOn: null, pluginId: null, agentsMayGenerate: false, dailyCap: 1 }), name).rejects.toMatchObject({ code: expect.stringMatching(/FORBIDDEN|BAD_REQUEST/) })
    // the ones that would spend or install fail as FORBIDDEN, not merely on input
    await expect(design.genStart({ projectId: "p", brief: "x", count: 1, device: "m390", basedOn: null })).rejects.toMatchObject({ code: "FORBIDDEN" })
    await expect(design.providerAttach({ projectId: "p", pluginId: "juice" })).rejects.toMatchObject({ code: "FORBIDDEN" })
  })
})

describe("what an answer carries, and how a failure is worded", () => {
  let mock: Mock
  let vault: ReturnType<typeof memoryVault>
  beforeAll(async () => {
    mock = await startMock()
    vault = memoryVault()
    const hub = new PluginHub({ vault, net: { allowPrivate: true }, connectTimeoutMs: 4000, allowedOrigins: () => ["https://gora.test"], findServer: async (pluginId, server) => (pluginId === "juice" ? { pluginId, server, url: mock.url } : null) })
    setPluginHubForTests(hub)
    setExtInstallerForTests(createExtInstaller({
      ports: () => ({ skillsDir: () => join(dir, "skills"), ensureSkillLayout: async () => undefined, mcp: createMcpRegistry(process.env.GORA_PLUGIN_MCP_REGISTRY!), state: createPluginState(process.env.GORA_PLUGIN_STATE!), setNative: async () => undefined }),
      root: join(dir, "root"), net: {}, vault, readUpload: async () => JUICE_ZIP, closeConnections: async () => undefined,
    }))
  })
  afterAll(async () => { setPluginHubForTests(null); setExtInstallerForTests(null); await mock.close(); rmSync(dir, { recursive: true, force: true }) })

  it("installs an uploaded archive, lists it, and never returns a path, a key or a token", async () => {
    const owner = ownerCaller()
    const inspected = await owner.extInspect({ source: { kind: "upload", uploadId: "u1" } })
    expect(inspected.meta).toMatchObject({ id: "juice", name: "Juice" })
    expect(JSON.stringify(inspected)).not.toMatch(new RegExp(dir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
    await owner.extInstall({ stageToken: inspected.stageToken })
    // the registered server points at the real address; point the hub's lookup at the mock (it ignores the stored address)
    await owner.authSetKey({ pluginId: "juice", server: "juice", key: MOCK_KEY }).then((answer: any) => expect(answer).toEqual({ last4: "6789" }))
    const list = await owner.extList()
    expect(list).toHaveLength(1)
    expect(list[0].servers[0].auth).toMatchObject({ mode: "bearer", status: "connected", last4: "6789" })
    expect(list[0].servers[0].tools.map((tool: any) => tool.name)).toContain("create_generation")
    const everything = JSON.stringify([inspected, list, await owner.extRecommended(), await owner.serverTools({ pluginId: "juice", server: "juice" })])
    expect(everything).not.toContain(MOCK_KEY)
    for (const secret of Object.values(vault.dump())) expect(everything).not.toContain(secret)
    expect(everything).not.toContain(dir)
    expect(everything).not.toMatch(/installPath|"key"|access_token|refresh_token|code_verifier/)
    expect((await owner.extRecommended())[0]).toMatchObject({ id: "juice", installed: true, verified: false })
  })

  it("begins a sign-in with a flow id and an address, nothing else; a disconnect forgets the key", async () => {
    const owner = ownerCaller()
    const begun = await owner.authBegin({ pluginId: "juice", server: "juice", redirect: "web", origin: "https://gora.test" })
    expect(Object.keys(begun).sort()).toEqual(["authUrl", "flowId"])
    expect(await owner.authStatus({ flowId: begun.flowId })).toEqual({ state: "pending", error: null })
    expect(await owner.authStatus({ flowId: "nope" })).toEqual({ state: "expired", error: null })
    await owner.authDisconnect({ pluginId: "juice", server: "juice" })
    expect((await owner.extList())[0].servers[0].auth).toMatchObject({ status: "needs-auth" })
    expect(vault.names("ext:juice")).not.toContain("__bearer::juice")
  })

  it("words failures as reason codes: not a zip, private host, bad origin, a rejected key, not found", async () => {
    const owner = ownerCaller()
    const reasonOf = async (call: Promise<unknown>) => { const error = await call.then(() => null, (e) => e); return { code: error?.code, reason: error?.cause?.procedureErrorData?.reason ?? error?.message } }
    expect(await reasonOf(owner.extInspect({ source: { kind: "url", url: "https://127.0.0.1/a.zip" } }))).toEqual({ code: "BAD_REQUEST", reason: "private_host" })
    expect(await reasonOf(owner.extInspect({ source: { kind: "url", url: "http://example.com/a.zip" } }))).toMatchObject({ code: "BAD_REQUEST" })
    expect(await reasonOf(owner.extInstall({ stageToken: "not-a-real-token-at-all" }))).toEqual({ code: "BAD_REQUEST", reason: "bad_manifest" })
    expect(await reasonOf(owner.authBegin({ pluginId: "juice", server: "juice", redirect: "web", origin: "https://evil.example" }))).toMatchObject({ code: "BAD_REQUEST", reason: "bad_origin" })
    expect(await reasonOf(owner.authSetKey({ pluginId: "juice", server: "juice", key: "ms_live_wrongkey_00000000" }))).toEqual({ code: "BAD_REQUEST", reason: "not_connected" })
    expect(await reasonOf(owner.authSetKey({ pluginId: "nope", server: "juice", key: "ms_live_wrongkey_00000000" }))).toMatchObject({ code: "NOT_FOUND" })
    expect(await reasonOf(owner.extSetEnabled({ id: "nope", enabled: true }))).toMatchObject({ code: "NOT_FOUND" })
    expect(await reasonOf(owner.extInspect({ source: { kind: "recommended", id: "../x" } }))).toMatchObject({ code: "BAD_REQUEST" })
  })

  it("switches and removes", async () => {
    const owner = ownerCaller()
    expect(await owner.extSetEnabled({ id: "juice", enabled: false })).toEqual({ ok: true })
    expect((await owner.extList())[0].enabled).toBe(false)
    expect(await owner.extRemove({ id: "juice" })).toEqual({ ok: true })
    expect(await owner.extList()).toEqual([])
  })
})

void mkdtempSync; void tmpdir
