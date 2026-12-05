/**
 * The preload exposes `window.goraDemo = { enabled: true }` only when the app
 * was launched with GORA_DEMO=1; otherwise nothing new is exposed.
 */
import { afterEach, describe, expect, it, vi } from "vitest"

const exposed = vi.hoisted(() => ({ names: [] as string[], values: new Map<string, unknown>() }))

vi.mock("electron", () => {
  const ipcRenderer = new Proxy({}, { get: () => vi.fn() })
  return {
    contextBridge: {
      exposeInMainWorld: (name: string, value: unknown) => {
        exposed.names.push(name)
        exposed.values.set(name, value)
      },
    },
    ipcRenderer,
    webUtils: { getPathForFile: () => "" },
  }
})
vi.mock("trpc-electron/main", () => ({ exposeElectronTRPC: vi.fn() }))

async function loadPreload(): Promise<void> {
  exposed.names = []
  exposed.values.clear()
  vi.resetModules()
  vi.stubGlobal("window", { addEventListener: vi.fn() })
  vi.stubGlobal("navigator", { onLine: true })
  await import("../index")
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe("preload demo flag", () => {
  it("exposes goraDemo in demo mode", async () => {
    vi.stubEnv("GORA_DEMO", "1")
    await loadPreload()
    expect(exposed.values.get("goraDemo")).toEqual({ enabled: true })
    expect(exposed.names).toContain("desktopApi")
  })

  it("exposes nothing new with the flag off", async () => {
    vi.stubEnv("GORA_DEMO", "")
    await loadPreload()
    expect(exposed.names).not.toContain("goraDemo")
    expect(exposed.names).toContain("desktopApi")
  })
})
