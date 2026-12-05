import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { OnboardingStore, ONBOARDING_FILE, hasServerTargetFile } from "./onboarding-state"
import { runLocalCheck } from "./onboarding-local-check"

let dir: string
const logs: string[] = []
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "onboarding-")); logs.length = 0 })
afterEach(() => rmSync(dir, { recursive: true, force: true }))
const make = (options: Partial<ConstructorParameters<typeof OnboardingStore>[0]> = {}) =>
  new OnboardingStore({ dir, profileExisted: false, serverConfigured: false, now: () => 42, log: (m) => logs.push(m), ...options })

describe("OnboardingStore", () => {
  it("a new installation starts pending and writes the file at once", () => {
    const store = make()
    expect(store.get().wizard).toBe("pending")
    expect(JSON.parse(readFileSync(join(dir, ONBOARDING_FILE), "utf8")).reason).toBe("fresh")
  })

  it("anonymous statistics are off in a freshly written file", () => {
    make()
    expect(JSON.parse(readFileSync(join(dir, ONBOARDING_FILE), "utf8")).stats).toBe(false)
  })

  it("a fresh installation that quit midway is still fresh next launch, even though profile.json exists by then", () => {
    make().update({ step: "mode", audience: "team" })
    const again = make({ profileExisted: true })
    expect(again.get()).toMatchObject({ wizard: "pending", step: "mode", audience: "team", reason: "fresh" })
  })

  it("an existing installation (profile already there) is marked done and never shows the wizard", () => {
    const store = make({ profileExisted: true })
    expect(store.get()).toMatchObject({ wizard: "done", reason: "existing-install" })
    expect(make({ profileExisted: true }).get().wizard).toBe("done")
  })

  it("a connected server counts as set up", () => {
    expect(make({ serverConfigured: true }).get().wizard).toBe("done")
  })

  it("demo mode is never asked", () => {
    expect(make({ demo: true }).get().wizard).toBe("done")
  })

  it("persists changes: tour progress survives a restart", () => {
    const store = make()
    store.update({ wizard: "done", tour: { status: "running", index: 0 } })
    store.update({ tour: { index: 4 } })
    const again = make({ profileExisted: true })
    expect(again.get()).toMatchObject({ wizard: "done", completedAt: 42, tour: { status: "running", index: 4 } })
  })

  it("a malformed file is logged and the installation decides", () => {
    writeFileSync(join(dir, ONBOARDING_FILE), "{ nope")
    expect(make({ profileExisted: true }).get().wizard).toBe("done")
    expect(logs.join("\n")).toContain("could not be read")
    writeFileSync(join(dir, ONBOARDING_FILE), JSON.stringify({ version: 9 }))
    expect(make().get().wizard).toBe("pending")
  })

  it("restart wizard and restart tour", () => {
    const store = make({ profileExisted: true })
    expect(store.restartTour().tour).toEqual({ status: "running", index: 0 })
    expect(store.get().wizard).toBe("done")
    const again = store.restartWizard()
    expect(again).toMatchObject({ wizard: "pending", step: "name", reason: "rerun" })
    expect(make().get().wizard).toBe("pending")
  })

  it("never writes a secret-looking field", () => {
    make().update({ audience: "solo", placement: "own", stats: true })
    const text = readFileSync(join(dir, ONBOARDING_FILE), "utf8")
    expect(Object.keys(JSON.parse(text)).sort()).toEqual(["audience", "completedAt", "placement", "reason", "stats", "step", "tour", "version", "wizard"])
  })
})

describe("hasServerTargetFile", () => {
  it("is true only for a server target", () => {
    expect(hasServerTargetFile(dir)).toBe(false)
    writeFileSync(join(dir, "runtime-target.json"), JSON.stringify({ kind: "local" }))
    expect(hasServerTargetFile(dir)).toBe(false)
    writeFileSync(join(dir, "runtime-target.json"), JSON.stringify({ kind: "server", sshHost: "x" }))
    expect(hasServerTargetFile(dir)).toBe(true)
    writeFileSync(join(dir, "runtime-target.json"), "garbage")
    expect(hasServerTargetFile(dir)).toBe(false)
  })
})

describe("runLocalCheck", () => {
  const gb = (n: number) => n * 1024 ** 3
  it("all good", async () => {
    const result = await runLocalCheck({ freeDiskBytes: async () => gb(80), gitVersion: async () => "git version 2.45", toolsVersion: async () => "2.1.0" })
    expect(result.status).toBe("ok")
    expect(result.items.map((item) => item.id)).toEqual(["disk", "git", "tools"])
  })
  it("missing git warns, tools that do not start fail, a throwing probe is a finding not a crash", async () => {
    const result = await runLocalCheck({ freeDiskBytes: async () => { throw new Error("no statfs") }, gitVersion: async () => null, toolsVersion: async () => { throw new Error("spawn") } })
    expect(result.items).toEqual([
      { id: "disk", status: "warn", detail: null },
      { id: "git", status: "warn", detail: null },
      { id: "tools", status: "fail", detail: null },
    ])
    expect(result.status).toBe("fail")
  })
  it("a nearly full disk fails", async () => {
    const result = await runLocalCheck({ freeDiskBytes: async () => gb(0.2), gitVersion: async () => "git", toolsVersion: async () => "v" })
    expect(result.items[0]).toMatchObject({ status: "fail" })
  })
})
