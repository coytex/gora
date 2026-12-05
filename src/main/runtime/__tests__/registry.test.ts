import { existsSync, rmSync } from "node:fs"
import { homedir } from "node:os"
import { basename, join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Runtime } from "../types"

const electronState = vi.hoisted(() => ({
  paths: {
    userData: "/profile/Gora Dev",
    appData: "/profile",
    home: "/Users/tester",
  } as Record<string, string>,
  isPackaged: false,
  appPath: "/repo",
  version: "1.2.3",
}))

vi.mock("electron", () => ({
  app: {
    getPath: (name: string) => electronState.paths[name],
    getAppPath: () => electronState.appPath,
    getVersion: () => electronState.version,
    get isPackaged() {
      return electronState.isPackaged
    },
  },
}))

async function freshRegistry() {
  vi.resetModules()
  return {
    registry: await import("../index"),
    testing: await import("../testing"),
  }
}

describe("runtime registry", () => {
  beforeEach(() => {
    vi.resetModules()
  })

  it("throws instead of silently defaulting when nothing is installed", async () => {
    const { registry } = await freshRegistry()
    expect(() => registry.getRuntime()).toThrow("Runtime not installed")
  })

  it("returns the installed runtime", async () => {
    const { registry, testing } = await freshRegistry()
    const runtime = testing.createTestRuntime()
    registry.installRuntime(runtime)
    expect(registry.getRuntime()).toBe(runtime)
    rmSync(runtime.host.paths.profileRoot, { recursive: true, force: true })
  })

  it("allows re-installing the same kind and uses the latest instance", async () => {
    const { registry, testing } = await freshRegistry()
    const first = testing.createTestRuntime({ profileRoot: "/tmp/gora-registry-a" })
    const second = testing.createTestRuntime({ profileRoot: "/tmp/gora-registry-b" })
    registry.installRuntime(first)
    registry.installRuntime(second)
    expect(registry.getRuntime().host.paths.userData).toBe("/tmp/gora-registry-b")
  })

  it("refuses to replace a runtime of a different kind", async () => {
    const { registry, testing } = await freshRegistry()
    registry.installRuntime(testing.createTestRuntime({ profileRoot: "/tmp/gora-registry-a" }))
    const base = testing.createTestRuntime({ profileRoot: "/tmp/gora-registry-c" })
    const server: Runtime = { ...base, host: { ...base.host, kind: "node-server" } }
    expect(() => registry.installRuntime(server)).toThrow(/already installed as "test".*"node-server"/)
    expect(registry.getRuntime().host.kind).toBe("test")
  })
})

describe("createTestRuntime", () => {
  const created: string[] = []
  afterEach(() => {
    for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it("defaults to an isolated temp profile root", async () => {
    const { testing } = await freshRegistry()
    const { host } = testing.createTestRuntime()
    created.push(host.paths.profileRoot)
    expect(existsSync(host.paths.profileRoot)).toBe(true)
    expect(host.paths.profileRoot).not.toBe(homedir())
    expect(host.paths.userData).toBe(host.paths.profileRoot)
    expect(host.kind).toBe("test")
    expect(host.isPackaged).toBe(false)
  })

  it("derives every profile directory from the profile root", async () => {
    const { testing } = await freshRegistry()
    const { host } = testing.createTestRuntime({ profileRoot: "/p", isPackaged: true, version: "9.9.9" })
    expect(host.paths).toMatchObject({
      profileRoot: "/p",
      userData: "/p",
      data: join("/p", "data"),
      logs: join("/p", "logs"),
      claudeSessions: join("/p", "claude-sessions"),
      assets: join("/p", "assets"),
      staging: join("/p", "staging"),
      trash: join("/p", "trash"),
      legacyProfileRoots: [],
    })
    expect(host.isPackaged).toBe(true)
    expect(host.version).toBe("9.9.9")
  })

  it("gives each runtime a distinct instance id and supports overrides", async () => {
    const { testing } = await freshRegistry()
    const a = testing.createTestRuntime({ profileRoot: "/p", paths: { home: "/h" }, resources: { binDir: "/bin" } })
    const b = testing.createTestRuntime({ profileRoot: "/p" })
    expect(a.host.instanceId).not.toBe(b.host.instanceId)
    expect(a.host.paths.home).toBe("/h")
    expect(a.host.resources.binDir).toBe("/bin")
  })
})

describe("electron runtime host", () => {
  const originalResourcesPath = (process as { resourcesPath?: string }).resourcesPath

  beforeEach(() => {
    electronState.paths = { userData: "/profile/Gora Dev", appData: "/profile", home: "/Users/tester" }
    electronState.isPackaged = false
    electronState.appPath = "/repo"
    electronState.version = "1.2.3"
    Object.defineProperty(process, "resourcesPath", { value: "/Applications/Gora.app/Contents/Resources", configurable: true })
  })

  afterEach(() => {
    Object.defineProperty(process, "resourcesPath", { value: originalResourcesPath, configurable: true })
  })

  async function host() {
    vi.resetModules()
    const { createElectronRuntime } = await import("../electron/host")
    return createElectronRuntime().host
  }

  it("reproduces the paths previously read from app.getPath", async () => {
    const h = await host()
    expect(h.kind).toBe("electron")
    expect(h.paths.profileRoot).toBe("/profile/Gora Dev")
    expect(h.paths.userData).toBe("/profile/Gora Dev")
    expect(h.paths.data).toBe(join("/profile/Gora Dev", "data"))
    expect(h.paths.logs).toBe(join("/profile/Gora Dev", "logs"))
    expect(h.paths.claudeSessions).toBe(join("/profile/Gora Dev", "claude-sessions"))
    expect(h.paths.home).toBe("/Users/tester")
    expect(h.paths.legacyProfileRoots).toEqual([
      join("/profile", "Gora"),
      join("/profile", "Gora Dev"),
      join("/profile", "gora-desktop"),
    ])
    expect(h.version).toBe("1.2.3")
    expect(h.resources.appRoot).toBe("/repo")
  })

  it("resolves lazily so app.setPath('userData') after install is honoured", async () => {
    const h = await host()
    electronState.paths.userData = "/isolated"
    expect(h.paths.userData).toBe("/isolated")
    expect(h.paths.data).toBe(join("/isolated", "data"))
  })

  it("resolves dev resources from the app path and the repo drizzle folder", async () => {
    const h = await host()
    expect(h.isPackaged).toBe(false)
    expect(h.resources.binDir).toBe(join("/repo", "resources", "bin", `${process.platform}-${process.arch}`))
    expect(basename(h.resources.migrationsDir)).toBe("drizzle")
  })

  it("resolves packaged resources from process.resourcesPath", async () => {
    electronState.isPackaged = true
    const h = await host()
    expect(h.isPackaged).toBe(true)
    expect(h.resources.binDir).toBe(join("/Applications/Gora.app/Contents/Resources", "bin"))
    expect(h.resources.migrationsDir).toBe(join("/Applications/Gora.app/Contents/Resources", "migrations"))
  })

  it("launches child Node processes through Electron's own runtime", async () => {
    const h = await host()
    expect(h.nodeLauncher()).toEqual({ command: process.execPath, env: { ELECTRON_RUN_AS_NODE: "1" } })
  })
})
