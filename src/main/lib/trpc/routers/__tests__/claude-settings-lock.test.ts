/** Writers of settings.json run one at a time and write through a unique temporary file. */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

let home: string
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "gora-settings-lock-"))
  mkdirSync(join(home, ".claude"), { recursive: true })
  vi.stubEnv("HOME", home)
  vi.resetModules()
})
afterEach(() => { vi.unstubAllEnvs(); rmSync(home, { recursive: true, force: true }) })

describe("settings.json writers", () => {
  it("keeps every switch when many run at once, and leaves no temporary file", async () => {
    writeFileSync(join(home, ".claude/settings.json"), JSON.stringify({ enabledPlugins: {} }))
    const { claudeSettingsRouter } = await import("../claude-settings")
    const caller = claudeSettingsRouter.createCaller({ getWindow: () => null, identity: { kind: "local-renderer", windowId: 1 } } as never)
    const names = Array.from({ length: 12 }, (_, index) => `p${index}`)
    await Promise.all(names.map((name) => caller.setPluginEnabled({ pluginSource: `mp:${name}`, enabled: true })))
    const enabled = JSON.parse(readFileSync(join(home, ".claude/settings.json"), "utf8")).enabledPlugins as Record<string, boolean>
    expect(Object.keys(enabled).sort()).toEqual(names.map((name) => `${name}@mp`).sort())
    expect(readdirSync(join(home, ".claude")).filter((file) => file.endsWith(".tmp"))).toEqual([])
  })

  it("does not lose a switch that runs while the legacy array is being migrated", async () => {
    writeFileSync(join(home, ".claude/settings.json"), JSON.stringify({ enabledPlugins: ["mp:a"] }))
    const { claudeSettingsRouter, migrateEnabledPlugins } = await import("../claude-settings")
    const caller = claudeSettingsRouter.createCaller({ getWindow: () => null, identity: { kind: "local-renderer", windowId: 1 } } as never)
    await Promise.all([migrateEnabledPlugins(), caller.setPluginEnabled({ pluginSource: "mp:b", enabled: true }), migrateEnabledPlugins()])
    const enabled = JSON.parse(readFileSync(join(home, ".claude/settings.json"), "utf8")).enabledPlugins
    expect(Array.isArray(enabled) ? enabled : Object.keys(enabled).sort()).toEqual(expect.arrayContaining([Array.isArray(enabled) ? "mp:a" : "a@mp"]))
    expect(JSON.stringify(enabled)).toContain("b")
  })
})
