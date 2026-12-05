/**
 * Demo mode re-homes the process (lib/demo/demo-home.ts, the first import of
 * src/main/index.ts): with GORA_DEMO=1 every home-derived path, os.homedir(),
 * ~/.claude, ~/.claude.json and ~/.agents, lands under <userData>/demo-home,
 * so the demo never lists or edits the owner's real agent config. With the
 * flag off HOME is untouched.
 */
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const electron = vi.hoisted(() => ({ appData: "", getPath: vi.fn(), setPath: vi.fn() }))
vi.mock("electron", () => ({
  app: { getPath: electron.getPath, setPath: electron.setPath },
  BrowserWindow: { getAllWindows: () => [], fromId: () => null },
  safeStorage: { isEncryptionAvailable: () => false, encryptString: () => Buffer.alloc(0), decryptString: () => "" },
}))

vi.setConfig({ testTimeout: 30_000 })

const TOUCHED = [
  "HOME", "USERPROFILE", "GORA_DEMO", "GORA_USER_DATA_DIR", "ELECTRON_RENDERER_URL",
  "CLAUDE_CONFIG_DIR", "CODEX_HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME",
]
let saved: Record<string, string | undefined>
let scratch: string
const realHome = homedir()

beforeEach(() => {
  saved = Object.fromEntries(TOUCHED.map((name) => [name, process.env[name]]))
  delete process.env.GORA_DEMO
  delete process.env.GORA_USER_DATA_DIR
  delete process.env.ELECTRON_RENDERER_URL
  scratch = realpathSync(mkdtempSync(join(tmpdir(), "gora-demo-home-")))
  electron.appData = join(scratch, "appData")
  electron.getPath.mockReset().mockImplementation((name: string) => (name === "appData" ? electron.appData : `/unused/${name}`))
  electron.setPath.mockReset()
  vi.resetModules()
})

afterEach(() => {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
  rmSync(scratch, { recursive: true, force: true })
})

describe("demo HOME", () => {
  it("flag off: importing it changes nothing", async () => {
    process.env.CODEX_HOME = "/owner/.codex"
    await import("../demo-home")
    expect(process.env.HOME).toBe(saved.HOME)
    expect(homedir()).toBe(realHome)
    expect(process.env.CODEX_HOME).toBe("/owner/.codex")
    expect(electron.getPath).not.toHaveBeenCalled()
    expect(electron.setPath).not.toHaveBeenCalled()

    const { applyDemoHome } = await import("../demo-home")
    const env = { HOME: "/owner", GORA_DEMO: "true" }
    const userData = vi.fn(() => "/never")
    expect(applyDemoHome(env, userData)).toBeNull()
    expect(env).toEqual({ HOME: "/owner", GORA_DEMO: "true" })
    expect(userData).not.toHaveBeenCalled()
  })

  it("demo: HOME, homedir() and the Claude / agents paths resolve under <userData>/demo-home", async () => {
    const userData = join(scratch, "GoraDemo", "userData")
    process.env.GORA_DEMO = "1"
    process.env.GORA_USER_DATA_DIR = userData
    process.env.CLAUDE_CONFIG_DIR = "/owner/.claude"
    process.env.CODEX_HOME = "/owner/.codex"
    process.env.XDG_CONFIG_HOME = "/owner/.config"

    await import("../demo-home")
    const demoHome = join(userData, "demo-home")
    expect(existsSync(demoHome)).toBe(true)
    expect(process.env.HOME).toBe(demoHome)
    expect(process.env.USERPROFILE).toBe(demoHome)
    expect(homedir()).toBe(demoHome)
    for (const name of ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "XDG_CONFIG_HOME"]) expect(process.env[name], name).toBeUndefined()
    expect(electron.setPath).toHaveBeenCalledWith("home", demoHome)
    // appData is pinned to its value from before the change.
    expect(electron.setPath).toHaveBeenCalledWith("appData", electron.appData)

    // Modules evaluated after it (as everything in src/main/index.ts is).
    const { claudeHomeDir, claudeHomePath } = await import("../../claude-home")
    expect(claudeHomeDir()).toBe(join(demoHome, ".claude"))
    expect(claudeHomePath("skills")).toBe(join(demoHome, ".claude", "skills"))
    const config = await import("../../claude-config")
    expect(config.CLAUDE_CONFIG_PATH).toBe(join(demoHome, ".claude.json"))
    expect(config.CLAUDE_DIR_MCP_PATH).toBe(join(demoHome, ".claude", "mcp.json"))
    const { sharedSkillsDir } = await import("../../agent-skills/shared-skills")
    expect(sharedSkillsDir()).toBe(join(demoHome, ".agents", "skills"))
  })

  it("demo without GORA_USER_DATA_DIR: the profile is derived from appData the way startup does it", async () => {
    process.env.GORA_DEMO = "1"
    await import("../demo-home")
    const demoHome = join(electron.appData, "Gora", "demo-home")
    expect(process.env.HOME).toBe(demoHome)
    expect(existsSync(demoHome)).toBe(true)
    expect(electron.getPath).toHaveBeenCalledWith("appData")
  })
})
