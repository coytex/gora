/** Only the hooks of plugins that Gora manages and that are switched on are loaded. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const enabled = vi.hoisted(() => ({ list: [] as string[] }))
vi.mock("../../../trpc/routers/claude-settings", () => ({ getEnabledPlugins: async () => enabled.list }))

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "gora-hooks-load-")); vi.stubEnv("GORA_PLUGIN_STATE", join(dir, "state.json")); vi.resetModules() })
afterEach(() => { vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true }) })

async function install(source: string, name: string, state: { enabled: boolean }) {
  const root = join(dir, name)
  mkdirSync(join(root, "hooks"), { recursive: true })
  writeFileSync(join(root, "hooks/hooks.json"), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: `echo ${name}` }] }] } }))
  const { getPluginState } = await import("../../singletons")
  await getPluginState().set(source, { enabled: state.enabled, native: false, installPath: root })
}

describe("loadEnabledHooks", () => {
  it("loads the hooks of a plugin that is on, and none of one that is switched off", async () => {
    await install("mp:on", "on", { enabled: true })
    await install("mp:off", "off", { enabled: false })
    enabled.list = ["mp:on", "mp:off"]
    const { loadEnabledHooks } = await import("../load")
    expect((await loadEnabledHooks()).map((item) => [item.plugin, item.command])).toEqual([["mp:on", "echo on"]])
  })

  it("loads nothing for a plugin that left the enabled list, and nothing from plugins Gora does not manage", async () => {
    await install("mp:on", "on", { enabled: true })
    enabled.list = []
    const { loadEnabledHooks } = await import("../load")
    expect(await loadEnabledHooks()).toEqual([])
    enabled.list = ["mp:unmanaged"]
    expect(await loadEnabledHooks()).toEqual([])
  })
})
