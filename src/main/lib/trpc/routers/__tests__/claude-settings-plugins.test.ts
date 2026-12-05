/**
 * The existing plugin system learns about CLI installs: `enabledPlugins` is read
 * in both shapes (Gora's array, the CLI's object), switching a plugin keeps the
 * shape it finds, and a plugin installed from git (listed only in
 * installed_plugins.json) joins the discovered plugins.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

let home: string
const settingsPath = () => join(home, ".claude/settings.json")

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "gora-discovery-"))
  mkdirSync(join(home, ".claude/plugins"), { recursive: true })
  vi.stubEnv("HOME", home)
  vi.resetModules()
})
afterEach(() => { vi.unstubAllEnvs(); rmSync(home, { recursive: true, force: true }) })

describe("enabledPlugins in both shapes", () => {
  it("reads the array and the CLI's object as the same list", async () => {
    const { normalizeEnabledPlugins } = await import("../claude-settings")
    expect(normalizeEnabledPlugins(["mp:a"])).toEqual(["mp:a"])
    expect(normalizeEnabledPlugins({ "b@mp": true, "c@mp": false })).toEqual(["mp:b"])
    expect(normalizeEnabledPlugins(undefined)).toEqual([])
  })

  it("migrates a legacy array into the CLI's object before an install", async () => {
    writeFileSync(settingsPath(), JSON.stringify({ enabledPlugins: ["mp:a"], theme: "x" }))
    const { migrateEnabledPlugins } = await import("../claude-settings")
    await migrateEnabledPlugins()
    expect(JSON.parse(readFileSync(settingsPath(), "utf8"))).toEqual({ enabledPlugins: { "a@mp": true }, theme: "x" })
  })

  it("switches a plugin in the object form without turning it into an array", async () => {
    writeFileSync(settingsPath(), JSON.stringify({ enabledPlugins: { "a@mp": true } }))
    const { claudeSettingsRouter } = await import("../claude-settings")
    const caller = claudeSettingsRouter.createCaller({ getWindow: () => null, identity: { kind: "local-renderer", windowId: 1 } } as never)
    await caller.setPluginEnabled({ pluginSource: "mp:a", enabled: false })
    expect(JSON.parse(readFileSync(settingsPath(), "utf8")).enabledPlugins).toEqual({ "a@mp": false })
    await caller.setPluginEnabled({ pluginSource: "mp:b", enabled: true })
    expect(JSON.parse(readFileSync(settingsPath(), "utf8")).enabledPlugins).toEqual({ "a@mp": false, "b@mp": true })
  })

  it("keeps the legacy array behaviour when the file has an array", async () => {
    writeFileSync(settingsPath(), JSON.stringify({ enabledPlugins: ["mp:a"] }))
    const { claudeSettingsRouter } = await import("../claude-settings")
    const caller = claudeSettingsRouter.createCaller({ getWindow: () => null, identity: { kind: "local-renderer", windowId: 1 } } as never)
    await caller.setPluginEnabled({ pluginSource: "mp:b", enabled: true })
    expect(JSON.parse(readFileSync(settingsPath(), "utf8")).enabledPlugins).toEqual(["mp:a", "mp:b"])
  })
})

describe("plugins installed by the CLI", () => {
  it("are discovered from installed_plugins.json with their manifest, next to the marketplace plugins", async () => {
    const install = join(home, ".claude/plugins/cache/mp/remote/1.2.3")
    mkdirSync(join(install, ".claude-plugin"), { recursive: true })
    writeFileSync(join(install, ".claude-plugin/plugin.json"), JSON.stringify({ name: "remote", description: "From git", keywords: ["a"] }))
    writeFileSync(join(home, ".claude/plugins/installed_plugins.json"), JSON.stringify({ version: 2, plugins: { "remote@mp": [{ scope: "user", installPath: install, version: "1.2.3" }] } }))
    const { discoverInstalledPlugins } = await import("../../../plugins")
    expect(await discoverInstalledPlugins()).toEqual([
      expect.objectContaining({ name: "remote", source: "mp:remote", marketplace: "mp", version: "1.2.3", description: "From git", path: install, tags: ["a"] }),
    ])
  })
})
