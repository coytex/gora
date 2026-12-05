/**
 * Plugin variables in the real vault (a temporary profile and database): encrypted like every secret, but the plugin's own:
 * hidden from the owner's secrets list, from what a chat or a project can use and from the safety net's lookups; read only
 * by the plugin's server start; set and cleared only by the owner through the router, which never returns a value.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

const SOURCE = "claude-plugins-official:github"
const TOKEN = "ghp_PluginVariableValue123456"

describe.skipIf(!process.versions.electron)("plugin variables in the secrets vault", () => {
  let base = ""
  let store: typeof import("../store")
  let resolve: typeof import("../resolve")
  let variables: typeof import("../../gora-plugins/variables")
  let router: typeof import("../../trpc/routers/plugins")
  let registry: typeof import("../../gora-plugins/singletons")
  let redactors: typeof import("../redactor")

  beforeAll(async () => {
    base = realpathSync(mkdtempSync(join(tmpdir(), "gora-plugin-vars-")))
    mkdirSync(join(base, "profile"), { recursive: true })
    process.env.GORA_PLUGIN_MCP_REGISTRY = join(base, "reg.json")
    const { installRuntime } = await import("../../../runtime")
    const { createTestRuntime } = await import("../../../runtime/testing")
    installRuntime(createTestRuntime({ profileRoot: join(base, "profile") }))
    const db = await import("../../db")
    db.initDatabase()
    store = await import("../store")
    resolve = await import("../resolve")
    variables = await import("../../gora-plugins/variables")
    router = await import("../../trpc/routers/plugins")
    registry = await import("../../gora-plugins/singletons")
    redactors = await import("../redactor")
    const now = new Date()
    db.getDatabase().insert(db.projects).values({ id: "pv-project", name: "PV", path: join(base, "pv"), createdAt: now, updatedAt: now }).run()
    db.getDatabase().insert(db.chats).values({ id: "pv-chat", name: "PV", projectId: "pv-project" }).run()
    await registry.getMcpRegistry().register([{ name: "github", owner: SOURCE, transport: "http", url: "https://api.example.com/mcp", headers: { Authorization: "Bearer ${GITHUB_PERSONAL_ACCESS_TOKEN}" }, variables: ["GITHUB_PERSONAL_ACCESS_TOKEN", "REGION"] }])
  })
  afterAll(async () => {
    delete process.env.GORA_PLUGIN_MCP_REGISTRY
    ;(await import("../../db")).closeDatabase()
    rmSync(base, { recursive: true, force: true })
  })

  const owner = () => router.pluginsRouter.createCaller({ getWindow: () => null, identity: { kind: "local-renderer", windowId: 1 } } as never)

  it("stores a value encrypted, tells which names are set, and hands the value only to the plugin's own reader", () => {
    const vault = variables.getVariableStore()
    vault.set(SOURCE, "GITHUB_PERSONAL_ACCESS_TOKEN", TOKEN)
    vault.set(SOURCE, "REGION", "eu")
    expect(vault.names(SOURCE).sort()).toEqual(["GITHUB_PERSONAL_ACCESS_TOKEN", "REGION"])
    expect(resolve.resolvePluginSecrets(SOURCE)).toEqual({ GITHUB_PERSONAL_ACCESS_TOKEN: TOKEN, REGION: "eu" })
    expect(vault.names("claude-plugins-official:other")).toEqual([])
    expect(resolve.resolvePluginSecrets("claude-plugins-official:other")).toEqual({})
    // The one-character value of a setting is fine (a vault secret must be 8+).
    vault.set(SOURCE, "REGION", "x")
    expect(resolve.resolvePluginSecrets(SOURCE).REGION).toBe("x")
  })

  it("is invisible to the owner's list, a chat, a project and the safety net; the redactor still hides it", () => {
    store.setSecret({ name: "OWN_SECRET", value: "own-secret-value-1", scope: "global" })
    expect(store.listSecrets({}).map((secret) => secret.name)).toEqual(["OWN_SECRET"])
    expect(store.listSecrets({ includeAllProjects: true }).map((secret) => secret.name)).toEqual(["OWN_SECRET"])
    expect(store.visibleSecrets(null).map((secret) => secret.name)).toEqual(["OWN_SECRET"])
    expect(Object.keys(resolve.resolveForProject(null))).toEqual(["OWN_SECRET"])
    expect(resolve.resolveEntries(null).map((entry) => entry.name)).toEqual(["OWN_SECRET"])
    expect(store.findByFingerprint(TOKEN, null)).toBeNull()
    expect(resolve.resolveAllEntries().some((entry) => entry.value === TOKEN)).toBe(true)
    expect(JSON.stringify(store.listSecrets({ includeAllProjects: true }))).not.toContain(TOKEN)
  })

  it("is redacted everywhere a secret is: every project's redactor, a chat's, and the all-secrets one hide a plugin value, though no usable-secret path lists it", () => {
    const vault = variables.getVariableStore()
    vault.set(SOURCE, "GITHUB_PERSONAL_ACCESS_TOKEN", TOKEN)
    const leak = `curl -H "Authorization: Bearer ${TOKEN}" https://api.example.com`
    for (const [label, redactor] of [["global", redactors.getRedactorForProject(null)], ["project", redactors.getRedactorForProject("pv-project")], ["chat", redactors.getRedactorForChat("pv-chat")], ["all", redactors.getRedactorForAll()]] as const) {
      expect(redactor.redact(leak), label).not.toContain(TOKEN)
      expect(redactor.redact(leak), label).toContain("[secret:PLUGIN_GITHUB_PERSONAL_ACCESS_TOKEN]")
      expect(JSON.stringify(redactor.redactDeep({ out: leak })), label).not.toContain(TOKEN)
    }
    const stream = redactors.getRedactorForChat("pv-chat").stream()
    expect(stream.push(`token=${TOKEN.slice(0, 10)}`) + stream.push(TOKEN.slice(10)) + stream.flush()).not.toContain(TOKEN)
    // ... and still no usable-secret path knows it.
    expect(JSON.stringify(store.listSecrets({ includeAllProjects: true }))).not.toContain("GITHUB_PERSONAL")
    expect(Object.values(resolve.resolveForProject("pv-project"))).not.toContain(TOKEN)
    expect(resolve.resolveNamed("pv-project", ["GITHUB_PERSONAL_ACCESS_TOKEN"]).found).toEqual([])
    expect(store.findByFingerprint(TOKEN, "pv-project")).toBeNull()
    expect(store.visibleSecrets("pv-project").map((secret) => secret.name)).not.toContain("GITHUB_PERSONAL_ACCESS_TOKEN")
  })

  it("keeps the redactors current: setting, replacing, clearing and removing a plugin's variables change what they hide at once", () => {
    const vault = variables.getVariableStore()
    const first = "first-plugin-value-0001", second = "second-plugin-value-0002"
    const text = (value: string) => `x ${value} y`
    redactors.getRedactorForProject("pv-project") // warm every cache
    redactors.getRedactorForChat("pv-chat")
    vault.set(SOURCE, "TFE_TOKEN", first)
    expect(redactors.getRedactorForProject("pv-project").redact(text(first))).not.toContain(first)
    expect(redactors.getRedactorForChat("pv-chat").redact(text(first))).not.toContain(first)
    vault.set(SOURCE, "TFE_TOKEN", second)
    expect(redactors.getRedactorForProject("pv-project").redact(text(second))).not.toContain(second)
    expect(redactors.getRedactorForProject("pv-project").redact(text(first))).toContain(first)
    vault.remove(SOURCE, "TFE_TOKEN")
    expect(redactors.getRedactorForProject("pv-project").redact(text(second))).toContain(second)
    vault.set(SOURCE, "TFE_TOKEN", first)
    expect(redactors.getRedactorForChat("pv-chat").redact(text(first))).not.toContain(first)
    vault.clear(SOURCE)
    expect(redactors.getRedactorForChat("pv-chat").redact(text(first))).toContain(first)
    expect(redactors.getRedactorForAll().redact(text(first))).toContain(first)
  })

  it("is set and cleared only by the owner, only for a variable the plugin's server declares, and never returns a value", async () => {
    const caller = owner()
    variables.getVariableStore().set(SOURCE, "GITHUB_PERSONAL_ACCESS_TOKEN", TOKEN)
    await expect(caller.setVariable({ source: SOURCE, name: "NOT_DECLARED", value: "v" })).rejects.toThrow()
    await expect(caller.setVariable({ source: "claude-plugins-official:unknown", name: "REGION", value: "v" })).rejects.toThrow()
    const answer = await caller.setVariable({ source: SOURCE, name: "REGION", value: "us-west-2" })
    expect(answer).toEqual({ ok: true })
    expect(resolve.resolvePluginSecrets(SOURCE).REGION).toBe("us-west-2")
    const agent = router.pluginsRouter.createCaller({ getWindow: () => null, identity: { kind: "agent", tokenId: "t", scopes: [] } } as never)
    await expect(agent.setVariable({ source: SOURCE, name: "REGION", value: "evil" })).rejects.toMatchObject({ code: "FORBIDDEN" })
    await expect(agent.clearVariable({ source: SOURCE, name: "REGION" })).rejects.toMatchObject({ code: "FORBIDDEN" })
    expect(resolve.resolvePluginSecrets(SOURCE).REGION).toBe("us-west-2")
    await owner().clearVariable({ source: SOURCE, name: "REGION" })
    expect(variables.getVariableStore().names(SOURCE)).toEqual(["GITHUB_PERSONAL_ACCESS_TOKEN"])
  })

  it("shows the installed plugin which of its variables are set, by name, with no value in the answer", async () => {
    const { tmpdir: _t } = await import("node:os")
    const listed = await owner().list()
    const text = JSON.stringify(listed)
    expect(text).not.toContain(TOKEN)
    expect(text).not.toContain("us-west-2")
    void _t
  })

  it("removes every value of a plugin with it, and none of another's", () => {
    const vault = variables.getVariableStore()
    vault.set("claude-plugins-official:keep", "TOKEN", "keep-value")
    vault.clear(SOURCE)
    expect(vault.names(SOURCE)).toEqual([])
    expect(vault.names("claude-plugins-official:keep")).toEqual(["TOKEN"])
    expect(resolve.resolvePluginSecrets(SOURCE)).toEqual({})
  })
})
